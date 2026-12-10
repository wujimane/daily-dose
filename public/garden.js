'use strict';
// The garden: one plant per week, a bed per month, and a year of beds.
{
// ---- week plants ----
// Week plants for the garden. days: 7 entries of 'd' (all taken), 'f' (freeze), 'm' (missed) or '' (not yet).
// style 'small': missed days simply add nothing. style 'wilt': missed days add a brown, drooping leaf.
const SPECIES = [
  { name: 'Snowdrop', month: 'January', c: '#ffffff', c2: '#cfe3d4', kind: 'bell' },
  { name: 'Tulip', month: 'February', c: '#ff5a6e', c2: '#d93b52', kind: 'cup' },
  { name: 'Daffodil', month: 'March', c: '#ffd84d', c2: '#ff9f1c', kind: 'trumpet' },
  { name: 'Cherry blossom', month: 'April', c: '#ffc2d6', c2: '#ff7fa6', kind: 'five' },
  { name: 'Peony', month: 'May', c: '#ff8fb8', c2: '#f25c94', kind: 'puff' },
  { name: 'Rose', month: 'June', c: '#e8364f', c2: '#b81f38', kind: 'puff' },
  { name: 'Sunflower', month: 'July', c: '#ffcc1f', c2: '#7a4a1e', kind: 'sun' },
  { name: 'Lavender', month: 'August', c: '#a78bfa', c2: '#7c5cd6', kind: 'spike' },
  { name: 'Aster', month: 'September', c: '#b28dff', c2: '#ffd34d', kind: 'daisy' },
  { name: 'Marigold', month: 'October', c: '#ff9a1f', c2: '#e86a00', kind: 'puff' },
  { name: 'Mum', month: 'November', c: '#d9653b', c2: '#ffcf70', kind: 'daisy' },
  { name: 'Poinsettia', month: 'December', c: '#e3263b', c2: '#ffd34d', kind: 'star' },
];
function flowerHead(sp, s) {
  const { c, c2, kind } = SPECIES[sp];
  const ring = (n, rx, ry, cy, fill) => Array.from({ length: n }, (_, i) => `<ellipse rx="${rx}" ry="${ry}" cy="${cy}" fill="${fill}" transform="rotate(${i * 360 / n})"/>`).join('');
  let g = '';
  if (kind === 'bell') g = `<path d="M0 -2 Q-9 2 -7 12 L7 12 Q9 2 0 -2z" fill="${c}" stroke="${c2}" stroke-width="1.5"/>`;
  else if (kind === 'cup') g = `<path d="M-9 -8 Q-10 8 0 9 Q10 8 9 -8 L4 -3 L0 -10 L-4 -3z" fill="${c}"/><path d="M0 -10 L4 -3 L9 -8 Q10 8 0 9z" fill="${c2}"/>`;
  else if (kind === 'trumpet') g = ring(6, 5, 10, -8, c) + `<circle r="6" fill="${c2}"/><circle r="3" fill="#ffd84d"/>`;
  else if (kind === 'five') g = ring(5, 6, 9, -8, c) + `<circle r="4" fill="${c2}"/>`;
  else if (kind === 'puff') g = `<circle r="11" fill="${c2}"/>` + ring(6, 6, 6, -6, c) + `<circle r="5" fill="${c}"/>`;
  else if (kind === 'sun') g = ring(14, 3.5, 11, -11, c) + `<circle r="8" fill="${c2}"/>`;
  else if (kind === 'spike') g = Array.from({ length: 6 }, (_, i) => `<ellipse cx="${i % 2 ? 2.5 : -2.5}" cy="${-i * 5}" rx="3.5" ry="4" fill="${i % 2 ? c : c2}"/>`).join('');
  else if (kind === 'daisy') g = ring(12, 2.6, 9, -9, c) + `<circle r="5" fill="${c2}"/>`;
  else if (kind === 'star') g = ring(6, 4, 13, -11, c) + `<circle r="3.5" fill="${c2}"/>`;
  return `<g transform="scale(${s.toFixed(3)})">${g}</g>`;
}
function budHead(sp, s) { return `<g transform="scale(${s.toFixed(3)})"><ellipse rx="5" ry="8" cy="-4" fill="${SPECIES[sp].c2}"/><path d="M-5 0 Q0 6 5 0" fill="#4e9a5f"/></g>`; }

// Returns an SVG string (viewBox 0 0 120 170). t = growth progress 0..1 for the time-lapse.
// Every elapsed day adds a leaf (missed days a brown, drooping one). Weeks with misses lean over, thirsty.
// lean: 1 or -1, which way a thirsty plant flops.
function weekPlant({ sp = 6, days = [], t = 1, pot = true, lean = 1, complete = true } = {}) {
  const shown = days.filter(Boolean), n = shown.length;
  const taken = days.filter(d => d === 'd' || d === 'f').length, misses = days.filter(d => d === 'm').length;
  const full = n > 0 && taken === days.length && !misses;
  const H = 18 + n * 14, base = 132, dr = Math.min(1, misses / 3);
  // Stem: a cubic curve that stands straight for a perfect week and bends over as misses add up.
  const P = [[60, base + 2], [60, base - H * .45], [60 + lean * 14 * dr, base - H * (1 - .08 * dr)], [60 + lean * 40 * dr, base - H * (1 - .42 * dr)]];
  const at = u => { const v = 1 - u; const w = [v * v * v, 3 * v * v * u, 3 * v * u * u, u * u * u]; return [0, 1].map(k => w.reduce((s, x, i) => s + x * P[i][k], 0)); };
  const ang = u => { const a = at(Math.max(0, u - .02)), b = at(Math.min(1, u + .02)); return Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI + 90; };
  const steps = Math.max(2, Math.ceil(24 * t)), pts = [];
  for (let i = 0; i <= steps; i++) pts.push(at(t * i / steps).map(v => v.toFixed(1)).join(' '));
  const stem = t > .02 && n ? `<path d="M${pts.join(' L')}" stroke="#2f8a4c" stroke-width="3.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/>` : '';
  let leaves = '';
  shown.forEach((d, i) => {
    const u = (i + 1) / (n + 1.6), k = Math.max(0, Math.min(1, (t - u) * (n + 1) * 1.3));
    if (k <= 0) return;
    const [x, y] = at(u), sd = i % 2 ? 1 : -1, a = ang(u);
    if (d === 'm') leaves += `<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${(a + sd * 58).toFixed(1)}) scale(${k.toFixed(2)})"><path d="M0 0 Q${sd * 10} -6 ${sd * 20} 4 Q${sd * 10} 4 0 0z" fill="#b48a55"/><path d="M0 0 Q${sd * 10} -1 ${sd * 19} 4" stroke="#8a6436" stroke-width="1.2" fill="none"/></g>`;
    else {
      const rot = (a + sd * -32 + (misses ? sd * 22 * dr : 0)).toFixed(1);
      const body = d === 'f'
        // Frozen: icy blue with a white frost rim, a shine, icicles and a little snowflake.
        ? `<path d="M${sd * 7} 4.6l1.4 5.4 1.4-5.4zM${sd * 13} 5.2l1.1 4 1.1-4zM${sd * 18} 3.6l.9 3 .9-3z" fill="#eaf6ff" stroke="#8cc4f0" stroke-width=".7"/><ellipse cx="${sd * 12}" rx="12.5" ry="6" fill="#bfe1ff" stroke="#fff" stroke-width="1.8"/><ellipse cx="${sd * 12}" rx="12.5" ry="6" fill="none" stroke="#8cc4f0" stroke-width=".8"/><path d="M0 0H${sd * 21}" stroke="#7fb8e6" stroke-width="1.1"/><path d="M${sd * 6} -2.4l3 1.4M${sd * 11} -2.8l3.5 1.6" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/><g transform="translate(${sd * 23} -9)" stroke="#6fb3ea" stroke-width="1.2" stroke-linecap="round"><path d="M0 -3.6V3.6M-3.1 -1.8L3.1 1.8M-3.1 1.8L3.1 -1.8"/></g>`
        : `<ellipse cx="${sd * 12}" rx="12" ry="5.5" fill="#7fd99b"/><path d="M0 0H${sd * 21}" stroke="#2f8a4c" stroke-width="1.2"/>`;
      leaves += `<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${rot}) scale(${k.toFixed(2)})">${body}</g>`;
    }
  });
  const fk = Math.max(0, Math.min(1, (t - .8) / .2));
  let head = '';
  if (fk > 0 && complete && full && n >= 2) head = flowerHead(sp, fk);
  else if (fk > 0 && complete && n >= 2 && taken / days.length >= 5 / 7) head = budHead(sp, fk);
  const [hx, hy] = at(t);
  const potSvg = pot ? `<ellipse cx="60" cy="166" rx="34" ry="3.5" fill="#00000026"/><path d="M36 136h48l-6 29H42z" fill="#ffd6e0"/><path d="M62 136h22l-6 29H62z" fill="#f0a9bb"/><rect x="33" y="131" width="54" height="8" rx="3" fill="#ffd6e0"/><ellipse cx="60" cy="133" rx="24" ry="2.2" fill="#6b4426"/>` : '';
  const seed = !n || t < .1 ? `<ellipse cx="60" cy="${pot ? 130 : 134}" rx="5" ry="3.5" fill="#8a5a33"/>` : '';
  return `<svg viewBox="0 0 120 170" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">${stem}${leaves}${head ? `<g transform="translate(${hx.toFixed(1)} ${hy.toFixed(1)}) rotate(${ang(t).toFixed(1)})">${head}</g>` : ''}${potSvg}${seed}</svg>`;
}

// ---- garden data ----
// Each month is a bed of up to 5 plants: days 1-7, 8-14, 15-21, 22-28 and 29 to the end.
const $g = s => document.querySelector(s);
const pad = n => String(n).padStart(2, '0');
const keyOf = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`;
const daysIn = (y, m) => new Date(y, m + 1, 0).getDate();
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function status(k, S, tk) {
  const r = S.days[k] && S.days[k].r;
  if (r) return r;
  return k === tk && DD.doneToday() ? 'd' : '';
}
function month(y, m) {
  const S = DD.get(), tk = DD.today(), n = daysIn(y, m), weeks = [];
  let taken = 0, freezes = 0, missed = 0, on = 0, doses = 0, run = 0, bestRun = 0;
  for (let d = 1; d <= n; d++) {
    const k = keyOf(y, m, d), r = status(k, S, tk), rec = S.days[k];
    if (r === 'd') taken++; else if (r === 'f') freezes++; else if (r === 'm') missed++;
    if (rec && rec.n) { doses += rec.n; on += rec.o || 0; }
    run = r === 'd' || r === 'f' ? run + 1 : r === 'm' ? 0 : run; bestRun = Math.max(bestRun, run);
  }
  for (let w = 0; w * 7 < n; w++) {
    const first = w * 7 + 1, last = Math.min(n, first + 6), days = [];
    for (let d = first; d <= last; d++) { const r = status(keyOf(y, m, d), S, tk); if (r) days.push(r); }
    const endKey = keyOf(y, m, last), startKey = keyOf(y, m, first);
    weeks.push({ days, complete: endKey < tk || (endKey === tk && DD.doneToday()), future: startKey > tk, lean: (w + m) % 2 ? -1 : 1 });
  }
  const flowers = weeks.filter(w => w.complete && w.days.length >= 2 && w.days.every(x => x === 'd' || x === 'f')).length;
  const tracked = taken + freezes + missed;
  return { y, m, weeks, taken, freezes, missed, tracked, onTime: doses ? Math.round(on / doses * 100) : null, bestRun, flowers };
}
const hasData = mo => mo.tracked > 0;

// ---- drawing ----
function bed(mo, t = 1, size = '') {
  return `<div class="bed ${size}">${mo.weeks.map(w => w.future || (!w.days.length && w.complete)
    ? `<div class="slot">${w.future ? '<svg viewBox="0 0 120 170" aria-hidden="true"><ellipse cx="60" cy="140" rx="9" ry="4" fill="#5a3a20" opacity=".55"/></svg>' : ''}</div>`
    : `<div class="slot">${weekPlant({ sp: mo.m, days: w.days, t, pot: false, lean: w.lean, complete: w.complete })}</div>`).join('')}</div>`;
}
function stats(mo) {
  const item = (v, l) => `<div class="gs"><b>${v}</b><span>${l}</span></div>`;
  return `<div class="gstats">${item(`${mo.taken}<small>/${mo.tracked}</small>`, 'days fully taken')}${item(mo.onTime == null ? '–' : mo.onTime + '%', 'doses on time')}${item(mo.bestRun, 'best run (days)')}${item(mo.flowers, mo.flowers === 1 ? 'flower grown' : 'flowers grown')}</div>`;
}
function summary(mo) {
  if (!hasData(mo)) return 'Nothing planted yet.';
  const f = mo.flowers, m = mo.missed;
  if (m === 0) return `Not a single missed day${f ? `, and ${f} ${SPECIES[mo.m].name.toLowerCase()}${f === 1 ? '' : 's'} in bloom` : ''}. Beautiful.`;
  return `${f} ${f === 1 ? 'plant' : 'plants'} in bloom and ${m} thirsty ${m === 1 ? 'day' : 'days'}. Every leaf counts.`;
}

// ---- time-lapse ----
let anim = 0;
function animate(el, draw, dur = 1400) {
  cancelAnimationFrame(anim);
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { el.innerHTML = draw(1); return; }
  const t0 = performance.now();
  const step = now => { const p = Math.min(1, (now - t0) / dur); el.innerHTML = draw(1 - (1 - p) ** 3); anim = p < 1 ? requestAnimationFrame(step) : 0; };
  el.innerHTML = draw(0); anim = requestAnimationFrame(step);
}

// ---- Garden tab ----
function render() {
  const now = new Date(), y = now.getFullYear(), mo = month(y, now.getMonth());
  $g('#g-title').textContent = `${MONTHS[mo.m]} garden`;
  $g('#g-sub').textContent = `${SPECIES[mo.m].name}s this month. One plant grows each week: every day you take everything adds a leaf.`;
  $g('#g-bed').innerHTML = bed(mo, 1, 'big');
  $g('#g-stats').innerHTML = stats(mo);
  const past = [];
  for (let m = now.getMonth() - 1; m >= 0; m--) { const p = month(y, m); if (hasData(p)) past.push(p); }
  $g('#g-past').innerHTML = past.length
    ? past.map(p => `<button class="gm" data-month="${p.y}-${p.m}"><span class="gm-h"><b>${MONTHS[p.m]}</b><span class="muted">${p.taken} of ${p.tracked} days</span></span>${bed(p)}</button>`).join('')
    : '<p class="muted" style="margin:0">Your earlier months will line up here. Each one becomes a small garden bed.</p>';
  const years = [...new Set(Object.keys(DD.get().days).map(k => +k.slice(0, 4)))].filter(v => v <= y).sort((a, b) => b - a);
  if (!years.includes(y)) years.unshift(y);
  $g('#g-years').innerHTML = years.map(v => `<button class="btn ${v === y ? '' : 'ghost'}" data-year="${v}">${v === y ? 'Year so far' : v + ' in review'}</button>`).join('');
}
function grow() {
  const now = new Date(), mo = month(now.getFullYear(), now.getMonth());
  animate($g('#g-bed'), t => bed(mo, t, 'big'));
}

// ---- reports (full-screen) ----
function openSheet(html, onClose) {
  const el = $g('#rep');
  el.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="rep-t">${html}<div class="acts" style="justify-content:center"><button class="btn" id="rep-x">Close</button></div></div>`;
  el.hidden = false; document.body.classList.add('noscroll');
  el.scrollTop = 0; $g('#rep-x').focus();
  const close = () => { el.hidden = true; el.innerHTML = ''; document.body.classList.remove('noscroll'); cancelAnimationFrame(anim); if (onClose) onClose(); };
  $g('#rep-x').onclick = close;
  el.onkeydown = e => { if (e.key === 'Escape') close(); };
}
function monthReport(y, m, onClose) {
  const mo = month(y, m);
  openSheet(`<p class="rep-k">Month in review</p><h2 id="rep-t">${MONTHS[m]} ${y}</h2><p class="muted">${summary(mo)}</p><div id="rep-bed"></div>${stats(mo)}`, onClose);
  animate($g('#rep-bed'), t => bed(mo, t, 'big'));
}
function yearReport(y, onClose) {
  const ms = Array.from({ length: 12 }, (_, m) => month(y, m));
  const tot = k => ms.reduce((s, x) => s + (x[k] || 0), 0);
  const on = ms.filter(x => x.onTime != null), onAvg = on.length ? Math.round(on.reduce((s, x) => s + x.onTime * x.tracked, 0) / on.reduce((s, x) => s + x.tracked, 0)) : null;
  const yr = { taken: tot('taken'), tracked: tot('tracked'), onTime: onAvg, bestRun: Math.max(0, ...ms.map(x => x.bestRun)), flowers: tot('flowers') };
  const nowY = new Date().getFullYear();
  openSheet(`<p class="rep-k">${y === nowY ? 'Year so far' : 'Year in review'}</p><h2 id="rep-t">Your ${y} garden</h2><p class="muted">${yr.flowers} flowers and ${yr.taken} fully taken days. Each bed is a month.</p><div class="ygrid" id="rep-year"></div>${stats(yr)}`, onClose);
  const lim = y === nowY ? new Date().getMonth() : 11;
  animate($g('#rep-year'), t => ms.map((mo, i) => `<div class="ym ${i > lim ? 'later' : ''}"><span>${MONTHS[i].slice(0, 3)}</span>${bed(mo, i > lim ? 1 : t)}</div>`).join(''), 1800);
}

// Pop up last month's report (and last year's in January) the first time the app opens in a new month.
function checkReports() {
  const S = DD.get(); if (!S || document.body.classList.contains('gated')) return;
  const now = new Date(), pm = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const pKey = `${pm.getFullYear()}-${pad(pm.getMonth() + 1)}`, py = now.getFullYear() - 1;
  const showYear = () => {
    if (now.getMonth() === 0 && (S.yearSeen || '') < String(py) && Array.from({ length: 12 }, (_, m) => month(py, m)).some(hasData))
      yearReport(py, () => DD.update(x => { x.yearSeen = String(py); }));
  };
  if ((S.repSeen || '') < pKey && hasData(month(pm.getFullYear(), pm.getMonth()))) monthReport(pm.getFullYear(), pm.getMonth(), () => { DD.update(x => { x.repSeen = pKey; }); showYear(); });
  else showYear();
}

document.addEventListener('click', e => {
  const m = e.target.closest('[data-month]'), y = e.target.closest('[data-year]');
  if (m) { const [yy, mm] = m.dataset.month.split('-').map(Number); monthReport(yy, mm); }
  if (y) yearReport(+y.dataset.year);
});
window.DDGarden = { render, grow, checkReports };
if (window.DD_READY) setTimeout(checkReports, 600); else document.addEventListener('dd-ready', () => setTimeout(checkReports, 600), { once: true });
}
