/*
 * Field view service worker (demo). Registered only by /demos/field, with scope /demos/field,
 * so no other page is controlled by it. The scope is also the start page, so the same file works
 * at a domain root and under the GitHub Pages sub-path (/bc-work-zone-demos/demos/field/).
 *
 * Strategy (decision D-028): network first for every same-origin GET, so a crew online always
 * gets the current page code; the cached copy is used when the network fails, or after
 * TIMEOUT_MS on a slow connection when a cached copy exists. The issued plan itself is not
 * fetched: it lives in this browser's IndexedDB.
 *
 * Nothing here sends data anywhere. Cache entries stay on this device.
 */
const CACHE = 'tcp-field-v1';
const START = new URL(self.registration.scope).pathname;
const TIMEOUT_MS = 5000;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.add(START))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith('tcp-field-') && k !== CACHE).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

/** Same-origin GETs only; never the dev server's live-reload channel or React Server Component payloads. */
function cacheable(request) {
  if (request.method !== 'GET') return false;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return false;
  if (url.pathname.includes('/_next/webpack-hmr') || url.pathname.includes('/__nextjs')) return false;
  if (url.searchParams.has('_rsc') || request.headers.get('RSC')) return false;
  return true;
}

async function networkFirst(request) {
  const cache = await caches.open(CACHE);
  const navigate = request.mode === 'navigate';
  const cached = (await cache.match(request, { ignoreSearch: navigate })) || (navigate ? await cache.match(START) : undefined);
  const network = fetch(request).then((response) => {
    if (response.ok && response.type === 'basic') cache.put(request, response.clone()).catch(() => undefined);
    return response;
  });
  if (!cached) return network;
  return Promise.race([
    network.catch(() => cached),
    new Promise((resolve) => setTimeout(() => resolve(cached), TIMEOUT_MS)),
  ]);
}

self.addEventListener('fetch', (event) => {
  if (!cacheable(event.request)) return;
  event.respondWith(networkFirst(event.request));
});

/**
 * The page sends the URLs it has already loaded (its scripts, styles and fonts), because they
 * were fetched before this worker took control. Replies with how many are now cached.
 */
self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || data.type !== 'cache-urls' || !Array.isArray(data.urls)) return;
  const port = event.ports && event.ports[0];
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      let cached = 0;
      let failed = 0;
      for (const raw of data.urls) {
        let url;
        try {
          url = new URL(raw, self.location.origin);
        } catch {
          failed++;
          continue;
        }
        if (url.origin !== self.location.origin) continue;
        const request = new Request(url.href);
        if (!cacheable(request)) continue;
        // Already kept (network-first refreshes it on every online load): no need to fetch again,
        // and offline a re-fetch would wrongly count as a failure.
        if (await cache.match(request)) {
          cached++;
          continue;
        }
        try {
          const response = await fetch(request);
          if (response.ok) {
            await cache.put(request, response);
            cached++;
          } else failed++;
        } catch {
          failed++;
        }
      }
      if (port) port.postMessage({ type: 'cached', cached, failed });
    })(),
  );
});
