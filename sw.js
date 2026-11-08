const CACHE = 'dados-v19';
const ANDROID = /Android/i.test(self.navigator.userAgent);
const ASSETS = [
  './', 'index.html', 'style.css', 'app.js', 'manifest.webmanifest', 'manifest-android.webmanifest', 'favicon.ico',
  'db-worker.js', 'lib/sqlite/sqlite3.js', 'lib/sqlite/sqlite3.wasm',
  'icons/icon.svg', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png',
];
// código do app: busca na internet primeiro (atualização aparece na hora); sem internet, usa o cache
const CODE = /\/$|\.(html|js|css|webmanifest)$/;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(caches.open(CACHE).then(async (cache) => {
    const cached = await cache.match(e.request, { ignoreSearch: true });
    if (ANDROID) {
      // Android: responde do cache e atualiza em segundo plano
      const update = fetch(e.request)
        .then((res) => { if (res.ok) cache.put(e.request, res.clone()); return res; })
        .catch(() => cached);
      return cached || update;
    }
    const network = fetch(e.request, { cache: 'no-cache' })
      .then((res) => { if (res.ok) cache.put(e.request, res.clone()); return res; });

    if (CODE.test(url.pathname)) {
      // espera a rede no máximo 3 s; se demorar ou falhar, usa o cache
      const timeout = new Promise((r) => setTimeout(() => r(cached), 3000));
      try {
        const res = await Promise.race([network, cached ? timeout : network]);
        return res || cached || network;
      } catch { return cached || Response.error(); }
    }
    // ícones, wasm etc.: cache primeiro, atualiza em segundo plano
    network.catch(() => {});
    return cached || network;
  }));
});
