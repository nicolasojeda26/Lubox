// Red primero: siempre se usa la última versión publicada y la copia guardada solo se usa sin conexión.
const CACHE = 'lubox-cross-shell-v9';
const FILES = ['./', './index.html', './styles.css', './features.css', './app.js', './lib/phone.js', './manifest.webmanifest', './assets/lubox-logo.jpg', './assets/lubox-app-icon-192.svg', './assets/lubox-app-icon-512.svg'];
self.addEventListener('install', event => event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', event => event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('lubox-cross-') && key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim())));
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  event.respondWith(fetch(event.request).then(response => {
    if (response.ok) { const copy = response.clone(); caches.open(CACHE).then(cache => cache.put(event.request, copy)); }
    return response;
  }).catch(() => caches.match(event.request, {ignoreSearch: true}).then(cached => cached || (event.request.mode === 'navigate' ? caches.match('./index.html') : Response.error()))));
});
