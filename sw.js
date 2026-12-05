// Ilovani telefonga o'rnatish va internet sekin bo'lganda ham ochilishi uchun
const CACHE = 'yhq-v4';
const SHELL = ['/', '/index.html', '/manifest.json', '/logo.png?v=3', '/icon-192.png?v=3'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, {cache: 'reload'})))).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  // savollar, sahifa va boshqa json fayllar: avval internetdan (yangi bo'lsin), bo'lmasa xotiradan
  if (req.mode === 'navigate' || url.pathname.endsWith('.json') || url.pathname.endsWith('.html')) {
    e.respondWith(fetch(req).then(r => { const c = r.clone(); caches.open(CACHE).then(x => x.put(req, c)); return r; })
      .catch(() => caches.match(req).then(r => r || caches.match('/index.html'))));
    return;
  }
  // rasmlar: avval xotiradan (tez), bo'lmasa internetdan va xotiraga
  e.respondWith(caches.match(req).then(r => r || fetch(req).then(res => {
    if (res.ok) { const c = res.clone(); caches.open(CACHE).then(x => x.put(req, c)); } return res; })));
});
