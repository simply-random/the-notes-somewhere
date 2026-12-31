import { LOCAL_ONLY } from './mode';
import * as Y from 'yjs';
import { closePage, findNode, openPage, pageBlocks, pageFiles, pageOcr, pageStrokes, storeState, writeNode, type NodeData, type PageHandle } from './docs';
import { createStore } from './hooks';
import { restoreInto } from './history';
import { clearClip } from './clip';
import { api } from './api';


/**
 * Password-protected sections. Each page of a locked section is stored sealed: the page doc holds only
 * `sealed` {iv, data}, the page's real Yjs state encrypted with AES-GCM under a key made from the
 * password (PBKDF2). The server and this device's storage see only that; page titles stay readable.
 *
 * While the section is unlocked, an open page is decrypted into a doc in memory; edits there are sealed
 * again and written back (a second device's edits merge in, as both are the same Yjs doc underneath).
 * The key is kept in memory only, and forgotten after LOCK_AFTER_MS without use, or on "Lock now".
 */

export interface LockInfo {
  /** PBKDF2 salt, base64. */
  salt: string;
  /** PBKDF2 rounds. */
  iter: number;
  /** A known text sealed with the key, to tell a wrong password. */
  check: Sealed;
  /** Kept during a password change until every page is re-sealed. */
  prev?: LockInfo;
}

export interface Sealed {
  iv: string;
  data: string;
}

const ITERATIONS = 310_000;
const CHECK_TEXT = 'notes-lock-v1';
export const LOCK_AFTER_MS = 10 * 60_000;

function toB64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromB64(b64: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

async function deriveKey(password: string, salt: Uint8Array<ArrayBuffer>, iter: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, base, { name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
}

export async function seal(key: CryptoKey, bytes: Uint8Array<ArrayBuffer>): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes));
  return { iv: toB64(iv), data: toB64(data) };
}

export async function unseal(key: CryptoKey, s: Sealed): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(s.iv) }, key, fromB64(s.data)));
}

async function makeLock(password: string): Promise<{ info: LockInfo; key: CryptoKey }> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveKey(password, salt, ITERATIONS);
  const check = await seal(key, new TextEncoder().encode(CHECK_TEXT));
  return { info: { salt: toB64(salt), iter: ITERATIONS, check }, key };
}

// ---- Keys of unlocked sections (memory only) ----

const keys = new Map<string, { key: CryptoKey; used: number }>();
/** Bumped when a section is locked or unlocked, so views follow. */
export const lockStore = createStore(0);
const changed = () => lockStore.set(lockStore.get() + 1);

/** The lock of a section, or of the section a page is in. */
export function lockOf(id: string | null | undefined): { section: NodeData; info: LockInfo } | null {
  let n = findNode(id);
  if (n?.kind === 'page') n = findNode(n.parent);
  return n?.kind === 'section' && n.lock ? { section: n, info: n.lock as LockInfo } : null;
}

export const isLocked = (id: string | null | undefined) => !!lockOf(id);

/** The key of an unlocked section (does not refresh the auto-lock timer; use `touchLock` on activity). */
export function keyOf(id: string | null | undefined): CryptoKey | null {
  const l = lockOf(id);
  const k = l && keys.get(l.section.id);
  return k ? k.key : null;
}

/** Records user activity on an unlocked section so it stays unlocked longer. */
export function touchLock(id: string | null | undefined): void {
  const l = lockOf(id);
  const k = l && keys.get(l.section.id);
  if (k) k.used = Date.now();
}

export const isUnlocked = (id: string | null | undefined) => {
  const l = lockOf(id);
  return !!l && keys.has(l.section.id);
};

/** Unlocks a section with its password. False for a wrong password. */
export async function unlockSection(sectionId: string, password: string): Promise<boolean> {
  const l = lockOf(sectionId);
  if (!l) return true;
  if (!Number.isInteger(l.info.iter) || l.info.iter < 1000 || l.info.iter > 2_000_000) return false;
  const key = await deriveKey(password, fromB64(l.info.salt), l.info.iter);
  try {
    const text = new TextDecoder().decode(await unseal(key, l.info.check));
    if (text !== CHECK_TEXT) return false;
  } catch {
    return false;
  }
  keys.set(l.section.id, { key, used: Date.now() });
  changed();
  return true;
}

export function lockNow(sectionId?: string): void {
  const id = sectionId ? (lockOf(sectionId)?.section.id ?? sectionId) : undefined;
  if (id) keys.delete(id);
  else keys.clear();
  clearClip();
  changed();
}

// Sections not used for a while lock again.
setInterval(() => {
  const now = Date.now();
  let any = false;
  for (const [id, k] of keys) {
    if (now - k.used > LOCK_AFTER_MS) {
      keys.delete(id);
      any = true;
    }
  }
  if (any) {
    clearClip();
    changed();
  }
}, 30_000);

// ---- Sealing page docs ----

export const sealedMap = (doc: Y.Doc) => doc.getMap<string>('sealed');
export const sealedLog = (doc: Y.Doc) => doc.getArray<Sealed>('sealedLog');

export function sealedOf(doc: Y.Doc): Sealed | null {
  const m = sealedMap(doc);
  const iv = m.get('iv');
  const data = m.get('data');
  return iv && data ? { iv, data } : null;
}

export const hasSealedContent = (doc: Y.Doc) => sealedLog(doc).length > 0 || !!sealedOf(doc);

/** True when the page doc holds content in the clear (boxes, ink, files or OCR). */
export const hasPlainContent = (doc: Y.Doc) =>
  pageBlocks(doc).size > 0 || pageStrokes(doc).size > 0 || pageFiles(doc).size > 0 || pageOcr(doc).size > 0;

/** Removes the clear content from a page doc (after it was sealed). */
function clearPlain(doc: Y.Doc): void {
  const fragments = [...doc.share.keys()].filter((k) => k.startsWith('b:'));
  for (const k of fragments) {
    const f = doc.getXmlFragment(k);
    if (f.length) f.delete(0, f.length);
  }
  for (const m of [pageBlocks(doc), pageStrokes(doc), pageFiles(doc), pageOcr(doc)]) for (const k of [...m.keys()]) m.delete(k);
}

/** Appends one incremental encrypted Yjs update to `sealedLog` (lossless offline multi-device merges). */
export async function appendSealedUpdate(doc: Y.Doc, update: Uint8Array<ArrayBuffer>, key: CryptoKey): Promise<Sealed> {
  const entry = await seal(key, update);
  doc.transact(() => {
    sealedLog(doc).push([entry]);
    clearPlain(doc);
  }, 'seal');
  return entry;
}

/** Compacts the full `mem` state into a single `sealedLog` entry and clears legacy `sealed` + plain fields. */
export async function compactSealedLog(doc: Y.Doc, mem: Y.Doc, key: CryptoKey): Promise<Sealed> {
  const entry = await seal(key, Y.encodeStateAsUpdate(mem) as Uint8Array<ArrayBuffer>);
  doc.transact(() => {
    const log = sealedLog(doc);
    if (log.length) log.delete(0, log.length);
    log.push([entry]);
    const m = sealedMap(doc);
    for (const k of [...m.keys()]) m.delete(k);
    clearPlain(doc);
  }, 'seal');
  return entry;
}

/** Writes the content of `mem` into the page doc, sealed. */
export async function writeSealed(doc: Y.Doc, mem: Y.Doc, key: CryptoKey): Promise<void> {
  await compactSealedLog(doc, mem, key);
}

/** Decrypts legacy `sealed` and all `sealedLog` entries from `doc` into `target`. Returns applied ciphertexts. */
export async function unsealDoc(doc: Y.Doc, key: CryptoKey, target: Y.Doc): Promise<Set<string>> {
  const applied = new Set<string>();
  const legacy = sealedOf(doc);
  if (legacy) {
    Y.applyUpdate(target, await unseal(key, legacy), 'seal');
    applied.add(legacy.data);
  }
  for (const entry of sealedLog(doc).toArray()) {
    if (!entry?.iv || !entry?.data || applied.has(entry.data)) continue;
    Y.applyUpdate(target, await unseal(key, entry), 'seal');
    applied.add(entry.data);
  }
  return applied;
}

/** Opens a page doc fully: from this device, then (when online) from the server. */
async function openSynced(id: string): Promise<PageHandle> {
  const h = openPage(id);
  try {
    await h.ready;
    if (h.sync && !(await h.sync.synced(15000))) {
      throw new Error('Could not reach the server to sync a page. Try again when online.');
    }
    return h;
  } catch (err) {
    closePage(id);
    throw err;
  }
}

/** Waits for the page's changes to reach the server, then closes it (compacting the local copy, so old content is gone from it). */
async function closeFlushed(id: string, h: PageHandle): Promise<void> {
  try {
    if (h.persistence) await storeState(h.persistence, true);
  } catch {
    /* compacted on a later save */
  }
  for (let t = 0; t < 300 && h.sync?.provider.hasUnsyncedChanges; t++) await new Promise((r) => setTimeout(r, 100));
  closePage(id);
}

/** Asks the server to delete a page's earlier versions (they hold its content in the clear). */
async function purgeHistory(pageId: string): Promise<void> {
  if (LOCAL_ONLY) return;
  await api(`/api/history/${pageId}/purge`, {}, 'Deleting page history').catch((err) => {
    console.warn('Purging page history failed:', (err as Error).message);
  });
}

/** Seals the page with `key`, unless it is sealed already. */
async function sealPage(pageId: string, key: CryptoKey, oldKey?: CryptoKey): Promise<void> {
  const h = await openSynced(pageId);
  try {
    const mem = new Y.Doc();
    const isSealed = hasSealedContent(h.doc);
    if (isSealed && oldKey) await unsealDoc(h.doc, oldKey, mem);
    else if (isSealed) return; // already sealed with this key
    else restoreInto(mem, h.doc);
    await writeSealed(h.doc, mem, key);
    mem.destroy();
  } finally {
    await closeFlushed(pageId, h);
  }
}

/** Writes a sealed page back in the clear. */
async function unsealPage(pageId: string, key: CryptoKey): Promise<void> {
  const h = await openSynced(pageId);
  try {
    if (!hasSealedContent(h.doc)) return;
    const mem = new Y.Doc();
    await unsealDoc(h.doc, key, mem);
    h.doc.transact(() => {
      restoreInto(h.doc, mem);
      const m = sealedMap(h.doc);
      for (const k of [...m.keys()]) m.delete(k);
      const log = sealedLog(h.doc);
      if (log.length) log.delete(0, log.length);
    });
    mem.destroy();
  } finally {
    await closeFlushed(pageId, h);
  }
}

/** The pages of a section (also the ones in the recycle bin). */
export function pagesOf(sectionId: string, all: NodeData[]): NodeData[] {
  return all.filter((n) => n.kind === 'page' && n.parent === sectionId);
}

export type Progress = (done: number, total: number) => void;

/**
 * Protects a section with a password: every page is sealed, its search text and tags are dropped from
 * the notebook list, and its earlier versions are deleted on the server.
 */
export async function protectSection(section: NodeData, pages: NodeData[], password: string, progress: Progress): Promise<void> {
  const { info, key } = await makeLock(password);
  const s = findNode(section.id);
  if (s) writeNode({ ...s, lock: info });
  keys.set(section.id, { key, used: Date.now() });
  changed();
  for (let i = 0; i < pages.length; i++) {
    progress(i, pages.length);
    await sealPage(pages[i].id, key);
    const p = findNode(pages[i].id);
    if (p) writeNode({ ...p, text: undefined, tags: undefined, links: undefined });
    await purgeHistory(pages[i].id);
  }
  progress(pages.length, pages.length);
}

/** A new password for an unlocked section: every page is sealed again with the new key. */
export async function changePassword(section: NodeData, pages: NodeData[], password: string, progress: Progress): Promise<void> {
  const old = keyOf(section.id);
  const oldInfo = lockOf(section.id)?.info;
  if (!old || !oldInfo) throw new Error('Unlock the section first.');
  const { info, key } = await makeLock(password);
  const s0 = findNode(section.id);
  if (s0) writeNode({ ...s0, lock: { ...info, prev: oldInfo } });
  for (let i = 0; i < pages.length; i++) {
    progress(i, pages.length);
    await sealPage(pages[i].id, key, old);
  }
  const s = findNode(section.id);
  if (s) writeNode({ ...s, lock: info });
  keys.set(section.id, { key, used: Date.now() });
  progress(pages.length, pages.length);
  changed();
}

/** Removes the password from an unlocked section: its pages are stored in the clear again. */
export async function removeProtection(section: NodeData, pages: NodeData[], progress: Progress): Promise<void> {
  const key = keyOf(section.id);
  if (!key) throw new Error('Unlock the section first.');
  for (let i = 0; i < pages.length; i++) {
    progress(i, pages.length);
    await unsealPage(pages[i].id, key);
  }
  const s = findNode(section.id);
  if (s) {
    const next = { ...s };
    delete next.lock;
    writeNode(next);
  }
  keys.delete(section.id);
  progress(pages.length, pages.length);
  changed();
}

