// The server's database: one SQLite file (Node's built-in driver), so there is nothing to install or set up.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS documents (
    name TEXT PRIMARY KEY,
    data BLOB NOT NULL,
    updated INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    at INTEGER NOT NULL,
    size INTEGER NOT NULL,
    data BLOB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS versions_by_name ON versions (name, at);
  CREATE TABLE IF NOT EXISTS blobs (
    hash TEXT PRIMARY KEY,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    data BLOB NOT NULL,
    created INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS push (
    endpoint TEXT PRIMARY KEY,
    subscription TEXT NOT NULL,
    time TEXT NOT NULL,
    tz TEXT NOT NULL,
    last_sent TEXT,
    created INTEGER NOT NULL
  );
`;

export function openDb(file) {
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  const statements = new Map();
  const prepared = (sql) => {
    let s = statements.get(sql);
    if (!s) statements.set(sql, (s = db.prepare(sql)));
    return s;
  };
  return {
    all: (sql, ...params) => prepared(sql).all(...params),
    get: (sql, ...params) => prepared(sql).get(...params),
    /** Runs a statement that changes something. Returns how many rows changed. */
    run: (sql, ...params) => Number(prepared(sql).run(...params).changes),
    /** Runs `f` as one transaction. */
    transaction(f) {
      db.exec('BEGIN');
      try {
        f();
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    close: () => db.close(),
  };
}
