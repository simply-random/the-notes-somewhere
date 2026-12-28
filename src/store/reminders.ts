import { createStore } from './hooks';
import { livePages } from './library';
import { api } from './api';
import { hasServer } from './sync';
import { dueState, isoDate } from '../editor/due';

/**
 * Reminders for to-dos with a due date, per device: once a day, at the chosen time (or as soon as the
 * app runs after it), one notification lists the open to-dos due today or earlier. Clicking it opens the
 * Due list. The installed app's icon also shows how many there are (where the system supports badges).
 *
 * Where the browser supports push, the server sends the reminder (server/push.mjs), so it arrives even
 * when the app is closed; this device then doesn't show its own. Otherwise the app has to be running
 * (open, or in the background) for the notification to appear.
 */

export interface ReminderSettings {
  on: boolean;
  /** HH:MM, local time. */
  time: string;
  /** The day (YYYY-MM-DD) the last reminder was shown. */
  shown?: string;
  /** Set while the server sends this device its reminders by push: the push subscription's address. */
  push?: string;
}

const KEY = 'notes-reminders';

function load(): ReminderSettings {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || '{}');
    return {
      on: s.on === true,
      time: /^\d\d:\d\d$/.test(s.time) ? s.time : '09:00',
      shown: typeof s.shown === 'string' ? s.shown : undefined,
      push: typeof s.push === 'string' ? s.push : undefined,
    };
  } catch {
    return { on: false, time: '09:00' };
  }
}

export const reminderStore = createStore<ReminderSettings>(load());

export function setReminders(patch: Partial<ReminderSettings>): void {
  const prev = reminderStore.get();
  const next = { ...prev, ...patch };
  reminderStore.set(next);
  localStorage.setItem(KEY, JSON.stringify(next));
  // A new time goes to the server too (after typing settles).
  if (next.push && patch.time && patch.time !== prev.time) {
    clearTimeout(timeTimer);
    timeTimer = setTimeout(() => void subscribePush().catch((e) => console.warn('Updating the reminder time failed:', e.message)), 800);
  }
}
let timeTimer: ReturnType<typeof setTimeout> | undefined;

// ---- Push (reminders sent by the server) ----

export const canPush = () => 'serviceWorker' in navigator && 'PushManager' in window && hasServer();

function keyBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const b64 = (b64url + '='.repeat((4 - (b64url.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const s = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(s.length));
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

async function registration(): Promise<ServiceWorkerRegistration> {
  const reg = await Promise.race([navigator.serviceWorker.ready, new Promise<null>((r) => setTimeout(() => r(null), 8000))]);
  if (!reg) throw new Error('The app is not installed for offline use yet. Reload the page and try again.');
  return reg;
}

/** Signs this device up for reminders from the server (or updates its time and time zone). */
export async function subscribePush(): Promise<void> {
  const reg = await registration();
  const { key } = await api<{ key: string }>('/api/push/key', undefined, 'Reminders from the server');
  const appKey = keyBytes(key);
  let sub = await reg.pushManager.getSubscription();
  // Made with another server key (a new key pair on the server): start again.
  const old = sub?.options.applicationServerKey;
  if (sub && old && new Uint8Array(old).join() !== appKey.join()) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: appKey });
  const s = reminderStore.get();
  if (!s.on) return;
  await api('/api/push/subscribe', {
    subscription: sub.toJSON(),
    time: s.time,
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    sentToday: s.shown === isoDate(new Date()),
  });
  if (reminderStore.get().on && reminderStore.get().push !== sub.endpoint) setReminders({ push: sub.endpoint });
}

async function unsubscribePush(): Promise<void> {
  clearTimeout(timeTimer);
  const endpoint = reminderStore.get().push;
  setReminders({ push: undefined });
  if (!endpoint) return;
  await api('/api/push/unsubscribe', { endpoint }).catch(() => {});
  const reg = await navigator.serviceWorker?.getRegistration?.().catch(() => undefined);
  const sub = await reg?.pushManager?.getSubscription().catch(() => null);
  await sub?.unsubscribe().catch(() => {});
}

/** Asks the server for a test notification on this device. Returns an error message, or null. */
export async function testPush(): Promise<string | null> {
  const endpoint = reminderStore.get().push;
  if (!endpoint) return 'This device is not signed up for reminders from the server.';
  try {
    await api('/api/push/test', { endpoint });
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}

/** Turns reminders off on this device. */
export async function disableReminders(): Promise<void> {
  clearTimeout(timeTimer);
  setReminders({ on: false });
  await unsubscribePush();
}

export const canNotify = () => typeof Notification !== 'undefined';

/** Turns reminders on, asking for permission to show notifications. Returns an error message, or null. */
export async function enableReminders(): Promise<string | null> {
  if (!canNotify()) return 'This browser cannot show notifications. Install the app, or use Edge or Chrome.';
  const p = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
  if (p !== 'granted') return 'Notifications are blocked for this site. Allow them in the browser’s site settings, then try again.';
  // Today's reminder is due from the chosen time on; turning it on after that time shows it at once.
  setReminders({ on: true, shown: undefined });
  void checkReminders();
  if (canPush()) {
    try {
      await subscribePush();
    } catch (e) {
      return `Reminders are on while the app runs. Reminders while it is closed could not be set up: ${(e as Error).message}`;
    }
  }
  return null;
}

/** Open to-dos due today or earlier, most overdue first. */
export function dueNow(now = new Date()): { text: string; due: string; page: string }[] {
  return livePages()
    .flatMap((p) =>
      (p.tags ?? [])
        .filter((t) => t.due && !t.done && ['overdue', 'today'].includes(dueState(t.due, now)))
        .map((t) => ({ text: t.text, due: t.due!, page: p.name || 'Untitled Page' })),
    )
    .sort((a, b) => a.due.localeCompare(b.due));
}

/** The count on the installed app's icon. */
function updateBadge(n: number): void {
  const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
  if (n > 0) nav.setAppBadge?.(n).catch(() => {});
  else nav.clearAppBadge?.().catch(() => {});
}

async function notify(title: string, body: string): Promise<void> {
  const options: NotificationOptions = { body, tag: 'notes-due', icon: `${import.meta.env.BASE_URL}icon.svg`, data: { action: 'show-due' } };
  // Through the service worker where there is one (phones only show notifications that way).
  const reg = await navigator.serviceWorker?.getRegistration?.().catch(() => undefined);
  if (reg) return reg.showNotification(title, options);
  const n = new Notification(title, options);
  n.onclick = () => {
    window.focus();
    showDueList();
    n.close();
  };
}

/** Shows today's reminder if it is time and it has not been shown yet. Also updates the icon badge. */
export async function checkReminders(now = new Date()): Promise<void> {
  const items = dueNow(now);
  updateBadge(items.length);
  const s = reminderStore.get();
  const today = isoDate(now);
  if (!s.on || s.shown === today || !canNotify() || Notification.permission !== 'granted') return;
  const [h, m] = s.time.split(':').map(Number);
  if (now.getHours() * 60 + now.getMinutes() < h * 60 + m) return;
  // The server sends this device its reminder.
  if (!items.length || s.push) return;
  const overdue = items.filter((i) => i.due < today).length;
  const title = items.length === 1 ? '1 to-do is due' : `${items.length} to-dos are due`;
  const lines = items.slice(0, 4).map((i) => `• ${i.text}${i.due < today ? ' (overdue)' : ''}`);
  if (items.length > 4) lines.push(`and ${items.length - 4} more`);
  if (overdue && items.length > 1) lines.unshift(`${overdue} overdue`);
  try {
    await notify(title, lines.join('\n'));
    setReminders({ shown: today });
  } catch (err) {
    console.warn('Reminder failed:', err);
  }
}

/** Runs the reminder check now and every minute; returns a function that stops it. */
export function startReminders(): () => void {
  void checkReminders();
  // Keeps the server's copy of this device's subscription current (the browser may have renewed it).
  const s = reminderStore.get();
  if (s.on && s.push && canPush()) void subscribePush().catch((e) => console.warn('Reminder sign-up failed:', e.message));
  const timer = setInterval(() => void checkReminders(), 60_000);
  // A clicked notification (through the service worker) asks the app to show the Due list.
  const onMessage = (e: MessageEvent) => e.data?.type === 'show-due' && showDueList();
  navigator.serviceWorker?.addEventListener('message', onMessage);
  return () => {
    clearInterval(timer);
    navigator.serviceWorker?.removeEventListener('message', onMessage);
  };
}

/** Set to open the Tagged panel on its Due list (a clicked reminder). */
export const showDueStore = createStore(0);
export const showDueList = () => showDueStore.set(showDueStore.get() + 1);
