import { useEffect, useRef, useState } from 'react';
import { nanoid } from 'nanoid';
import { closePage, indexPage, libraryPending, loadLibrary, openPage, pageBlocks } from '../store/docs';
import { createQuickNote, getNode, inboxSection, seedIfEmpty } from '../store/library';
import { shareContent } from '../store/capture';
import { fillFragment } from '../store/templates';
import type { JSONContent } from '@tiptap/core';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Quick capture: a small window (opened with a keyboard shortcut from anywhere in Windows, see the
 * Sync and settings dialog) with just a box to type in. The note goes to the quick notes section.
 */
export function CaptureApp() {
  const [ready, setReady] = useState(false);
  const [targetLabel, setTargetLabel] = useState('');
  const [text, setText] = useState('');
  const [state, setState] = useState<'edit' | 'saving' | 'saved'>('edit');
  const [error, setError] = useState('');
  const area = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    document.title = 'Quick note';
    loadLibrary()
      .then(() => {
        seedIfEmpty();
        const sec = inboxSection();
        const nb = getNode(sec.parent);
        setTargetLabel(`${nb?.name ?? ''} › ${sec.name}`);
        setReady(true);
      })
      .catch((e) => setError(String(e?.message ?? e)));
  }, []);

  useEffect(() => {
    if (ready && state === 'edit') area.current?.focus();
  }, [ready, state]);

  const save = async () => {
    const t = text.trim();
    if (!t || state !== 'edit') return;
    setError('');
    setState('saving');
    try {
      const [first, ...rest] = t.split(/\r?\n/);
      const firstLine = first.trim();
      const title = firstLine.slice(0, 120);
      const restBody = rest.join('\n').trim();
      const body = !restBody && firstLine.length > 120 ? firstLine : restBody;
      const content = body ? (shareContent(body, '') as JSONContent[] | null) : null;
      const page = createQuickNote(title);
      const h = openPage(page.id);
      try {
        await h.ready;
        if (content) {
          const id = nanoid(10);
          h.doc.transact(() => {
            fillFragment(h.doc, id, content);
            pageBlocks(h.doc).set(id, { id, type: 'text', x: 40, y: 40, w: 520 });
          });
          indexPage(page.id, h.doc, true);
        }
        // Sent to the server before the window closes (it is also kept on this device either way).
        if (h.sync) {
          await h.sync.synced(4000);
          for (let i = 0; i < 30 && h.sync.provider.hasUnsyncedChanges; i++) await wait(100);
        }
        for (let i = 0; i < 30 && libraryPending(); i++) await wait(100);
      } finally {
        closePage(page.id);
      }
      setState('saved');
      await wait(700);
      window.close();
    } catch (e) {
      setError((e as Error).message);
      setState('edit');
    }
  };

  if (!ready && error) return <div className="boot">Could not save: {error}</div>;
  return (
    <div className="capture">
      <div className="capture-head">
        Quick note
        <span className="muted"> → {targetLabel || '…'}</span>
      </div>
      {state === 'saved' ? (
        <div className="capture-done">Saved. You can close this window.</div>
      ) : (
        <>
          {error && <div className="form-error">Could not save: {error}</div>}
          <textarea
            ref={area}
            autoFocus
            placeholder="Type a note. The first line is its title."
            value={text}
            disabled={!ready || state !== 'edit'}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                void save();
              }
              if (e.key === 'Escape' && !text.trim()) window.close();
            }}
          />
          <div className="capture-actions">
            <a className="link-btn" href={import.meta.env.BASE_URL} target="_blank" rel="noopener">
              Open The Notes, Somewhere
            </a>
            <span className="spacer" />
            <button className="primary" disabled={!ready || !text.trim() || state !== 'edit'} onClick={() => void save()}>
              {state === 'saving' ? 'Saving…' : 'Save'} <kbd>Ctrl+Enter</kbd>
            </button>
          </div>
        </>
      )}
    </div>
  );
}
