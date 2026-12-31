import { LOCAL_ONLY } from '../store/mode';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type FocusEvent, type MouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import * as Y from 'yjs';
import { nanoid } from 'nanoid';
import type { JSONContent } from '@tiptap/core';
import type { Editor } from '@tiptap/react';
import { closePage, findNode, indexPage, openPage, pageBlocks, pageFiles, pageMeta, pageOcr, pageStrokes, type Block, type PageHandle, type PaperStyle } from '../store/docs';
import { backlinks, getNode, pathOf, updateNode } from '../store/library';
import { NO_INK, inkSelStore, openHistory, printPages, setPageHandler, takePendingCapture, toolStore, useActiveEditor, useYObserve, type PageCommand } from '../store/hooks';
import { pageHref, pageIdFromHref } from '../editor/extensions';
import { BlockFrame } from './BlockFrame';
import { TextBlock } from './TextBlock';
import { FileCard } from './FileBlock';
import { MAX_FILE_BYTES, formatSize } from '../store/files';
import { putBlob, putDataUrlAsBlob, useBlobUrl } from '../store/blobs';
import { HighlightLayer, InkLayer } from './InkLayer';
import { strokeBox } from '../store/ink';
import { Grid, History, Link2, ListTree, Lock, LockOpen, Printer } from 'lucide-react';
import { Outline } from './Outline';
import { isPdf, MAX_PDF_PAGES, pdfPageCount, renderPdf } from '../store/pdf';
import { useOcrIndex } from '../store/useOcr';
import { initials, localUser, usePeers, type Awareness, type Peer } from '../store/presence';
import { isOnline } from '../store/sync';
import {
  appendSealedUpdate,
  compactSealedLog,
  hasPlainContent,
  hasSealedContent,
  isLocked,
  keyOf,
  lockNow,
  lockOf,
  lockStore,
  sealedLog,
  sealedMap,
  sealedOf,
  touchLock,
  unlockSection,
  unseal,
  unsealDoc,
  type Sealed,
} from '../store/lock';
import { restoreInto } from '../store/history';
import { fillFragment } from '../store/templates';
import { Menu, type MenuState } from './Menu';
import { contentMenuFor, type PageMenuContext } from './ContentMenu';
import { clipHasPicture, clipMatches, copyItems, hasClip, pasteClip, removeItems } from '../store/clip';

/** Loads the page doc from IndexedDB, then shows its canvas. */
export function PageView({ pageId }: { pageId: string }) {
  const [handle, setHandle] = useState<PageHandle | null>(null);
  lockStore.use();
  useEffect(() => {
    const h = openPage(pageId);
    let alive = true;
    h.ready.then(() => {
      if (!alive) return;
      const content = takePendingCapture(pageId);
      if (content && !isLocked(pageId)) {
        const id = nanoid(10);
        h.doc.transact(() => {
          fillFragment(h.doc, id, content as JSONContent[]);
          pageBlocks(h.doc).set(id, { id, type: 'text', x: 40, y: 40, w: 420 });
        });
      }
      setHandle(h);
    });
    return () => {
      alive = false;
      setHandle(null);
      closePage(pageId);
    };
  }, [pageId]);
  if (!handle) return <div className="page-view" />;
  if (isLocked(pageId)) return <LockedPage key={pageId} pageId={pageId} handle={handle} />;
  const awareness = (handle.sync?.provider.awareness ?? null) as Awareness | null;
  return <PageCanvas key={pageId} pageId={pageId} doc={handle.doc} awareness={awareness} />;
}

/**
 * A page of a password-protected section: the unlock form, or the page decrypted into a doc in memory.
 * Edits are sealed and written back; edits from other devices are merged in.
 */
function LockedPage({ pageId, handle }: { pageId: string; handle: PageHandle }) {
  lockStore.use();
  const key = keyOf(pageId);
  const lock = lockOf(pageId);
  const [mem, setMem] = useState<Y.Doc | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!key || !lock) return;
    const sectionId = lock.section.id;
    // Held open until the last edit is sealed and written, even after the page is closed.
    const h = openPage(pageId);
    const m = new Y.Doc();
    const sealed = sealedMap(handle.doc);
    const log = sealedLog(handle.doc);
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let applied = new Set<string>();
    let pendingUpdates: Uint8Array[] = [];
    let writing = Promise.resolve();
    const save = () => {
      timer = undefined;
      const batch = pendingUpdates;
      pendingUpdates = [];
      if (!batch.length && hasSealedContent(handle.doc)) return writing;
      writing = writing
        .then(async () => {
          if (batch.length) {
            const merged = batch.length === 1 ? batch[0] : Y.mergeUpdates(batch);
            const entry = await appendSealedUpdate(handle.doc, merged as Uint8Array<ArrayBuffer>, key);
            applied.add(entry.data);
          } else {
            const entry = await compactSealedLog(handle.doc, m, key);
            applied = new Set([entry.data]);
          }
          if (log.length >= 25 && (LOCAL_ONLY || isOnline()) && !h.sync?.provider.hasUnsyncedChanges) {
            const entry = await compactSealedLog(handle.doc, m, key);
            applied = new Set([entry.data]);
          }
        })
        .catch(() => {});
      return writing;
    };
    const onMem = (u: Uint8Array, origin: unknown) => {
      if (origin === 'seal') return;
      touchLock(pageId);
      pendingUpdates.push(u);
      clearTimeout(timer);
      timer = setTimeout(save, 700);
    };
    const applyEntries = (entries: Sealed[]) => {
      const fresh = entries.filter((e) => e?.iv && e?.data && !applied.has(e.data));
      if (!fresh.length) return;
      Promise.all(fresh.map((e) => unseal(key, e).then((bytes) => ({ data: e.data, bytes }))))
        .then((decoded) => {
          m.transact(() => {
            for (const item of decoded) {
              if (applied.has(item.data)) continue;
              applied.add(item.data);
              Y.applyUpdate(m, item.bytes, 'seal');
            }
          }, 'seal');
        })
        // Sealed with another key: the password was changed elsewhere.
        .catch(() => lockNow(sectionId));
    };
    // Another device appended to the encrypted log or wrote legacy `sealed`.
    const onLog = (_e: Y.YArrayEvent<Sealed>, tr: Y.Transaction) => {
      if (!tr.local) applyEntries(log.toArray());
    };
    const onSealed = (_e: Y.YMapEvent<string>, tr: Y.Transaction) => {
      if (tr.local) return;
      const s = sealedOf(handle.doc);
      if (s) applyEntries([s]);
    };
    (async () => {
      try {
        const synced = h.sync ? await h.sync.synced(8000) : true;
        const hasAny = hasSealedContent(handle.doc);
        if (hasAny) applied = await unsealDoc(handle.doc, key, m);
        else if (!synced && !hasPlainContent(handle.doc)) {
          if (alive) setError('Could not load this page from the server. Check your connection and try again.');
          return;
        }
        // A page made in the section, or left in the clear: seal what it has.
        else if (hasPlainContent(handle.doc)) restoreInto(m, handle.doc);
        if (!hasAny) {
          const entry = await compactSealedLog(handle.doc, m, key);
          applied = new Set([entry.data]);
        }
        if (!alive) return;
        m.on('update', onMem);
        log.observe(onLog);
        sealed.observe(onSealed);
        setMem(m);
      } catch {
        if (alive) setError('This page could not be opened with the password. It may have been changed on another device.');
      }
    })();
    return () => {
      alive = false;
      m.off('update', onMem);
      log.unobserve(onLog);
      sealed.unobserve(onSealed);
      const pending = timer !== undefined || pendingUpdates.length > 0;
      clearTimeout(timer);
      (pending ? save() : writing).finally(() => {
        m.destroy();
        closePage(pageId);
      });
      setMem(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handle, key, pageId]);

  if (!lock) return <div className="page-view" />;
  if (!key) return <UnlockForm sectionId={lock.section.id} name={lock.section.name} />;
  if (error) return <div className="page-view empty-page">{error}</div>;
  if (!mem) return <div className="page-view" />;
  return <PageCanvas pageId={pageId} doc={mem} awareness={null} locked />;
}

/** The password form for a locked section. */
function UnlockForm({ sectionId, name }: { sectionId: string; name: string }) {
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState(false);
  return (
    <div className="page-view locked-view">
      <form
        className="unlock-card"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!pw || busy) return;
          setBusy(true);
          const ok = await unlockSection(sectionId, pw);
          setBusy(false);
          setWrong(!ok);
          if (!ok) setPw('');
        }}
      >
        <Lock className="big-lock" />
        <h2>“{name || 'Untitled'}” is password protected</h2>
        <p className="muted">Enter the password to see and change its pages. It locks again after 10 minutes without use.</p>
        <input
          type="password"
          autoFocus
          placeholder="Password"
          value={pw}
          autoComplete="current-password"
          onChange={(e) => {
            setPw(e.target.value);
            setWrong(false);
          }}
        />
        {wrong && <div className="form-error">That password is not right.</div>}
        <button className="primary" type="submit" disabled={!pw || busy}>
          {busy ? 'Unlocking…' : 'Unlock'}
        </button>
      </form>
    </div>
  );
}

const MAX_IMAGE_W = 1600;

/** Reads an image file as a data URL, scaling very large images down to MAX_IMAGE_W wide. */
async function readImage(file: File): Promise<{ src: string; w: number; h: number }> {
  const src = await new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
  const img = new Image();
  img.src = src;
  await img.decode();
  const { naturalWidth, naturalHeight } = img;
  const w = naturalWidth > 0 ? naturalWidth : 400;
  const h = naturalHeight > 0 ? naturalHeight : 300;
  if (w <= MAX_IMAGE_W) return { src, w, h };
  const c = document.createElement('canvas');
  c.width = MAX_IMAGE_W;
  c.height = Math.round((h * MAX_IMAGE_W) / w);
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
  const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
  return { src: c.toDataURL(type, 0.9), w: c.width, h: c.height };
}

const isImage = (f: File) => f.type.startsWith('image/');

/** Width of a PDF printout page on the canvas. */
const PRINTOUT_W = 760;
const OUTLINE_KEY = 'notes-outline';

/** Height of a file card on the canvas, for sizing the canvas. */
const FILE_H = 64;

function isEditable(el: Element | null): boolean {
  return !!el && (el.closest('[contenteditable="true"]') !== null || ['INPUT', 'TEXTAREA'].includes(el.tagName));
}

interface CanvasProps {
  pageId: string;
  doc: Y.Doc;
  /** Who else is on the page (null offline, and for locked pages). */
  awareness: Awareness | null;
  /** In a password-protected section: `doc` is the decrypted copy in memory. */
  locked?: boolean;
}

const PAPER_STYLES: PaperStyle[] = ['plain', 'ruled', 'grid', 'dot'];
const PAPER_LABELS: Record<PaperStyle, string> = { plain: 'Plain', ruled: 'Ruled', grid: 'Grid', dot: 'Dot' };

function BlobImage({
  src,
  alt,
  title,
  decryptKey,
  tabIndex,
  onKeyDown,
}: {
  src?: string;
  alt: string;
  title?: string;
  decryptKey?: CryptoKey | null;
  tabIndex?: number;
  onKeyDown?: (e: React.KeyboardEvent<HTMLImageElement>) => void;
}) {
  const url = useBlobUrl(src, decryptKey);
  return <img src={url} alt={alt} title={title} draggable={false} tabIndex={tabIndex} onKeyDown={onKeyDown} />;
}

function PageCanvas({ pageId, doc, awareness, locked = false }: CanvasProps) {
  const blocksMap = useMemo(() => pageBlocks(doc), [doc]);
  const strokesMap = useMemo(() => pageStrokes(doc), [doc]);
  const filesMap = useMemo(() => pageFiles(doc), [doc]);
  const metaMap = useMemo(() => pageMeta(doc), [doc]);
  useYObserve(blocksMap);
  useYObserve(strokesMap);
  useYObserve(filesMap);
  useYObserve(metaMap);
  const paper = (metaMap.get('paper') as PaperStyle) || 'plain';
  const decryptKey = locked ? keyOf(pageId) : null;
  const [zoom, setZoom] = useState(1);
  const [spacePan, setSpacePan] = useState(false);
  const [panning, setPanning] = useState(false);
  const panState = useRef<{ id: number; x: number; y: number; sl: number; st: number } | null>(null);
  const [guides, setGuides] = useState<{ x?: number; y?: number } | null>(null);
  const undo = useMemo(() => new Y.UndoManager([blocksMap, strokesMap], { captureTimeout: 0 }), [blocksMap, strokesMap]);
  useEffect(() => () => undo.destroy(), [undo]);
  const tool = toolStore.use();
  const sel = inkSelStore.use();
  const pickedShift = (id: string) => (sel.blocks.has(id) ? { dx: sel.dx, dy: sel.dy } : undefined);
  const activeEditor = useActiveEditor();
  /** Work to do on a box's editor once it exists (e.g. a table for a box made by Insert › Table). */
  const pendingInit = useRef(new Map<string, (e: Editor) => void>());

  const page = findNode(pageId);
  const [focusId, setFocusId] = useState<string | null>(null);
  /** A long job in progress (reading a PDF), shown at the bottom of the page. */
  const [busy, setBusy] = useState<string | null>(null);
  const [outlineOpen, setOutlineOpen] = useState(() => localStorage.getItem(OUTLINE_KEY) === '1');
  const toggleOutline = () => {
    localStorage.setItem(OUTLINE_KEY, outlineOpen ? '0' : '1');
    setOutlineOpen(!outlineOpen);
  };
  // Handwriting and pictures are read in the background, so search finds their text.
  useOcrIndex(doc, !locked);
  const peers = usePeers(awareness);
  const me = useMemo(() => localUser(), []);
  useEffect(() => {
    if (awareness) awareness.setLocalStateField('user', me);
  }, [awareness, me]);
  const editingBy = new Map<string, Peer>();
  for (const p of peers) if (p.block) editingBy.set(p.block, p);
  const scrollRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  /** Where pasted images go: under the box being edited, or where the canvas was last clicked. */
  const insertAt = useRef<{ x: number; y: number } | null>(null);
  /** The right-click menu, and whether the last press was a finger (a long press on text selects it). */
  const [menu, setMenu] = useState<MenuState | null>(null);
  const menuClosedAt = useRef(0);
  const closeMenu = useCallback(() => {
    menuClosedAt.current = Date.now();
    setMenu(null);
  }, []);
  const lastPointer = useRef('mouse');

  const blocks = [...blocksMap.values()];
  const printouts = blocks.filter((b) => b.printout);
  // Boxes in their stacking order (Bring to front / Send to back), otherwise as added.
  const boxes = blocks.filter((b) => !b.printout).sort((a, b) => (a.z ?? 0) - (b.z ?? 0));
  const strokes = [...strokesMap.values()];

  // Measure rendered box heights so tall text boxes expand the canvas and ink surface below them.
  const [measuredH, setMeasuredH] = useState(0);
  useLayoutEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const fit = () => {
      const bottom = Math.max(0, ...[...el.querySelectorAll<HTMLElement>(':scope > .block')].map((b) => b.offsetTop + b.offsetHeight));
      setMeasuredH(bottom);
    };
    fit();
    const ro = new ResizeObserver(fit);
    el.querySelectorAll(':scope > .block').forEach((b) => ro.observe(b));
    return () => ro.disconnect();
  }, [blocks.length]);

  // File data whose box was deleted in an earlier visit (deleted boxes keep their data for undo
  // during the visit; undo history does not outlive the page).
  useEffect(() => {
    const orphans = [...filesMap.keys()].filter((id) => !blocksMap.has(id));
    if (orphans.length) doc.transact(() => orphans.forEach((id) => filesMap.delete(id)));
  }, [doc, blocksMap, filesMap]);

  // Keep the page's plain text and tagged lines in the library for search and the Tagged notes view
  // (debounced, flushed on close).
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let edited = false;
    const flush = () => {
      timer = undefined;
      indexPage(pageId, doc, edited);
      edited = false;
    };
    // Text read from ink and pictures updates the search text without counting as an edit.
    const onUpdate = (_u: Uint8Array, origin: unknown) => {
      if (origin !== 'ocr') edited = true;
      clearTimeout(timer);
      timer = setTimeout(flush, 600);
    };
    doc.on('update', onUpdate);
    return () => {
      doc.off('update', onUpdate);
      if (timer) {
        clearTimeout(timer);
        flush();
      }
    };
  }, [doc, pageId]);

  const pointFrom = (clientX: number, clientY: number) => {
    const r = canvasRef.current!.getBoundingClientRect();
    const z = zoom || 1;
    return { x: Math.round((clientX - r.left) / z), y: Math.round((clientY - r.top) / z) };
  };

  const defaultPoint = () => insertAt.current ?? { x: 40, y: (scrollRef.current?.scrollTop ?? 0) + 40 };

  const addText = (x: number, y: number, init?: (e: Editor) => void, minW = 220) => {
    const width = canvasRef.current?.clientWidth ?? 800;
    const w = Math.max(minW, Math.min(520, width - x - 24));
    const id = nanoid(10);
    if (init) pendingInit.current.set(id, init);
    blocksMap.set(id, { id, type: 'text', x, y: Math.max(0, y - 14), w });
    setFocusId(id);
  };

  /**
   * A PDF printout: each page as a picture to write on (with the PDF's text kept for search), after a
   * card with the PDF itself.
   */
  const addPdf = async (file: File, at: { x: number; y: number }) => {
    try {
      setBusy('Reading the PDF…');
      const n = await pdfPageCount(file);
      let max = n;
      if (n > MAX_PDF_PAGES) {
        if (!window.confirm(`“${file.name}” has ${n} pages. Insert the first ${MAX_PDF_PAGES} as a printout?`)) return;
        max = MAX_PDF_PAGES;
      } else if (n > 20 && !window.confirm(`Insert all ${n} pages of “${file.name}”? Long printouts make the page large, and slower to sync.`)) return;
      const pages = await renderPdf(file, max, (d, t) => setBusy(`Inserting page ${Math.min(d + 1, t)} of ${t}…`));
      const encKey = locked ? keyOf(pageId) : null;
      const fileRef = file.size <= MAX_FILE_BYTES ? await putBlob(new Uint8Array(await file.arrayBuffer()), 'application/pdf', encKey) : null;
      const pageRefs = await Promise.all(pages.map((p) => putDataUrlAsBlob(p.src, 'image/jpeg', encKey)));
      const ocr = pageOcr(doc);
      let y = at.y;
      doc.transact(() => {
        if (fileRef) {
          const id = nanoid(10);
          filesMap.set(id, fileRef);
          blocksMap.set(id, { id, type: 'file', x: at.x, y, w: 300, name: file.name, size: file.size, mime: 'application/pdf' });
          y += FILE_H + 16;
        }
        pages.forEach((p, idx) => {
          const id = nanoid(10);
          blocksMap.set(id, { id, type: 'image', printout: true, x: at.x, y, w: PRINTOUT_W, src: pageRefs[idx], ratio: p.ratio });
          if (p.text) ocr.set(id, { text: p.text.slice(0, 20000) });
          y += Math.round(PRINTOUT_W * p.ratio) + 24;
        });
      });
      insertAt.current = { x: at.x, y };
    } catch (e) {
      window.alert(`That PDF could not be read: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  };

  /** Pictures go on the page as images; any other file as a file card (`asFiles` makes pictures cards too). */
  const addFiles = async (files: File[], at: { x: number; y: number }, asFiles = false) => {
    // A PDF dropped or pasted on the page: a printout to write on, or just the file.
    const pdf = !asFiles && files.length === 1 && isPdf(files[0]) ? files[0] : null;
    if (pdf && window.confirm(`Insert “${pdf.name}” as a printout you can write and draw on?\n\nOK: a printout (and the file). Cancel: just attach the file.`)) {
      return addPdf(pdf, at);
    }
    let y = at.y;
    const tooBig = files.filter((f) => f.size > MAX_FILE_BYTES && !(isImage(f) && !asFiles));
    if (tooBig.length) {
      window.alert(
        `${tooBig.map((f) => `${f.name} (${formatSize(f.size)})`).join(', ')}: too large. Files up to ${formatSize(MAX_FILE_BYTES)} can be attached.`,
      );
    }
    const encKey = locked ? keyOf(pageId) : null;
    for (const f of files) {
      if (tooBig.includes(f)) continue;
      const id = nanoid(10);
      try {
        if (isImage(f) && !asFiles) {
          const img = await readImage(f);
          const w = Math.max(120, Math.min(img.w, 640));
          const ratio = img.w > 0 ? img.h / img.w : 1;
          const srcRef = await putDataUrlAsBlob(img.src, f.type || 'image/png', encKey);
          blocksMap.set(id, { id, type: 'image', x: at.x, y, w, src: srcRef, ratio });
          y += Math.round(w * ratio) + 16;
        } else {
          const fileRef = await putBlob(new Uint8Array(await f.arrayBuffer()), f.type || 'application/octet-stream', encKey);
          doc.transact(() => {
            filesMap.set(id, fileRef);
            blocksMap.set(id, { id, type: 'file', x: at.x, y, w: 300, name: f.name, size: f.size, mime: f.type });
          });
          y += FILE_H + 16;
        }
      } catch {
        window.alert(`“${f.name}” could not be read.`);
      }
    }
    insertAt.current = { x: at.x, y };
  };

  const deleteBlock = (id: string) => {
    // The text fragment is kept so undo (Ctrl+Z) can bring the box back with its text.
    blocksMap.delete(id);
    if (focusId === id) setFocusId(null);
  };

  const commit = (id: string, patch: Partial<Block>) => {
    const b = blocksMap.get(id);
    if (b) blocksMap.set(id, { ...b, ...patch });
  };

  // Commands from the toolbar's Insert tab.
  useEffect(() => {
    const run = (c: PageCommand) => {
      if (c.type === 'images') void addFiles(c.files.filter(isImage), defaultPoint());
      if (c.type === 'files') void addFiles(c.files, defaultPoint(), true);
      if (c.type === 'pdf') void addPdf(c.file, defaultPoint());
      if (c.type === 'text') {
        const p = defaultPoint();
        addText(p.x, p.y, c.init, 420);
      }
      if (c.type === 'paper') {
        metaMap.set('paper', c.style);
      }
      if (c.type === 'table') {
        const insert = (e: Editor) => e.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: false }).run();
        const inThisPage = activeEditor && canvasRef.current?.contains(activeEditor.view.dom);
        if (activeEditor && inThisPage) insert(activeEditor);
        else {
          const p = defaultPoint();
          addText(p.x, p.y, insert, 420);
        }
      }
    };
    setPageHandler(run);
    return () => setPageHandler(null);
  });

  // Paste images and files anywhere on the page (capture phase, before the text editor sees it).
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = [...(e.clipboardData?.files ?? [])];
      // Leave pastes into fields outside the page (dialogs, search) alone.
      const target = e.target as Element;
      if ((isEditable(target) && !target.closest?.('.canvas'))) return;
      const inText = isEditable(target);
      const text = e.clipboardData?.getData('text/plain') ?? '';
      const html = e.clipboardData?.getData('text/html') ?? '';
      const take = () => {
        e.preventDefault();
        e.stopPropagation();
      };
      // Boxes and ink copied in the app (on this page or another), pasted on the page.
      if (!inText && hasClip() && clipMatches(text, files) && !(files.length && !clipHasPicture())) {
        take();
        const p = defaultPoint();
        pasteClip(doc, p);
        insertAt.current = { x: p.x + 24, y: p.y + 24 };
        return;
      }
      // Office apps attach both rich text/HTML and a bitmap image; let TipTap handle the rich text when typing.
      if (inText && (html || text.trim()) && files.every(isImage)) return;
      if (files.length) {
        take();
        void addFiles(files, defaultPoint());
        return;
      }
      // Text pasted on the page itself (not in a box): a new box with it.
      if (!inText && (html || text.trim())) {
        take();
        const p = defaultPoint();
        addText(p.x, p.y + 14, (ed) => (html ? ed.view.pasteHTML(html) : ed.view.pasteText(text)), 420);
      }
    };
    window.addEventListener('paste', onPaste, true);
    return () => window.removeEventListener('paste', onPaste, true);
  });

  // Ctrl+Z / Ctrl+Y for box moves, adds and deletes when no text box has focus. Ctrl+C / Ctrl+X copy
  // or cut what the lasso selected, or the picture or file that has focus.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || isEditable(document.activeElement)) return;
      if (document.querySelector('.dialog-back, .print-view')) return;
      const k = e.key.toLowerCase();
      if ((k === 'c' || k === 'x') && !e.shiftKey) {
        const sel = inkSelStore.get();
        const focused = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('.canvas .block[data-block]')?.dataset.block;
        const ids = sel.ids.size || sel.blocks.size ? { blocks: [...sel.blocks], strokes: [...sel.ids] } : focused ? { blocks: [focused], strokes: [] } : null;
        if (!ids || !canvasRef.current?.isConnected) return;
        e.preventDefault();
        void copyItems(doc, ids.blocks, ids.strokes);
        if (k === 'x') {
          removeItems(doc, ids.blocks, ids.strokes);
          inkSelStore.set(NO_INK);
        }
        return;
      }
      if (k === 'z' && !e.shiftKey) undo.undo();
      else if (k === 'y' || (k === 'z' && e.shiftKey)) undo.redo();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, doc]);

  // Ctrl+Wheel zooms around the pointer; holding Space enables drag-panning.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const px = e.clientX - r.left;
      const py = e.clientY - r.top;
      setZoom((prev) => {
        const next = Math.round(Math.max(0.5, Math.min(2.5, prev * Math.exp(-e.deltaY * 0.0015))) * 100) / 100;
        const factor = next / prev;
        requestAnimationFrame(() => {
          el.scrollLeft = (el.scrollLeft + px) * factor - px;
          el.scrollTop = (el.scrollTop + py) * factor - py;
        });
        return next;
      });
    };
    const onSpaceDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !e.repeat && !isEditable(document.activeElement) && !document.querySelector('.dialog-back, .print-view')) {
        e.preventDefault();
        setSpacePan(true);
      }
    };
    const onSpaceUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        setSpacePan(false);
        setPanning(false);
        panState.current = null;
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('keydown', onSpaceDown);
    window.addEventListener('keyup', onSpaceUp);
    window.addEventListener('blur', () => setSpacePan(false));
    return () => {
      el.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onSpaceDown);
      window.removeEventListener('keyup', onSpaceUp);
    };
  }, []);

  const snapBlock = (id: string, rect: { x: number; y: number; w: number; skipSnap: boolean }) => {
    if (rect.skipSnap) {
      setGuides(null);
      return { x: rect.x, y: rect.y };
    }
    const T = 6;
    let bestX = rect.x;
    let bestDx = T + 1;
    let guideX: number | undefined;
    let bestY = rect.y;
    let bestDy = T + 1;
    let guideY: number | undefined;
    for (const o of boxes) {
      if (o.id === id) continue;
      for (const tx of [o.x, o.x + o.w]) {
        const dL = Math.abs(rect.x - tx);
        if (dL < bestDx) {
          bestDx = dL;
          bestX = tx;
          guideX = tx;
        }
        const dR = Math.abs(rect.x + rect.w - tx);
        if (dR < bestDx) {
          bestDx = dR;
          bestX = tx - rect.w;
          guideX = tx;
        }
      }
      const dT = Math.abs(rect.y - o.y);
      if (dT < bestDy) {
        bestDy = dT;
        bestY = o.y;
        guideY = o.y;
      }
    }
    setGuides(guideX !== undefined || guideY !== undefined ? { x: guideX, y: guideY } : null);
    return { x: Math.max(0, bestX), y: Math.max(0, bestY) };
  };

  // Links: page links open the page here, other links open in a new tab.
  const onClickCapture = (e: MouseEvent) => {
    const a = (e.target as HTMLElement).closest?.('a[href]');
    if (!a) return;
    e.preventDefault();
    const href = a.getAttribute('href') ?? '';
    const pid = pageIdFromHref(href);
    if (pid) location.hash = pageHref(pid);
    else window.open(href, '_blank', 'noopener');
  };

  const onCanvasClick = (e: MouseEvent) => {
    if (spacePan || Date.now() - menuClosedAt.current < 250) return;
    const t = e.target as HTMLElement;
    // Clicks on a printout write on it, like clicks on the page.
    const onPrintout = !!t.closest?.('.block.printout') && !t.closest('.block-grip, .block-resize');
    if (t !== canvasRef.current && !onPrintout) return;
    const p = pointFrom(e.clientX, e.clientY);
    insertAt.current = p;
    addText(p.x, p.y);
  };

  // Paste under the box being edited.
  const onFocusCapture = (e: FocusEvent) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('.block');
    if (el) insertAt.current = { x: el.offsetLeft, y: el.offsetTop + el.offsetHeight + 12 };
    // Other devices on the page show which box is being typed in.
    if (awareness && el?.dataset.block) awareness.setLocalStateField('block', el.dataset.block);
  };
  const onBlurCapture = () => {
    if (!awareness) return;
    setTimeout(() => {
      const a = document.activeElement;
      if (!a || !canvasRef.current?.contains(a)) awareness.setLocalStateField('block', null);
    }, 0);
  };

  const onPanDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!spacePan || e.button !== 0 || !scrollRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    scrollRef.current.setPointerCapture(e.pointerId);
    setPanning(true);
    panState.current = { id: e.pointerId, x: e.clientX, y: e.clientY, sl: scrollRef.current.scrollLeft, st: scrollRef.current.scrollTop };
  };
  const onPanMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const p = panState.current;
    if (!p || p.id !== e.pointerId || !scrollRef.current) return;
    scrollRef.current.scrollLeft = p.sl - (e.clientX - p.x);
    scrollRef.current.scrollTop = p.st - (e.clientY - p.y);
  };
  const onPanUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (panState.current?.id === e.pointerId) {
      panState.current = null;
      setPanning(false);
    }
  };

  const menuContext: PageMenuContext = {
    doc,
    pageId,
    title: page?.name ?? '',
    locked,
    decryptKey,
    pointFrom,
    setInsertAt: (p) => (insertAt.current = p),
    addText,
    addFiles,
    deleteBlock,
  };
  const onContextMenu = (e: MouseEvent) => {
    const m = contentMenuFor(e, menuContext, lastPointer.current === 'touch');
    if (m) {
      e.preventDefault();
      setMenu(m);
    } else if ((e.target as HTMLElement).closest('.ink-surface') && !e.shiftKey) {
      e.preventDefault();
    }
  };

  const onDrop = (e: DragEvent) => {
    const files = [...e.dataTransfer.files];
    if (!files.length) return;
    e.preventDefault();
    void addFiles(files, pointFrom(e.clientX, e.clientY));
  };

  // The canvas grows with its content, leaving room to keep writing below and to the right.
  const inkBoxes = strokes.map(strokeBox);
  const contentW = Math.max(0, ...blocks.map((b) => b.x + b.w), ...inkBoxes.map((b) => b.x1)) + 240;
  const contentH =
    Math.max(
      0,
      measuredH,
      ...blocks.map((b) => b.y + (b.type === 'image' ? b.w * (Number.isFinite(b.ratio) ? b.ratio! : 1) : b.type === 'file' ? FILE_H : 240)),
      ...inkBoxes.map((b) => b.y1),
    ) + 600;

  const created = page ? new Date(page.created) : null;
  const titleFocused = useRef(false);
  const section = getNode(page?.parent);
  const notebook = getNode(section?.parent);
  const linkedFrom = backlinks(pageId);

  return (
    <div className="page-wrap">
    <div
      className={`page-view ${spacePan ? 'space-pan' : ''} ${panning ? 'panning' : ''}`}
      ref={scrollRef}
      onPointerDownCapture={onPanDown}
      onPointerMoveCapture={onPanMove}
      onPointerUpCapture={onPanUp}
      onPointerCancelCapture={onPanUp}
    >
      <div className="page-head">
        {section && (
          <div className="crumbs">
            <span className="crumb-dot" style={{ background: section.color }} />
            {notebook?.name}
            <span className="crumb-sep">/</span>
            {section.name}
          </div>
        )}
        <input
          className="page-title"
          value={page?.name ?? ''}
          placeholder="Untitled Page"
          ref={(el) => {
            // A new, empty page starts in its title, unless something else (a notebook being named) has focus.
            if (el && !titleFocused.current && !page?.name && blocks.length === 0) {
              titleFocused.current = true;
              const a = document.activeElement;
              const typing = a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement || (a as HTMLElement | null)?.isContentEditable;
              if (!typing) el.focus();
            }
          }}
          onChange={(e) => updateNode(pageId, { name: e.target.value, updated: Date.now() })}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              addText(40, 40);
            }
          }}
        />
        {created && (
          <div className="page-date">
            {created.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
            {'  '}
            {created.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
            <span className="page-actions">
              <button className={`page-history ${outlineOpen ? 'on' : ''}`} title="Outline: the headings on this page" onClick={toggleOutline}>
                <ListTree /> Outline
              </button>
              {(
                <button
                  className={`page-history ${paper !== 'plain' ? 'on' : ''}`}
                  title="Page background (Plain / Ruled / Grid / Dot)"
                  onClick={() => {
                    const next = PAPER_STYLES[(PAPER_STYLES.indexOf(paper) + 1) % PAPER_STYLES.length];
                    metaMap.set('paper', next);
                  }}
                >
                  <Grid /> {PAPER_LABELS[paper]}
                </button>
              )}
              {!locked && (
                <>
                  {!LOCAL_ONLY && (
                    <button className="page-history" title="Page history: see and restore earlier versions" onClick={() => openHistory(pageId)}>
                      <History /> History
                    </button>
                  )}
                  <button
                    className="page-history"
                    title="Print the page, or save it as a PDF (Ctrl+P)"
                    onClick={() => printPages({ ids: [pageId], title: page?.name || 'Untitled Page' })}
                  >
                    <Printer /> Print
                  </button>
                </>
              )}
              {locked && section && (
                <button className="page-history" title="Lock the section now (it also locks after 10 minutes without use)" onClick={() => lockNow(section.id)}>
                  <LockOpen /> Lock now
                </button>
              )}
            </span>
            {peers.length > 0 && <Presence peers={peers} />}
          </div>
        )}
        {linkedFrom.length > 0 && (
          <div className="backlinks">
            <span className="backlinks-label" title="Pages with a link to this page">
              <Link2 /> Linked from
            </span>
            {linkedFrom.map((p) => (
              <a key={p.id} href={pageHref(p.id)} className="backlink" title={pathOf(p.id)}>
                {p.name || 'Untitled Page'}
              </a>
            ))}
          </div>
        )}
      </div>
      <div className="canvas-stage" style={{ width: contentW * zoom, height: contentH * zoom }}>
      <div
        className={`canvas paper-${paper} ${tool.mode === 'type' ? '' : 'drawing'}`}
        ref={canvasRef}
        style={{
          minWidth: contentW,
          minHeight: contentH,
          transform: zoom === 1 ? undefined : `scale(${zoom})`,
          transformOrigin: '0 0',
        }}
        onClickCapture={onClickCapture}
        onClick={onCanvasClick}
        onFocusCapture={onFocusCapture}
        onBlurCapture={onBlurCapture}
        onDragOver={(e) => e.preventDefault()}
        onDrop={onDrop}
        onContextMenu={onContextMenu}
        onPointerDownCapture={(e) => (lastPointer.current = e.pointerType)}
      >
        {guides?.x !== undefined && <div className="snap-guide-v" style={{ left: guides.x }} />}
        {guides?.y !== undefined && <div className="snap-guide-h" style={{ top: guides.y }} />}
        {printouts.map((b) => (
          <BlockFrame
            key={b.id}
            block={b}
            zoom={zoom}
            picked={pickedShift(b.id)}
            ratio={b.ratio}
            className="image printout"
            onCommit={(p) => commit(b.id, p)}
            onDelete={() => deleteBlock(b.id)}
          >
            <BlobImage src={b.src} alt={b.alt ?? ''} decryptKey={decryptKey} />
          </BlockFrame>
        ))}
        <HighlightLayer strokes={strokes} />
        {blocks.length === 0 && strokes.length === 0 && (
          <div className="canvas-hint">
            {tool.mode === 'type'
              ? 'Click anywhere to start typing (/ for commands). Paste or drop pictures and files.'
              : 'Draw anywhere on the page.'}
          </div>
        )}
        {boxes.map((b) =>
          b.type === 'text' ? (
            <BlockFrame
              key={b.id}
              block={b}
              zoom={zoom}
              onSnap={(r) => snapBlock(b.id, r)}
              onDragEnd={() => setGuides(null)}
              picked={pickedShift(b.id)}
              editor={editingBy.get(b.id)}
              onCommit={(p) => commit(b.id, p)}
              onDelete={() => deleteBlock(b.id)}
            >
              <TextBlock
                doc={doc}
                blockId={b.id}
                awareness={awareness}
                user={me}
                autoFocus={focusId === b.id}
                onEmptyBlur={() => deleteBlock(b.id)}
                onCreate={(ed) => {
                  const init = pendingInit.current.get(b.id);
                  if (!init) return;
                  pendingInit.current.delete(b.id);
                  init(ed);
                }}
              />
            </BlockFrame>
          ) : b.type === 'file' ? (
            <BlockFrame
              key={b.id}
              block={b}
              zoom={zoom}
              onSnap={(r) => snapBlock(b.id, r)}
              onDragEnd={() => setGuides(null)}
              picked={pickedShift(b.id)}
              className="file"
              onCommit={(p) => commit(b.id, p)}
              onDelete={() => deleteBlock(b.id)}
            >
              <FileCard block={b} data={filesMap.get(b.id)} decryptKey={decryptKey} onDelete={() => deleteBlock(b.id)} />
            </BlockFrame>
          ) : (
            <BlockFrame
              key={b.id}
              block={b}
              zoom={zoom}
              onSnap={(r) => snapBlock(b.id, r)}
              onDragEnd={() => setGuides(null)}
              picked={pickedShift(b.id)}
              ratio={b.ratio}
              className="image"
              onCommit={(p) => commit(b.id, p)}
              onDelete={() => deleteBlock(b.id)}
            >
              <BlobImage
                src={b.src}
                alt={b.alt ?? ''}
                title={b.alt}
                decryptKey={decryptKey}
                tabIndex={0}
                onKeyDown={(e) => {
                  if ((e.key === 'Delete' || e.key === 'Backspace')) deleteBlock(b.id);
                }}
              />
            </BlockFrame>
          ),
        )}
        <InkLayer strokes={strokes} strokesMap={strokesMap} blocks={blocks} blocksMap={blocksMap} zoom={zoom} tool={tool} />
      </div>
      </div>
    </div>
    <div className="zoom-pill" aria-label="Canvas zoom">
      <button type="button" onClick={() => setZoom((z) => Math.max(0.5, Math.round((z - 0.15) * 100) / 100))} title="Zoom out">
        −
      </button>
      <button type="button" className="zoom-pct" onClick={() => setZoom(1)} title="Reset zoom (100%)">
        {Math.round(zoom * 100)}%
      </button>
      <button type="button" onClick={() => setZoom((z) => Math.min(2.5, Math.round((z + 0.15) * 100) / 100))} title="Zoom in">
        +
      </button>
    </div>
    {outlineOpen && <Outline doc={doc} onClose={toggleOutline} />}
    {busy && <div className="page-busy">{busy}</div>}
    {menu && <Menu menu={menu} onClose={closeMenu} />}
    </div>
  );
}

/** The others on the page, as coloured initials. */
function Presence({ peers }: { peers: Peer[] }) {
  const me = localUser().username;
  return (
    <span className="presence" aria-label="Also on this page">
      {peers.slice(0, 6).map((p) => {
        const who = p.username === me ? 'Another window on this device' : p.name;
        return (
          <span key={p.clientId} className="avatar" style={{ background: p.color }} title={`${who}${p.block ? ' is typing on this page' : ' is on this page'}`}>
            {initials(p.name)}
          </span>
        );
      })}
      {peers.length > 6 && <span className="avatar more">+{peers.length - 6}</span>}
    </span>
  );
}
