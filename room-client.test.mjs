import test from 'node:test';
import assert from 'node:assert/strict';

class FakeSocket extends EventTarget {
  static OPEN = 1;
  static CONNECTING = 0;
  static clients = [];
  constructor(url) {
    super();
    this.url = url;
    this.readyState = 0;
    this.messages = [];
    FakeSocket.clients.push(this);
  }
  send(data) { this.messages.push(JSON.parse(data)); }
  open() { this.readyState = 1; this.dispatchEvent(new Event('open')); }
  deliver(packet) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(packet) })); }
  close() { this.readyState = 3; this.dispatchEvent(new Event('close')); }
}

test('pending command survives reload and is resent with the same id until acknowledged', async (t) => {
  const data = new Map();
  globalThis.location = new URL('http://localhost:3017/');
  globalThis.window = new EventTarget();
  globalThis.document = new EventTarget();
  globalThis.document.visibilityState = 'visible';
  globalThis.WebSocket = FakeSocket;
  globalThis.localStorage = {
    getItem(key) { return data.get(key) ?? null; },
    setItem(key, value) { data.set(key, value); },
    removeItem(key) { data.delete(key); },
  };
  const { OnlineRoom } = await import('./room-client.mjs');
  const clients = [];
  t.after(() => {
    for (const client of clients) {
      const socket = client.socket;
      client.socket = null;
      socket?.close();
      clearInterval(client.heartbeat);
      clearTimeout(client.retry);
    }
  });
  const credentials = { id: 'a'.repeat(22), token: 'b'.repeat(43) };
  const snapshot = {
    roomId: credentials.id, matchId: crypto.randomUUID(), revision: 0,
    match: { names: ['Иван', 'Александр'], bestOf: 3, firstServer: 0, pointsToWin: 11, rallies: [], nextGame: false },
  };
  const first = new OnlineRoom({ onState() {}, onStatus() {} });
  clients.push(first);
  first.join(credentials);
  first.socket.open();
  first.socket.deliver({ type: 'state', snapshot });
  assert(first.submit({ type: 'point', player: 0, game: 1 }));
  const original = first.socket.messages.at(-1);
  assert.equal(first.writable, false);
  const firstSocket = first.socket;
  first.socket = null;
  firstSocket.close();

  const restored = new OnlineRoom({ onState() {}, onStatus() {} });
  clients.push(restored);
  restored.restore();
  restored.socket.open();
  const applied = { ...snapshot, revision: 1, match: { ...snapshot.match, rallies: [0] } };
  restored.socket.deliver({ type: 'state', snapshot: applied });
  const resent = restored.socket.messages.at(-1);
  assert.equal(resent.type, 'command');
  assert.equal(resent.id, original.id);
  assert.equal(resent.revision, 0);
  restored.socket.deliver({ type: 'state', snapshot: applied, ack: original.id });
  assert.equal(restored.pending, null);
  assert.equal(restored.writable, true);
  assert.equal(JSON.parse(data.get('mattik-table-tennis-room:v1')).pending, null);
});
