import { LOCAL_ONLY } from '../store/mode';
import { useState } from 'react';
import { allNodes, type NodeData } from '../store/docs';
import { hasServer, isOnline } from '../store/sync';
import { changePassword, pagesOf, protectSection, removeProtection } from '../store/lock';

export type LockMode = 'protect' | 'change' | 'remove';

const MIN_LEN = 6;

/** Password-protect a section, change its password, or remove it. */
export function LockDialog({ section, mode, onClose }: { section: NodeData; mode: LockMode; onClose: () => void }) {
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState('');
  const pages = pagesOf(section.id, allNodes());
  // Pages are rewritten on the server too: that needs the connection.
  const needsServer = hasServer() && !isOnline();
  const busy = progress !== null;
  const name = section.name || 'Untitled';

  const go = async () => {
    setError('');
    if (mode !== 'remove') {
      if (pw.length < MIN_LEN) return setError(`Use at least ${MIN_LEN} characters.`);
      if (pw !== pw2) return setError('The two passwords are not the same.');
    }
    setProgress({ done: 0, total: pages.length });
    const step = (done: number, total: number) => setProgress({ done, total });
    try {
      if (mode === 'protect') await protectSection(section, pages, pw, step);
      else if (mode === 'change') await changePassword(section, pages, pw, step);
      else await removeProtection(section, pages, step);
      onClose();
    } catch (e) {
      setError((e as Error).message || 'That did not work. Try again.');
      setProgress(null);
    }
  };

  const title = mode === 'protect' ? `Password protect “${name}”` : mode === 'change' ? `Change the password of “${name}”` : `Remove the password from “${name}”`;
  return (
    <div className="dialog-back" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <form
        className="dialog lock-dialog"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void go();
        }}
        onKeyDown={(e) => e.key === 'Escape' && !busy && onClose()}
      >
        <h2>{title}</h2>
        {mode === 'protect' && (
          <>
            <p>
              The {pages.length} page{pages.length === 1 ? '' : 's'} of this section are encrypted with the password{LOCAL_ONLY ? '' : ', on this device and on the server'}.
              Anyone opening the section needs the password.
            </p>
            <ul className="muted small">
              <li>
                <b>If the password is forgotten, the pages cannot be recovered.</b> Nobody can reset it.
              </li>
              <li>Page titles stay visible. The pages are left out of search, Tagged notes and reminders.</li>
              {!LOCAL_ONLY && <li>Earlier versions of the pages (page history) are deleted from the server.</li>}
              <li>The section locks again after 10 minutes without use.</li>
            </ul>
          </>
        )}
        {mode === 'remove' && <p>The pages are stored unencrypted again, and show up in search once opened.</p>}
        {mode !== 'remove' && (
          <>
            <label>
              {mode === 'change' ? 'New password' : 'Password'}
              <input type="password" autoFocus autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} disabled={busy} />
            </label>
            <label>
              Type it again
              <input type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} disabled={busy} />
            </label>
          </>
        )}
        {needsServer && <div className="form-error">This needs the connection to the notes server. Connect and try again.</div>}
        {error && <div className="form-error">{error}</div>}
        {progress && (
          <div className="muted">
            Working on page {Math.min(progress.done + 1, progress.total)} of {progress.total}… Keep the app open.
          </div>
        )}
        <div className="dialog-actions">
          <span className="spacer" />
          <button type="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className={mode === 'remove' ? 'danger' : 'primary'} disabled={busy || needsServer}>
            {mode === 'protect' ? 'Protect' : mode === 'change' ? 'Change password' : 'Remove password'}
          </button>
        </div>
      </form>
    </div>
  );
}
