// Due-date reminders sent by the server (Web Push), so they arrive even when the app is closed.
//
// Each device that turns reminders on sends its push subscription, the time it wants the reminder and
// its time zone. Once a minute the server checks which devices have reached their time today, reads the
// to-dos with a due date (from the page entries in the notebooks), and sends one notification listing the ones due today or overdue.
//
// Notifications go through the browser maker's push service (Google, Microsoft, Mozilla, Apple), so the
// server needs to reach the internet. The contents are end-to-end encrypted for the device.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import webpush from 'web-push';
import * as Y from 'yjs';

/** The VAPID key pair: from the environment, else made once and kept in DATA_DIR/push-keys.json. */
function vapidKeys(env, dataDir) {
  if (env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY) return { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY };
  const file = join(dataDir, 'push-keys.json');
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  const keys = webpush.generateVAPIDKeys();
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(file, JSON.stringify(keys), { mode: 0o600 });
  console.log(`Push notifications: made a new key pair in ${file} (keep it; a new one means every device turns reminders on again).`);
  return keys;
}

/** Today's date (YYYY-MM-DD) and the time in minutes since midnight, in a time zone. */
export function localNow(tz, now = new Date()) {
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  } catch {
    parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  }
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

/** Open to-dos due on `today` or earlier in a tree's nodes (pages in the recycle bin left out). */
export function dueItems(nodes, today) {
  const trashed = (id) => {
    for (let n = nodes.get(id), i = 0; n && i < 4; n = n.parent ? nodes.get(n.parent) : undefined, i++) if (n.deleted) return true;
    return false;
  };
  const out = [];
  nodes.forEach((n, id) => {
    if (n?.kind !== 'page' || !Array.isArray(n.tags) || trashed(id)) return;
    for (const t of n.tags) if (typeof t?.due === 'string' && t.due && !t.done && t.due <= today) out.push({ text: String(t.text ?? ''), due: t.due, page: n.name || 'Untitled Page' });
  });
  return out;
}

/** The notification for a list of due to-dos (as the app shows it). */
export function reminderMessage(items, today) {
  items.sort((a, b) => a.due.localeCompare(b.due));
  const overdue = items.filter((i) => i.due < today).length;
  const title = items.length === 1 ? '1 to-do is due' : `${items.length} to-dos are due`;
  const lines = items.slice(0, 4).map((i) => `• ${i.text}${i.due < today ? ' (overdue)' : ''}`);
  if (items.length > 4) lines.push(`and ${items.length - 4} more`);
  if (overdue && items.length > 1) lines.unshift(`${overdue} overdue`);
  return { title, body: lines.join('\n'), count: items.length };
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_SUBS = 20;
const PUSH_HOST_SUFFIXES = [
  'fcm.googleapis.com',
  'android.googleapis.com',
  '.push.services.mozilla.com',
  '.notify.windows.com',
  '.push.apple.com',
  '.push.samsungosp.com',
];

function isValidTz(tz) {
  if (typeof tz !== 'string' || !/^[\w+\-/]{1,64}$/.test(tz)) return false;
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function isAllowedPushEndpoint(endpoint, env) {
  if (typeof endpoint !== 'string' || endpoint.length > 700) return false;
  let u;
  try {
    u = new URL(endpoint);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
  const host = u.hostname.toLowerCase();
  const extra = (env.PUSH_ALLOWED_HOSTS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return (
    extra.includes(host) ||
    PUSH_HOST_SUFFIXES.some((s) => (s.startsWith('.') ? host.endsWith(s) : host === s))
  );
}

/** `readDoc(name)` returns `{ doc, live }` (the sync server's copy, else a temporary stored Y.Doc) or null. */
export function openPush(db, env, dataDir, { readDoc }) {
  const keys = vapidKeys(env, dataDir);
  webpush.setVapidDetails(env.PUSH_SUBJECT || 'mailto:notes@example.com', keys.publicKey, keys.privateKey);

  /** Every open to-do due by `today`. */
  function dueNow(today) {
    const temp = [];
    const merged = new Map();
    const read = (name) => {
      const entry = readDoc(name);
      if (entry && !entry.live) temp.push(entry.doc);
      // Items in a doc of their own win over any stale library copy.
      entry?.doc.getMap('nodes').forEach((n, id) => merged.set(id, n));
      return entry?.doc;
    };
    try {
      read('library')
        ?.getMap('shared')
        .forEach((v, k) => read(`${v?.kind === 'section' ? 'section-' : v?.kind === 'page' ? 'sharepage-' : 'notebook-'}${k}`));
      return dueItems(merged, today);
    } finally {
      for (const d of temp) d.destroy();
    }
  }

  async function send(row, payload) {
    try {
      await webpush.sendNotification(JSON.parse(row.subscription), JSON.stringify(payload), { TTL: 6 * 3600, urgency: 'normal' });
      return true;
    } catch (err) {
      // The device unsubscribed, or the browser was reset: forget it.
      if (err.statusCode === 404 || err.statusCode === 410) db.run('DELETE FROM push WHERE endpoint = ?', row.endpoint);
      else console.error('Push failed:', err.statusCode ?? '', err.body || err.message);
      return false;
    }
  }

  let running = false;
  /** Sends the reminders whose time has come today. */
  async function tick(now = new Date()) {
    if (running) return;
    running = true;
    try {
      const rows = db.all('SELECT endpoint, subscription, time, tz, last_sent FROM push');
      for (const row of rows) {
        try {
          const { date, minutes } = localNow(row.tz, now);
          const [h, m] = row.time.split(':').map(Number);
          if (row.last_sent === date || minutes < h * 60 + m) continue;
          const items = dueNow(date);
          if (items.length) {
            const ok = await send(row, { type: 'due', tag: 'notes-due', ...reminderMessage(items, date) });
            if (!ok) continue;
          }
          db.run('UPDATE push SET last_sent = ? WHERE endpoint = ?', date, row.endpoint);
        } catch (err) {
          console.error('Reminder failed:', err.message);
        }
      }
    } catch (err) {
      console.error('Sending reminders failed:', err.message);
    } finally {
      running = false;
    }
  }

  return {
    publicKey: keys.publicKey,
    tick,
    /** Keeps (or updates) a device's subscription. Returns an error message, or null. */
    subscribe(body, now = new Date()) {
      const sub = body?.subscription;
      if (
        !sub ||
        !isAllowedPushEndpoint(sub.endpoint, env) ||
        typeof sub.keys?.p256dh !== 'string' ||
        !sub.keys.p256dh ||
        sub.keys.p256dh.length > 256 ||
        typeof sub.keys?.auth !== 'string' ||
        !sub.keys.auth ||
        sub.keys.auth.length > 256
      ) {
        return 'Bad subscription';
      }
      const time = TIME.test(body.time) ? body.time : '09:00';
      const tz = isValidTz(body.tz) ? body.tz : 'UTC';
      // Turned on (or changed) after today's time: today's reminder is still sent, like in the app.
      const { date, minutes } = localNow(tz, now);
      const [h, m] = time.split(':').map(Number);
      const lastSent = body.sentToday === true && minutes >= h * 60 + m ? date : null;
      const others = db.all('SELECT endpoint FROM push WHERE endpoint <> ? ORDER BY created', sub.endpoint);
      for (const o of others.slice(0, Math.max(0, others.length - MAX_SUBS + 1))) db.run('DELETE FROM push WHERE endpoint = ?', o.endpoint);
      db.run(
        `INSERT INTO push (endpoint, subscription, time, tz, last_sent, created) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (endpoint) DO UPDATE SET subscription = excluded.subscription, time = excluded.time, tz = excluded.tz,
           last_sent = CASE WHEN last_sent = ? THEN last_sent ELSE excluded.last_sent END`,
        sub.endpoint,
        JSON.stringify({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } }),
        time,
        tz,
        lastSent,
        Date.now(),
        date,
      );
      return null;
    },
    unsubscribe(endpoint) {
      db.run('DELETE FROM push WHERE endpoint = ?', String(endpoint ?? ''));
    },
    /** A test notification to one device. */
    async test(endpoint) {
      const row = db.get('SELECT endpoint, subscription FROM push WHERE endpoint = ?', String(endpoint ?? ''));
      if (!row) return 'This device is not signed up for reminders.';
      const ok = await send(row, { type: 'test', tag: 'notes-test', title: 'Reminders are on', body: 'Due to-dos will be listed here each day.' });
      return ok ? null : 'The push service did not take the notification. Check that the server can reach the internet.';
    },
  };
}

/** A doc's state as a Y.Doc, for reading. */
export function docFrom(data) {
  if (!data) return null;
  const d = new Y.Doc();
  Y.applyUpdate(d, data);
  return d;
}
