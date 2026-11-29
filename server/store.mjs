import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID, createHash, timingSafeEqual } from 'node:crypto';
import { applyAction, validMatch } from '../match-actions.mjs';

const hash = (token) => createHash('sha256').update(token).digest();
const TTL = 24 * 60 * 60 * 1000;

export class RoomStore {
  constructor(filename) {
    this.db = new DatabaseSync(filename);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      PRAGMA cache_size = -2048;
      PRAGMA max_page_count = 16384;
      CREATE TABLE IF NOT EXISTS rooms (
        id TEXT PRIMARY KEY, token_hash BLOB NOT NULL,
        match_id TEXT NOT NULL, revision INTEGER NOT NULL,
        match_json TEXT NOT NULL, expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS commands (
        room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
        command_id TEXT NOT NULL,
        PRIMARY KEY (room_id, command_id)
      );
    `);
  }

  cleanup(now = Date.now()) {
    this.db.prepare('DELETE FROM rooms WHERE expires_at <= ?').run(now);
  }

  snapshot(row) {
    return { roomId: row.id, matchId: row.match_id, revision: row.revision, match: JSON.parse(row.match_json) };
  }

  create(match) {
    if (!validMatch(match)) throw new Error('INVALID_MATCH');
    this.cleanup();
    if (this.db.prepare('SELECT COUNT(*) AS total FROM rooms').get().total >= 100) throw new Error('CAPACITY');
    const id = randomBytes(16).toString('base64url');
    const token = randomBytes(32).toString('base64url');
    const clean = structuredClone({ ...match, paused: false, started: true });
    delete clean.sharedMatchId;
    this.db.prepare('INSERT INTO rooms VALUES (?, ?, ?, 0, ?, ?)').run(
      id, hash(token), randomUUID(), JSON.stringify(clean), Date.now() + TTL,
    );
    return { id, token, snapshot: this.get(id) };
  }

  get(id) {
    const row = this.db.prepare('SELECT * FROM rooms WHERE id = ? AND expires_at > ?').get(id, Date.now());
    return row ? this.snapshot(row) : null;
  }

  authenticate(id, token) {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(id) ||
      typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const row = this.db.prepare('SELECT * FROM rooms WHERE id = ? AND expires_at > ?').get(id, Date.now());
    if (!row || !timingSafeEqual(Buffer.from(row.token_hash), hash(token))) return null;
    return this.snapshot(row);
  }

  command(roomId, command) {
    if (!command || typeof command.id !== 'string' || !/^[a-zA-Z0-9-]{16,80}$/.test(command.id)) {
      return { error: 'INVALID_COMMAND' };
    }
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const state = this.get(roomId);
      if (!state) {
        this.db.exec('ROLLBACK');
        return { error: 'ROOM_EXPIRED' };
      }
      const duplicate = this.db.prepare('SELECT 1 FROM commands WHERE room_id = ? AND command_id = ?').get(roomId, command.id);
      if (duplicate) {
        this.db.exec('COMMIT');
        return { snapshot: state, ack: command.id };
      }
      const action = command.action;
      const matches = action && command.matchId === state.matchId &&
        Number.isSafeInteger(command.revision) && command.revision >= 0 &&
        command.revision <= state.revision && (action.type === 'point' || command.revision === state.revision);
      const next = matches && state.revision < 20000 ? applyAction(state.match, action) : null;
      if (!next || !validMatch(next)) {
        this.db.exec('ROLLBACK');
        return { snapshot: state, ack: command.id, rejected: true };
      }
      const matchId = action.type === 'start' ? randomUUID() : state.matchId;
      this.db.prepare('UPDATE rooms SET match_id = ?, revision = revision + 1, match_json = ?, expires_at = ? WHERE id = ?').run(
        matchId, JSON.stringify(next), Date.now() + TTL, roomId,
      );
      this.db.prepare('INSERT INTO commands VALUES (?, ?)').run(roomId, command.id);
      const snapshot = this.get(roomId);
      this.db.exec('COMMIT');
      return { snapshot, ack: command.id };
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }

  close() {
    this.db.close();
  }
}
