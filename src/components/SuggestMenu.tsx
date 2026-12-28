import { useEffect, useRef } from 'react';
import { suggestStore } from '../editor/suggest';

/** The pop-up for "/" commands and "[[" page links, under the cursor of the text box being edited. */
export function SuggestMenu() {
  const s = suggestStore.use();
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    listRef.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  }, [s?.index]);

  if (!s || !s.rect) return null;
  const width = 280;
  const left = Math.max(4, Math.min(s.rect.left, window.innerWidth - width - 4));
  // Below the cursor, or above it when there is no room below.
  const below = window.innerHeight - s.rect.bottom > 260;
  const style = below ? { left, top: s.rect.bottom + 4, width } : { left, bottom: window.innerHeight - s.rect.top + 4, width };

  return (
    <div className="suggest" style={style} ref={listRef} onMouseDown={(e) => e.preventDefault()}>
      {s.entries.length === 0 && <div className="empty">{s.kind === 'page' ? 'No page with that title.' : 'No matching command.'}</div>}
      {s.entries.map((it, i) => (
        <button key={it.id} className={i === s.index ? 'on' : ''} onClick={() => s.pick(i)}>
          {it.icon && <span className="s-icon">{it.icon}</span>}
          <span className="s-label">{it.label}</span>
          {it.hint && <span className="s-hint">{it.hint}</span>}
        </button>
      ))}
    </div>
  );
}
