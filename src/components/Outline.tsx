import { useEffect, useReducer } from 'react';
import type * as Y from 'yjs';
import { goToHeading, pageHeadings } from '../store/outline';
import { ListTree, X } from 'lucide-react';

/** A table of contents of the page's headings; a click scrolls to one. */
export function Outline({ doc, onClose }: { doc: Y.Doc; onClose: () => void }) {
  const [, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const f = () => {
      clearTimeout(t);
      t = setTimeout(bump, 250);
    };
    doc.on('update', f);
    return () => {
      clearTimeout(t);
      doc.off('update', f);
    };
  }, [doc]);
  const heads = pageHeadings(doc);
  const top = Math.min(...heads.map((h) => h.level), 3);
  return (
    <aside className="outline" aria-label="Page outline">
      <div className="outline-head">
        <ListTree /> Outline
        <button className="close" title="Close the outline" onClick={onClose}>
          <X />
        </button>
      </div>
      {heads.length === 0 ? (
        <div className="empty">No headings yet. Headings (Heading 1, 2, 3) on the page show up here.</div>
      ) : (
        <div className="outline-list">
          {heads.map((h, i) => (
            <button key={i} className="outline-item" style={{ paddingLeft: 8 + (h.level - top) * 14 }} title={h.text} onClick={() => goToHeading(h)}>
              <span className={`lvl l${h.level}`}>{h.text || 'Untitled heading'}</span>
            </button>
          ))}
        </div>
      )}
    </aside>
  );
}
