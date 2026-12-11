// Schedule types: every other day, certain days of the week, tapering doses. Off days don't count against the streak.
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
  await p.fill('#em', 'sc' + Date.now() + '@test.dev');
  await p.click('[data-acct] [data-a=email]');
  await p.waitForSelector('[data-acct] b.mono');
  await p.fill('#code', (await p.textContent('[data-acct] b.mono')).trim());
  await p.click('[data-acct] [data-a=verify]');
  await p.waitForSelector('#consent'); await p.check('#consent');
  await p.click('[data-acct] [data-a=consent]');
  await p.waitForSelector('[data-acct] [data-a=enter]'); await p.click('[data-acct] [data-a=enter]');
  await p.waitForTimeout(500);

  const T = await p.evaluate(() => DD._test.today()), day = n => p.evaluate(([t, n]) => DD._test.addDays(t, n), [T, n]);
  const dow = await p.evaluate(t => { const [y, m, d] = t.split('-').map(Number); return new Date(y, m - 1, d).getDay(); }, T);
  const add = async (name, fill) => {
    await p.goto(BASE + '/#meds'); await p.waitForTimeout(300);
    await p.click('#add'); await p.fill('#fn', name); await p.fill('#fd', '10 mg');
    await fill();
    await p.click('#form .barbtn.save'); await p.waitForTimeout(300);
  };

  // every other day, starting today: on today, off tomorrow
  await add('Alpha', async () => { await p.selectOption('#fsch', 'alt'); ok(await p.isVisible('#fstart') && !(await p.isVisible('#fx-week')), 'every other day shows its start date only'); await p.fill('#fstart', T); });
  // every other day, started yesterday: off today
  await add('Beta', async () => { await p.selectOption('#fsch', 'alt'); await p.fill('#fstart', await day(-1)); });
  // weekly: today only, and a different day only
  await add('Gamma', async () => {
    await p.selectOption('#fsch', 'week');
    for (const i of [0, 1, 2, 3, 4, 5, 6]) { const box = p.locator(`#fx-week input[value="${i}"]`); if ((i === dow) !== await box.isChecked()) await box.locator('xpath=..').click(); }
  });
  await p.screenshot({ path: SHOTS + '/s1-meds.png' });
  await add('Delta', async () => {
    await p.selectOption('#fsch', 'week');
    for (const i of [0, 1, 2, 3, 4, 5, 6]) { const box = p.locator(`#fx-week input[value="${i}"]`); if ((i === (dow + 1) % 7) !== await box.isChecked()) await box.locator('xpath=..').click(); }
  });
  // taper: 40 mg ×2 days (2 pills), 20 mg ×2 days (1 pill), started yesterday → today is day 2, 40 mg
  await add('Prednisone', async () => {
    await p.selectOption('#fsch', 'taper'); await p.fill('#fstart2', await day(-1));
    await p.fill('#fsd0', '40 mg'); await p.fill('#fsn0', '2'); await p.fill('#fsp0', '2');
    await p.fill('#fsd1', '20 mg'); await p.fill('#fsn1', '2'); await p.fill('#fsp1', '1');
    await p.click('#faddstep'); ok(await p.evaluate(() => document.activeElement.id === 'fsd2'), 'Add a step adds a third row and focuses it');
    await p.click('[data-rmstep="2"]'); ok(!(await p.$('#fsd2')) && await p.inputValue('#fsd1') === '20 mg', 'removing a step keeps what was typed in the others');
    await p.fill('#fq', '5');
    await p.screenshot({ path: SHOTS + '/s2-taper-form.png' });
  });

  const meds = await p.evaluate(() => [...document.querySelectorAll('.med')].map(e => e.textContent.replace(/\s+/g, ' ')));
  const row = n => meds.find(t => t.startsWith(n)) || '';
  ok(/every other day · today/.test(row('Alpha')), 'meds row: ' + row('Alpha').slice(0, 70));
  ok(/every other day · next tomorrow/.test(row('Beta')), 'meds row: ' + row('Beta').slice(0, 70));
  ok(/· (Sun|Mon|Tue|Wed|Thu|Fri|Sat)About/.test(row('Gamma')), 'meds row: ' + row('Gamma').slice(0, 70));
  ok(/Prednisone 40 mg/.test(row('Prednisone')) && /tapering · day 2 of 4 · then 20 mg in 1 day/.test(row('Prednisone')), 'meds row: ' + row('Prednisone').slice(0, 90));

  await p.goto(BASE + '/#today'); await p.waitForTimeout(400);
  const plan = await p.evaluate(() => [...document.querySelectorAll('#plan li .nm')].map(e => e.textContent.trim()));
  ok(plan.includes('Alpha 10 mg') && !plan.some(t => t.startsWith('Beta')), 'Today: every-other-day med on its day, not off it: ' + plan.join(' | '));
  ok(plan.includes('Gamma 10 mg') && !plan.some(t => t.startsWith('Delta')), 'Today: weekly med only on its weekday');
  ok(plan.includes('Prednisone 40 mg'), 'Today: taper shows today\'s step dose');
  await p.screenshot({ path: SHOTS + '/s3-today.png' });

  const r = await p.evaluate(([T]) => {
    const t = DD._test, S = DD.get(), id = n => S.meds.find(m => m.name === n);
    const P = id('Prednisone'), A = id('Alpha'), G = id('Gamma');
    const doses = n => t.onDay(P, t.addDays(T, n));
    return {
      taper: [0, 1, 2, 3].map(n => doses(n) && doses(n).dose),
      alt: [0, 1, 2, 3, 4].map(n => !!t.onDay(A, t.addDays(T, n))),
      week: [0, 1, 2, 3, 4, 5, 6, 7].map(n => !!t.onDay(G, t.addDays(T, n))),
      done: t.schedText(P, t.addDays(T, 3)),
      sup: t.supplyOf(P.id),
    };
  }, [T]);
  ok(JSON.stringify(r.taper) === '["40 mg","20 mg","20 mg",null]', 'taper steps by day, then stops: ' + JSON.stringify(r.taper));
  ok(r.done === 'taper finished', 'after the last step: ' + r.done);
  ok(JSON.stringify(r.alt) === '[true,false,true,false,true]', 'every other day: ' + JSON.stringify(r.alt));
  ok(JSON.stringify(r.week) === '[true,false,false,false,false,false,false,true]', 'weekly repeats each week');
  // 5 pills: today 2 (40 mg = 2 pills), then 1, 1 → taper over before they run out
  ok(r.sup && r.sup.left === 5 && r.sup.days === null && !r.sup.low, 'taper with enough pills never warns: ' + JSON.stringify(r.sup));

  // Taking the 2-pill dose uses 2 pills
  await p.click('#plan li:has-text("Prednisone") button'); await p.waitForTimeout(200);
  ok((await p.evaluate(() => DD._test.supplyOf(DD.get().meds.find(m => m.name === 'Prednisone').id).left)) === 3, 'Taken on a 2-pill step counts 2 pills');

  // Off days don't break the streak: Beta was off yesterday? use a fresh check of rollover with an alt med only.
  const streak = await p.evaluate(([T]) => {
    const t = DD._test; let res;
    DD.update(S => { S.meds = S.meds.filter(m => m.name === 'Beta'); S.meds[0].added = t.addDays(T, -6); S.meds[0].sch.from = t.addDays(T, -5); S.log = {}; S.days = {}; S.hist = []; S.streak = 3; S.freezes = 0; S.lastEval = t.addDays(T, -3);
      S.log[t.addDays(T, -1)] = { [S.meds[0].id + '-0']: 480 }; });
    return t.addDays(T, -1);
  }, [T]);
  await p.reload(); await p.waitForTimeout(800);
  const after = await p.evaluate(() => { const S = DD.get(); return { streak: S.streak, days: S.days }; });
  // Beta from T-5: dose days T-5, T-3, T-1. lastEval T-3 → settles T-2 (off) and T-1 (taken).
  ok(after.streak === 4 && !after.days[await day(-2)] && after.days[streak] && after.days[streak].r === 'd', 'off days are skipped, taken day counts: ' + JSON.stringify(after));

  // Edit form round-trip keeps the schedule
  await p.evaluate(() => DD.update(S => { S.meds.push({ id: 'mt', name: 'Taper', dose: '', note: '', vary: false, w: [{ s: '08:00', e: '08:00' }], added: '2020-01-01', sch: { t: 'taper', from: '2099-01-01', steps: [{ dose: '3 mg', days: 5, n: null }, { dose: '1 mg', days: 4, n: null }] } }); }));
  await p.goto(BASE + '/#meds'); await p.waitForTimeout(300);
  ok(/tapering · starts/.test(await p.textContent('.med[data-id="mt"]')), 'a taper that hasn\'t started says when it starts');
  await p.click('[data-e="mt"]'); await p.waitForTimeout(200);
  ok(await p.inputValue('#fsch') === 'taper' && await p.inputValue('#fsd1') === '1 mg' && await p.inputValue('#fsn0') === '5', 'edit form reopens with the taper steps');
  await p.selectOption('#fsch', 'week'); await p.evaluate(() => document.querySelectorAll('#fx-week input:checked').forEach(i => i.click()));
  await p.click('#form .barbtn.save'); await p.waitForTimeout(200);
  ok(await p.isVisible('#form') && /Pick at least one day/.test(await p.textContent('.toast')), 'weekly with no days asks for a day');
  await p.click('#fcancel');

  ok(!errs.length, 'no console errors ' + errs.join(' | '));
  await b.close();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
  process.exit(fails ? 1 : 0);
})();
