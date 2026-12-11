// Offline support: serve the app from cache, refresh it in the background.
const CACHE = 'daily-dose-v24';
const SHELL = ['./', './index.html', './styles.css', './app.js', './store.js', './account.js', './garden.js', './scan.js', './manifest.webmanifest', './icons/icon-192.png', './icons/apple-touch-icon.png'];


// Online: always the newest app (falls back to the saved copy after a few seconds or offline).
// Offline: the saved copy. Big scanner libraries in /vendor/ rarely change, so they come from the saved copy first.
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === location.origin && url.pathname.startsWith('/api/')) return; // never cache account data
  const ok = url.origin === location.origin || url.hostname.endsWith('fonts.googleapis.com') || url.hostname.endsWith('fonts.gstatic.com');
  if (!ok) return;
  const cacheFirst = url.pathname.startsWith('/vendor/') || url.origin !== location.origin;
  e.respondWith(caches.open(CACHE).then(async cache => {
    const saved = () => cache.match(req, { ignoreSearch: req.mode === 'navigate' }).then(h => h || (req.mode === 'navigate' ? cache.match('./index.html') : null));
    const net = fetch(req, { cache: 'no-cache' }).then(res => { if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone()); return res; });
    if (cacheFirst) { const h = await saved(); if (h) return h; return net.catch(() => Response.error()); }
    try {
      return await Promise.race([net, new Promise((_, rej) => setTimeout(() => rej(new Error('slow')), 4000))]);
    } catch (err) {
      const h = await saved();
      if (h) { e.waitUntil(net.catch(() => {})); return h; }
      return net.catch(() => Response.error());
    }
  }));
});
