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
    if (el.tagName === 'SELECT' && el.selectedOptions[0]) { const c = document.createElement('canvas').getContext('2d'), st2 = getComputedStyle(el); c.font = `${st2.fontWeight} ${st2.fontSize} ${st2.fontFamily}`; const need = c.measureText(el.selectedOptions[0].text).width + parseFloat(st2.paddingLeft) + parseFloat(st2.paddingRight) + 34; if (need > el.clientWidth + 1) bad.push(`${name(el)} option text cut off ("${el.selectedOptions[0].text}")`); }
    if (/^(BUTTON)$/.test(el.tagName) && el.scrollWidth > el.clientWidth + 2) bad.push(`${name(el)} text clipped (${el.scrollWidth}>${el.clientWidth})`);
    if (/^(BUTTON)$/.test(el.tagName) || (el.tagName === 'LABEL' && el.classList.contains('btn')) || (el.tagName === 'A' && el.classList.contains('btn'))) { // text must fit inside the padding, or it looks off-center
      const cs = getComputedStyle(el), rg = document.createRange(); rg.selectNodeContents(el);
      const tw = rg.getBoundingClientRect().width, room = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      if (el.clientWidth && tw > room + 1) bad.push(`${name(el)} text runs into its padding (${Math.round(tw)}>${Math.round(room)})`);
    }
  }
  // text contrast (WCAG AA: 4.5:1, or 3:1 for large/bold text)
  const rgb = c => { const m = c.match(/[\d.]+/g) || [0, 0, 0, 0]; return { r: +m[0], g: +m[1], b: +m[2], a: m[3] === undefined ? 1 : +m[3] }; };
  const lum = ({ r, g, b }) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const mix = (top, under) => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1 });
  const bgOf = el => { const layers = []; for (let e = el; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c.a > 0) { layers.push(c); if (c.a >= 1) break; } } let base = { r: 255, g: 255, b: 255, a: 1 }; if (layers.length && layers[layers.length - 1].a < 1) base = rgb(getComputedStyle(document.body).backgroundColor); return layers.reverse().reduce((u, t) => mix(t, u), base); };
  const own = el => [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) || (/^(INPUT|TEXTAREA)$/.test(el.tagName) && (el.value || el.placeholder));
  for (const el of document.querySelectorAll('body *')) {
    if (!vis(el) || !own(el) || el.closest('svg, .cam, [aria-hidden=true]') || el.disabled) continue;
    const st = getComputedStyle(el); if (parseFloat(st.opacity) < 0.5) continue;
    const check = (color, what) => { const fg = mix(rgb(color), bgOf(el)), bg = bgOf(el); const L1 = lum(fg), L2 = lum(bg), ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05); const size = parseFloat(st.fontSize), big = size >= 24 || (size >= 18.5 && +st.fontWeight >= 700); if (ratio < (big ? 3 : 4.5)) bad.push(`${name(el)} ${what}low contrast ${ratio.toFixed(1)}:1 "${(el.value || el.placeholder || el.textContent).trim().slice(0, 30)}"`); };
    if (/^(INPUT|TEXTAREA)$/.test(el.tagName) && !el.value) check(getComputedStyle(el, '::placeholder').color, 'placeholder '); else check(st.color, '');
  }
  return [...new Set(bad)];
};
(async () => {
  const b = await chromium.launch();
  let total = 0;
  for (const [width, scheme] of [[320, 'light'], [390, 'light'], [390, 'dark']]) {
    const ctx = await b.newContext({ colorScheme: scheme, viewport: { width, height: 700 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
    await ctx.addInitScript(() => { navigator.mediaDevices.getUserMedia = async () => { const c = document.createElement('canvas'); c.width = 640; c.height = 480; c.getContext('2d').fillRect(0, 0, 9, 9); return c.captureStream(5); }; });
    const p = await ctx.newPage();
    const cdp = await ctx.newCDPSession(p); await cdp.send('WebAuthn.enable');
    await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } });
    const errs = []; p.on('pageerror', e => errs.push(e.message));
    const check = async label => { await p.waitForTimeout(350); const bad = await p.evaluate(audit); total += bad.length; console.log(`${width} ${scheme} ${label}: ${bad.length ? 'FAIL\n   ' + bad.slice(0, 8).join('\n   ') : 'ok'}`); if (bad.length) await p.screenshot({ path: `${SP}bad-${width}-${scheme}-${label.replace(/\W+/g, '-')}.png` }); };
    await p.goto(BASE + '/'); await check('gate');
    await p.fill('#em', 'aud' + width + Date.now() + '@test.dev'); await p.click('[data-acct] [data-a=email]');
    await p.waitForSelector('[data-acct] b.mono'); await check('code');
    await p.fill('#code', (await p.textContent('[data-acct] b.mono')).trim()); await p.click('[data-acct] [data-a=verify]');
    await p.waitForSelector('#consent'); await check('consent'); await p.check('#consent'); await p.click('[data-acct] [data-a=consent]');
    await p.waitForSelector('[data-acct] [data-a=enter]'); await check('onboarding'); await p.click('[data-acct] [data-a=addface]'); await p.waitForTimeout(1500); await check('onboarding with Face ID'); await p.click('[data-acct] [data-a=enter]');
    await check('today');
    await p.goto(BASE + '/#meds'); await check('meds');
    await p.click('#add'); await p.fill('#fn', 'A very long medication name for testing layout'); await p.evaluate(() => { const v = document.querySelector('#fv'); if (v && !v.checked) v.click(); const k = document.querySelector('#fk'); if (k) { k.value = k.options[k.options.length - 1].value; k.dispatchEvent(new Event('change')); } });
    await check('add form (varies, most doses)');
    await p.fill('#fq', '8'); await p.fill('#fr', '2'); await p.fill('#ff', '90');
    await p.click('#form [type=submit]'); await p.waitForTimeout(300); await check('meds list');
    await p.goto(BASE + '/#today'); await p.waitForSelector('.refill'); await check('today with refill card'); await p.goto(BASE + '/#meds'); await p.waitForTimeout(300);
    await p.click('[data-e]'); await check('edit form');
    await p.selectOption('#fsch', 'alt'); await check('edit form every other day'); await p.selectOption('#fsch', 'week'); await check('edit form weekly'); await p.selectOption('#fsch', 'taper'); await p.click('#faddstep'); await check('edit form taper'); await p.selectOption('#fsch', '0');
    console.log(width, 'edit focuses name?', await p.evaluate(() => document.activeElement && document.activeElement.id));
    await p.focus('#fn'); await p.waitForTimeout(100); console.log(width, 'nav hidden while typing:', await p.evaluate(() => getComputedStyle(document.querySelector('nav')).display === 'none'));
    await p.evaluate(() => document.activeElement.blur());
    console.log(width, 'nav stays for dropdown:', await p.evaluate(async () => { location.hash = '#settings'; await new Promise(r => setTimeout(r, 300)); document.querySelector('#follow').focus(); await new Promise(r => setTimeout(r, 100)); const shown = getComputedStyle(document.querySelector('nav')).display !== 'none'; document.activeElement.blur(); location.hash = '#meds'; await new Promise(r => setTimeout(r, 300)); return shown; })); await p.waitForTimeout(400); console.log(width, 'nav back after:', await p.evaluate(() => getComputedStyle(document.querySelector('nav')).display !== 'none'));
    await p.click('#fcancel');
    await p.click('.med[data-id] b'); console.log(width, 'row tap opens about:', await p.evaluate(() => /About this med/.test(document.querySelector('#rep').innerText))); await check('about (tap row)');
    await p.click('[data-sc=find]'); await p.waitForSelector('#sc-res .sc-r, #sc-res .sc-status:not(:has(.spin))', { timeout: 30000 }); await check('find label sheet');
    await p.click('[data-sc=close]');
    await p.click('#scanbtn'); await p.waitForTimeout(500); await check('scan sheet camera');
    await p.fill('#sc-q', 'fluoxetine'); await p.click('[data-sc=search]'); await p.waitForSelector('#sc-res .sc-r', { timeout: 30000 }); await check('scan results');
    await p.click('[data-sc=pick][data-i="0"]'); await check('prefilled form');
    await p.click('#form [type=submit]'); await p.waitForTimeout(300);
    await p.click('#checkbtn'); await p.waitForTimeout(400); await check('quick check sheet');
    await p.fill('#sc-q', 'advil'); await p.click('[data-sc=search]'); await p.waitForSelector('#sc-res .sc-r', { timeout: 30000 }); await check('quick check results');
    await p.click('[data-sc=pick][data-i="0"]'); await p.waitForSelector('.ck', { timeout: 30000 }); await check('quick check answer');
    await p.click('[data-sc=sometimes]'); await p.waitForSelector('#form:not([hidden])'); await check('sometimes form');
    await p.click('#form [type=submit]'); await p.waitForTimeout(300); await check('meds with sometimes');
    await p.click('[data-took]'); await p.waitForTimeout(300); await check('sometimes took one');
    await p.goto(BASE + '/#garden'); await check('garden'); if (await p.$('#g-days [data-day]')) { await p.click('#g-days [data-day]'); await p.waitForSelector('#rep:not([hidden])'); await check('day by day sheet'); await p.click('#rep-x'); }
    await p.goto(BASE + '/#settings'); await check('settings'); await p.click('#family [data-a=follow]'); await check('settings follow someone'); await p.click('#family [data-a=famback]');
    if (process.env.BASE) await p.evaluate(async () => fetch('/api/account', { method: 'DELETE' }));
    console.log(width, scheme, 'errors', errs);
    await ctx.close();
  }
  console.log('TOTAL PROBLEMS', total);
  await b.close();
})();
