import * as Y from 'yjs';
import { IndexeddbPersistence, clearDocument, storeState } from 'y-indexeddb';
import { useSyncExternalStore } from 'react';
import { attachSync, firstAttemptFailed, isOnline, setSyncProgress, type SyncLink } from './sync';

/**
 * Storage model (local-first, sync-ready):
 * - One "library" Y.Doc holds the notebook / section / page tree as plain objects in the `nodes` map.
 * - Each page is its own Y.Doc, loaded only while open: `blocks` (positioned boxes) plus one
 *   XmlFragment per text block (`b:<id>`), which TipTap edits directly.
 * Both persist to IndexedDB, so the app works offline. A sync provider (y-websocket) can attach to
 * the same docs later without changing this model.
 */

export type NodeKind = 'notebook' | 'section' | 'page';

export interface NodeData {
  id: string;
  kind: NodeKind;
  parent: string | null;
  name: string;
  color?: string;
  order: number;
  /** Pages only: 0 = page, 1-2 = subpage depth. */
  level?: number;
  created: number;
  updated: number;
  /** Pages only: plain text of the page, kept for search without opening every page doc. */
  text?: string;
  /** Pages only: tagged lines and to-dos, kept for the Tagged notes view. */
  tags?: TaggedLine[];
  /** Pages only: the pages this page links to, kept for "Linked from" on those pages. */
  links?: string[];
  /** Set when the node was moved to the recycle bin (ms). Its children stay attached to it. */
  deleted?: number;
  /** Pages only, from before pins were kept per user (see favourites): when the page was pinned (ms). */
  pinned?: number;
  /** Sections only: set when the section is password protected (see lock.ts). */
  lock?: unknown;
}

/** A tagged paragraph (tag = a NOTE_TAGS id) or a to-do item (tag = 'todo'). */
export interface TaggedLine {
  tag: string;
  text: string;
  done?: boolean;
  /** To-dos only: due date as YYYY-MM-DD. */
  due?: string;
}

/** A pen or highlighter stroke: flat [x, y, pressure, ...] points in canvas pixels. */
export interface Stroke {
  id: string;
  tool: 'pen' | 'highlighter';
  color: string;
  size: number;
  pts: number[];
  /** True when the pressure is simulated (mouse, finger) rather than measured (stylus). */
  sim?: boolean;
  /** Pens only: how the line looks (see PEN_STYLES in ink.ts). Missing means 'fountain'. */
  style?: PenStyle;
}

export type PenStyle = 'fountain' | 'ballpoint' | 'brush' | 'pencil' | 'dashed' | 'dotted';

export interface Block {
  id: string;
  type: 'text' | 'image' | 'file';
  /** Images only: a page of a PDF printout, drawn under everything else to write on. */
  printout?: boolean;
  /** Stacking order among the boxes (Bring to front / Send to back); missing means 0. */
  z?: number;
  /** Images only: a description of the picture, for screen readers (Alt text…). */
  alt?: string;
  x: number;
  y: number;
  w: number;
  /** Images only: the data URL and its aspect ratio (height / width). */
  src?: string;
  ratio?: number;
  /** Files only: name, size in bytes and MIME type. The data is in pageFiles under the block id. */
  name?: string;
  size?: number;
  mime?: string;
}

export type ShareKind = 'notebook' | 'section' | 'page';
export type PaperStyle = 'plain' | 'ruled' | 'grid' | 'dot';

export const libraryDoc = new Y.Doc();
/** The library's own nodes: every notebook that is not shared, with its sections and pages. */
export const nodes = libraryDoc.getMap<NodeData>('nodes');
/** Notebooks, sections or pages that live in a doc of their own (see Tree), listed here by id. */
export const ownShared = libraryDoc.getMap<{ id: string; kind?: ShareKind; created: number }>('shared');
/**
 * Pinned notebooks, sections and pages (id → when pinned). Kept apart from the nodes.
 */
export const favourites = libraryDoc.getMap<number>('favourites');
/** Library-wide settings, synced with the notebooks (quick notes section, daily notes, saved searches). */
export const librarySettings = libraryDoc.getMap<unknown>('settings');

// ---- Trees: where notebooks live ----
//
// Notebooks are in the library doc. Earlier versions had accounts and sharing, and moved a shared notebook,
// section or page into a doc of its own ("notebook-<id>", ...); those still open from there. The app reads
// every tree as one set of nodes.

export interface Tree {
  /** 'library', or the item's id (with a 'section:' / 'page:' prefix for those). */
  key: string;
  doc: Y.Doc;
  nodes: Y.Map<NodeData>;
  /** The id of the notebook, section or page it holds; null for the library. */
  notebook: string | null;
  kind?: ShareKind;
  persistence?: IndexeddbPersistence;
  sync?: SyncLink | null;
  ready?: Promise<Tree>;
}

/** Part of the local database names of trees: the account this device used in earlier versions. */
const DB_OWNER = localStorage.getItem('notes-owner') || 'local';

function treeDocName(kind: ShareKind | undefined, id: string): string {
  if (kind === 'section') return `section-${id}`;
  if (kind === 'page') return `sharepage-${id}`;
  return `notebook-${id}`;
}

const treeKeyFor = (id: string, kind: ShareKind) => (kind === 'notebook' ? id : `${kind}:${id}`);

const libraryTree: Tree = { key: 'library', doc: libraryDoc, nodes, notebook: null };
const sharedTrees = new Map<string, Tree>();

// Every change to any tree's nodes bumps this, so views re-render (useNodes).
let nodesVersion = 0;
export const getNodesVersion = () => nodesVersion;
const nodeListeners = new Set<() => void>();
function bump(): void {
  nodesVersion++;
  nodeListeners.forEach((l) => l());
}
nodes.observeDeep(bump);
favourites.observe(bump);
librarySettings.observe(bump);

/** Re-renders the component when any notebook, section or page changes (in any tree). */
export function useNodes(): number {
  return useSyncExternalStore(
    (l) => {
      nodeListeners.add(l);
      return () => nodeListeners.delete(l);
    },
    () => nodesVersion,
  );
}

/** The library first, then the items in a doc of their own. */
export function allTrees(): Tree[] {
  return [libraryTree, ...sharedTrees.values()];
}

/** The tree holding a node. An item's own tree wins over a stale copy left in the library. */
export function treeOf(id: string | null | undefined): Tree | undefined {
  if (!id) return undefined;
  for (const t of sharedTrees.values()) if (t.nodes.has(id)) return t;
  return nodes.has(id) ? allTrees()[0] : undefined;
}

export function findNode(id: string | null | undefined): NodeData | undefined {
  return treeOf(id)?.nodes.get(id!);
}

/** Every node, each once. */
export function allNodes(): NodeData[] {
  const seen = new Set<string>();
  const out: NodeData[] = [];
  for (const t of [...sharedTrees.values(), libraryTree]) {
    t.nodes.forEach((n, id) => {
      if (seen.has(id)) return;
      seen.add(id);
      out.push(n);
    });
  }
  return out;
}

/**
 * Writes a node into its tree: where it already is, else where its parent is (a new node), else the
 * library.
 */
export function writeNode(n: NodeData, tree?: Tree): void {
  const t = tree ?? treeOf(n.id) ?? treeOf(n.parent) ?? allTrees()[0];
  t.nodes.set(n.id, n);
}

export function removeNode(id: string): void {
  const t = treeOf(id);
  t?.nodes.delete(id);
  // A stale copy in the library goes too.
  if (t !== libraryTree && nodes.has(id)) nodes.delete(id);
}

const treeDbName = (id: string, kind: ShareKind) => `notes-tree-${DB_OWNER}-${kind === 'section' ? 'sec-' : kind === 'page' ? 'page-' : ''}${id}`;

/** Opens an item's tree: loaded from this device first, then synced. */
export async function openTree(id: string, kind: ShareKind = 'notebook'): Promise<Tree> {
  const key = treeKeyFor(id, kind);
  const existing = sharedTrees.get(key);
  if (existing) return existing.ready ?? existing;
  const doc = new Y.Doc();
  const t: Tree = { key, doc, nodes: doc.getMap<NodeData>('nodes'), notebook: id, kind };
  const persistence = new IndexeddbPersistence(treeDbName(id, kind), doc);
  t.persistence = persistence;
  sharedTrees.set(key, t);
  t.nodes.observeDeep(bump);
  t.ready = persistence.whenSynced.then(() => {
    if (sharedTrees.get(key) === t) {
      t.sync = attachSync(treeDocName(kind, id), doc);
      bump();
    }
    return t;
  });
  return t.ready;
}

/** Closes the tree of an item that was deleted for good. */
async function closeTree(t: Tree): Promise<void> {
  sharedTrees.delete(t.key);
  t.sync?.destroy();
  t.nodes.unobserveDeep(bump);
  await t.persistence?.destroy();
  t.doc.destroy();
  bump();
}

let libraryPersistence: IndexeddbPersistence | null = null;
let librarySync: SyncLink | null = null;
let watchingOwnShared = false;
let loadPromise: Promise<void> | null = null;

/** Opens the trees listed in the library, and closes removed ones. */
async function openOwnTrees(): Promise<void> {
  await Promise.all([...ownShared.entries()].map(([k, v]) => openTree(v?.id ?? k, v?.kind)));
  for (const t of [...sharedTrees.values()]) if (!ownShared.has(t.notebook!)) await closeTree(t);
}

export function loadLibrary(): Promise<void> {
  loadPromise ??= (async () => {
    if (!libraryPersistence) libraryPersistence = new IndexeddbPersistence('notes-library', libraryDoc);
    await libraryPersistence.whenSynced;
    if (!librarySync) librarySync = attachSync('library', libraryDoc);
    // A new device: get the notebooks from the server before the app seeds a starter notebook.
    if (librarySync && nodes.size === 0 && ownShared.size === 0) await Promise.race([librarySync.synced(6000), firstAttemptFailed]);
    await openOwnTrees();
    if (!watchingOwnShared) {
      watchingOwnShared = true;
      ownShared.observe(() => void openOwnTrees());
    }
    // Ask the browser not to evict our IndexedDB data under storage pressure.
    navigator.storage?.persist?.().catch(() => {});
  })().catch((err) => {
    loadPromise = null;
    throw err;
  });
  return loadPromise;
}

/** True while changes to the library have not reached the server yet. */
export const libraryPending = () => !!librarySync?.provider.hasUnsyncedChanges;

export interface PageHandle {
  doc: Y.Doc;
  persistence: IndexeddbPersistence | null;
  ready: Promise<unknown>;
  refs: number;
  sync: SyncLink | null;
}

const openPages = new Map<string, PageHandle>();
const closingPages = new Map<string, Promise<void>>();
const pageDbName = (id: string) => `notes-page-${id}`;

/** Opens (or shares) a page doc. Every openPage must be paired with closePage. */
export function openPage(id: string): PageHandle {
  let h = openPages.get(id);
  if (!h) {
    const doc = new Y.Doc();
    const waitClose = closingPages.get(id) ?? Promise.resolve();
    const handle: PageHandle = { doc, persistence: null, ready: Promise.resolve(), refs: 0, sync: null };
    // Connect to the server only after any closing persistence finishes and the local copy is loaded:
    // the sync handshake then exchanges just the differences, instead of replaying every stored update.
    handle.ready = waitClose.then(async () => {
      if (openPages.get(id) !== handle) return;
      const persistence = new IndexeddbPersistence(pageDbName(id), doc);
      handle.persistence = persistence;
      await persistence.whenSynced;
      if (openPages.get(id) === handle) handle.sync = attachSync(`page-${id}`, doc);
    });
    h = handle;
    openPages.set(id, h);
  }
  h.refs += 1;
  return h;
}

export function closePage(id: string): void {
  const h = openPages.get(id);
  if (!h) return;
  h.refs -= 1;
  if (h.refs > 0) return;
  openPages.delete(id);
  // Anything the server has not confirmed is still in IndexedDB and is sent the next time this page
  // syncs (on open, or by syncAllPages).
  h.sync?.destroy();
  // Flush before closing so nothing typed just before a page switch is lost. A page closed before
  // its database finished opening (React StrictMode mounts twice) has no edits and nothing to flush;
  // storeState would throw synchronously there because the database handle is still null.
  const flush = h.persistence?.synced
    ? Promise.resolve().then(() => storeState(h.persistence!, true))
    : h.ready.then(() => {});
  const p = flush
    .catch(() => {})
    .finally(() => {
      h.persistence?.destroy();
      h.doc.destroy();
    })
    .finally(() => {
      if (closingPages.get(id) === p) closingPages.delete(id);
    });
  closingPages.set(id, p);
}

export async function deletePageData(id: string): Promise<void> {
  const h = openPages.get(id);
  if (h) {
    openPages.delete(id);
    h.sync?.destroy();
    await h.persistence?.destroy();
    h.doc.destroy();
  }
  await closingPages.get(id);
  await clearDocument(pageDbName(id));
}

let syncingAll = false;

/**
 * Exchanges every page with the server, one at a time: pages edited on another device are
 * downloaded (so they open offline), and offline edits made here are uploaded. Runs at startup
 * and whenever the connection comes back.
 */
export async function syncAllPages(): Promise<void> {
  if (syncingAll || !isOnline()) return;
  syncingAll = true;
  const ids = allNodes()
    .filter((n) => n.kind === 'page')
    .map((n) => n.id);
  try {
    for (let i = 0; i < ids.length; i++) {
      if (!isOnline()) break;
      setSyncProgress({ done: i, total: ids.length });
      const h = openPage(ids[i]);
      try {
        await h.ready;
        if (h.sync && (await h.sync.synced(15000))) {
          // Give our own updates time to reach the server before disconnecting this page.
          for (let t = 0; t < 30 && h.sync.provider.hasUnsyncedChanges; t++) await new Promise((r) => setTimeout(r, 100));
          // Refresh the page's search text, tags and links (pages from before links were collected get
          // them now). An open page keeps its own entry up to date.
          if (h.refs === 1) indexPage(ids[i], h.doc, false);
        }
      } finally {
        closePage(ids[i]);
      }
    }
  } finally {
    syncingAll = false;
    setSyncProgress(null);
  }
}

export const pageBlocks = (doc: Y.Doc) => doc.getMap<Block>('blocks');
export const pageStrokes = (doc: Y.Doc) => doc.getMap<Stroke>('strokes');
export const blockFragment = (doc: Y.Doc, blockId: string) => doc.getXmlFragment(`b:${blockId}`);
/**
 * Attached files as data URLs, keyed by block id. Kept apart from `blocks` so that moving or resizing a
 * file box rewrites only its small block entry, not the file.
 */
export const pageFiles = (doc: Y.Doc) => doc.getMap<string>('files');
/**
 * Text recognised on the page, for search: 'ink' → the handwriting ({key} says which strokes it was
 * read from), a picture's block id → the text in it (a PDF printout's comes from the PDF).
 */
export const pageOcr = (doc: Y.Doc) => doc.getMap<{ text: string; key?: string }>('ocr');
/** Per-page display metadata (e.g. `paper`: 'plain' | 'ruled' | 'grid' | 'dot'). */
export const pageMeta = (doc: Y.Doc) => doc.getMap<string>('meta');

/** True when the page is in a password-protected section (its doc is sealed; see lock.ts). */
export function inLockedSection(pageId: string): boolean {
  const p = findNode(pageId);
  return !!findNode(p?.parent)?.lock;
}

/** The text inside a fragment or element; block elements are separated by spaces. */
function plain(x: Y.XmlElement | Y.XmlFragment): string {
  const parts: string[] = [];
  const walk = (n: Y.XmlElement | Y.XmlFragment | Y.XmlText | Y.XmlHook) => {
    if (n instanceof Y.XmlText) {
      for (const d of n.toDelta() as { insert: unknown }[]) if (typeof d.insert === 'string') parts.push(d.insert);
    } else if (n instanceof Y.XmlElement || n instanceof Y.XmlFragment) {
      for (const c of n.toArray()) walk(c);
      parts.push(' ');
    }
  };
  walk(x);
  return parts.join('').replace(/\s+/g, ' ').trim();
}

const MAX_TAGS = 300;

function collectTags(parent: Y.XmlFragment | Y.XmlElement, out: TaggedLine[]): void {
  for (const c of parent.toArray()) {
    if (!(c instanceof Y.XmlElement) || out.length >= MAX_TAGS) continue;
    const tag = c.getAttribute('tag') as unknown;
    if (typeof tag === 'string' && tag && (c.nodeName === 'paragraph' || c.nodeName === 'heading')) {
      const text = plain(c).slice(0, 300);
      if (text) out.push({ tag, text });
    }
    if (c.nodeName === 'taskItem') {
      const first = c.get(0);
      const text = first instanceof Y.XmlElement ? plain(first).slice(0, 300) : '';
      const checked = c.getAttribute('checked') as unknown;
      const due = c.getAttribute('due') as unknown;
      const line: TaggedLine = { tag: 'todo', text, done: checked === true || checked === 'true' };
      if (typeof due === 'string' && due) line.due = due;
      if (text) out.push(line);
    }
    collectTags(c, out);
  }
}

const PAGE_LINK = /#page\/([A-Za-z0-9_-]+)$/;

/** Ids of the pages linked from a fragment (links whose address ends in #page/<id>). */
function collectLinks(x: Y.XmlElement | Y.XmlFragment, out: Set<string>): void {
  for (const c of x.toArray()) {
    if (c instanceof Y.XmlText) {
      for (const d of c.toDelta() as { attributes?: { link?: { href?: unknown } } }[]) {
        const href = d.attributes?.link?.href;
        const m = typeof href === 'string' ? PAGE_LINK.exec(href) : null;
        if (m) out.add(m[1]);
      }
    } else if (c instanceof Y.XmlElement) collectLinks(c, out);
  }
}

/** Plain text of a page doc (all text blocks, top to bottom) for search, its tagged lines and the pages it links to. */
export function pageIndex(doc: Y.Doc): { text: string; tags: TaggedLine[]; links: string[] } {
  const blocks = [...pageBlocks(doc).values()].filter((b) => b.type !== 'image');
  blocks.sort((a, b) => a.y - b.y || a.x - b.x);
  const tags: TaggedLine[] = [];
  const links = new Set<string>();
  const parts = blocks.map((b) => {
    // File boxes count with their file name, so search finds attachments.
    if (b.type === 'file') return b.name ?? '';
    const f = blockFragment(doc, b.id);
    collectTags(f, tags);
    collectLinks(f, links);
    return plain(f);
  });
  // Text read from handwriting, pictures and PDF printouts (see ocr.ts).
  for (const [id, v] of pageOcr(doc)) if (v?.text && (id === 'ink' || pageBlocks(doc).has(id))) parts.push(v.text);
  const text = parts.filter(Boolean).join('\n');
  return { text, tags, links: [...links].sort() };
}

/**
 * Brings a page's entry in the library up to date with its doc: search text, tagged lines and links.
 * `touch` marks the page as changed now (an edit here); a refresh from synced data leaves the date alone.
 */
export function indexPage(pageId: string, doc: Y.Doc, touch: boolean): void {
  if (inLockedSection(pageId)) return;
  const { text, tags, links } = pageIndex(doc);
  const n = findNode(pageId);
  if (!n) return;
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
  const content = n.text !== text || !same(n.tags, tags);
  if (!content && same(n.links, links)) return;
  const next: NodeData = { ...n, text, tags: tags.length ? tags : undefined, links: links.length ? links : undefined };
  if (content && touch) next.updated = Date.now();
  writeNode(next);
}

export { storeState };
