import type * as Y from 'yjs';
import { nanoid } from 'nanoid';
import {
  allNodes,
  deletePageData,
  favourites,
  findNode,
  librarySettings,
  libraryDoc,
  nodes,
  ownShared,
  removeNode,
  treeOf,
  writeNode,
  type NodeData,
  type NodeKind,
} from './docs';

export const COLORS = ['#5b7fd6', '#d9822b', '#3fa36b', '#c2477a', '#7b61c9', '#2a9bb0', '#b5a32a', '#d4553f'];

/** Colours offered for notebooks and sections: the automatic ones first, then more. */
export const PICK_COLORS = [
  ...COLORS,
  '#3a7bd5', '#e0a800', '#6b8e23', '#e0457b', '#1f9e9e', '#8a5a3c', '#5c6370', '#9e9e9e',
];

/** The live (not deleted) children of a node, in order. */
export function children(parent: string | null, kind: NodeKind): NodeData[] {
  const out = allNodes().filter((n) => n.kind === kind && n.parent === parent && !n.deleted);
  return out.sort((a, b) => a.order - b.order);
}

/** True when the node, or a notebook or section above it, is in the recycle bin. */
export function isTrashed(id: string): boolean {
  for (let n = findNode(id), i = 0; n && i < 4; n = getNode(n.parent), i++) if (n.deleted) return true;
  return false;
}

/** Pages that are not in the recycle bin. */
export function livePages(): NodeData[] {
  return allNodes().filter((n) => n.kind === 'page' && !isTrashed(n.id));
}

export function getNode(id: string | null | undefined): NodeData | undefined {
  return findNode(id);
}

export function createNode(kind: NodeKind, parent: string | null, name: string, after?: string): NodeData {
  const siblings = children(parent, kind);
  let order = siblings.length ? siblings[siblings.length - 1].order + 1 : 1;
  let level = 0;
  if (after) {
    const i = siblings.findIndex((s) => s.id === after);
    if (i >= 0) {
      const next = siblings[i + 1];
      order = next ? (siblings[i].order + next.order) / 2 : siblings[i].order + 1;
      level = siblings[i].level ?? 0;
    }
  }
  const now = Date.now();
  const node: NodeData = { id: nanoid(10), kind, parent, name, order, created: now, updated: now };
  if (kind === 'page') node.level = level;
  else node.color = COLORS[siblings.length % COLORS.length];
  writeNode(node);
  return node;
}

export function updateNode(id: string, patch: Partial<NodeData>): void {
  const n = findNode(id);
  if (n) writeNode({ ...n, ...patch });
}

/** Swaps a node (or a page together with its subpages) with its neighbour among siblings of the same kind. */
export function moveNode(id: string, dir: -1 | 1): void {
  const n = findNode(id);
  if (!n) return;
  const siblings = children(n.parent, n.kind);
  const i = siblings.findIndex((s) => s.id === id);
  if (i < 0) return;
  if (n.kind === 'page') {
    const level = n.level ?? 0;
    let end = i + 1;
    while (end < siblings.length && (siblings[end].level ?? 0) > level) end++;
    let reordered: NodeData[] | null = null;
    if (dir === -1) {
      if (i === 0) return;
      let prev = i - 1;
      while (prev > 0 && (siblings[prev].level ?? 0) > level) prev--;
      if ((siblings[prev].level ?? 0) < level) return;
      reordered = [...siblings.slice(0, prev), ...siblings.slice(i, end), ...siblings.slice(prev, i), ...siblings.slice(end)];
    } else {
      if (end >= siblings.length || (siblings[end].level ?? 0) < level) return;
      let nextEnd = end + 1;
      while (nextEnd < siblings.length && (siblings[nextEnd].level ?? 0) > level) nextEnd++;
      reordered = [...siblings.slice(0, i), ...siblings.slice(end, nextEnd), ...siblings.slice(i, end), ...siblings.slice(nextEnd)];
    }
    const t = treeOf(id);
    const apply = () => reordered!.forEach((item, idx) => writeNode({ ...item, order: idx + 1 }));
    if (t) t.doc.transact(apply);
    else apply();
    return;
  }
  const other = siblings[i + dir];
  if (!other) return;
  const t = treeOf(id);
  const apply = () => {
    if (n.order === other.order) {
      const next = [...siblings];
      next[i] = other;
      next[i + dir] = n;
      next.forEach((item, idx) => writeNode({ ...item, order: idx + 1 }));
    } else {
      updateNode(id, { order: other.order });
      updateNode(other.id, { order: n.order });
    }
  };
  if (t) t.doc.transact(apply);
  else apply();
}

export function setPageLevel(id: string, level: number): void {
  const n = findNode(id);
  if (!n || n.kind !== 'page') return;
  const siblings = children(n.parent, 'page');
  const i = siblings.findIndex((s) => s.id === id);
  const prev = i > 0 ? siblings[i - 1] : null;
  const max = Math.min(2, prev ? (prev.level ?? 0) + 1 : 0);
  updateNode(id, { level: Math.max(0, Math.min(max, level)) });
}

/** Reorders a section or page by drag-and-drop (`before`, `after`, or nested `into` a page/section/notebook). */
export function reorderNode(id: string, targetId: string, position: 'before' | 'after' | 'into'): void {
  if (id === targetId) return;
  const n = findNode(id);
  const target = findNode(targetId);
  if (!n || !target || n.deleted || isTrashed(targetId)) return;

  if (n.kind === 'section') {
    if (target.kind === 'notebook' && position === 'into') {
      moveTo(id, targetId);
      return;
    }
    if (target.kind !== 'section' || position === 'into' || !target.parent) return;
    if (n.parent !== target.parent) moveTo(id, target.parent);
    const siblings = children(target.parent, 'section');
    const fromIdx = siblings.findIndex((s) => s.id === id);
    if (fromIdx < 0) return;
    const without = siblings.filter((s) => s.id !== id);
    const tIdx = without.findIndex((s) => s.id === targetId);
    if (tIdx < 0) return;
    without.splice(position === 'before' ? tIdx : tIdx + 1, 0, findNode(id)!);
    const t = treeOf(target.parent);
    const apply = () => without.forEach((item, idx) => writeNode({ ...item, order: idx + 1 }));
    if (t) t.doc.transact(apply);
    else apply();
    return;
  }

  if (n.kind === 'page') {
    if (target.kind === 'section' && position === 'into') {
      moveTo(id, targetId);
      return;
    }
    if (target.kind !== 'page' || !target.parent || !n.parent) return;
    if (findNode(n.parent)?.lock && n.parent !== target.parent) return;
    if (findNode(target.parent)?.lock && n.parent !== target.parent) return;

    const oldSiblings = children(n.parent, 'page');
    const oldIdx = oldSiblings.findIndex((s) => s.id === id);
    if (oldIdx < 0) return;
    const baseLevel = n.level ?? 0;
    const moving = [oldSiblings[oldIdx]];
    for (let j = oldIdx + 1; j < oldSiblings.length && (oldSiblings[j].level ?? 0) > baseLevel; j++) {
      moving.push(oldSiblings[j]);
    }
    if (moving.some((m) => m.id === targetId)) return;

    if (n.parent !== target.parent) moveTo(id, target.parent);
    const siblings = children(target.parent, 'page');
    const movingIds = new Set(moving.map((m) => m.id));
    const without = siblings.filter((s) => !movingIds.has(s.id));
    const tIdx = without.findIndex((s) => s.id === targetId);
    if (tIdx < 0) return;

    const tNode = without[tIdx];
    const tLevel = tNode.level ?? 0;
    let tEnd = tIdx + 1;
    while (tEnd < without.length && (without[tEnd].level ?? 0) > tLevel) tEnd++;

    let insertIdx = tIdx;
    let newBaseLevel = tLevel;
    if (position === 'after') {
      insertIdx = tEnd;
      newBaseLevel = tLevel;
    } else if (position === 'into') {
      insertIdx = tEnd;
      newBaseLevel = Math.min(2, tLevel + 1);
    }

    const levelDelta = newBaseLevel - baseLevel;
    const updatedMoving = moving.map((m) => ({
      ...findNode(m.id)!,
      level: Math.max(0, Math.min(2, (m.level ?? 0) + levelDelta)),
    }));
    without.splice(insertIdx, 0, ...updatedMoving);
    const t = treeOf(target.parent);
    const apply = () => without.forEach((item, idx) => writeNode({ ...item, order: idx + 1 }));
    if (t) t.doc.transact(apply);
    else apply();
  }
}

/** The node and everything under it (live or in the bin). */
function subtree(id: string): NodeData[] {
  const all = allNodes();
  const out: NodeData[] = [];
  const walk = (nid: string) => {
    const n = all.find((x) => x.id === nid);
    if (!n) return;
    out.push(n);
    for (const c of all) if (c.parent === nid) walk(c.id);
  };
  walk(id);
  return out;
}

/**
 * Moves a page (with the subpages under it) to the end of another section, or a section to the end of
 * another notebook.
 */
export function moveTo(id: string, newParent: string): void {
  const n = findNode(id);
  const targetParent = getNode(newParent);
  if (!n || !targetParent || n.parent === newParent || n.kind === 'notebook') return;
  if (n.deleted || isTrashed(newParent)) return;
  if ((n.kind === 'page' && targetParent.kind !== 'section') || (n.kind === 'section' && targetParent.kind !== 'notebook')) return;
  // A page's content is sealed with its section's password: pages do not move in or out of a locked section.
  if (n.kind === 'page' && (findNode(n.parent)?.lock || targetParent.lock)) return;
  const target = treeOf(newParent);
  const from = treeOf(id);
  const moving = [n];
  if (n.kind === 'page') {
    const siblings = children(n.parent, 'page');
    const level = n.level ?? 0;
    for (let i = siblings.findIndex((s) => s.id === id) + 1; i < siblings.length && (siblings[i].level ?? 0) > level; i++) {
      moving.push(siblings[i]);
    }
  }
  // A section takes its pages along (into another tree when either side has a doc of its own).
  if (n.kind === 'section') for (const p of subtree(id).slice(1)) moving.push(p);
  const siblings = children(newParent, n.kind);
  let order = siblings.length ? siblings[siblings.length - 1].order + 1 : 1;
  const base = n.level ?? 0;
  const applyTarget = () => {
    for (const m of moving) {
      const next: NodeData = { ...m };
      if (m.kind === n.kind) {
        next.parent = newParent;
        next.order = order++;
        if (m.kind === 'page') next.level = Math.max(0, (m.level ?? 0) - base);
      }
      if (target && from && target !== from) {
        writeNode(next, target);
        from.nodes.delete(m.id);
      } else writeNode(next);
    }
  };
  if (target && from && target !== from) {
    target.doc.transact(() => from.doc.transact(applyTarget));
  } else if (target) {
    target.doc.transact(applyTarget);
  } else applyTarget();
}

/** Moves a node to the recycle bin; everything under it goes with it. */
export function trashNode(id: string): void {
  updateNode(id, { deleted: Date.now() });
}

export function restoreNode(id: string): void {
  const n = findNode(id);
  if (!n) return;
  // Restore into the bin's parent only if that parent (and its ancestors) still live; otherwise pick a safe target in the same tree.
  const t = treeOf(id);
  const patch: Partial<NodeData> = {};
  if (n.parent && (!getNode(n.parent) || isTrashed(n.parent))) {
    if (n.kind === 'page') {
      if (getNode(n.parent)?.lock) return;
      const sec = children(null, 'notebook')
        .filter((nb) => treeOf(nb.id) === t)
        .flatMap((nb) => children(nb.id, 'section'))
        .find((s) => !s.lock);
      if (!sec) return;
      patch.parent = sec.id;
    } else if (n.kind === 'section') {
      const nb = children(null, 'notebook').find((b) => treeOf(b.id) === t);
      if (!nb) return;
      patch.parent = nb.id;
    }
  }
  const next = { ...n, ...patch };
  delete next.deleted;
  writeNode(next);
}

/** Items in the recycle bin, newest first. */
export function trashed(): NodeData[] {
  return allNodes()
    .filter((n) => n.deleted)
    .sort((a, b) => (b.deleted ?? 0) - (a.deleted ?? 0));
}

export const TRASH_DAYS = 30;

/** Deletes for good whatever has been in the recycle bin longer than TRASH_DAYS. */
export async function purgeTrash(): Promise<void> {
  const cutoff = Date.now() - TRASH_DAYS * 86400_000;
  for (const n of trashed()) if ((n.deleted ?? 0) < cutoff) await deleteNode(n.id);
}

/** Deletes a node and everything under it for good, including the stored page docs. */
export async function deleteNode(id: string): Promise<void> {
  const doomed = subtree(id);
  const tree = treeOf(id);
  if (tree) tree.doc.transact(() => doomed.forEach((n) => removeNode(n.id)));
  else doomed.forEach((n) => removeNode(n.id));
  libraryDoc.transact(() => doomed.forEach((n) => favourites.delete(n.id)));
  // An item in a doc of its own: the emptied doc reaches the server, then goes.
  if (tree?.notebook === id) {
    for (let i = 0; i < 30 && tree.sync?.provider.hasUnsyncedChanges; i++) await new Promise((r) => setTimeout(r, 100));
    ownShared.delete(id);
  }
  await Promise.all(doomed.filter((n) => n.kind === 'page').map((n) => deletePageData(n.id)));
}

/** First run: one notebook, one section, one page. */
export function seedIfEmpty(): void {
  if (nodes.size > 0 || ownShared.size > 0 || allNodes().length > 0) return;
  libraryDoc.transact(() => {
    const nb = createNode('notebook', null, 'My Notebook');
    const sec = createNode('section', nb.id, 'Quick Notes');
    createNode('page', sec.id, 'Untitled Page');
  });
}

/** Live pages that link to this page, most recently changed first. */
export function backlinks(pageId: string): NodeData[] {
  return livePages()
    .filter((p) => p.id !== pageId && p.links?.includes(pageId))
    .sort((a, b) => b.updated - a.updated);
}

/** "Notebook › Section" for a page, used in search results. */
export function pathOf(pageId: string): string {
  const page = findNode(pageId);
  const sec = getNode(page?.parent);
  const nb = getNode(sec?.parent);
  return [nb?.name, sec?.name].filter(Boolean).join(' › ');
}

// ---- Quick notes ----

/** Library-wide settings, synced with the notebooks (e.g. which section quick notes go to). */
const settings = librarySettings as unknown as Y.Map<string>;

/**
 * The section quick notes go to: the one chosen before if it still exists, else a section called
 * "Quick Notes" (the starter notebook has one), else a new "Quick Notes" section in the first notebook.
 */
export function inboxSection(): NodeData {
  const saved = getNode(settings.get('inbox'));
  if (saved && saved.kind === 'section' && !isTrashed(saved.id) && !saved.lock) return saved;
  // Only this user's own notebooks: a quick note never lands in someone else's.
  const notebooks = children(null, 'notebook');
  let sec = notebooks.flatMap((nb) => children(nb.id, 'section')).find((s) => s.name.trim().toLowerCase() === 'quick notes' && !s.lock);
  libraryDoc.transact(() => {
    if (!sec) {
      const nb = notebooks[0] ?? createNode('notebook', null, 'My Notebook');
      sec = createNode('section', nb.id, 'Quick Notes');
    }
    settings.set('inbox', sec.id);
  });
  return sec!;
}

export const isInbox = (sectionId: string) => settings.get('inbox') === sectionId;

/** Makes this section the one quick notes go to. */
export function setInbox(sectionId: string): void {
  settings.set('inbox', sectionId);
}

/** A new page at the end of the quick notes section. */
export function createQuickNote(name = ''): NodeData {
  return createNode('page', inboxSection().id, name);
}

// ---- Pinned notebooks, sections and pages ----

/** When the node was pinned (ms), or 0. Pins from before they were kept per user count for this user's own notes. */
export function pinnedAt(id: string): number {
  const f = favourites.get(id);
  if (f) return f;
  const n = findNode(id);
  return n?.pinned ?? 0;
}

export const isPinned = (id: string) => pinnedAt(id) > 0;

/** Pinned notebooks, sections and pages that are not in the recycle bin, in the order they were pinned. */
export function pinnedNodes(): NodeData[] {
  return allNodes()
    .filter((n) => isPinned(n.id) && !isTrashed(n.id))
    .sort((a, b) => pinnedAt(a.id) - pinnedAt(b.id));
}

/** Pinned pages only (the quick switcher lists them). */
export function pinnedPages(): NodeData[] {
  return pinnedNodes().filter((n) => n.kind === 'page');
}

export function setPinned(id: string, pinned: boolean): void {
  libraryDoc.transact(() => {
    if (pinned) favourites.set(id, Date.now());
    else favourites.delete(id);
  });
  // An old pin stored on the node itself goes too.
  if (!pinned && findNode(id)?.pinned) updateNode(id, { pinned: undefined });
}

// ---- Daily notes ----

const isoDay = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** The section daily notes go to: the one chosen before, else "Daily Notes" next to the quick notes section. */
export function dailySection(): NodeData {
  const saved = getNode(settings.get('dailySection'));
  if (saved && saved.kind === 'section' && !isTrashed(saved.id) && !saved.lock) return saved;
  const nb = getNode(inboxSection().parent)!;
  let sec = children(nb.id, 'section').find((s) => s.name.trim().toLowerCase() === 'daily notes' && !s.lock);
  libraryDoc.transact(() => {
    if (!sec) sec = createNode('section', nb.id, 'Daily Notes');
    settings.set('dailySection', sec.id);
  });
  return sec!;
}

export const isDailySection = (sectionId: string) => settings.get('dailySection') === sectionId;
export const setDailySection = (sectionId: string) => settings.set('dailySection', sectionId);

/** The template new daily notes start from: a template id, or '' for a blank page. */
export const dailyTemplate = () => settings.get('dailyTemplate') ?? 'daily';
export const setDailyTemplate = (id: string) => settings.set('dailyTemplate', id);

/** Today's daily note, if it was made already (and is not in the bin). */
export function todaysNote(now = new Date()): NodeData | undefined {
  const id = settings.get(`daily:${isoDay(now)}`);
  const n = getNode(id);
  return n && n.kind === 'page' && !isTrashed(n.id) ? n : undefined;
}

/** Remembers the page as the daily note of the day. */
export function markDaily(pageId: string, now = new Date()): void {
  settings.set(`daily:${isoDay(now)}`, pageId);
}

// ---- Recent pages (per device) ----

const RECENT_KEY = 'notes-recent';
const MAX_RECENT = 20;

function loadRecent(): string[] {
  try {
    const ids = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(ids) ? ids.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Records that a page was opened on this device. */
export function touchRecent(id: string): void {
  const ids = [id, ...loadRecent().filter((x) => x !== id)].slice(0, MAX_RECENT);
  localStorage.setItem(RECENT_KEY, JSON.stringify(ids));
}

/** Pages opened recently on this device, newest first (deleted ones skipped). */
export function recentPages(): NodeData[] {
  return loadRecent()
    .map((id) => findNode(id))
    .filter((n): n is NodeData => !!n && n.kind === 'page' && !isTrashed(n.id));
}
