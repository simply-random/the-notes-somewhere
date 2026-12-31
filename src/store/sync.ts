import { useSyncExternalStore } from 'react';
import type * as Y from 'yjs';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { LOCAL_ONLY } from './mode';

/**
 * Optional sync with the notes server (server/index.mjs). IndexedDB stays the local copy, so the app
 * works offline; when online, each open doc also has a HocuspocusProvider. All of them share one
 * WebSocket. Yjs merges both ways, so edits made offline are sent when the connection comes back.
 */

/** The sync endpoint of the server this app was loaded from. */
const syncUrl = () => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/sync`;

/** Set once this device has reached a server: from then on, what must also change there waits for it. */
const SERVER_KEY = 'notes-has-server';
export const hasServer = (): boolean => !LOCAL_ONLY && localStorage.getItem(SERVER_KEY) === '1';

// ---- Status, for the toolbar indicator ----

export type SyncStatus = 'connecting' | 'online' | 'offline';

interface SyncState {
  status: SyncStatus;
  /** Docs with local changes the server has not confirmed yet. */
  pending: number;
  /** Background download of every page: done / total, or null when idle. */
  progress: { done: number; total: number } | null;
}

let state: SyncState = { status: 'connecting', pending: 0, progress: null };
const listeners = new Set<() => void>();
const pendingDocs = new Set<HocuspocusProvider>();

function setState(patch: Partial<SyncState>): void {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

export function setSyncProgress(progress: SyncState['progress']): void {
  setState({ progress });
}

export function useSyncState(): SyncState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}

const onlineListeners = new Set<() => void>();
/** Runs `f` each time the connection (re)opens. */
export function onOnline(f: () => void): () => void {
  onlineListeners.add(f);
  return () => onlineListeners.delete(f);
}

// ---- Providers ----

let socket: HocuspocusProviderWebsocket | null = null;
let noAnswer!: () => void;
/** Resolves when the first attempt to reach the server fails. */
export const firstAttemptFailed = new Promise<void>((r) => (noAnswer = r));

function getSocket(): HocuspocusProviderWebsocket {
  socket ??= new HocuspocusProviderWebsocket({
    url: syncUrl(),
    onStatus: ({ status }) => {
      if (status === 'connected') {
        localStorage.setItem(SERVER_KEY, '1');
        setState({ status: 'online' });
        onlineListeners.forEach((f) => f());
      } else setState({ status: status === 'connecting' ? 'connecting' : 'offline' });
    },
    onClose: () => noAnswer(),
  });
  return socket;
}

export interface SyncLink {
  provider: HocuspocusProvider;
  /** Resolves when the first exchange with the server finished, or after `ms` (offline). */
  synced: (ms: number) => Promise<boolean>;
  destroy: () => void;
}

/** Connects a doc to the server under `name`. Null in the build without a server. */
export function attachSync(name: string, doc: Y.Doc): SyncLink | null {
  if (LOCAL_ONLY) return null;
  const waiters = new Set<(ok: boolean) => void>();
  let destroyed = false;
  const provider = new HocuspocusProvider({
    websocketProvider: getSocket(),
    name,
    document: doc,
    onUnsyncedChanges: ({ number }) => {
      if (number > 0) pendingDocs.add(provider);
      else pendingDocs.delete(provider);
      setState({ pending: pendingDocs.size });
    },
  });
  provider.attach();
  const synced = (ms: number) =>
    destroyed
      ? Promise.resolve(false)
      : provider.isSynced
        ? Promise.resolve(true)
        : new Promise<boolean>((resolve) => {
            const done = (ok: boolean) => {
              waiters.delete(done);
              clearTimeout(timer);
              provider.off('synced', onSynced);
              resolve(ok);
            };
            const onSynced = () => done(true);
            const timer = setTimeout(() => done(false), ms);
            waiters.add(done);
            provider.on('synced', onSynced);
          });
  return {
    provider,
    synced,
    destroy: () => {
      destroyed = true;
      for (const done of [...waiters]) done(false);
      pendingDocs.delete(provider);
      setState({ pending: pendingDocs.size });
      provider.destroy();
    },
  };
}

export function isOnline(): boolean {
  return state.status === 'online';
}
