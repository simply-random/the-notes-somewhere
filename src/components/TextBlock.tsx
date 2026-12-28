import { useEffect, useMemo, useRef } from 'react';
import type * as Y from 'yjs';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import { blockFragment } from '../store/docs';
import { editorExtensions } from '../editor/extensions';
import { clearActiveEditor, setActiveEditor } from '../store/hooks';
import type { Awareness, PresenceUser } from '../store/presence';

interface Props {
  doc: Y.Doc;
  blockId: string;
  autoFocus?: boolean;
  /** Shown but not editable (an earlier version of the page). */
  readOnly?: boolean;
  /** Called when the box loses focus while empty: an empty box is removed. */
  onEmptyBlur?: () => void;
  /** Run once on the new editor (e.g. insert a table into a box made for it). */
  onCreate?: (editor: Editor) => void;
  /** The page's awareness, to show the text cursors of others on the page. */
  awareness?: Awareness | null;
  user?: PresenceUser | null;
}

/**
 * Only a box holding one blank paragraph counts as empty. (editor.isEmpty is also true for a box with
 * an empty table or a horizontal line, which must stay.)
 */
function isBlank(editor: Editor): boolean {
  const doc = editor.state.doc;
  const first = doc.firstChild;
  return doc.childCount === 1 && !!first && first.type.name === 'paragraph' && first.content.size === 0 && !first.attrs.tag;
}

/** A rich-text box whose content lives in the page doc's `b:<id>` fragment (undo comes from Yjs). */
export function TextBlock({ doc, blockId, autoFocus = false, readOnly = false, onEmptyBlur, onCreate, awareness, user }: Props) {
  const fragment = useMemo(() => blockFragment(doc, blockId), [doc, blockId]);
  const onEmptyBlurRef = useRef(onEmptyBlur);
  const onCreateRef = useRef(onCreate);
  useEffect(() => {
    onEmptyBlurRef.current = onEmptyBlur;
    onCreateRef.current = onCreate;
  });

  const editor = useEditor(
    {
      extensions: editorExtensions(fragment, { awareness, user }),
      editable: !readOnly,
      autofocus: autoFocus ? 'end' : false,
      onCreate: ({ editor }) => {
        // After the collaboration plugin has loaded the fragment.
        setTimeout(() => {
          if (!editor.isDestroyed) onCreateRef.current?.(editor);
        }, 0);
      },
      onFocus: ({ editor }) => {
        if (!readOnly) setActiveEditor(editor);
      },
      onBlur: ({ editor }) => {
        if (readOnly) return;
        clearActiveEditor(editor);
        // Checked after the blur settles: skips editors being destroyed (page switch, StrictMode remount).
        // Focus moving into a dialog or menu keeps the box: the dialog/menu writes into it.
        setTimeout(() => {
          if (document.activeElement?.closest('.dialog, .menu, .drop-panel')) return;
          if (!editor.isDestroyed && !editor.isFocused && isBlank(editor)) onEmptyBlurRef.current?.();
        }, 0);
      },
    },
    // A new editor when the box becomes read-only or editable.
    [fragment, readOnly, awareness],
  );

  useEffect(() => () => {
    if (!readOnly) clearActiveEditor(editor);
  }, [readOnly, editor]);

  return <EditorContent editor={editor} className="text-block" />;
}
