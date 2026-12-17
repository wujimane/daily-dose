'use strict';
// Phone reminders (Web Push).
// The server only gets times and random IDs. The names stay on this phone: the map from random ID to doses is kept
// in IndexedDB ('remindMap'), where the service worker reads it to write the notification.
(() => {
  const $ = s => document.querySelector(s);
  const b64u = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const unb64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const ios = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  let me = null, busy = false, msg = '', sig = '', sigAt = 0, timer = null, stat = null;

  async function api(path, data, method = 'POST') {
    const r = await fetch('/api/push/' + path, data ? { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) } : {});
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || 'Something went wrong. Try again.'), { status: r.status });
    return j;
  }

  // Send the next week of reminders. Skipped when nothing changed in the last 6 hours.
  async function upload(force) {
    if (!me || !window.DD || !window.DD_READY) return;
    const plan = DD.remindPlan(7), s = JSON.stringify(plan.map(x => [x.at, x.keys, x.names]));
    if (!force && s === sig && Date.now() - sigAt < 6 * 3600e3) return;
    const old = (await DDStore.get('remindMap').catch(() => null)) || {}, map = {};
    for (const [r, x] of Object.entries(old)) if (x.at > Date.now() - 3600e3) map[r] = x; // one still on its way keeps its name
    const items = plan.map(x => { const r = b64u(crypto.getRandomValues(new Uint8Array(12))); map[r] = x; return { at: x.at, rid: r }; });
    await DDStore.set('remindMap', map);
    try { await api('plan', { dev: me.dev, token: me.token, items }, 'PUT'); sig = s; sigAt = Date.now(); status(); }
    catch (e) { if (e.status === 404) { await forget(); msg = 'Reminders stopped on this phone. Turn them on again.'; render(); } }
  }
  // What the server has queued for this phone, shown under "Reminders are on".
  async function status() {
    if (!me) return;
    try { stat = await api('status', { dev: me.dev, token: me.token }); } catch (e) { stat = null; if (e.status === 404) { await forget(); msg = 'Reminders stopped on this phone. Turn them on again.'; } }
    // Nothing queued but doses are coming up: send them again.
    if (stat && !stat.n && me && DD.remindPlan(7).length && Date.now() - sigAt > 60e3) { sig = ''; return upload(true); }
    render();
  }
  const when = t => { const d = new Date(t), td = new Date(), tm = new Date(Date.now() + 864e5), same = (a, b) => a.toDateString() === b.toDateString();
    return (same(d, td) ? 'today' : same(d, tm) ? 'tomorrow' : d.toLocaleDateString([], { weekday: 'long' })) + ' at ' + d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };
  function statusHtml() {
    if (!stat) return '';
    let h = stat.next ? `<p class="muted">Next reminder: <b>${when(stat.next)}</b>.</p>` : `<p class="muted">No reminders coming up in the next week.</p>`;
    if (stat.lastAt && (stat.lastSt < 200 || stat.lastSt >= 300)) h += `<p class="flag">The last reminder (${when(stat.lastAt)}) wasn't accepted by ${ios ? 'Apple' : 'the push service'} (code ${stat.lastSt}). Tap Turn off, then turn reminders on again.</p>`;
    if (stat.cron && Date.now() - stat.cron > 10 * 60e3) h += `<p class="flag">Our reminder sender hasn't run since ${when(stat.cron)}. We're looking into it.</p>`;
    if (stat.log && stat.log.length) {
      const t = x => new Date(x).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }), okSt = st => st >= 200 && st < 300;
      const day = x => { const d = new Date(x), td = new Date(); return d.toDateString() === td.toDateString() ? '' : d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ', '; };
      const li = x => x.kind === 'send' ? `${day(x.at)}${t(x.due)} reminder: ${okSt(x.st) ? 'sent at ' + t(x.at) : `<b class="bad">not accepted (code ${x.st || 'no answer'})</b>`}`
        : x.kind === 'test' ? `${day(x.at)}${t(x.at)} test: ${okSt(x.st) ? 'sent' : `<b class="bad">not accepted (code ${x.st || 'no answer'})</b>`}`
        : `${day(x.at)}${t(x.at)} phone sent ${x.n} upcoming reminder${x.n === 1 ? '' : 's'}`;
      h += `<details class="rmlog"><summary>Reminder history</summary><ul>${stat.log.map(x => `<li>${li(x)}</li>`).join('')}</ul></details>`;
    }
    return h;
  }
  const changed = () => { if (!me) return; clearTimeout(timer); timer = setTimeout(() => upload().catch(() => {}), 1500); };

  async function forget() { me = null; sig = ''; await DDStore.del('push').catch(() => {}); await DDStore.del('remindMap').catch(() => {}); }

  async function turnOn() {
    msg = '';
    // iPhone only asks from a tap, so this comes first.
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') { msg = perm === 'denied' ? '' : 'Reminders stay off. Tap Turn on reminders to try again.'; render(); return; }
    busy = true; render();
    try {
      const reg = await navigator.serviceWorker.ready;
      const { key } = await api('key');
      let sub = await reg.pushManager.getSubscription();
      if (sub && sub.options.applicationServerKey && b64u(sub.options.applicationServerKey) !== key) { await sub.unsubscribe(); sub = null; }
      sub = sub || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: unb64u(key) });
      const r = await api('subscribe', { sub: sub.toJSON(), dev: me && me.dev, token: me && me.token });
      me = { dev: r.dev, token: r.token, key };
      await DDStore.set('push', me);
      await upload(true);
      DD.toast('Reminders are on.');
    } catch (e) { msg = 'Couldn\'t turn on reminders: ' + (e.message || 'try again') + '.'; }
    busy = false; render();
  }
  async function turnOff() {
    busy = true; render();
    try { if (me) await api('off', { dev: me.dev, token: me.token }); } catch (e) {}
    try { const reg = await navigator.serviceWorker.ready, sub = await reg.pushManager.getSubscription(); if (sub) await sub.unsubscribe(); } catch (e) {}
    await forget(); busy = false; render(); DD.toast('Reminders are off.');
  }
  async function test() {
    try { const r = await api('test', { dev: me.dev, token: me.token }); if (r.gone) { await forget(); msg = 'This phone\'s notifications were turned off. Turn them on again.'; } else DD.toast(r.ok ? 'Test sent. It should arrive in a few seconds.' : 'The test didn\'t go through. Try again in a minute.'); }
    catch (e) { if (e.status === 404) { await forget(); msg = 'Reminders stopped on this phone. Turn them on again.'; } else DD.toast(e.message); }
    render();
  }

  function render() {
    const el = $('#remind'); if (!el) return;
    const denied = supported && Notification.permission === 'denied', eod = (window.DD && DD.get().eod) || {};
    let h;
    if (!supported && ios && !standalone()) h = `<p class="muted">On iPhone, reminders work in the Home Screen app. Add Daily Dose to your Home Screen (Share, then <b>Add to Home Screen</b>), open it from there, and turn them on here.</p>`;
    else if (!supported) h = `<p class="muted">This browser can't show reminders. On iPhone, use the app from your Home Screen.</p>`;
    else if (denied) h = `<p class="flag">Notifications are blocked for Daily Dose.</p><p class="muted">${ios ? 'To allow them, open the iPhone <b>Settings</b> app, tap <b>Notifications</b>, then <b>Daily Dose</b>, and turn on <b>Allow Notifications</b>. Then come back here.' : 'Allow notifications for this site in your browser\'s settings, then come back here.'}</p>`;
    else if (me) h = `<p class="ok">✓ Reminders are on for this phone.</p><p class="muted">You'll get a notification when each dose is due. Tap Taken and its follow-up is cancelled.</p>${statusHtml()}<label class="eod"><input type="checkbox" id="rmEod" ${eod.on !== false ? 'checked' : ''}> End-of-day reminder</label><p class="muted">If a dose due by then is still untaken, one last nudge at this time:</p><input type="time" id="rmEodT" value="${eod.t || '21:00'}" aria-label="End-of-day reminder time" ${eod.on === false ? 'disabled' : ''}><div class="row2"><button class="btn ghost small" id="rmTest" type="button">Send a test</button><button class="btn ghost small" id="rmOff" type="button">Turn off</button></div>`;
    else h = `<p class="muted">Get a notification on this phone when a dose is due. Our server only sees a time and a random code, never a med name.</p><button class="btn" id="rmOn" type="button" ${busy ? 'disabled' : ''}>${busy ? 'Turning on…' : 'Turn on reminders'}</button>`;
    el.innerHTML = h + (msg ? `<p class="flag">${msg}</p>` : '');
    const on = $('#rmOn'), off = $('#rmOff'), t = $('#rmTest');
    const ec = $('#rmEod'), et = $('#rmEodT');
    if (ec) ec.onchange = () => { DD.update(S => { S.eod = Object.assign({ t: '21:00' }, S.eod, { on: ec.checked }); }); render(); };
    if (et) et.onchange = () => { if (/^\d\d:\d\d$/.test(et.value)) DD.update(S => { S.eod = Object.assign({ on: true }, S.eod, { t: et.value }); }); };
    if (on) on.onclick = turnOn; if (off) off.onclick = turnOff; if (t) t.onclick = test;
    const f = $('#followRow'); if (f) f.hidden = !me;
  }

  async function start() {
    me = await DDStore.get('push').catch(() => null);
    if (me && supported) {
      // The phone dropped the subscription (notifications turned off in Settings, or the app was removed and added back).
      const reg = await navigator.serviceWorker.ready.catch(() => null), sub = reg && await reg.pushManager.getSubscription().catch(() => null);
      if (!sub || Notification.permission !== 'granted') { try { await api('off', { dev: me.dev, token: me.token }); } catch (e) {} await forget(); msg = Notification.permission === 'denied' ? '' : 'Reminders stopped on this phone. Turn them on again.'; }
    }
    render();
    // Always send a fresh week on open, then show what the server has queued.
    if (me) upload(true).catch(() => status());
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && me) upload().then(status).catch(() => {}); });
  window.DDRemind = { changed, render, _test: { upload: () => upload(true), me: () => me } };
  if (window.DD_READY) start(); else document.addEventListener('dd-ready', start, { once: true });
})();
