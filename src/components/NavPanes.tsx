import { LOCAL_ONLY } from '../store/mode';
import { useRef, useState, type DragEvent, type MouseEvent, type ReactNode } from 'react';
import { type NodeData } from '../store/docs';
import {
  children,
  createNode,
  getNode,
  isDailySection,
  isInbox,
  isPinned,
  moveNode,
  pathOf,
  pinnedNodes,
  reorderNode,
  setDailySection,
  setInbox,
  setPageLevel,
  setPinned,
  PICK_COLORS,
  trashNode,
  trashed,
  updateNode,
} from '../store/library';
import { exportBackup, importBackup } from '../store/backup';
import { openBinStore, openGraphStore, openHistory, printPages, useYObserve } from '../store/hooks';
import { pageUrl } from '../editor/extensions';
import { ColorMenu, EditableLabel, Menu, type MenuItem, type MenuState } from './Menu';
import { MoveDialog, RecycleBin } from './Panels';
import { Network, BookOpen, CalendarDays, ChevronDown, ChevronRight, Download, Ellipsis, FileText, Folder, Lock, PenLine, Pin, Plus, Search, Trash2, Upload, X } from 'lucide-react';
import { deleteSearch, renameSearch, savedSearchList, savedSearches, showSearch } from '../store/searches';
import { createFromTemplate, deleteTemplate, saveAsTemplate, templateChoices, templatesMap } from '../store/templates';
import { LockDialog, type LockMode } from './LockDialog';
import { GraphView } from './GraphView';
import { isLocked, isUnlocked, lockNow, lockStore } from '../store/lock';

/** Tracks the currently dragged section/page across Sidebar and PageList (dataTransfer types aren't readable in dragover). */
let draggingNode: { id: string; kind: 'section' | 'page' } | null = null;

function useMenu() {
  const [menu, setMenu] = useState<MenuState | null>(null);
  // Where the last menu opened, so an item can open a follow-up popup (the colour picker) there.
  const at = useRef({ x: 0, y: 0 });
  const open = (e: MouseEvent, items: MenuItem[]) => {
    e.preventDefault();
    e.stopPropagation();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    // From the ⋯ button: open under it; from a right-click: at the pointer.
    const fromButton = e.type === 'click';
    at.current = { x: fromButton ? r.left : e.clientX, y: fromButton ? r.bottom + 4 : e.clientY };
    setMenu({ ...at.current, items });
  };
  const node = menu && <Menu menu={menu} onClose={() => setMenu(null)} />;
  return { open, node, at };
}

function copyPageLink(id: string): void {
  const url = pageUrl(id);
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(url).catch(() => window.prompt('Copy this link:', url));
  else window.prompt('Copy this link:', url);
}

interface SidebarProps {
  notebookId: string | null;
  sectionId: string | null;
  pageId: string | null;
  onSelectNotebook: (id: string) => void;
  onSelectSection: (notebookId: string | null, sectionId: string) => void;
  onOpenPage: (id: string) => void;
}

const pinItem = (n: NodeData): MenuItem => ({
  label: isPinned(n.id) ? 'Unpin' : 'Pin to top',
  onClick: () => setPinned(n.id, !isPinned(n.id)),
});

const KIND_ICON = { notebook: BookOpen, section: Folder, page: FileText };

/** Pinned items, saved searches, then the notebooks, each with its sections nested under it. */
export function Sidebar({ notebookId, sectionId, pageId, onSelectNotebook, onSelectSection, onOpenPage }: SidebarProps) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [moving, setMoving] = useState<NodeData | null>(null);
  const [binOpen, setBinOpen] = useState(false);
  const { open, node: menuNode, at } = useMenu();
  const [coloring, setColoring] = useState<{ id: string; x: number; y: number } | null>(null);
  const colorNode = coloring && (
    <ColorMenu
      x={coloring.x}
      y={coloring.y}
      colors={PICK_COLORS}
      current={getNode(coloring.id)?.color}
      onPick={(color) => updateNode(coloring.id, { color })}
      onClose={() => setColoring(null)}
    />
  );
  const fileRef = useRef<HTMLInputElement>(null);
  const binCount = trashed().length;
  const pinned = pinnedNodes();
  useYObserve(savedSearches);
  const searches = savedSearchList();
  const [locking, setLocking] = useState<{ section: NodeData; mode: LockMode } | null>(null);
  const [graphOpen, setGraphOpen] = useState(false);
  const [dragOver, setDragOver] = useState<{ id: string; pos: 'before' | 'after' | 'into' } | null>(null);
  const graphAsk = openGraphStore.use();
  const [seenGraphAsk, setSeenGraphAsk] = useState(graphAsk);
  if (graphAsk !== seenGraphAsk) {
    setSeenGraphAsk(graphAsk);
    setGraphOpen(true);
  }
  const binAsk = openBinStore.use();
  const [seenBinAsk, setSeenBinAsk] = useState(binAsk);
  if (binAsk !== seenBinAsk) {
    setSeenBinAsk(binAsk);
    setBinOpen(true);
  }
  lockStore.use();

  const itemsFor = (n: NodeData): MenuItem[] => {
    const sealed = n.kind === 'section' && isLocked(n.id) && !isUnlocked(n.id);
    return [
      pinItem(n),
      { label: 'Rename', disabled: sealed, onClick: () => setRenaming(n.id) },
      { label: 'Colour…', onClick: () => setColoring({ id: n.id, ...at.current }) },
      ...(n.kind === 'notebook'
        ? [
            { label: 'New section', onClick: () => addSection(n.id) },
          ]
        : []),
      ...(n.kind === 'section'
        ? [
            { label: 'Move to another notebook…', disabled: sealed, onClick: () => setMoving(n) },
          ]
        : []),
      ...(n.kind === 'section'
        ? [
            { label: isInbox(n.id) ? 'Quick notes go here' : 'Use for quick notes', disabled: isInbox(n.id) || isLocked(n.id), onClick: () => setInbox(n.id) },
            {
              label: isDailySection(n.id) ? 'Daily notes go here' : 'Use for daily notes',
              disabled: isDailySection(n.id) || isLocked(n.id),
              onClick: () => setDailySection(n.id),
            },
            {
              label: 'Print or save as PDF…',
              disabled: !children(n.id, 'page').length || isLocked(n.id),
              onClick: () => printPages({ ids: children(n.id, 'page').map((p) => p.id), title: n.name || 'Untitled' }),
            },
            ...lockItems(n),
          ]
        : []),
      { label: 'Move up', disabled: sealed, onClick: () => moveNode(n.id, -1) },
      { label: 'Move down', disabled: sealed, onClick: () => moveNode(n.id, 1) },
      { label: 'Delete', danger: true, disabled: sealed, onClick: () => trashNode(n.id) },
    ];
  };

  /** Password protection of a section. */
  const lockItems = (n: NodeData): MenuItem[] =>
    !isLocked(n.id)
      ? [{ label: 'Password protect…', onClick: () => setLocking({ section: n, mode: 'protect' }) }]
      : isUnlocked(n.id)
        ? [
            { label: 'Lock now', onClick: () => lockNow(n.id) },
            { label: 'Change password…', onClick: () => setLocking({ section: n, mode: 'change' }) },
            { label: 'Remove password…', onClick: () => setLocking({ section: n, mode: 'remove' }) },
          ]
        : [{ label: 'Unlock to change the password', disabled: true, onClick: () => {} }];

  const addSection = (nbId: string) => {
    const s = createNode('section', nbId, 'New Section');
    setCollapsed((c) => ({ ...c, [nbId]: false }));
    onSelectSection(nbId, s.id);
    setRenaming(s.id);
  };

  const addNotebook = () => {
    const nb = createNode('notebook', null, 'New Notebook');
    const s = createNode('section', nb.id, 'New Section');
    createNode('page', s.id, '');
    onSelectSection(nb.id, s.id);
    setRenaming(nb.id);
  };

  const sidebarDropPos = (e: DragEvent<HTMLDivElement>, n: NodeData): 'before' | 'after' | 'into' | null => {
    if (!draggingNode || draggingNode.id === n.id) return null;
    if (draggingNode.kind === 'section') {
      if (n.kind === 'notebook') return 'into';
      if (n.kind === 'section') {
        const r = e.currentTarget.getBoundingClientRect();
        return e.clientY < r.top + r.height / 2 ? 'before' : 'after';
      }
      return null;
    }
    if (draggingNode.kind === 'page' && n.kind === 'section') {
      if (isLocked(n.id)) return null;
      return 'into';
    }
    return null;
  };

  const row = (n: NodeData, active: boolean, onClick: () => void, extra?: ReactNode) => {
    const draggableSec = n.kind === 'section' && !(isLocked(n.id) && !isUnlocked(n.id));
    const dropClass = dragOver?.id === n.id ? `drag-over-${dragOver.pos}` : '';
    return (
    <div
      key={n.id}
      className={`nav-row ${n.kind} ${active ? 'active' : ''} ${dropClass}`}
      onClick={onClick}
      onContextMenu={(e) => open(e, itemsFor(n))}
      draggable={draggableSec}
      onDragStart={(e) => {
        if (!draggableSec) return;
        e.stopPropagation();
        draggingNode = { id: n.id, kind: 'section' };
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', n.id);
      }}
      onDragOver={(e) => {
        const pos = sidebarDropPos(e, n);
        if (!pos) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        if (dragOver?.id !== n.id || dragOver.pos !== pos) setDragOver({ id: n.id, pos });
      }}
      onDragLeave={(e) => {
        if (dragOver?.id === n.id && !e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(null);
      }}
      onDrop={(e) => {
        const pos = sidebarDropPos(e, n);
        if (!pos || !draggingNode) return;
        e.preventDefault();
        e.stopPropagation();
        const dragged = draggingNode;
        draggingNode = null;
        setDragOver(null);
        reorderNode(dragged.id, n.id, pos);
      }}
      onDragEnd={() => {
        draggingNode = null;
        setDragOver(null);
      }}
    >
      {extra}
      <span
        className="swatch"
        style={{ background: n.color }}
        title="Change colour"
        onClick={(e) => {
          e.stopPropagation();
          const r = e.currentTarget.getBoundingClientRect();
          setColoring({ id: n.id, x: r.left, y: r.bottom + 4 });
        }}
      />
      {n.kind === 'section' && isInbox(n.id) && (
        <span className="inbox-mark" title="Quick notes (Ctrl+Alt+N) go to this section">
          <PenLine />
        </span>
      )}
      {n.kind === 'section' && isLocked(n.id) && (
        <span className="inbox-mark lock-mark" title={isUnlocked(n.id) ? 'Password protected (unlocked now)' : 'Password protected'}>
          <Lock />
        </span>
      )}
      {n.kind === 'section' && isDailySection(n.id) && (
        <span className="inbox-mark" title="Daily notes (Today, Ctrl+Alt+D) go to this section">
          <CalendarDays />
        </span>
      )}
      <EditableLabel
        value={n.name}
        placeholder="Untitled"
        editing={renaming === n.id}
        onEditingChange={(on) => setRenaming(on ? n.id : null)}
        onCommit={(name) => updateNode(n.id, { name: name || 'Untitled' })}
      />
      <button className="more" title="More" onClick={(e) => open(e, itemsFor(n))}>
        <Ellipsis />
      </button>
    </div>
    );
  };

  return (
    <nav className="sidebar">
      <div className="sidebar-head">
        <span className="sidebar-brand">The Notes, Finally</span>
      </div>
      {pinned.length > 0 && (
        <>
          <div className="pane-title">Pinned</div>
          <div className="pinned">
            {pinned.map((p) => {
              const Icon = KIND_ICON[p.kind];
              const active = p.kind === 'page' ? p.id === pageId : p.kind === 'section' ? p.id === sectionId && !pageId : false;
              const go = () => {
                if (p.kind === 'page') onOpenPage(p.id);
                else if (p.kind === 'section') onSelectSection(p.parent ?? '', p.id);
                else onSelectNotebook(p.id);
              };
              return (
                <div
                  key={p.id}
                  className={`nav-row page pinned-row ${active ? 'active' : ''}`}
                  title={p.kind === 'notebook' ? 'Notebook' : p.kind === 'section' ? `Section in ${getNode(p.parent)?.name ?? ''}` : pathOf(p.id)}
                  onClick={go}
                  onContextMenu={(e) => open(e, [{ label: 'Unpin', onClick: () => setPinned(p.id, false) }])}
                >
                  <Icon className="pin" style={p.kind === 'page' ? undefined : { color: p.color }} />
                  <span className={`label ${p.name ? '' : 'muted'}`}>{p.name || 'Untitled Page'}</span>
                  <button
                    className="more"
                    title="Unpin"
                    onClick={(e) => {
                      e.stopPropagation();
                      setPinned(p.id, false);
                    }}
                  >
                    <X />
                  </button>
                </div>
              );
            })}
          </div>
        </>
      )}
      {searches.length > 0 && (
        <>
          <div className="pane-title">Saved searches</div>
          <div className="pinned">
            {searches.map((s) => (
              <div
                key={s.id}
                className="nav-row page pinned-row"
                title={s.query}
                onClick={() => showSearch(s.query)}
                onContextMenu={(e) =>
                  open(e, [
                    {
                      label: 'Rename',
                      onClick: () => {
                        const name = window.prompt('Name of the saved search:', s.name)?.trim();
                        if (name) renameSearch(s.id, name);
                      },
                    },
                    {
                      label: 'Change the search…',
                      onClick: () => {
                        const query = window.prompt('Search for:', s.query)?.trim();
                        if (query) savedSearches.set(s.id, { ...s, query });
                      },
                    },
                    { label: 'Delete', danger: true, onClick: () => deleteSearch(s.id) },
                  ])
                }
              >
                <Search className="pin" />
                <span className="label">{s.name}</span>
                <button
                  className="more"
                  title="Delete the saved search"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (window.confirm(`Delete the saved search “${s.name}”?`)) deleteSearch(s.id);
                  }}
                >
                  <X />
                </button>
              </div>
            ))}
          </div>
        </>
      )}
      <div className="pane-title">Notebooks</div>
      <div className="pane-body">
        {children(null, 'notebook').map((nb) => {
          const isOpen = !collapsed[nb.id];
          return (
            <div key={nb.id}>
              {row(
                nb,
                nb.id === notebookId,
                () => {
                  onSelectNotebook(nb.id);
                  setCollapsed((c) => ({ ...c, [nb.id]: false }));
                },
                <button
                  className="chevron"
                  onClick={(e) => {
                    e.stopPropagation();
                    setCollapsed((c) => ({ ...c, [nb.id]: isOpen }));
                  }}
                >
                  <ChevronRight className={isOpen ? 'open' : ''} />
                </button>,
              )}
              {isOpen && (
                <div className="sections">
                  {children(nb.id, 'section').map((s) => row(s, s.id === sectionId, () => onSelectSection(nb.id, s.id)))}
                                      <button className="add sub" onClick={() => addSection(nb.id)}>
                      <Plus /> Section
                    </button>
                </div>
              )}
            </div>
          );
        })}
        <button className="add" onClick={addNotebook}>
          <Plus /> Notebook
        </button>
      </div>
      <div className="pane-foot">
        <button onClick={() => setGraphOpen(true)} title="Graph: how your pages link to each other">
          <Network /> <span className="foot-text">Graph</span>
        </button>
        <button onClick={() => setBinOpen(true)} title="Deleted notebooks, sections and pages">
          <Trash2 /> <span className="foot-text">Bin</span>{binCount ? ` ${binCount}` : ''}
        </button>
        <button onClick={() => void exportBackup().catch((e) => window.alert(`Export failed: ${(e as Error).message}`))} title="Download every notebook as one backup file">
          <Download /> <span className="foot-text">Export</span>
        </button>
        <button onClick={() => fileRef.current?.click()} title="Merge a backup file into this app">
          <Upload /> <span className="foot-text">Import</span>
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          hidden
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (!f) return;
            try {
              const n = await importBackup(f);
              window.alert(`Imported ${n} pages.`);
            } catch (err) {
              window.alert(`Import failed: ${(err as Error).message}`);
            }
          }}
        />
      </div>
      {menuNode}
      {colorNode}
      {binOpen && <RecycleBin onClose={() => setBinOpen(false)} />}
      {locking && <LockDialog section={locking.section} mode={locking.mode} onClose={() => setLocking(null)} />}
      {graphOpen && (
        <GraphView
          currentPage={pageId}
          onOpenPage={(id) => {
            setGraphOpen(false);
            onOpenPage(id);
          }}
          onClose={() => setGraphOpen(false)}
        />
      )}
      {moving && (
        <MoveDialog node={moving} onClose={() => setMoving(null)} onMoved={(s) => s.parent && onSelectSection(s.parent, s.id)} />
      )}
    </nav>
  );
}

const FOLD_KEY = 'notes-folded-pages';
/** Page menu items that do not work in a password-protected section (they would need the page in the clear). */
const LOCKED_OFF = ['Page history…', 'Print or save as PDF…', 'Save as template…', 'Move to another section…'];

/** Pages whose subpages are hidden, per device. */
function useFolded() {
  const [folded, set] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem(FOLD_KEY) || '{}');
    } catch {
      return {};
    }
  });
  const update = (f: (cur: Record<string, boolean>) => Record<string, boolean>) =>
    set((cur) => {
      const next = Object.fromEntries(Object.entries(f(cur)).filter(([, v]) => v));
      localStorage.setItem(FOLD_KEY, JSON.stringify(next));
      return next;
    });
  return [folded, update] as const;
}

/** How many subpages are under a page. */
function countUnder(pages: NodeData[], p: NodeData): number {
  const i = pages.indexOf(p);
  let n = 0;
  for (let j = i + 1; j < pages.length && (pages[j].level ?? 0) > (p.level ?? 0); j++) n++;
  return n;
}

interface PageListProps {
  sectionId: string | null;
  pageId: string | null;
  onSelectPage: (id: string) => void;
}

/** The pages of the current section; subpages are indented. */
export function PageList({ sectionId, pageId, onSelectPage }: PageListProps) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const [moving, setMoving] = useState<NodeData | null>(null);
  const { open, node: menuNode } = useMenu();
  const [managing, setManaging] = useState(false);
  const [dragOver, setDragOver] = useState<{ id: string; pos: 'before' | 'after' | 'into' } | null>(null);
  const pages = sectionId ? children(sectionId, 'page') : [];
  const [folded, setFolded] = useFolded();
  /** Pages with subpages under them get a fold button; pages under a folded page are hidden. */
  const rows: { p: NodeData; parent: boolean; hidden: boolean }[] = [];
  let hideBelow = Infinity;
  pages.forEach((p, i) => {
    const level = p.level ?? 0;
    if (level <= hideBelow) hideBelow = Infinity;
    const parent = (pages[i + 1]?.level ?? 0) > level;
    // The open page stays visible even inside a folded group.
    rows.push({ p, parent, hidden: hideBelow < level && p.id !== pageId });
    if (parent && folded[p.id] && hideBelow === Infinity) hideBelow = level;
  });

  const addPage = (after?: string) => {
    if (!sectionId) return;
    const p = createNode('page', sectionId, '', after);
    onSelectPage(p.id);
  };

  /** A new page directly below `p` (after `p`'s subpages, so it stays a sibling rather than stealing them). */
  const addPageBelow = (p: NodeData) => {
    const i = pages.findIndex((x) => x.id === p.id);
    let last = p;
    for (let j = i + 1; j < pages.length && (pages[j].level ?? 0) > (p.level ?? 0); j++) last = pages[j];
    const n = createNode('page', sectionId!, '', last.id);
    setPageLevel(n.id, p.level ?? 0);
    onSelectPage(n.id);
  };

  /** A new page right under `p`'s subpages, one level deeper. */
  const addSubpage = (p: NodeData) => {
    if (!sectionId) return;
    const i = pages.findIndex((x) => x.id === p.id);
    let last = p;
    for (let j = i + 1; j < pages.length && (pages[j].level ?? 0) > (p.level ?? 0); j++) last = pages[j];
    const n = createNode('page', sectionId, '', last.id);
    setPageLevel(n.id, (p.level ?? 0) + 1);
    setFolded((f) => ({ ...f, [p.id]: false }));
    onSelectPage(n.id);
  };

  const addFromTemplate = async (templateId: string, after?: string) => {
    if (!sectionId) return;
    const p = await createFromTemplate(sectionId, templateId, after);
    if (p) onSelectPage(p.id);
  };

  /** Blank page, then the templates (built-in, then saved ones). */
  const templateItems = (after?: string): MenuItem[] => {
    const choices = templateChoices();
    const own = choices.filter((c) => !c.builtIn);
    return [
      { label: 'Blank page', onClick: () => addPage(after) },
      ...choices.map((c) => ({ label: c.builtIn ? c.name : `★ ${c.name}`, onClick: () => void addFromTemplate(c.id, after) })),
      ...(own.length ? [{ label: 'Delete a saved template…', onClick: () => setManaging(true) }] : []),
    ];
  };

  const saveTemplate = async (p: NodeData) => {
    const name = window.prompt('Name of the template:', p.name || 'My template')?.trim();
    if (!name) return;
    const err = await saveAsTemplate(p.id, name);
    window.alert(err ?? `Saved. New pages can start from “${name}”: use the ▾ next to + Page.`);
  };

  const locked = isLocked(sectionId);
  lockStore.use();
  const sealed = locked && !isUnlocked(sectionId);
  const itemsFor = (p: NodeData): MenuItem[] =>
    pageItems(p).filter((it) => !locked || !LOCKED_OFF.includes(it.label));

  const pageItems = (p: NodeData): MenuItem[] => {
    const i = pages.findIndex((x) => x.id === p.id);
    const maxLevel = Math.min(2, i > 0 ? (pages[i - 1].level ?? 0) + 1 : 0);
    return [
      { label: 'Rename', disabled: sealed, onClick: () => setRenaming(p.id) },
      { label: 'New page below', disabled: sealed, onClick: () => addPageBelow(p) },
      { label: 'New subpage', disabled: sealed || (p.level ?? 0) >= 2, onClick: () => addSubpage(p) },
      { label: 'Make subpage', disabled: sealed || (p.level ?? 0) >= maxLevel, onClick: () => setPageLevel(p.id, (p.level ?? 0) + 1) },
      { label: 'Promote', disabled: sealed || !p.level, onClick: () => setPageLevel(p.id, (p.level ?? 0) - 1) },
      { label: 'Move up', disabled: sealed, onClick: () => moveNode(p.id, -1) },
      { label: 'Move down', disabled: sealed, onClick: () => moveNode(p.id, 1) },
      { label: 'Move to another section…', onClick: () => setMoving(p) },
      pinItem(p),
      { label: 'Copy link to page', onClick: () => copyPageLink(p.id) },
      ...(LOCAL_ONLY ? [] : [{ label: 'Page history…', onClick: () => openHistory(p.id) }]),
      { label: 'Print or save as PDF…', onClick: () => printPages({ ids: [p.id], title: p.name || 'Untitled Page' }) },
      { label: 'Save as template…', onClick: () => void saveTemplate(p) },
      { label: 'Delete', danger: true, disabled: sealed, onClick: () => trashNode(p.id) },
    ];
  };

  return (
    <div className="pagelist">
      <div className="pane-title">
        Pages
        <span className="add-split">
          <button className="add-inline" onClick={() => addPage()} disabled={!sectionId || sealed} title="New page">
            <Plus /> Page
          </button>
          <button className="add-inline caret" onClick={(e) => open(e, templateItems())} disabled={!sectionId || locked} title="New page from a template">
            <ChevronDown />
          </button>
        </span>
      </div>
      <div className="pane-body">
        {rows.map(({ p, parent, hidden }) => {
          if (hidden) return null;
          const draggablePage = !sealed;
          const dropClass = dragOver?.id === p.id ? `drag-over-${dragOver.pos}` : '';
          const pageDropPos = (e: DragEvent<HTMLDivElement>): 'before' | 'after' | 'into' | null => {
            if (!draggingNode || draggingNode.kind !== 'page' || draggingNode.id === p.id || sealed) return null;
            const r = e.currentTarget.getBoundingClientRect();
            const ratio = (e.clientY - r.top) / Math.max(1, r.height);
            if (ratio < 0.28) return 'before';
            if (ratio > 0.72) return 'after';
            return (p.level ?? 0) < 2 ? 'into' : 'after';
          };
          return (
          <div
            key={p.id}
            className={`nav-row page ${p.id === pageId ? 'active' : ''} ${dropClass}`}
            style={{ paddingLeft: 10 + (p.level ?? 0) * 18 }}
            onClick={() => onSelectPage(p.id)}
            onContextMenu={(e) => open(e, itemsFor(p))}
            draggable={draggablePage}
            onDragStart={(e) => {
              if (!draggablePage) return;
              e.stopPropagation();
              draggingNode = { id: p.id, kind: 'page' };
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', p.id);
            }}
            onDragOver={(e) => {
              const pos = pageDropPos(e);
              if (!pos) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              if (dragOver?.id !== p.id || dragOver.pos !== pos) setDragOver({ id: p.id, pos });
            }}
            onDragLeave={(e) => {
              if (dragOver?.id === p.id && !e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(null);
            }}
            onDrop={(e) => {
              const pos = pageDropPos(e);
              if (!pos || !draggingNode) return;
              e.preventDefault();
              e.stopPropagation();
              const dragged = draggingNode;
              draggingNode = null;
              setDragOver(null);
              reorderNode(dragged.id, p.id, pos);
            }}
            onDragEnd={() => {
              draggingNode = null;
              setDragOver(null);
            }}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget) return;
              if (e.key === 'Tab' && !sealed) {
                e.preventDefault();
                setPageLevel(p.id, (p.level ?? 0) + (e.shiftKey ? -1 : 1));
              }
              if (parent && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) setFolded((f) => ({ ...f, [p.id]: e.key === 'ArrowLeft' }));
            }}
            tabIndex={0}
          >
            {parent && (
              <button
                className="chevron fold"
                title={folded[p.id] ? 'Show subpages' : 'Hide subpages'}
                onClick={(e) => {
                  e.stopPropagation();
                  setFolded((f) => ({ ...f, [p.id]: !f[p.id] }));
                }}
              >
                <ChevronRight className={folded[p.id] ? '' : 'open'} />
              </button>
            )}
            <EditableLabel
              value={p.name}
              placeholder="Untitled Page"
              editing={renaming === p.id}
              onEditingChange={(on) => setRenaming(on ? p.id : null)}
              onCommit={(name) => updateNode(p.id, { name })}
            />
            {isPinned(p.id) ? (
              <span className="pin" title="Pinned">
                <Pin />
              </span>
            ) : null}
            {parent && folded[p.id] ? <span className="fold-count">{countUnder(pages, p)}</span> : null}
            <button className="more" title="More" onClick={(e) => open(e, itemsFor(p))}>
              <Ellipsis />
            </button>
          </div>
          );
        })}
        {sectionId && pages.length === 0 && <div className="empty">No pages yet.</div>}
      </div>
      {menuNode}
      {moving && <MoveDialog node={moving} onClose={() => setMoving(null)} onMoved={(p) => onSelectPage(p.id)} />}
      {managing && <TemplatesDialog onClose={() => setManaging(false)} />}
    </div>
  );
}

/** The user's saved templates, each with Delete. */
function TemplatesDialog({ onClose }: { onClose: () => void }) {
  useYObserve(templatesMap);
  const own = templateChoices().filter((c) => !c.builtIn);
  return (
    <div className="dialog-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
        <h2>Saved templates</h2>
        <p className="muted">Pages made from a template keep their content when the template is deleted.</p>
        <div className="bin-list">
          {own.length === 0 && <div className="empty">No saved templates. Use “Save as template…” in a page’s ⋯ menu.</div>}
          {own.map((t) => (
            <div key={t.id} className="bin-row">
              <div className="bin-name">
                <span className="r-title">{t.name}</span>
              </div>
              <button className="danger" onClick={() => window.confirm(`Delete the template “${t.name}”?`) && deleteTemplate(t.id)}>
                Delete
              </button>
            </div>
          ))}
        </div>
        <div className="dialog-actions">
          <span className="spacer" />
          <button className="primary" autoFocus onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
