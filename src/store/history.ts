import * as Y from 'yjs';
import { blockFragment, pageBlocks, pageFiles, pageMeta, pageOcr, pageStrokes } from './docs';

/**
 * Page history. The server keeps earlier versions of every page (see server/storage.mjs): how the page
 * looked each time it was left alone for a few minutes, thinned out with age. Restoring one writes its
 * content into the page as a normal edit, so it syncs to every device, and the state it replaces is
 * kept as a version first.
 */

export interface PageVersion {
  id: number;
  /** When the page was in this state (ms). */
  at: number;
  /** Stored size in bytes. */
  size: number;
}

async function call(path: string, init?: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`/api/history/${path}`, init);
  } catch {
    throw new Error('The page history is on the server: connect to it and try again.');
  }
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error ?? `The server answered ${res.status}.`);
  }
  return res;
}

export async function listVersions(pageId: string): Promise<PageVersion[]> {
  return (await call(pageId)).json();
}

/** One version as a separate, read-only doc. */
export async function loadVersion(pageId: string, id: number): Promise<Y.Doc> {
  const data = new Uint8Array(await (await call(`${pageId}/${id}`)).arrayBuffer());
  const doc = new Y.Doc();
  Y.applyUpdate(doc, data);
  return doc;
}

/** Asks the server to keep the page's current state as a version (before a restore). */
export async function keepCurrent(pageId: string): Promise<void> {
  await call(`${pageId}/keep`, { method: 'POST' });
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function copyMap<T>(from: Y.Map<T>, to: Y.Map<T>): void {
  for (const k of [...to.keys()]) if (!from.has(k)) to.delete(k);
  from.forEach((v, k) => {
    if (!same(to.get(k), v)) to.set(k, v);
  });
}

/**
 * Makes `doc` look like `old`: boxes, ink, files and the text of every box. Unchanged parts are left
 * alone, so the edit is small and a box being typed in elsewhere is only touched if its text differs.
 */
export function restoreInto(doc: Y.Doc, old: Y.Doc): void {
  doc.transact(() => {
    copyMap(pageBlocks(old), pageBlocks(doc));
    copyMap(pageStrokes(old), pageStrokes(doc));
    copyMap(pageFiles(old), pageFiles(doc));
    copyMap(pageOcr(old), pageOcr(doc));
    copyMap(pageMeta(old), pageMeta(doc));
    pageBlocks(old).forEach((b) => {
      if (b.type !== 'text') return;
      const src = blockFragment(old, b.id);
      const dst = blockFragment(doc, b.id);
      if (src.toString() === dst.toString()) return;
      dst.delete(0, dst.length);
      dst.insert(
        0,
        src.toArray().map((c) => c.clone() as Y.XmlElement | Y.XmlText),
      );
    });
  });
}

/** "Today 14:05", "Yesterday 09:30", "Mon 1 Dec 16:20", with the year when it isn't this year. */
export function versionLabel(at: number, now = new Date()): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(now) - day(d)) / 86400_000);
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Yesterday ${time}`;
  const opts: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short' };
  if (d.getFullYear() !== now.getFullYear()) opts.year = 'numeric';
  return `${d.toLocaleDateString(undefined, opts)} ${time}`;
}
