// Content-addressed binary blob store for attachments, images and PDF printouts.
// Each blob is stored once by its SHA-256 hex digest, keeping Yjs documents small.
import { createHash } from 'node:crypto';

export const MAX_BLOB_BYTES = 16 * 1024 * 1024;

const cleanMime = (mime) => {
  const s = String(mime ?? '').split(';')[0].trim().toLowerCase();
  return /^[\w!#$&^.+/-]{1,120}$/.test(s) ? s : 'application/octet-stream';
};

const failure = (message, status) => Object.assign(new Error(message), { status });

export function openBlobs(db) {
  return {
    has: (hash) => !!db.get('SELECT 1 AS ok FROM blobs WHERE hash = ?', hash),
    get: (hash) => db.get('SELECT mime, data FROM blobs WHERE hash = ?', hash) ?? null,
    put(hash, mime, buf) {
      if (buf.length > MAX_BLOB_BYTES) throw failure('File too large', 413);
      if (createHash('sha256').update(buf).digest('hex') !== hash) throw failure('Hash mismatch', 400);
      db.run('INSERT OR IGNORE INTO blobs (hash, mime, size, data, created) VALUES (?, ?, ?, ?, ?)', hash, cleanMime(mime), buf.length, buf, Date.now());
    },
  };
}
