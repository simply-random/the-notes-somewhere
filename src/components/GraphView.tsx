import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent } from 'react';
import { findNode, useNodes, type NodeData } from '../store/docs';
import { children, getNode, isTrashed, livePages, pathOf } from '../store/library';
import { X } from 'lucide-react';

interface GNode {
  id: string;
  page: NodeData;
  color: string;
  degree: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  fx?: number;
  fy?: number;
}

interface Graph {
  nodes: GNode[];
  edges: [number, number][];
}

/** Pages as dots, links between pages as lines. Pages of a section start near each other. */
function buildGraph(notebook: string, orphans: boolean, depth: 'all' | '1' | '2', currentPage: string | null): Graph {
  const allPages = livePages().filter((p) => !notebook || getNode(getNode(p.parent)?.parent)?.id === notebook);
  const allIndex = new Map(allPages.map((p, i) => [p.id, i]));
  const rawEdges: [number, number][] = [];
  const seen = new Set<string>();
  allPages.forEach((p, i) => {
    for (const t of p.links ?? []) {
      const j = allIndex.get(t);
      if (j === undefined || j === i) continue;
      const k = i < j ? `${i}-${j}` : `${j}-${i}`;
      if (seen.has(k)) continue;
      seen.add(k);
      rawEdges.push([i, j]);
    }
  });

  // Local 1–2 hop BFS around `currentPage`.
  let allowedIdx: Set<number> | null = null;
  if (depth !== 'all' && currentPage && allIndex.has(currentPage)) {
    const start = allIndex.get(currentPage)!;
    const adj = new Map<number, number[]>();
    for (const [a, b] of rawEdges) {
      if (!adj.has(a)) adj.set(a, []);
      if (!adj.has(b)) adj.set(b, []);
      adj.get(a)!.push(b);
      adj.get(b)!.push(a);
    }
    allowedIdx = new Set([start]);
    let frontier = [start];
    const maxHops = depth === '1' ? 1 : 2;
    for (let h = 0; h < maxHops; h++) {
      const next: number[] = [];
      for (const cur of frontier) {
        for (const nb of adj.get(cur) ?? []) {
          if (!allowedIdx.has(nb)) {
            allowedIdx.add(nb);
            next.push(nb);
          }
        }
      }
      frontier = next;
    }
  }

  const degree = allPages.map(() => 0);
  const edges = rawEdges.filter(([a, b]) => !allowedIdx || (allowedIdx.has(a) && allowedIdx.has(b)));
  for (const [a, b] of edges) {
    degree[a]++;
    degree[b]++;
  }
  const keep = allPages.map((_, i) => (allowedIdx ? allowedIdx.has(i) : orphans || degree[i] > 0));
  const remap = new Map<number, number>();
  const sections = [...new Set(allPages.map((p) => p.parent))];
  const nodes: GNode[] = [];
  allPages.forEach((p, i) => {
    if (!keep[i]) return;
    remap.set(i, nodes.length);
    const s = sections.indexOf(p.parent);
    const a = (s / Math.max(1, sections.length)) * Math.PI * 2;
    const r = p.id === currentPage && allowedIdx ? 0 : 160 + Math.random() * 60;
    nodes.push({
      id: p.id,
      page: p,
      color: getNode(p.parent)?.color ?? '#888',
      degree: degree[i],
      x: r ? Math.cos(a) * r + (Math.random() - 0.5) * 80 : 0,
      y: r ? Math.sin(a) * r + (Math.random() - 0.5) * 80 : 0,
      vx: 0,
      vy: 0,
    });
  });
  return { nodes, edges: edges.map(([a, b]) => [remap.get(a)!, remap.get(b)!] as [number, number]) };
}

/** One step of a simple force layout: dots push apart, links pull together, everything drifts to the middle. */
function tick(g: Graph, alpha: number): void {
  const n = g.nodes;
  for (let i = 0; i < n.length; i++) {
    for (let j = i + 1; j < n.length; j++) {
      let dx = n[j].x - n[i].x;
      let dy = n[j].y - n[i].y;
      let d2 = dx * dx + dy * dy;
      if (d2 < 0.01) {
        dx = Math.random() - 0.5;
        dy = Math.random() - 0.5;
        d2 = 0.25;
      }
      if (d2 > 250_000) continue;
      const f = (900 * alpha) / d2;
      n[i].vx -= dx * f;
      n[i].vy -= dy * f;
      n[j].vx += dx * f;
      n[j].vy += dy * f;
    }
  }
  for (const [a, b] of g.edges) {
    const dx = n[b].x - n[a].x;
    const dy = n[b].y - n[a].y;
    const d = Math.hypot(dx, dy) || 1;
    const f = ((d - 70) / d) * 0.08 * alpha;
    n[a].vx += dx * f;
    n[a].vy += dy * f;
    n[b].vx -= dx * f;
    n[b].vy -= dy * f;
  }
  for (const p of n) {
    if (p.fx !== undefined && p.fy !== undefined) {
      p.x = p.fx;
      p.y = p.fy;
      p.vx = 0;
      p.vy = 0;
      continue;
    }
    p.vx -= p.x * 0.012 * alpha;
    p.vy -= p.y * 0.012 * alpha;
    p.vx *= 0.6;
    p.vy *= 0.6;
    p.x += p.vx;
    p.y += p.vy;
  }
}

const radius = (d: number) => 4 + Math.min(10, Math.sqrt(d) * 2.2);

/** The graph of pages and the links between them; a click on a dot opens the page. */
export function GraphView({ currentPage, onOpenPage, onClose }: { currentPage: string | null; onOpenPage: (id: string) => void; onClose: () => void }) {
  useNodes();
  const currentNb = getNode(getNode(findNode(currentPage)?.parent)?.parent)?.id ?? '';
  const [notebook, setNotebook] = useState('');
  const [orphans, setOrphans] = useState(false);
  const [depth, setDepth] = useState<'all' | '1' | '2'>('all');
  const [hover, setHover] = useState<number | null>(null);
  const [, setFrame] = useState(0);
  const [view, setView] = useState({ x: 0, y: 0, k: 1 });
  const svgRef = useRef<SVGSVGElement>(null);
  const pan = useRef<{ id: number; x: number; y: number; vx: number; vy: number } | null>(null);
  const dragNode = useRef<{ pointer: number; idx: number; id: string; sx: number; sy: number; moved: boolean } | null>(null);
  const alphaRef = useRef(1);
  const [pins, setPins] = useState<Map<string, { x: number; y: number }>>(() => new Map());
  const pinsRef = useRef(pins);
  useEffect(() => {
    pinsRef.current = pins;
  }, [pins]);

  // Rebuilt when the filters change (not on every edit elsewhere: the layout would jump).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const graph = useMemo(() => buildGraph(notebook, orphans, depth, currentPage), [notebook, orphans, depth, currentPage]);
  const [size, setSize] = useState({ w: 800, h: 600 });
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
    // The svg is there only while the graph has dots.
  }, [graph]);

  useEffect(() => {
    alphaRef.current = 1;
    let raf = 0;
    const step = () => {
      const p = pinsRef.current;
      for (const n of graph.nodes) {
        const pinned = p.get(n.id);
        if (pinned) {
          n.fx = n.x = pinned.x;
          n.fy = n.y = pinned.y;
        } else {
          delete n.fx;
          delete n.fy;
        }
      }
      if (alphaRef.current > 0.02) {
        for (let i = 0; i < 3; i++) tick(graph, alphaRef.current);
        alphaRef.current *= 0.985;
        setFrame((f) => f + 1);
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [graph]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);

  const neighbours = useMemo(() => {
    const m = new Map<number, Set<number>>();
    for (const [a, b] of graph.edges) {
      if (!m.has(a)) m.set(a, new Set());
      if (!m.has(b)) m.set(b, new Set());
      m.get(a)!.add(b);
      m.get(b)!.add(a);
    }
    return m;
  }, [graph]);

  const near = (i: number) => hover === null || hover === i || !!neighbours.get(hover)?.has(i);

  const onWheel = (e: WheelEvent) => {
    const r = svgRef.current!.getBoundingClientRect();
    const mx = e.clientX - r.left - r.width / 2;
    const my = e.clientY - r.top - r.height / 2;
    setView((v) => {
      const k = Math.max(0.2, Math.min(4, v.k * Math.exp(-e.deltaY * 0.0015)));
      // Zoom around the pointer.
      return { k, x: mx - ((mx - v.x) * k) / v.k, y: my - ((my - v.y) * k) / v.k };
    });
  };
  const onDown = (e: ReactPointerEvent) => {
    if (e.button !== 0 || (e.target as Element).closest('.g-node')) return;
    svgRef.current!.setPointerCapture(e.pointerId);
    pan.current = { id: e.pointerId, x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
  };
  const onMove = (e: ReactPointerEvent) => {
    const dn = dragNode.current;
    if (dn && dn.pointer === e.pointerId) {
      if (!dn.moved && Math.hypot(e.clientX - dn.sx, e.clientY - dn.sy) > 4) dn.moved = true;
      if (dn.moved && svgRef.current) {
        const r = svgRef.current.getBoundingClientRect();
        const x = (e.clientX - r.left - r.width / 2 - view.x) / view.k;
        const y = (e.clientY - r.top - r.height / 2 - view.y) / view.k;
        setPins((prev) => {
          const next = new Map(prev);
          next.set(dn.id, { x, y });
          pinsRef.current = next;
          return next;
        });
        alphaRef.current = Math.max(alphaRef.current, 0.25);
      }
      return;
    }
    const p = pan.current;
    if (p && p.id === e.pointerId) setView((v) => ({ ...v, x: p.vx + e.clientX - p.x, y: p.vy + e.clientY - p.y }));
  };
  const onUp = (e: ReactPointerEvent) => {
    const dn = dragNode.current;
    if (dn && dn.pointer === e.pointerId) {
      const wasClick = !dn.moved;
      const id = dn.id;
      dragNode.current = null;
      if (wasClick && getNode(id) && !isTrashed(id)) onOpenPage(id);
      return;
    }
    if (pan.current?.id === e.pointerId) pan.current = null;
  };
  const zoomBy = (factor: number) => setView((v) => ({ ...v, k: Math.max(0.2, Math.min(4, v.k * factor)) }));
  const fitGraph = () => {
    if (!graph.nodes.length) return setView({ x: 0, y: 0, k: 1 });
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const n of graph.nodes) {
      x0 = Math.min(x0, n.x);
      y0 = Math.min(y0, n.y);
      x1 = Math.max(x1, n.x);
      y1 = Math.max(y1, n.y);
    }
    const gw = Math.max(120, x1 - x0 + 80);
    const gh = Math.max(120, y1 - y0 + 80);
    const k = Math.max(0.25, Math.min(2.5, Math.min(size.w / gw, size.h / gh)));
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    setView({ k, x: -cx * k, y: -cy * k });
  };

  const notebooks = children(null, 'notebook');
  const showLabels = view.k > 1.3 || graph.nodes.length < 40;

  return (
    <div className="dialog-back graph-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog graph-dialog" role="dialog" aria-label="Graph of pages">
        <div className="graph-head">
          <h2>Graph</h2>
          <select
            value={notebook}
            onChange={(e) => {
              setHover(null);
              setView({ x: 0, y: 0, k: 1 });
              setNotebook(e.target.value);
            }}
            aria-label="Notebook"
          >
            <option value="">All notebooks</option>
            {notebooks.map((nb) => (
              <option key={nb.id} value={nb.id}>
                {nb.name || 'Untitled'}
                {nb.id === currentNb ? ' (open)' : ''}
              </option>
            ))}
          </select>
          <select
            value={depth}
            onChange={(e) => {
              setHover(null);
              setView({ x: 0, y: 0, k: 1 });
              setDepth(e.target.value as 'all' | '1' | '2');
            }}
            aria-label="Scope"
          >
            <option value="all">All pages</option>
            <option value="1" disabled={!currentPage}>
              Local (1 hop)
            </option>
            <option value="2" disabled={!currentPage}>
              Local (2 hops)
            </option>
          </select>
          <label className="check">
            <input
              type="checkbox"
              checked={orphans}
              onChange={(e) => {
                setHover(null);
                setView({ x: 0, y: 0, k: 1 });
                setOrphans(e.target.checked);
              }}
            />{' '}
            Pages without links
          </label>
          <span className="spacer" />
          <span className="muted small">
            {graph.nodes.length} pages, {graph.edges.length} links
          </span>
          <button className="close" title="Close (Esc)" onClick={onClose}>
            <X />
          </button>
        </div>
        {graph.nodes.length === 0 ? (
          <div className="empty graph-empty">
            No links between pages yet. Link a page with [[ in a text box, or with “Copy link to page”; or tick “Pages without links”.
          </div>
        ) : (
          <div className="graph-stage">
            <svg
              ref={svgRef}
              className="graph"
              onWheel={onWheel}
              onPointerDown={onDown}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerCancel={onUp}
            >
              <g transform={`translate(${size.w / 2 + view.x} ${size.h / 2 + view.y}) scale(${view.k})`}>
                <g className="g-center">
                  {graph.edges.map(([a, b], i) => {
                    const A = graph.nodes[a];
                    const B = graph.nodes[b];
                    const ap = pins.get(A.id);
                    const bp = pins.get(B.id);
                    const lit = hover !== null && (a === hover || b === hover);
                    return (
                      <line
                        key={i}
                        className={`g-edge ${lit ? 'lit' : ''} ${hover !== null && !lit ? 'dim' : ''}`}
                        x1={ap ? ap.x : A.x}
                        y1={ap ? ap.y : A.y}
                        x2={bp ? bp.x : B.x}
                        y2={bp ? bp.y : B.y}
                      />
                    );
                  })}
                  {graph.nodes.map((n, i) => {
                    const p = pins.get(n.id);
                    const nx = p ? p.x : n.x;
                    const ny = p ? p.y : n.y;
                    return (
                    <g
                      key={n.id}
                      className={`g-node ${near(i) ? '' : 'dim'} ${n.id === currentPage ? 'current' : ''} ${p ? 'pinned-node' : ''}`}
                      transform={`translate(${nx} ${ny})`}
                      tabIndex={0}
                      role="button"
                      aria-label={n.page.name || 'Untitled Page'}
                      onPointerEnter={() => setHover(i)}
                      onPointerLeave={() => setHover(null)}
                      onPointerDown={(e) => {
                        if (e.button !== 0) return;
                        e.stopPropagation();
                        svgRef.current?.setPointerCapture(e.pointerId);
                        dragNode.current = { pointer: e.pointerId, idx: i, id: n.id, sx: e.clientX, sy: e.clientY, moved: false };
                      }}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        setPins((prev) => {
                          if (!prev.has(n.id)) return prev;
                          const next = new Map(prev);
                          next.delete(n.id);
                          pinsRef.current = next;
                          return next;
                        });
                        alphaRef.current = Math.max(alphaRef.current, 0.3);
                      }}
                      onKeyDown={(e) => {
                        if ((e.key === 'Enter' || e.key === ' ') && getNode(n.id) && !isTrashed(n.id)) {
                          e.preventDefault();
                          onOpenPage(n.id);
                        }
                      }}
                    >
                      <circle r={radius(n.degree)} style={{ fill: n.color }} />
                      <title>{`${n.page.name || 'Untitled Page'}\n${pathOf(n.id)}`}</title>
                      {(showLabels || hover === i || n.id === currentPage || (hover !== null && near(i))) && (
                        <text y={radius(n.degree) + 12}>{(n.page.name || 'Untitled Page').slice(0, 32)}</text>
                      )}
                    </g>
                    );
                  })}
                </g>
              </g>
            </svg>
            <div className="graph-controls">
              <button type="button" onClick={() => zoomBy(1.25)} title="Zoom in">
                +
              </button>
              <button type="button" onClick={() => zoomBy(0.8)} title="Zoom out">
                −
              </button>
              <button type="button" onClick={fitGraph} title="Fit graph to view">
                Fit
              </button>
            </div>
          </div>
        )}
        <div className="muted small graph-tip">Click a dot to open the page. Drag dots to pin them (double-click to unpin), scroll to zoom.</div>
      </div>
    </div>
  );
}
