// Day by day (Garden): log a dose you forgot or undo a wrong tap on any past day; the streak and garden follow.
// Sometimes I take: log how many you took (1 to 6), and the supply drops by that many.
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
  await p.fill('#em', 'hi' + Date.now() + '@test.dev');
  await p.click('[data-acct] [data-a=email]');
  await p.waitForSelector('[data-acct] b.mono');
  await p.fill('#code', (await p.textContent('[data-acct] b.mono')).trim());
  await p.click('[data-acct] [data-a=verify]');
  await p.waitForSelector('#consent'); await p.check('#consent');
  await p.click('[data-acct] [data-a=consent]');
  await p.waitForSelector('[data-acct] [data-a=enter]'); await p.click('[data-acct] [data-a=enter]');
  await p.waitForTimeout(500);

  // One dose a day since 4 days ago: taken, taken, forgot to tap, taken. Plus an old day 120 days back.
  const T = await p.evaluate(() => DD._test.today()), D = n => p.evaluate(([t, n]) => DD._test.addDays(t, n), [T, n]);
  const d4 = await D(-4), d3 = await D(-3), d2 = await D(-2), d1 = await D(-1), old = await D(-120);
  await p.evaluate(([d4, d3, d1, old, d5]) => DD.update(S => {
    S.meds = [{ id: 'mh', name: 'Metformin', dose: '500 mg', note: '', vary: false, w: [{ s: '08:00', e: '08:00' }], added: d4 }];
    S.log = { [d4]: { 'mh-0': 490 }, [d3]: { 'mh-0': 485 }, [d1]: { 'mh-0': 500 }, [old]: { 'mh-0': 480 } };
    S.days = {}; S.hist = []; S.streak = 0; S.best = 0; S.freezes = 0; S.lastEval = d5; S.medsAt = Date.now();
  }), [d4, d3, d1, old, await D(-5)]);
  await p.reload(); await p.waitForTimeout(800);
  let st = await p.evaluate(() => { const S = DD.get(); return { streak: S.streak, days: S.days, keptOld: Object.keys(S.log).length }; });
  ok(st.streak === 1 && st.days[d2].r === 'm', 'settled: the forgotten day broke the streak: ' + st.streak);
  ok(st.keptOld === 4, 'dose log is no longer cut at 90 days');

  // The calendar shows one month; go back a month when a test day falls in the previous one.
  const show = async k => { for (let i = 0; i < 3 && !(await p.$(`[data-day="${k}"]`)); i++) await p.click('[data-cal="-1"]'); };
  await p.goto(BASE + '/#garden'); await p.waitForSelector('#g-cal .cd'); await show(d4);
  const cell = k => p.evaluate(k => { const b = document.querySelector(`[data-day="${k}"]`); return b ? b.className + ' | ' + b.getAttribute('aria-label') + ' | ' + [...b.querySelectorAll('.dots i')].map(i => i.className || 'hollow').join() : null; }, k);
  const rows = [await cell(d4), await cell(d3), await cell(d2), await cell(d1)];
  ok(/miss/.test(rows[2]) && /Metformin missed/.test(rows[2]) && /hollow/.test(rows[2]) && [0, 1, 3].every(i => /cd ok/.test(rows[i]) && /Metformin taken/.test(rows[i]) && /\bon\b/.test(rows[i])), 'calendar: a filled dot on taken days, a hollow one on the missed day: ' + rows.join(' ; '));
  ok(/Metformin/.test(await p.textContent('.cal-k')), 'the calendar has a key of med colors');
  ok(await p.evaluate(() => { const g = document.querySelector('#g-cal'), y = [...document.querySelectorAll('#v-garden h2')].find(h => /Earlier this year/.test(h.textContent)); return !!(g.compareDocumentPosition(y) & Node.DOCUMENT_POSITION_FOLLOWING); }), 'the calendar sits above the year view');
  await p.screenshot({ path: SHOTS + '/h1-days.png', fullPage: false });

  // Log the forgotten dose
  await show(d2); await p.click(`[data-day="${d2}"]`); await p.waitForSelector('#rep:not([hidden]) [data-dtake]');
  await p.screenshot({ path: SHOTS + '/h2-day.png' });
  await p.click('[data-dtake]'); await p.waitForTimeout(300);
  st = await p.evaluate(([d2]) => { const S = DD.get(); return { streak: S.streak, r: S.days[d2].r, t: S.log[d2]['mh-0'], h: S.hist.map(x => x.r).join('') }; }, [d2]);
  ok(st.streak === 4 && st.r === 'd' && st.t === 480 && st.h === 'dddd', 'marked taken at its scheduled time; streak back to 4: ' + JSON.stringify(st));
  ok(/Streak: 4 days/.test(await p.textContent('#rep .dnote')), 'the sheet says the new streak');
  ok(await p.evaluate(() => document.activeElement?.matches('[data-dt]')), 'focus moves to the new time field');
  await p.fill('[data-dt]', '09:15'); await p.dispatchEvent('[data-dt]', 'change'); await p.waitForTimeout(200);
  ok(await p.evaluate(([d2]) => DD.get().log[d2]['mh-0'], [d2]) === 555, 'time can be changed');
  await p.screenshot({ path: SHOTS + '/h3-day-taken.png' });
  await p.click('#rep-x'); await p.waitForTimeout(200);

  // Undo a wrong tap on another day
  await show(d3); await p.click(`[data-day="${d3}"]`); await p.waitForSelector('#rep:not([hidden]) [data-dun]');
  await p.click('[data-dun]'); await p.waitForTimeout(300);
  st = await p.evaluate(([d3]) => { const S = DD.get(); return { streak: S.streak, r: S.days[d3].r, has: S.log[d3] && S.log[d3]['mh-0'] }; }, [d3]);
  ok(st.streak === 2 && st.r === 'm' && st.has == null, 'undoing a past dose breaks the streak there: ' + JSON.stringify(st));
  await p.click('#rep-x');
  ok(/Metformin missed/.test(await cell(d3)), 'the calendar updates after closing');
  // After a break, milestones follow the current streak (2), not the best (4)
  await p.goto(BASE + '/#today'); await p.waitForTimeout(400);
  const ms = await p.evaluate(() => ({ on: [...document.querySelectorAll('.bd.on')].map(b => b.textContent), was: [...document.querySelectorAll('.bd.was')].map(b => b.textContent), t: document.querySelector('#progT').textContent }));
  ok(ms.on.length === 0 && ms.was.join() === '3' && ms.t === '1 more day to get back to 3 days', 'after a break the 3-day badge is not lit and the text agrees: ' + JSON.stringify(ms));
  await p.screenshot({ path: SHOTS + '/h5-badges.png' });
  await p.goto(BASE + '/#garden'); await p.waitForTimeout(300);

  // A long streak with a freeze: one missed day is covered once a freeze exists
  await p.evaluate(([T]) => DD.update(S => {
    const t = DD._test, ks = Array.from({ length: 10 }, (_, i) => t.addDays(T, -10 + i));
    S.meds[0].added = ks[0]; S.log = {}; for (const k of ks) S.log[k] = { 'mh-0': 480 };
    delete S.log[ks[8]]; S.days = {}; S.hist = []; S.streak = 0; S.best = 0; S.freezes = 0; S.lastEval = t.addDays(T, -11);
  }), [T]);
  await p.reload(); await p.waitForTimeout(800);
  st = await p.evaluate(() => { const S = DD.get(); return { streak: S.streak, fr: S.freezes, h: S.hist.map(x => x.r).join('') }; });
  ok(st.h === 'ddddddddfd' && st.streak === 9, 'setup: freeze covered day 9: ' + JSON.stringify(st));
  const k8 = await D(-2);
  await p.goto(BASE + '/#garden'); await show(k8); await p.click(`[data-day="${k8}"]`); await p.click('[data-dtake]'); await p.waitForTimeout(300);
  st = await p.evaluate(() => { const S = DD.get(); return { streak: S.streak, fr: S.freezes, h: S.hist.map(x => x.r).join('') }; });
  ok(st.h === 'dddddddddd' && st.streak === 10 && st.fr === 1, 'logging it gives the freeze back: ' + JSON.stringify(st));
  await p.click('#rep-x');

  // Sometimes I take: how many
  await p.evaluate(() => DD.update(S => { S.meds.push({ id: 'ma', name: 'Advil', dose: '200 mg', note: '', vary: false, w: [], prn: true, added: '2020-01-01', supply: { n: 20, at: Date.now() - 60000, per: 1 } }); S.medsAt = Date.now(); }));
  await p.goto(BASE + '/#meds'); await p.waitForTimeout(300);
  ok(await p.textContent('[data-took="ma"]') === 'Taken', 'the button says Taken');
  await p.click('[data-took="ma"]'); await p.waitForTimeout(200);
  ok(await p.isVisible('.cnt [data-n="1"][aria-pressed="true"]'), 'after tapping, How many? shows 1 to 6 with 1 picked');
  await p.click('.cnt [data-n="3"]'); await p.waitForTimeout(200);
  const left = await p.evaluate(() => DD._test.supplyOf('ma').left);
  ok(/Last taken .* · 3 doses/.test(await p.textContent('.med[data-id="ma"]')) && left === 17, 'picking 3 logs 3 and the supply drops by 3: ' + left);
  ok(await p.evaluate(() => document.activeElement?.dataset.n === '3'), 'focus stays on the picked number');
  await p.screenshot({ path: SHOTS + '/h4-howmany.png' });
  await p.click('[data-untook="ma"]'); await p.waitForTimeout(200);
  ok(await p.evaluate(() => DD._test.supplyOf('ma').left) === 20, 'Undo puts all 3 back');
  await p.evaluate(([k]) => DD.update(S => { S.prnLog[k] = { ma: [600] }; S.prnN = { [k]: { ma: { 600: 2 } } }; }), [d1]);
  await p.waitForTimeout(300); await p.reload(); await p.waitForTimeout(600);
  ok(await p.textContent('[data-took="ma"]') === 'Taken' && /2 doses/.test(await p.getAttribute('[data-took="ma"]', 'aria-label')), 'next time Taken logs the count used last time');
  await p.click('[data-took="ma"]'); await p.waitForTimeout(200);
  ok(await p.isVisible('.cnt [data-n="2"][aria-pressed="true"]'), 'and the picker starts at that count');
  await p.click('[data-untook="ma"]'); await p.waitForTimeout(200);

  // Log a Sometimes dose on a past day
  await p.goto(BASE + '/#garden'); await show(d2); await p.click(`[data-day="${d2}"]`); await p.waitForSelector('#dmed');
  await p.fill('#dtime', '21:30'); await p.selectOption('#dn', '2'); await p.click('[data-dadd]'); await p.waitForTimeout(200);
  ok(await p.evaluate(([k]) => JSON.stringify([DD.get().prnLog[k].ma, DD.get().prnN[k].ma]), [d2]) === '[[1290],{"1290":2}]', 'a Sometimes dose can be added to a past day, with how many');
  ok(/2 taken/.test(await p.textContent('#rep .dlist:last-of-type')), 'the day shows it');
  await p.click('[data-drm]'); await p.waitForTimeout(200);
  ok(!(await p.evaluate(([k]) => (DD.get().prnLog[k] || {}).ma, [d2])), 'and removed');
  await p.click('#rep-x');

  ok(!errs.length, 'no console errors ' + errs.join(' | '));
  await b.close();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
  process.exit(fails ? 1 : 0);
})();
