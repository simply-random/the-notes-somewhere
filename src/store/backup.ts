import * as Y from 'yjs';
import { allNodes, allTrees, closePage, libraryDoc, openPage, openTree, pageBlocks, pageFiles, storeState } from './docs';
import { exportBlobRaw, importBlobRaw, parseBlobRef, syncPendingBlobs } from './blobs';
import { createStore } from './hooks';

/**
 * Backup = Yjs state of the library, of notebooks in a doc of their own, and of every page, base64
 * in one JSON file. Importing
 * merges (Yjs updates are idempotent), so importing the same backup twice changes nothing.
 */

const EXPORTED_KEY = 'notes-exported';
const STARTED_KEY = 'notes-started';
const REMIND_AFTER_MS = 30 * 86400_000;

/** When notes were last exported on this device (ms), or 0. */
export const exportedStore = createStore(Number(localStorage.getItem(EXPORTED_KEY)) || 0);

/** True when the last export (or, before the first one, the first use of the app) was over 30 days ago. */
export function backupDue(exported: number, now = Date.now()): boolean {
  let since = exported || Number(localStorage.getItem(STARTED_KEY));
  if (!since) localStorage.setItem(STARTED_KEY, String((since = now)));
  return now - since > REMIND_AFTER_MS;
}

function toB64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromB64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

interface BackupFile {
  app: 'notes';
  version: 1;
  exported: string;
  library: string;
  /** Notebooks/sections/pages in a doc of their own, by id. */
  notebooks?: Record<string, string>;
  pages: Record<string, string>;
  /** Binary blobs referenced by `blob:` / `eblob:` pointers, keyed by SHA-256 hex digest. */
  blobs?: Record<string, { mime: string; data: string }>;
}

export async function exportBackup(): Promise<void> {
  const pages: Record<string, string> = {};
  const blobHashes = new Set<string>();
  const collectRef = (ref: string | undefined) => {
    const p = ref ? parseBlobRef(ref) : null;
    if (p) blobHashes.add(p.hash);
  };
  for (const n of allNodes().filter((n) => n.kind === 'page')) {
    const h = openPage(n.id);
    try {
      await h.ready;
      if (h.sync) await h.sync.synced(15000);
      pages[n.id] = toB64(Y.encodeStateAsUpdate(h.doc));
      for (const b of pageBlocks(h.doc).values()) collectRef(b.src);
      for (const f of pageFiles(h.doc).values()) collectRef(f);
    } finally {
      closePage(n.id);
    }
  }
  const blobs: Record<string, { mime: string; data: string }> = {};
  for (const hash of blobHashes) {
    const raw = await exportBlobRaw(hash);
    if (raw) blobs[hash] = raw;
  }
  const file: BackupFile = {
    app: 'notes',
    version: 1,
    exported: new Date().toISOString(),
    library: toB64(Y.encodeStateAsUpdate(libraryDoc)),
    notebooks: Object.fromEntries(allTrees().filter((t) => t.notebook).map((t) => [t.notebook!, toB64(Y.encodeStateAsUpdate(t.doc))])),
    pages,
    ...(Object.keys(blobs).length ? { blobs } : {}),
  };
  const blob = new Blob([JSON.stringify(file)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `notes-backup-${file.exported.slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  const now = Date.now();
  localStorage.setItem(EXPORTED_KEY, String(now));
  exportedStore.set(now);
}

export async function importBackup(file: File): Promise<number> {
  const data = JSON.parse(await file.text()) as BackupFile;
  if (!data || data.app !== 'notes' || data.version !== 1 || typeof data.library !== 'string' || !data.pages || typeof data.pages !== 'object') {
    throw new Error('Not a notes backup file');
  }
  if (data.blobs && typeof data.blobs === 'object') {
    for (const [hash, item] of Object.entries(data.blobs)) {
      if (item && typeof item.data === 'string') await importBlobRaw(hash, item.mime || 'application/octet-stream', item.data);
    }
  }
  Y.applyUpdate(libraryDoc, fromB64(data.library));
  const sharedMap = libraryDoc.getMap<{ id: string; kind?: 'notebook' | 'section' | 'page' }>('shared');
  for (const [nb, b64] of Object.entries(data.notebooks ?? {})) {
    if (typeof b64 !== 'string') continue;
    const t = await openTree(nb, sharedMap.get(nb)?.kind);
    Y.applyUpdate(t.doc, fromB64(b64));
  }
  for (const [id, b64] of Object.entries(data.pages)) {
    if (typeof b64 !== 'string') continue;
    const h = openPage(id);
    try {
      await h.ready;
      Y.applyUpdate(h.doc, fromB64(b64));
      if (h.persistence) await storeState(h.persistence, true);
    } finally {
      closePage(id);
    }
  }
  void syncPendingBlobs();
  return Object.keys(data.pages).length;
}
