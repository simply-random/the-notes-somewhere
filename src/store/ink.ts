import { getStroke } from 'perfect-freehand';
import type { PenStyle, Stroke } from './docs';

/** Ink geometry: stroke outlines (perfect-freehand), bounding boxes and eraser hit tests. */

/** Outline polygon of a stroke → SVG path (quadratic curves through the midpoints). */
function svgPath(outline: number[][]): string {
  if (outline.length < 2) return '';
  const d: (string | number)[] = ['M', outline[0][0].toFixed(1), outline[0][1].toFixed(1), 'Q'];
  for (let i = 0; i < outline.length; i++) {
    const [x0, y0] = outline[i];
    const [x1, y1] = outline[(i + 1) % outline.length];
    d.push(x0.toFixed(1), y0.toFixed(1), ((x0 + x1) / 2).toFixed(1), ((y0 + y1) / 2).toFixed(1));
  }
  d.push('Z');
  return d.join(' ');
}

function triples(pts: number[]): number[][] {
  const out: number[][] = [];
  for (let i = 0; i + 2 < pts.length; i += 3) out.push([pts[i], pts[i + 1], pts[i + 2]]);
  return out;
}

export const PEN_STYLES: { id: PenStyle; label: string; title: string }[] = [
  { id: 'fountain', label: 'Fountain pen', title: 'Thicker when you press harder or draw slowly' },
  { id: 'ballpoint', label: 'Ballpoint', title: 'An even line' },
  { id: 'brush', label: 'Brush', title: 'Strong thick and thin, with tapered ends' },
  { id: 'pencil', label: 'Pencil', title: 'Grainy, like graphite on paper' },
  { id: 'dashed', label: 'Dashed', title: 'An even dashed line' },
  { id: 'dotted', label: 'Dotted', title: 'A line of dots' },
];

type FreehandStyle = Exclude<PenStyle, 'dashed' | 'dotted'>;
type ShapeOf = Pick<Stroke, 'tool' | 'size' | 'pts' | 'sim' | 'style'>;

/** Dashed and dotted strokes are drawn as an outlined centre line; the rest as a filled outline. */
export const isLineStroke = (s: Pick<Stroke, 'tool' | 'style'>) => s.tool === 'pen' && (s.style === 'dashed' || s.style === 'dotted');

/** stroke-dasharray for a dashed or dotted stroke. */
export const dashArray = (s: Pick<Stroke, 'size' | 'style'>) =>
  s.style === 'dotted' ? `0 ${(s.size * 2.2).toFixed(1)}` : `${(s.size * 3).toFixed(1)} ${(s.size * 2.5).toFixed(1)}`;

/** The centre line through the points, smoothed with quadratic curves through the midpoints. */
function centreLine(pts: number[]): string {
  const p = triples(pts);
  if (!p.length) return '';
  const f = (n: number) => n.toFixed(1);
  if (p.length === 1) return `M ${f(p[0][0])} ${f(p[0][1])} L ${f(p[0][0])} ${f(p[0][1])}`;
  const d = [`M ${f(p[0][0])} ${f(p[0][1])}`];
  for (let i = 1; i < p.length - 1; i++) d.push(`Q ${f(p[i][0])} ${f(p[i][1])} ${f((p[i][0] + p[i + 1][0]) / 2)} ${f((p[i][1] + p[i + 1][1]) / 2)}`);
  const last = p[p.length - 1];
  d.push(`L ${f(last[0])} ${f(last[1])}`);
  return d.join(' ');
}

export function strokePath(s: ShapeOf, last: boolean): string {
  if (isLineStroke(s)) return centreLine(s.pts);
  const hl = s.tool === 'highlighter';
  const style: FreehandStyle = hl ? 'ballpoint' : ((s.style ?? 'fountain') as FreehandStyle);
  const sim = !hl && s.sim !== false;
  const opts = {
    fountain: { thinning: 0.55, smoothing: 0.5, streamline: 0.45, simulatePressure: sim },
    ballpoint: { thinning: hl ? 0 : 0.15, smoothing: 0.6, streamline: 0.5, simulatePressure: false },
    brush: {
      thinning: 0.8,
      smoothing: 0.6,
      streamline: 0.5,
      simulatePressure: sim,
      start: { taper: s.size * 5 },
      end: { taper: s.size * 7 },
    },
    pencil: { thinning: 0.3, smoothing: 0.35, streamline: 0.35, simulatePressure: sim },
  }[style];
  return svgPath(getStroke(triples(s.pts), { size: s.size, ...opts, last }));
}

const pathCache = new WeakMap<Stroke, string>();
export function cachedPath(s: Stroke): string {
  let p = pathCache.get(s);
  if (p === undefined) {
    p = strokePath(s, true);
    pathCache.set(s, p);
  }
  return p;
}

const boxCache = new WeakMap<Stroke, { x0: number; y0: number; x1: number; y1: number }>();
/** Bounding box of a stroke, padded by its width. */
export function strokeBox(s: Stroke) {
  let b = boxCache.get(s);
  if (!b) {
    if (s.pts.length < 3) {
      b = { x0: 0, y0: 0, x1: 0, y1: 0 };
      boxCache.set(s, b);
      return b;
    }
    b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (let i = 0; i + 2 < s.pts.length; i += 3) {
      b.x0 = Math.min(b.x0, s.pts[i]);
      b.x1 = Math.max(b.x1, s.pts[i]);
      b.y0 = Math.min(b.y0, s.pts[i + 1]);
      b.y1 = Math.max(b.y1, s.pts[i + 1]);
    }
    const pad = s.size / 2;
    b = { x0: b.x0 - pad, y0: b.y0 - pad, x1: b.x1 + pad, y1: b.y1 + pad };
    boxCache.set(s, b);
  }
  return b;
}

function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export function hits(s: Stroke, x: number, y: number, r: number): boolean {
  const b = strokeBox(s);
  if (x < b.x0 - r || x > b.x1 + r || y < b.y0 - r || y > b.y1 + r) return false;
  const reach = r + s.size / 2;
  const p = s.pts;
  if (p.length <= 3) return Math.hypot(p[0] - x, p[1] - y) <= reach;
  for (let i = 0; i + 5 < p.length; i += 3) if (distToSegment(x, y, p[i], p[i + 1], p[i + 3], p[i + 4]) <= reach) return true;
  return false;
}

/** True when the point is inside the polygon (flat [x, y, ...] list), by ray casting. */
export function inPolygon(x: number, y: number, poly: number[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
    const xi = poly[i];
    const yi = poly[i + 1];
    const xj = poly[j];
    const yj = poly[j + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Strokes with at least half their points inside the lasso loop. */
export function strokesInLasso(strokes: Stroke[], loop: number[]): string[] {
  if (loop.length < 6) return [];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < loop.length; i += 2) {
    x0 = Math.min(x0, loop[i]);
    x1 = Math.max(x1, loop[i]);
    y0 = Math.min(y0, loop[i + 1]);
    y1 = Math.max(y1, loop[i + 1]);
  }
  return strokes
    .filter((s) => {
      const b = strokeBox(s);
      if (b.x1 < x0 || b.x0 > x1 || b.y1 < y0 || b.y0 > y1) return false;
      let inside = 0;
      let n = 0;
      for (let i = 0; i + 2 < s.pts.length; i += 3, n++) if (inPolygon(s.pts[i], s.pts[i + 1], loop)) inside++;
      return n > 0 && inside * 2 >= n;
    })
    .map((s) => s.id);
}

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** The box around several strokes and boxes, or null for none. */
export function unionBox(strokes: Stroke[], extra: Box[] = []): Box | null {
  const bs = [...strokes.map(strokeBox), ...extra];
  if (!bs.length) return null;
  return {
    x0: Math.min(...bs.map((b) => b.x0)),
    y0: Math.min(...bs.map((b) => b.y0)),
    x1: Math.max(...bs.map((b) => b.x1)),
    y1: Math.max(...bs.map((b) => b.y1)),
  };
}

/** The stroke moved by (dx, dy). */
export function movedStroke(s: Stroke, dx: number, dy: number): Stroke {
  const pts = s.pts.slice();
  for (let i = 0; i + 2 < pts.length; i += 3) {
    pts[i] = Math.round((pts[i] + dx) * 10) / 10;
    pts[i + 1] = Math.round((pts[i + 1] + dy) * 10) / 10;
  }
  return { ...s, pts };
}
