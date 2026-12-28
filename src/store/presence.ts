import { useEffect, useState } from 'react';
import { nanoid } from 'nanoid';

/**
 * Which other devices are on a page: each open page shares a small "awareness" state with the others on it
 * (through the sync server): the device's name and colour, the box being typed in, and its text
 * cursor (drawn by the editor). It is not stored anywhere.
 */

/** The awareness of a page's connection (y-protocols Awareness). */
export interface Awareness {
  clientID: number;
  getStates: () => Map<number, Record<string, unknown>>;
  getLocalState: () => Record<string, unknown> | null;
  setLocalStateField: (field: string, value: unknown) => void;
  on: (event: 'change' | 'update', f: () => void) => void;
  off: (event: 'change' | 'update', f: () => void) => void;
}

export interface PresenceUser {
  name: string;
  color: string;
  username: string;
}

const COLORS = ['#d4553f', '#d9822b', '#3fa36b', '#4a63c9', '#7b61c9', '#c2477a', '#1f9e9e', '#8a5a3c', '#b5a32a', '#2a7bd5'];

/** A colour of its own for each device. */
export function userColor(username: string): string {
  let h = 0;
  for (const c of username) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
}

const DEVICE_KEY = 'notes-device';

/** This device, as the others see it: there are no accounts, so it goes by the kind of device it is. */
export function localUser(): PresenceUser {
  let username = localStorage.getItem(DEVICE_KEY);
  if (!username) localStorage.setItem(DEVICE_KEY, (username = nanoid(8)));
  const kind = /iPhone|iPad|Android|Windows|Mac|Linux/.exec(navigator.userAgent)?.[0] ?? 'Other';
  return { name: `${kind} device`, color: userColor(username), username };
}

export interface Peer extends PresenceUser {
  clientId: number;
  /** The box being typed in. */
  block: string | null;
}

/** The other devices on the page. */
export function peersOf(aw: Awareness): Peer[] {
  const me = localUser().username;
  const byUser = new Map<string, Peer>();
  aw.getStates().forEach((st, clientId) => {
    if (clientId === aw.clientID) return;
    const u = st.user as Partial<PresenceUser> | undefined;
    if (!u?.username || !u.name) return;
    // Another window on this device counts too.
    const key = u.username === me ? `${u.username}#${clientId}` : u.username;
    const block = typeof st.block === 'string' ? st.block : null;
    const prev = byUser.get(key);
    if (!prev || (!prev.block && block)) byUser.set(key, { name: u.name, color: u.color ?? userColor(u.username), username: u.username, clientId, block });
  });
  return [...byUser.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The others on the page, kept up to date. */
export function usePeers(aw: Awareness | null): Peer[] {
  const [state, setState] = useState(() => ({ aw, list: aw ? peersOf(aw) : [] }));
  if (state.aw !== aw) setState({ aw, list: aw ? peersOf(aw) : [] });
  useEffect(() => {
    if (!aw) return;
    const f = () => setState({ aw, list: peersOf(aw) });
    aw.on('change', f);
    return () => aw.off('change', f);
  }, [aw]);
  return state.aw === aw ? state.list : [];
}

export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');
