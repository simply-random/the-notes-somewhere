import { Extension, type AnyExtension, type Editor } from '@tiptap/core';
import type * as Y from 'yjs';
import StarterKit from '@tiptap/starter-kit';
import Collaboration from '@tiptap/extension-collaboration';
import { TaskList } from '@tiptap/extension-task-list';
import { TaskItem } from '@tiptap/extension-task-item';
import { Placeholder } from '@tiptap/extension-placeholder';
import { Highlight } from '@tiptap/extension-highlight';
import { Color, TextStyle } from '@tiptap/extension-text-style';
import { TableKit } from '@tiptap/extension-table';
import { BlockMath, InlineMath } from '@tiptap/extension-mathematics';
import { openEditorDialog } from '../store/hooks';
import { InsertDateTime, NoteTags } from './tags';
import { PageLinkSuggest, SlashCommands, pageLinkHref } from './suggest';
import { dueLabel, dueState } from './due';
import { ListStyles } from './lists';
import { Details, DetailsContent, DetailsSummary } from '@tiptap/extension-details';
import { CollaborationCaret } from '@tiptap/extension-collaboration-caret';
import { FoldHeadings } from './fold';
import { Diagram } from './diagram';
import { EnhancedCodeBlock } from './codeblock';
import type { Awareness, PresenceUser } from '../store/presence';

export { BULLET_STYLES, NUMBER_STYLES } from './lists';
export { NOTE_TAGS, TODO_TAG, tagInfo, formatDate, formatTime, NoteTags } from './tags';

/** A due date on a to-do item (YYYY-MM-DD), shown as a chip after the item. */
const TaskDue = Extension.create({
  name: 'taskDue',
  addGlobalAttributes() {
    return [
      {
        types: ['taskItem'],
        attributes: {
          due: {
            default: null,
            parseHTML: (el) => el.getAttribute('data-due'),
            renderHTML: (attrs) =>
              attrs.due
                ? { 'data-due': attrs.due, 'data-due-label': `📅 ${dueLabel(attrs.due)}`, 'data-due-state': dueState(attrs.due) }
                : {},
          },
        },
      },
    ];
  },
});

export interface EditorOptions {
  /** The page's awareness: the text cursors of other devices on the page are shown, and this one's is sent to them. */
  awareness?: Awareness | null;
  user?: PresenceUser | null;
}

export function editorExtensions(fragment: Y.XmlFragment, opts: EditorOptions = {}): AnyExtension[] {
  // The math node views report clicks without the editor; this extension remembers it.
  let editor: Editor | null = null;
  const EditorRef = Extension.create({
    name: 'editorRef',
    onCreate() {
      editor = this.editor;
    },
  });
  const editMath = (display: boolean) => (node: { attrs: Record<string, unknown> }, pos: number) => {
    if (editor && editor.isEditable) openEditorDialog({ type: 'math', editor, display, latex: String(node.attrs.latex ?? ''), pos });
  };
  return [
    EditorRef,
    StarterKit.configure({
      undoRedo: false,
      codeBlock: false,
      // Links are opened by the page (page links stay in the app), not by the editor.
      link: { openOnClick: false, autolink: true, defaultProtocol: 'https' },
    }),
    EnhancedCodeBlock.configure({ enableTabIndentation: true }),
    Collaboration.configure({ fragment }),
    TaskList,
    TaskItem.configure({ nested: true }),
    Placeholder.configure({ placeholder: 'Type here, or / for commands' }),
    Highlight.configure({ multicolor: true }),
    TextStyle,
    Color,
    TableKit.configure({ table: { resizable: false } }),
    NoteTags,
    InsertDateTime,
    TaskDue,
    ListStyles,
    // Configured one by one: the Mathematics bundle gives both the same KaTeX options, and block
    // equations need displayMode (centred, full size).
    InlineMath.configure({ katexOptions: { throwOnError: false }, onClick: editMath(false) }),
    BlockMath.configure({ katexOptions: { throwOnError: false, displayMode: true }, onClick: editMath(true) }),
    SlashCommands,
    PageLinkSuggest,
    // Toggles: a line with a ▸ that shows or hides what is under it (open or closed is saved).
    Details.configure({ persist: true, HTMLAttributes: { class: 'toggle' } }),
    DetailsSummary,
    DetailsContent,
    FoldHeadings,
    Diagram,
    ...(opts.awareness && opts.user
      ? [
          CollaborationCaret.configure({
            provider: { awareness: opts.awareness },
            user: { name: opts.user.name, color: opts.user.color, username: opts.user.username },
          }),
        ]
      : []),
  ];
}

/** Page links point at `#page/<id>` of this app. Returns the page id, or null for any other link. */
export function pageIdFromHref(href: string): string | null {
  try {
    const u = new URL(href, location.href);
    if (u.origin !== location.origin) return null;
    const m = /^#page\/([A-Za-z0-9_-]+)$/.exec(u.hash);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

export const pageHref = pageLinkHref;
export const pageUrl = (id: string) => `${location.origin}${location.pathname}#page/${id}`;
