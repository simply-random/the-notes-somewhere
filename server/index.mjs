// The Notes, Finally sync server: serves the built app (dist/) and the Yjs sync endpoint (/sync) on one port.
//
//   npm start
//
// There is no sign-in: everyone who can reach the server shares the same notes. That is why it only
// answers this computer unless HOST says otherwise.
//
// Settings, all optional (environment or server/.env):
//   HOST          default 127.0.0.1 (this computer only); 0.0.0.0 for every network this computer is on
//   PORT          default 8443
//   ALLOWED_HOSTS other names the server is opened by, comma separated (IP addresses, localhost and this
//                 computer's name always work)
//   DATA_DIR      default server/data: the database (finally.db), its daily backups and the push keys
//   TLS_CERT, TLS_KEY   PEM files; default server/certs/server.crt + server.key when present.
//                       Without them the server runs plain HTTP (fine on this computer, but phones
//                       only install the app and keep it working offline over HTTPS).
//   PUSH_SUBJECT  contact for the push services, "mailto:you@example.com" or an https URL.
//   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY  the push key pair; by default one is made on the first start and
//                 kept in DATA_DIR/push-keys.json.
//   IMPORT_USER   whose notes to bring in from an older server's DATA_DIR/notes.db (see storage.mjs)
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import crossws from 'crossws/adapters/node';
import sirv from 'sirv';
import { Hocuspocus } from '@hocuspocus/server';
import { Database } from '@hocuspocus/extension-database';
import { createGuard } from './access.mjs';
import { openDb } from './db.mjs';
import { backup, importOld, isDocName, moveOldDb, openHistory, openStorage } from './storage.mjs';
import { docFrom, openPush } from './push.mjs';
import { MAX_BLOB_BYTES, openBlobs } from './blobs.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');

const PORT = Number(process.env.PORT || 8443);
const HOST = process.env.HOST || '127.0.0.1';
const DATA_DIR = resolve(process.env.DATA_DIR || join(here, 'data'));
const CERT = process.env.TLS_CERT || join(here, 'certs', 'server.crt');
const KEY = process.env.TLS_KEY || join(here, 'certs', 'server.key');
const DIST = join(root, 'dist');

if (!existsSync(join(DIST, 'index.html'))) {
  console.error('dist/ is missing: run "npm run build" first');
  process.exit(1);
}

const allowed = createGuard(process.env.ALLOWED_HOSTS);
let db, store, history, push, blobs;
try {
  moveOldDb(DATA_DIR);
  db = openDb(join(DATA_DIR, 'finally.db'));
  store = openStorage(db);
  importOld(db, store, join(DATA_DIR, 'notes.db'), process.env.IMPORT_USER);
  history = openHistory(db);
  blobs = openBlobs(db);
  push = openPush(db, process.env, DATA_DIR, {
    // The sync server's copy of a doc is the newest; `hocuspocus` is set up below, before any request.
    readDoc: (name) => {
      const live = hocuspocus.documents.get(name);
      if (live) return { doc: live, live: true };
      const doc = docFrom(store.get(name));
      return doc ? { doc, live: false } : null;
    },
  });
} catch (err) {
  console.error(`Cannot open the notes: ${err.message}`);
  process.exit(1);
}
backup(db, DATA_DIR);
setInterval(() => backup(db, DATA_DIR), 3600 * 1000).unref();
const prune = () => {
  try {
    history.prune();
  } catch (err) {
    console.error('Pruning page history failed:', err.message);
  }
};
prune();
setInterval(prune, 6 * 3600 * 1000).unref();

// Saves in progress, so a shutdown waits for them.
const saving = new Set();

const hocuspocus = new Hocuspocus({
  quiet: true,
  debounce: 2000,
  maxDebounce: 10000,
  extensions: [
    new Database({
      fetch: ({ documentName }) => store.get(documentName),
      store: ({ documentName, state }) => {
        const p = history.beforeSave(documentName).then(() => store.put(documentName, state));
        saving.add(p);
        return p.finally(() => saving.delete(p));
      },
    }),
  ],
  async onAuthenticate({ documentName }) {
    if (!isDocName(documentName)) throw new Error('No such document');
  },
});

// WebSocket wiring, as in @hocuspocus/server's own Server class (which only does plain HTTP).
const ws = crossws({
  serverOptions: { maxPayload: 32 * 1024 * 1024 },
  hooks: {
    open(peer) {
      const conn = hocuspocus.handleConnection(peer.websocket, peer.request);
      peer._hocuspocus = conn;
      peer.websocket.on?.('pong', () => conn.touch());
    },
    message(peer, message) {
      peer._hocuspocus?.handleMessage(message.uint8Array());
    },
    close(peer, event) {
      peer._hocuspocus?.handleClose({ code: event.code, reason: event.reason });
    },
    error(peer, error) {
      console.error('WebSocket error', peer.id, error);
    },
  },
});

const tls = existsSync(CERT) && existsSync(KEY);

const securityHeaders = (res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  if (tls) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
};

// The app: hashed assets are cached for good; index.html and the service worker never.
const assets = sirv(DIST, {
  single: true,
  etag: true,
  setHeaders(res, pathname) {
    securityHeaders(res);
    if (pathname.startsWith('/assets/')) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    else res.setHeader('Cache-Control', 'no-cache');
  },
});

const json = (res, status, body) => {
  securityHeaders(res);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
};

const send = (res, status, body, type) => {
  securityHeaders(res);
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(body);
};

function parseUrl(raw) {
  try {
    return new URL(raw || '/', 'http://x');
  } catch {
    return null;
  }
}

/** The request's JSON body (at most `max` bytes). */
function readJson(req, max = 4096) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      bytes += chunk.length;
      if (bytes > max) {
        const err = new Error('Request too large');
        err.status = 413;
        fail(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        const parsed = JSON.parse(text || '{}');
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new SyntaxError('Expected object');
        settled = true;
        resolve(parsed);
      } catch (err) {
        fail(err);
      }
    });
    req.on('error', fail);
    req.on('close', () => fail(new Error('Request aborted')));
  });
}

/** Flushes pending debounced store and waits for any active saveMutex on `name` to finish. */
async function flushDoc(name) {
  try {
    if (hocuspocus.debouncer?.executeNow) await hocuspocus.debouncer.executeNow(`onStoreDocument-${name}`);
    else hocuspocus.flushPendingStores();
  } catch {
    hocuspocus.flushPendingStores();
  }
  const doc = hocuspocus.documents.get(name);
  if (doc?.saveMutex?.runExclusive) await doc.saveMutex.runExclusive(async () => {});
  await Promise.allSettled([...saving]);
}

/**
 * Page history:
 *   GET  /api/history/<pageId>        → [{id, at, size}], newest first
 *   GET  /api/history/<pageId>/<id>   → that version's Yjs state (binary)
 *   POST /api/history/<pageId>/keep   → keeps the page's current state as a version (before a restore)
 *   POST /api/history/<pageId>/purge  → deletes the page's versions (its section was password protected)
 */
async function pageHistory(req, res, path) {
  const m = /^\/api\/history\/([A-Za-z0-9_-]{1,40})(?:\/(\d{1,15}|keep|purge))?$/.exec(path);
  if (!m) return json(res, 404, { error: 'Not found' });
  try {
    const name = `page-${m[1]}`;
    if (m[2] === 'keep') {
      if (req.method !== 'POST') return json(res, 405, { error: 'Use POST' });
      // Changes not yet written to the database are written first, so they are in the version.
      await flushDoc(name);
      return json(res, 200, { kept: await history.keepNow(name) });
    }
    if (m[2] === 'purge') {
      if (req.method !== 'POST') return json(res, 405, { error: 'Use POST' });
      // The sealed state is written first: saving it keeps the state before it (in the clear) as a
      // version, which is then deleted with the rest.
      await flushDoc(name);
      return json(res, 200, { deleted: await history.purge(name) });
    }
    if (req.method !== 'GET') return json(res, 405, { error: 'Use GET' });
    if (!m[2]) return json(res, 200, await history.list(name));
    const data = await history.get(name, Number(m[2]));
    return data ? send(res, 200, data, 'application/octet-stream') : json(res, 404, { error: 'No such version' });
  } catch (err) {
    console.error('Page history request failed:', err);
    json(res, 503, { error: 'The server could not do that. Its log says why.' });
  }
}

/**
 * Due-date reminders by push:
 *   GET  /api/push/key          → {key}: the server's public key, to subscribe with
 *   POST /api/push/subscribe    {subscription, time: 'HH:MM', tz, sentToday}: this device wants reminders
 *   POST /api/push/unsubscribe  {endpoint}
 *   POST /api/push/test         {endpoint}: sends a test notification to this device
 */
async function pushApi(req, res, path) {
  try {
    if (path === '/api/push/key' && req.method === 'GET') return json(res, 200, { key: push.publicKey });
    if (req.method !== 'POST') return json(res, 405, { error: 'Use POST' });
    const body = await readJson(req, 8192).catch(() => null);
    if (!body) return json(res, 400, { error: 'Bad request' });
    if (path === '/api/push/subscribe') {
      const error = await push.subscribe(body);
      return error ? json(res, 400, { error }) : json(res, 200, { ok: true });
    }
    if (path === '/api/push/unsubscribe') {
      await push.unsubscribe(body.endpoint);
      return json(res, 200, { ok: true });
    }
    if (path === '/api/push/test') {
      const error = await push.test(body.endpoint);
      return error ? json(res, 502, { error }) : json(res, 200, { ok: true });
    }
    return json(res, 404, { error: 'Not found' });
  } catch (err) {
    console.error('Push request failed:', err);
    json(res, 503, { error: 'The server could not do that. Its log says why.' });
  }
}

function readBinary(req, max = MAX_BLOB_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      bytes += chunk.length;
      if (bytes > max) {
        const err = new Error('Blob too large');
        err.status = 413;
        fail(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', fail);
    req.on('close', () => fail(new Error('Request aborted')));
  });
}

/**
 * Content-addressed binary blobs:
 *   HEAD /api/blobs/<sha256>  → 200 if present, 404 otherwise
 *   GET  /api/blobs/<sha256>  → raw bytes (Content-Type: application/octet-stream, X-Blob-Mime)
 *   PUT  /api/blobs/<sha256>  → stores bytes after verifying SHA-256
 */
async function blobsApi(req, res, path) {
  const m = /^\/api\/blobs\/([0-9a-f]{64})$/.exec(path);
  if (!m) return json(res, 404, { error: 'Not found' });
  const hash = m[1];
  try {
    if (req.method === 'HEAD') {
      const ok = await blobs.has(hash);
      securityHeaders(res);
      res.writeHead(ok ? 200 : 404);
      res.end();
      return;
    }
    if (req.method === 'GET') {
      const item = await blobs.get(hash);
      if (!item) return json(res, 404, { error: 'Not found' });
      securityHeaders(res);
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'X-Blob-Mime': item.mime,
        'Cache-Control': 'private, max-age=31536000, immutable',
      });
      res.end(item.data);
      return;
    }
    if (req.method === 'PUT') {
      const buf = await readBinary(req, MAX_BLOB_BYTES);
      const mime = req.headers['x-blob-mime'] || req.headers['content-type'] || 'application/octet-stream';
      await blobs.put(hash, mime, buf);
      return json(res, 200, { ok: true, hash, size: buf.length });
    }
    return json(res, 405, { error: 'Use GET, HEAD or PUT' });
  } catch (err) {
    if (err?.status === 413) return json(res, 413, { error: 'File too large' });
    if (err?.status === 400) return json(res, 400, { error: err.message });
    console.error('Blob request failed:', err);
    json(res, 503, { error: 'The server could not do that. Its log says why.' });
  }
}

const handler = (req, res) => {
  const url = parseUrl(req.url);
  if (!url) return json(res, 400, { error: 'Bad request' });
  const path = url.pathname;
  if (!allowed(req)) return json(res, 403, { error: 'This address is not allowed. If it is yours, add its name to ALLOWED_HOSTS.' });
  if (path.startsWith('/api/blobs/')) return void blobsApi(req, res, path);
  if (path.startsWith('/api/history/')) return void pageHistory(req, res, path);
  if (path.startsWith('/api/push/')) return void pushApi(req, res, path);
  if (path === '/healthz') {
    securityHeaders(res);
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
    return;
  }
  assets(req, res, () => {
    res.writeHead(404);
    res.end();
  });
};

const server = tls
  ? createHttpsServer({ cert: readFileSync(CERT), key: readFileSync(KEY) }, handler)
  : createHttpServer(handler);

server.on('upgrade', (req, socket, head) => {
  const url = parseUrl(req.url);
  if (!url || url.pathname !== '/sync' || !allowed(req)) {
    socket.destroy();
    return;
  }
  ws.handleUpgrade(req, socket, head);
});

server.listen(PORT, HOST, () => {
  const scheme = tls ? 'https' : 'http';
  const local = /^(127\.|::1$|localhost$)/.test(HOST);
  console.log(`The Notes, Finally is at ${scheme}://${local || HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}  (notes in ${DATA_DIR})`);
  if (!local) console.warn('Open to the network, with no sign-in: everyone who can reach this address can read and change every note.');
  if (!tls && !local) console.log('No certificate found: plain HTTP. Run "npm run server:cert -- <hostname or IP>" for HTTPS.');
});
// Due-date reminders: checked once a minute.
setInterval(() => void push.tick(), 60_000).unref();

let shuttingDown = false;
const shutdown = async () => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('Saving and shutting down…');
  server.close();
  hocuspocus.closeConnections();
  hocuspocus.flushPendingStores();
  const mutexes = [...hocuspocus.documents.values()]
    .map((doc) => doc.saveMutex?.runExclusive?.(async () => {}))
    .filter(Boolean);
  await Promise.race([Promise.allSettled([...mutexes, ...saving]), new Promise((r) => setTimeout(r, 10000))]);
  db.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
