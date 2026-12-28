import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type * as Y from 'yjs';
import { closePage, indexPage, openPage, pageBlocks, pageFiles, pageMeta, pageStrokes, type PaperStyle } from '../store/docs';
import { useBlobUrl } from '../store/blobs';
import { getNode } from '../store/library';
import { keepCurrent, listVersions, loadVersion, restoreInto, versionLabel, type PageVersion } from '../store/history';
import { formatSize } from '../store/files';
import { cachedPath, strokeBox } from '../store/ink';
import { TextBlock } from './TextBlock';
import { PenPath, PencilFilter } from './InkLayer';
import { History as HistoryIcon, X } from 'lucide-react';

/** Earlier versions of a page: pick one to see it, and restore it. */
export function HistoryDialog({ pageId, onClose }: { pageId: string; onClose: () => void }) {
  const [versions, setVersions] = useState<PageVersion[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const [preview, setPreview] = useState<{ id: number; doc: Y.Doc } | null>(null);
  const [busy, setBusy] = useState(false);
  const page = getNode(pageId);
  const loading = picked !== null && preview?.id !== picked && !error;

  useEffect(() => {
    let alive = true;
    listVersions(pageId)
      .then((v) => {
        if (!alive) return;
        setVersions(v);
        if (v.length) setPicked(v[0].id);
      })
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [pageId]);

  useEffect(() => {
    if (picked === null) return;
    let alive = true;
    loadVersion(pageId, picked)
      .then((doc) => {
        if (!alive) return doc.destroy();
        setPreview({ id: picked, doc });
      })
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [pageId, picked]);

  useEffect(() => () => preview?.doc.destroy(), [preview]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [busy, onClose]);

  const restore = async () => {
    if (!preview || busy) return;
    const src = preview.doc;
    const v = versions?.find((x) => x.id === preview.id);
    if (!window.confirm(`Restore the version from ${v ? versionLabel(v.at) : 'then'}? The page as it is now is kept in the history.`)) return;
    setError(null);
    setBusy(true);
    const h = openPage(pageId);
    try {
      await h.ready;
      if (h.sync) await h.sync.synced(10_000);
      await keepCurrent(pageId);
      restoreInto(h.doc, src);
      indexPage(pageId, h.doc, true);
      for (let i = 0; i < 30 && h.sync?.provider.hasUnsyncedChanges; i++) await new Promise((r) => setTimeout(r, 100));
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      closePage(pageId);
      setBusy(false);
    }
  };

  return (
    <div className="dialog-back" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="dialog history" role="dialog" aria-label="Page history">
        <div className="history-head">
          <h2>
            <HistoryIcon /> History of “{page?.name || 'Untitled Page'}”
          </h2>
          <button className="close" disabled={busy} onClick={onClose} title="Close">
            <X />
          </button>
        </div>
        <div className="history-body">
          <div className="history-list">
            {!versions && !error && <div className="empty">Loading…</div>}
            {versions?.length === 0 && (
              <div className="empty">
                No earlier versions yet. A version is kept each time the page has been left alone for a few minutes
                after a change.
              </div>
            )}
            {versions?.map((v) => (
              <button
                key={v.id}
                disabled={busy}
                className={v.id === picked ? 'on' : ''}
                onClick={() => {
                  setError(null);
                  setPicked(v.id);
                }}
              >
                <span className="r-title">{versionLabel(v.at)}</span>
                <span className="r-path">{formatSize(v.size)}</span>
              </button>
            ))}
          </div>
          <div className="history-preview">
            {error && <div className="empty error">{error}</div>}
            {!error && preview && <PagePreview key={preview.id} doc={preview.doc} />}
            {loading && <div className="history-loading">Loading…</div>}
          </div>
        </div>
        <div className="dialog-actions">
          <span className="muted">Versions are kept for 90 days: all from the last 2 days, then one an hour, then one a day.</span>
          <span className="spacer" />
          <button disabled={busy} onClick={onClose}>
            Close
          </button>
          <button
            className="primary"
            disabled={!preview || busy || loading}
            onClick={() => void restore()}
          >
            {busy ? 'Restoring…' : 'Restore this version'}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * A page doc drawn read-only: its boxes, pictures, files and ink. `fitWidth` scales a wider page down to
 * that width (printing).
 */
function PreviewImage({ src, alt }: { src?: string; alt: string }) {
  const url = useBlobUrl(src);
  return <img src={url} alt={alt} draggable={false} />;
}

export function PagePreview({ doc, fitWidth, emptyText = 'The page was empty.' }: { doc: Y.Doc; fitWidth?: number; emptyText?: string }) {
  const filterId = useId();
  const { blocks, strokes, files, paper } = useMemo(
    () => ({
      blocks: [...pageBlocks(doc).values()],
      strokes: [...pageStrokes(doc).values()],
      files: pageFiles(doc),
      paper: (pageMeta(doc).get('paper') as PaperStyle) || 'plain',
    }),
    [doc],
  );
  const printouts = useMemo(() => blocks.filter((b) => b.printout), [blocks]);
  const normalBoxes = useMemo(() => blocks.filter((b) => !b.printout).sort((a, b) => (a.z ?? 0) - (b.z ?? 0)), [blocks]);
  const ref = useRef<HTMLDivElement>(null);
  // Text boxes are as tall as their text: measured once drawn, so the page is tall enough for them.
  const [measured, setMeasured] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      const bottom = Math.max(0, ...[...el.querySelectorAll<HTMLElement>(':scope > .block')].map((b) => b.offsetTop + b.offsetHeight));
      setMeasured(bottom);
    };
    fit();
    const ro = new ResizeObserver(fit);
    el.querySelectorAll(':scope > .block').forEach((b) => ro.observe(b));
    return () => ro.disconnect();
  }, [blocks]);
  const boxes = strokes.map(strokeBox);
  const ratioOf = (b: { ratio?: number }) => (Number.isFinite(b.ratio) ? b.ratio! : 1);
  const w = Math.max(fitWidth ? 0 : 400, ...blocks.map((b) => b.x + b.w), ...boxes.map((b) => b.x1)) + 40;
  const h = Math.max(fitWidth ? 0 : 200, measured, ...blocks.map((b) => b.y + (b.type === 'image' ? b.w * ratioOf(b) : 40)), ...boxes.map((b) => b.y1)) + 40;
  if (!blocks.length && !strokes.length) return <div className="empty">{emptyText}</div>;
  const zoom = fitWidth && w > fitWidth ? fitWidth / w : undefined;
  const renderBlock = (b: (typeof blocks)[number]) => (
    <div
      key={b.id}
      className={`block ${b.type === 'text' ? '' : b.type} ${b.printout ? 'printout' : ''}`}
      style={{ left: b.x, top: b.y, width: b.w, height: b.type === 'image' ? b.w * ratioOf(b) : undefined }}
    >
      {b.type === 'text' && <TextBlock doc={doc} blockId={b.id} readOnly />}
      {b.type === 'image' && <PreviewImage src={b.src} alt={b.alt ?? ''} />}
      {b.type === 'file' && (
        <div className="file-card">
          <span className="file-icon">📎</span>
          <span className="file-meta">
            <span className="file-name">{b.name}</span>
            <span className="r-path">{files.has(b.id) ? formatSize(b.size ?? 0) : 'File data missing'}</span>
          </span>
        </div>
      )}
    </div>
  );
  return (
    // Links are not followed from a preview.
    <div
      ref={ref}
      className={`canvas preview paper-${paper}`}
      style={{ width: w, minHeight: h, zoom }}
      onClickCapture={(e) => (e.target as HTMLElement).closest('a') && e.preventDefault()}
    >
      {printouts.map(renderBlock)}
      <svg className="ink-layer">
        {strokes
          .filter((s) => s.tool === 'highlighter')
          .map((s) => (
            <path key={s.id} d={cachedPath(s)} style={{ fill: s.color }} className="hl" />
          ))}
      </svg>
      {normalBoxes.map(renderBlock)}
      <svg className="ink-layer">
        <PencilFilter filterId={filterId} />
        {strokes
          .filter((s) => s.tool === 'pen')
          .map((s) => (
            <PenPath key={s.id} s={s} d={cachedPath(s)} filterId={filterId} />
          ))}
      </svg>
    </div>
  );
}
