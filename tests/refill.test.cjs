// Refill tracking: supply counts down with Taken, Today warns a week out, "I picked it up" adds a fill.
const { chromium, devices } = require('playwright');
const BASE = process.env.BASE || 'http://localhost:8787';
const SHOTS = process.env.SHOTS || require('os').tmpdir();
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices['iPhone 13'], deviceScaleFactor: +(process.env.DSF || 1) });
  const p = await ctx.newPage();
  const errs = []; let fails = 0;
  p.on('pageerror', e => errs.push('pageerror ' + e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push('console ' + m.text()); });
  const ok = (c, msg) => { if (!c) fails++; console.log((c ? 'PASS ' : 'FAIL ') + msg); };
  await p.goto(BASE + '/');
  await p.fill('#em', 'rf' + Date.now() + '@test.dev');
  await p.click('[data-acct] [data-a=email]');
  await p.waitForSelector('[data-acct] b.mono');
  await p.fill('#code', (await p.textContent('[data-acct] b.mono')).trim());
  await p.click('[data-acct] [data-a=verify]');
  await p.waitForSelector('#consent'); await p.check('#consent');
  await p.click('[data-acct] [data-a=consent]');
  await p.waitForSelector('[data-acct] [data-a=enter]'); await p.click('[data-acct] [data-a=enter]');
  await p.waitForTimeout(500);

  const rx = await p.evaluate(() => [DDScan._test.rxInfo('FLUOXETINE 20MG\nQTY: 30   REFILLS: 3'), DDScan._test.rxInfo('QTY 90 NO REFILLS'), DDScan._test.rxInfo('TAKE 1 DAILY')]);
  ok(rx[0].n === 30 && rx[0].refills === 3 && rx[1].refills === 0 && rx[1].qty === 90 && rx[2] === null, 'reads QTY and REFILLS from a pharmacy label');

  // two doses a day, 10 pills → 5 days → warned
  await p.goto(BASE + '/#meds'); await p.waitForTimeout(400);
  await p.click('#add'); await p.fill('#fn', 'Lisinopril'); await p.fill('#fd', '10 mg');
  await p.selectOption('#fk', '2'); await p.fill('#fq', '10'); await p.fill('#fr', '2'); await p.fill('#ff', '30');
  await p.screenshot({ path: SHOTS + '/r1-form.png' });
  await p.click('#form .barbtn.save'); await p.waitForTimeout(300);
  const row = await p.textContent('.med');
  ok(/10 left · about 5 days · 2 refills/.test(row), 'meds row shows supply: ' + row.replace(/\s+/g, ' '));
  await p.goto(BASE + '/#today'); await p.waitForTimeout(400);
  const card = await p.textContent('.refill').catch(() => '');
  ok(/Lisinopril: 10 left/.test(card) && /About 5 days/.test(card) && /2 refills left/.test(card), 'Today warns: ' + card.replace(/\s+/g, ' '));
  await p.evaluate(() => document.querySelector('#refills').scrollIntoView({ block: 'start' })); await p.waitForTimeout(200); await p.screenshot({ path: SHOTS + '/r2-today.png' });
  await p.click('#plan [data-k] >> nth=0'); await p.waitForTimeout(300);
  ok(/9 left/.test(await p.textContent('.refill')), 'Taken counts down');
  await p.click('#plan [data-k] >> nth=0'); await p.waitForTimeout(300);
  ok(/10 left/.test(await p.textContent('.refill')), 'undoing Taken counts back up');
  await p.click('[data-refill]'); await p.waitForTimeout(300);
  ok(!(await p.$('.refill')), 'picked it up: warning goes away');
  await p.goto(BASE + '/#meds'); await p.waitForTimeout(300);
  ok(/40 left · about 20 days · 1 refill/.test(await p.textContent('.med')), 'fill added, one refill used');
  await p.screenshot({ path: SHOTS + '/r3-meds.png' });

  // no pills-per-fill known: "Update count" opens the form on Meds, usable from Today
  await p.evaluate(() => DD.update(S => { S.meds[0].supply = { n: 3, at: Date.now(), per: 1, refills: null, qty: null }; }));
  await p.goto(BASE + '/#today'); await p.waitForTimeout(400);
  ok(/Update count/.test(await p.textContent('.refill [data-refill]')), 'Today shows Update count');
  await p.click('[data-refill]'); await p.waitForTimeout(500);
  const shown = await p.evaluate(() => { const f = document.querySelector('#form'), r = f.getBoundingClientRect(); return location.hash === '#meds' && !f.hidden && r.width > 0 && r.height > 0 && document.activeElement?.id === 'fq'; });
  ok(shown, 'Update count opens the visible edit form with the count field focused');
  await p.fill('#fq', '30'); await p.click('#form .barbtn.save'); await p.waitForTimeout(300);
  ok(/30 left/.test(await p.textContent('.med')) && !(await p.evaluate(() => document.body.classList.contains('noscroll'))), 'saving the count works and the page scrolls again');

  const settled = await p.evaluate(() => {
    DD.update(S => { const m = S.meds[0], k = (d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'))(new Date(Date.now() - 85 * 864e5));
      m.supply = { n: 100, at: Date.now() - 86 * 864e5, per: 1 }; S.log[k] = { [m.id + '-0']: 480, [m.id + '-1']: 1200 }; S.lastEval = k; });
    return true;
  });
  await p.reload(); await p.waitForTimeout(800);
  const after = await p.evaluate(() => { const m = DD.get().meds[0]; return { n: m.supply.n, oldDays: Date.now() - m.supply.at > 79 * 864e5 }; });
  ok(settled && after.n === 98 && after.oldDays, 'doses older than 80 days fold into the count: ' + JSON.stringify(after));
  ok(/98 left/.test(await p.textContent('.med')), 'count unchanged by the fold');

  await p.evaluate(() => fetch('/api/account', { method: 'DELETE' })).catch(() => {});
  ok(!errs.length, 'no console errors ' + errs.join(' | '));
  await b.close(); process.exit(fails ? 1 : 0);
})();
