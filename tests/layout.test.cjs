const { chromium } = require('playwright');
const BASE = process.env.BASE || 'http://localhost:8787';
const SP = require('os').tmpdir() + '/';
const audit = () => {
  const bad = [], vw = document.documentElement.clientWidth;
  const vis = el => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && !el.closest('[hidden]'); };
  const name = el => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : '');
  for (const el of document.querySelectorAll('body *')) {
    if (!vis(el) || el.closest('nav svg, .cam, .plant, svg')) continue;
    if (getComputedStyle(el).position === 'fixed') continue;
    const r = el.getBoundingClientRect();
    if (r.right > vw + 0.5 || r.left < -0.5) bad.push(`${name(el)} off screen (${Math.round(r.left)}–${Math.round(r.right)} of ${vw})`);
    const p = el.parentElement; if (!p || p === document.body) continue;
    const ps = getComputedStyle(p); if (ps.overflowX !== 'visible' && ps.overflowX !== 'clip' && ps.overflowX !== 'hidden' ? false : false) continue;
    const pr = p.getBoundingClientRect(), pl = pr.left + parseFloat(ps.borderLeftWidth), prr = pr.right - parseFloat(ps.borderRightWidth);
    if (/^(INPUT|SELECT|TEXTAREA|BUTTON|LABEL|A|DIV|P|H1|H2|H3|SPAN|B|DETAILS|SECTION|FORM)$/.test(el.tagName) && getComputedStyle(el).position !== 'absolute' && (r.right > prr + 1 || r.left < pl - 1)) bad.push(`${name(el)} sticks out of ${name(p)} by ${Math.round(Math.max(r.right - prr, pl - r.left))}px`);
    if (/^(SELECT|BUTTON)$/.test(el.tagName) && el.scrollWidth > el.clientWidth + 2) bad.push(`${name(el)} text clipped (${el.scrollWidth}>${el.clientWidth})`);
  }
  return [...new Set(bad)];
};
(async () => {
  const b = await chromium.launch();
  let total = 0;
  for (const width of [320, 390]) {
    const ctx = await b.newContext({ viewport: { width, height: 700 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
    await ctx.addInitScript(() => { navigator.mediaDevices.getUserMedia = async () => { const c = document.createElement('canvas'); c.width = 640; c.height = 480; c.getContext('2d').fillRect(0, 0, 9, 9); return c.captureStream(5); }; });
    const p = await ctx.newPage();
    const errs = []; p.on('pageerror', e => errs.push(e.message));
    const check = async label => { await p.waitForTimeout(350); const bad = await p.evaluate(audit); total += bad.length; console.log(`${width} ${label}: ${bad.length ? 'FAIL\n   ' + bad.slice(0, 8).join('\n   ') : 'ok'}`); if (bad.length) await p.screenshot({ path: `${SP}bad-${width}-${label.replace(/\W+/g, '-')}.png` }); };
    await p.goto(BASE + '/'); await check('gate');
    await p.fill('#em', 'aud' + width + Date.now() + '@test.dev'); await p.click('[data-acct] [data-a=email]');
    await p.waitForSelector('[data-acct] b.mono'); await check('code');
    await p.fill('#code', (await p.textContent('[data-acct] b.mono')).trim()); await p.click('[data-acct] [data-a=verify]');
    await p.waitForSelector('#consent'); await check('consent'); await p.check('#consent'); await p.click('[data-acct] [data-a=consent]');
    await p.waitForSelector('[data-acct] [data-a=enter]'); await check('onboarding'); await p.click('[data-acct] [data-a=enter]');
    await check('today');
    await p.goto(BASE + '/#meds'); await check('meds');
    await p.click('#add'); await p.fill('#fn', 'A very long medication name for testing layout'); await p.evaluate(() => { const v = document.querySelector('#fv'); if (v && !v.checked) v.click(); const k = document.querySelector('#fk'); if (k) { k.value = k.options[k.options.length - 1].value; k.dispatchEvent(new Event('change')); } });
    await check('add form (varies, most doses)');
    await p.click('#form [type=submit]'); await p.waitForTimeout(300); await check('meds list');
    await p.click('[data-e]'); await check('edit form');
    console.log(width, 'edit focuses name?', await p.evaluate(() => document.activeElement && document.activeElement.id));
    await p.focus('#fn'); await p.waitForTimeout(100); console.log(width, 'nav hidden while typing:', await p.evaluate(() => getComputedStyle(document.querySelector('nav')).display === 'none'));
    await p.evaluate(() => document.activeElement.blur()); await p.waitForTimeout(400); console.log(width, 'nav back after:', await p.evaluate(() => getComputedStyle(document.querySelector('nav')).display !== 'none'));
    await p.click('#fcancel');
    await p.click('.med[data-id] b'); console.log(width, 'row tap opens about:', await p.evaluate(() => /About this med/.test(document.querySelector('#rep').innerText))); await check('about (tap row)');
    await p.click('[data-sc=find]'); await p.waitForSelector('#sc-res .sc-r, #sc-res .sc-status:not(:has(.spin))', { timeout: 30000 }); await check('find label sheet');
    await p.click('[data-sc=close]');
    await p.click('#scanbtn'); await p.waitForTimeout(500); await check('scan sheet camera');
    await p.fill('#sc-q', 'fluoxetine'); await p.click('[data-sc=search]'); await p.waitForSelector('#sc-res .sc-r', { timeout: 30000 }); await check('scan results');
    await p.click('[data-sc=pick][data-i="0"]'); await check('prefilled form');
    await p.goto(BASE + '/#garden'); await check('garden');
    await p.goto(BASE + '/#settings'); await check('settings');
    if (process.env.BASE) await p.evaluate(async () => fetch('/api/account', { method: 'DELETE' }));
    console.log(width, 'errors', errs);
    await ctx.close();
  }
  console.log('TOTAL PROBLEMS', total);
  await b.close();
})();
