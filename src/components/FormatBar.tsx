import type { ReactNode } from 'react';
import type { Editor } from '@tiptap/react';
import { Bold, Highlighter, Italic, List, ListOrdered, ListTodo, RemoveFormatting, Underline } from 'lucide-react';

const K = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';

/** The row of formatting buttons at the top of a text box's right-click menu. */
export function FormatBar({ ed }: { ed: Editor }) {
  const btn = (title: string, icon: ReactNode, active: boolean, run: () => void) => (
    <button
      key={title}
      title={title}
      className={active ? 'on' : ''}
      onMouseDown={(e) => e.preventDefault()}
      onClick={run}
    >
      {icon}
    </button>
  );
  const c = () => ed.chain().focus();
  return (
    <>
      {btn(`Bold (${K}B)`, <Bold />, ed.isActive('bold'), () => c().toggleBold().run())}
      {btn(`Italic (${K}I)`, <Italic />, ed.isActive('italic'), () => c().toggleItalic().run())}
      {btn(`Underline (${K}U)`, <Underline />, ed.isActive('underline'), () => c().toggleUnderline().run())}
      {btn('Highlight', <Highlighter />, ed.isActive('highlight'), () => c().toggleHighlight({ color: '#fff176' }).run())}
      <span className="menu-bar-sep" />
      {btn('Bullets', <List />, ed.isActive('bulletList'), () => c().toggleBulletList().run())}
      {btn('Numbering', <ListOrdered />, ed.isActive('orderedList'), () => c().toggleOrderedList().run())}
      {btn(`To-do (${K}1)`, <ListTodo />, ed.isActive('taskList'), () => c().toggleTaskList().run())}
      <span className="menu-bar-sep" />
      {btn('Clear formatting', <RemoveFormatting />, false, () => c().unsetAllMarks().run())}
    </>
  );
}
