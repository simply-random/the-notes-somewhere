import type * as Y from 'yjs';
import type { JSONContent } from '@tiptap/core';
import { yXmlFragmentToProseMirrorRootNode, yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import { nanoid } from 'nanoid';
import { blockFragment, pageBlocks, pageFiles, pageOcr, pageStrokes, type Block, type Stroke } from './docs';
import { isBlobRef, resolveBlobUrl } from './blobs';
import { editorSchema, fillFragment } from './templates';

/**
 * The page clipboard: boxes (with their text, files and the text read from pictures) and ink copied
 * with Copy or Cut, ready to paste on this page or another one. The system clipboard gets the plain
 * text (and a single picture as an image), so pasting into other apps still works; a paste in the
 * app uses these items while the system clipboard still holds what was copied here.
 */
export interface Clip {
  blocks: { block: Block; content?: JSONContent[]; file?: string; ocr?: string }[];
  strokes: Stroke[];
  /** The plain text put on the system clipboard (empty when there is none). */
  text: string;
  /** The byte size of a single picture written as PNG to the system clipboard, if any. */
  imageBytes?: number;
  /** The top-left corner of what was copied, so a paste keeps the items' places relative to each other. */
  x: number;
  y: number;
}

let clip: Clip | null = null;

export const hasClip = () => !!clip;
export function clearClip(): void {
  clip = null;
}

/** The plain text of a text box, paragraphs on their own lines. */
export function boxText(doc: Y.Doc, blockId: string): string {
  try {
    const root = yXmlFragmentToProseMirrorRootNode(blockFragment(doc, blockId), editorSchema());
    return root.textBetween(0, root.content.size, '\n', ' ').trim();
  } catch {
    return '';
  }
}

function bounds(blocks: Block[], strokes: Stroke[]) {
  let x = Infinity;
  let y = Infinity;
  for (const b of blocks) {
    x = Math.min(x, b.x);
    y = Math.min(y, b.y);
  }
  for (const s of strokes) {
    for (let i = 0; i + 1 < s.pts.length; i += 3) {
      x = Math.min(x, s.pts[i]);
      y = Math.min(y, s.pts[i + 1]);
    }
  }
  return { x: Number.isFinite(x) ? x : 0, y: Number.isFinite(y) ? y : 0 };
}

async function toPng(src: string): Promise<Blob> {
  const url = isBlobRef(src) ? await resolveBlobUrl(src) : src;
  const blob = await (await fetch(url)).blob();
  if (blob.type === 'image/png') return blob;
  const img = new Image();
  img.src = url;
  await img.decode();
  const c = document.createElement('canvas');
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  c.getContext('2d')!.drawImage(img, 0, 0);
  return new Promise((ok, fail) => c.toBlob((b) => (b ? ok(b) : fail(new Error('no image'))), 'image/png'));
}

/** Puts a picture on the system clipboard (as PNG, the one image type browsers write). Returns its PNG byte size, or null. */
export async function copyPicture(src: string, text = ''): Promise<number | null> {
  try {
    const png = await toPng(src);
    const parts: Record<string, Blob> = { 'image/png': png };
    if (text) parts['text/plain'] = new Blob([text], { type: 'text/plain' });
    await navigator.clipboard.write([new ClipboardItem(parts)]);
    return png.size;
  } catch {
    return null;
  }
}

/** Copies boxes and strokes of a page to the page clipboard (and their text to the system clipboard). */
export async function copyItems(doc: Y.Doc, blockIds: Iterable<string>, strokeIds: Iterable<string> = []): Promise<void> {
  const blocksMap = pageBlocks(doc);
  const strokesMap = pageStrokes(doc);
  const files = pageFiles(doc);
  const ocr = pageOcr(doc);
  const blocks = [...blockIds].map((id) => blocksMap.get(id)).filter((b): b is Block => !!b).sort((a, b) => a.y - b.y || a.x - b.x);
  const strokes = [...strokeIds].map((id) => strokesMap.get(id)).filter((s): s is Stroke => !!s);
  if (!blocks.length && !strokes.length) return;
  const texts: string[] = [];
  const items: Clip['blocks'] = blocks.map((b) => {
    const item: Clip['blocks'][number] = { block: { ...b } };
    if (b.type === 'text') {
      item.content = (yXmlFragmentToProsemirrorJSON(blockFragment(doc, b.id)).content ?? []) as JSONContent[];
      const t = boxText(doc, b.id);
      if (t) texts.push(t);
    }
    if (b.type === 'file') item.file = files.get(b.id);
    const read = ocr.get(b.id)?.text;
    if (read) item.ocr = read;
    return item;
  });
  const text = texts.join('\n\n');
  const next: Clip = { blocks: items, strokes: strokes.map((s) => ({ ...s, pts: [...s.pts] })), text, ...bounds(blocks, strokes) };
  clip = next;
  // A single picture also goes on the system clipboard as an image, for other apps.
  const only = blocks.length === 1 && !strokes.length && blocks[0].type === 'image' ? blocks[0] : null;
  if (only?.src) {
    const size = await copyPicture(only.src, text);
    if (size !== null) {
      next.imageBytes = size;
      return;
    }
  }
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Without clipboard access the items are still pasted in the app (Paste in the menu).
  }
}

/** Removes boxes and strokes (after a copy, for Cut). Text stays in the doc so undo brings it back. */
export function removeItems(doc: Y.Doc, blockIds: Iterable<string>, strokeIds: Iterable<string> = []): void {
  const blocksMap = pageBlocks(doc);
  const strokesMap = pageStrokes(doc);
  doc.transact(() => {
    for (const id of blockIds) blocksMap.delete(id);
    for (const id of strokeIds) strokesMap.delete(id);
  });
}

/**
 * Whether a paste should use the page clipboard: it holds something, and the system clipboard still
 * holds what was copied with it (so screenshots or text copied elsewhere since then win).
 */
export function clipMatches(systemText: string | null, systemFiles: File[] = []): boolean {
  if (!clip) return false;
  if (systemFiles.length > 0) {
    return clipHasPicture() && systemFiles.length === 1 && clip.imageBytes !== undefined && systemFiles[0].size === clip.imageBytes;
  }
  // Without access to the system clipboard (some browsers), the page clipboard is used.
  if (systemText === null) return true;
  return systemText.replace(/\r\n/g, '\n').trim() === clip.text.trim();
}

/** Pastes the page clipboard with its top-left corner at `at`. Returns the new boxes' and strokes' ids. */
export function pasteClip(doc: Y.Doc, at: { x: number; y: number }): { blocks: string[]; strokes: string[] } {
  const out = { blocks: [] as string[], strokes: [] as string[] };
  if (!clip) return out;
  const c = clip;
  const dx = Math.round(at.x - c.x);
  const dy = Math.round(at.y - c.y);
  const blocksMap = pageBlocks(doc);
  const strokesMap = pageStrokes(doc);
  const files = pageFiles(doc);
  const ocr = pageOcr(doc);
  doc.transact(() => {
    for (const item of c.blocks) {
      const id = nanoid(10);
      if (item.content) fillFragment(doc, id, item.content.length ? item.content : [{ type: 'paragraph' }]);
      if (item.file) files.set(id, item.file);
      if (item.ocr) ocr.set(id, { text: item.ocr });
      blocksMap.set(id, { ...item.block, id, x: Math.max(0, item.block.x + dx), y: Math.max(0, item.block.y + dy) });
      out.blocks.push(id);
    }
    for (const s of c.strokes) {
      const id = nanoid(10);
      const pts = s.pts.map((v, i) => (i % 3 === 0 ? v + dx : i % 3 === 1 ? v + dy : v));
      strokesMap.set(id, { ...s, id, pts });
      out.strokes.push(id);
    }
  });
  return out;
}

/** Whether the page clipboard holds a picture (so a picture on the system clipboard may be ours). */
export const clipHasPicture = () => !!clip?.blocks.some((b) => b.block.type === 'image');
