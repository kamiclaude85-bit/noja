/* Service worker of the installed panel. It caches ONLY the offline page: pages and the API always come
   fresh from the server (a cached lead list would show old numbers). It also shows push messages. */
const OFFLINE_CACHE = 'radyab-offline-v1';
const OFFLINE_URL = 'offline.php';

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(OFFLINE_CACHE).then((c) => c.add(new Request(OFFLINE_URL, { cache: 'reload' }))));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== OFFLINE_CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

// Only page navigations: with no network the Persian offline page; everything else goes straight to the network.
self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate') return;
  event.respondWith(fetch(event.request).catch(() => caches.match(OFFLINE_URL)));
});

self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch (_) { d = { body: event.data ? event.data.text() : '' }; }
  event.waitUntil(self.registration.showNotification(d.title || 'ردیاب', {
    body: d.body || '',
    tag: d.tag || undefined,
    renotify: !!d.tag,
    icon: 'pwa-icon.php?i=192',
    dir: 'rtl',
    lang: 'fa',
    data: { url: d.url || './' },
  }));
});

// A tap on the notification: bring the open panel to the front (and send it to the target), else open it.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || './';
  const url = new URL(target, self.registration.scope).href;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) {
      if (c.url.indexOf(self.registration.scope) === 0 && 'focus' in c) {
        c.postMessage({ type: 'radyab-open', url: target });
        return c.focus();
      }
    }
    return self.clients.openWindow(url);
  }));
});
