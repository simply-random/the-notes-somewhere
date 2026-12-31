import { LOCAL_ONLY } from '../store/mode';
import type { MouseEvent as ReactMouseEvent } from 'react';
import type { Editor } from '@tiptap/react';
import type * as Y from 'yjs';
import type { MenuItem, MenuState } from './Menu';
import { FormatBar } from './FormatBar';
import { NOTE_TAGS, TODO_TAG } from '../editor/tags';
import { pageUrl } from '../editor/extensions';
import { pageBlocks, pageOcr, pageStrokes, pageFiles, type Block } from '../store/docs';
import { clipHasPicture, clipMatches, copyItems, hasClip, pasteClip, removeItems } from '../store/clip';
import {
  NO_INK,
  deleteInkStore,
  inkSelStore,
  inkToTextStore,
  openEditorDialog,
  openHistory,
  pickFiles,
  printPages,
  selectionSize,
  setTool,
} from '../store/hooks';
import { isSafeViewable, openDataUrl, saveDataUrl } from '../store/files';

/**
 * The right-click menus on a page: for text in a box (with a row of formatting buttons),
 * for a picture, a file, a box's top bar, what the lasso selected, and the page itself. Shift+right-click
 * shows the browser's own menu (spelling suggestions, for one).
 */

export interface PageMenuContext {
  doc: Y.Doc;
  pageId: string;
  title: string;
  /** In a password-protected section (no history or printing). */
  locked: boolean;
  decryptKey?: CryptoKey | null;
  /** A point on the page canvas, from a point on the screen. */
  pointFrom: (clientX: number, clientY: number) => { x: number; y: number };
  /** Where Insert › Picture / File / PDF put what is picked. */
  setInsertAt: (p: { x: number; y: number }) => void;
  addText: (x: number, y: number, init?: (e: Editor) => void, minW?: number) => void;
  addFiles: (files: File[], at: { x: number; y: number }) => unknown;
  deleteBlock: (id: string) => void;
}

const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
const K = MAC ? '⌘' : 'Ctrl+';

/** What the system clipboard holds. `text` is null when the browser does not let the app read it. */
async function readClipboard(): Promise<{ text: string | null; html: string | null; files: File[] }> {
  const out = { text: null as string | null, html: null as string | null, files: [] as File[] };
  try {
    for (const item of await navigator.clipboard.read()) {
      const imgType = item.types.find((t) => t === 'image/png') ?? item.types.find((t) => t.startsWith('image/'));
      if (imgType) out.files.push(new File([await item.getType(imgType)], `pasted.${imgType.slice(6)}`, { type: imgType }));
      for (const type of item.types) {
        if (type === 'text/plain' && out.text === null) out.text = await (await item.getType(type)).text();
        else if (type === 'text/html' && out.html === null) out.html = await (await item.getType(type)).text();
      }
    }
    out.text ??= '';
  } catch {
    try {
      out.text = await navigator.clipboard.readText();
    } catch {
      // Not allowed: the caller says to use the keyboard instead.
    }
  }
  return out;
}

const cannotRead = (plain: boolean) =>
  window.alert(`The browser did not let the app read the clipboard. Press ${K}${plain ? 'Shift+' : ''}V to paste instead.`);

/** Paste on the page at a point: copied boxes and ink, pictures, or text in a new box. */
async function pasteOnPage(ctx: PageMenuContext, at: { x: number; y: number }, plain: boolean) {
  const c = await readClipboard();
  if (!plain && hasClip() && clipMatches(c.text, c.files) && !(c.files.length && !clipHasPicture())) {
    pasteClip(ctx.doc, at);
    return;
  }
  if (!plain && c.files.length) {
    await ctx.addFiles(c.files, at);
    return;
  }
  const html = plain ? null : c.html;
  if (html || c.text) {
    ctx.addText(at.x, at.y, (e) => (html ? e.view.pasteHTML(html) : e.view.pasteText(c.text!)), 420);
    return;
  }
  if (c.text === null) cannotRead(plain);
}

/** Paste into a text box, where its cursor is. */
async function pasteInto(ed: Editor, ctx: PageMenuContext, plain: boolean) {
  const c = await readClipboard();
  if (ed.isDestroyed || !ed.isEditable) return;
  ed.view.focus();
  if (!plain && c.html) ed.view.pasteHTML(c.html);
  else if (c.text) ed.view.pasteText(c.text);
  // Just a picture: it goes under the box, as with Ctrl+V.
  else if (c.files.length && !plain) await ctx.addFiles(c.files, belowBox(ed));
  else if (c.text === null) cannotRead(plain);
}

function belowBox(ed: Editor) {
  const el = ed.view.dom.closest<HTMLElement>('.block');
  return el ? { x: el.offsetLeft, y: el.offsetTop + el.offsetHeight + 12 } : { x: 40, y: 40 };
}

/** Runs a browser editing command (cut, copy) on the text box's selection. */
function editCommand(ed: Editor, cmd: 'cut' | 'copy') {
  ed.view.focus();
  if (!document.execCommand(cmd)) window.alert(`Press ${K}${cmd === 'cut' ? 'X' : 'C'} to ${cmd}.`);
}

function copyText(text: string) {
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).catch(() => window.prompt('Copy this:', text));
  else window.prompt('Copy this:', text);
}

/** Moves a box above (or below) all the others. */
function restack(doc: Y.Doc, id: string, where: 'front' | 'back') {
  const map = pageBlocks(doc);
  const b = map.get(id);
  if (!b) return;
  const zs = [...map.values()].filter((o) => o.id !== id && !o.printout).map((o) => o.z ?? 0);
  if (!zs.length) return;
  map.set(id, { ...b, z: where === 'front' ? Math.max(...zs) + 1 : Math.min(...zs) - 1 });
}

function patchBlock(doc: Y.Doc, id: string, patch: Partial<Block>, remove: (keyof Block)[] = []) {
  const map = pageBlocks(doc);
  const b = map.get(id);
  if (!b) return;
  const next: Block = { ...b, ...patch };
  for (const k of remove) delete next[k];
  map.set(id, next);
}

const extOf = (dataUrl: string) => {
  if (dataUrl.startsWith('blob:') || dataUrl.startsWith('eblob:')) return 'png';
  const m = /^data:image\/([a-z0-9+.-]+)/i.exec(dataUrl)?.[1]?.toLowerCase() ?? 'png';
  return m === 'jpeg' ? 'jpg' : m.replace('svg+xml', 'svg');
};

/** Cut, copy, order and delete: for any box. */
function boxItems(ctx: PageMenuContext, b: Block, opts: { cut?: string; copy?: string } = {}): MenuItem[] {
  const items: MenuItem[] = [
    {
      label: opts.cut ?? 'Cut',
      hint: opts.cut ? undefined : `${K}X`,
      onClick: () => {
        void copyItems(ctx.doc, [b.id]);
        removeItems(ctx.doc, [b.id]);
      },
    },
    { label: opts.copy ?? 'Copy', hint: opts.copy ? undefined : `${K}C`, onClick: () => void copyItems(ctx.doc, [b.id]) },
  ];
  if (!b.printout) {
    items.push(
      { label: 'Bring to front', sep: true, onClick: () => restack(ctx.doc, b.id, 'front') },
      { label: 'Send to back', onClick: () => restack(ctx.doc, b.id, 'back') },
    );
  }
  items.push({ label: 'Delete', sep: true, danger: true, onClick: () => ctx.deleteBlock(b.id) });
  return items;
}

function textMenu(ctx: PageMenuContext, ed: Editor, b: Block | undefined): Omit<MenuState, 'x' | 'y'> {
  const ro = !ed.isEditable;
  const empty = ed.state.selection.empty;
  const items: MenuItem[] = [
    { label: 'Cut', hint: `${K}X`, disabled: ro || empty, onClick: () => editCommand(ed, 'cut') },
    { label: 'Copy', hint: `${K}C`, disabled: empty, onClick: () => editCommand(ed, 'copy') },
  ];
  if (!ro) {
    items.push(
      { label: 'Paste', hint: `${K}V`, onClick: () => void pasteInto(ed, ctx, false) },
      { label: 'Paste as plain text', hint: `${K}Shift+V`, onClick: () => void pasteInto(ed, ctx, true) },
      {
        label: 'Tag',
        sep: true,
        children: [
          { label: `${TODO_TAG.icon}  ${TODO_TAG.label}`, hint: `${K}${TODO_TAG.key}`, onClick: () => ed.chain().focus().toggleTaskList().run() },
          ...NOTE_TAGS.map((t) => ({ label: `${t.icon}  ${t.label}`, hint: `${K}${t.key}`, onClick: () => ed.chain().focus().toggleNoteTag(t.id).run() })),
          { label: 'Remove tag', sep: true, hint: `${K}0`, onClick: () => ed.chain().focus().clearNoteTags().run() },
        ],
      },
      { label: 'Link…', hint: `${K}K`, onClick: () => openEditorDialog({ type: 'link', editor: ed }) },
    );
  }
  items.push(
    { label: 'Copy link to page', sep: ro, onClick: () => copyText(pageUrl(ctx.pageId)) },
    { label: 'Select all in the box', sep: true, hint: `${K}A`, onClick: () => ed.chain().focus().selectAll().run() },
  );
  if (b) items.push({ label: 'Box', children: boxItems(ctx, b, { cut: 'Cut box', copy: 'Copy box' }) });
  return { items, bar: ro ? undefined : <FormatBar ed={ed} /> };
}

function pictureMenu(ctx: PageMenuContext, b: Block): MenuItem[] {
  const read = pageOcr(ctx.doc).get(b.id)?.text?.trim();
  const [cut, copy, ...rest] = boxItems(ctx, b);
  return [
    cut,
    { ...copy, label: 'Copy picture' },
    { label: 'Save picture as…', disabled: !b.src, onClick: () => b.src && void saveDataUrl(b.src, `picture.${extOf(b.src)}`, '', ctx.decryptKey) },
    {
      label: read ? 'Copy text from picture' : 'Copy text from picture (no text found yet)',
      disabled: !read,
      onClick: () => read && copyText(read),
    },
    {
      label: 'Alt text…',
      sep: true,
      onClick: () => {
        const v = window.prompt('Describe the picture for people who cannot see it (alt text):', b.alt ?? '');
        if (v !== null) patchBlock(ctx.doc, b.id, v.trim() ? { alt: v.trim().slice(0, 1000) } : {}, v.trim() ? [] : ['alt']);
      },
    },
    b.printout
      ? { label: 'Unset background', onClick: () => patchBlock(ctx.doc, b.id, {}, ['printout']) }
      : { label: 'Set picture as background', onClick: () => patchBlock(ctx.doc, b.id, { printout: true }) },
    ...rest,
  ];
}

function fileMenu(ctx: PageMenuContext, b: Block): MenuItem[] {
  const data = pageFiles(ctx.doc).get(b.id);
  const [cut, copy, ...rest] = boxItems(ctx, b);
  const canOpen = isSafeViewable(b.mime || '');
  return [
    ...(canOpen ? [{ label: 'Open', disabled: !data, onClick: () => data && void openDataUrl(data, b.mime, b.name || 'file', ctx.decryptKey) }] : []),
    { label: 'Save a copy…', disabled: !data, onClick: () => data && void saveDataUrl(data, b.name || 'file', b.mime, ctx.decryptKey) },
    { ...cut, sep: true },
    copy,
    ...rest,
  ];
}

function selectionMenu(ctx: PageMenuContext): MenuItem[] {
  const sel = inkSelStore.get();
  const hasPen = [...sel.ids].some((id) => pageStrokes(ctx.doc).get(id)?.tool === 'pen');
  return [
    {
      label: 'Cut',
      hint: `${K}X`,
      onClick: () => {
        void copyItems(ctx.doc, sel.blocks, sel.ids);
        removeItems(ctx.doc, sel.blocks, sel.ids);
        inkSelStore.set(NO_INK);
      },
    },
    { label: 'Copy', hint: `${K}C`, onClick: () => void copyItems(ctx.doc, sel.blocks, sel.ids) },
    { label: 'Handwriting to text', sep: true, disabled: !hasPen, onClick: () => inkToTextStore.set(inkToTextStore.get() + 1) },
    { label: 'Delete', sep: true, hint: 'Del', danger: true, onClick: () => deleteInkStore.set(deleteInkStore.get() + 1) },
  ];
}

function pageMenu(ctx: PageMenuContext, at: { x: number; y: number }): MenuItem[] {
  const items: MenuItem[] = [];
  const insert = (kind: 'images' | 'files' | 'pdf') => () => {
    ctx.setInsertAt(at);
    pickFiles(kind);
  };
  const blocks = [...pageBlocks(ctx.doc).values()].filter((b) => !b.printout);
  const strokes = [...pageStrokes(ctx.doc).keys()];
  items.push(
    { label: 'Paste', hint: `${K}V`, onClick: () => void pasteOnPage(ctx, at, false) },
    { label: 'Paste as plain text', onClick: () => void pasteOnPage(ctx, at, true) },
    { label: 'Text box here', sep: true, onClick: () => ctx.addText(at.x, at.y) },
    { label: 'Picture…', onClick: insert('images') },
    { label: 'File…', onClick: insert('files') },
    { label: 'PDF printout…', onClick: insert('pdf') },
    {
      label: 'Select everything on the page',
      sep: true,
      disabled: !blocks.length && !strokes.length,
      onClick: () => {
        setTool({ mode: 'lasso' });
        inkSelStore.set({ ids: new Set(strokes), blocks: new Set(blocks.map((b) => b.id)), dx: 0, dy: 0 });
      },
    },
  );
  items.push({ label: 'Copy link to page', sep: true, onClick: () => copyText(pageUrl(ctx.pageId)) });
  if (!ctx.locked) {
    items.push(
      { label: 'Print or save as PDF…', hint: `${K}P`, onClick: () => printPages({ ids: [ctx.pageId], title: ctx.title || 'Untitled Page' }) },
      ...(LOCAL_ONLY ? [] : [{ label: 'Page history…', onClick: () => openHistory(ctx.pageId) }]),
    );
  }
  return items;
}

/**
 * The menu for a right-click (or a long press) on the page, or null to leave the browser's own menu:
 * with Shift held, and for a long press on text on a touch screen (where it selects text).
 */
export function contentMenuFor(e: ReactMouseEvent, ctx: PageMenuContext, touch: boolean): MenuState | null {
  if (e.shiftKey) return null;
  const target = e.target as HTMLElement;
  const screen = { x: e.clientX, y: e.clientY };
  const at = ctx.pointFrom(e.clientX, e.clientY);
  const drawing = !!target.closest('.ink-surface');
  // Under the drawing surface: the box at that point, if any.
  const under = drawing
    ? document.elementsFromPoint(e.clientX, e.clientY).find((el) => el !== target && el.closest('.canvas .block[data-block]'))
    : target;
  const blockEl = (under as HTMLElement | undefined)?.closest<HTMLElement>('.block[data-block]');
  const b = blockEl?.dataset.block ? pageBlocks(ctx.doc).get(blockEl.dataset.block) : undefined;

  // What the lasso selected: right-click on it (or on one of its boxes).
  const sel = inkSelStore.get();
  if (selectionSize(sel)) {
    const r = document.querySelector('.canvas .lasso-box')?.getBoundingClientRect();
    const inBox = r && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    if (inBox || (b && sel.blocks.has(b.id))) return { ...screen, items: selectionMenu(ctx) };
  }

  if (b && !drawing) {
    const pm = target.closest<HTMLElement & { editor?: Editor }>('.ProseMirror');
    if (pm?.editor && !target.closest('.block-grip')) {
      if (touch) return null;
      return { ...screen, ...textMenu(ctx, pm.editor, b) };
    }
  }
  if (b?.type === 'image') return { ...screen, items: pictureMenu(ctx, b) };
  if (b?.type === 'file') return { ...screen, items: fileMenu(ctx, b) };
  if (b) return { ...screen, items: boxItems(ctx, b, { cut: 'Cut box', copy: 'Copy box' }) };
  // A long press while drawing with a finger is part of drawing, not a menu.
  if (drawing && touch) return null;
  return { ...screen, items: pageMenu(ctx, at) };
}
