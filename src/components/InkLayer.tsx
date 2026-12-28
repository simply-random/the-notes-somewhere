import { useEffect, useId, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type * as Y from 'yjs';
import { nanoid } from 'nanoid';
import type { Block, Stroke } from '../store/docs';
import { cachedPath, dashArray, hits, inPolygon, isLineStroke, movedStroke, strokePath, strokesInLasso, unionBox, type Box } from '../store/ink';
import { NO_INK, blurEditing, deleteInkStore, inkSelStore, inkToTextStore, type InkSelection, type Tool } from '../store/hooks';
import { recognizeShape } from '../store/shapes';
import { recognizeInk } from '../store/ocr';
import { fillFragment } from '../store/templates';

/** Selected strokes are drawn shifted by the drag in progress. */
const offset = (sel: InkSelection, id: string) => (sel.ids.has(id) && (sel.dx || sel.dy) ? `translate(${sel.dx} ${sel.dy})` : undefined);

/** Highlighter strokes: drawn under the boxes, so text stays readable on top. */
export function HighlightLayer({ strokes }: { strokes: Stroke[] }) {
  const sel = inkSelStore.use();
  return (
    <svg className="ink-layer">
      {strokes
        .filter((s) => s.tool === 'highlighter')
        .map((s) => (
          <path key={s.id} d={cachedPath(s)} style={{ fill: s.color }} className={`hl ${sel.ids.has(s.id) ? 'picked' : ''}`} transform={offset(sel, s.id)} />
        ))}
    </svg>
  );
}

export type Drawn = Omit<Stroke, 'id'>;

/** One pen stroke: a filled outline, or for dashed and dotted pens a stroked centre line. */
export function PenPath({ s, d, className, filterId = 'ink-pencil' }: { s: Drawn; d: string; className?: string; filterId?: string }) {
  if (isLineStroke(s))
    return (
      <path
        d={d}
        className={className}
        style={{
          fill: 'none',
          stroke: s.color,
          strokeWidth: s.size,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          strokeDasharray: dashArray(s),
        }}
      />
    );
  return <path d={d} className={className} style={{ fill: s.color }} filter={s.style === 'pencil' ? `url(#${filterId})` : undefined} />;
}

/** Paper grain for pencil strokes: noise punches small holes in the line. */
export function PencilFilter({ filterId = 'ink-pencil' }: { filterId?: string }) {
  return (
    <defs>
      <filter id={filterId} x="-20%" y="-20%" width="140%" height="140%">
        <feTurbulence type="fractalNoise" baseFrequency="1.1" numOctaves="2" seed="3" result="noise" />
        <feColorMatrix in="noise" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -2.2 1.75" result="grain" />
        <feComposite in="SourceGraphic" in2="grain" operator="in" />
      </filter>
    </defs>
  );
}

interface InkProps {
  strokes: Stroke[];
  strokesMap: Y.Map<Stroke>;
  blocks: Block[];
  blocksMap: Y.Map<Block>;
  tool: Tool;
  readOnly?: boolean;
  zoom?: number;
}

/** Where a box is on the canvas (its height is measured: text boxes grow with their text). */
function blockBox(b: Block): Box {
  const el = document.querySelector<HTMLElement>(`.canvas [data-block="${b.id}"]`);
  const h = b.type === 'image' ? b.w * (b.ratio ?? 1) : (el?.offsetHeight ?? 40);
  return { x0: b.x, y0: b.y, x1: b.x + b.w, y1: b.y + h };
}

/** Pen strokes over the boxes; while a draw tool is on, also the surface that takes the pointer. */
export function InkLayer({ strokes, strokesMap, blocks, blocksMap, tool, readOnly = false, zoom = 1 }: InkProps) {
  const filterId = useId();
  const surface = useRef<HTMLDivElement>(null);
  const active = useRef<{ pointer: number; stroke: Omit<Stroke, 'id'> } | null>(null);
  const [live, setLive] = useState<Drawn | null>(null);
  const drawing = !readOnly && tool.mode !== 'type';
  const sel = inkSelStore.use();
  /** Lasso: the loop being drawn, or the drag of the selection (its start point). */
  const lasso = useRef<{ pointer: number; loop: number[] } | null>(null);
  const dragging = useRef<{ pointer: number; x: number; y: number } | null>(null);
  const [loop, setLoop] = useState<number[] | null>(null);
  const [overSel, setOverSel] = useState(false);
  /** Shape snapping: where the pen came to rest, and the timer that snaps the stroke if it stays there. */
  const hold = useRef<{ x: number; y: number; timer: ReturnType<typeof setTimeout> | undefined; snapped: boolean }>({ x: 0, y: 0, timer: undefined, snapped: false });
  /** Handwriting being turned into text: null while reading it. */
  const [toText, setToText] = useState<{ ids: string[]; text: string | null } | null>(null);

  const picked = strokes.filter((s) => sel.ids.has(s.id));
  const pickedBlocks = blocks.filter((b) => sel.blocks.has(b.id));
  // Measured while rendering: the boxes are drawn by the page, before this layer.
  const box = unionBox(picked, pickedBlocks.map(blockBox));

  // The selection is for this page only; strokes and boxes deleted meanwhile (another device, undo) drop out of it.
  useEffect(() => () => inkSelStore.set(NO_INK), []);
  // Switching tools mid-stroke (e.g., Esc or tab switch) cancels any in-flight gesture cleanly.
  useEffect(() => {
    const cancelGesture = () => {
      clearTimeout(hold.current.timer);
      active.current = null;
      lasso.current = null;
      dragging.current = null;
      setLive(null);
      setLoop(null);
      const cur = inkSelStore.get();
      if (cur.dx || cur.dy) inkSelStore.set({ ...cur, dx: 0, dy: 0 });
    };
    return cancelGesture;
  }, [tool.mode, readOnly]);
  useEffect(() => {
    const cur = inkSelStore.get();
    if (![...cur.ids].every((id) => strokesMap.has(id)) || ![...cur.blocks].every((id) => blocksMap.has(id))) {
      inkSelStore.set({
        ...cur,
        ids: new Set([...cur.ids].filter((id) => strokesMap.has(id))),
        blocks: new Set([...cur.blocks].filter((id) => blocksMap.has(id))),
      });
    }
  });

  const deleteSelected = () => {
    if (readOnly) return;
    const { ids, blocks: bids } = inkSelStore.get();
    if (!ids.size && !bids.size) return;
    // A text box's text stays in the page, so undo (Ctrl+Z) brings the box back with it.
    strokesMap.doc?.transact(() => {
      ids.forEach((id) => strokesMap.delete(id));
      bids.forEach((id) => blocksMap.delete(id));
    });
    inkSelStore.set(NO_INK);
  };

  // Delete / Backspace removes the selection; so does the toolbar's Delete button.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (readOnly) return;
      const cur = inkSelStore.get();
      if ((e.key !== 'Delete' && e.key !== 'Backspace') || (!cur.ids.size && !cur.blocks.size)) return;
      const a = document.activeElement;
      if (a && (a.closest('[contenteditable="true"]') || ['INPUT', 'TEXTAREA'].includes(a.tagName))) return;
      e.preventDefault();
      deleteSelected();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  const deleteAsk = deleteInkStore.use();
  const lastAsk = useRef(deleteAsk);
  useEffect(() => {
    if (deleteAsk === lastAsk.current) return;
    lastAsk.current = deleteAsk;
    deleteSelected();
  });

  // "To text" on the Draw tab: read the lassoed handwriting.
  const textAsk = inkToTextStore.use();
  const [seenTextAsk, setSeenTextAsk] = useState(textAsk);
  if (textAsk !== seenTextAsk) {
    setSeenTextAsk(textAsk);
    const pens = readOnly ? [] : strokes.filter((s) => sel.ids.has(s.id) && s.tool === 'pen');
    if (pens.length) setToText({ ids: pens.map((s) => s.id), text: null });
  }
  useEffect(() => {
    if (!toText || toText.text !== null) return;
    let live = true;
    const pens = strokes.filter((s) => toText.ids.includes(s.id));
    recognizeInk(pens)
      .catch(() => '')
      .then((text) => live && setToText((t) => (t === toText ? { ...t, text } : t)));
    return () => {
      live = false;
    };
    // Read once per request; strokes changing meanwhile do not start it again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toText]);

  /** Puts the text in a new box where the handwriting was; `replace` also removes the handwriting. */
  const placeText = (text: string, replace: boolean) => {
    const conv = toText;
    setToText(null);
    if (readOnly || !conv || !text.trim()) return;
    const doc = strokesMap.doc;
    const picked = strokes.filter((s) => conv.ids.includes(s.id));
    const box = unionBox(picked);
    if (!doc || !box) return;
    const id = nanoid(10);
    doc.transact(() => {
      fillFragment(
        doc,
        id,
        text.split('\n').map((line) => (line.trim() ? { type: 'paragraph', content: [{ type: 'text', text: line }] } : { type: 'paragraph' })),
      );
      blocksMap.set(id, { id, type: 'text', x: Math.max(0, Math.round(box.x0)), y: Math.max(0, Math.round(box.y0) - 6), w: Math.max(220, Math.round(box.x1 - box.x0) + 24) });
      if (replace) conv.ids.forEach((sid) => strokesMap.delete(sid));
    });
    inkSelStore.set(replace ? NO_INK : inkSelStore.get());
  };

  const inBox = (x: number, y: number) => !!box && x >= box.x0 - 8 && x <= box.x1 + 8 && y >= box.y0 - 8 && y <= box.y1 + 8;

  const point = (e: PointerEvent | ReactPointerEvent) => {
    const r = surface.current!.getBoundingClientRect();
    const z = zoom || 1;
    return [Math.round(((e.clientX - r.left) / z) * 10) / 10, Math.round(((e.clientY - r.top) / z) * 10) / 10];
  };

  const erase = (e: ReactPointerEvent) => {
    const events = e.nativeEvent.getCoalescedEvents?.() ?? [e.nativeEvent];
    const pts = (events.length ? events : [e.nativeEvent]).map((ev) => point(ev));
    const doomed = strokes.filter((s) => strokesMap.has(s.id) && pts.some(([x, y]) => hits(s, x, y, 8)));
    if (doomed.length) strokesMap.doc?.transact(() => doomed.forEach((s) => strokesMap.delete(s.id)));
  };

  const onDown = (e: ReactPointerEvent) => {
    // The right button (and a pen's barrel button) opens the menu instead of drawing.
    if (readOnly || active.current || dragging.current || lasso.current || (e.pointerType === 'mouse' && e.button !== 0) || e.button === 2) return;
    e.preventDefault();
    blurEditing();
    surface.current!.setPointerCapture(e.pointerId);
    if (tool.mode === 'eraser' || (e.pointerType === 'pen' && e.button === 5)) {
      active.current = {
        pointer: e.pointerId,
        stroke: { tool: 'pen', color: '', size: 0, pts: [] },
      };
      erase(e);
      return;
    }
    if (tool.mode === 'lasso') {
      const [x, y] = point(e);
      if (inBox(x, y)) dragging.current = { pointer: e.pointerId, x, y };
      else {
        inkSelStore.set(NO_INK);
        lasso.current = { pointer: e.pointerId, loop: [x, y] };
        setLoop([x, y]);
      }
      return;
    }
    const kind = tool.mode === 'highlighter' ? 'highlighter' : 'pen';
    const opts = tool[kind];
    const sim = e.pointerType !== 'pen';
    const [x, y] = point(e);
    const stroke: Drawn = {
      tool: kind,
      color: opts.color,
      size: opts.size,
      sim,
      pts: [x, y, sim ? 0.5 : e.pressure],
    };
    // Fountain is the default, so it isn't stored: strokes from before pen styles look the same.
    if (kind === 'pen' && tool.pen.style && tool.pen.style !== 'fountain') stroke.style = tool.pen.style;
    active.current = { pointer: e.pointerId, stroke };
    hold.current = { x, y, timer: undefined, snapped: false };
    setLive({ ...stroke });
  };

  /** Held still at the end of a stroke: it becomes a clean line, rectangle, ellipse… when it looks like one. */
  const snap = () => {
    const a = active.current;
    if (!a || !a.stroke.size || hold.current.snapped) return;
    const shape = recognizeShape(a.stroke.pts);
    if (!shape) return;
    hold.current.snapped = true;
    a.stroke.pts = shape.pts;
    a.stroke.sim = false;
    setLive({ ...a.stroke, pts: [...a.stroke.pts] });
    navigator.vibrate?.(8);
  };

  const onMove = (e: ReactPointerEvent) => {
    if (tool.mode === 'lasso') {
      const [x, y] = point(e);
      const d = dragging.current;
      const l = lasso.current;
      if (d && d.pointer === e.pointerId && box) {
        // Not past the top or left edge of the page.
        const dx = Math.max(-Math.max(0, box.x0), x - d.x);
        const dy = Math.max(-Math.max(0, box.y0), y - d.y);
        inkSelStore.set({ ...inkSelStore.get(), dx, dy });
      } else if (l && l.pointer === e.pointerId) {
        l.loop.push(x, y);
        setLoop([...l.loop]);
      } else setOverSel(inBox(x, y));
      return;
    }
    const a = active.current;
    if (!a || a.pointer !== e.pointerId) return;
    if (!a.stroke.size) {
      erase(e);
      return;
    }
    // Once snapped to a shape, the stroke stays that shape until the pen lifts.
    if (hold.current.snapped) return;
    const events = e.nativeEvent.getCoalescedEvents?.() ?? [e.nativeEvent];
    for (const ev of events.length ? events : [e.nativeEvent]) {
      const [x, y] = point(ev);
      a.stroke.pts.push(x, y, a.stroke.sim ? 0.5 : ev.pressure);
    }
    setLive({ ...a.stroke, pts: [...a.stroke.pts] });
    const [x, y] = point(e);
    const h = hold.current;
    if (Math.hypot(x - h.x, y - h.y) > 4 || h.timer === undefined) {
      clearTimeout(h.timer);
      hold.current = { x, y, snapped: false, timer: setTimeout(snap, 600) };
    }
  };

  const onUp = (e: ReactPointerEvent) => {
    const d = dragging.current;
    if (d && d.pointer === e.pointerId) {
      dragging.current = null;
      const cur = inkSelStore.get();
      if (cur.dx || cur.dy) {
        strokesMap.doc?.transact(() => {
          for (const id of cur.ids) {
            const s = strokesMap.get(id);
            if (s) strokesMap.set(id, movedStroke(s, cur.dx, cur.dy));
          }
          for (const id of cur.blocks) {
            const b = blocksMap.get(id);
            if (b) blocksMap.set(id, { ...b, x: Math.max(0, Math.round(b.x + cur.dx)), y: Math.max(0, Math.round(b.y + cur.dy)) });
          }
        });
      }
      inkSelStore.set({ ...cur, dx: 0, dy: 0 });
      return;
    }
    const l = lasso.current;
    if (l && l.pointer === e.pointerId) {
      lasso.current = null;
      setLoop(null);
      let ids = strokesInLasso(strokes, l.loop);
      // A box is picked when its middle is inside the loop.
      let bids =
        l.loop.length >= 6
          ? blocks
              .filter((b) => {
                if (b.printout) return false;
                const r = blockBox(b);
                return inPolygon((r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2, l.loop);
              })
              .map((b) => b.id)
          : [];
      // A tap (or a tiny loop) picks the stroke, or else the box, under the pointer.
      if (!ids.length && !bids.length && l.loop.length <= 12) {
        const [x, y] = l.loop;
        const hit = [...strokes].reverse().find((s) => hits(s, x, y, 6));
        if (hit) ids = [hit.id];
        else {
          const ordered = blocks.filter((b) => !b.printout).sort((a, b) => (a.z ?? 0) - (b.z ?? 0));
          const b = [...ordered].reverse().find((b) => {
            const r = blockBox(b);
            return x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;
          });
          if (b) bids = [b.id];
        }
      }
      inkSelStore.set(ids.length || bids.length ? { ids: new Set(ids), blocks: new Set(bids), dx: 0, dy: 0 } : NO_INK);
      return;
    }
    const a = active.current;
    if (!a || a.pointer !== e.pointerId) return;
    clearTimeout(hold.current.timer);
    active.current = null;
    setLive(null);
    if (!a.stroke.size || !a.stroke.pts.length) return;
    const id = nanoid(10);
    strokesMap.set(id, { id, ...a.stroke });
  };

  const onCancel = (e: ReactPointerEvent) => {
    if (dragging.current?.pointer === e.pointerId) {
      dragging.current = null;
      const cur = inkSelStore.get();
      if (cur.dx || cur.dy) inkSelStore.set({ ...cur, dx: 0, dy: 0 });
      return;
    }
    if (lasso.current?.pointer === e.pointerId) {
      lasso.current = null;
      setLoop(null);
      return;
    }
    if (active.current?.pointer === e.pointerId) {
      clearTimeout(hold.current.timer);
      active.current = null;
      setLive(null);
    }
  };

  return (
    <>
      <svg className="ink-layer">
        <PencilFilter filterId={filterId} />
        {strokes
          .filter((s) => s.tool === 'pen')
          .map((s) => (
            <g key={s.id} transform={offset(sel, s.id)}>
              <PenPath s={s} d={cachedPath(s)} filterId={filterId} className={sel.ids.has(s.id) ? 'picked' : undefined} />
            </g>
          ))}
        {live && <PenPath s={live} d={strokePath(live, false)} filterId={filterId} className={live.tool === 'highlighter' ? 'hl' : undefined} />}
        {loop && loop.length >= 4 && <polygon className="lasso-loop" points={loop.join(' ')} />}
        {box && tool.mode === 'lasso' && (
          <rect
            className="lasso-box"
            x={box.x0 - 6 + sel.dx}
            y={box.y0 - 6 + sel.dy}
            width={box.x1 - box.x0 + 12}
            height={box.y1 - box.y0 + 12}
            rx={6}
          />
        )}
      </svg>
      {toText && <InkTextDialog text={toText.text} onPlace={placeText} onCancel={() => setToText(null)} />}
      {drawing && (
        <div
          ref={surface}
          className={`ink-surface ${tool.mode} ${overSel ? 'over-sel' : ''}`}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onCancel}
        />
      )}
    </>
  );
}

/** The text read from handwriting, to check and correct before it goes on the page. */
function InkTextDialog({ text, onPlace, onCancel }: { text: string | null; onPlace: (text: string, replace: boolean) => void; onCancel: () => void }) {
  const [value, setValue] = useState<string | null>(null);
  const shown = value ?? text ?? '';
  return (
    <div className="dialog-back" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="dialog" role="dialog" aria-label="Handwriting to text" onKeyDown={(e) => e.key === 'Escape' && onCancel()}>
        <h2>Handwriting to text</h2>
        {text === null ? (
          <p className="muted">Reading your handwriting… (the first time takes a little longer)</p>
        ) : (
          <>
            <p className="muted">{text ? 'Check the text and correct it if needed.' : 'No writing could be read. Type the text here instead.'}</p>
            <textarea className="ink-text" autoFocus rows={Math.min(10, Math.max(3, shown.split('\n').length + 1))} value={shown} onChange={(e) => setValue(e.target.value)} />
          </>
        )}
        <div className="dialog-actions">
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
          <span className="spacer" />
          <button type="button" disabled={text === null || !shown.trim()} onClick={() => onPlace(shown, false)} title="Add a text box and keep the handwriting">
            Add text, keep ink
          </button>
          <button type="button" className="primary" disabled={text === null || !shown.trim()} onClick={() => onPlace(shown, true)}>
            Replace ink with text
          </button>
        </div>
      </div>
    </div>
  );
}
