import { LOCAL_ONLY } from './mode';
import { useEffect, useState } from 'react';

/**
 * Content-addressed binary blob cache (IndexedDB `notes-blobs` + `/api/blobs/<sha256>`).
 * References stored inside Yjs docs are `blob:<sha256>` (or `eblob:<sha256>:<ivBase64>` when
 * encrypted for a password-protected section), keeping Yjs documents small and avoiding the
 * WebSocket payload ceiling on large PDFs and attachments.
 */

const DB_NAME = 'notes-blobs';
const STORE = 'blobs';
const BLOB_RE = /^blob:([0-9a-f]{64})$/;
const EBLOB_RE = /^eblob:([0-9a-f]{64}):([A-Za-z0-9+/=]+)$/;

interface BlobRecord {
  hash: string;
  mime: string;
  bytes: ArrayBuffer;
  uploaded: boolean;
}

export const isBlobRef = (s: string | undefined | null): s is string => !!s && (BLOB_RE.test(s) || EBLOB_RE.test(s));

export function parseBlobRef(ref: string): { kind: 'blob'; hash: string } | { kind: 'eblob'; hash: string; iv: string } | null {
  const m1 = BLOB_RE.exec(ref);
  if (m1) return { kind: 'blob', hash: m1[1] };
  const m2 = EBLOB_RE.exec(ref);
  if (m2) return { kind: 'eblob', hash: m2[1], iv: m2[2] };
  return null;
}

let dbPromise: Promise<IDBDatabase> | null = null;
function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 2);
    req.onupgradeneeded = (e) => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'hash' });
      // Version 1 went with a server that had accounts: offer every file to the new one, which may not have it.
      else if (e.oldVersion === 1) {
        const all = req.transaction!.objectStore(STORE).openCursor();
        all.onsuccess = () => {
          if (!all.result) return;
          all.result.update({ ...all.result.value, uploaded: false });
          all.result.continue();
        };
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

async function idbGet(hash: string): Promise<BlobRecord | undefined> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).get(hash);
    req.onsuccess = () => resolve(req.result as BlobRecord | undefined);
    req.onerror = () => reject(req.error);
  });
}

async function idbPut(rec: BlobRecord): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(rec);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbAllPending(): Promise<BlobRecord[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).getAll();
    req.onsuccess = () => resolve(((req.result as BlobRecord[]) ?? []).filter((r) => !r.uploaded));
    req.onerror = () => reject(req.error);
  });
}

function toB64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromB64(b64: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(s.length));
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  return `data:${mime || 'application/octet-stream'};base64,${toB64(bytes)}`;
}

export async function dataUrlToBytes(dataUrl: string): Promise<{ bytes: Uint8Array<ArrayBuffer>; mime: string }> {
  const m = /^data:([^;,]*)(?:;([^,]*))?,([\s\S]*)$/i.exec(dataUrl);
  if (m && m[2]?.toLowerCase() === 'base64') {
    return { bytes: fromB64(m[3]), mime: m[1] || 'application/octet-stream' };
  }
  const blob = await (await fetch(dataUrl)).blob();
  const ab = await blob.arrayBuffer();
  return { bytes: new Uint8Array(ab), mime: blob.type || 'application/octet-stream' };
}

async function uploadRecord(rec: BlobRecord): Promise<void> {
  if (LOCAL_ONLY) return;
  try {
    const head = await fetch(`/api/blobs/${rec.hash}`, { method: 'HEAD' });
    if (head.ok) {
      await idbPut({ ...rec, uploaded: true });
      return;
    }
    if (head.status !== 404) return;
    const put = await fetch(`/api/blobs/${rec.hash}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Blob-Mime': rec.mime,
      },
      body: rec.bytes,
    });
    if (put.ok) await idbPut({ ...rec, uploaded: true });
  } catch {
    // Offline: retried on next syncPendingBlobs().
  }
}

/** Stores bytes in IndexedDB (encrypting for locked sections when `encryptKey` is given) and queues server upload. */
export async function putBlob(bytes: Uint8Array<ArrayBuffer>, mime: string, encryptKey?: CryptoKey | null): Promise<string> {
  const cleanMime = (mime || 'application/octet-stream').split(';')[0].trim().slice(0, 120) || 'application/octet-stream';
  if (!crypto?.subtle) return bytesToDataUrl(bytes, cleanMime);

  if (encryptKey) {
    const mimeBytes = new TextEncoder().encode(cleanMime);
    const packed = new Uint8Array(new ArrayBuffer(1 + mimeBytes.length + bytes.length));
    packed[0] = Math.min(255, mimeBytes.length);
    packed.set(mimeBytes.subarray(0, 255), 1);
    packed.set(bytes, 1 + packed[0]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, encryptKey, packed));
    const hash = await sha256Hex(cipher);
    const rec: BlobRecord = { hash, mime: 'application/octet-stream', bytes: cipher.buffer.slice(0), uploaded: false };
    await idbPut(rec);
    void uploadRecord(rec);
    return `eblob:${hash}:${toB64(iv)}`;
  }

  const hash = await sha256Hex(bytes);
  const existing = await idbGet(hash);
  if (!existing) {
    const rec: BlobRecord = { hash, mime: cleanMime, bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), uploaded: false };
    await idbPut(rec);
    void uploadRecord(rec);
  } else if (!existing.uploaded) {
    void uploadRecord(existing);
  }
  return `blob:${hash}`;
}

export async function putDataUrlAsBlob(dataUrl: string, mime?: string, encryptKey?: CryptoKey | null): Promise<string> {
  const parsed = await dataUrlToBytes(dataUrl);
  return putBlob(parsed.bytes, mime || parsed.mime, encryptKey);
}

/** Resolves a `blob:` / `eblob:` reference (or inline `data:` URL) into raw bytes and MIME type. */
export async function resolveBlobBytes(ref: string, decryptKey?: CryptoKey | null): Promise<{ bytes: Uint8Array<ArrayBuffer>; mime: string }> {
  const p = parseBlobRef(ref);
  if (!p) return dataUrlToBytes(ref);
  let rec = await idbGet(p.hash);
  if (!rec) {
    if (LOCAL_ONLY) throw new Error('File not found on this device');
    const res = await fetch(`/api/blobs/${p.hash}`);
    if (!res.ok) throw new Error('File not found on server');
    const ab = await res.arrayBuffer();
    const mime = res.headers.get('X-Blob-Mime') || 'application/octet-stream';
    rec = { hash: p.hash, mime, bytes: ab, uploaded: true };
    await idbPut(rec);
  }
  if (p.kind === 'blob') return { bytes: new Uint8Array(rec.bytes), mime: rec.mime };
  if (!decryptKey) throw new Error('Section is locked');
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(p.iv) }, decryptKey, rec.bytes));
  const mimeLen = plain[0] ?? 0;
  const mime = new TextDecoder().decode(plain.subarray(1, 1 + mimeLen)) || 'application/octet-stream';
  return { bytes: plain.slice(1 + mimeLen), mime };
}

const urlCache = new Map<string, string>();

/** Resolves a `blob:` / `eblob:` reference to an object URL (returns `ref` as-is for `data:` URLs). */
export async function resolveBlobUrl(ref: string, decryptKey?: CryptoKey | null): Promise<string> {
  if (!isBlobRef(ref)) return ref;
  const cached = urlCache.get(ref);
  if (cached) return cached;
  const { bytes, mime } = await resolveBlobBytes(ref, decryptKey);
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  urlCache.set(ref, url);
  return url;
}

/** Resolves a `blob:` / `eblob:` reference into a `data:` URL. */
export async function resolveBlobDataUrl(ref: string, decryptKey?: CryptoKey | null): Promise<string> {
  if (!isBlobRef(ref)) return ref;
  const { bytes, mime } = await resolveBlobBytes(ref, decryptKey);
  return bytesToDataUrl(bytes, mime);
}

/** Exports a raw blob from local cache/server for self-contained JSON backups. */
export async function exportBlobRaw(hash: string): Promise<{ mime: string; data: string } | null> {
  let rec = await idbGet(hash);
  if (!rec) {
    if (LOCAL_ONLY) return null;
    try {
      const res = await fetch(`/api/blobs/${hash}`);
      if (!res.ok) return null;
      const ab = await res.arrayBuffer();
      const mime = res.headers.get('X-Blob-Mime') || 'application/octet-stream';
      rec = { hash, mime, bytes: ab, uploaded: true };
      await idbPut(rec);
    } catch {
      return null;
    }
  }
  return { mime: rec.mime, data: toB64(new Uint8Array(rec.bytes)) };
}

/** Imports a raw blob from a backup into local IndexedDB for upload. */
export async function importBlobRaw(hash: string, mime: string, base64Data: string): Promise<void> {
  if (!/^[0-9a-f]{64}$/.test(hash)) return;
  const existing = await idbGet(hash);
  if (existing) return;
  const bytes = fromB64(base64Data);
  await idbPut({ hash, mime: mime || 'application/octet-stream', bytes: bytes.buffer, uploaded: false });
}

let syncingBlobs = false;
/** Uploads any locally created blobs that have not reached the server yet. */
export async function syncPendingBlobs(): Promise<void> {
  if (LOCAL_ONLY || syncingBlobs) return;
  syncingBlobs = true;
  try {
    const pending = await idbAllPending();
    for (const rec of pending) await uploadRecord(rec);
  } catch {
    // Retry on next reconnect.
  } finally {
    syncingBlobs = false;
  }
}

/** React hook resolving `blob:` / `eblob:` references to displayable URLs. */
export function useBlobUrl(ref: string | undefined, decryptKey?: CryptoKey | null): string | undefined {
  const [resolved, setResolved] = useState<{ ref: string; url: string } | null>(null);
  const needsAsync = !!ref && isBlobRef(ref);
  useEffect(() => {
    if (!ref || !isBlobRef(ref)) return;
    let alive = true;
    resolveBlobUrl(ref, decryptKey)
      .then((url) => alive && setResolved({ ref, url }))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [ref, decryptKey]);
  if (!needsAsync) return ref;
  return resolved?.ref === ref ? resolved.url : undefined;
}
