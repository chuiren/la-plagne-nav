// 应用与地图数据离线可用；开放状态永不从缓存返回，避免把旧状态当成实时状态。
const C = 'dolomiti-v3', OWN = 'dolomiti-', FILES = ['./', '../app.js', '../router.js', '../match.js', '../style.css', '../icon.svg', 'manifest.webmanifest', '../vendor/leaflet.js', '../vendor/leaflet.css', '../vendor/images/layers.png', '../vendor/images/layers-2x.png', 'data/resort.json', 'data/hillshade.png'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(C).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((x) => x.startsWith(OWN) && x !== C).map((x) => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url); if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.includes('/api/') || u.pathname.endsWith('/status.json')) return;
  e.respondWith(fetch(e.request).then((r) => { if (r.ok) { const c = r.clone(); e.waitUntil(caches.open(C).then((k) => k.put(e.request, c))); } return r; }).catch(() => caches.match(e.request)));
});
