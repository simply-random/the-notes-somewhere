import MiniSearch from 'minisearch';
import { nanoid } from 'nanoid';
import { getNodesVersion, inLockedSection, libraryDoc, type NodeData } from './docs';
import { getNode, isPinned, livePages } from './library';
import { createStore } from './hooks';
import { daysUntil } from '../editor/due';
import { NOTE_TAGS, TODO_TAG } from '../editor/tags';

/**
 * Search with filters, and saved searches ("smart views"). A query is words to find plus any of:
 *   tag:important   tag:todo        a page with a line tagged so (open to-dos for todo)
 *   due:overdue  due:today  due:week  due:any        a page with an open to-do due then
 *   in:Work   in:"Team notes"       a page in a notebook or section of that name (start of the name)
 *   updated:7d  updated:today  created:30d           changed / made in the last days
 *   is:pinned   has:link   -word                     pinned; links to other pages; without the word
 */

export interface SavedSearch {
  id: string;
  name: string;
  query: string;
  created: number;
}

/** Saved searches, in this user's library (so they are on every device). */
export const savedSearches = libraryDoc.getMap<SavedSearch>('searches');

export function saveSearch(name: string, query: string): SavedSearch {
  const s: SavedSearch = { id: nanoid(8), name, query, created: Date.now() };
  savedSearches.set(s.id, s);
  return s;
}

export const deleteSearch = (id: string) => savedSearches.delete(id);
export const renameSearch = (id: string, name: string) => {
  const s = savedSearches.get(id);
  if (s) savedSearches.set(id, { ...s, name });
};

export function savedSearchList(): SavedSearch[] {
  return [...savedSearches.values()].sort((a, b) => a.created - b.created);
}

/** Asks the search box to show this query (from a saved search in the sidebar). `n` makes each ask new. */
export const searchAskStore = createStore<{ q: string; n: number } | null>(null);
export const showSearch = (q: string) => searchAskStore.set({ q, n: (searchAskStore.get()?.n ?? 0) + 1 });

interface Filter {
  key: string;
  value: string;
  not: boolean;
}

export interface ParsedQuery {
  words: string;
  filters: Filter[];
  /** Words that must not be on the page. */
  without: string[];
}

const KEYS = ['tag', 'due', 'in', 'updated', 'created', 'is', 'has'];
const TOKEN = /(-?)(\w+):(?:"([^"]*)"|(\S+))|(-?)"([^"]*)"|(\S+)/g;

export function parseQuery(q: string): ParsedQuery {
  const words: string[] = [];
  const filters: Filter[] = [];
  const without: string[] = [];
  for (const m of q.matchAll(TOKEN)) {
    if (m[2] && KEYS.includes(m[2].toLowerCase())) {
      filters.push({ key: m[2].toLowerCase(), value: (m[3] ?? m[4] ?? '').toLowerCase(), not: m[1] === '-' });
    } else if (m[6] !== undefined) {
      if (m[5] === '-') {
        if (m[6]) without.push(m[6].toLowerCase());
      } else words.push(m[6]);
    } else {
      const w = m[0];
      if (w.startsWith('-') && w.length > 1) without.push(w.slice(1).toLowerCase());
      else words.push(w);
    }
  }
  return { words: words.join(' '), filters, without };
}

export const hasFilters = (p: ParsedQuery) => p.filters.length > 0 || p.without.length > 0;

/** Tag ids by id or label ("important", "remember", "todo", "to-do"). */
function tagId(v: string): string | null {
  if (!v) return null;
  if (['todo', 'to-do', 'task', 'tasks'].includes(v)) return TODO_TAG.id;
  const t = NOTE_TAGS.find((t) => t.id === v || t.label.toLowerCase().startsWith(v));
  return t?.id ?? null;
}

function days(v: string): number | null {
  if (v === 'today') return 0;
  if (v === 'yesterday') return 1;
  if (v === 'week') return 7;
  if (v === 'month') return 31;
  const m = /^(\d+)([dwm]?)$/.exec(v);
  if (!m) return null;
  return Number(m[1]) * ({ d: 1, w: 7, m: 31, '': 1 } as Record<string, number>)[m[2]];
}

function since(n: number): number {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - n).getTime();
}

function test(p: NodeData, f: Filter): boolean {
  const tags = p.tags ?? [];
  switch (f.key) {
    case 'tag': {
      const id = tagId(f.value);
      if (!id) return false;
      return tags.some((t) => t.tag === id && !(id === 'todo' && t.done));
    }
    case 'due': {
      const open = tags.filter((t) => t.due && !t.done);
      return open.some((t) => {
        const n = daysUntil(t.due!);
        if (n === null) return false;
        if (f.value === 'overdue' || f.value === 'yesterday') return n < 0;
        if (f.value === 'today') return n <= 0;
        if (f.value === 'week') return n <= 7;
        if (f.value === 'any' || f.value === '') return true;
        const lim = days(f.value);
        return lim !== null && n <= lim;
      });
    }
    case 'in': {
      if (!f.value) return false;
      const sec = getNode(p.parent);
      const nb = getNode(sec?.parent);
      return [sec?.name, nb?.name].some((name) => !!name && name.toLowerCase().startsWith(f.value));
    }
    case 'updated':
    case 'created': {
      const n = days(f.value);
      return n !== null && (f.key === 'updated' ? p.updated : p.created) >= since(n);
    }
    case 'is':
      return f.value === 'pinned' ? isPinned(p.id) : f.value === 'subpage' ? (p.level ?? 0) > 0 : false;
    case 'has':
      if (f.value === 'link' || f.value === 'links') return !!p.links?.length;
      if (f.value === 'todo' || f.value === 'todos') return tags.some((t) => t.tag === 'todo' && !t.done);
      if (f.value === 'due') return tags.some((t) => t.due && !t.done);
      return false;
  }
  return false;
}

export interface SearchHit {
  id: string;
  /** The text matched, for the snippet. */
  terms: string[];
  text: string;
}

let cachedIndex: { version: number; ms: MiniSearch<{ id: string; name: string; text: string }> } | null = null;

function searchIndex(): MiniSearch<{ id: string; name: string; text: string }> {
  const version = getNodesVersion();
  if (cachedIndex && cachedIndex.version === version) return cachedIndex.ms;
  const ms = new MiniSearch<{ id: string; name: string; text: string }>({
    fields: ['name', 'text'],
    storeFields: ['text'],
    searchOptions: { prefix: true, fuzzy: 0.15, combineWith: 'AND', boost: { name: 3 } },
  });
  ms.addAll(
    livePages()
      .filter((p) => !inLockedSection(p.id))
      .map((n) => ({ id: n.id, name: n.name, text: n.text ?? '' })),
  );
  cachedIndex = { version, ms };
  return ms;
}

/** Pages matching the query: by relevance when it has words, else most recently changed first. */
export function runSearch(q: string, limit = 30): SearchHit[] {
  const parsed = parseQuery(q);
  const pages = livePages().filter((p) => {
    if (inLockedSection(p.id)) return false;
    if (!parsed.filters.every((f) => test(p, f) !== f.not)) return false;
    if (!parsed.without.length) return true;
    const hay = `${p.name} ${p.text ?? ''}`.toLowerCase();
    return !parsed.without.some((w) => hay.includes(w));
  });
  if (!parsed.words.trim()) {
    return pages
      .sort((a, b) => b.updated - a.updated)
      .slice(0, limit)
      .map((p) => ({ id: p.id, terms: [], text: p.text ?? '' }));
  }
  const allowed = new Set(pages.map((p) => p.id));
  return searchIndex()
    .search(parsed.words)
    .filter((r) => allowed.has(String(r.id)))
    .slice(0, limit)
    .map((r) => ({ id: String(r.id), terms: r.terms, text: String(r.text ?? '') }));
}
