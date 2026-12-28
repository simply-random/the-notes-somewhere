import type { Stroke } from './docs';
import { strokeBox } from './ink';

/**
 * Text recognition, all on this device: Tesseract (WebAssembly, served by this app from /ocr/, so it
 * works offline and nothing leaves the device) for pictures and handwriting, and the browser's own
 * handwriting recognizer where there is one (Chrome on Android and ChromeOS), which reads pen strokes
 * better than a picture of them.
 */

type TWorker = { recognize: (img: HTMLCanvasElement | string) => Promise<{ data: { text: string } }>; terminate: () => Promise<unknown> };

let worker: Promise<TWorker> | null = null;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

function base(): string {
  return new URL(`${import.meta.env.BASE_URL}ocr/`, location.href).href;
}

function getWorker(): Promise<TWorker> {
  if (!worker) {
    worker = import('tesseract.js').then(
      (T) =>
        T.createWorker('eng', T.OEM.LSTM_ONLY, {
          workerPath: `${base()}worker.min.js`,
          // SIMD builds run in every current browser.
          corePath: `${base()}tesseract-core-simd-lstm.wasm.js`,
          langPath: base(),
          gzip: true,
          workerBlobURL: false,
        }) as unknown as Promise<TWorker>,
    );
    worker.catch(() => (worker = null));
  }
  return worker;
}

/** The worker holds ~100 MB; it is let go after a minute without work. */
function releaseLater(): void {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    const w = worker;
    worker = null;
    void w?.then((x) => x.terminate()).catch(() => {});
  }, 60_000);
}

let queue: Promise<unknown> = Promise.resolve();

/** Text in a picture (a data URL or a canvas). One job at a time. */
export function recognizeImage(img: HTMLCanvasElement | string): Promise<string> {
  const job = queue.then(async () => {
    clearTimeout(idleTimer);
    try {
      const w = await getWorker();
      const { data } = await w.recognize(img);
      return cleanText(data.text);
    } finally {
      releaseLater();
    }
  });
  queue = job.catch(() => {});
  return job;
}

/** Drops lines without a letter or digit (stray marks read as punctuation). */
function cleanText(t: string): string {
  return t
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => /[\p{L}\p{N}]/u.test(l))
    .join('\n');
}

// ---- Handwriting ----

/** Pen strokes grouped into lines of writing (top to bottom), each line's strokes left to right. */
export function inkLines(strokes: Stroke[]): Stroke[][] {
  const pens = strokes.filter((s) => s.tool === 'pen' && s.pts.length >= 3);
  const sorted = [...pens].sort((a, b) => strokeBox(a).y0 - strokeBox(b).y0);
  const lines: { y0: number; y1: number; strokes: Stroke[] }[] = [];
  for (const s of sorted) {
    const b = strokeBox(s);
    const h = Math.max(1, b.y1 - b.y0);
    // Same line when it overlaps the line's band by a good part of its own height.
    const line = lines.find((l) => Math.min(l.y1, b.y1) - Math.max(l.y0, b.y0) > Math.min(h, l.y1 - l.y0) * 0.35);
    if (line) {
      line.strokes.push(s);
      line.y0 = Math.min(line.y0, b.y0);
      line.y1 = Math.max(line.y1, b.y1);
    } else lines.push({ y0: b.y0, y1: b.y1, strokes: [s] });
  }
  return lines.sort((a, b) => a.y0 - b.y0).map((l) => l.strokes.sort((a, b) => strokeBox(a).x0 - strokeBox(b).x0));
}

/** The strokes drawn black on white, scaled up, for Tesseract. */
export function renderInk(strokes: Stroke[], scale = 1.6): HTMLCanvasElement | null {
  const pens = strokes.filter((s) => s.tool === 'pen' && s.pts.length >= 3);
  if (!pens.length) return null;
  const x0 = Math.min(...pens.map((s) => strokeBox(s).x0));
  const y0 = Math.min(...pens.map((s) => strokeBox(s).y0));
  const x1 = Math.max(...pens.map((s) => strokeBox(s).x1));
  const y1 = Math.max(...pens.map((s) => strokeBox(s).y1));
  const pad = 24;
  const k = Math.min(scale, 4000 / Math.max(1, x1 - x0), 4000 / Math.max(1, y1 - y0));
  const c = document.createElement('canvas');
  c.width = Math.ceil((x1 - x0) * k + pad * 2);
  c.height = Math.ceil((y1 - y0) * k + pad * 2);
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.strokeStyle = '#000';
  g.lineCap = 'round';
  g.lineJoin = 'round';
  for (const s of pens) {
    g.lineWidth = Math.max(2.5, Math.min(s.size, 6) * k);
    g.beginPath();
    for (let i = 0; i + 2 < s.pts.length; i += 3) {
      const x = (s.pts[i] - x0) * k + pad;
      const y = (s.pts[i + 1] - y0) * k + pad;
      if (i === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    if (s.pts.length === 3) g.lineTo((s.pts[0] - x0) * k + pad + 0.1, (s.pts[1] - y0) * k + pad);
    g.stroke();
  }
  return c;
}

interface HwRecognizer {
  startDrawing: (hints: object) => {
    addStroke: (s: unknown) => void;
    getPrediction: () => Promise<{ text: string }[]>;
    clear: () => void;
  };
  finish: () => void;
}

declare global {
  interface Navigator {
    createHandwritingRecognizer?: (c: { languages: string[] }) => Promise<HwRecognizer>;
    queryHandwritingRecognizer?: (c: { languages: string[] }) => Promise<unknown>;
  }
  // eslint-disable-next-line no-var
  var HandwritingStroke: { new (): { addPoint: (p: { x: number; y: number; t: number }) => void } } | undefined;
}

/** The browser's handwriting recognizer, line by line; null when the browser has none. */
async function recognizeWithBrowser(strokes: Stroke[]): Promise<string | null> {
  if (!navigator.createHandwritingRecognizer || typeof HandwritingStroke === 'undefined') return null;
  try {
    if (navigator.queryHandwritingRecognizer && !(await navigator.queryHandwritingRecognizer({ languages: ['en'] }))) return null;
    const rec = await navigator.createHandwritingRecognizer({ languages: ['en'] });
    const out: string[] = [];
    try {
      for (const line of inkLines(strokes)) {
        const drawing = rec.startDrawing({ recognitionType: 'text', inputType: 'stylus' });
        let t = 0;
        for (const s of line) {
          const hs = new HandwritingStroke!();
          for (let i = 0; i + 2 < s.pts.length; i += 3) hs.addPoint({ x: s.pts[i], y: s.pts[i + 1], t: (t += 8) });
          drawing.addStroke(hs);
        }
        const [best] = await drawing.getPrediction();
        if (best?.text) out.push(best.text);
        drawing.clear();
      }
    } finally {
      rec.finish();
    }
    return out.join('\n');
  } catch {
    return null;
  }
}

/** The text written with these pen strokes. */
export async function recognizeInk(strokes: Stroke[]): Promise<string> {
  const pens = strokes.filter((s) => s.tool === 'pen');
  if (!pens.length) return '';
  const viaBrowser = await recognizeWithBrowser(pens);
  if (viaBrowser !== null) return viaBrowser;
  // Tesseract reads a line at a time best when the lines are drawn apart: each line goes on its own.
  const lines: string[] = [];
  for (const line of inkLines(pens)) {
    const c = renderInk(line);
    if (!c) continue;
    const t = await recognizeImage(c);
    if (t) lines.push(t.replace(/\n/g, ' '));
  }
  return lines.join('\n');
}
