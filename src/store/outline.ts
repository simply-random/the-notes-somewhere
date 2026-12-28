import * as Y from 'yjs';
import { blockFragment, pageBlocks } from './docs';

/** The headings of a page, for its outline. */

export interface Heading {
  block: string;
  /** Its place among the headings of its box (in document order), to find it on screen. */
  index: number;
  level: number;
  text: string;
}

function textOf(el: Y.XmlElement): string {
  let out = '';
  for (const c of el.toArray()) {
    if (c instanceof Y.XmlText) for (const d of c.toDelta() as { insert: unknown }[]) out += typeof d.insert === 'string' ? d.insert : '';
    else if (c instanceof Y.XmlElement) out += textOf(c);
  }
  return out.trim();
}

/** The headings of a page: boxes top to bottom (then left to right), headings in order within each. */
export function pageHeadings(doc: Y.Doc): Heading[] {
  const blocks = [...pageBlocks(doc).values()].filter((b) => b.type === 'text').sort((a, b) => a.y - b.y || a.x - b.x);
  const out: Heading[] = [];
  for (const b of blocks) {
    let index = 0;
    const walk = (x: Y.XmlFragment | Y.XmlElement) => {
      for (const c of x.toArray()) {
        if (!(c instanceof Y.XmlElement)) continue;
        if (c.nodeName === 'heading') {
          const level = Number(c.getAttribute('level') ?? 1);
          out.push({ block: b.id, index: index++, level, text: textOf(c) });
        } else walk(c);
      }
    };
    walk(blockFragment(doc, b.id));
  }
  return out;
}

/** Scrolls to a heading on the page and puts the cursor at its end. */
export function goToHeading(h: Heading): void {
  const box = document.querySelector<HTMLElement>(`.canvas [data-block="${h.block}"]`);
  const el = box?.querySelectorAll<HTMLElement>('.ProseMirror h1, .ProseMirror h2, .ProseMirror h3, .ProseMirror h4, .ProseMirror h5, .ProseMirror h6')[h.index];
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
}
