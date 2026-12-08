// Cache offline: una volta aperta, l'app funziona anche senza rete.
const CACHE = 'frecce3d-v12';
const FILES = [
  './', 'index.html', 'css/style.css', 'js/main.js', 'js/logic.js',
  'vendor/three.module.min.js', 'manifest.webmanifest',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// Rete prima (per ricevere gli aggiornamenti), ma se la rete non risponde
// entro 3 secondi o manca del tutto si usa la copia salvata: il gioco parte
// anche in aereo o con segnale debole.
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(e.request, { ignoreSearch: true });
    const net = fetch(e.request).then((res) => {
      if (res && res.ok) cache.put(e.request, res.clone());
      return res;
    });
    if (!cached) return net;
    const timeout = new Promise((r) => setTimeout(() => r(cached), 3000));
    return Promise.race([net.catch(() => cached), timeout]);
  })());
});
