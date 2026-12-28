import { useEffect, useState } from 'react';
import { useSyncState, type SyncStatus } from '../store/sync';
import { captureSetupScript } from '../store/capture';
import { setTheme, themeStore, type ThemeMode } from '../store/theme';

const LABEL: Record<SyncStatus, string> = {
  connecting: 'Connecting…',
  online: 'Synced',
  offline: 'Offline',
};

/** Toolbar dot showing the sync state; click it for the settings. */
export function SyncControl() {
  const s = useSyncState();
  const [open, setOpen] = useState(false);
  let text = LABEL[s.status];
  if (s.status === 'online' && s.progress) text = `Syncing ${s.progress.done}/${s.progress.total}`;
  else if (s.status === 'online' && s.pending) text = 'Saving…';
  else if (s.status === 'offline') text = 'Offline: saved here';
  return (
    <>
      <button className={`sync-pill ${s.status}`} onClick={() => setOpen(true)} title="Sync and settings">
        <span className="dot" />
        <span className="sync-text">{text}</span>
      </button>
      {open && <SyncDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function SyncDialog({ onClose }: { onClose: () => void }) {
  const s = useSyncState();
  const theme = themeStore.use();
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  return (
    <div className="dialog-back" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" role="dialog" aria-label="Sync and settings">
        <h2>Sync and settings</h2>
        <p className="muted">
          Notes are always kept on this device, and sent to the server this app came from, so they appear on your other devices. Edits made
          offline are sent when the connection comes back.
        </p>
        <p className="muted">Status: {LABEL[s.status]}</p>
        <div className="theme-row">
          <span className="muted">Appearance</span>
          <div className="theme-btns" role="group" aria-label="Appearance">
            {(['system', 'light', 'dark'] as ThemeMode[]).map((m) => (
              <button key={m} type="button" className={theme === m ? 'on' : ''} onClick={() => setTheme(m)}>
                {m[0].toUpperCase() + m.slice(1)}
              </button>
            ))}
          </div>
        </div>
        <QuickCaptureSetup />
        <div className="dialog-actions">
          <span className="spacer" />
          <button className="primary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

/** How to get a quick note window with a keyboard shortcut from anywhere in Windows. */
function QuickCaptureSetup() {
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);
  if (!/Windows/.test(navigator.userAgent)) return null;
  return (
    <div className="capture-setup">
      <button className="link-btn" onClick={() => setOpen((o) => !o)}>
        {open ? '▾' : '▸'} Quick notes from anywhere in Windows (Ctrl+Alt+Q)
      </button>
      {open && (
        <>
          <p className="muted small">
            Adds a Start menu shortcut that opens a small note window when you press Ctrl+Alt+Q, whatever app you are in. The note goes to
            your quick notes section. Copy the setup command, open <b>Windows PowerShell</b> (Start menu), paste it and press Enter. To use
            other keys, change “Shortcut key” in the shortcut’s Properties.
          </p>
          <button
            onClick={() => {
              const text = captureSetupScript();
              if (navigator.clipboard?.writeText) {
                navigator.clipboard
                  .writeText(text)
                  .then(() => setCopied(true))
                  .catch(() => window.prompt('Copy this command:', text));
              } else {
                window.prompt('Copy this command:', text);
              }
            }}
          >
            {copied ? 'Copied ✓' : 'Copy setup command'}
          </button>
        </>
      )}
    </div>
  );
}
