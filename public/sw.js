// Small offline cache. Pages: network first, so a deploy shows up at once.
// Built files under assets/ have a content hash in their name: cache first.
const CACHE = 'core-breaker-v1';
// Everything here is a same-origin static file, so a Vary header must not hide a cached copy.
const ANY = { ignoreVary: true };
const SHELL = ['./', './manifest.webmanifest', './icons/icon.svg', './icons/icon-192.png', './icons/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      // Other apps on the same origin (github.io) keep their caches.
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('core-breaker-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (e) => {
  if (e.data?.type !== 'precache') return;
  const urls = e.data.urls.filter((u) => u.startsWith(self.registration.scope));
  e.waitUntil(caches.open(CACHE).then(async (c) => {
    // Drop builds that are no longer in use.
    const keep = new Set(urls);
    for (const req of await c.keys()) if (req.url.includes('/assets/') && !keep.has(req.url)) await c.delete(req);
    await Promise.all(urls.map((u) => c.match(u, ANY).then((hit) => hit || c.add(u)).catch(() => {})));
  }));
});

self.addEventListener('fetch', (e) => {
  const { request } = e;
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return;
  const store = (res) => {
    if (res.ok) {
      const copy = res.clone();
      e.waitUntil(caches.open(CACHE).then((c) => c.put(request, copy)));
    }
    return res;
  };
  if (request.url.includes('/assets/')) {
    e.respondWith(caches.match(request, ANY).then((hit) => hit || fetch(request).then(store)));
  } else {
    e.respondWith(fetch(request).then(store).catch(async () =>
      (await caches.match(request, { ...ANY, ignoreSearch: true })) || (request.mode === 'navigate' ? caches.match('./', ANY) : Response.error())));
  }
});
