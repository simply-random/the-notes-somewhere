import { useEffect, useRef, useState } from 'react';
import { loadLibrary, syncAllPages, useNodes } from './store/docs';
import { syncPendingBlobs } from './store/blobs';
import { isLocked } from './store/lock';
import { onOnline } from './store/sync';
import { children, createNode, createQuickNote, getNode, inboxSection, isTrashed, purgeTrash, seedIfEmpty, touchRecent } from './store/library';
import { historyStore, openHistory, printPages, printStore, setPendingCapture } from './store/hooks';
import { PageList, Sidebar } from './components/NavPanes';
import { PageView } from './components/PageView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Toolbar } from './components/Toolbar';
import { TaggedNotes } from './components/Panels';
import { HistoryDialog } from './components/History';
import { PrintView } from './components/PrintView';
import { SuggestMenu } from './components/SuggestMenu';
import { shareContent } from './store/capture';
import { showDueList, showDueStore, startReminders } from './store/reminders';
import { openDailyNote } from './store/daily';
import { Loader } from './components/Loader';

interface Selection {
  nb: string | null;
  sec: string | null;
  page: string | null;
}

const SEL_KEY = 'notes-selection';
const NARROW = '(max-width: 820px)';

function loadSelection(): Selection {
  try {
    return { nb: null, sec: null, page: null, ...JSON.parse(localStorage.getItem(SEL_KEY) || '{}') };
  } catch {
    return { nb: null, sec: null, page: null };
  }
}

/** The page shown for a selection: the one picked, or the first item at each level. */
function resolve(sel: Selection) {
  const notebooks = children(null, 'notebook');
  const nb = notebooks.find((n) => n.id === sel.nb) ?? notebooks[0];
  const sections = nb ? children(nb.id, 'section') : [];
  const sec = sections.find((s) => s.id === sel.sec) ?? sections[0];
  const pages = sec ? children(sec.id, 'page') : [];
  const page = pages.find((p) => p.id === sel.page) ?? pages[0];
  return { nb, sec, page };
}

const currentPageId = (sel: Selection) => resolve(sel).page?.id ?? null;
const closePrint = () => printPages(null);

export default function App() {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<Selection>(loadSelection);
  const [navOpen, setNavOpen] = useState(() => !window.matchMedia(NARROW).matches);
  const [tagsOpen, setTagsOpen] = useState(false);
  const historyPage = historyStore.use();
  const printJob = printStore.use();
  // A clicked reminder opens the Tagged panel on its Due list (a new key starts the panel afresh).
  const [tagsView, setTagsView] = useState({ key: 0, due: false });
  const dueAsk = showDueStore.use();
  const [seenDueAsk, setSeenDueAsk] = useState(dueAsk);
  if (dueAsk !== seenDueAsk) {
    setSeenDueAsk(dueAsk);
    setTagsView((v) => ({ key: v.key + 1, due: true }));
    setTagsOpen(true);
  }
  useNodes();

  /** A new page in the quick notes section, opened at once (with shared text, when there is some). */
  const quickNote = (name = '', content?: unknown) => {
    const p = createQuickNote(name);
    if (content) setPendingCapture(p.id, content);
    const s = getNode(p.parent);
    if (s) setSel({ nb: s.parent, sec: s.id, page: p.id });
    if (window.matchMedia(NARROW).matches) setNavOpen(false);
  };

  useEffect(() => {
    let alive = true;
    loadLibrary()
      .then(() => {
        if (!alive) return;
        seedIfEmpty();
        void purgeTrash();
        const u = new URL(location.href);
        const shared = u.pathname.endsWith('/share-target');
        if (!shared && u.searchParams.has('due')) {
          history.replaceState(null, '', import.meta.env.BASE_URL + location.hash);
          showDueList();
        } else if (shared || u.searchParams.has('quick-note')) {
          history.replaceState(null, '', import.meta.env.BASE_URL + location.hash);
          if (!shared) quickNote();
          else {
            const title = u.searchParams.get('title') ?? '';
            const text = u.searchParams.get('text') ?? '';
            const url = u.searchParams.get('url') ?? '';
            quickNote(title.trim().slice(0, 120), shareContent(text, url));
          }
        }
        setReady(true);
      })
      .catch((e) => alive && setError(String(e?.message ?? e)));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Page links (#page/<id>): from links in notes, and from links copied with "Copy link to page".
  useEffect(() => {
    if (!ready) return;
    const go = () => {
      const m = /^#page\/([A-Za-z0-9_-]+)$/.exec(location.hash);
      if (!m) return;
      history.replaceState(null, '', location.pathname + location.search);
      const p = getNode(m[1]);
      if (!p || p.kind !== 'page') window.alert('That page no longer exists.');
      else if (isTrashed(p.id)) window.alert('That page is in the recycle bin.');
      else {
        const s = getNode(p.parent);
        if (s) setSel({ nb: s.parent, sec: s.id, page: p.id });
        if (window.matchMedia(NARROW).matches) setNavOpen(false);
      }
    };
    go();
    window.addEventListener('hashchange', go);
    return () => window.removeEventListener('hashchange', go);
  }, [ready]);

  useEffect(() => {
    localStorage.setItem(SEL_KEY, JSON.stringify(sel));
  }, [sel]);

  /** Today's daily note (made from the daily template the first time today). */
  const dailyNote = () => {
    void openDailyNote()
      .then((p) => {
        const s = getNode(p.parent);
        if (s) setSel({ nb: s.parent, sec: s.id, page: p.id });
        if (window.matchMedia(NARROW).matches) setNavOpen(false);
      })
      .catch((e) => window.alert(String(e?.message ?? e)));
  };

  const keyState = useRef({ sel, quickNote, dailyNote });
  useEffect(() => {
    keyState.current = { sel, quickNote, dailyNote };
  });

  // Ctrl+Alt+N: new quick note. Ctrl+Alt+D: today's daily note. Ctrl+P: print the open page (laid out for paper, not the app's screen).
  useEffect(() => {
    if (!ready) return;
    const key = (e: KeyboardEvent) => {
      if (document.querySelector('.dialog-back, .print-view')) return;
      if (e.ctrlKey && e.altKey && !e.shiftKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        keyState.current.quickNote();
      }
      if (e.ctrlKey && e.altKey && !e.shiftKey && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        keyState.current.dailyNote();
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'p' && !printStore.get()) {
        const id = currentPageId(keyState.current.sel);
        if (!id || isLocked(id)) return;
        e.preventDefault();
        printPages({ ids: [id], title: getNode(id)?.name || 'Untitled Page' });
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [ready]);

  // With sync on: exchange every page and binary blob with the server now and each time the connection returns.
  useEffect(() => {
    if (!ready) return;
    void syncAllPages();
    void syncPendingBlobs();
    return onOnline(() => {
      void syncAllPages();
      void syncPendingBlobs();
    });
  }, [ready]);

  // Due-date reminders and the count on the app icon.
  useEffect(() => (ready ? startReminders() : undefined), [ready]);

  // Remember opened pages on this device for the quick switcher's recent list.
  const resolvedPage = ready ? currentPageId(sel) : null;
  useEffect(() => {
    if (resolvedPage) touchRecent(resolvedPage);
  }, [resolvedPage]);

  if (error) return <div className="boot">Could not open local storage: {error}</div>;
  if (!ready) return <div className="boot"><Loader label="Loading notes" /></div>;

  const { nb, sec, page } = resolve(sel);

  const closeNavIfNarrow = () => {
    if (window.matchMedia(NARROW).matches) setNavOpen(false);
  };

  const openPage = (pageId: string) => {
    const p = getNode(pageId);
    if (!p) return;
    const s = getNode(p.parent);
    if (!s) return;
    setSel({ nb: s.parent, sec: s.id, page: p.id });
    closeNavIfNarrow();
  };

  /** From the quick switcher: a page with that title in the open section (or the quick notes section). */
  const createPage = (name: string) => {
    // Not into a locked section: that page would never be saved or unsealed.
    const p = createNode('page', (sec && !isLocked(sec.id) ? sec : inboxSection()).id, name);
    openPage(p.id);
  };

  return (
    <div className={`app ${navOpen ? 'nav-open' : ''}`}>
      <Toolbar
        currentPageId={page?.id ?? null}
        onToggleNav={() => setNavOpen((o) => !o)}
        onOpenPage={openPage}
        onCreatePage={createPage}
        onShowTags={() => {
          setTagsView((v) => ({ key: v.key + 1, due: false }));
          setTagsOpen((o) => !o);
        }}
        onQuickNote={() => quickNote()}
        onDailyNote={dailyNote}
      />
      <main className="main">
        <div className="nav">
          <Sidebar
            notebookId={nb?.id ?? null}
            sectionId={sec?.id ?? null}
            pageId={page?.id ?? null}
            onSelectNotebook={(id) => setSel({ nb: id, sec: null, page: null })}
            onSelectSection={(nbId, secId) => setSel({ nb: nbId, sec: secId, page: null })}
            onOpenPage={openPage}
          />
          <PageList sectionId={sec?.id ?? null} pageId={page?.id ?? null} onSelectPage={openPage} />
        </div>
        {page ? (
          <ErrorBoundary key={page.id}>
            <PageView pageId={page.id} />
          </ErrorBoundary>
        ) : (
          <div className="page-view empty-page">{sec ? 'Add a page with “+ Page”.' : 'Add a section to this notebook.'}</div>
        )}
        {tagsOpen && (
          <TaggedNotes
            key={tagsView.key}
            initialFilter={tagsView.due ? 'due' : null}
            onOpenPage={(id) => {
              openPage(id);
              if (window.matchMedia(NARROW).matches) setTagsOpen(false);
            }}
            onClose={() => setTagsOpen(false)}
          />
        )}
      </main>
      <SuggestMenu />
      {historyPage && <HistoryDialog key={historyPage} pageId={historyPage} onClose={() => openHistory(null)} />}
      {printJob && <PrintView job={printJob} onClose={closePrint} />}
    </div>
  );
}
