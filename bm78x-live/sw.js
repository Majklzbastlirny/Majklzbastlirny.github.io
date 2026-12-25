/* Offline copy. Every time the page is opened, the whole app is fetched again as one set, so an update shows up
   on the next visit without a version number to bump. If the network is slow or gone, the last complete set is used.
   A file the page needs must be in FILES, or it is missing offline. Other tools keep their own caches on this origin,
   so nothing but CACHE is touched here. */
const CACHE = 'bm78x-live';
const FILES = ['./', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png'];
const urls = FILES.map(f => new URL(f, self.registration.scope).href);

async function refresh() {
  const signal = AbortSignal.timeout(3000);
  const fresh = await Promise.all(urls.map(async url => {
    const r = await fetch(url, {cache: 'no-cache', signal});
    if (!r.ok) throw new Error(`${url}: ${r.status}`);
    return new Response(await r.arrayBuffer(), {headers: {'content-type': r.headers.get('content-type')}});
  }));
  const cache = await caches.open(CACHE);
  await Promise.all(fresh.map((r, i) => cache.put(urls[i], r)));
}
const stored = url => caches.match(url, {cacheName: CACHE});

self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(refresh()); });
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const url = e.request.url.split(/[?#]/)[0].replace(/index\.html$/, '');  // the same page (Cloudflare redirects index.html to ./)
  if (e.request.method !== 'GET' || !urls.includes(url)) return;
  e.respondWith((async () => {
    if (e.request.mode === 'navigate') await refresh().catch(() => { /* offline: use the stored set */ });
    return await stored(url) ?? fetch(e.request);
  })());
});
