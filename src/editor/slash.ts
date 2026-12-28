import type { Editor, Range } from '@tiptap/core';
import { openEditorDialog, pickFiles } from '../store/hooks';
import { formatDate, formatTime, NOTE_TAGS } from './tags';

/** One entry of the "/" menu: `run` replaces the typed "/query" with the block or action. */
export interface SlashItem {
  label: string;
  icon: string;
  hint?: string;
  /** Extra words the filter matches, besides the label. */
  keywords?: string;
  run: (editor: Editor, range: Range) => void;
}

/** Deletes the typed "/query", then runs the command. */
const block =
  (f: (c: ReturnType<Editor['chain']>) => ReturnType<Editor['chain']>) =>
  (editor: Editor, range: Range) => {
    f(editor.chain().focus().deleteRange(range)).run();
  };

/** Deletes the typed "/query", then runs an action that needs the editor (dialogs, file pickers). */
const action = (f: (editor: Editor) => void) => (editor: Editor, range: Range) => {
  editor.chain().focus().deleteRange(range).run();
  f(editor);
};

export const SLASH_ITEMS: SlashItem[] = [
  { label: 'Text', icon: '¶', keywords: 'paragraph plain normal', run: block((c) => c.setParagraph()) },
  { label: 'Heading 1', icon: 'H1', hint: '# ', keywords: 'title h1', run: block((c) => c.setHeading({ level: 1 })) },
  { label: 'Heading 2', icon: 'H2', hint: '## ', keywords: 'subtitle h2', run: block((c) => c.setHeading({ level: 2 })) },
  { label: 'Heading 3', icon: 'H3', hint: '### ', keywords: 'h3', run: block((c) => c.setHeading({ level: 3 })) },
  { label: 'Bullet list', icon: '•', hint: '- ', keywords: 'unordered ul', run: block((c) => c.toggleBulletList()) },
  { label: 'Numbered list', icon: '1.', hint: '1. ', keywords: 'ordered ol', run: block((c) => c.toggleOrderedList()) },
  { label: 'Dash list', icon: '–', keywords: 'bullet unordered ul hyphen', run: block((c) => c.setListStyle('bulletList', 'dash')) },
  { label: 'Arrow list', icon: '➢', keywords: 'bullet unordered ul', run: block((c) => c.setListStyle('bulletList', 'arrow')) },
  { label: 'Tick list', icon: '✓', keywords: 'bullet unordered ul check', run: block((c) => c.setListStyle('bulletList', 'check')) },
  { label: 'Lettered list', icon: 'a.', keywords: 'ordered ol alpha abc', run: block((c) => c.setListStyle('orderedList', 'lower-alpha')) },
  { label: 'Roman numeral list', icon: 'i.', keywords: 'ordered ol roman', run: block((c) => c.setListStyle('orderedList', 'lower-roman')) },
  { label: 'To-do list', icon: '☑', hint: '[] ', keywords: 'task checkbox todo', run: block((c) => c.toggleTaskList()) },
  {
    label: 'Due date',
    icon: '📅',
    keywords: 'reminder deadline todo task',
    run: action((e) => {
      if (!e.isActive('taskItem')) e.chain().focus().toggleTaskList().run();
      openEditorDialog({ type: 'due', editor: e });
    }),
  },
  { label: 'Toggle', icon: '▸', keywords: 'collapse expand details fold hide accordion', run: block((c) => c.setDetails()) },
  {
    label: 'Diagram',
    icon: '⧉',
    keywords: 'mermaid flowchart chart graph sequence gantt timeline mindmap',
    run: action((e) => openEditorDialog({ type: 'diagram', editor: e })),
  },
  { label: 'PDF printout', icon: '📄', keywords: 'pdf import slides handout annotate', run: action(() => pickFiles('pdf')) },
  { label: 'Quote', icon: '❝', hint: '> ', keywords: 'blockquote', run: block((c) => c.toggleBlockquote()) },
  { label: 'Code block', icon: '</>', hint: '```', keywords: 'pre monospace', run: block((c) => c.toggleCodeBlock()) },
  { label: 'Table', icon: '▦', keywords: 'grid', run: block((c) => c.insertTable({ rows: 3, cols: 3, withHeaderRow: false })) },
  { label: 'Horizontal line', icon: '―', hint: '---', keywords: 'divider rule hr separator', run: block((c) => c.setHorizontalRule()) },
  { label: 'Equation', icon: '∑', hint: '$$x$$', keywords: 'math latex formula inline', run: action((e) => openEditorDialog({ type: 'math', editor: e, display: false })) },
  {
    label: 'Equation block',
    icon: '∫',
    hint: '$$$x$$$',
    keywords: 'math latex formula display',
    run: action((e) => openEditorDialog({ type: 'math', editor: e, display: true })),
  },
  { label: 'Picture', icon: '🖼', keywords: 'image photo', run: action(() => pickFiles('images')) },
  { label: 'File', icon: '📎', keywords: 'attachment attach pdf document upload', run: action(() => pickFiles('files')) },
  { label: 'Link', icon: '🔗', hint: 'Ctrl+K', keywords: 'url web', run: action((e) => openEditorDialog({ type: 'link', editor: e })) },
  {
    label: 'Link to page',
    icon: '📄',
    hint: '[[',
    keywords: 'page internal wiki',
    run: block((c) => c.insertContent('[[')),
  },
  { label: 'Date', icon: '📆', hint: 'Alt+Shift+D', keywords: 'today', run: block((c) => c.insertContent(formatDate())) },
  { label: 'Time', icon: '🕒', hint: 'Alt+Shift+T', keywords: 'now clock', run: block((c) => c.insertContent(formatTime())) },
  { label: 'Date and time', icon: '📆', hint: 'Alt+Shift+F', keywords: 'now timestamp', run: block((c) => c.insertContent(`${formatDate()} ${formatTime()}`)) },
  ...NOTE_TAGS.map(
    (t): SlashItem => ({
      label: `Tag: ${t.label}`,
      icon: t.icon,
      hint: `Ctrl+${t.key}`,
      keywords: 'tag',
      run: block((c) => c.toggleNoteTag(t.id)),
    }),
  ),
];
