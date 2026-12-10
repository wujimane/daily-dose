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
      const draw = () => { x.fillStyle = '#fff'; x.fillRect(0, 0, 1280, 960); const i = window.__camImg; if (i && i.complete) { const w = Math.min(1100, 560 * i.width / i.height), h = w * i.height / i.width; const j = window.__shake ? (Math.random() - 0.5) * 400 : 0; x.drawImage(i, (1280 - w) / 2 + j, (960 - h) / 2 + j / 2, w, h); } requestAnimationFrame(draw); };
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
  await lbl(['CVS PHARMACY  (555) 222-0101', 'JANE M SMITH', 'FLU0XETINE HCL 28MG CAP', 'TAKE 1 CAPSULE BY MOUTH DAILY', 'QTY: 90   REFILLS: 1', 'DR. ROBERT BROWN'], 'flubad.png');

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
  await p.click('#sc-start'); await p.waitForSelector('#sc-cam:not([hidden])');
  await done(); // reads the label on its own
  r = await rows(); console.log('label', r, await p.inputValue('#sc-q'));
  ok(r.length && /fluoxetine/i.test(r[0]) && r.length <= 4, 'label read → fluoxetine, few rows');
  ok(!r.some(x => /Rx|Prepack|Teva|Aurobindo/i.test(x)), 'no company names in rows');
  await p.screenshot({ path: SP + 'c2-label.png' });
  { // QTY and REFILLS on the label fill in the supply
    const q0 = await p.inputValue('#sc-q');
    await p.click('#sc-res [data-sc=pick] >> nth=0'); await p.waitForSelector('#form:not([hidden])');
    const sup = [await p.inputValue('#fq'), await p.inputValue('#fr'), await p.inputValue('#ff')];
    ok(sup.join() === '30,3,30', 'label QTY and REFILLS fill the supply: ' + sup.join());
    await p.click('#fcancel'); await p.click('#scanbtn'); await p.waitForTimeout(400); await p.fill('#sc-q', q0);
    await p.click('[data-sc=search]'); await done(); r = await rows();
  }
  { // a misread label: "FLU0XETINE" (zero) and a strength fluoxetine doesn't come in
    const q0 = await p.inputValue('#sc-q');
    await setCam('flubad.png');
    await p.click('#sc-start'); await p.waitForSelector('#sc-cam:not([hidden])');
    await done(); // reads the label on its own
    const rb = await rows(); console.log('misread label', rb);
    ok(rb.length && /fluoxetine/i.test(rb[0]), 'misread name corrected → fluoxetine');
    await p.click('#sc-res [data-sc=pick] >> nth=0'); await p.waitForSelector('#form:not([hidden])', { timeout: 30000 });
    const f = await p.evaluate(() => ({ dose: document.querySelector('#fd').value, hint: document.querySelector('.fhint')?.innerText || '', note: !!document.querySelector('.readnote'),
      marked: [...document.querySelectorAll('.fromlabel')].map(e => e.id).join(), qty: document.querySelector('#fq').value }));
    console.log('form', JSON.stringify(f));
    ok(f.dose === '' && /28 mg/.test(f.hint), 'impossible strength left blank with a hint');
    ok(f.note && f.marked === 'fd,fq,fr,ff' && f.qty === '90', 'fields read from the photo are highlighted');
    await p.screenshot({ path: SP + 'c-misread-form.png' });
    await p.click('#fcancel'); await p.click('#scanbtn'); await p.waitForTimeout(400); await p.fill('#sc-q', q0);
    await p.click('[data-sc=search]'); await done(); r = await rows();
  }
  { // a moving camera never shows a wrong drug, and reads once it's held still
    const q0 = await p.inputValue('#sc-q');
    await setCam('flu.png'); await p.evaluate(() => { window.__shake = true; });
    await p.click('#sc-start'); await p.waitForSelector('#sc-cam:not([hidden])');
    await p.waitForTimeout(3000);
    const during = await rows();
    ok(during.every(x => /fluoxetine/i.test(x)), 'moving: no wrong drug shown (' + (during.length ? 'already read it' : 'still reading') + ')');
    await p.evaluate(() => { window.__shake = false; }); const t1 = Date.now();
    await done(); const rr = await rows();
    ok(rr.length && /fluoxetine/i.test(rr[0]), `held still: reads on its own, ${((Date.now() - t1) / 1000).toFixed(1)}s after holding still`);
    await p.fill('#sc-q', q0); await p.click('[data-sc=search]'); await done(); r = await rows();
  }
  { // real pharmacy layouts (made-up patient): drug name on a gray band, strength on the next line,
    // a name split with a hyphen, and a name cut off at the edge of a curved bottle
    const q0 = await p.inputValue('#sc-q');
    const band = async (file, lines, cut = 0) => {
      const d = await p.evaluate(([lines, cut]) => { const c = document.createElement('canvas'); c.width = 1000; c.height = 140 + lines.length * 80; const y = c.getContext('2d');
        y.fillStyle = '#fff'; y.fillRect(0, 0, c.width, c.height);
        lines.forEach((l, i) => { const big = l.startsWith('!'); const t = big ? l.slice(1) : l; const top = 40 + i * 80;
          if (big) { y.fillStyle = '#b9b9b9'; y.fillRect(30, top - 8, 940, 84); }
          y.fillStyle = '#1a1a1a'; y.font = (big ? 'bold 64px' : '40px') + ' Arial'; y.fillText(t, 40 - (big && i === lines.findIndex(x => x.startsWith('!')) ? cut : 0), top + 58); });
        return c.toDataURL(); }, [lines, cut]);
      fs.writeFileSync(SP + file, Buffer.from(d.split(',')[1], 'base64'));
    };
    const cases = [
      ['nap.png', ['Jane', 'Smith', '12 Elm St Apt 4, Springfield', '!NAPROXEN', '!500 MG TABLET', 'Common brand(s): Aleve, Anaprox', 'Take 1 tablet by mouth 2 times daily'], 0, /naproxen/i, '500 mg'],
      ['cyc.png', ['Jane', 'Smith', '12 Elm St Apt 4, Springfield', '!CYCLOBENZAPRI-', '!NE 5 MG', '!TABLET', 'Common brand(s): Flexeril', 'Please see attached for directions'], 0, /cyclobenzaprine/i, '5 mg'],
      ['cut.png', ['Jane', 'Smith', '12 Elm St Apt 4, Springfield', '!NAPROXEN', '!500 MG TABLET', 'Take 1 tablet by mouth 2 times daily'], 60, /naproxen/i, '500 mg'],
    ];
    for (const [file, lines, cut, want, dose] of cases) {
      await band(file, lines, cut); await setCam(file);
      await p.click('[data-sc=close]').catch(() => {}); await p.click('#scanbtn'); await p.waitForSelector('#sc-cam:not([hidden])');
      await done(); const rr = await rows();
      ok(rr.length && want.test(rr[0]) && rr[0].includes(dose) && (file !== 'nap.png' || /^Naproxen 500 mg Tablet/.test(rr[0])), `pharmacy layout ${file}${cut ? ' (first letters cut off)' : ''}: ${rr[0] || 'nothing'}`);
    }
    await p.fill('#sc-q', q0); await p.click('[data-sc=search]'); await done(); r = await rows();
  }
  // search button gives the same top result
  const first = r[0];
  await p.click('[data-sc=search]'); await done();
  const r2 = await rows(); ok(r2[0].replace(/ 20 ?mg/i, '') === first.replace(/ 20 ?mg/i, ''), 'search again matches: ' + r2[0]);

  // read label with NDC
  await setCam('flundc.png');
  await p.click('#sc-start'); await p.waitForSelector('#sc-cam:not([hidden])');
  await done(); // reads the label on its own
  r = await rows(); console.log('label+ndc', r);
  ok(r.length === 1 && /fluoxetine 20 mg/i.test(r[0]), 'printed NDC → exact product');

  // QR codes (pharmacy labels): one carrying an NDC, one that's only a link
  const qr = async (text, file) => {
    const d = await p.evaluate(async text => {
      if (!window.ZXing) await new Promise(r => { const s = document.createElement('script'); s.src = 'vendor/zxing.min.js'; s.onload = r; document.head.appendChild(s); });
      const m = new ZXing.QRCodeWriter().encode(text, ZXing.BarcodeFormat.QR_CODE, 0, 0, new Map()), n = m.getWidth(), k = 12, c = document.createElement('canvas');
      c.width = c.height = (n + 8) * k; const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.fillStyle = '#000';
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (m.get(i, j)) x.fillRect((i + 4) * k, (j + 4) * k, k, k);
      return c.toDataURL();
    }, text);
    fs.writeFileSync(SP + file, Buffer.from(d.split(',')[1], 'base64'));
  };
  const u2 = await p.evaluate(() => ({ a: DDScan._test.fromCode('https://rx.example.com/info?ndc=59651-0899-00&rx=1234567'), b: DDScan._test.fromCode('https://www.examplepharmacy.com/refill/8812345'), c: DDScan._test.fromCode('RX 1234567') }));
  ok(u2.a.list && u2.a.list[0] === '59651-0899' && u2.b.host === 'examplepharmacy.com' && !u2.c.list, 'QR contents parsed: ' + JSON.stringify(u2));
  await qr('https://rx.example.com/info?ndc=59651-0899-00&rx=1234567', 'qr1.png');
  await qr('https://www.examplepharmacy.com/refill/8812345', 'qr2.png');
  await setCam('qr1.png'); await p.click('#sc-start'); await done();
  r = await rows(); ok(r.length === 1 && /fluoxetine 20 mg/i.test(r[0]), 'QR with drug code → exact: ' + r[0]);
  await setCam('qr2.png'); await p.click('#sc-start');
  await p.waitForFunction(() => /links to examplepharmacy\.com/.test(document.querySelector('#sc-hint')?.textContent || ''), null, { timeout: 15000 }).then(() => ok(true, 'QR link → hint names the site, nothing opened')).catch(() => ok(false, 'QR link hint'));
  await p.screenshot({ path: SP + 'c3-qrlink.png' });
  await p.click('[data-sc=close]'); await p.click('#scanbtn');

  // multi-word search must match every word, not list everything with one of them
  await p.fill('#sc-q', 'vitamin d3'); await p.click('[data-sc=search]'); await done();
  r = await rows(); const msg = await p.textContent('#sc-res');
  ok(!r.some(x => /sanitizer|cough|vitamin c\b/i.test(x)), 'vitamin d3: no unrelated results (' + (r.length ? r.slice(0, 2).join(' | ') : msg.trim().slice(0, 60)) + ')');
  await p.fill('#sc-q', 'fluoxetine hcl'); await p.click('[data-sc=search]'); await done();
  r = await rows(); ok(r.length && /fluoxetine/i.test(r[0]), 'two-word drug search still works: ' + r[0]);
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
