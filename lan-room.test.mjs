import test from 'node:test';
import assert from 'node:assert/strict';
import { LanRoom, decodePairing, encodePairing } from './lan-room.mjs';
import { applyAction, validMatch } from './match-actions.mjs';

const freshMatch = () => ({
  names: ['Иван', 'Александр'], bestOf: 3, firstServer: 0,
  pointsToWin: 11, rallies: [], nextGame: false,
});

function hostFixture(t) {
  const host = new LanRoom({ onState() {}, onStatus() {} });
  host.startHost(freshMatch());
  t.after(() => host.disconnect());
  const packets = [];
  const peer = {
    pc: { close() {} }, seen: new Set(),
    channel: {
      readyState: 'open', bufferedAmount: 0, close() {},
      send(data) { packets.push(JSON.parse(data)); },
    },
  };
  host.peers.set('test', peer);
  const matchId = host.snapshot.matchId;
  const send = (id, action, revision = 0) => host.receive(peer, {
    type: 'command', room: host.snapshot.room, id, action, revision, matchId,
  });
  return { host, peer, packets, send };
}

test('simultaneous points are ordered and a repeated command is applied once', (t) => {
  const { host, send } = hostFixture(t);
  send('first', { type: 'point', game: 1, player: 0 });
  send('second', { type: 'point', game: 1, player: 1 });
  send('first', { type: 'point', game: 1, player: 0 });
  assert.deepEqual(host.snapshot.match.rallies, [0, 1]);
  assert.equal(host.snapshot.revision, 2);
});

test('stale undo is rejected and an undo of the current version is applied', (t) => {
  const { host, packets, send } = hostFixture(t);
  send('point', { type: 'point', game: 1, player: 0 });
  send('old-undo', { type: 'undo' });
  assert.deepEqual(host.snapshot.match.rallies, [0]);
  assert.equal(packets.at(-1).rejected, true);
  send('undo', { type: 'undo' }, 1);
  assert.deepEqual(host.snapshot.match.rallies, []);
});

test('a new match invalidates delayed commands for the previous match', (t) => {
  const { host, send, packets } = hostFixture(t);
  const previousId = host.snapshot.matchId;
  send('new', { type: 'start', match: freshMatch() });
  assert.notEqual(host.snapshot.matchId, previousId);
  send('delayed', { type: 'point', game: 1, player: 0 }, 1);
  assert.deepEqual(host.snapshot.match.rallies, []);
  assert.equal(packets.at(-1).rejected, true);
});

test('points after the end of a game are rejected until the next game starts', () => {
  const completed = { ...freshMatch(), rallies: Array(11).fill(0) };
  assert.equal(applyAction(completed, { type: 'point', game: 1, player: 1 }), null);
  const next = applyAction(completed, { type: 'next' });
  assert.equal(applyAction(next, { type: 'point', game: 1, player: 1 }), null);
  assert.deepEqual(applyAction(next, { type: 'point', game: 2, player: 1 }).rallies, [...Array(11).fill(0), 1]);
});

test('choosing a server is separate from scoring and can be undone', () => {
  const initial = { ...freshMatch(), gameServers: [] };
  assert.equal(applyAction(initial, { type: 'point', game: 1, player: 0 }), null);
  const selected = applyAction(initial, { type: 'serve', game: 1, player: 1 });
  assert.deepEqual(selected.rallies, []);
  assert.deepEqual(selected.gameServers, [1]);
  assert.deepEqual(applyAction(selected, { type: 'undo' }).gameServers, []);
  assert.equal(validMatch({ ...initial, gameServers: [2] }), false);
});

test('guest ignores older snapshots and invalid match payloads', () => {
  const states = [];
  const guest = new LanRoom({ onState(state) { states.push(state); }, onStatus() {} });
  guest.role = 'guest';
  guest.snapshot = { room: 'test-room', revision: -1, match: null };
  const peer = {};
  const matchId = crypto.randomUUID();
  guest.receive(peer, { type: 'state', snapshot: { room: 'test-room', revision: 2, matchId, match: freshMatch() } });
  guest.receive(peer, { type: 'state', snapshot: { room: 'test-room', revision: 1, matchId, match: freshMatch() } });
  guest.receive(peer, { type: 'state', snapshot: { room: 'test-room', revision: 3, matchId, match: {} } });
  assert.equal(guest.snapshot.revision, 2);
  assert.equal(states.length, 1);
});

test('pairing code round-trips and rejects unrelated or corrupt input', async () => {
  const pairing = { type: 'offer', sdp: 'v=0\r\n', room: crypto.randomUUID(), link: crypto.randomUUID() };
  assert.deepEqual(await decodePairing(await encodePairing(pairing)), pairing);
  await assert.rejects(decodePairing('TT1.corrupt'));
  await assert.rejects(decodePairing('https://example.com'));
});
