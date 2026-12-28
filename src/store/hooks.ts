import { useEffect, useReducer, useSyncExternalStore } from 'react';
import type * as Y from 'yjs';
import type { Editor } from '@tiptap/react';
import type { PaperStyle, PenStyle } from './docs';

/** Re-renders the component whenever the Yjs type (or anything inside it) changes. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function useYObserve(type: Y.AbstractType<any> | null | undefined): void {
  const [, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    if (!type) return;
    const f = () => bump();
    type.observeDeep(f);
    return () => type.unobserveDeep(f);
  }, [type]);
}

/** The text editor that has focus, so the toolbar can format it. */
let activeEditor: Editor | null = null;
const listeners = new Set<() => void>();

export function setActiveEditor(e: Editor | null): void {
  if (activeEditor === e) return;
  activeEditor = e;
  listeners.forEach((l) => l());
}

export function clearActiveEditor(e: Editor | null): void {
  if (activeEditor === e) setActiveEditor(null);
}

export function useActiveEditor(): Editor | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => activeEditor,
  );
}

export function blurEditing(): void {
  const el = document.activeElement as HTMLElement | null;
  if (el && el !== document.body && el.closest('.canvas')) el.blur();
}

/** A tiny external store for app-wide UI state that several components read. */
export function createStore<T>(initial: T) {
  let value = initial;
  const subs = new Set<() => void>();
  const subscribe = (l: () => void) => {
    subs.add(l);
    return () => {
      subs.delete(l);
    };
  };
  return {
    get: () => value,
    set(next: T) {
      if (Object.is(next, value)) return;
      value = next;
      subs.forEach((l) => l());
    },
    use: () => useSyncExternalStore(subscribe, () => value),
  };
}

/** The pointer tool on the page: type (click to write), draw with pen / highlighter / eraser, or select ink. */
export type ToolMode = 'type' | 'pen' | 'highlighter' | 'eraser' | 'lasso';
export interface Tool {
  mode: ToolMode;
  pen: { color: string; size: number; style?: PenStyle };
  highlighter: { color: string; size: number };
}

/**
 * What the lasso picked: stroke ids, box ids (text boxes, pictures, files), and how far they are being
 * dragged (shown while dragging, written to the page on release).
 */
export interface InkSelection {
  ids: ReadonlySet<string>;
  blocks: ReadonlySet<string>;
  dx: number;
  dy: number;
}
export const NO_INK: InkSelection = { ids: new Set(), blocks: new Set(), dx: 0, dy: 0 };
export const selectionSize = (s: InkSelection) => s.ids.size + s.blocks.size;
export const inkSelStore = createStore<InkSelection>(NO_INK);
/** Asks the open page to delete what the lasso picked (the toolbar's Delete button). */
export const deleteInkStore = createStore(0);
/** Asks the open page to turn the lassoed handwriting into a text box. */
export const inkToTextStore = createStore(0);

const TOOL_KEY = 'notes-tool';
function loadTool(): Tool {
  const base: Tool = { mode: 'type', pen: { color: 'var(--text)', size: 3 }, highlighter: { color: '#ffd400', size: 16 } };
  try {
    const saved = JSON.parse(localStorage.getItem(TOOL_KEY) || '{}');
    return { ...base, pen: { ...base.pen, ...saved.pen }, highlighter: { ...base.highlighter, ...saved.highlighter } };
  } catch {
    return base;
  }
}

export const toolStore = createStore<Tool>(loadTool());
export function setTool(patch: Partial<Tool>): void {
  // Drawing takes focus from the text box, so Ctrl+Z then undoes strokes rather than typing.
  if (patch.mode && patch.mode !== 'type') blurEditing();
  if (patch.mode && patch.mode !== 'lasso') inkSelStore.set(NO_INK);
  const next = { ...toolStore.get(), ...patch };
  toolStore.set(next);
  localStorage.setItem(TOOL_KEY, JSON.stringify({ pen: next.pen, highlighter: next.highlighter }));
}

/** Commands from the toolbar to the open page (which registers itself as the handler). */
export type PageCommand =
  | { type: 'images'; files: File[] }
  | { type: 'files'; files: File[] }
  | { type: 'pdf'; file: File }
  | { type: 'table' }
  | { type: 'text'; init: (e: Editor) => void }
  | { type: 'paper'; style: PaperStyle };
let pageHandler: ((c: PageCommand) => void) | null = null;
export const pageCommandStore = createStore(false);
export function setPageHandler(h: ((c: PageCommand) => void) | null): void {
  pageHandler = h;
  pageCommandStore.set(!!h);
}
export function runPageCommand(c: PageCommand): void {
  pageHandler?.(c);
}

/** Opens a file picker (must run inside a click or key press) and sends the picked files to the page. */
export function pickFiles(kind: 'images' | 'files' | 'pdf'): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = kind !== 'pdf';
  if (kind === 'images') input.accept = 'image/*';
  if (kind === 'pdf') input.accept = 'application/pdf,.pdf';
  input.onchange = () => {
    const files = [...(input.files ?? [])];
    if (!files.length) return;
    if (kind === 'pdf') runPageCommand({ type: 'pdf', file: files[0] });
    else runPageCommand({ type: kind, files });
  };
  input.click();
}

/** The dialog open for a text box: link (Ctrl+K), equation, or to-do due date. */
export type EditorDialog =
  | { type: 'link'; editor: Editor }
  | { type: 'math'; editor: Editor; display: boolean; latex?: string; pos?: number }
  | { type: 'due'; editor: Editor }
  | { type: 'diagram'; editor: Editor; code?: string; pos?: number };
export const editorDialogStore = createStore<EditorDialog | null>(null);
export const openEditorDialog = (d: EditorDialog | null) => editorDialogStore.set(d);

/**
 * Content waiting for a page that was just created (a note shared from another app): the page puts it
 * in a new text box once it opens.
 */
let pendingCapture: { pageId: string; content: unknown } | null = null;
export function setPendingCapture(pageId: string, content: unknown): void {
  pendingCapture = { pageId, content };
}
export function takePendingCapture(pageId: string): unknown {
  if (pendingCapture?.pageId !== pageId) return null;
  const c = pendingCapture.content;
  pendingCapture = null;
  return c;
}

/** Pages to print (the print preview): one page, or a section's pages in order. */
export interface PrintJob {
  ids: string[];
  title: string;
}
export const printStore = createStore<PrintJob | null>(null);
export const printPages = (job: PrintJob | null) => printStore.set(job);

/** The page whose history dialog is open. */
export const historyStore = createStore<string | null>(null);
export const openHistory = (pageId: string | null) => historyStore.set(pageId);

/** Signals Sidebar to open the Graph or Recycle Bin dialog (e.g., from the Command Palette). */
export const openGraphStore = createStore(0);
export const openGraph = () => openGraphStore.set(openGraphStore.get() + 1);
export const openBinStore = createStore(0);
export const openBin = () => openBinStore.set(openBinStore.get() + 1);
