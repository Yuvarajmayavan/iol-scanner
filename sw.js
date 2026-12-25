const CACHE = 'iol-scanner-v16';
const FILES = ['./', 'index.html', 'app.js', 'parser.js', 'store.js', 'desk.html', 'qrcode.js', 'manifest.webmanifest',
  'logo.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png',
  'fonts/atkinson-next-400.woff2', 'fonts/atkinson-next-700.woff2', 'fonts/atkinson-mono-400.woff2', 'fonts/atkinson-mono-700.woff2',
  'vendor/input-switch-polyfill.js', 'vendor/input-switch-polyfill.css', 'vendor/focusgroup-polyfill.mjs',
  'xlsx.mini.min.js', 'barcode-ponyfill.js', 'zxing_reader.wasm'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
// Network first (gets updates), cache fallback (works offline at the customer site)
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin || /\.apk$/.test(new URL(e.request.url).pathname)) return;   // desktop sync goes straight to the network
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then((r) => { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return r; })
    .catch(() => caches.match(e.request, { ignoreSearch: true })));
});
