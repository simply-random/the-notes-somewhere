/**
 * PDF printouts: each page of a PDF becomes a picture on the note page, to write and draw on, with its
 * text kept for search. pdf.js is loaded only when a PDF is inserted.
 */

export interface PdfPage {
  src: string;
  /** Height / width. */
  ratio: number;
  text: string;
}

/** Pages wider than this are drawn at this width (sharp at the size they are shown, and on zoom). */
const RENDER_W = 1240;
export const MAX_PDF_PAGES = 60;

export const isPdf = (f: File) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);

async function loadPdfJs() {
  const [pdfjs, worker] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  return pdfjs;
}

/** How many pages the PDF has. */
export async function pdfPageCount(file: File): Promise<number> {
  const pdfjs = await loadPdfJs();
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  try {
    return (await task.promise).numPages;
  } finally {
    await task.destroy();
  }
}

/** Draws pages 1..`max` of the PDF as JPEG pictures, with their text. */
export async function renderPdf(file: File, max: number, progress?: (done: number, total: number) => void): Promise<PdfPage[]> {
  const pdfjs = await loadPdfJs();
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  try {
    const doc = await task.promise;
    const total = Math.min(doc.numPages, max);
    const out: PdfPage[] = [];
    for (let i = 1; i <= total; i++) {
      progress?.(i - 1, total);
      const page = await doc.getPage(i);
      const base = page.getViewport({ scale: 1 });
      if (base.width <= 0 || base.height <= 0) {
        page.cleanup();
        continue;
      }
      const scale = Math.min(RENDER_W / base.width, 2400 / base.height);
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvas, canvasContext: ctx, viewport }).promise;
      const content = await page.getTextContent();
      const text = content.items
        .map((it) => ('str' in it ? it.str + (it.hasEOL ? '\n' : ' ') : ''))
        .join('')
        .replace(/[ \t]+/g, ' ')
        .trim();
      out.push({ src: canvas.toDataURL('image/jpeg', 0.82), ratio: canvas.height / canvas.width, text });
      canvas.width = 0;
      canvas.height = 0;
      page.cleanup();
    }
    progress?.(total, total);
    return out;
  } finally {
    await task.destroy();
  }
}
