// Ilovani telefonga o'rnatish va internet sekin bo'lganda ham ochilishi uchun
<<<<<<< HEAD
const CACHE = 'yhq-v6';
=======
const CACHE = 'yhq-v5';
>>>>>>> 5af0377240a8c1c964ec9877f6e88726395d7f29
const SHELL = ['/', '/index.html', '/manifest.json', '/logo.png?v=3', '/icon-192.png?v=3'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, {cache: 'reload'})))).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/')) return;   // login, savollar, natijalar — hech qachon xotiradan olinmaydi
  // savollar, sahifa va boshqa json fayllar: avval internetdan (yangi bo'lsin), bo'lmasa xotiradan
  if (req.mode === 'navigate' || url.pathname.endsWith('.json') || url.pathname.endsWith('.html')) {
    e.respondWith(fetch(req).then(r => { const c = r.clone(); caches.open(CACHE).then(x => x.put(req, c)); return r; })
      .catch(() => caches.match(req).then(r => r || caches.match('/index.html'))));
    return;
  }
  // rasmlar: xotiradan tez ko'rsatiladi, orqa fonda internetdan yangilanadi (rasm almashtirilsa keyingi ochilishda yangisi chiqadi)
  e.respondWith(caches.open(CACHE).then(x => x.match(req).then(r => {
    const net = fetch(req).then(res => { if (res.ok) x.put(req, res.clone()); return res; }).catch(() => r);
    if (r) { e.waitUntil(net); return r; }
    return net;
  })));
});
