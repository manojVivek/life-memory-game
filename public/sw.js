// Shows reminders and opens a round when one is tapped. It caches nothing: the app always loads
// from the server.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('push', event => {
  let message = {};
  try { message = event.data?.json() || {}; } catch {}
  // Every push must show something, or iOS withdraws the permission.
  event.waitUntil(self.registration.showNotification(message.title || 'Life Memory', {
    body: message.body || 'Your memories are waiting.', tag: message.tag, icon: '/icon-192.png', data: { url: message.url || '/#review' }
  }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const open = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true }))[0];
    if (!open) return self.clients.openWindow(event.notification.data?.url || '/#review');
    open.postMessage({ type: 'review' });
    return open.focus();
  })());
});
