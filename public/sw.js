// Offline support: serve the app from cache, refresh it in the background.
const CACHE = 'daily-dose-v35';
importScripts('store.js');
const SHELL = ['./', './index.html', './styles.css', './app.js', './store.js', './account.js', './remind.js', './garden.js', './scan.js', './manifest.webmanifest', './icons/icon-192.png', './icons/apple-touch-icon.png'];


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

// ---- reminders ----
// A push carries only a random ID. The doses it stands for are looked up on this phone (see remind.js).
const names = l => l.length <= 2 ? l.join(' and ') : l[0] + ' and ' + (l.length - 1) + ' more';
async function showReminder(d) {
  const o = { icon: 'icons/icon-192.png', badge: 'icons/icon-192.png' };
  if (d.r === 'test') return self.registration.showNotification('Daily Dose', { ...o, tag: 'test', body: 'Reminders are working. You\'ll get one like this when a dose is due.' });
  let x = null, S = null;
  try { x = ((await DDStore.get('remindMap')) || {})[d.r]; S = await DDStore.get('state'); } catch (e) {}
  if (!x) return self.registration.showNotification('Time for your meds', { ...o, tag: 'dd', body: 'Open Daily Dose to see what\'s due.' });
  const lg = (S && S.log && S.log[x.k]) || {}, left = x.keys.map((k, i) => [k, x.names[i]]).filter(([k]) => lg[k] == null);
  const tag = 'dd:' + x.k + ':' + x.keys.join(',');
  if (!left.length) return self.registration.showNotification('All caught up', { ...o, tag, silent: true, body: 'Those doses are already marked Taken.' });
  const n = names(left.map(z => z[1]));
  if (x.f === 2) {
    const st = (S && S.streak) || 0;
    return self.registration.showNotification('Time\'s running out to water your flower', {
      ...o, tag: 'dd-eod:' + x.k, renotify: true, data: { k: x.k, keys: left.map(z => z[0]) },
      body: 'Still to take today: ' + n + '. ' + (st ? 'Take your daily dose to keep your ' + st + '-day streak going.' : 'Take your daily dose before the day ends.'),
    });
  }
  return self.registration.showNotification(x.f ? 'Still to take: ' + n : 'Time for ' + n, {
    ...o, tag, renotify: true, data: { k: x.k, keys: left.map(z => z[0]) },
    body: x.f ? 'Tap Taken in Daily Dose once it\'s done.' : 'Tap to open Daily Dose and mark it Taken.',
  });
}
self.addEventListener('push', e => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch (err) {}
  // A push must always show something: iPhone stops delivering to apps whose pushes show nothing.
  e.waitUntil(showReminder(d).catch(() => self.registration.showNotification('Time for your meds', { icon: 'icons/icon-192.png', tag: 'dd', body: 'Open Daily Dose to see what\'s due.' })));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const keys = (e.notification.data && e.notification.data.keys) || [];
  e.waitUntil((async () => {
    const list = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (list.length) { const c = list[0]; await c.focus().catch(() => {}); c.postMessage({ dose: keys }); return; }
    await clients.openWindow('./' + (keys.length ? '?dose=' + encodeURIComponent(keys.join(',')) : ''));
  })());
});
// The push service replaced this phone's address: tell the server the new one.
self.addEventListener('pushsubscriptionchange', e => {
  e.waitUntil((async () => {
    const me = await DDStore.get('push'); if (!me) return;
    const key = Uint8Array.from(atob(me.key.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((me.key.length + 3) % 4)), c => c.charCodeAt(0));
    const sub = e.newSubscription || await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await fetch('/api/push/subscribe', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sub: sub.toJSON(), dev: me.dev, token: me.token }) });
  })());
});
