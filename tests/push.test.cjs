// Phone reminders: turn on, upload the week's plan (times + random IDs only), the cron sends signed, encrypted
// pushes, the service worker writes the notification from what's on the phone, and Taken cancels the follow-up.
// A local fake push service stands in for Apple's: it checks the VAPID signature and decrypts each message.
// Needs the dev server started with: --var PUSH_TEST_HOSTS:127.0.0.1
const { chromium, devices } = require('playwright');
const http = require('http'), crypto = require('crypto');
const BASE = process.env.BASE || 'http://localhost:8787';
const SHOTS = process.env.SHOTS || require('os').tmpdir();
const b64u = b => Buffer.from(b).toString('base64url');
const hkdf = (salt, ikm, info, len) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, len));

// The "phone's" push keys
const ua = crypto.createECDH('prime256v1'); ua.generateKeys();
const auth = crypto.randomBytes(16);
const got = [];
function decrypt(body) {
  const salt = body.subarray(0, 16), idlen = body[20], asPub = body.subarray(21, 21 + idlen), ct = body.subarray(21 + idlen);
  const shared = ua.computeSecret(asPub);
  const ikm = hkdf(auth, shared, Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPub]), 32);
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16), nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce); d.setAuthTag(ct.subarray(ct.length - 16));
  const pt = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  return JSON.parse(pt.subarray(0, pt.lastIndexOf(2)).toString());
}
function verifyVapid(h) {
  const m = /^vapid t=([^,]+), k=(.+)$/.exec(h || ''); if (!m) return false;
  const [head, claims, sig] = m[1].split('.');
  const pub = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(Buffer.from(m[2], 'base64url').subarray(1, 33)), y: b64u(Buffer.from(m[2], 'base64url').subarray(33)) }, format: 'jwk' });
  const ok = crypto.verify('sha256', Buffer.from(head + '.' + claims), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url'));
  const c = JSON.parse(Buffer.from(claims, 'base64url'));
  return ok && c.aud === 'http://127.0.0.1:9911' && c.exp > Date.now() / 1000 && /^https:|^mailto:|^http:\/\/(localhost|127)/.test(c.sub);
}
const srv = http.createServer((req, res) => {
  const parts = []; req.on('data', c => parts.push(c)); req.on('end', () => {
    try { got.push({ ok: verifyVapid(req.headers.authorization), enc: req.headers['content-encoding'], data: decrypt(Buffer.concat(parts)) }); } catch (e) { got.push({ err: e.message }); }
    res.writeHead(201); res.end();
  });
}).listen(9911, '127.0.0.1');

(async () => {
  const b = await chromium.launch({ channel: 'chromium' }); // full Chromium: the headless shell has no notifications
  const ctx = await b.newContext({ ...devices['iPhone 13'] });
  await ctx.grantPermissions(['notifications'], { origin: BASE });
  // Stand-in for the phone's push subscription (headless Chromium has no push service).
  await ctx.addInitScript(([endpoint, p256dh, auth]) => {
    if (!window.PushManager) return;
    let sub = null;
    const make = () => ({ endpoint, options: { applicationServerKey: null }, toJSON: () => ({ endpoint, keys: { p256dh, auth } }), unsubscribe: async () => { sub = null; return true; } });
    PushManager.prototype.subscribe = async function () { return sub = make(); };
    PushManager.prototype.getSubscription = async function () { return sub || (localStorage.ddFakeSub ? (sub = make()) : null); };
    const s = PushManager.prototype.subscribe; PushManager.prototype.subscribe = async function (o) { localStorage.ddFakeSub = 1; return s.call(this, o); };
  }, ['http://127.0.0.1:9911/p/1', b64u(ua.getPublicKey()), b64u(auth)]);
  const p = await ctx.newPage();
  const errs = []; let fails = 0;
  p.on('pageerror', e => errs.push('pageerror ' + e.message));
  const ok = (c, msg) => { if (!c) fails++; console.log((c ? 'PASS ' : 'FAIL ') + msg); };
  const signup = async (q, tag) => {
    await q.goto(BASE + '/');
    await q.fill('#em', tag + Date.now() + '@test.dev');
    await q.click('[data-acct] [data-a=email]');
    await q.waitForSelector('[data-acct] b.mono');
    await q.fill('#code', (await q.textContent('[data-acct] b.mono')).trim());
    await q.click('[data-acct] [data-a=verify]');
    await q.waitForSelector('#consent'); await q.check('#consent');
    await q.click('[data-acct] [data-a=consent]');
    await q.waitForSelector('[data-acct] [data-a=enter]'); await q.click('[data-acct] [data-a=enter]');
    await q.waitForTimeout(500);
  };
  // Runs the worker's cron handler (wrangler dev's local endpoint; older wrangler: /__scheduled with --test-scheduled).
  const cron = () => fetch(BASE + '/cdn-cgi/local/explorer/api/local/scheduled?worker=daily-dose', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cron: '* * * * *' }) })
    .then(r => r.ok ? r.text() : fetch(BASE + '/__scheduled?cron=*+*+*+*+*').then(x => x.text()));
  const wait = async (n) => { for (let i = 0; i < 40 && got.length < n; i++) await new Promise(r => setTimeout(r, 150)); };

  await signup(p, 'pu'); await p.waitForFunction(() => window.DD_READY);
  // A med due in 2 minutes and another at the same time; one more later today. Times are local.
  const plan = await p.evaluate(() => {
    const d = new Date(Date.now() + 2 * 60e3), hm = x => String(x.getHours()).padStart(2, '0') + ':' + String(x.getMinutes()).padStart(2, '0');
    DD.update(S => { S.meds = [
      { id: 'mA', name: 'Fluoxetine', dose: '20 mg', w: [{ s: hm(d), e: hm(d) }], added: '2026-01-01' },
      { id: 'mB', name: 'Lisinopril', dose: '10 mg', w: [{ s: hm(d), e: hm(d) }], added: '2026-01-01' },
      { id: 'mC', name: 'Ibuprofen', dose: '200 mg', prn: true, w: [], added: '2026-01-01' },
      { id: 'mD', name: 'Vitamin D', dose: '1000 IU', sch: { t: 'week', days: [(new Date().getDay() + 1) % 7] }, w: [{ s: '08:00', e: '08:00' }], added: '2026-01-01' }]; S.medsAt = Date.now(); S.follow = 15; S.eod = { on: true, t: '23:59' }; });
    return DD.remindPlan(7);
  });
  ok(plan.length >= 13 && plan[0].keys.length === 2 && plan.every(x => !x.keys.some(k => k.startsWith('mC'))), 'plan: doses due together share one reminder, each has a follow-up, Sometimes meds have none (' + plan.length + ')');

  const eods = plan.filter(x => x.f === 2), t0 = await p.evaluate(() => DD._test.today());
  ok(eods.length >= 6 && eods.every(x => !x.keys.some(k => k.startsWith('mC'))) && eods.find(x => x.k === t0).keys.join() === 'mA-0,mB-0', 'end of day: one a day at the set time, only untaken doses due that day (no Sometimes meds, no off-day meds)');
  ok(new Date(eods[0].at).getHours() === 23 && new Date(eods[0].at).getMinutes() === 59, 'end of day uses the chosen local time');
  await p.goto(BASE + '/#settings'); await p.waitForTimeout(400);
  ok(/Turn on reminders/.test(await p.textContent('#remind')) && await p.isHidden('#followRow'), 'Settings offers Turn on reminders');
  await p.screenshot({ path: SHOTS + '/p1-off.png' });
  await p.click('#rmOn'); await p.waitForSelector('#rmTest');
  ok(/Reminders are on/.test(await p.textContent('#remind')) && await p.isVisible('#followRow'), 'reminders turn on; follow-up setting shows');
  ok(await p.isChecked('#rmEod') && await p.inputValue('#rmEodT') === '23:59', 'end-of-day toggle and time show in Settings');
  await p.uncheck('#rmEod'); await p.waitForTimeout(200);
  ok(!(await p.evaluate(() => DD.remindPlan(7))).some(x => x.f === 2) && await p.isDisabled('#rmEodT'), 'turning end-of-day off drops those reminders');
  await p.check('#rmEod'); await p.fill('#rmEodT', '21:30'); await p.locator('#rmEodT').dispatchEvent('change'); await p.waitForTimeout(200);
  ok((await p.evaluate(() => DD.get().eod)).t === '21:30', 'end-of-day time can be changed');
  await p.waitForTimeout(2500); // let the app's own re-upload (1.5 s after a change) finish first
  await p.screenshot({ path: SHOTS + '/p2-on.png' });
  ok(/Next reminder: .+ at /.test(await p.textContent('#remind')), 'Settings shows the next reminder: ' + (await p.textContent('#remind')).match(/Next reminder: [^.]+/));

  const me = await p.evaluate(() => DDStore.get('push'));
  const rows = await p.evaluate(async () => { const m = await DDStore.get('remindMap'); return Object.keys(m).length; });
  ok(me && me.dev && me.token && rows >= plan.length, 'phone keeps its id, token and the ID → dose map (' + rows + ')');

  await p.click('#rmTest'); await wait(1);
  ok(got[0] && got[0].ok && got[0].enc === 'aes128gcm' && got[0].data.r === 'test', 'test push: VAPID-signed, encrypted, decrypts to {r:"test"} ' + JSON.stringify(got[0]));

  // What the server stores: only times and random ids.
  const raw = JSON.stringify(await p.evaluate(() => DDStore.get('remindMap')));
  ok(/Fluoxetine/.test(raw), 'names stay in the phone\'s map');

  // Fast-forward: move this phone's reminders to now by uploading a plan whose first entry is due.
  const rid0 = await p.evaluate(async () => {
    const m = await DDStore.get('remindMap'); const [r, x] = Object.entries(m).sort((a, b) => a[1].at - b[1].at)[0];
    const me = await DDStore.get('push');
    await fetch('/api/push/plan', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dev: me.dev, token: me.token, items: [{ at: Date.now() + 1500, rid: r }] }) });
    return r;
  });
  // Earlier runs' phones also point at this fake push service, so look for this phone's reminder by its ID.
  const mine = () => got.filter(x => x.data && x.data.r === rid0);
  await new Promise(r => setTimeout(r, 2000)); await cron();
  for (let i = 0; i < 40 && !mine().length; i++) await new Promise(r => setTimeout(r, 150));
  ok(mine().length && mine()[0].ok && Object.keys(mine()[0].data).length === 1, 'cron sends the due reminder, carrying only its random ID');
  await cron(); await new Promise(r => setTimeout(r, 500));
  ok(mine().length === 1, 'sent once, not again on the next run');
  const stat = await fetch(BASE + '/api/push/status', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(me) }).then(r => r.json());
  ok(stat.lastSt >= 200 && stat.lastSt < 300 && stat.lastAt && Date.now() - stat.cron < 60e3, 'status: last send and sender heartbeat recorded ' + JSON.stringify({ ...stat, log: undefined }));
  const kinds = stat.log.map(x => x.kind);
  ok(kinds.includes('plan') && kinds.includes('test') && stat.log.some(x => x.kind === 'send' && x.due && x.at >= x.due && x.st >= 200 && x.st < 300), 'log: plan uploads, the test and the send (due, sent, status) ' + JSON.stringify(stat.log.slice(0, 3)));
  await p.goto(BASE + '/?r=1'); await p.waitForTimeout(1500); await p.click('nav .tab[data-v=settings]'); await p.waitForTimeout(800);
  await p.click('.rmlog summary', { timeout: 5000 }); await p.waitForTimeout(200);
  const hist = await p.textContent('.rmlog');
  ok(/reminder: sent at/.test(hist) && /phone sent \d+ upcoming/.test(hist), 'Settings shows the reminder history ' + hist.slice(0, 300));
  await p.locator('.rmlog').screenshot({ path: SHOTS + '/p5-log.png' });

  // The service worker turns the ID into the notification.
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
  const note = await sw.evaluate(async r => { await showReminder({ r }); const n = await self.registration.getNotifications(); const x = n[n.length - 1]; return { title: x.title, body: x.body, data: x.data }; }, rid0);
  ok(note.title === 'Time for Fluoxetine 20 mg and Lisinopril 10 mg' && note.data.keys.length === 2, 'notification: ' + note.title + ' / ' + note.body);
  const unk = await sw.evaluate(async () => { await showReminder({ r: 'nope' }); const n = await self.registration.getNotifications({ tag: 'dd' }); return n[0] && n[0].title; });
  ok(unk === 'Time for your meds', 'unknown ID: generic notification');

  const eodNote = await sw.evaluate(async ([k]) => {
    const m = await DDStore.get('remindMap'); m.eodtest = { at: Date.now(), k, keys: ['mA-0', 'mB-0'], names: ['Fluoxetine 20 mg', 'Lisinopril 10 mg'], f: 2 }; await DDStore.set('remindMap', m);
    await showReminder({ r: 'eodtest' }); const n = await self.registration.getNotifications(); const x = n.find(y => y.tag.startsWith('dd-eod')); return x && { title: x.title, body: x.body };
  }, [t0]);
  ok(eodNote && /running out to water your flower/.test(eodNote.title) && /Fluoxetine 20 mg and Lisinopril 10 mg/.test(eodNote.body), 'end-of-day notification: ' + JSON.stringify(eodNote));
  // Taken: the next plan drops today's first reminder and its follow-up.
  const before = (await p.evaluate(() => DD.remindPlan(7))).length;
  await p.goto(BASE + '/#today'); await p.waitForTimeout(300);
  await p.click('#plan [data-k="mA-0"]'); await p.click('#plan [data-k="mB-0"]'); await p.waitForTimeout(300);
  if (await p.isVisible('#celX')) await p.click('#celX');
  const after = await p.evaluate(() => DD.remindPlan(7));
  ok(!after.some(x => x.k === t0 && x.keys.some(k => k === 'mA-0' || k === 'mB-0')), 'Taken removes that reminder, its follow-up and the end-of-day one (' + before + ' → ' + after.length + ')');
  // …and the follow-up, if it still arrived, says they're taken.
  const fu = await sw.evaluate(async r => { await showReminder({ r }); const n = await self.registration.getNotifications(); return n.map(x => x.title); }, rid0);
  ok(fu.includes('All caught up'), 'a late reminder for doses already taken says so');
  await p.waitForTimeout(2000);
  const uploaded = await p.evaluate(async () => Object.values(await DDStore.get('remindMap')).filter(x => x.at > Date.now()).length);
  ok(uploaded >= after.length, 'the new plan was uploaded after Taken');

  // Opened from a notification: Today with the doses highlighted.
  await p.goto(BASE + '/?dose=mA-0,mB-0#settings'); await p.waitForTimeout(800);
  ok(await p.isVisible('#v-today') && (await p.$$('#plan li.flash')).length === 2 && !/dose=/.test(p.url()), 'tapping a notification opens Today on those doses');
  await p.screenshot({ path: SHOTS + '/p3-open.png' });

  // Turn off: the server forgets the phone.
  await p.goto(BASE + '/#settings'); await p.waitForTimeout(400);
  await p.click('#rmOff'); await p.waitForSelector('#rmOn');
  const st = await fetch(BASE + '/api/push/test', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(me) }).then(r => r.status);
  ok(st === 404 && !(await p.evaluate(() => DDStore.get('push'))), 'turning off deletes the phone on the server');

  // Only real push services are accepted.
  const bad = await fetch(BASE + '/api/push/subscribe', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sub: { endpoint: 'https://evil.example/p', keys: { p256dh: 'x', auth: 'y' } } }) }).then(r => r.status);
  ok(bad === 400, 'other endpoints are refused');

  // Denied: explains the iPhone setting.
  const p2 = await (await b.newContext({ ...devices['iPhone 13'] })).newPage();
  await p2.addInitScript(() => { Object.defineProperty(Notification, 'permission', { get: () => 'denied' }); });
  await signup(p2, 'pd'); await p2.goto(BASE + '/#settings'); await p2.waitForTimeout(600);
  ok(/Notifications are blocked/.test(await p2.textContent('#remind')) && /Allow Notifications/.test(await p2.textContent('#remind')), 'blocked: explains the iPhone setting');
  await p2.screenshot({ path: SHOTS + '/p4-denied.png' });

  ok(!errs.length, 'no page errors ' + errs.join(' | '));
  await b.close(); srv.close();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
  process.exit(fails ? 1 : 0);
})();
