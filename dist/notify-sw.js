// Loaded by the app's service worker (vite.config.ts → workbox.importScripts).
// Shows the due-date reminders the server sends (server/push.mjs), and a click on one brings the app to
// the front on its Due list.
self.addEventListener('push', (event) => {
  let msg = {};
  try {
    msg = event.data?.json() ?? {};
  } catch {
    msg = { title: 'The Notes, Finally', body: event.data?.text() ?? '' };
  }
  event.waitUntil(
    (async () => {
      if (typeof msg.count === 'number') await self.navigator.setAppBadge?.(msg.count).catch(() => {});
      await self.registration.showNotification(msg.title || 'The Notes, Finally', {
        body: msg.body || '',
        tag: msg.tag || 'notes-due',
        icon: `${self.registration.scope}icon.svg`,
        data: { action: msg.type === 'test' ? 'none' : 'show-due' },
      });
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  if (event.notification.data?.action !== 'show-due') return;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const appWindows = windows.filter((w) => {
        try {
          return !new URL(w.url).searchParams.has('capture');
        } catch {
          return true;
        }
      });
      const win = appWindows.find((w) => w.focused) ?? appWindows[0];
      if (win) {
        try {
          await win.focus();
          win.postMessage({ type: 'show-due' });
          return;
        } catch {}
      }
      await self.clients.openWindow(`${self.registration.scope}?due`);
    })(),
  );
});
