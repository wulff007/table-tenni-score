import { validMatch } from './match-actions.mjs';
import { ROOM_API, ROOM_PAGE } from './room-config.mjs';

const KEY = 'mattik-table-tennis-room:v1';
export function parseInvitation(text) {
  let fragment;
  try { fragment = new URL(text.trim()).hash; } catch { return null; }
  const parts = /^#room=([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/.exec(fragment);
  return parts ? { id: parts[1], token: parts[2] } : null;
}

export class OnlineRoom {
  constructor({ onState, onStatus }) {
    this.onState = onState;
    this.onStatus = onStatus;
    this.credentials = null;
    this.pending = null;
    this.snapshot = null;
    this.socket = null;
    this.retry = null;
    this.attempt = 0;
    this.lastSeen = 0;
    this.sentAt = 0;
    this.blocked = false;
    this.message = '';
    this.heartbeat = setInterval(() => this.checkConnection(), 5000);
    window.addEventListener('online', () => this.connect());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') this.checkConnection();
    });
  }

  get active() { return Boolean(this.credentials); }
  get writable() {
    return !this.active || Boolean(this.socket?.readyState === WebSocket.OPEN &&
      this.snapshot && !this.pending && Date.now() - this.lastSeen < 15000 && !this.blocked);
  }
  get link() {
    return this.credentials ? ROOM_PAGE + '#room=' + this.credentials.id + '.' + this.credentials.token : '';
  }

  emit(message = this.message) {
    this.message = message;
    this.onStatus({
      active: this.active, writable: this.writable, waiting: Boolean(this.pending),
      message: message || (this.active ? this.writable ? 'Общий матч · на связи' : 'Переподключаемся…' : ''),
    });
  }

  save() {
    localStorage.setItem(KEY, JSON.stringify({ ...this.credentials, pending: this.pending }));
  }

  restore() {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY));
      if (!saved || !parseInvitation(ROOM_PAGE + '#room=' + saved.id + '.' + saved.token)) return;
      this.credentials = { id: saved.id, token: saved.token };
      this.pending = saved.pending && typeof saved.pending.id === 'string' ? saved.pending : null;
      this.connect();
    } catch {
      this.emit('Не удалось восстановить подключение.');
    }
  }

  async create(match) {
    const response = await fetch(ROOM_API + 'rooms', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ match }), signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw new Error(response.status === 429 ? 'Слишком много комнат. Попробуйте позже.' : 'Сервис временно недоступен.');
    const created = await response.json();
    if (!validMatch(created.snapshot?.match) || created.snapshot.roomId !== created.id) {
      throw new Error('Сервис вернул неверные данные.');
    }
    this.join({ id: created.id, token: created.token });
    this.snapshot = created.snapshot;
    this.onState(created.snapshot, { copy: true });
  }

  join(credentials) {
    if (this.active) throw new Error('Сначала отключитесь от текущего общего матча.');
    if (!parseInvitation(ROOM_PAGE + '#room=' + credentials.id + '.' + credentials.token)) throw new Error('Неверная ссылка.');
    this.credentials = credentials;
    this.pending = null;
    try { this.save(); } catch {
      this.credentials = null;
      throw new Error('Браузер не сохраняет подключение. Разрешите хранение данных.');
    }
    this.blocked = false;
    this.connect();
  }

  connect() {
    if (!this.active || this.blocked || this.socket?.readyState === WebSocket.OPEN ||
      this.socket?.readyState === WebSocket.CONNECTING) return;
    clearTimeout(this.retry);
    const url = new URL('socket', ROOM_API);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(url);
    this.socket = socket;
    this.sentAt = 0;
    const opening = setTimeout(() => { if (!this.lastSeen || socket.readyState !== WebSocket.OPEN) socket.close(); }, 10000);
    socket.addEventListener('open', () => {
      if (this.socket !== socket) return;
      socket.send(JSON.stringify({ type: 'join', ...this.credentials }));
    });
    socket.addEventListener('message', ({ data }) => {
      if (this.socket !== socket || typeof data !== 'string' || data.length > 65536) return;
      try {
        const packet = JSON.parse(data);
        if (packet.type === 'error') {
          if (['ROOM_NOT_FOUND', 'ROOM_EXPIRED'].includes(packet.error)) {
            this.blocked = true;
            this.emit('Комната истекла или ссылка неверна. Отключитесь и создайте новый общий матч.');
          } else {
            this.emit('Сервис временно недоступен. Восстанавливаем соединение…');
          }
          socket.close();
          return;
        }
        const state = packet.snapshot;
        if (packet.type !== 'state' || state?.roomId !== this.credentials.id || !validMatch(state.match) ||
          !Number.isSafeInteger(state.revision) || state.revision < 0 || typeof state.matchId !== 'string') return;
        clearTimeout(opening);
        this.lastSeen = Date.now();
        this.attempt = 0;
        const changed = !this.snapshot || state.revision > this.snapshot.revision;
        if (this.snapshot && state.revision < this.snapshot.revision) return;
        this.snapshot = state;
        if (this.pending?.id === packet.ack) {
          this.pending = null;
          this.sentAt = 0;
          this.save();
        }
        if (changed) this.onState(state);
        this.emit(packet.rejected ? 'Счёт уже изменился. Проверьте его и повторите действие при необходимости.' : '');
        this.flush();
      } catch {
        this.emit('Не удалось принять данные. Переподключаемся…');
        socket.close();
      }
    });
    socket.addEventListener('close', () => {
      clearTimeout(opening);
      if (this.socket !== socket) return;
      this.socket = null;
      this.emit();
      if (!this.active || this.blocked) return;
      const delay = Math.min(10000, 500 * 2 ** Math.min(this.attempt++, 5));
      this.retry = setTimeout(() => this.connect(), delay);
    });
    socket.addEventListener('error', () => {});
    this.emit('');
  }

  flush() {
    if (!this.pending || this.sentAt || this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ type: 'command', ...this.pending }));
    this.sentAt = Date.now();
    this.emit();
  }

  submit(action) {
    if (!this.writable || !this.snapshot) return false;
    this.pending = {
      id: crypto.randomUUID(), action,
      revision: this.snapshot.revision, matchId: this.snapshot.matchId,
    };
    try { this.save(); } catch {
      this.pending = null;
      this.emit('Не удалось сохранить действие. Попробуйте ещё раз.');
      return false;
    }
    this.flush();
    return true;
  }

  checkConnection() {
    if (!this.active || this.blocked) return;
    if (this.socket?.readyState === WebSocket.OPEN) {
      if (Date.now() - this.lastSeen > 15000 || (this.sentAt && Date.now() - this.sentAt > 10000)) {
        this.socket.close();
        return;
      }
      this.socket.send(JSON.stringify({ type: 'ping' }));
    } else {
      this.connect();
    }
    this.emit();
  }

  leave() {
    try { localStorage.removeItem(KEY); } catch {
      this.emit('Не удалось отключиться. Попробуйте ещё раз.');
      return false;
    }
    clearTimeout(this.retry);
    const socket = this.socket;
    this.socket = null;
    this.credentials = null;
    this.pending = null;
    this.snapshot = null;
    this.blocked = false;
    socket?.close();
    this.emit('');
    return true;
  }
}
