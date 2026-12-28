/**
 * Shape snapping: a stroke held still at its end becomes a clean shape when it looks like one: a straight
 * line, a triangle, a rectangle (or other four-sided shape), a polygon, or an ellipse.
 * Points are flat [x, y, pressure, ...] triples, as in strokes.
 */

type P = [number, number];

function pairs(pts: number[]): P[] {
  const out: P[] = [];
  for (let i = 0; i + 2 < pts.length; i += 3) out.push([pts[i], pts[i + 1]]);
  return out;
}

const dist = (a: P, b: P) => Math.hypot(a[0] - b[0], a[1] - b[1]);

function pathLength(p: P[]): number {
  let n = 0;
  for (let i = 1; i < p.length; i++) n += dist(p[i - 1], p[i]);
  return n;
}

function segDist(p: P, a: P, b: P): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len)) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** Ramer–Douglas–Peucker: the corners of a polyline. */
function simplify(p: P[], eps: number): P[] {
  if (p.length < 3) return p;
  let max = 0;
  let at = 0;
  for (let i = 1; i < p.length - 1; i++) {
    const d = segDist(p[i], p[0], p[p.length - 1]);
    if (d > max) {
      max = d;
      at = i;
    }
  }
  if (max <= eps) return [p[0], p[p.length - 1]];
  return [...simplify(p.slice(0, at + 1), eps).slice(0, -1), ...simplify(p.slice(at), eps)];
}

/** Corners of a closed loop: simplified, with the start point dropped when it is not a corner. */
function loopCorners(p: P[], eps: number): P[] {
  // Start the loop at the point farthest from the first one, so the first corner is a real one.
  let far = 0;
  for (let i = 1; i < p.length; i++) if (dist(p[i], p[0]) > dist(p[far], p[0])) far = i;
  const rot = [...p.slice(far), ...p.slice(1, far + 1)];
  const c = simplify(rot, eps);
  // simplify keeps both ends (the same corner): drop the last.
  const out = c.slice(0, -1);
  // Corners closer than eps to each other merge.
  return out.filter((q, i) => i === 0 || dist(q, out[i - 1]) > eps);
}

/** Evenly spaced points along the polyline (for a natural-looking pen line). */
function densify(p: P[], step = 4): P[] {
  const out: P[] = [p[0]];
  for (let i = 1; i < p.length; i++) {
    const d = dist(p[i - 1], p[i]);
    const n = Math.max(1, Math.round(d / step));
    for (let k = 1; k <= n; k++) out.push([p[i - 1][0] + ((p[i][0] - p[i - 1][0]) * k) / n, p[i - 1][1] + ((p[i][1] - p[i - 1][1]) * k) / n]);
  }
  return out;
}

const toPts = (p: P[]): number[] => p.flatMap(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10, 0.5]);

function angleAt(a: P, b: P, c: P): number {
  const v1 = [a[0] - b[0], a[1] - b[1]];
  const v2 = [c[0] - b[0], c[1] - b[1]];
  const cos = (v1[0] * v2[0] + v1[1] * v2[1]) / (Math.hypot(v1[0], v1[1]) * Math.hypot(v2[0], v2[1]) || 1);
  return (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
}

export type ShapeKind = 'line' | 'triangle' | 'rectangle' | 'polygon' | 'ellipse';

/** The shape a stroke looks like, as new points, or null when it does not look like one. */
export function recognizeShape(pts: number[]): { kind: ShapeKind; pts: number[] } | null {
  const p = pairs(pts);
  if (p.length < 4) return null;
  const len = pathLength(p);
  if (len < 24) return null;
  const xs = p.map((q) => q[0]);
  const ys = p.map((q) => q[1]);
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  const y0 = Math.min(...ys);
  const y1 = Math.max(...ys);
  const diag = Math.hypot(x1 - x0, y1 - y0);
  const start = p[0];
  const end = p[p.length - 1];

  // Open strokes: a straight line when the path barely strays from the line between its ends.
  const closed = dist(start, end) < Math.max(18, len * 0.16);
  if (!closed) {
    const straight = dist(start, end) / len;
    const stray = Math.max(...p.map((q) => segDist(q, start, end)));
    if (straight > 0.92 && stray < Math.max(8, len * 0.06)) {
      // Nearly level or upright lines snap to exactly level or upright.
      let e: P = end;
      const ang = (Math.atan2(end[1] - start[1], end[0] - start[0]) * 180) / Math.PI;
      const a = ((ang % 180) + 180) % 180;
      if (a < 6 || a > 174) e = [end[0], start[1]];
      else if (Math.abs(a - 90) < 6) e = [start[0], end[1]];
      return { kind: 'line', pts: toPts(densify([start, e])) };
    }
    return null;
  }

  if (diag < 20) return null;
  const corners = loopCorners(p, diag * 0.075);

  // Ellipse: points keep an even distance from the middle, in the box's proportions.
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const rx = Math.max(1, (x1 - x0) / 2);
  const ry = Math.max(1, (y1 - y0) / 2);
  const r = p.map((q) => Math.hypot((q[0] - cx) / rx, (q[1] - cy) / ry));
  const mean = r.reduce((a, b) => a + b, 0) / r.length;
  const spread = Math.sqrt(r.reduce((a, b) => a + (b - mean) ** 2, 0) / r.length);
  const roundish = spread < 0.1 && mean > 0.8;
  if ((roundish && corners.length !== 3 && corners.length !== 4) || (roundish && spread < 0.06)) {
    const n = Math.max(32, Math.round((Math.PI * (rx + ry)) / 4));
    const pts: P[] = [];
    for (let i = 0; i <= n; i++) {
      const t = (i / n) * Math.PI * 2;
      pts.push([cx + rx * Math.cos(t), cy + ry * Math.sin(t)]);
    }
    return { kind: 'ellipse', pts: toPts(pts) };
  }

  if (corners.length === 3) return { kind: 'triangle', pts: toPts(densify([...corners, corners[0]])) };
  if (corners.length === 4) {
    const angles = corners.map((c, i) => angleAt(corners[(i + 3) % 4], c, corners[(i + 1) % 4]));
    const square = angles.every((a) => Math.abs(a - 90) < 16);
    // A rectangle drawn level becomes exactly level; tilted ones keep their corners.
    const level = corners.every((c, i) => {
      const n = corners[(i + 1) % 4];
      const a = Math.abs((Math.atan2(n[1] - c[1], n[0] - c[0]) * 180) / Math.PI) % 90;
      return a < 12 || a > 78;
    });
    if (square && level) {
      const box: P[] = [
        [x0, y0],
        [x1, y0],
        [x1, y1],
        [x0, y1],
        [x0, y0],
      ];
      return { kind: 'rectangle', pts: toPts(densify(box)) };
    }
    return { kind: 'polygon', pts: toPts(densify([...corners, corners[0]])) };
  }
  if (corners.length >= 5 && corners.length <= 8 && !roundish) return { kind: 'polygon', pts: toPts(densify([...corners, corners[0]])) };
  return null;
}
