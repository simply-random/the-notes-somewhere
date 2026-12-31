import { LOCAL_ONLY } from '../store/mode';
import { useEffect, useId, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import type { Editor } from '@tiptap/react';
import { findNode, useNodes, type PaperStyle } from '../store/docs';
import { dailyTemplate, getNode, isPinned, livePages, setDailyTemplate, pathOf, pinnedPages, recentPages } from '../store/library';
import { templateChoices, templatesMap } from '../store/templates';
import { hasFilters, parseQuery, runSearch, saveSearch, searchAskStore } from '../store/searches';
import { exportBackup } from '../store/backup';
import { isLocked, isUnlocked, lockNow } from '../store/lock';
import { setTheme } from '../store/theme';
import {
  openBin,
  openEditorDialog,
  openGraph,
  openHistory,
  pageCommandStore,
  pickFiles,
  printPages,
  runPageCommand,
  NO_INK,
  deleteInkStore,
  inkSelStore,
  inkToTextStore,
  selectionSize,
  setTool,
  toolStore,
  useActiveEditor,
  useYObserve,
  type ToolMode,
} from '../store/hooks';
import { BULLET_STYLES, NOTE_TAGS, NUMBER_STYLES, TODO_TAG, formatDate, formatTime } from '../editor/extensions';
import type { ListStyle } from '../editor/lists';
import { dueLabel, dueState } from '../editor/due';
import { SyncControl } from './SyncControl';
import { PenPath, PencilFilter, type Drawn } from './InkLayer';
import { PEN_STYLES, strokePath } from '../store/ink';
import type { PenStyle } from '../store/docs';
import { EditorDialogHost } from './EditorDialogs';
import {
  Baseline,
  Bold,
  CalendarClock,
  CalendarDays,
  ChevronDown,
  Clock,
  Code,
  Eraser,
  Heading1,
  Heading2,
  Highlighter,
  Image,
  Italic,
  LassoSelect,
  Link2,
  List,
  ListOrdered,
  ListTodo,
  Menu as MenuIcon,
  Minus,
  Paperclip,
  PenLine,
  Plus,
  Search,
  Sigma,
  SquareCheck,
  Strikethrough,
  Table,
  Tag,
  TextCursor,
  Trash2,
  TextQuote,
  Type,
  Underline,
  FileText,
  Workflow,
  ListCollapse,
} from 'lucide-react';

interface Fmt {
  label: ReactNode;
  title: string;
  active: (e: Editor) => boolean;
  run: (e: Editor) => void;
  className?: string;
}

const TEXT: Fmt[] = [
  { label: <Bold />, title: 'Bold (Ctrl+B)', active: (e) => e.isActive('bold'), run: (e) => e.chain().focus().toggleBold().run() },
  { label: <Italic />, title: 'Italic (Ctrl+I)', active: (e) => e.isActive('italic'), run: (e) => e.chain().focus().toggleItalic().run() },
  { label: <Underline />, title: 'Underline (Ctrl+U)', active: (e) => e.isActive('underline'), run: (e) => e.chain().focus().toggleUnderline().run() },
  { label: <Strikethrough />, title: 'Strikethrough', active: (e) => e.isActive('strike'), run: (e) => e.chain().focus().toggleStrike().run() },
];

const PARA: Fmt[] = [
  { label: <Heading1 />, title: 'Heading 1', active: (e) => e.isActive('heading', { level: 1 }), run: (e) => e.chain().focus().toggleHeading({ level: 1 }).run() },
  { label: <Heading2 />, title: 'Heading 2', active: (e) => e.isActive('heading', { level: 2 }), run: (e) => e.chain().focus().toggleHeading({ level: 2 }).run() },
];

const LISTS: { type: 'bulletList' | 'orderedList'; title: string; label: ReactNode; styles: ListStyle[] }[] = [
  { type: 'bulletList', title: 'Bullet list', label: <List />, styles: BULLET_STYLES },
  { type: 'orderedList', title: 'Numbered list', label: <ListOrdered />, styles: NUMBER_STYLES },
];

const BLOCKS: Fmt[] = [
  { label: <ListTodo />, title: 'To-do list (Ctrl+1)', active: (e) => e.isActive('taskList'), run: (e) => e.chain().focus().toggleTaskList().run() },
  { label: <TextQuote />, title: 'Quote', active: (e) => e.isActive('blockquote'), run: (e) => e.chain().focus().toggleBlockquote().run() },
  { label: <Code />, title: 'Code block', active: (e) => e.isActive('codeBlock'), run: (e) => e.chain().focus().toggleCodeBlock().run() },
];

const HIGHLIGHTS = ['#fff176', '#b9f6a8', '#a8dcff', '#ffc2e2', '#ffcf8a'];
const FONT_COLORS = ['#d4553f', '#d9822b', '#3fa36b', '#4a63c9', '#7b61c9', '#7a7a86'];
// The first six of each are in the ribbon; the rest are under ▾ with a picker for any colour.
const PEN_COLORS = ['var(--text)', '#d4553f', '#4a63c9', '#3fa36b', '#d9822b', '#7b61c9', '#7a7a86', '#e0457b', '#e0a800', '#1f9e9e', '#8a5a3c', '#ffffff'];
const HL_COLORS = ['#ffd400', '#5be35b', '#41c8ff', '#ff6bd6', '#ff9f1a', '#b388ff', '#ff5c5c', '#c6ff4a'];
const INLINE_COLORS = 6;
const PEN_SIZES = [1, 2, 3, 5, 8, 12];
const HL_SIZES = [8, 12, 16, 24, 32];

/** A wavy sample line with changing pressure, to preview each pen style. */
const SAMPLE_PTS = Array.from({ length: 31 }, (_, i) => {
  const x = 4 + i * 2;
  return [x, 12 + 6 * Math.sin(i / 4.5), 0.3 + 0.5 * Math.abs(Math.sin(i / 9))];
}).flat();

function PenSample({ style, color, size }: { style: PenStyle; color: string; size: number }) {
  const filterId = useId();
  const s: Drawn = { tool: 'pen', style, color, size: Math.min(Math.max(size, 2), 5), sim: false, pts: SAMPLE_PTS };
  return (
    <svg className="pen-sample" width="56" height="20" viewBox="0 0 68 24">
      <PencilFilter filterId={filterId} />
      <PenPath s={s} d={strokePath(s, true)} filterId={filterId} />
    </svg>
  );
}

/** Re-renders on every editor transaction, so active states follow the cursor. */
function useEditorState(): Editor | null {
  const editor = useActiveEditor();
  const [, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    if (!editor) return;
    editor.on('transaction', bump);
    return () => {
      editor.off('transaction', bump);
    };
  }, [editor]);
  return editor;
}

/** A toolbar button that keeps the editor focused (mousedown is cancelled). */
function Btn(props: { title: string; onClick: () => void; on?: boolean; disabled?: boolean; className?: string; children: ReactNode }) {
  return (
    <button
      title={props.title}
      className={`${props.className ?? ''} ${props.on ? 'on' : ''}`}
      disabled={props.disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  );
}

/** A toolbar button with a small panel under it; closes on an outside click or a pick. */
function Drop({
  label,
  title,
  disabled,
  className,
  children,
}: {
  label: ReactNode;
  title: string;
  disabled?: boolean;
  className?: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: 0, top: 0 });
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', down, true);
    return () => window.removeEventListener('pointerdown', down, true);
  }, [open]);
  return (
    <div className={`drop ${className ?? ''}`} ref={ref}>
      <Btn
        title={title}
        disabled={disabled}
        on={open}
        onClick={() => {
          // Fixed position: the ribbon scrolls sideways on phones and would clip an absolute panel.
          const r = ref.current!.getBoundingClientRect();
          setPos({ left: Math.max(4, Math.min(r.left, window.innerWidth - 240)), top: r.bottom + 4 });
          setOpen((o) => !o);
        }}
      >
        {label}
        <ChevronDown className="caret" />
      </Btn>
      {open && (
        <div className="drop-panel" style={pos} onMouseDown={(e) => e.preventDefault()}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

/** An icon with a colour bar under it (highlight and font colour). */
function BarIcon({ icon, color }: { icon: ReactNode; color: string }) {
  return (
    <span className="bar-icon">
      {icon}
      <i style={{ background: color }} />
    </span>
  );
}

/** `hideFrom`: on narrow screens, swatches from this index on are hidden (they are also under More colours). */
function Swatches({ colors, current, onPick, hideFrom }: { colors: string[]; current?: string; onPick: (c: string) => void; hideFrom?: number }) {
  return (
    <div className="swatches">
      {colors.map((c, i) => (
        <button
          key={c}
          className={`sw ${current === c ? 'on' : ''} ${hideFrom !== undefined && i >= hideFrom ? 'extra' : ''}`}
          style={{ background: c }}
          title={c.startsWith('var') ? 'Black / white' : c}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onPick(c)}
        />
      ))}
    </div>
  );
}

function HomeTab({ editor, onLink }: { editor: Editor | null; onLink: () => void }) {
  const fmt = (f: Fmt) => (
    <Btn key={f.title} title={f.title} className={f.className} on={!!editor && f.active(editor)} disabled={!editor} onClick={() => editor && f.run(editor)}>
      {f.label}
    </Btn>
  );
  const tagAttr: string | undefined = editor?.getAttributes('paragraph').tag ?? editor?.getAttributes('heading').tag;
  const run = (f: (e: Editor) => void, close: () => void) => {
    if (editor) f(editor);
    close();
  };
  return (
    <>
      {TEXT.map(fmt)}
      <Drop title="Highlight text" disabled={!editor} label={<BarIcon icon={<Highlighter />} color={editor?.getAttributes('highlight').color ?? '#fff176'} />}>
        {(close) => (
          <>
            <Swatches
              colors={HIGHLIGHTS}
              current={editor?.getAttributes('highlight').color}
              onPick={(color) => run((e) => e.chain().focus().toggleHighlight({ color }).run(), close)}
            />
            <button className="drop-item" onClick={() => run((e) => e.chain().focus().unsetHighlight().run(), close)}>
              No highlight
            </button>
          </>
        )}
      </Drop>
      <Drop
        title="Font colour"
        disabled={!editor}
        label={
          <BarIcon icon={<Baseline />} color={editor?.getAttributes('textStyle').color ?? 'currentColor'} />
        }
      >
        {(close) => (
          <>
            <Swatches
              colors={FONT_COLORS}
              current={editor?.getAttributes('textStyle').color}
              onPick={(c) => run((e) => e.chain().focus().setColor(c).run(), close)}
            />
            <button className="drop-item" onClick={() => run((e) => e.chain().focus().unsetColor().run(), close)}>
              Automatic
            </button>
          </>
        )}
      </Drop>
      <span className="sep" />
      {PARA.map(fmt)}
      {LISTS.map((l) => {
        const active = !!editor?.isActive(l.type);
        const current: string | undefined = active ? editor?.getAttributes(l.type).listStyle : undefined;
        return (
          <span key={l.type} className="split">
            {fmt({ label: l.label, title: l.title, active: (e) => e.isActive(l.type), run: (e) => e.chain().focus()[l.type === 'bulletList' ? 'toggleBulletList' : 'toggleOrderedList']().run() })}
            <Drop title={`${l.title} styles`} disabled={!editor} className="split-drop" label={null}>
              {(close) =>
                l.styles.map((st) => (
                  <button
                    key={st.id}
                    className={`drop-item ${current === st.id ? 'on' : ''}`}
                    onClick={() => run((e) => e.chain().focus().setListStyle(l.type, st.id).run(), close)}
                  >
                    <span className="list-sample">{st.sample}</span> {st.label}
                  </button>
                ))
              }
            </Drop>
          </span>
        );
      })}
      {BLOCKS.map(fmt)}
      <span className="sep" />
      <Drop title="Tag the paragraph (Ctrl+2 … Ctrl+6)" disabled={!editor} label={tagAttr ? <span className={`tag-icon ${tagAttr}`}>{NOTE_TAGS.find((t) => t.id === tagAttr)?.icon}</span> : <Tag />}>
        {(close) => (
          <>
            <button className="drop-item" onClick={() => run((e) => e.chain().focus().toggleTaskList().run(), close)}>
              <span className="tag-icon todo">{TODO_TAG.icon}</span> {TODO_TAG.label} <kbd>Ctrl+1</kbd>
            </button>
            {NOTE_TAGS.map((t) => (
              <button
                key={t.id}
                className={`drop-item ${tagAttr === t.id ? 'on' : ''}`}
                onClick={() => run((e) => e.chain().focus().toggleNoteTag(t.id).run(), close)}
              >
                <span className={`tag-icon ${t.id}`}>{t.icon}</span> {t.label} <kbd>Ctrl+{t.key}</kbd>
              </button>
            ))}
            <button className="drop-item" onClick={() => run((e) => e.chain().focus().clearNoteTags().run(), close)}>
              Remove tag <kbd>Ctrl+0</kbd>
            </button>
          </>
        )}
      </Drop>
      <Btn
        title={dueTitle(editor)}
        on={!!editor?.getAttributes('taskItem').due}
        disabled={!editor}
        onClick={() => editor && openEditorDialog({ type: 'due', editor })}
      >
        <CalendarClock />
      </Btn>
      <Btn title="Link (Ctrl+K)" on={!!editor?.isActive('link')} disabled={!editor} onClick={onLink}>
        <Link2 />
      </Btn>
    </>
  );
}

function dueTitle(editor: Editor | null): string {
  const due: string | undefined = editor?.getAttributes('taskItem').due;
  return due ? `Due ${dueLabel(due)}: change or remove the due date` : 'Due date for the to-do (makes the line a to-do)';
}

function InsertTab({ editor, onLink }: { editor: Editor | null; onLink: () => void }) {
  const hasPage = pageCommandStore.use();
  const fileRef = useRef<HTMLInputElement>(null);
  const inTable = !!editor?.isActive('table');
  const ins = (text: string) => editor?.chain().focus().insertContent(text).run();
  const tbl = (title: string, label: string, f: (e: Editor) => void, extra?: { on?: boolean; className?: string }) => (
    <Btn title={title} onClick={() => editor && f(editor)} {...extra}>
      {label}
    </Btn>
  );
  return (
    <>
      <Btn title="Insert a table" disabled={!hasPage} onClick={() => runPageCommand({ type: 'table' })}>
        <Table /> Table
      </Btn>
      <Btn title="Insert pictures from files" disabled={!hasPage} onClick={() => fileRef.current?.click()}>
        <Image /> Picture
      </Btn>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          if (files.length) runPageCommand({ type: 'images', files });
        }}
      />
      <Btn title="Attach files (up to 10 MB each). You can also drop or paste them onto the page." disabled={!hasPage} onClick={() => pickFiles('files')}>
        <Paperclip /> File
      </Btn>
      <Btn title="PDF printout: the pages of a PDF on the page, to write and draw on" disabled={!hasPage} onClick={() => pickFiles('pdf')}>
        <FileText /> PDF
      </Btn>
      <Btn
        title="Diagram: a flowchart, sequence, timeline… written as text"
        disabled={!hasPage}
        onClick={() =>
          editor ? openEditorDialog({ type: 'diagram', editor }) : runPageCommand({ type: 'text', init: (e) => openEditorDialog({ type: 'diagram', editor: e }) })
        }
      >
        <Workflow /> Diagram
      </Btn>
      <Btn title="Toggle: a line that shows or hides what is under it" disabled={!editor} on={!!editor?.isActive('details')} onClick={() => editor?.chain().focus().setDetails().run()}>
        <ListCollapse /> Toggle
      </Btn>
      <Btn title="Link (Ctrl+K)" disabled={!editor} onClick={onLink}>
        <Link2 /> Link
      </Btn>
      <Btn title="Equation (LaTeX). Typing $$x^2$$ in a box also makes one." disabled={!editor} onClick={() => editor && openEditorDialog({ type: 'math', editor, display: false })}>
        <Sigma /> Equation
      </Btn>
      <span className="sep" />
      <Btn title="Insert today's date (Alt+Shift+D)" disabled={!editor} onClick={() => ins(formatDate())}>
        <CalendarDays /> Date
      </Btn>
      <Btn title="Insert the time (Alt+Shift+T)" disabled={!editor} onClick={() => ins(formatTime())}>
        <Clock /> Time
      </Btn>
      <Btn title="Insert date and time (Alt+Shift+F)" disabled={!editor} onClick={() => ins(`${formatDate()} ${formatTime()}`)}>
        Date &amp; time
      </Btn>
      <Btn title="Horizontal line" disabled={!editor} onClick={() => editor?.chain().focus().setHorizontalRule().run()}>
        <Minus /> Line
      </Btn>
      {inTable && (
        <>
          <span className="sep" />
          {tbl('Insert a row below', '+ Row', (e) => e.chain().focus().addRowAfter().run())}
          {tbl('Insert a column to the right', '+ Column', (e) => e.chain().focus().addColumnAfter().run())}
          {tbl('Delete this row', '− Row', (e) => e.chain().focus().deleteRow().run())}
          {tbl('Delete this column', '− Column', (e) => e.chain().focus().deleteColumn().run())}
          {tbl('Make the first row a header', 'Header row', (e) => e.chain().focus().toggleHeaderRow().run(), {
            on: !!editor?.isActive('tableHeader'),
          })}
          {tbl('Delete the table', 'Delete table', (e) => e.chain().focus().deleteTable().run(), { className: 'danger' })}
        </>
      )}
    </>
  );
}

function DrawTab() {
  const tool = toolStore.use();
  const hasPage = pageCommandStore.use();
  const mode = (m: ToolMode, label: ReactNode, title: string) => (
    <Btn title={title} disabled={!hasPage} on={hasPage && tool.mode === m} onClick={() => setTool({ mode: m })}>
      {label}
    </Btn>
  );
  const kind = tool.mode === 'highlighter' ? 'highlighter' : tool.mode === 'pen' ? 'pen' : null;
  const penStyle: PenStyle = tool.pen.style ?? 'fountain';
  const colors = kind === 'pen' ? PEN_COLORS : HL_COLORS;
  const pickColor = (color: string) => kind && setTool({ [kind]: { ...tool[kind], color } });
  const colorIdx = kind ? colors.indexOf(tool[kind].color) : -1;
  return (
    <>
      {mode('type', <><TextCursor /> <span className="tool-text">Type</span></>, 'Type: click the page to write (Esc)')}
      {mode('pen', <><PenLine /> <span className="tool-text">Pen</span></>, 'Pen. Hold the pen still at the end of a line, box or circle to make it a clean shape')}
      {mode('highlighter', <><Highlighter /> <span className="tool-text">Highlighter</span></>, 'Highlighter')}
      {mode('eraser', <><Eraser /> <span className="tool-text">Eraser</span></>, 'Eraser: touch a stroke to remove it')}
      {mode('lasso', <><LassoSelect /> <span className="tool-text">Lasso</span></>, 'Lasso: draw around ink, text boxes and pictures to select them, then drag to move them, or turn handwriting into text')}
      {tool.mode === 'lasso' && <LassoInfo />}
      {kind && (
        <>
          <span className="sep" />
          {kind === 'pen' && (
            <Drop title="Pen style" label={<PenSample style={penStyle} color="currentColor" size={tool.pen.size} />}>
              {(close) =>
                PEN_STYLES.map((p) => (
                  <button
                    key={p.id}
                    title={p.title}
                    className={`drop-item ${penStyle === p.id ? 'on' : ''}`}
                    onClick={() => {
                      setTool({ pen: { ...tool.pen, style: p.id } });
                      close();
                    }}
                  >
                    <PenSample style={p.id} color={tool.pen.color} size={tool.pen.size} /> {p.label}
                  </button>
                ))
              }
            </Drop>
          )}
          <span className="sep" />
          <Swatches colors={colors.slice(0, INLINE_COLORS)} current={tool[kind].color} onPick={pickColor} hideFrom={4} />
          <Drop
            title="More colours"
            className="split-drop"
            label={colorIdx >= 0 && colorIdx < INLINE_COLORS ? null : <span className="sw-current" style={{ background: tool[kind].color }} />}
          >
            {(close) => (
              <>
                <Swatches
                  colors={colors}
                  current={tool[kind].color}
                  onPick={(c) => {
                    pickColor(c);
                    close();
                  }}
                />
                <label className="drop-item custom-color">
                  <input
                    type="color"
                    value={/^#[0-9a-f]{6}$/i.test(tool[kind].color) ? tool[kind].color : '#000000'}
                    onChange={(e) => pickColor(e.target.value)}
                  />
                  Other colour…
                </label>
              </>
            )}
          </Drop>
          <span className="sep" />
          <Drop
            title="Thickness"
            className="size-drop"
            label={<span className="size-dot" style={{ width: Math.min(tool[kind].size, 18), height: Math.min(tool[kind].size, 18) }} />}
          >
            {(close) => (
              <div className="size-row">
                {(kind === 'pen' ? PEN_SIZES : HL_SIZES).map((size) => (
                  <Btn
                    key={size}
                    title={`Thickness ${size}`}
                    className="size-btn"
                    on={tool[kind].size === size}
                    onClick={() => {
                      setTool({ [kind]: { ...tool[kind], size } });
                      close();
                    }}
                  >
                    <span className="size-dot" style={{ width: Math.min(size, 18), height: Math.min(size, 18) }} />
                  </Btn>
                ))}
              </div>
            )}
          </Drop>
        </>
      )}
    </>
  );
}

const count = (n: number, one: string, many: string) => (n ? `${n} ${n === 1 ? one : many}` : '');

/** With the lasso: what is selected, and a Delete button (for touch screens without a keyboard). */
function LassoInfo() {
  const sel = inkSelStore.use();
  const what = [count(sel.ids.size, 'stroke', 'strokes'), count(sel.blocks.size, 'box', 'boxes')].filter(Boolean).join(', ');
  return (
    <>
      <span className="sep" />
      {selectionSize(sel) ? (
        <>
          <span className="lasso-count">{what} selected</span>
          <Btn
            title="Turn the selected handwriting into typed text"
            disabled={!sel.ids.size}
            onClick={() => inkToTextStore.set(inkToTextStore.get() + 1)}
          >
            <Type /> To text
          </Btn>
          <Btn title="Delete the selection (Delete)" onClick={() => deleteInkStore.set(deleteInkStore.get() + 1)}>
            <Trash2 /> Delete
          </Btn>
        </>
      ) : (
        <span className="lasso-count muted">Draw around what to select</span>
      )}
    </>
  );
}

type Tab = 'home' | 'insert' | 'draw';
const TAB_LABEL: Record<Tab, string> = { home: 'Home', insert: 'Insert', draw: 'Draw' };

function Ribbon() {
  const editor = useEditorState();
  const tool = toolStore.use();
  const [tab, setTab] = useState<Tab>(() => (tool.mode === 'type' ? 'home' : 'draw'));
  // A draw tool turned on from elsewhere (the page menu's "Select everything" picks the lasso) shows its tab.
  const [seenMode, setSeenMode] = useState(tool.mode);
  if (tool.mode !== seenMode) {
    setSeenMode(tool.mode);
    if (tool.mode !== 'type' && tab !== 'draw') setTab('draw');
  }
  const openLink = () => editor && openEditorDialog({ type: 'link', editor });

  // Ctrl+K: link dialog for the focused box. Esc: back to typing from a draw tool.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && editor?.isFocused) {
        e.preventDefault();
        openEditorDialog({ type: 'link', editor });
      }
      if (e.key === 'Escape' && toolStore.get().mode !== 'type' && !document.querySelector('.dialog, .print-view')) {
        // Esc first lets go of lassoed ink, then goes back to typing.
        if (selectionSize(inkSelStore.get())) inkSelStore.set(NO_INK);
        else setTool({ mode: 'type' });
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [editor]);

  const pick = (t: Tab) => {
    setTab(t);
    // Leaving the Draw tab goes back to typing, so a click on the page writes again.
    if (t !== 'draw' && toolStore.get().mode !== 'type') setTool({ mode: 'type' });
    if (t === 'draw' && toolStore.get().mode === 'type') setTool({ mode: 'pen' });
  };

  return (
    <div className="ribbon">
      <div className="tabs" role="tablist">
        {(['home', 'insert', 'draw'] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(t)}>
            {TAB_LABEL[t]}
          </button>
        ))}
      </div>
      <div className="fmt">
        {tab === 'home' && <HomeTab editor={editor} onLink={openLink} />}
        {tab === 'insert' && <InsertTab editor={editor} onLink={openLink} />}
        {tab === 'draw' && <DrawTab />}
      </div>
      <EditorDialogHost />
    </div>
  );
}

function snippet(text: string, terms: string[]): string {
  const lower = text.toLowerCase();
  let i = -1;
  for (const t of terms) {
    i = lower.indexOf(t.toLowerCase());
    if (i >= 0) break;
  }
  if (i < 0) return text.slice(0, 90);
  const start = Math.max(0, i - 30);
  return (start > 0 ? '…' : '') + text.slice(start, start + 100);
}

interface Hit {
  id: string;
  /** A search result's matched text, shown under the title. */
  snip?: string;
  /** Creates a page with this title instead of opening one. */
  create?: string;
  /** Command palette entry. */
  cmd?: { label: string; hint?: string; run: () => void };
}

interface SearchBoxProps {
  currentPageId: string | null;
  onOpenPage: (id: string) => void;
  onCreatePage: (name: string) => void;
  onShowTags: () => void;
  onQuickNote: () => void;
  onDailyNote: () => void;
}

/**
 * Search over page titles and text, quick switcher (Ctrl+O), and unified Command Palette
 * (type `>` or press Ctrl+Shift+P).
 */
function SearchBox({ currentPageId, onOpenPage, onCreatePage, onShowTags, onQuickNote, onDailyNote }: SearchBoxProps) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const query = q.trim();
  // Results follow the library (a page's text changes, say when a picture's words are read).
  const version = useNodes();

  const hits = useMemo((): { title: string; list: Hit[] } => {
    if (!open) return { title: '', list: [] };
    if (query.startsWith('>')) {
      const term = query.slice(1).trim().toLowerCase();
      const locked = currentPageId ? isLocked(currentPageId) : false;
      const unlocked = currentPageId ? isUnlocked(currentPageId) : false;
      const secId = currentPageId ? getNode(currentPageId)?.parent : null;
      const hasPage = !!currentPageId;
      const cmds: { id: string; label: string; hint?: string; run: () => void }[] = [
        { id: 'cmd-quick', label: 'New quick note', hint: 'Ctrl+Alt+N', run: onQuickNote },
        { id: 'cmd-daily', label: "Open today's daily note", hint: 'Ctrl+Alt+D', run: onDailyNote },
        { id: 'cmd-graph', label: 'Open Graph', run: openGraph },
        { id: 'cmd-bin', label: 'Open Recycle bin', run: openBin },
        { id: 'cmd-tags', label: 'Toggle Tagged & Due panel', run: onShowTags },
        ...(hasPage && !locked && !LOCAL_ONLY ? [{ id: 'cmd-hist', label: 'Page history…', run: () => openHistory(currentPageId) }] : []),
        ...(hasPage && !locked
          ? [{ id: 'cmd-print', label: 'Print or save as PDF…', hint: 'Ctrl+P', run: () => printPages({ ids: [currentPageId!], title: getNode(currentPageId)?.name || 'Untitled Page' }) }]
          : []),
        ...(secId && locked && unlocked ? [{ id: 'cmd-lock', label: 'Lock section now', run: () => lockNow(secId) }] : []),
        { id: 'cmd-export', label: 'Export backup…', run: () => void exportBackup().catch((e) => window.alert(`Export failed: ${(e as Error).message}`)) },
        ...(['plain', 'ruled', 'grid', 'dot'] as PaperStyle[]).map((style) => ({
          id: `cmd-paper-${style}`,
          label: `Paper style: ${style[0].toUpperCase() + style.slice(1)}`,
          run: () => runPageCommand({ type: 'paper', style }),
        })),
        { id: 'cmd-theme-sys', label: 'Theme: System', run: () => setTheme('system') },
        { id: 'cmd-theme-light', label: 'Theme: Light', run: () => setTheme('light') },
        { id: 'cmd-theme-dark', label: 'Theme: Dark', run: () => setTheme('dark') },
      ];
      const matched = term ? cmds.filter((c) => c.label.toLowerCase().includes(term)) : cmds;
      return { title: 'Commands', list: matched.map((c) => ({ id: c.id, cmd: c })) };
    }
    const parsed = parseQuery(query);
    if (query.length < 2 && !hasFilters(parsed)) {
      // Empty or one letter: pinned and recent pages (filtered by that letter).
      const seen = new Set<string>();
      const list: Hit[] = [];
      for (const p of [...pinnedPages(), ...recentPages()]) {
        if (seen.has(p.id) || (query && !(p.name || 'Untitled Page').toLowerCase().includes(query.toLowerCase()))) continue;
        seen.add(p.id);
        list.push({ id: p.id });
      }
      return { title: 'Pinned and recent pages', list: list.slice(0, 12) };
    }
    const list: Hit[] = runSearch(query).map((r) => ({ id: r.id, snip: r.text ? snippet(r.text, r.terms.length ? r.terms : parsed.words.split(/\s+/)) : undefined }));
    const exact = livePages().some((p) => p.name.trim().toLowerCase() === query.toLowerCase());
    if (!exact && !hasFilters(parsed)) list.push({ id: '+new', create: query });
    return { title: hasFilters(parsed) ? `${list.length} page${list.length === 1 ? '' : 's'}` : '', list };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- version: recompute when the library changes
  }, [query, open, version, currentPageId]);

  // A saved search clicked in the sidebar: show its results here.
  const ask = searchAskStore.use();
  const [seenAsk, setSeenAsk] = useState(ask);
  if (ask !== seenAsk) {
    setSeenAsk(ask);
    if (ask) {
      setQ(ask.q);
      setIndex(0);
      setOpen(true);
    }
  }
  useEffect(() => {
    if (ask) inputRef.current?.focus();
  }, [ask]);

  const pick = (h: Hit | undefined) => {
    if (!h) return;
    if (h.cmd) h.cmd.run();
    else if (h.create) onCreatePage(h.create);
    else onOpenPage(h.id);
    setOpen(false);
    setQ('');
    inputRef.current?.blur();
  };

  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    // Ctrl+O: quick switcher. Ctrl+Shift+P: command palette (>).
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'o') {
        if (document.querySelector('.dialog-back, .print-view')) return;
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
        setOpen(true);
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'p') {
        if (document.querySelector('.dialog-back, .print-view')) return;
        e.preventDefault();
        setQ('> ');
        setIndex(0);
        setOpen(true);
        requestAnimationFrame(() => {
          inputRef.current?.focus();
          inputRef.current?.setSelectionRange(2, 2);
        });
      }
    };
    window.addEventListener('pointerdown', down);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', down);
      window.removeEventListener('keydown', key);
    };
  }, []);

  const sel = Math.min(index, Math.max(0, hits.list.length - 1));

  return (
    <div className="search" ref={boxRef}>
      <Search className="search-icon" />
      <input
        ref={inputRef}
        type="search"
        placeholder="Search"
        title="Search, or type > for commands (Ctrl+O)"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setIndex(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            const n = hits.list.length;
            if (n) setIndex((sel + (e.key === 'ArrowDown' ? 1 : -1) + n) % n);
          }
          if (e.key === 'Enter') pick(hits.list[sel]);
          if (e.key === 'Escape') {
            e.stopPropagation();
            setOpen(false);
            inputRef.current?.blur();
          }
        }}
      />
      {open && (query.length >= 1 || hits.list.length > 0) && (
        <div className="search-results">
          {query.length >= 2 && !query.startsWith('>') && (
            <div className="r-bar">
              <span className="r-head">{hits.title}</span>
              <button
                className="link-btn"
                title="Keep this search in the sidebar, to run again with one click"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  const name = window.prompt('Name of the saved search:', query)?.trim();
                  if (name) saveSearch(name, query);
                }}
              >
                ☆ Save search
              </button>
            </div>
          )}
          {(query.length < 2 || query.startsWith('>')) && hits.title && <div className="r-head">{hits.title}</div>}
          {query.length >= 2 && !hits.list.some((h) => !h.create) && <div className="empty">No matches.</div>}
          {query.length === 0 && (
            <div className="r-tip">
              Filters: <code>tag:important</code> <code>due:week</code> <code>in:Work</code> <code>updated:7d</code> <code>is:pinned</code> <code>&gt; commands</code>
            </div>
          )}
          {hits.list.map((h, i) => {
            const node = h.cmd || h.create ? null : findNode(h.id);
            return (
              <button
                key={h.id}
                className={i === sel ? 'on' : ''}
                onMouseEnter={() => setIndex(i)}
                onClick={() => pick(h)}
              >
                {h.cmd ? (
                  <div className="r-cmd">
                    <span className="r-title">{h.cmd.label}</span>
                    {h.cmd.hint && <kbd>{h.cmd.hint}</kbd>}
                  </div>
                ) : h.create ? (
                  <div className="r-title">＋ New page “{h.create}”</div>
                ) : (
                  <>
                    <div className="r-title">
                      {node && isPinned(node.id) ? '📌 ' : ''}
                      {node?.name || 'Untitled Page'}
                    </div>
                    <div className="r-path">{pathOf(h.id)}</div>
                    {h.snip && <div className="r-snip">{h.snip}</div>}
                  </>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Open to-dos due today or earlier, for the badge on the Tagged button. */
function useDueCount(): number {
  useNodes();
  let n = 0;
  for (const p of livePages()) for (const t of p.tags ?? []) if (t.due && !t.done && ['overdue', 'today'].includes(dueState(t.due))) n++;
  return n;
}

interface ToolbarProps {
  currentPageId: string | null;
  onToggleNav: () => void;
  onOpenPage: (id: string) => void;
  onCreatePage: (name: string) => void;
  onShowTags: () => void;
  onQuickNote: () => void;
  onDailyNote: () => void;
}

/** Today's daily note, with a menu for the template new daily notes start from. */
function DailyButton({ onDailyNote }: { onDailyNote: () => void }) {
  useNodes();
  useYObserve(templatesMap);
  const current = dailyTemplate();
  const choices = [{ id: '', name: 'Blank page', builtIn: true }, ...templateChoices()];
  return (
    <span className="daily-split">
      <button className="tags-btn daily-btn" onClick={onDailyNote} title="Today's daily note: opens it, or starts it (Ctrl+Alt+D)">
        <CalendarDays />
        <span className="tags-text">Today</span>
      </button>
      <Drop title="Template for new daily notes" className="split-drop" label={null}>
        {(close) => (
          <>
            <div className="drop-head">New daily notes start from</div>
            {choices.map((c) => (
              <button
                key={c.id || 'blank'}
                className={`drop-item ${current === c.id ? 'on' : ''}`}
                onClick={() => {
                  setDailyTemplate(c.id);
                  close();
                }}
              >
                {c.builtIn ? c.name : `★ ${c.name}`}
              </button>
            ))}
          </>
        )}
      </Drop>
    </span>
  );
}

export function Toolbar({ currentPageId, onToggleNav, onOpenPage, onCreatePage, onShowTags, onQuickNote, onDailyNote }: ToolbarProps) {
  const due = useDueCount();
  return (
    <header className="toolbar">
      <button className="nav-toggle" onClick={onToggleNav} title="Show / hide notebooks">
        <MenuIcon />
      </button>
      <Ribbon />
      <div className="toolbar-end">
        <button className="tags-btn quick-btn" onClick={onQuickNote} title="New quick note (Ctrl+Alt+N)">
          <Plus />
          <span className="tags-text">Note</span>
        </button>
        <DailyButton onDailyNote={onDailyNote} />
        <button
          className="tags-btn"
          onClick={onShowTags}
          title={due ? `Tagged notes and to-dos. ${due} to-do${due === 1 ? '' : 's'} due today or overdue.` : 'Tagged notes and to-dos from every page'}
        >
          <SquareCheck />
          <span className="tags-text">Tagged</span>
          {due > 0 && <span className="badge">{due}</span>}
        </button>
        <SearchBox
          currentPageId={currentPageId}
          onOpenPage={onOpenPage}
          onCreatePage={onCreatePage}
          onShowTags={onShowTags}
          onQuickNote={onQuickNote}
          onDailyNote={onDailyNote}
        />
        <SyncControl />
      </div>
    </header>
  );
}
