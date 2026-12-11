// Home Screen app (standalone): switching screens must not change the URL, because on iPhone every #hash change
// makes iOS forget the camera permission and ask again.
const { chromium, devices } = require('playwright');
const BASE = process.env.BASE || 'http://localhost:8787';
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices['iPhone 13'] });
  await ctx.addInitScript(() => Object.defineProperty(navigator, 'standalone', { get: () => true }));
  const p = await ctx.newPage();
  const errs = []; let fails = 0;
  p.on('pageerror', e => errs.push('pageerror ' + e.message));
  const ok = (c, msg) => { if (!c) fails++; console.log((c ? 'PASS ' : 'FAIL ') + msg); };
  await p.goto(BASE + '/');
  await p.fill('#em', 'sa' + Date.now() + '@test.dev');
  await p.click('[data-acct] [data-a=email]');
  await p.waitForSelector('[data-acct] b.mono');
  await p.fill('#code', (await p.textContent('[data-acct] b.mono')).trim());
  await p.click('[data-acct] [data-a=verify]');
  await p.waitForSelector('#consent'); await p.check('#consent');
  await p.click('[data-acct] [data-a=consent]');
  await p.waitForSelector('[data-acct] [data-a=enter]'); await p.click('[data-acct] [data-a=enter]');
  await p.waitForTimeout(500);
  const url0 = p.url();
  const shown = () => p.evaluate(() => [...document.querySelectorAll('.view')].filter(v => !v.hidden).map(v => v.id).join());
  for (const v of ['meds', 'garden', 'settings', 'today']) {
    await p.click(`.tab[data-v=${v}]`); await p.waitForTimeout(250);
    ok(await shown() === 'v-' + v && p.url() === url0, `tab ${v} switches screens, URL unchanged`);
  }
  ok(await p.evaluate(() => document.querySelector('.tab[data-v=today]').getAttribute('aria-current') === 'page'), 'current tab is marked');
  await p.evaluate(() => DD.update(S => { S.meds.push({ id: 'mx', name: 'Test', dose: '', note: '', vary: false, w: [{ s: '08:00', e: '08:00' }], added: '2020-01-01', supply: { n: 2, at: Date.now(), per: 1 } }); }));
  await p.click('.tab[data-v=meds]'); await p.click('.tab[data-v=today]'); await p.waitForTimeout(300);
  await p.click('[data-refill]'); await p.waitForTimeout(500);
  ok(await shown() === 'v-meds' && await p.isVisible('#form') && p.url() === url0, 'Update count opens the form on Meds without a URL change');
  await p.click('#fcancel');
  await p.click('#scanbtn'); await p.waitForTimeout(800);
  const err = await p.evaluate(() => document.querySelector('#rep').innerText);
  ok(!/in Settings, or/.test(err), 'camera error no longer points to the app\'s Settings');
  ok(!errs.length, 'no page errors ' + errs.join(' | '));
  await b.close();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
  process.exit(fails ? 1 : 0);
})();
