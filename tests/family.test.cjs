// Family sharing: a caregiver asks to follow, the owner approves with a matching number, and the caregiver sees
// whether doses were taken. The server only holds ciphertext; strangers can't read it; either side can end it.
const { chromium, devices } = require('playwright');
const BASE = process.env.BASE || 'http://localhost:8787';
const SHOTS = process.env.SHOTS || require('os').tmpdir();
(async () => {
  const b = await chromium.launch();
  const errs = []; let fails = 0;
  const ok = (c, msg) => { if (!c) fails++; console.log((c ? 'PASS ' : 'FAIL ') + msg); };
  async function person(tag) {
    const ctx = await b.newContext({ ...devices['iPhone 13'], deviceScaleFactor: +(process.env.DSF || 1) });
    const p = await ctx.newPage();
    p.on('pageerror', e => errs.push(tag + ' pageerror ' + e.message));
    p.on('console', m => { if (m.type() === 'error' && !/404|Failed to load resource/.test(m.text())) errs.push(tag + ' console ' + m.text()); });
    const email = tag + Date.now() + '@test.dev';
    await p.goto(BASE + '/');
    await p.fill('#em', email);
    await p.click('[data-acct] [data-a=email]');
    await p.waitForSelector('[data-acct] b.mono');
    await p.fill('#code', (await p.textContent('[data-acct] b.mono')).trim());
    await p.click('[data-acct] [data-a=verify]');
    await p.waitForSelector('#consent'); await p.check('#consent');
    await p.click('[data-acct] [data-a=consent]');
    await p.waitForSelector('[data-acct] [data-a=enter]'); await p.click('[data-acct] [data-a=enter]');
    await p.waitForTimeout(500);
    return { p, email };
  }
  const owner = await person('own'), carer = await person('care'), stranger = await person('str');
  const O = owner.p, C = carer.p;

  // Owner: two doses a day, with a private note
  await O.goto(BASE + '/#meds'); await O.waitForTimeout(300);
  await O.click('#add'); await O.fill('#fn', 'Lisinopril'); await O.fill('#fd', '10 mg'); await O.fill('#fx', 'secret note');
  await O.selectOption('#fk', '2'); await O.click('#form .barbtn.save'); await O.waitForTimeout(300);
  await O.goto(BASE + '/#today'); await O.waitForTimeout(300);
  await O.click('#plan li >> nth=0 >> button'); await O.waitForTimeout(2500);

  // Caregiver asks to follow
  await C.goto(BASE + '/#settings'); await C.waitForSelector('#family:not([hidden])');
  ok(/Follow someone/.test(await C.textContent('#family')), 'Settings has Family sharing with Follow someone');
  await C.click('#family [data-a=follow]');
  await C.fill('#fem', carer.email); await C.click('#family [data-a=followgo]');
  ok(/your own email/.test(await C.textContent('#family')), 'can\'t follow yourself');
  await C.fill('#fem', owner.email); await C.fill('#flabel', 'Mom'); await C.click('#family [data-a=followgo]');
  await C.waitForSelector('#family .mcode');
  const ccode = (await C.textContent('#family .mcode')).trim();
  await C.screenshot({ path: SHOTS + '/f1-waiting.png' });

  // Owner sees the request (checked when the app comes back to the front) with the same number
  await O.reload(); await O.waitForSelector('.dlg .mcode', { timeout: 20000 });
  ok((await O.textContent('.dlg .mcode')).trim() === ccode && (await O.textContent('.dlg')).includes(carer.email), 'owner is asked, with the caregiver\'s email and the same number ' + ccode);
  ok(await O.evaluate(() => document.activeElement?.dataset.x === 'no'), 'Decline has focus, so Enter doesn\'t share by accident');
  await O.screenshot({ path: SHOTS + '/f2-approve.png' });
  await O.click('.dlg [data-x=yes]'); await O.waitForTimeout(1500);

  await C.waitForSelector('#family [data-fview]', { timeout: 20000 });
  await C.goto(BASE + '/#today'); await C.waitForSelector('.fcard');
  await C.waitForFunction(() => /1 of 2 doses taken today/.test(document.querySelector('.fcard')?.textContent || ''), null, { timeout: 15000 }).catch(() => {});
  const card = await C.textContent('.fcard');
  ok(/Mom/.test(card) && /1 of 2 doses taken today/.test(card), 'caregiver\'s Today shows: ' + card.replace(/\s+/g, ' '));
  await C.screenshot({ path: SHOTS + '/f3-today.png' });
  await C.click('[data-fview]'); await C.waitForSelector('#rep:not([hidden]) .flist');
  const sheet = await C.textContent('#rep');
  ok(/Lisinopril 10 mg/.test(sheet) && /✓ Taken/.test(sheet) && !/secret note/.test(sheet), 'See doses lists today\'s doses, no notes');
  await C.screenshot({ path: SHOTS + '/f4-sheet.png' });
  await C.click('#rep-x');

  // What the server holds is ciphertext only
  const id = await C.evaluate(() => DD.get().following.find(f => !f.gone).id);
  const raw = await C.evaluate(async id => (await fetch('/api/share/view', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }) })).text(), id);
  ok(/"iv"/.test(raw) && !/Lisinopril|secret/.test(raw), 'server copy is encrypted');
  const owned = await O.evaluate(() => JSON.stringify(DD.get().shares));
  ok(owned.includes(carer.email) && !owned.includes('"wrap"'), 'owner keeps the share key in their own encrypted data');
  const st = await stranger.p.evaluate(async id => (await fetch('/api/share/view', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }) })).status, id);
  ok(st === 404, 'another account can\'t fetch it: ' + st);
  const dek = await C.evaluate(async () => JSON.stringify(Object.keys(DD.get())));
  ok(!(await C.evaluate(() => DD.get().meds.some(m => m.name === 'Lisinopril'))), 'caregiver\'s own med list is untouched');

  // Owner takes the second dose; the caregiver sees it after the next update
  await O.click('#plan li:not(.done) button'); await O.waitForTimeout(1000);
  if (await O.isVisible('#cel.on')) await O.click('#celX'); await O.waitForTimeout(2000);
  await C.reload(); await C.waitForFunction(() => /2 of 2 doses taken today/.test(document.querySelector('.fcard')?.textContent || ''), null, { timeout: 15000 }).catch(() => {});
  ok(/2 of 2 doses taken today/.test(await C.textContent('.fcard')), 'a new dose shows up for the caregiver');

  // Owner stops sharing
  await O.goto(BASE + '/#settings'); await O.waitForSelector('#family [data-a=unshare]');
  ok((await O.textContent('#family')).includes(carer.email), 'owner\'s Settings lists who can see their doses');
  await O.screenshot({ path: SHOTS + '/f5-settings.png' });
  await O.click('#family [data-a=unshare]'); await O.click('#family [data-a=unshare]'); await O.waitForTimeout(800);
  ok(!(await O.$('#family [data-a=unshare]')), 'Stop sharing (tap twice) removes them');
  await C.reload(); await C.waitForTimeout(2500);
  ok(/stopped sharing/.test(await C.textContent('.fcard')), 'caregiver sees they stopped sharing');
  await C.goto(BASE + '/#settings'); await C.click('#family [data-a=unfollow]'); await C.click('#family [data-a=unfollow]'); await C.waitForTimeout(500);
  await C.goto(BASE + '/#today'); await C.waitForTimeout(400);
  ok(!(await C.$('.fcard')), 'caregiver removes them');

  // Declining
  await C.goto(BASE + '/#settings'); await C.click('#family [data-a=follow]');
  await C.fill('#fem', owner.email); await C.click('#family [data-a=followgo]'); await C.waitForSelector('#family .mcode');
  await O.reload(); await O.waitForSelector('.dlg', { timeout: 20000 }); await O.click('.dlg [data-x=no]');
  await C.waitForFunction(() => /declined/.test(document.querySelector('#family')?.textContent || ''), null, { timeout: 15000 }).catch(() => {});
  ok(/declined/.test(await C.textContent('#family')), 'a declined request says so');

  ok(!errs.length, 'no console errors ' + errs.join(' | '));
  await b.close();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
  process.exit(fails ? 1 : 0);
})();
