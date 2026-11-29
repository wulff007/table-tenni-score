import { applyAction, validMatch } from './match-actions.mjs';

const MAX_MESSAGE = 60000;
const MAX_CODE = 20000;

export async function encodePairing(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const compressed = new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate')));
  const data = new Uint8Array(await compressed.arrayBuffer());
  return 'TT1.' + btoa(String.fromCharCode(...data)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

export async function decodePairing(code) {
  const text = code.trim();
  if (!text.startsWith('TT1.') || text.length > MAX_CODE) throw new Error('Неверный код подключения.');
  let result;
  try {
    const data = Uint8Array.from(atob(text.slice(4).replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
    const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
    const chunks = [];
    let size = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MAX_CODE) throw new Error('Код слишком большой.');
        chunks.push(value);
      }
    } finally {
      await reader.cancel();
    }
    result = JSON.parse(await new Blob(chunks).text());
  } catch {
    throw new Error('Не удалось прочитать код. Скопируйте его полностью.');
  }
  if (!result || !['offer', 'answer'].includes(result.type) ||
    typeof result.sdp !== 'string' || result.sdp.length > MAX_CODE ||
    typeof result.room !== 'string' || result.room.length !== 36 ||
    typeof result.link !== 'string' || result.link.length !== 36) {
    throw new Error('Это не код подключения табло.');
  }
  return result;
}

// One phone orders commands. Every participant can submit the same match actions.
export class LanRoom {
  constructor({ onState, onStatus }) {
    this.onState = onState;
    this.onStatus = onStatus;
    this.role = 'solo';
    this.peers = new Map();
    this.pending = null;
    this.snapshot = null;
    this.request = null;
    this.timer = null;
    this.lastSeen = 0;
  }

  get connected() {
    return [...this.peers.values()].some(({ channel }) => channel?.readyState === 'open');
  }

  get writable() {
    if (this.role === 'solo') return true;
    return this.connected && !this.request && Date.now() - this.lastSeen < 8000;
  }

  emitStatus(message = '') {
    this.onStatus({
      role: this.role, connected: this.connected, writable: this.writable,
      count: [...this.peers.values()].filter(({ channel }) => channel?.readyState === 'open').length,
      message,
    });
  }

  startHost(match) {
    if (this.role !== 'solo') return;
    this.role = 'host';
    this.snapshot = {
      room: crypto.randomUUID(), matchId: match.sharedMatchId ?? crypto.randomUUID(), revision: 0,
      match: structuredClone({ ...match, started: true, paused: false }),
    };
    this.startHeartbeat();
    this.onState(this.snapshot);
    this.emitStatus();
  }

  makePeer(link) {
    // Local candidates only. No discovery, signaling, STUN or TURN service.
    const pc = new RTCPeerConnection({ iceServers: [] });
    const peer = { pc, channel: null, seen: new Set(), lastSeen: 0 };
    this.peers.set(link, peer);
    pc.addEventListener('connectionstatechange', () => this.emitStatus());
    return peer;
  }

  bindChannel(peer, channel) {
    peer.channel = channel;
    channel.addEventListener('open', () => {
      peer.lastSeen = this.lastSeen = Date.now();
      this.emitStatus();
      if (this.role === 'host') this.send(peer, { type: 'state', snapshot: this.snapshot });
    });
    channel.addEventListener('close', () => {
      this.emitStatus('Соединение прервано. Счёт сохранён. Подключитесь заново.');
    });
    channel.addEventListener('error', () => this.emitStatus('Не удалось передать данные.'));
    channel.addEventListener('message', ({ data }) => {
      if (typeof data !== 'string' || data.length > MAX_MESSAGE) return;
      try {
        const packet = JSON.parse(data);
        if (packet.room !== this.snapshot?.room) return;
        peer.lastSeen = this.lastSeen = Date.now();
        this.receive(peer, packet);
      } catch {
        this.emitStatus('Не удалось прочитать сообщение второго устройства.');
      }
    });
  }

  send(peer, packet) {
    if (peer.channel?.readyState !== 'open') return false;
    const data = JSON.stringify({ ...packet, room: this.snapshot.room });
    if (data.length > MAX_MESSAGE || peer.channel.bufferedAmount > MAX_MESSAGE * 2) return false;
    try {
      peer.channel.send(data);
      return true;
    } catch {
      return false;
    }
  }

  receive(peer, packet) {
    if (packet.type === 'ping') {
      this.send(peer, { type: 'state', snapshot: this.snapshot });
    } else if (packet.type === 'state' && this.role === 'guest') {
      const state = packet.snapshot;
      if (!state || state.room !== this.snapshot.room || !validMatch(state.match) ||
        typeof state.matchId !== 'string' || state.matchId.length !== 36 ||
        !Number.isSafeInteger(state.revision) || state.revision < this.snapshot.revision) return;
      const changed = !this.snapshot.match || state.revision > this.snapshot.revision;
      this.snapshot = state;
      if (this.request && (packet.ack === this.request.id || this.request.uncertain)) {
        this.request = null;
      }
      if (changed) this.onState(state);
      this.emitStatus(packet.rejected ? 'Действие устарело. Счёт обновлён — повторите при необходимости.' : '');
    } else if (packet.type === 'command' && this.role === 'host') {
      if (typeof packet.id !== 'string' || packet.id.length > 80) return;
      if (peer.seen.has(packet.id)) {
        this.send(peer, { type: 'state', snapshot: this.snapshot, ack: packet.id });
        return;
      }
      peer.seen.add(packet.id);
      if (peer.seen.size > 512) peer.seen.delete(peer.seen.values().next().value);
      this.commit(packet, peer);
    }
  }

  commit(packet, origin = null) {
    const { action, matchId, revision } = packet;
    const current = this.snapshot;
    const matches = action && matchId === current.matchId && Number.isSafeInteger(revision) &&
      revision >= 0 && revision <= current.revision && (action.type === 'point' || revision === current.revision);
    const next = matches ? applyAction(current.match, action) : null;
    if (!next) {
      if (origin) this.send(origin, { type: 'state', snapshot: current, ack: packet.id, rejected: true });
      this.emitStatus('Действие устарело. Проверьте текущий счёт.');
      return false;
    }
    this.snapshot = {
      ...current, match: next, revision: current.revision + 1,
      matchId: action.type === 'start' ? crypto.randomUUID() : current.matchId,
    };
    this.onState(this.snapshot);
    for (const peer of this.peers.values()) {
      this.send(peer, { type: 'state', snapshot: this.snapshot, ack: origin === peer ? packet.id : undefined });
    }
    this.emitStatus();
    return true;
  }

  submit(action) {
    if (!this.writable) {
      this.emitStatus('Дождитесь соединения или отключитесь от общей игры.');
      return false;
    }
    const command = {
      type: 'command', id: crypto.randomUUID(), action,
      matchId: this.snapshot.matchId, revision: this.snapshot.revision,
    };
    if (this.role === 'host') return this.commit(command);
    const peer = [...this.peers.values()][0];
    this.request = { id: command.id, at: Date.now(), uncertain: false };
    if (!this.send(peer, command)) {
      this.request = null;
      this.emitStatus('Действие не отправлено. Проверьте соединение.');
      return false;
    }
    this.emitStatus();
    return true;
  }

  startHeartbeat() {
    clearInterval(this.timer);
    this.timer = setInterval(() => {
      if (this.request && Date.now() - this.request.at > 8000) this.request.uncertain = true;
      for (const peer of this.peers.values()) {
        if (this.role === 'guest') {
          this.send(peer, { type: 'ping' });
        } else if (Date.now() - peer.lastSeen > 12000 && peer.channel?.readyState === 'open') {
          peer.channel.close();
        }
      }
      this.emitStatus();
    }, 2000);
  }

  async localDescription(peer, description) {
    await peer.pc.setLocalDescription(description);
    if (peer.pc.iceGatheringState !== 'complete') {
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => finish(new Error('Не удалось найти адрес в Wi‑Fi. Попробуйте ещё раз.')), 12000);
        const finish = (error) => {
          clearTimeout(timeout);
          peer.pc.removeEventListener('icegatheringstatechange', check);
          error ? reject(error) : resolve();
        };
        const check = () => {
          if (peer.pc.iceGatheringState === 'complete') finish();
        };
        peer.pc.addEventListener('icegatheringstatechange', check);
        check();
      });
    }
    return peer.pc.localDescription.sdp;
  }

  cancelPairing() {
    if (this.pending) {
      const peer = this.peers.get(this.pending);
      peer?.pc.close();
      this.peers.delete(this.pending);
      this.pending = null;
    }
  }

  async createOffer(match) {
    this.cancelPairing();
    if (this.role === 'guest') throw new Error('Подключение создаётся на телефоне, который поделился матчем.');
    this.startHost(match);
    const link = crypto.randomUUID();
    this.pending = link;
    const peer = this.makePeer(link);
    this.bindChannel(peer, peer.pc.createDataChannel('table-tennis', { ordered: true }));
    const sdp = await this.localDescription(peer, await peer.pc.createOffer());
    return encodePairing({ type: 'offer', room: this.snapshot.room, link, sdp });
  }

  async answerOffer(code) {
    if (this.role !== 'solo') throw new Error('Сначала отключитесь от текущей общей игры.');
    const offer = await decodePairing(code);
    if (offer.type !== 'offer') throw new Error('На втором телефоне нужен код приглашения.');
    this.role = 'guest';
    this.snapshot = { room: offer.room, revision: -1, matchId: '', match: null };
    this.pending = offer.link;
    const peer = this.makePeer(offer.link);
    peer.pc.addEventListener('datachannel', ({ channel }) => this.bindChannel(peer, channel));
    this.startHeartbeat();
    this.emitStatus();
    await peer.pc.setRemoteDescription({ type: offer.type, sdp: offer.sdp });
    const sdp = await this.localDescription(peer, await peer.pc.createAnswer());
    return encodePairing({ type: 'answer', room: offer.room, link: offer.link, sdp });
  }

  async acceptAnswer(code) {
    const answer = await decodePairing(code);
    if (answer.type !== 'answer' || answer.room !== this.snapshot?.room ||
      answer.link !== this.pending || this.role !== 'host') throw new Error('Ответ относится к другому приглашению.');
    const peer = this.peers.get(answer.link);
    await peer.pc.setRemoteDescription({ type: answer.type, sdp: answer.sdp });
    this.pending = null;
  }

  disconnect() {
    clearInterval(this.timer);
    this.role = 'solo';
    for (const peer of this.peers.values()) peer.pc.close();
    this.peers.clear();
    this.pending = null;
    this.request = null;
    this.snapshot = null;
    this.emitStatus();
  }
}
