import { useState } from 'react';
import { useNodes, type NodeData } from '../store/docs';
import { TRASH_DAYS, children, deleteNode, getNode, livePages, moveTo, pathOf, restoreNode, trashed } from '../store/library';
import { NOTE_TAGS, TODO_TAG, tagInfo } from '../editor/extensions';
import { dueLabel, dueState, type DueState } from '../editor/due';
import { Bell, BellRing, X } from 'lucide-react';
import { canNotify, disableReminders, enableReminders, reminderStore, setReminders, testPush } from '../store/reminders';

const ALL_TAGS = [TODO_TAG, ...NOTE_TAGS];

/** Every tagged paragraph and to-do across all notebooks, grouped by page. */
export function TaggedNotes({
  initialFilter = null,
  onOpenPage,
  onClose,
}: {
  initialFilter?: string | null;
  onOpenPage: (id: string) => void;
  onClose: () => void;
}) {
  useNodes();
  const [filter, setFilter] = useState<string | null>(initialFilter);
  const [showDone, setShowDone] = useState(false);
  const [q, setQ] = useState('');

  const query = q.trim().toLowerCase();
  const groups = livePages()
    .map((p) => ({
      page: p,
      items: (p.tags ?? []).filter(
        (t) =>
          (!filter || t.tag === filter) &&
          (showDone || !t.done) &&
          (!query || t.text.toLowerCase().includes(query) || (p.name || '').toLowerCase().includes(query)),
      ),
    }))
    .filter((g) => g.items.length)
    .sort((a, b) => b.page.updated - a.page.updated);

  const counts: Record<string, number> = {};
  for (const p of livePages())
    for (const t of p.tags ?? []) {
      if (!showDone && t.done) continue;
      counts[t.tag] = (counts[t.tag] ?? 0) + 1;
      if (t.due) counts.due = (counts.due ?? 0) + 1;
    }

  return (
    <aside className="side-panel">
      <div className="side-head">
        <h2>Tagged notes</h2>
        <button className="close" onClick={onClose} title="Close">
          <X />
        </button>
      </div>
      <div className="chips">
        <button className={!filter ? 'on' : ''} onClick={() => setFilter(null)}>
          All
        </button>
        <button className={filter === 'due' ? 'on' : ''} onClick={() => setFilter(filter === 'due' ? null : 'due')}>
          📅 Due
          {counts.due ? <span className="count">{counts.due}</span> : null}
        </button>
        {ALL_TAGS.map((t) => (
          <button key={t.id} className={filter === t.id ? 'on' : ''} onClick={() => setFilter(filter === t.id ? null : t.id)}>
            <span className={`tag-icon ${t.id}`}>{t.icon}</span> {t.label}
            {counts[t.id] ? <span className="count">{counts[t.id]}</span> : null}
          </button>
        ))}
      </div>
      <div className="side-tools">
        <input type="search" placeholder="Filter" value={q} onChange={(e) => setQ(e.target.value)} />
        <label>
          <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} /> Completed to-dos
        </label>
      </div>
      <div className="side-body">
        {filter === 'due' ? (
          <DueList showDone={showDone} query={query} onOpenPage={onOpenPage} />
        ) : (
          <>
        {groups.length === 0 && (
          <div className="empty">
            Nothing tagged yet. Put the cursor in a line and use the 🏷 button (or Ctrl+2 … Ctrl+6), or make a to-do
            list with Ctrl+1.
          </div>
        )}
        {groups.map(({ page, items }) => (
          <div key={page.id} className="tag-group">
            <button className="tag-page" onClick={() => onOpenPage(page.id)}>
              <span className="r-title">{page.name || 'Untitled Page'}</span>
              <span className="r-path">{pathOf(page.id)}</span>
            </button>
            {items.map((t, i) => {
              const info = tagInfo(t.tag);
              return (
                <button key={i} className={`tag-line ${t.done ? 'done' : ''}`} onClick={() => onOpenPage(page.id)}>
                  <span className={`tag-icon ${t.tag}`}>{t.tag === 'todo' && t.done ? '☑' : (info?.icon ?? '•')}</span>
                  <span className="tag-text">{t.text}</span>
                  {t.due && <span className={`due-chip ${t.done ? '' : dueState(t.due)}`}>{dueLabel(t.due)}</span>}
                </button>
              );
            })}
          </div>
        ))}
          </>
        )}
      </div>
    </aside>
  );
}

const DUE_GROUPS: { state: DueState; title: string }[] = [
  { state: 'overdue', title: 'Overdue' },
  { state: 'today', title: 'Today' },
  { state: 'soon', title: 'Next 7 days' },
  { state: 'later', title: 'Later' },
];

/** To-dos with a due date from every page, soonest first, grouped into overdue / today / this week / later. */
function DueList({ showDone, query, onOpenPage }: { showDone: boolean; query: string; onOpenPage: (id: string) => void }) {
  const items = livePages()
    .flatMap((p) => (p.tags ?? []).filter((t) => t.due).map((t) => ({ page: p, t, due: t.due! })))
    .filter(({ page, t }) => (showDone || !t.done) && (!query || t.text.toLowerCase().includes(query) || (page.name || '').toLowerCase().includes(query)))
    .sort((a, b) => a.due.localeCompare(b.due));
  if (!items.length) {
    return (
      <>
        <ReminderSettings />
        <div className="empty">
          No to-dos with a due date. Put the cursor in a to-do and use 📅 on the Home tab, or type /due.
        </div>
      </>
    );
  }
  return (
    <>
      <ReminderSettings />
      {DUE_GROUPS.map(({ state, title }) => {
        const group = items.filter((x) => dueState(x.due) === state);
        if (!group.length) return null;
        return (
          <div key={state} className={`tag-group due-group ${state}`}>
            <div className="due-head">{title}</div>
            {group.map(({ page, t, due }, i) => (
              <button key={`${page.id}-${i}`} className={`tag-line ${t.done ? 'done' : ''}`} onClick={() => onOpenPage(page.id)}>
                <span className="tag-icon todo">{t.done ? '☑' : '☐'}</span>
                <span className="tag-text">
                  {t.text}
                  <span className="r-path"> · {page.name || 'Untitled Page'}</span>
                </span>
                <span className={`due-chip ${t.done ? '' : state}`}>{dueLabel(due)}</span>
              </button>
            ))}
          </div>
        );
      })}
    </>
  );
}

const KIND_LABEL = { notebook: 'Notebook', section: 'Section', page: 'Page' } as const;

/** Deleted notebooks, sections and pages; each can be restored for TRASH_DAYS days. */
export function RecycleBin({ onClose }: { onClose: () => void }) {
  useNodes();
  const [now] = useState(Date.now);
  const items = trashed();
  const where = (n: NodeData) => {
    if (n.kind === 'page') return pathOf(n.id);
    if (n.kind === 'section') return getNode(n.parent)?.name ?? '';
    return '';
  };
  const daysLeft = (n: NodeData) => Math.max(0, Math.ceil(TRASH_DAYS - (now - (n.deleted ?? 0)) / 86400_000));

  return (
    <div className="dialog-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog bin" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
        <h2>Recycle bin</h2>
        <p className="muted">Deleted items stay here for {TRASH_DAYS} days, then they are removed for good.</p>
        <div className="bin-list">
          {items.length === 0 && <div className="empty">The recycle bin is empty.</div>}
          {items.map((n) => (
            <div key={n.id} className="bin-row">
              <div className="bin-name">
                <span className="r-title">{n.name || `Untitled ${KIND_LABEL[n.kind]}`}</span>
                <span className="r-path">
                  {KIND_LABEL[n.kind]}
                  {where(n) ? ` in ${where(n)}` : ''} · {daysLeft(n)} days left
                </span>
              </div>
              <button onClick={() => restoreNode(n.id)}>
                Restore
              </button>
              <button
                className="danger"
                onClick={() => window.confirm(`Delete "${n.name || 'Untitled'}" for good?`) && void deleteNode(n.id)}
              >
                Delete
              </button>
            </div>
          ))}
        </div>
        <div className="dialog-actions">
          {items.length > 0 && (
            <button
              className="danger"
              onClick={() => {
                if (window.confirm('Delete everything in the recycle bin for good?')) {
                  for (const n of items) void deleteNode(n.id);
                }
              }}
            >
              Empty recycle bin
            </button>
          )}
          <span className="spacer" />
          <button className="primary" autoFocus onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

/** Pick a new section for a page (it takes its subpages along), or a new notebook for a section. */
export function MoveDialog({ node, onClose, onMoved }: { node: NodeData; onClose: () => void; onMoved: (n: NodeData) => void }) {
  useNodes();
  // Pages do not move into or out of a password-protected section (their content is sealed with its password).
  const allowed = (target: string) =>
    target !== node.parent && !(node.kind === 'page' && (getNode(target)?.lock || getNode(node.parent)?.lock));
  const pick = (parent: string) => {
    moveTo(node.id, parent);
    onClose();
    const moved = getNode(node.id);
    if (moved) onMoved(moved);
  };
  return (
    <div className="dialog-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog move" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
        <h2>Move “{node.name || 'Untitled'}” to…</h2>
        <div className="bin-list">
          {children(null, 'notebook').map((nb) =>
            node.kind === 'section' ? (
              <button key={nb.id} className="move-row" disabled={!allowed(nb.id)} onClick={() => pick(nb.id)}>
                <span className="swatch" style={{ background: nb.color }} /> {nb.name || 'Untitled'}
              </button>
            ) : (
              <div key={nb.id}>
                <div className="move-nb">
                  <span className="swatch" style={{ background: nb.color }} /> {nb.name || 'Untitled'}
                </div>
                {children(nb.id, 'section').map((s) => (
                  <button key={s.id} className="move-row sub" disabled={!allowed(s.id)} onClick={() => pick(s.id)}>
                    <span className="swatch" style={{ background: s.color }} /> {s.name || 'Untitled'}
                  </button>
                ))}
              </div>
            ),
          )}
        </div>
        <div className="dialog-actions">
          <span className="spacer" />
          <button autoFocus onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}


/** Turn the daily due-date reminder on or off for this device, and pick its time. */
function ReminderSettings() {
  const r = reminderStore.use();
  const [msg, setMsg] = useState<{ text: string; isError: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const blocked = canNotify() && Notification.permission === 'denied';
  return (
    <div className="reminders">
      <label className="reminder-toggle">
        <input
          type="checkbox"
          disabled={busy}
          checked={r.on && !blocked}
          onChange={async (e) => {
            setBusy(true);
            try {
              if (!e.target.checked) {
                setMsg(null);
                await disableReminders();
              } else {
                const err = await enableReminders();
                setMsg(err ? { text: err, isError: true } : null);
              }
            } finally {
              setBusy(false);
            }
          }}
        />
        {r.on && !blocked ? <BellRing /> : <Bell />} Remind me on this device at
      </label>
      <input
        type="time"
        value={r.time}
        onChange={(e) => /^\d\d:\d\d$/.test(e.target.value) && setReminders({ time: e.target.value })}
      />
      {(msg || blocked) && (
        <div className={`reminder-msg ${msg && !msg.isError && !blocked ? 'muted' : ''}`}>
          {blocked ? 'Notifications are blocked for this site. Allow them in the browser’s site settings.' : msg?.text}
        </div>
      )}
      {r.on && !msg?.isError && !blocked && (
        <div className="reminder-msg muted">
          {r.push ? (
            <>
              Once a day, a notification lists the to-dos due that day or overdue, even when the app is closed.{' '}
              <button
                className="link-btn"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    const err = await testPush();
                    setMsg(err ? { text: err, isError: true } : { text: 'Test sent: it should appear in a few seconds.', isError: false });
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Send a test
              </button>
            </>
          ) : (
            'Once a day, a notification lists the to-dos due that day or overdue, while the app is open or running in the background.'
          )}
        </div>
      )}
    </div>
  );
}
