// Network first (so updates arrive), cached copy when offline.
const CACHE = 'cliprush-v7';
const FILES = ['./', 'index.html', 'styles.css', 'app.js', 'compose.js', 'detect.js', 'mp4.js', 'export.js', 'export-worker.js', 'edit.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('cliprush-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  const scope = new URL(self.registration.scope);
  // only the app's own files; video links and everything else pass straight through
  if (e.request.method !== 'GET' || url.origin !== scope.origin || !FILES.some(f => new URL(f, scope).pathname === url.pathname)) return;
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' })
      .then(res => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); } return res; })
      .catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
