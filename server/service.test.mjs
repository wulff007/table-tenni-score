import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import { createService } from './main.mjs';

const origin = 'https://tt.mattik.app';
const fresh = { names: ['Иван', 'Александр'], bestOf: 3, firstServer: 0, pointsToWin: 11, rallies: [], nextGame: false };

async function socketClient(url, room) {
  const socket = new WebSocket(url, { origin });
  const queue = [];
  const waiting = [];
  socket.on('message', (data) => {
    const packet = JSON.parse(data);
    if (waiting.length) waiting.shift()(packet);
    else queue.push(packet);
  });
  const next = () => queue.length ? Promise.resolve(queue.shift()) : new Promise((resolve) => waiting.push(resolve));
  await once(socket, 'open');
  socket.send(JSON.stringify({ type: 'join', id: room.id, token: room.token }));
  const welcome = await next();
  return { socket, next, welcome };
}

test('HTTP and WebSocket share a durable ordered match between two clients', { timeout: 10000 }, async (t) => {
  const service = createService({ database: ':memory:', origins: [origin] });
  service.server.listen(0, '127.0.0.1');
  await once(service.server, 'listening');
  t.after(() => service.close());
  const base = 'http://127.0.0.1:' + service.server.address().port;
  const denied = await fetch(base + '/api/rooms', { method: 'POST', headers: { Origin: 'https://evil.invalid', 'Content-Type': 'application/json' }, body: JSON.stringify({ match: fresh }) });
  assert.equal(denied.status, 403);
  const response = await fetch(base + '/api/rooms', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ match: fresh }) });
  assert.equal(response.status, 201);
  const room = await response.json();
  const first = await socketClient(base.replace('http:', 'ws:') + '/api/socket', room);
  const second = await socketClient(base.replace('http:', 'ws:') + '/api/socket', room);
  assert.equal(first.welcome.snapshot.revision, 0);
  const command = { type: 'command', id: randomUUID(), matchId: room.snapshot.matchId, revision: 0, action: { type: 'point', game: 1, player: 0 } };
  first.socket.send(JSON.stringify(command));
  assert.equal((await first.next()).ack, command.id);
  assert.deepEqual((await second.next()).snapshot.match.rallies, [0]);
  first.socket.close();
  const secondCommand = { ...command, id: randomUUID(), revision: 1, action: { type: 'point', game: 1, player: 1 } };
  second.socket.send(JSON.stringify(secondCommand));
  assert.deepEqual((await second.next()).snapshot.match.rallies, [0, 1]);
  const reconnected = await socketClient(base.replace('http:', 'ws:') + '/api/socket', room);
  assert.deepEqual(reconnected.welcome.snapshot.match.rallies, [0, 1]);
  reconnected.socket.send(JSON.stringify(command));
  assert.deepEqual((await reconnected.next()).snapshot.match.rallies, [0, 1]);
  second.socket.close();
  reconnected.socket.close();
});

test('a wrong room key is rejected before state is disclosed', { timeout: 10000 }, async (t) => {
  const service = createService({ database: ':memory:', origins: [origin] });
  service.server.listen(0, '127.0.0.1');
  await once(service.server, 'listening');
  t.after(() => service.close());
  const room = service.store.create(fresh);
  const result = await socketClient('ws://127.0.0.1:' + service.server.address().port + '/api/socket', { ...room, token: 'x'.repeat(43) });
  assert.equal(result.welcome.type, 'error');
  assert.equal(result.welcome.error, 'ROOM_NOT_FOUND');
});
