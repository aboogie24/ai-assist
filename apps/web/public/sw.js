// Shows the notifications this server sends, and opens the app at the right place when one is clicked.
// It does nothing else: no caching, no offline mode, no requests of its own.

// A new version of this file takes over at once, so a fix does not wait for every tab to close.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    // An unreadable push still has to show something, or the browser shows a generic notice instead.
  }
  const title = typeof data.title === 'string' && data.title ? data.title : 'Nefertiti has something for you';
  const messageId = typeof data.messageId === 'string' && /^[0-9a-f-]{36}$/i.test(data.messageId) ? data.messageId : null;
  event.waitUntil(
    self.registration.showNotification(title, {
      body: messageId ? 'Click to read it.' : 'Click to open Nefertiti.',
      tag: typeof data.tag === 'string' ? data.tag : undefined,
      data: { messageId },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const messageId = event.notification.data && event.notification.data.messageId;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (windows) => {
      const open = windows.find((w) => new URL(w.url).origin === self.location.origin);
      if (!open) return self.clients.openWindow(messageId ? `/?open=${messageId}` : '/');
      await open.focus();
      // The page is already there: tell it what to show instead of reloading it.
      open.postMessage({ type: 'nefertiti-open', messageId: messageId || null });
    }),
  );
});
