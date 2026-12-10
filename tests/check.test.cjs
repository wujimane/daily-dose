// "Can I take this?" quick check and the "Sometimes I take" list, against the real FDA database.
const { chromium, devices } = require('playwright');
const BASE = process.env.BASE || 'http://localhost:8787';
const SHOTS = process.env.SHOTS || require('os').tmpdir();
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices['iPhone 13'], deviceScaleFactor: 1 });
  await ctx.addInitScript(() => { navigator.mediaDevices.getUserMedia = async () => { throw new Error('no camera'); }; });
  const p = await ctx.newPage();
  const errs = []; let fails = 0;
  p.on('pageerror', e => errs.push('pageerror ' + e.message));
  p.on('console', m => { if (m.type() === 'error' && !/no camera/.test(m.text())) errs.push('console ' + m.text()); });
  const ok = (c, msg) => { if (!c) fails++; console.log((c ? 'PASS ' : 'FAIL ') + msg); };
  await p.goto(BASE + '/');
  await p.fill('#em', 'chk' + Date.now() + '@test.dev');
  await p.click('[data-acct] [data-a=email]');
  await p.waitForSelector('[data-acct] b.mono');
  await p.fill('#code', (await p.textContent('[data-acct] b.mono')).trim());
  await p.click('[data-acct] [data-a=verify]');
  await p.waitForSelector('#consent'); await p.check('#consent');
  await p.click('[data-acct] [data-a=consent]');
  await p.waitForSelector('[data-acct] [data-a=enter]'); await p.click('[data-acct] [data-a=enter]');
  await p.waitForTimeout(500);
  await p.goto(BASE + '/#meds'); await p.waitForTimeout(600);
  const done = () => p.waitForSelector('#sc-res .sc-r, #sc-res .sc-status:not(:has(.spin))', { timeout: 60000 });

  // add two daily meds through search
  for (const name of ['fluoxetine', 'lisinopril']) {
    await p.click('#scanbtn'); await p.fill('#sc-q', name); await p.click('[data-sc=search]'); await done();
    await p.click('#sc-res [data-sc=pick] >> nth=0');
    await p.waitForSelector('#form:not([hidden])', { timeout: 30000 });
    await p.click('#form .barbtn.save'); await p.waitForTimeout(300);
  }
  const saved = await p.evaluate(() => DD.get().meds.map(m => ({ n: m.name, ix: (m.label?.ix || '').length, cls: m.label?.cls })));
  console.log('saved', JSON.stringify(saved));
  ok(saved.length === 2 && saved.every(m => m.ix > 1000 && m.cls?.length), 'saved meds carry interaction text and drug class');

  // quick check: Advil
  await p.click('#checkbtn');
  ok(await p.isVisible('text=Can I take this?'), 'quick check opens');
  await p.fill('#sc-q', 'advil'); await p.click('[data-sc=search]'); await done();
  ok(await p.textContent('#sc-res [data-sc=pick] >> nth=0') === 'Check this', 'results say Check this');
  await p.click('#sc-res [data-sc=pick] >> nth=0');
  await p.waitForSelector('.ck', { timeout: 30000 });
  const cards = await p.$$eval('.ck', e => e.map(x => x.innerText.replace(/\s+/g, ' ')));
  cards.forEach(c => console.log('  card:', c.slice(0, 220)));
  ok(cards.some(c => /^Fluoxetine/i.test(c) && /NSAID|nonsteroidal/i.test(c)), 'Advil flags fluoxetine (NSAIDs)');
  ok(cards.some(c => /^Lisinopril/i.test(c) && /NSAID|non-?steroidal/i.test(c)), 'Advil flags lisinopril (NSAIDs)');
  ok(await p.isVisible('text=pharmacist can check for free'), 'caveat shown');
  ok((await p.evaluate(() => DD.get().meds.length)) === 2, 'quick check saved nothing');
  await p.screenshot({ path: SHOTS + '/check-advil.png', fullPage: false });

  // Tylenol: nothing for these two
  await p.click('.acts [data-sc=check]');
  await p.fill('#sc-q', 'tylenol'); await p.click('[data-sc=search]'); await done();
  const tyRows = await p.$$eval('#sc-res .sc-r', e => e.map(x => x.innerText.replace(/\s+/g, ' ')));
  ok(tyRows.length && !tyRows.some(r => /lidocaine/i.test(r)) && !/infant|child/i.test(tyRows[0]), 'tylenol: only acetaminophen products, adult first: ' + tyRows[0]);
  await p.click('#sc-res [data-sc=pick] >> nth=0');
  await p.waitForSelector('.ck', { timeout: 30000 });
  const ty = await p.$$eval('.ck', e => e.map(x => x.innerText.replace(/\s+/g, ' ')));
  console.log('tylenol', ty.map(x => x.slice(0, 160)));

  // back to Advil and add it to Sometimes I take
  await p.click('.acts [data-sc=check]');
  await p.fill('#sc-q', 'advil'); await p.click('[data-sc=search]'); await done();
  await p.click('#sc-res [data-sc=pick] >> nth=0'); await p.waitForSelector('.ck');
  await p.click('[data-sc=sometimes]');
  await p.waitForSelector('#form:not([hidden])');
  ok(await p.inputValue('#fsch') === '1' && await p.isHidden('#fsched'), 'form opens as Only sometimes, times hidden');
  await p.click('#form .barbtn.save'); await p.waitForTimeout(400);
  ok(await p.isVisible('text=Sometimes I take'), 'Sometimes I take section shows');
  const flags = await p.$$eval('.med .flag', e => e.map(x => x.innerText));
  console.log('flags', flags);
  ok(flags.length >= 2, 'meds list flags label mentions');
  await p.click('[data-took]'); await p.waitForTimeout(200);
  ok(/Last taken .* today/.test(await p.textContent('.med:has([data-untook])')), 'Took one logs a time');
  await p.screenshot({ path: SHOTS + '/check-meds.png', fullPage: true });
  await p.click('[data-untook]'); await p.waitForTimeout(200);
  ok(await p.isVisible('text=None logged yet'), 'Undo removes it');
  await p.goto(BASE + '/#today'); await p.waitForTimeout(400);
  const today = await p.$$eval('#plan .nm', e => e.map(x => x.innerText));
  ok(!today.some(t => /advil/i.test(t)), 'Sometimes meds stay off Today: ' + today.join(', '));
  // About shows the other meds section
  await p.goto(BASE + '/#meds'); await p.waitForTimeout(300);
  await p.click('.med >> nth=0'); await p.waitForSelector('.sheet.scan');
  ok(await p.isVisible('text=With your other meds'), 'About shows With your other meds');

  // clean up the test account
  await p.evaluate(() => fetch('/api/account', { method: 'DELETE' })).catch(() => {});
  ok(!errs.length, 'no console errors ' + errs.join(' | '));
  await b.close(); process.exit(fails ? 1 : 0);
})();
