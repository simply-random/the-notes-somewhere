import { useEffect } from 'react';
import type * as Y from 'yjs';
import { pageBlocks, pageOcr, pageStrokes, type Stroke } from './docs';
import { isBlobRef, resolveBlobUrl } from './blobs';
import { recognizeImage, recognizeInk } from './ocr';

/** Which pen strokes the handwriting text was read from (moving strokes keeps it). */
function inkKey(strokes: Stroke[]): string {
  const ids = strokes.map((s) => s.id).sort();
  let h = 0;
  for (const id of ids) for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `${ids.length}:${h.toString(36)}`;
}

const idle = (f: () => void): (() => void) => {
  if ('requestIdleCallback' in window) {
    const id = window.requestIdleCallback(f, { timeout: 5000 });
    return () => window.cancelIdleCallback(id);
  }
  const id = setTimeout(f, 200);
  return () => clearTimeout(id);
};

/**
 * Reads the page's handwriting and pictures in the background, a few seconds after they change, and
 * keeps the text in the page (pageOcr) for search. Each picture is read once; handwriting again when
 * strokes are added or erased. Writes are marked 'ocr', so they do not count as edits of the page.
 */
export function useOcrIndex(doc: Y.Doc, enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    const ocr = pageOcr(doc);
    const blocks = pageBlocks(doc);
    const strokes = pageStrokes(doc);
    let stopped = false;
    let running = false;
    let again = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelIdle: (() => void) | undefined;

    const write = (f: () => void) => {
      if (!stopped) doc.transact(f, 'ocr');
    };

    const run = async () => {
      if (stopped) return;
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        const pens = [...strokes.values()].filter((s) => s.tool === 'pen');
        const key = inkKey(pens);
        const cur = ocr.get('ink');
        if (!pens.length) {
          if (cur) write(() => ocr.delete('ink'));
        } else if (cur?.key !== key) {
          const text = await recognizeInk(pens);
          if (!stopped && inkKey([...strokes.values()].filter((s) => s.tool === 'pen')) === key) write(() => ocr.set('ink', { key, text }));
        }
        for (const b of [...blocks.values()]) {
          if (stopped) break;
          if (b.type !== 'image' || !b.src || ocr.has(b.id)) continue;
          const imgSrc = isBlobRef(b.src) ? await resolveBlobUrl(b.src) : b.src;
          const text = await recognizeImage(imgSrc);
          if (!stopped && blocks.has(b.id)) write(() => ocr.set(b.id, { text }));
        }
        // Text of pictures deleted for good (not just now: undo may bring them back while the page is open).
      } catch {
        // Recognition is a nice-to-have: tried again on the next change.
      } finally {
        running = false;
        if (again && !stopped) {
          again = false;
          schedule();
        }
      }
    };

    const schedule = () => {
      clearTimeout(timer);
      cancelIdle?.();
      cancelIdle = undefined;
      timer = setTimeout(() => {
        if (!stopped) cancelIdle = idle(() => void run());
      }, 4000);
    };
    // Text of pictures deleted in an earlier visit.
    const stale = [...ocr.keys()].filter((k) => k !== 'ink' && !blocks.has(k));
    if (stale.length) write(() => stale.forEach((k) => ocr.delete(k)));
    schedule();
    strokes.observe(schedule);
    blocks.observe(schedule);
    return () => {
      stopped = true;
      clearTimeout(timer);
      cancelIdle?.();
      strokes.unobserve(schedule);
      blocks.unobserve(schedule);
    };
  }, [doc, enabled]);
}
