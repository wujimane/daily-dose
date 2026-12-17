// Emergency contacts: add one by text or email, they get an invite and must agree on a web page, then the cron
// messages them when a dose is still untaken. Messages carry only your name and the dose time.
// A local fake stands in for Twilio and Resend. Needs:
// npx wrangler dev --var TWILIO_SID:ACtest --var TWILIO_TOKEN:testtoken --var TWILIO_FROM:+15550001111 --var TWILIO_API:http://127.0.0.1:9912
//   --var EMAIL_MODE:resend --var RESEND_KEY:retest --var EMAIL_FROM:alerts@example.com --var RESEND_API:http://127.0.0.1:9912
const { chromium, devices } = require('playwright');
const http = require('http');
const BASE = process.env.BASE || 'http://localhost:8787';
const SHOTS = process.env.SHOTS || require('os').tmpdir();
const texts = [], all = [], emails = []; let stopNext = false;
// A fresh number each run, so invites left queued by other runs (sent once texting is on) don't count here.
const NUM = String(2000000 + Math.floor(Math.random() * 7999999)), E164 = '+1555' + NUM, NUM2 = String(2000000 + Math.floor(Math.random() * 7999999));
const srv = http.createServer((req, res) => {
  const parts = []; req.on('data', c => parts.push(c)); req.on('end', () => {
    if (req.url.startsWith('/emails')) { emails.push(Object.assign(JSON.parse(Buffer.concat(parts).toString()), { auth: req.headers.authorization })); res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"id":"e1"}'); }
    const f = new URLSearchParams(Buffer.concat(parts).toString());
    const auth = Buffer.from((req.headers.authorization || '').replace('Basic ', ''), 'base64').toString();
    if (stopNext) { stopNext = false; res.writeHead(400, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ code: 21610, message: 'unsubscribed' })); }
    const t = { path: req.url, auth, to: f.get('To'), from: f.get('From'), body: f.get('Body') };
    all.push(t); if (t.to === E164 || t.to === '+1555' + NUM2) texts.push(t);
    res.writeHead(201, { 'content-type': 'application/json' }); res.end('{"sid":"SMx"}');
  });
}).listen(9912, '127.0.0.1');

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices['iPhone 13'] });
  const p = await ctx.newPage();
  const errs = []; let fails = 0;
  p.on('pageerror', e => errs.push('pageerror ' + e.message));
  const ok = (c, msg) => { if (!c) fails++; console.log((c ? 'PASS ' : 'FAIL ') + msg); };
  const cron = () => fetch(BASE + '/cdn-cgi/local/explorer/api/local/scheduled?worker=daily-dose', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cron: '* * * * *' }) });
  // After a reload the app unlocks onto Today; then open Settings.
  const toSettings = async () => { await p.reload(); await p.waitForTimeout(900); await p.evaluate(() => DD.show('settings')); await p.waitForTimeout(600); };
  const wait = async n => { for (let i = 0; i < 40 && texts.length < n; i++) await new Promise(r => setTimeout(r, 150)); };
  await p.goto(BASE + '/');
  const myEmail = 'al' + Date.now() + '@test.dev';
  await p.fill('#em', myEmail);
  await p.click('[data-acct] [data-a=email]');
  // With email switched on, the sign-in code comes by email (to the fake); otherwise it's on screen.
  let code = null;
  for (let i = 0; i < 60 && !code; i++) {
    const m = emails.find(e => e.to === myEmail || (Array.isArray(e.to) && e.to.includes(myEmail)));
    code = m ? /(\d{6})/.exec(m.subject)[1] : await p.textContent('[data-acct] b.mono', { timeout: 100 }).catch(() => null);
    if (!code) await p.waitForTimeout(150);
  }
  await p.fill('#code', String(code).trim());
  await p.click('[data-acct] [data-a=verify]');
  await p.waitForSelector('#consent'); await p.check('#consent');
  await p.click('[data-acct] [data-a=consent]');
  await p.waitForSelector('[data-acct] [data-a=enter]'); await p.click('[data-acct] [data-a=enter]');
  await p.waitForTimeout(500);
  await p.evaluate(() => DD.update(S => { S.meds = [
    { id: 'mA', name: 'Fluoxetine', dose: '20 mg', w: [{ s: '08:00', e: '08:00' }, { s: '20:00', e: '20:00' }], added: '2026-01-01' },
    { id: 'mB', name: 'Lisinopril', dose: '10 mg', w: [{ s: '08:00', e: '08:00' }], added: '2026-01-01' },
    { id: 'mC', name: 'Ibuprofen', dose: '200 mg', prn: true, w: [], added: '2026-01-01' }]; S.medsAt = Date.now(); }));
  const plan = await p.evaluate(() => DD.alertPlan(7));
  ok(plan.length >= 12 && plan.every(x => /^\d{1,2}:\d\d (AM|PM)$/.test(x.label)) && !JSON.stringify(plan).match(/Fluox|Lisin|mg/), 'alert plan: one per dose time, only times (' + plan.length + ') ' + JSON.stringify(plan.slice(0, 3)));

  await p.goto(BASE + '/#settings'); await p.waitForTimeout(700);
  ok(await p.isVisible('#alerts') && /Emergency contacts/.test(await p.textContent('#alerts')), 'Settings shows Emergency contacts');
  const order = await p.evaluate(() => [...document.querySelectorAll('#v-settings .panel')].map(x => x.id).filter(Boolean));
  ok(order.indexOf('alerts') < order.indexOf('family'), 'it sits above Family sharing');
  await p.evaluate(() => document.querySelector('#alerts').scrollIntoView()); await p.screenshot({ path: SHOTS + '/a1-empty.png' });
  await p.click('#alAdd');
  ok(await p.isVisible('#alAddr') && !(await p.isVisible('#alPick')), 'add form: name and number by hand (no contact picker on iPhone)');
  await p.fill('#alName', 'Mom'); await p.fill('#alAddr', '555 12'); await p.fill('#alSender', 'Mason');
  await p.click('#alSend'); await p.waitForTimeout(400);
  ok(/mobile number/.test(await p.textContent('#alerts')), 'a bad number is refused');
  await p.fill('#alAddr', '(555) ' + NUM.slice(0, 3) + '-' + NUM.slice(3));
  await p.screenshot({ path: SHOTS + '/a2-add.png' });
  await p.click('#alSend'); await wait(1);
  const inv = texts[0] || {};
  ok(inv.to === E164 && inv.from === '+15550001111' && inv.auth === 'ACtest:testtoken' && /Mason would like to text you/.test(inv.body) && /Reply STOP/.test(inv.body), 'invite text sent: ' + inv.body);
  ok(!/Fluox|Lisin|mg/.test(inv.body), 'invite names no meds');
  await p.waitForTimeout(500);
  ok(/Mom/.test(await p.textContent('#alerts')) && /Waiting for them to agree/.test(await p.textContent('#alerts')), 'list shows Mom, waiting');
  await p.screenshot({ path: SHOTS + '/a3-waiting.png' });

  // Before they agree: nothing is sent.
  const me = await p.evaluate(async () => { const r = await fetch('/api/sms/plan', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items: [{ at: Date.now() + 1200, label: '8:00 AM' }] }) }); return r.status; });
  await new Promise(r => setTimeout(r, 1500)); await cron(); await new Promise(r => setTimeout(r, 600));
  ok(me === 200 && texts.length === 1, 'no alert before they agree');

  // The contact's page: a link preview (GET) doesn't agree; the button does.
  const url = /(http\S+ok\?t=\S+)/.exec(inv.body)[1].replace('http://127.0.0.1:8787', BASE).replace('http://localhost:8787', BASE);
  const c = await (await b.newContext({ ...devices['iPhone 13'] })).newPage();
  await c.goto(url);
  ok(/Mason would like to text you if they miss a dose/.test(await c.textContent('h1')) && /never name a medication/.test(await c.textContent('body')), 'contact page explains, names no meds');
  await c.screenshot({ path: SHOTS + '/a4-contact.png' });
  await toSettings();
  ok(/Waiting/.test(await p.textContent('#alerts')), 'opening the link alone doesn\'t agree');
  await c.click('button[value=yes]'); await c.waitForTimeout(400); await wait(2);
  ok(/Thank you/.test(await c.textContent('h1')) && /Thanks. You'll get a text if Mason misses a dose/.test((texts[1] || {}).body || ''), 'agreeing: thank-you page and a welcome text');
  await toSettings();
  ok(/Gets a text if you miss a dose/.test(await p.textContent('#alerts')), 'owner sees Mom agreed');
  await p.evaluate(() => document.querySelector('#alerts').scrollIntoView()); await p.screenshot({ path: SHOTS + '/a5-active.png' });

  // A due alert: text with only the name and dose time.
  await p.evaluate(() => fetch('/api/sms/plan', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items: [{ at: Date.now() + 1200, label: '8:00 AM' }] }) }));
  await new Promise(r => setTimeout(r, 1500)); await cron(); await wait(3);
  ok(/Mason hasn't checked off a medication dose that was due at 8:00 AM/.test((texts[2] || {}).body || '') && texts[2].to === E164, 'alert text: ' + (texts[2] || {}).body);
  await cron(); await new Promise(r => setTimeout(r, 500));
  ok(texts.length === 3, 'sent once');

  // Only a time can go in a text.
  const bad = await p.evaluate(() => fetch('/api/sms/plan', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items: [{ at: Date.now() + 60000, label: 'Fluoxetine 20 mg' }] }) }).then(r => r.status));
  const badName = await p.evaluate(() => fetch('/api/sms/add', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ addr: '5551112222', sender: 'visit evil.com/x' }) }).then(r => r.status));
  ok(bad === 400 && badName === 400, 'other words can\'t be put into texts');

  // Taken uploads a new plan without those times.
  await p.evaluate(() => DD.update(S => { S.log[DD._test.today()] = { 'mA-0': 480, 'mB-0': 481 }; }));
  const after = await p.evaluate(() => DD.alertPlan(7));
  ok(!after.some(x => x.label === '8:00 AM' && new Date(x.at).toDateString() === new Date().toDateString()), 'doses taken today have no alert');

  // STOP: the provider refuses → the contact shows as stopped.
  await p.waitForTimeout(2500); // the app re-uploads its plan 1.5 s after a change; let that land first
  stopNext = true;
  await p.evaluate(() => fetch('/api/sms/plan', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items: [{ at: Date.now() + 1200, label: '8:00 PM' }] }) }));
  await new Promise(r => setTimeout(r, 1500)); await cron(); await new Promise(r => setTimeout(r, 600));
  await toSettings();
  ok(/Replied STOP/.test(await p.textContent('#alerts')), 'a contact who replied STOP shows as stopped');

  // Remove
  await p.click('[data-alrm]'); await p.click('[data-alrm]'); await p.waitForTimeout(500);
  ok(!/Mom/.test(await p.textContent('#alerts')) && !(await p.evaluate(() => DD.get().contacts.length)), 'remove deletes the contact');

  // Declining
  await p.click('#alAdd'); await p.fill('#alName', 'Sam'); await p.fill('#alAddr', '555' + NUM2); await p.click('#alSend'); await wait(4);
  const url2 = /(http\S+ok\?t=\S+)/.exec(texts[texts.length - 1].body)[1];
  await c.goto(url2.replace(/^http:\/\/[^/]+/, BASE)); await c.click('button[value=no]'); await c.waitForTimeout(300);
  await toSettings();
  ok(/Said no/.test(await p.textContent('#alerts')), 'a contact can say no');

  // By email
  const mail = 'mom' + NUM + '@example.com', ewait = async n => { for (let i = 0; i < 40 && emails.filter(e => e.to === mail).length < n; i++) await new Promise(r => setTimeout(r, 150)); };
  await p.click('[data-alrm]'); await p.click('[data-alrm]'); await p.waitForTimeout(500);
  await p.click('#alAdd'); await p.click('[data-alkind=email]');
  ok(await p.getAttribute('#alAddr', 'type') === 'email' && /Your name in the emails/.test(await p.textContent('#alerts')), 'Email switches the form to an email address');
  await p.fill('#alName', 'Dad'); await p.fill('#alAddr', mail);
  await p.evaluate(() => document.querySelector('#alerts').scrollIntoView()); await p.screenshot({ path: SHOTS + '/a7-email.png' });
  await p.click('#alSend'); await ewait(1);
  const ei = emails.filter(e => e.to === mail)[0] || {};
  ok(ei.from === 'alerts@example.com' && ei.auth === 'Bearer retest' && /Mason would like to email you/.test(ei.subject) && /To agree, open this link/.test(ei.text) && !/Fluox|Lisin|mg\b/.test(ei.text), 'invite email: ' + ei.subject);
  await c.goto(/(http\S+ok\?t=\S+)/.exec(ei.text)[1].replace(/^http:\/\/[^/]+/, BASE));
  ok(/would like to email you/.test(await c.textContent('h1')) && /email address/.test(await c.textContent('body')), 'agree page talks about email');
  await c.click('button[value=yes]'); await ewait(2);
  const ew = emails.filter(e => e.to === mail)[1] || {};
  ok(/You'll get an email if Mason misses a dose/.test(ew.text || '') && /api\/sms\/stop\?u=/.test(ew.text || ''), 'welcome email with a stop link');
  await p.waitForTimeout(2500);
  await p.evaluate(() => fetch('/api/sms/plan', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items: [{ at: Date.now() + 1200, label: '8:00 PM' }] }) }));
  await new Promise(r => setTimeout(r, 1500)); await cron(); await ewait(3);
  const ea = emails.filter(e => e.to === mail)[2] || {};
  ok(ea.subject === 'Mason missed a dose' && /due at 8:00 PM/.test(ea.text) && /To stop these emails: http/.test(ea.text), 'alert email: ' + ea.subject + ' / ' + (ea.text || '').split('\n')[0]);
  const stopUrl = /(https?\S+stop\?u=\S+)/.exec(ea.text)[1].replace(/^https?:\/\/[^/]+/, BASE); // the cron uses the live address
  await c.goto(stopUrl);
  ok(/Stop emails about Mason/.test(await c.textContent('h1')), 'stop link opens a page (doesn\'t stop on its own)');
  await c.click('button[value=stop]'); await c.waitForTimeout(300);
  await toSettings();
  ok(/Stopped the emails/.test(await p.textContent('#alerts')), 'after the stop button, the owner sees they stopped');

  ok(!errs.length, 'no page errors ' + errs.join(' | '));
  await b.close(); srv.close();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
  process.exit(fails ? 1 : 0);
})();
