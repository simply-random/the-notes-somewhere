import { useEffect, useRef, useState, type ReactNode, type PointerEvent as ReactPointerEvent } from 'react';
import type { Block } from '../store/docs';
import { GripHorizontal, X } from 'lucide-react';

const MIN_W = 120;

interface Props {
  block: Block;
  onCommit: (patch: Partial<Block>) => void;
  onDelete: () => void;
  children: ReactNode;
  className?: string;
  readOnly?: boolean;
  zoom?: number;
  onSnap?: (rect: { x: number; y: number; w: number; skipSnap: boolean }) => { x: number; y: number };
  onDragEnd?: () => void;
  /** Images: height follows width. */
  ratio?: number;
  /** Picked with the lasso, and how far the lasso is dragging it. */
  picked?: { dx: number; dy: number };
  /** Someone else typing in this box right now. */
  editor?: { name: string; color: string };
}

/**
 * A positioned box on the page canvas: drag the top grip to move it, the right edge to resize it.
 * The move is shown locally while dragging and written to the doc once, on release.
 */
export function BlockFrame({ block, onCommit, onDelete, children, className, readOnly = false, zoom = 1, onSnap, onDragEnd, ratio, picked, editor }: Props) {
  const [delta, setDelta] = useState<{ dx: number; dy: number; dw: number } | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => cleanupRef.current?.(), []);

  const startDrag = (mode: 'move' | 'resize') => (e: ReactPointerEvent) => {
    if (readOnly || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    cleanupRef.current?.();
    const pointerId = e.pointerId;
    const sx = e.clientX;
    const sy = e.clientY;
    const z = zoom || 1;
    const calc = (ev: PointerEvent) => {
      if (mode === 'resize') return { dx: 0, dy: 0, dw: (ev.clientX - sx) / z };
      let rx = Math.max(0, Math.round(block.x + (ev.clientX - sx) / z));
      let ry = Math.max(0, Math.round(block.y + (ev.clientY - sy) / z));
      if (onSnap) {
        const s = onSnap({ x: rx, y: ry, w: block.w, skipSnap: ev.altKey });
        rx = s.x;
        ry = s.y;
      }
      return { dx: rx - block.x, dy: ry - block.y, dw: 0 };
    };
    const move = (ev: PointerEvent) => {
      if (ev.pointerId === pointerId) setDelta(calc(ev));
    };
    const detach = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      if (cleanupRef.current === detach) cleanupRef.current = null;
      onDragEnd?.();
    };
    const cancel = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      detach();
      setDelta(null);
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      detach();
      setDelta(null);
      const d = calc(ev);
      if (mode === 'move' && (d.dx || d.dy)) {
        onCommit({ x: Math.max(0, Math.round(block.x + d.dx)), y: Math.max(0, Math.round(block.y + d.dy)) });
      } else if (mode === 'resize' && d.dw) {
        onCommit({ w: Math.max(MIN_W, Math.round(block.w + d.dw)) });
      }
    };
    cleanupRef.current = detach;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
  };

  const x = Math.max(0, block.x + (delta?.dx ?? 0) + (picked?.dx ?? 0));
  const y = Math.max(0, block.y + (delta?.dy ?? 0) + (picked?.dy ?? 0));
  const w = Math.max(MIN_W, block.w + (delta?.dw ?? 0));

  return (
    <div
      className={`block ${className ?? ''} ${delta ? 'dragging' : ''} ${picked ? 'picked' : ''} ${editor ? 'peer-editing' : ''}`}
      style={{ left: x, top: y, width: w, height: ratio ? w * ratio : undefined, ...(editor ? { ['--peer' as string]: editor.color } : {}) }}
      data-block={block.id}
    >
      {editor && <span className="peer-tag">{editor.name.split(' ')[0]}</span>}
      <div className="block-grip" onPointerDown={startDrag('move')} title="Drag to move">
        <GripHorizontal className="grip-dots" />
        <button
          className="block-del"
          title="Delete box"
          disabled={readOnly}
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => !readOnly && onDelete()}
        >
          <X />
        </button>
      </div>
      {children}
      <div className="block-resize" onPointerDown={startDrag('resize')} title="Drag to resize" />
    </div>
  );
}
