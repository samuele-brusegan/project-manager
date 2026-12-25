const scope = self.registration.scope;
const prefix = 'project-hub:' + scope + ':';
const cacheName = prefix + '2';
const fallback = new URL('assets/offline.html', scope).href;

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache =>
    cache.add(new Request(fallback, {cache:'reload', credentials:'omit'}))
  ));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k.startsWith(prefix) && k !== cacheName)
      .map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

// Never store authenticated HTML or intercept API requests.
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.mode !== 'navigate' || request.method !== 'GET') return;
  if (![scope, scope + 'index.php'].includes(request.url)) return;
  event.respondWith(fetch(request).catch(async () =>
    (await caches.open(cacheName)).match(fallback)
  ));
});
