// Blink service worker.
//
// What it does: makes the app installable, loads the app shell (HTML, scripts, styles, icons) from the device so it
// opens fast, shows a plain offline page when the network is down, and opens the right chat when a notification is tapped.
//
// What it never does: cache anything from /api or /socket.io. Messages, chat lists, usernames and every other piece of
// account data are fetched fresh from the server each time and never stored here. Offline, Blink says so and
// does not pretend that sending or receiving works.
//
// The version and the file list below are filled in by the build (scripts/pwaPlugin.ts). Served as-is in
// development, the list is empty and nothing is cached.

const VERSION = '__VERSION__';
const CACHE = `blink-shell-${VERSION}`;
const PRECACHE = '__PRECACHE__';
const OFFLINE_URL = '/offline.html';
// Files that may change without their name changing: ask the network first, fall back to the stored copy.
const FRESH_FIRST = new Set(['/', '/index.html', '/boot.js', '/manifest.webmanifest', OFFLINE_URL]);
// Paths that belong to the server, never to the cache.
const NEVER_CACHE = ['/api', '/socket.io', '/health', '/healthz', '/i/', '/m/'];

self.addEventListener('install', (event) => {
  // No skipWaiting here: a new version waits until the person taps "Refresh" in the app, so a chat is never
  // reloaded under their fingers. The very first install still takes over by itself (there is nothing to replace).
  event.waitUntil(
    (async () => {
      const list = Array.isArray(PRECACHE) ? PRECACHE : [];
      if (!list.length) return;
      const cache = await caches.open(CACHE);
      await Promise.all(list.map((url) => cache.add(new Request(url, { cache: 'reload' }))));
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith('blink-') && k !== CACHE).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'skip-waiting') self.skipWaiting();
});

function isNeverCached(pathname) {
  return NEVER_CACHE.some((p) => pathname.startsWith(p));
}

async function freshFirst(request, fallbackUrl) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(request);
    if (res.ok && request.mode !== 'navigate') cache.put(request, res.clone());
    return res;
  } catch {
    return (await cache.match(request, { ignoreSearch: true })) || (fallbackUrl ? await cache.match(fallbackUrl) : undefined) || Response.error();
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (isNeverCached(url.pathname)) return;

  // Opening or reloading the app: the network decides. Offline, the stored shell is NOT shown as if it worked;
  // the offline page explains that Blink needs a connection.
  if (req.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          return await fetch(req);
        } catch {
          const cache = await caches.open(CACHE);
          return (await cache.match(OFFLINE_URL)) || Response.error();
        }
      })(),
    );
    return;
  }

  if (FRESH_FIRST.has(url.pathname) || url.pathname.startsWith('/manifests/')) {
    event.respondWith(freshFirst(req));
    return;
  }

  // Everything else is a hashed build file or an icon that never changes under the same name: stored copy first.
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/')) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) cache.put(req, res.clone());
        return res;
      })(),
    );
  }
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const username = event.notification.data && event.notification.data.username;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windows) {
        if ('focus' in client) {
          await client.focus();
          if (username) client.postMessage({ type: 'open-chat', username });
          return;
        }
      }
      await self.clients.openWindow(username ? `/#/chat/${encodeURIComponent(username)}` : '/');
    })(),
  );
});
