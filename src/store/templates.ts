import * as Y from 'yjs';
import { getSchema, type JSONContent } from '@tiptap/core';
import { prosemirrorJSONToYXmlFragment } from '@tiptap/y-tiptap';
import { nanoid } from 'nanoid';
import { blockFragment, closePage, findNode, indexPage, inLockedSection, libraryDoc, openPage, pageBlocks, type Block, type NodeData } from './docs';
import { createNode } from './library';
import { restoreInto } from './history';
import { editorExtensions } from '../editor/extensions';

/**
 * Page templates: a new page starts as a copy of one. Built-in templates are made on the spot (so they
 * can carry today's date); the user's own are copies of a page, saved in the library (so they sync).
 */

export interface UserTemplate {
  id: string;
  name: string;
  created: number;
  /** The page's Yjs state, base64. */
  data: string;
}

export interface TemplateChoice {
  id: string;
  name: string;
  builtIn: boolean;
}

const userTemplates = libraryDoc.getMap<UserTemplate>('templates');
export const templatesMap = userTemplates;

/** A saved template may hold at most this much (it is copied to every device with the notebooks). */
export const MAX_TEMPLATE_BYTES = 3 * 1024 * 1024;

// ---- Built-in templates, as ProseMirror JSON per box ----

const text = (t: string): JSONContent[] => (t ? [{ type: 'text', text: t }] : []);
const p = (t = ''): JSONContent => ({ type: 'paragraph', content: text(t) });
const h = (level: number, t: string): JSONContent => ({ type: 'heading', attrs: { level }, content: text(t) });
const list = (type: 'bulletList' | 'orderedList', n = 1): JSONContent => ({
  type,
  content: Array.from({ length: n }, () => ({ type: 'listItem', content: [p()] })),
});
const tasks = (n = 1): JSONContent => ({
  type: 'taskList',
  content: Array.from({ length: n }, () => ({ type: 'taskItem', attrs: { checked: false }, content: [p()] })),
});

interface BoxSpec {
  x: number;
  y: number;
  w: number;
  content: JSONContent[];
}

interface BuiltIn {
  id: string;
  name: string;
  title: (d: Date) => string;
  boxes: () => BoxSpec[];
}

const shortDate = (d: Date) => d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const longDate = (d: Date) => d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

const BUILT_INS: BuiltIn[] = [
  {
    id: 'meeting',
    name: 'Meeting notes',
    title: (d) => `Meeting – ${shortDate(d)}`,
    boxes: () => [
      {
        x: 40,
        y: 40,
        w: 560,
        content: [h(2, 'Attendees'), list('bulletList'), h(2, 'Agenda'), list('orderedList'), h(2, 'Notes'), p(), h(2, 'Action items'), tasks()],
      },
    ],
  },
  {
    id: 'daily',
    name: 'Daily log',
    title: (d) => longDate(d),
    boxes: () => [
      {
        x: 40,
        y: 40,
        w: 560,
        content: [h(2, 'Top three today'), tasks(3), h(2, 'Notes'), p(), h(2, 'Done'), list('bulletList'), h(2, 'For tomorrow'), tasks()],
      },
    ],
  },
  {
    id: 'todo',
    name: 'To-do list',
    title: () => 'To-do list',
    boxes: () => [{ x: 40, y: 40, w: 520, content: [h(2, 'Today'), tasks(), h(2, 'This week'), tasks(), h(2, 'Later'), tasks()] }],
  },
  {
    id: 'project',
    name: 'Project plan',
    title: () => 'Project plan',
    boxes: () => [
      {
        x: 40,
        y: 40,
        w: 600,
        content: [
          h(2, 'Goal'),
          p(),
          h(2, 'Milestones'),
          tasks(3),
          h(2, 'People'),
          list('bulletList'),
          h(2, 'Risks and open questions'),
          list('bulletList'),
          h(2, 'Notes'),
          p(),
        ],
      },
    ],
  },
  {
    id: 'cornell',
    name: 'Cornell notes',
    title: (d) => `Notes – ${shortDate(d)}`,
    boxes: () => [
      { x: 40, y: 40, w: 220, content: [h(3, 'Questions and key words'), p()] },
      { x: 290, y: 40, w: 500, content: [h(3, 'Notes'), p()] },
      { x: 40, y: 460, w: 750, content: [h(3, 'Summary'), p()] },
    ],
  },
];

let schema: ReturnType<typeof getSchema> | null = null;
export function editorSchema() {
  if (!schema) schema = getSchema(editorExtensions(new Y.Doc().getXmlFragment('schema')));
  return schema;
}

/** Fills a text box's fragment with editor content (TipTap JSON nodes). */
export function fillFragment(doc: Y.Doc, blockId: string, content: JSONContent[]): void {
  prosemirrorJSONToYXmlFragment(editorSchema(), { type: 'doc', content }, blockFragment(doc, blockId));
}

/** A page doc holding a built-in template's boxes. */
function builtInDoc(t: BuiltIn): Y.Doc {
  const doc = new Y.Doc();
  doc.transact(() => {
    for (const box of t.boxes()) {
      const id = nanoid(10);
      const block: Block = { id, type: 'text', x: box.x, y: box.y, w: box.w };
      prosemirrorJSONToYXmlFragment(editorSchema(), { type: 'doc', content: box.content }, blockFragment(doc, id));
      pageBlocks(doc).set(id, block);
    }
  });
  return doc;
}

function toB64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromB64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** Built-in templates first, then the user's own, by name. */
export function templateChoices(): TemplateChoice[] {
  const own = [...userTemplates.values()].sort((a, b) => a.name.localeCompare(b.name));
  return [...BUILT_INS.map((t) => ({ id: t.id, name: t.name, builtIn: true })), ...own.map((t) => ({ id: t.id, name: t.name, builtIn: false }))];
}

/** A new page in the section (after `after`, when given) made from a template. */
export async function createFromTemplate(sectionId: string, templateId: string, after?: string): Promise<NodeData | null> {
  if (findNode(sectionId)?.lock) return null;
  const builtIn = BUILT_INS.find((t) => t.id === templateId);
  const own = builtIn ? undefined : userTemplates.get(templateId);
  if (!builtIn && !own) return null;
  const source = builtIn ? builtInDoc(builtIn) : new Y.Doc();
  if (own) Y.applyUpdate(source, fromB64(own.data));
  const page = createNode('page', sectionId, builtIn ? builtIn.title(new Date()) : own!.name, after);
  const handle = openPage(page.id);
  try {
    await handle.ready;
    // Copied, not shared: the new page's content is its own.
    restoreInto(handle.doc, source);
    indexPage(page.id, handle.doc, false);
  } finally {
    closePage(page.id);
    source.destroy();
  }
  return page;
}

/** Saves a copy of the page as a template. Returns an error message, or null. */
export async function saveAsTemplate(pageId: string, name: string): Promise<string | null> {
  if (inLockedSection(pageId)) return 'Locked pages cannot be saved as templates.';
  const handle = openPage(pageId);
  try {
    await handle.ready;
    if (handle.sync) await handle.sync.synced(10_000);
    // Only what the page shows: a copy drops deleted text and old file data.
    const copy = new Y.Doc();
    restoreInto(copy, handle.doc);
    const bytes = Y.encodeStateAsUpdate(copy);
    copy.destroy();
    if (bytes.length > MAX_TEMPLATE_BYTES) {
      return `This page is too large for a template (${(bytes.length / 1024 / 1024).toFixed(1)} MB; at most ${MAX_TEMPLATE_BYTES / 1024 / 1024} MB). Large pictures and files make pages large.`;
    }
    const id = nanoid(10);
    userTemplates.set(id, { id, name, created: Date.now(), data: toB64(bytes) });
    return null;
  } finally {
    closePage(pageId);
  }
}

export function deleteTemplate(id: string): void {
  userTemplates.delete(id);
}
