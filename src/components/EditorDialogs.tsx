import { useEffect, useMemo, useRef, useState } from 'react';
import katex from 'katex';
import type { Editor } from '@tiptap/react';
import { editorDialogStore, openEditorDialog } from '../store/hooks';
import { dueLabel, inDays, nextMonday } from '../editor/due';
import { LinkDialog } from './LinkDialog';
import { DIAGRAM_SAMPLE, renderDiagram } from '../editor/diagram';

/** Shows whichever dialog a text box asked for (link, equation, due date). */
export function EditorDialogHost() {
  const d = editorDialogStore.use();
  if (!d || d.editor.isDestroyed) return null;
  const close = () => openEditorDialog(null);
  if (d.type === 'link') return <LinkDialog editor={d.editor} onClose={close} />;
  if (d.type === 'math') return <MathDialog key={d.pos ?? 'new'} editor={d.editor} display={d.display} latex={d.latex} pos={d.pos} onClose={close} />;
  if (d.type === 'diagram') return <DiagramDialog key={d.pos ?? 'new'} editor={d.editor} code={d.code} pos={d.pos} onClose={close} />;
  return <DueDialog editor={d.editor} onClose={close} />;
}

const DIAGRAM_EXAMPLES: [string, string][] = [
  ['Flowchart', DIAGRAM_SAMPLE],
  ['Sequence', `sequenceDiagram
  Alice->>Bob: Can we meet on Friday?
  Bob-->>Alice: Yes, 10:00 works`],
  ['Timeline', `timeline
  title Project
  January : Plan
  March : Build
  June : Launch`],
  ['Mind map', `mindmap
  root((Topic))
    Idea one
    Idea two
      Detail`],
  ['Gantt', `gantt
  dateFormat YYYY-MM-DD
  Design :a1, 2026-01-05, 10d
  Build :after a1, 20d`],
  ['Pie', `pie title Time spent
  "Meetings" : 30
  "Writing" : 50
  "Email" : 20`],
];

/** Write or change a diagram (Mermaid text), with a live preview. */
function DiagramDialog(props: { editor: Editor; code?: string; pos?: number; onClose: () => void }) {
  const { editor, pos, onClose } = props;
  const editing = pos !== undefined;
  const posRef = useRef(pos);
  const [code, setCode] = useState(props.code ?? DIAGRAM_SAMPLE);
  const [preview, setPreview] = useState<{ svg?: string; error?: string }>({});

  useEffect(() => {
    posRef.current = pos;
    if (pos === undefined || editor.isDestroyed) return;
    const onTx = ({ transaction }: { transaction: { mapping: { map: (p: number) => number } } }) => {
      if (posRef.current !== undefined) posRef.current = transaction.mapping.map(posRef.current);
    };
    editor.on('transaction', onTx);
    return () => {
      editor.off('transaction', onTx);
    };
  }, [editor, pos]);

  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      renderDiagram(code)
        .then((svg) => live && setPreview({ svg }))
        .catch((e: Error) => live && setPreview({ error: String(e?.message ?? e).split(/\r?\n/)[0] }));
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [code]);

  const close = () => {
    onClose();
    if (!editor.isDestroyed) editor.commands.focus();
  };
  const save = () => {
    if (editor.isDestroyed) return onClose();
    const text = code.trim();
    const chain = editor.chain().focus();
    const p = posRef.current;
    if (editing && p !== undefined) {
      if (editor.state.doc.nodeAt(p)?.type.name === 'diagram') {
        if (!text) chain.setNodeSelection(p).deleteSelection().run();
        else chain.updateDiagram(text, p).run();
      }
    } else if (text) chain.insertDiagram(text).run();
    onClose();
  };

  return (
    <div className="dialog-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <form
        className="dialog diagram-dialog"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') close();
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            save();
          }
        }}
      >
        <h2>{editing ? 'Edit diagram' : 'Diagram'}</h2>
        <div className="math-examples">
          {DIAGRAM_EXAMPLES.map(([label, x]) => (
            <button type="button" key={label} onClick={() => setCode(x)}>
              {label}
            </button>
          ))}
          <a className="link-btn" href="https://mermaid.js.org/intro/syntax-reference.html" target="_blank" rel="noopener noreferrer">
            How to write diagrams
          </a>
        </div>
        <div className="diagram-edit">
          <textarea autoFocus spellCheck={false} rows={10} value={code} onChange={(e) => setCode(e.target.value)} aria-label="Diagram text" />
          <div className="diagram-preview">
            {preview.error ? (
              <div className="diagram-error">{preview.error}</div>
            ) : preview.svg ? (
              <div className="diagram" dangerouslySetInnerHTML={{ __html: preview.svg }} />
            ) : (
              <div className="muted">Drawing…</div>
            )}
          </div>
        </div>
        <div className="dialog-actions">
          {editing && (
            <button
              type="button"
              className="danger"
              onClick={() => {
                const p = posRef.current;
                if (!editor.isDestroyed && p !== undefined && editor.state.doc.nodeAt(p)?.type.name === 'diagram') {
                  editor.chain().focus().setNodeSelection(p).deleteSelection().run();
                }
                onClose();
              }}
            >
              Delete
            </button>
          )}
          <span className="muted small">Ctrl+Enter to {editing ? 'save' : 'insert'}</span>
          <span className="spacer" />
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="primary">
            {editing ? 'Save' : 'Insert'}
          </button>
        </div>
      </form>
    </div>
  );
}

const EXAMPLES = ['x^2 + y^2 = r^2', '\\frac{a}{b}', '\\sqrt{x}', '\\sum_{i=1}^{n} i', '\\int_0^1 f(x)\\,dx', '\\alpha \\beta \\pi'];

/** Insert or edit an equation (LaTeX, drawn by KaTeX), with a live preview. */
function MathDialog(props: { editor: Editor; display: boolean; latex?: string; pos?: number; onClose: () => void }) {
  const { editor, pos, onClose } = props;
  const editing = pos !== undefined;
  const posRef = useRef(pos);
  const [latex, setLatex] = useState(props.latex ?? '');
  const [display, setDisplay] = useState(props.display);

  useEffect(() => {
    posRef.current = pos;
    if (pos === undefined || editor.isDestroyed) return;
    const onTx = ({ transaction }: { transaction: { mapping: { map: (p: number) => number } } }) => {
      if (posRef.current !== undefined) posRef.current = transaction.mapping.map(posRef.current);
    };
    editor.on('transaction', onTx);
    return () => {
      editor.off('transaction', onTx);
    };
  }, [editor, pos]);

  const preview = useMemo(() => {
    if (!latex.trim()) return '';
    return katex.renderToString(latex, { displayMode: display, throwOnError: false });
  }, [latex, display]);

  const close = () => {
    onClose();
    if (!editor.isDestroyed) editor.commands.focus();
  };

  const save = () => {
    const tex = latex.trim();
    if (editor.isDestroyed) return onClose();
    const chain = editor.chain().focus();
    const p = posRef.current;
    const expectType = display ? 'blockMath' : 'inlineMath';
    if (editing && p !== undefined) {
      if (editor.state.doc.nodeAt(p)?.type.name === expectType) {
        if (!tex) chain.setNodeSelection(p).deleteSelection().run();
        else if (display) chain.updateBlockMath({ latex: tex, pos: p }).run();
        else chain.updateInlineMath({ latex: tex, pos: p }).run();
      }
    } else if (tex) {
      if (display) chain.insertBlockMath({ latex: tex }).run();
      else chain.insertInlineMath({ latex: tex }).run();
    }
    onClose();
  };

  return (
    <div className="dialog-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <form
        className="dialog math-dialog"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
        onKeyDown={(e) => e.key === 'Escape' && close()}
      >
        <h2>{editing ? 'Edit equation' : 'Equation'}</h2>
        <label>
          LaTeX
          <textarea
            autoFocus
            rows={3}
            value={latex}
            placeholder="e.g. E = mc^2"
            onChange={(e) => setLatex(e.target.value)}
            onKeyDown={(e) => {
              // Enter saves; Shift+Enter makes a new line.
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                save();
              }
            }}
          />
        </label>
        <div className="math-examples">
          {EXAMPLES.map((x) => (
            <button type="button" key={x} onClick={() => setLatex((l) => (l ? `${l} ${x}` : x))}>
              {x}
            </button>
          ))}
        </div>
        <div className={`math-preview ${preview ? '' : 'muted'}`} dangerouslySetInnerHTML={{ __html: preview || 'The preview appears here.' }} />
        {!editing && (
          <label className="check">
            <input type="checkbox" checked={display} onChange={(e) => setDisplay(e.target.checked)} /> On its own line, centred
          </label>
        )}
        <div className="dialog-actions">
          {editing && (
            <button
              type="button"
              className="danger"
              onClick={() => {
                const p = posRef.current;
                const expectType = display ? 'blockMath' : 'inlineMath';
                if (!editor.isDestroyed && p !== undefined && editor.state.doc.nodeAt(p)?.type.name === expectType) {
                  editor.chain().focus().setNodeSelection(p).deleteSelection().run();
                }
                onClose();
              }}
            >
              Delete
            </button>
          )}
          <span className="spacer" />
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="primary">
            {editing ? 'Save' : 'Insert'}
          </button>
        </div>
      </form>
    </div>
  );
}

/** Set or clear the due date of the to-do item(s) at the cursor. */
function DueDialog({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const current: string = editor.getAttributes('taskItem').due ?? '';
  const [date, setDate] = useState(current || inDays(0));

  const apply = (due: string | null) => {
    if (!editor.isDestroyed) {
      const chain = editor.chain().focus();
      if (!editor.isActive('taskItem')) chain.toggleTaskList();
      chain.updateAttributes('taskItem', { due }).run();
    }
    onClose();
  };
  const close = () => {
    onClose();
    if (!editor.isDestroyed) editor.commands.focus();
  };
  const quick: [string, string][] = [
    ['Today', inDays(0)],
    ['Tomorrow', inDays(1)],
    ['Next Monday', nextMonday()],
    ['In a week', inDays(7)],
  ];

  return (
    <div className="dialog-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <form
        className="dialog due-dialog"
        onSubmit={(e) => {
          e.preventDefault();
          apply(date || null);
        }}
        onKeyDown={(e) => e.key === 'Escape' && close()}
      >
        <h2>Due date</h2>
        <p className="muted">Due to-dos are listed under 📅 Due in Tagged, and the Tagged button counts the ones due today or overdue.</p>
        <div className="due-quick">
          {quick.map(([label, d]) => (
            <button type="button" key={label} className={d === current ? 'on' : ''} onClick={() => apply(d)}>
              {label}
              <span className="r-path">{dueLabel(d) === label ? '' : dueLabel(d)}</span>
            </button>
          ))}
        </div>
        <label>
          Or pick a date
          <input type="date" autoFocus value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <div className="dialog-actions">
          {current && (
            <button type="button" className="danger" onClick={() => apply(null)}>
              Remove due date
            </button>
          )}
          <span className="spacer" />
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="primary">
            OK
          </button>
        </div>
      </form>
    </div>
  );
}
