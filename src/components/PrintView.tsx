import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type * as Y from 'yjs';
import { closePage, openPage } from '../store/docs';
import { getNode, pathOf } from '../store/library';
import { isOnline } from '../store/sync';
import type { PrintJob } from '../store/hooks';
import { PagePreview } from './History';
import { Printer, X } from 'lucide-react';

/** Width the pages are scaled down to, to fit a sheet (A4 or Letter, 14 mm margins). */
const SHEET_W = 680;

/**
 * Print preview of one page or a whole section: each page on its own sheet, with its title, date and
 * everything on it (text, pictures, ink). "Print" opens the browser's print dialog, which can also
 * save a PDF.
 */
export function PrintView({ job, onClose }: { job: PrintJob; onClose: () => void }) {
  const [docs, setDocs] = useState<{ id: string; doc: Y.Doc }[] | null>(null);

  useEffect(() => {
    let alive = true;
    const handles = job.ids.map((id) => ({ id, h: openPage(id) }));
    void (async () => {
      // A page not opened on this device yet comes from the server.
      await Promise.all(handles.map(({ h }) => h.ready));
      if (isOnline()) await Promise.all(handles.map(({ h }) => h.sync?.synced(8000)));
      if (alive) setDocs(handles.map(({ id, h }) => ({ id, doc: h.doc })));
    })();
    return () => {
      alive = false;
      handles.forEach(({ id }) => closePage(id));
    };
  }, [job]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    document.documentElement.classList.add('printing');
    return () => {
      window.removeEventListener('keydown', key);
      document.documentElement.classList.remove('printing');
    };
  }, [onClose]);

  return createPortal(
    <div className="print-view" role="dialog" aria-label="Print">
      <div className="print-bar">
        <span className="print-title">
          <Printer /> {job.title}
          <span className="muted">
            {' · '}
            {job.ids.length === 1 ? '1 page' : `${job.ids.length} pages`}
          </span>
        </span>
        <span className="spacer" />
        <span className="muted print-hint">To save a PDF, choose “Save as PDF” as the printer.</span>
        <button className="primary" disabled={!docs} onClick={() => window.print()}>
          <Printer /> Print…
        </button>
        <button className="close" onClick={onClose} title="Close (Esc)">
          <X />
        </button>
      </div>
      <div className="print-sheets">
        {!docs && <div className="empty">Getting the pages ready…</div>}
        {docs?.map(({ id, doc }) => {
          const page = getNode(id);
          return (
            <section key={id} className="print-sheet">
              <div className="print-path">{pathOf(id)}</div>
              <h1>{page?.name || 'Untitled Page'}</h1>
              {page && (
                <div className="print-date">
                  {new Date(page.created).toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
                </div>
              )}
              <PagePreview doc={doc} fitWidth={SHEET_W} />
            </section>
          );
        })}
      </div>
    </div>,
    document.body,
  );
}
