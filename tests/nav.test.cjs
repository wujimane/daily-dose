// The tab bar stays at the bottom while Today scrolls: the page itself never scrolls (iPhone Home Screen apps dragged it along).
const { chromium, devices } = require('playwright');
let fails = 0; const ok = (c, m) => { if (!c) fails++; console.log((c ? 'PASS ' : 'FAIL ') + m); };
(async () => { const b = await chromium.launch(); const ctx = await b.newContext({ ...devices['iPhone 13'], deviceScaleFactor: 1 }); const p = await ctx.newPage(); const B = process.env.BASE || 'http://localhost:8787';
await p.goto(B + '/'); await p.fill('#em', 'nv' + Date.now() + '@test.dev'); await p.click('[data-acct] [data-a=email]');
await p.waitForSelector('[data-acct] b.mono'); await p.fill('#code', (await p.textContent('[data-acct] b.mono')).trim());
await p.click('[data-acct] [data-a=verify]'); await p.waitForSelector('#consent'); await p.check('#consent');
await p.click('[data-acct] [data-a=consent]'); await p.waitForSelector('[data-acct] [data-a=enter]'); await p.click('[data-acct] [data-a=enter]'); await p.waitForTimeout(600);
await p.evaluate(() => DD.update(S => { S.meds = [{ id: 'a', name: 'Fluoxetine', dose: '20 mg', w: [{ s: '08:30', e: '08:30' }], added: '2026-01-01' }, { id: 'b', name: 'Zyrtec', dose: '10 mg', w: [{ s: '12:35', e: '12:35' }], added: '2026-01-01' }]; })); await p.evaluate(() => DD.show('today')); await p.waitForTimeout(400);
const r = await p.evaluate(() => ({ docScroll: document.scrollingElement.scrollHeight - innerHeight, view: document.querySelector('#v-today').scrollHeight - document.querySelector('#v-today').clientHeight }));
ok(r.docScroll === 0 && r.view > 100, 'the page doesn\'t scroll; Today scrolls inside the screen ' + JSON.stringify(r));
await p.mouse.move(195, 400); for (let i = 0; i < 8; i++) { await p.mouse.wheel(0, 300); await p.waitForTimeout(80); }
await p.waitForTimeout(300);
const nav = await p.evaluate(() => { const n = document.querySelector('nav').getBoundingClientRect(); return [n.top, n.bottom, innerHeight, document.querySelector('#v-today').scrollTop]; });
ok(nav[1] === nav[2] && nav[3] > 0, 'after scrolling, the tab bar is still at the bottom ' + JSON.stringify(nav));
const last = await p.evaluate(() => { const li = [...document.querySelectorAll('#plan li')].pop().getBoundingClientRect(); return [li.top, li.bottom, document.querySelector('nav').getBoundingClientRect().top]; });
ok(last[1] <= last[2], 'the last row scrolls clear of the tab bar ' + JSON.stringify(last));
await p.evaluate(() => DD.show('settings')); await p.waitForTimeout(300); ok(await p.evaluate(() => document.querySelector('#v-settings').scrollTop) === 0, 'switching tabs starts at the top');
await b.close(); console.log(fails ? `\n${fails} FAILED` : '\nALL PASS'); process.exit(fails ? 1 : 0); })();
