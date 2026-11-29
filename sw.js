const prefix = `table-tennis:${self.registration.scope}:`;
const cacheName = `${prefix}v19`;
const files = [
  './', './index.html', './style.css', './app.mjs', './score.mjs',
  './match-actions.mjs', './room-client.mjs', './room-ui.mjs', './room-scanner.mjs', './vendor/jsqr.mjs', './room-config.mjs', './vendor/qrcode.mjs',
  './manifest.webmanifest', './icon-192.png', './icon-512.png', './fonts/manrope.ttf',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(cacheName).then((cache) => {
    return cache.addAll(files.map((file) => new Request(new URL(file, self.location.href), { cache: 'reload' })));
  }));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith(prefix) && name !== cacheName).map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

const urls = new Set(files.map((file) => new URL(file, self.location.href).href));
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET' || !urls.has(event.request.url)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    return await cache.match(event.request) ?? fetch(event.request);
  })());
});
