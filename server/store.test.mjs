import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { RoomStore } from './store.mjs';

const fresh = () => ({ names: ['Иван', 'Александр'], bestOf: 3, firstServer: 0, pointsToWin: 11, rallies: [], nextGame: false });
function setup(t) {
  const directory = mkdtempSync(join(tmpdir(), 'tennis-store-'));
  let store = new RoomStore(join(directory, 'rooms.sqlite'));
  t.after(() => { store.close(); rmSync(directory, { recursive: true }); });
  return { get store() { return store; }, restart() { store.close(); store = new RoomStore(join(directory, 'rooms.sqlite')); } };
}
const point = (state, player, id = randomUUID()) => ({ id, matchId: state.matchId, revision: state.revision, action: { type: 'point', game: 1, player } });

test('room credentials are isolated and survive a server restart', (t) => {
  const context = setup(t);
  const first = context.store.create(fresh());
  const second = context.store.create(fresh());
  assert.equal(context.store.authenticate(first.id, second.token), null);
  assert(context.store.authenticate(first.id, first.token));
  context.restart();
  assert.deepEqual(context.store.authenticate(first.id, first.token), first.snapshot);
});

test('simultaneous points both apply and retries remain idempotent after restart', (t) => {
  const context = setup(t);
  const room = context.store.create(fresh());
  const first = point(room.snapshot, 0);
  const second = point(room.snapshot, 1);
  context.store.command(room.id, first);
  context.store.command(room.id, second);
  assert.deepEqual(context.store.get(room.id).match.rallies, [0, 1]);
  context.restart();
  const retry = context.store.command(room.id, first);
  assert.equal(retry.ack, first.id);
  assert.equal(retry.snapshot.revision, 2);
  assert.deepEqual(retry.snapshot.match.rallies, [0, 1]);
});

test('stale undo and actions from an earlier match are rejected', (t) => {
  const { store } = setup(t);
  const room = store.create(fresh());
  store.command(room.id, point(room.snapshot, 0));
  const staleUndo = store.command(room.id, { ...point(room.snapshot, 0), action: { type: 'undo' } });
  assert.equal(staleUndo.rejected, true);
  const state = store.get(room.id);
  const next = store.command(room.id, { ...point(state, 0), action: { type: 'start', match: fresh() } });
  assert.notEqual(next.snapshot.matchId, room.snapshot.matchId);
  assert.equal(store.command(room.id, point(room.snapshot, 1)).rejected, true);
});

test('command record and score roll back together if writing fails', (t) => {
  const { store } = setup(t);
  const room = store.create(fresh());
  const command = point(room.snapshot, 0);
  store.db.exec("CREATE TRIGGER fail_command BEFORE INSERT ON commands BEGIN SELECT RAISE(ABORT, 'forced failure'); END;");
  assert.throws(() => store.command(room.id, command));
  assert.equal(store.get(room.id).revision, 0);
  assert.deepEqual(store.get(room.id).match.rallies, []);
  store.db.exec('DROP TRIGGER fail_command');
  assert.equal(store.command(room.id, command).snapshot.revision, 1);
});

test('expired rooms cannot be joined or changed', (t) => {
  const { store } = setup(t);
  const room = store.create(fresh());
  store.db.prepare('UPDATE rooms SET expires_at = 0 WHERE id = ?').run(room.id);
  assert.equal(store.authenticate(room.id, room.token), null);
  assert.equal(store.command(room.id, point(room.snapshot, 0)).error, 'ROOM_EXPIRED');
  store.cleanup();
  assert.equal(store.db.prepare('SELECT COUNT(*) AS total FROM rooms').get().total, 0);
});
