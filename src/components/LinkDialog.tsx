import { useMemo, useState } from 'react';
import type { Editor } from '@tiptap/react';
import { getNode, livePages, pathOf } from '../store/library';
import { pageHref, pageIdFromHref } from '../editor/extensions';

/** Adds `https://` to bare addresses such as example.com; rejects unsafe schemes. */
function normalize(href: string): string {
  const h = href.trim();
  if (!h) return '';
  if (h.startsWith('#')) return h;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(h);
  if (scheme) {
    if (/^(https?|mailto|tel)$/i.test(scheme[1])) return h;
    if (/^[\w.-]+:\d+([/?#]|$)/.test(h)) return /^(localhost|127\.0\.0\.1):/i.test(h) ? `http://${h}` : `https://${h}`;
    return '';
  }
  if (/^[\w-]+(\.[\w-]+)+/.test(h)) return `https://${h}`;
  return h;
}

/** Ctrl+K: link the selection (or new text) to a web address or to another page. */
export function LinkDialog({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const existing: string = editor.getAttributes('link').href ?? '';
  const { from, to } = editor.state.selection;
  const hasSelection = from !== to;
  const existingPage = pageIdFromHref(existing);
  const [href, setHref] = useState(existingPage ? '' : existing);
  const [pageId, setPageId] = useState<string | null>(existingPage);
  const [label, setLabel] = useState('');
  const needsLabel = !hasSelection && !existing;

  const matches = useMemo(() => {
    const q = href.trim().toLowerCase();
    const pages = livePages();
    const found = q ? pages.filter((p) => (p.name || 'Untitled Page').toLowerCase().includes(q)) : [...pages].sort((a, b) => b.updated - a.updated);
    return found.slice(0, 8);
  }, [href]);

  const close = (refocus: boolean) => {
    onClose();
    if (refocus && !editor.isDestroyed) editor.commands.focus();
  };

  const apply = (target: string, pageName?: string) => {
    if (!target || editor.isDestroyed) return close(true);
    const chain = editor.chain().focus();
    if (existing && !hasSelection) chain.extendMarkRange('link').setLink({ href: target }).run();
    else if (hasSelection) chain.setLink({ href: target }).run();
    else {
      const text = label.trim() || pageName || target;
      chain.insertContent({ type: 'text', text, marks: [{ type: 'link', attrs: { href: target } }] }).run();
    }
    onClose();
  };

  const submit = () => {
    if (pageId) apply(pageHref(pageId), getNode(pageId)?.name || 'Untitled Page');
    else apply(normalize(href));
  };

  return (
    <div className="dialog-back" onMouseDown={(e) => e.target === e.currentTarget && close(true)}>
      <form
        className="dialog link-dialog"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        onKeyDown={(e) => e.key === 'Escape' && close(true)}
      >
        <h2>Link</h2>
        {needsLabel && (
          <label>
            Text to show
            <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Same as the address" />
          </label>
        )}
        <label>
          Web address, or search for a page
          <input
            autoFocus
            value={pageId ? getNode(pageId)?.name || 'Untitled Page' : href}
            placeholder="https://… or a page title"
            onChange={(e) => {
              setPageId(null);
              setHref(e.target.value);
            }}
          />
        </label>
        <div className="link-pages">
          {matches.map((p) => (
            <button
              type="button"
              key={p.id}
              className={p.id === pageId ? 'on' : ''}
              onClick={() => apply(pageHref(p.id), p.name || 'Untitled Page')}
            >
              <span className="r-title">{p.name || 'Untitled Page'}</span>
              <span className="r-path">{pathOf(p.id)}</span>
            </button>
          ))}
          {matches.length === 0 && <div className="empty">No page with that title: the text is used as a web address.</div>}
        </div>
        <div className="dialog-actions">
          {existing && (
            <button
              type="button"
              className="danger"
              onClick={() => {
                if (!editor.isDestroyed) editor.chain().focus().extendMarkRange('link').unsetLink().run();
                onClose();
              }}
            >
              Remove link
            </button>
          )}
          <span className="spacer" />
          <button type="button" onClick={() => close(true)}>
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
