const { chromium, devices } = require('playwright');
const SP = require('os').tmpdir() + '/';
require('fs').copyFileSync(__dirname + '/fixtures/bar.png', SP + 'bar.png'); // UPC for sertraline NDC 16714-613-01
const BASE = process.env.BASE || 'http://localhost:8787';
const fs = require('fs');
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices['iPhone 13'], deviceScaleFactor: 1 });
  await ctx.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const c = document.createElement('canvas'); c.width = 1280; c.height = 960; const x = c.getContext('2d');
      const draw = () => { x.fillStyle = '#fff'; x.fillRect(0, 0, 1280, 960); const i = window.__camImg; if (i && i.complete) { const w = 1100, h = w * i.height / i.width; x.drawImage(i, (1280 - w) / 2, (960 - h) / 2, w, h); } requestAnimationFrame(draw); };
      draw(); return c.captureStream(15);
    };
  });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push('pageerror ' + e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push('console ' + m.text()); });
  const ok = (c, msg) => console.log((c ? 'PASS ' : 'FAIL ') + msg);
  const lbl = async (lines, file) => {
    const d = await p.evaluate(lines => { const c = document.createElement('canvas'); c.width = 1100; c.height = 80 + lines.length * 70; const y = c.getContext('2d'); y.fillStyle = '#fff'; y.fillRect(0, 0, c.width, c.height); y.fillStyle = '#000'; lines.forEach((l, i) => { y.font = (i === 2 ? 'bold 50px' : '40px') + ' Arial'; y.fillText(l, 40, 80 + i * 70); }); return c.toDataURL(); }, lines);
    fs.writeFileSync(SP + file, Buffer.from(d.split(',')[1], 'base64'));
  };
  const setCam = f => p.evaluate(d => new Promise(r => { const i = new Image(); i.onload = r; i.src = d; window.__camImg = i; }), 'data:image/png;base64,' + fs.readFileSync(SP + f).toString('base64'));
  const done = () => p.waitForSelector('#sc-res .sc-r, #sc-res .sc-status:not(:has(.spin))', { timeout: 120000 });
  const rows = () => p.$$eval('#sc-res .sc-r', e => e.map(x => x.innerText.replace(/\s+/g, ' ')));

  await p.goto(BASE + '/');
  await lbl(['WALGREENS #04521  (555) 123-4567', 'JANE M SMITH', 'FLUOXETINE HCL 20MG CAP', 'TAKE 1 CAPSULE BY MOUTH EVERY MORNING', 'DR. ROBERT BROWN   QTY: 30', 'REFILLS: 3   MFG: AUROBINDO'], 'flu.png');
  await lbl(['WALGREENS #04521  (555) 123-4567', 'JANE M SMITH', 'FLUOXETINE HCL 20MG CAP', 'TAKE 1 CAPSULE BY MOUTH EVERY MORNING', 'NDC 59651-0899-00   QTY: 30', 'DR. ROBERT BROWN'], 'flundc.png');

  await p.fill('#em', 'cam' + Date.now() + '@test.dev');
  await p.click('[data-acct] [data-a=email]');
  await p.waitForSelector('[data-acct] b.mono');
  await p.fill('#code', (await p.textContent('[data-acct] b.mono')).trim());
  await p.click('[data-acct] [data-a=verify]');
  await p.waitForSelector('#consent'); await p.check('#consent');
  await p.click('[data-acct] [data-a=consent]');
  await p.waitForSelector('[data-acct] [data-a=enter]'); await p.click('[data-acct] [data-a=enter]');
  await p.waitForTimeout(500);
  await p.goto(BASE + '/#meds'); await p.waitForTimeout(600);

  // unit checks
  const u = await p.evaluate(() => ({ rx: DDScan._test.ndcFrom('1234567890'), upc: DDScan._test.ndcFrom('316714613017'), name: DDScan._test.drugName('WALGREENS\nJANE SMITH\nFLUOXETINE HCL 20MG CAP\n'), nt: DDScan._test.ndcInText('NDC 59651-0899-00') }));
  ok(u.rx === null && u.upc === '1671461301', 'pharmacy-style bare number not treated as NDC');
  ok(/fluoxetine/i.test(u.name), 'drug name from label line: ' + u.name);
  console.log('ndcInText', u.nt);

  // live barcode
  await setCam('bar.png');
  await p.click('#scanbtn');
  await p.waitForSelector('#sc-cam:not([hidden])', { timeout: 5000 });
  await p.screenshot({ path: SP + 'c1-live.png' });
  await done();
  let r = await rows(); console.log('live barcode', r);
  ok(r.length && /sertraline/i.test(r[0]), 'live camera reads barcode');
  ok(await p.$eval('#sc-cam', e => e.hidden), 'camera stops after a hit');
  ok(/sertraline/i.test(await p.inputValue('#sc-q')), 'search box filled from barcode');

  // read label (no NDC)
  await setCam('flu.png');
  await p.click('#sc-start'); await p.waitForSelector('#sc-read:not([hidden])'); await p.waitForTimeout(800);
  await p.click('#sc-read'); await done();
  r = await rows(); console.log('label', r, await p.inputValue('#sc-q'));
  ok(r.length && /fluoxetine/i.test(r[0]) && r.length <= 4, 'label read → fluoxetine, few rows');
  ok(!r.some(x => /Rx|Prepack|Teva|Aurobindo/i.test(x)), 'no company names in rows');
  await p.screenshot({ path: SP + 'c2-label.png' });
  // search button gives the same top result
  const first = r[0];
  await p.click('[data-sc=search]'); await done();
  const r2 = await rows(); ok(r2[0].replace(/ 20 ?mg/i, '') === first.replace(/ 20 ?mg/i, ''), 'search again matches: ' + r2[0]);

  // read label with NDC
  await setCam('flundc.png');
  await p.click('#sc-start'); await p.waitForSelector('#sc-read:not([hidden])'); await p.waitForTimeout(800);
  await p.click('#sc-read'); await done();
  r = await rows(); console.log('label+ndc', r);
  ok(r.length === 1 && /fluoxetine 20 mg/i.test(r[0]), 'printed NDC → exact product');

  // name search grouping
  await p.fill('#sc-q', 'fluoxetine'); await p.click('[data-sc=search]'); await done();
  r = await rows(); console.log('search fluoxetine', r);
  ok(r.length <= 5 && new Set(r).size === r.length, 'grouped, no duplicates');
  // close stops camera
  await p.click('#sc-start'); await p.waitForTimeout(500);
  await p.click('[data-sc=close]');
  const live = await p.evaluate(() => !!document.querySelector('#sc-v'));
  ok(!live, 'sheet closed');
  console.log('overflow', await p.evaluate(() => document.documentElement.scrollWidth));
  if (process.env.BASE) console.log('delete', await p.evaluate(async () => (await fetch('/api/account', { method: 'DELETE' })).status));
  console.log('ERRORS', errs);
  await b.close();
})();
