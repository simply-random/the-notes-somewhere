// Document storage: one row per Yjs document, holding its full state. Documents are named "library",
// "page-<id>", and "notebook-<id>" / "section-<id>" / "sharepage-<id>" for items kept in a doc of their own.
import { existsSync, mkdirSync, readdirSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

const DOC_NAME = /^(library|(page|notebook|section|sharepage)-[A-Za-z0-9_-]{1,40})$/;
export const isDocName = (name) => DOC_NAME.test(name);

export function openStorage(db) {
  return {
    get: (name) => db.get('SELECT data FROM documents WHERE name = ?', name)?.data ?? null,
    put(name, state, updated = Date.now()) {
      db.run(
        `INSERT INTO documents (name, data, updated) VALUES (?, ?, ?)
         ON CONFLICT (name) DO UPDATE SET data = excluded.data, updated = excluded.updated`,
        name,
        Buffer.from(state),
        updated,
      );
    },
  };
}

/**
 * Brings in the notes of an older server, once, while this one is still empty: `file` is its notes.db, or
 * one of its daily backups. Those servers had accounts and named documents "<username>/<name>"; `user`
 * says whose notes to take when there are several. The file itself is not changed.
 */
export function importOld(db, store, file, user) {
  if (!existsSync(file) || db.get('SELECT 1 AS ok FROM documents LIMIT 1')) return;
  const old = new DatabaseSync(file, { readOnly: true });
  let rows;
  try {
    rows = old.prepare('SELECT name, data, updated FROM documents').all();
  } finally {
    old.close();
  }
  const split = (name) => {
    const i = name.indexOf('/');
    return i < 0 ? ['', name] : [name.slice(0, i), name.slice(i + 1)];
  };
  const users = [...new Set(rows.map((r) => split(r.name)[0]))];
  if (users.length > 1 && !users.includes(user)) {
    throw new Error(`${file} holds the notes of several users (${users.map((u) => u || '(none)').join(', ')}). Set IMPORT_USER to the one to bring in, or move the file away.`);
  }
  const from = users.length > 1 ? user : users[0];
  const mine = rows.filter((r) => split(r.name)[0] === from && isDocName(split(r.name)[1]));
  db.transaction(() => mine.forEach((r) => store.put(split(r.name)[1], r.data, Number(r.updated))));
  console.log(`Brought in ${mine.length} documents from ${file} (the file is kept; it is no longer used).`);
}

/**
 * The database and its backups were called "somewhere" before the app was renamed: gives them their new
 * names, once. Opening and closing the old database first folds its -wal file (the latest changes) into it.
 */
export function moveOldDb(dataDir) {
  const from = join(dataDir, 'somewhere.db');
  const to = join(dataDir, 'finally.db');
  if (existsSync(from) && existsSync(to)) {
    console.warn(`Using ${to}. The older ${from} is also there and is not used.`);
  } else if (existsSync(from)) {
    const old = new DatabaseSync(from);
    try {
      old.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } finally {
      old.close();
    }
    // Closing the last connection removes the -wal file, so one that is still there means another is open.
    if (existsSync(`${from}-wal`)) throw new Error(`${from} is in use. Stop the server that is still running, then start this one.`);
    renameSync(from, to);
    console.log(`Renamed ${from} to ${to}.`);
  }
  const dir = join(dataDir, 'backups');
  if (!existsSync(dir)) return;
  for (const f of readdirSync(dir)) {
    const day = /^somewhere-(\d{4}-\d{2}-\d{2}\.db)$/.exec(f)?.[1];
    if (day && !existsSync(join(dir, `finally-${day}`))) renameSync(join(dir, f), join(dir, `finally-${day}`));
  }
}

/** Daily backup in DATA_DIR/backups as finally-YYYY-MM-DD.db (a copy of the whole database), the last `keep` kept. */
export function backup(db, dataDir, keep = 14) {
  const dir = join(dataDir, 'backups');
  const file = join(dir, `finally-${new Date().toISOString().slice(0, 10)}.db`);
  const tmp = `${file}.tmp`;
  try {
    mkdirSync(dir, { recursive: true });
    if (existsSync(file)) return;
    if (existsSync(tmp)) unlinkSync(tmp);
    db.run('VACUUM INTO ?', tmp);
    renameSync(tmp, file);
    const old = readdirSync(dir).filter((f) => /^finally-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
    for (const f of old.slice(0, Math.max(0, old.length - keep))) unlinkSync(join(dir, f));
    console.log(`Backup written: ${file}`);
  } catch (err) {
    console.error('Backup failed:', err);
  }
}

// ---- Page history ----
//
// Before a page is saved, its stored state goes into the versions table (gzipped) when that state has
// been left alone for QUIET_MS (the end of a spell of editing), or when the last version is older than
// EVERY_MS (long editing sessions). So each version is how the page looked at a moment it was at rest.
// Versions are thinned out with age (prune) and kept for VERSION_DAYS.

const QUIET_MS = 5 * 60_000;
const EVERY_MS = 30 * 60_000;
export const VERSION_DAYS = 90;

export function openHistory(db) {
  /** Copies the stored state of a page into the versions table, unless that state is already there. */
  async function keep(name, force = false) {
    if (!name.startsWith('page-')) return false;
    const row = db.get('SELECT data, updated FROM documents WHERE name = ?', name);
    if (!row) return false;
    const lastAt = Number(db.get('SELECT MAX(at) AS at FROM versions WHERE name = ?', name)?.at ?? 0);
    if (row.updated <= lastAt) return false; // this state is the newest version already
    const now = Date.now();
    if (!force && now - row.updated < QUIET_MS && now - lastAt < EVERY_MS) return false;
    db.run('INSERT INTO versions (name, at, size, data) VALUES (?, ?, ?, ?)', name, row.updated, row.data.length, await gzipAsync(row.data));
    return true;
  }

  return {
    /** Called before a page is saved: keeps the state being replaced when it's worth keeping. */
    beforeSave: (name) => keep(name).catch((err) => console.error('Keeping a page version failed:', err.message)),
    /** Keeps the current state now (before a restore). */
    keepNow: (name) => keep(name, true),
    list: (name) => db.all('SELECT id, at, size FROM versions WHERE name = ? ORDER BY at DESC LIMIT 500', name),
    async get(name, id) {
      const row = db.get('SELECT data FROM versions WHERE id = ? AND name = ?', id, name);
      return row ? await gunzipAsync(row.data) : null;
    },
    /** Deletes every version of a page (its content is now sealed; the versions hold it in the clear). */
    purge: (name) => db.run('DELETE FROM versions WHERE name = ?', name),
    /**
     * Keeps every version from the last 2 days, one per hour for 2 weeks, one per day up to VERSION_DAYS,
     * and deletes the rest.
     */
    prune() {
      const now = Date.now();
      const doomed = [];
      const seen = new Set();
      for (const { id, name, at } of db.all('SELECT id, name, at FROM versions WHERE at < ? ORDER BY name, at DESC', now - 2 * 86400_000)) {
        const age = now - at;
        const bucket = age < 14 * 86400_000 ? Math.floor(at / 3600_000) : `d${Math.floor(at / 86400_000)}`;
        const key = `${name} ${bucket}`;
        if (age > VERSION_DAYS * 86400_000 || seen.has(key)) doomed.push(id);
        else seen.add(key);
      }
      db.transaction(() => doomed.forEach((id) => db.run('DELETE FROM versions WHERE id = ?', id)));
      if (doomed.length) console.log(`Page history: removed ${doomed.length} old versions.`);
    },
  };
}
