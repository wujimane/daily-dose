'use strict';
{
const VERSION = '1.0.0';
const KEY = 'dailydose.v1';
const MILES = [3, 7, 14, 30, 60, 100, 365];
const STAGES = [[0,'Seed'],[1,'Sprout'],[3,'Seedling'],[7,'Young plant'],[14,'Leafy'],[30,'Budding'],[60,'Blooming'],[100,'Full bloom']];
const MSGS = ['Quick one: {n}. Ten seconds, then back to it.','Your plant is thirsty. {n}?','Before you forget: {n}.','Day {d} of your streak is waiting on {n}.','{n} time. Tap Taken when it\'s done.','Small win available: {n}.'];
const FRESH = () => ({ v: 1, meds: [], medsAt: 0, log: {}, days: {}, repSeen: '', yearSeen: '', streak: 0, best: 0, freezes: 0, hist: [], lastEval: null, follow: 30, eod: { on: true, t: '21:00' }, contacts: [], alertAfter: 120, alertName: '', celebrated: '', prnLog: {}, prnN: {}, shares: [], following: [] });

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const toM = t => { const [h, m] = String(t).split(':').map(Number); return (h || 0) * 60 + (m || 0); };
const fmt = m => { let h = Math.floor(m / 60), mm = m % 60; const ap = h < 12 ? 'am' : 'pm'; h = h % 12 || 12; return h + ':' + String(mm).padStart(2, '0') + ' ' + ap; };
const dkey = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const parseKey = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (k, n) => { const d = parseKey(k); d.setDate(d.getDate() + n); return dkey(d); };
const today = () => dkey(new Date());
const nowM = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
const hash = s => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return ((h >>> 0) % 10000) / 10000; };

let S, useIDB = true;
// Data lives in IndexedDB (readable by the service worker later). Older versions used localStorage: migrate once.
async function load() {
  let data = null;
  try { data = await DDStore.get('state'); } catch (e) { useIDB = false; }
  if (!data) {
    try { data = JSON.parse(localStorage.getItem(KEY)); } catch (e) { data = null; }
    if (data && useIDB) { try { await DDStore.set('state', data); localStorage.removeItem(KEY); } catch (e) { useIDB = false; } }
  }
  S = Object.assign(FRESH(), data && Array.isArray(data.meds) ? data : {});
  // Older versions only kept recent history: seed the long-term day record from it once.
  for (const x of S.hist) if (x.d && !S.days[x.d]) S.days[x.d] = { r: x.r };
}
function persist() {
  const snap = JSON.parse(JSON.stringify(S));
  const fallback = () => { try { localStorage.setItem(KEY, JSON.stringify(snap)); } catch (e) { toast('Could not save on this device.'); } };
  if (useIDB) DDStore.set('state', snap).catch(() => { useIDB = false; fallback(); }); else fallback();
  remindChanged();
}
function save() { persist(); if (window.DDSync) window.DDSync.changed(); }
// Phone reminders follow every change (a dose logged, a med edited, data synced from another phone).
const remindChanged = () => { if (window.DDRemind) window.DDRemind.changed(); if (window.DDAlerts) window.DDAlerts.changed(); };

// ---- schedule ----
// m.sch, when set: { t: 'alt' | 'week' | 'taper', from: 'YYYY-MM-DD', days: [0-6] (weekly), steps: [{ dose, days, n }] (taper) }.
const daysFrom = (a, b) => Math.round((parseKey(b) - parseKey(a)) / 864e5);
const DAYN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
// What's due on day k: null when nothing is, else { dose, n } (n = pills per dose, when a taper step says).
function onDay(m, k) {
  if (m.prn) return null;
  const c = m.sch; if (!c) return { dose: m.dose };
  const d = daysFrom(c.from || m.added || k, k); if (d < 0) return null;
  if (c.t === 'alt') return d % 2 === 0 ? { dose: m.dose } : null;
  if (c.t === 'week') return (c.days || []).includes(parseKey(k).getDay()) ? { dose: m.dose } : null;
  if (c.t === 'taper') { let a = 0; for (const st of c.steps || []) { if (d < a + st.days) return { dose: st.dose || m.dose, n: st.n || null, step: st, day: d + 1, of: (c.steps || []).reduce((x, y) => x + y.days, 0) }; a += st.days; } return null; }
  return { dose: m.dose };
}
function schedText(m, k = today()) {
  const c = m.sch; if (!c) return '';
  if (c.t === 'alt') return 'every other day' + (onDay(m, k) ? ' · today' : ' · next tomorrow');
  if (c.t === 'week') return (c.days || []).length === 7 ? 'every day' : (c.days || []).slice().sort().map(d => DAYN[d]).join(', ');
  if (c.t === 'taper') {
    const o = onDay(m, k), steps = c.steps || [];
    if (!o) return daysFrom(c.from, k) < 0 ? 'tapering · starts ' + parseKey(c.from).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : 'taper finished';
    let end = 0; for (const st of steps) { end += st.days; if (st === o.step) break; }
    const more = end - o.day + 1, next = steps[steps.indexOf(o.step) + 1];
    return `tapering · day ${o.day} of ${o.of}` + (next ? ` · then ${next.dose || m.dose} in ${more} day${more === 1 ? '' : 's'}` : ' · last step');
  }
  return '';
}
function dosesFor(k) {
  return S.meds.filter(m => !m.prn && (!m.added || m.added <= k)).flatMap(m => { const o = onDay(m, k); return o ? m.w.map((w, i) => {
    const s = toM(w.s), e = Math.max(toM(w.e), s);
    const t = m.vary ? s + Math.round(hash(k + m.id + i) * Math.max(0, e - s) / 5) * 5 : s;
    return { key: m.id + '-' + i, m, dose: o.dose, n: o.n, s, e, t: Math.min(t, e) };
  }) : []; }).sort((a, b) => a.t - b.t);
}
// ---- reminders: the notifications for the next week. One per dose time (doses due together share one),
// and a follow-up S.follow minutes later. Doses already taken are left out, so tapping Taken cancels them.
function remindPlan(days = 7) {
  const out = [], t0 = Date.now(), fu = (S.follow || 30) * 60000;
  for (let i = 0; i < days; i++) {
    const k = addDays(today(), i), lg = S.log[k] || {}, by = new Map();
    for (const x of dosesFor(k)) if (lg[x.key] == null) { if (!by.has(x.t)) by.set(x.t, []); by.get(x.t).push(x); }
    for (const [tm, xs] of by) {
      const d = parseKey(k), at = new Date(d.getFullYear(), d.getMonth(), d.getDate(), Math.floor(tm / 60), tm % 60).getTime();
      const keys = xs.map(x => x.key), names = xs.map(x => (x.m.name + ' ' + (x.dose || '')).trim());
      if (at > t0) out.push({ at, k, keys, names, f: 0 });
      if (at + fu > t0) out.push({ at: at + fu, k, keys, names, f: 1 });
    }
    // End of day: one more nudge if any dose due by then is still untaken. Off days and Sometimes meds have no doses here.
    const e = S.eod || {}, et = toM(e.t || '21:00');
    if (e.on !== false) {
      const xs = dosesFor(k).filter(x => lg[x.key] == null && x.t <= et), d = parseKey(k);
      const at = new Date(d.getFullYear(), d.getMonth(), d.getDate(), Math.floor(et / 60), et % 60).getTime();
      if (xs.length && at > t0) out.push({ at, k, keys: xs.map(x => x.key), names: xs.map(x => (x.m.name + ' ' + (x.dose || '')).trim()), f: 2 });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}
// Emergency contacts: when to text them. One alert per dose time still untaken S.alertAfter minutes after it was due.
// Only times leave the phone, with the dose time to quote ("8:00 AM").
function alertPlan(days = 7) {
  const out = [], t0 = Date.now(), after = (S.alertAfter || 120) * 60000;
  for (let i = 0; i < days; i++) {
    const k = addDays(today(), i), lg = S.log[k] || {}, d = parseKey(k), by = new Map();
    for (const x of dosesFor(k)) if (lg[x.key] == null) by.set(x.t, 1);
    for (const tm of by.keys()) {
      const at = new Date(d.getFullYear(), d.getMonth(), d.getDate(), Math.floor(tm / 60), tm % 60).getTime() + after;
      if (at > t0) out.push({ at, label: fmt(tm).replace(/\s/g, ' ').toUpperCase() }); // fmt uses a narrow space; texts take a plain one
    }
  }
  return out;
}
// Opened from a notification: Today, with those doses highlighted.
function showDose(keys) {
  if (curView() !== 'today') go('today');
  setTimeout(() => {
    const rows = keys.map(k => document.querySelector(`#plan [data-k="${CSS.escape(k)}"]`)).filter(Boolean).map(b => b.closest('li'));
    if (!rows.length) return;
    rows[0].scrollIntoView({ block: 'center', behavior: 'smooth' });
    for (const r of rows) { r.classList.remove('flash'); void r.offsetWidth; r.classList.add('flash'); }
  }, 120);
}
const isDone = k => { const ds = dosesFor(k), lg = S.log[k] || {}; return ds.length > 0 && ds.every(x => lg[x.key] != null); };

// ---- streak: settle every finished day since the last visit ----
function rollover() {
  const t = today();
  if (!S.lastEval) { S.lastEval = addDays(t, -1); return; }
  let k = addDays(S.lastEval, 1), guard = 0;
  while (k < t && guard++ < 400) {
    const ds = dosesFor(k);
    if (ds.length) {
      let r;
      if (isDone(k)) { r = 'd'; S.streak++; if (S.streak % 7 === 0 && S.freezes < 2) S.freezes++; }
      else if (S.freezes > 0 && S.streak > 0) { r = 'f'; S.freezes--; }
      else { r = 'm'; S.streak = 0; }
      S.hist.push({ d: k, r });
      // Kept for good (a few bytes a day) so the garden and the year in review can look back.
      const lg = S.log[k] || {};
      S.days[k] = { r, n: ds.length, o: ds.filter(x => lg[x.key] != null && lg[x.key] <= x.e + 60).length };
      S.best = Math.max(S.best, S.streak);
    }
    S.lastEval = k; k = addDays(k, 1);
  }
  S.hist = S.hist.slice(-120);
  settleSupply();
  // The dose log is kept for good (a few bytes a dose), so any past day can be fixed in Garden → Day by day.
}

// ---- plant picture ----
// t is growth progress from 0 (seed) to 1 (today's plant), so the plant can be drawn mid-growth.
const clamp01 = x => Math.max(0, Math.min(1, x));
function stageOf(n) { let st = 0; STAGES.forEach(([t], i) => { if (n >= t) st = i; }); return st; }
function drawPlant(st, t = 1) {
  const h = 24 + st * 21, grown = h * t, top = 196 - h, tip = 196 - grown, lv = Math.min(st * 2, 12);
  let leaves = '';
  for (let i = 0; i < lv; i++) {
    const y = 196 - (i + 1) * h / (lv + 1), k = clamp01((grown - (196 - y)) / 16);
    if (k <= 0) continue;
    const sd = i % 2 ? 1 : -1, sz = 13 + Math.min(i, 5) * 1.6;
    leaves += `<g transform="translate(120 ${y.toFixed(1)}) rotate(${sd * -35}) scale(${k.toFixed(3)})"><ellipse cx="${sd * sz}" cy="0" rx="${sz}" ry="${(sz * .45).toFixed(1)}" fill="var(--plantLeaf)"/><path d="M0 0H${sd * sz * 1.7}" stroke="var(--leafD)" stroke-width="1.5"/></g>`;
  }
  let flowers = '';
  const fl = st >= 7 ? 3 : st >= 6 ? 2 : st >= 5 ? 1 : 0, fk = clamp01((t - .82) / .18);
  for (let f = 0; f < fl && fk > 0; f++) {
    const x = f === 0 ? 120 : f === 1 ? 96 : 146, y = f === 0 ? top : top + 30, bud = st === 5;
    flowers += `<g transform="translate(${x} ${y})">${f ? `<path d="M${120 - x} ${top - y + 8}Q${(120 - x) / 2} 6 0 0" stroke="var(--leafD)" stroke-width="3" fill="none" opacity="${fk.toFixed(2)}"/>` : ''}<g transform="scale(${fk.toFixed(3)})">${bud ? '<ellipse rx="7" ry="10" fill="#ff8fab"/>' : [0, 72, 144, 216, 288].map(a => `<ellipse rx="7" ry="12" cy="-10" fill="#ff8fab" transform="rotate(${a})"/>`).join('') + '<circle r="6" fill="#ffd34d"/>'}</g></g>`;
  }
  const seedK = st === 0 ? 1 : clamp01(1 - t * 6);
  const seed = seedK > 0 ? `<ellipse cx="120" cy="190" rx="9" ry="6" fill="#8a5a33" opacity="${seedK.toFixed(2)}"/>` : '';
  const stem = st && grown > 2 ? `<path d="M120 200Q${116 + st * t} ${(tip + 200) / 2} 120 ${tip.toFixed(1)}" stroke="var(--leafD)" stroke-width="5" fill="none" stroke-linecap="round"/>` : '';
  $('#plant').innerHTML = `<ellipse cx="120" cy="252" rx="70" ry="7" fill="#00000030"/>${stem}${leaves}${flowers}
  <path d="M68 196h104l-12 56H80z" fill="var(--pink)"/><path d="M128 196h44l-12 56h-38z" fill="var(--pinkD)"/>
  <rect x="62" y="188" width="116" height="16" rx="5" fill="var(--pink)"/><rect x="62" y="188" width="116" height="5" rx="2.5" fill="#fff" opacity=".55"/>
  <ellipse cx="120" cy="191" rx="52" ry="4" fill="#6b4426"/>${seed}`;
  // During the time-lapse the label walks through the stages the plant passes.
  $('#stage').textContent = STAGES[t >= 1 ? st : Math.min(st, Math.floor(t * (st + 1)))][1];
}
let growing = 0;
function plant(n) { if (!growing) drawPlant(stageOf(n), 1); }
// Time-lapse: replay the plant growing from a seed to where your streak has it today.
function growPlant(n) {
  const st = stageOf(n);
  cancelAnimationFrame(growing); growing = 0;
  if (st === 0 || matchMedia('(prefers-reduced-motion: reduce)').matches) return drawPlant(st, 1);
  const dur = 900 + st * 160, t0 = performance.now();
  const step = now => {
    const p = clamp01((now - t0) / dur), e = 1 - (1 - p) ** 3;
    drawPlant(st, e);
    growing = p < 1 ? requestAnimationFrame(step) : 0;
  };
  drawPlant(st, 0); growing = requestAnimationFrame(step);
}

// ---- Today ----
// ---- refills: count down the supply as doses are tapped ----
const REFILL_DAYS = 7; // warn about a week out: pharmacies often need a day or two
const msAt = (k, m) => parseKey(k).getTime() + m * 60000;
const countFrom = () => Math.floor(Date.now() / 60000) * 60000 - 1; // the log keeps whole minutes: count doses from this minute on
const perOn = (m, k) => (onDay(m, k) || {}).n || (m.supply && m.supply.per) || 1;
// Pills used between two moments (a dose counts with the pills it took that day).
function usedSince(m, at, until = Infinity) {
  let n = 0;
  const hit = t => { const x = t; return x > at && x <= until; };
  if (m.prn) { for (const [k, ids] of Object.entries(S.prnLog || {})) for (const t of ids[m.id] || []) if (hit(msAt(k, t))) n += cnt(k, m.id, t); }
  else for (const [k, lg] of Object.entries(S.log)) for (const [key, t] of Object.entries(lg)) if (t != null && key.startsWith(m.id + '-') && hit(msAt(k, t))) n += perOn(m, k);
  return n;
}
// Whole days the pills last, walking the schedule forward (skips off days, follows taper steps). null: never runs out.
function daysLeft(m, left) {
  if (m.prn || !m.w.length) return null;
  const t = today(), lg = S.log[t] || {};
  let need = 0;
  for (let i = 0; i < 400; i++) {
    const k = addDays(t, i), o = onDay(m, k);
    if (!o) { if (m.sch && m.sch.t === 'taper' && daysFrom(m.sch.from, k) >= 0) return null; continue; } // taper over before the pills are
    const pend = i ? m.w.length : m.w.filter((_, j) => lg[m.id + '-' + j] == null).length;
    need += pend * (o.n || (m.supply && m.supply.per) || 1);
    if (need > left) return i;
  }
  return null;
}
function supplyOf(m) {
  const s = m.supply; if (!s || s.n == null) return null;
  const per = s.per || 1, left = Math.max(0, s.at ? s.n - usedSince(m, s.at) : s.n);
  const days = daysLeft(m, left);
  return { left, days, refills: s.refills ?? null, qty: s.qty || null, low: days != null ? days <= REFILL_DAYS : left <= 2 * per,
    out: days != null ? new Date(Date.now() + days * 864e5).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '' };
}
// The log keeps 90 days. Fold doses older than 80 days into the count, so pruning never loses any.
function settleSupply() {
  const old = Date.now() - 80 * 864e5;
  for (const m of S.meds) { const s = m.supply; if (s && s.n != null && s.at && s.at < old) { s.n = Math.max(0, s.n - usedSince(m, s.at, old)); s.at = old; } }
}
function refilled(id) {
  const m = S.meds.find(x => x.id === id), c = m && supplyOf(m); if (!c) return;
  if (!c.qty) { if (curView() !== 'meds') go('meds'); setTimeout(() => { openForm(id); setTimeout(() => $('#fq')?.focus(), 80); }, 60); return; }
  m.supply = Object.assign({}, m.supply, { n: c.left + c.qty, at: countFrom(), refills: c.refills == null ? null : Math.max(0, c.refills - 1) });
  S.medsAt = Date.now(); save(); render();
  toast(`Added ${c.qty}. ${m.supply.refills == null ? '' : m.supply.refills === 1 ? '1 refill left.' : m.supply.refills + ' refills left.'}`.trim());
}
const pills = n => n === 1 ? '1 left' : n + ' left';
function refillCards() {
  return S.meds.map(m => [m, supplyOf(m)]).filter(([, c]) => c && c.low).map(([m, c]) => `<div class="refill" role="status"><div><b>${esc(m.name)}${c.left === 0 ? ': out' : `: ${pills(c.left)}`}</b><p>${c.days != null && c.left ? `About ${c.days === 1 ? '1 day' : c.days + ' days'}, runs out around ${esc(c.out)}. ` : ''}${c.refills === 0 ? 'No refills left: ask your prescriber for a new prescription.' : c.refills ? `${c.refills} refill${c.refills === 1 ? '' : 's'} left. Time to order one.` : 'Time to refill.'}</p></div><button class="btn small" data-refill="${esc(m.id)}">${c.qty ? 'I picked it up' : 'Update count'}</button></div>`).join('');
}
document.addEventListener('click', e => { const b = e.target.closest('[data-refill]'); if (b) refilled(b.dataset.refill); });

function renderToday() {
  const t = today(), ds = dosesFor(t), lg = S.log[t] || {}, left = ds.filter(x => lg[x.key] == null).length;
  const doneToday = isDone(t), cur = S.streak + (doneToday ? 1 : 0), best = Math.max(S.best, cur), hr = new Date().getHours(), nm = nowM();
  $('#hello').textContent = (hr < 12 ? 'Good morning. ' : hr < 18 ? 'Good afternoon. ' : 'Good evening. ') +
    (!ds.length ? 'Let\'s add your meds.' : left ? left + (left === 1 ? ' dose' : ' doses') + ' to go.' : 'All done for today.');
  $('#date').textContent = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  $('#count').textContent = cur;
  $('#flame').classList.toggle('out', cur === 0);
  $('#best').textContent = 'day streak · best ' + best + (!doneToday && S.streak > 0 && ds.length ? ' · finish today to make it ' + (S.streak + 1) : '');
  $('#chips').innerHTML = `<span class="chip">${'❄'.repeat(S.freezes) || 'No'} streak freeze${S.freezes === 1 ? '' : 's'} (${S.freezes} of 2)</span>` + (ds.length ? `<span class="chip">${ds.length - left} of ${ds.length} taken today</span>` : '');
  const h = S.hist.slice(-13).map(x => x.r); while (h.length < 13) h.unshift('');
  h.push((doneToday ? 'd' : '') + ' t');
  $('#days').innerHTML = h.map(x => `<i class="${x}" title="${x.startsWith('d') ? 'All taken' : x === 'f' ? 'Freeze used' : x === 'm' ? 'Missed' : ''}"></i>`).join('');
  const nx = ds.find(x => lg[x.key] == null && x.e >= nm) || ds.find(x => lg[x.key] == null);
  if (nx) {
    const msg = MSGS[Math.floor(hash(t + nx.key + 'm') * MSGS.length)].replace('{n}', (nx.m.name + ' ' + nx.dose).trim()).replace('{d}', S.streak + 1);
    $('#phone').innerHTML = `<div class="ic"><svg width="20" height="20" viewBox="0 0 20 20"><rect x="2" y="7" width="16" height="7" rx="3.5" fill="#fff"/><rect x="10" y="7" width="8" height="7" rx="3.5" fill="#ffd34d"/></svg></div><div><span>${fmt(nx.t)}</span><p><b>${esc(nx.m.name)}</b></p><p>${esc(msg)}</p></div>`;
  } else $('#phone').innerHTML = ds.length
    ? `<div class="ic">✓</div><div><span>Today</span><p><b>Nothing left today</b></p><p>Your plant is happy. See you tomorrow.</p></div>`
    : `<div class="ic">+</div><div><span>Get started</span><p><b>No meds yet</b></p><p>Add one on the Meds tab to start your streak.</p></div>`;
  const nextM = MILES.find(m => m > cur) || MILES[MILES.length - 1], prevM = [...MILES].reverse().find(m => m <= cur) || 0;
  // Lit = your current streak has reached it. A badge you reached before a break keeps a plain ring until you get back there.
  $('#badges').innerHTML = MILES.map(m => `<span class="bd ${cur >= m ? 'on' : best >= m ? 'was' : ''}" title="${m}-day badge${cur >= m ? '' : best >= m ? ': reached before, not on this streak' : ''}">${m}</span>`).join('');
  $('#prog').style.width = (cur >= 365 ? 100 : Math.min(100, (cur - prevM) / (nextM - prevM) * 100)) + '%';
  $('#progT').textContent = cur >= 365 ? 'Every badge earned.' : (nextM - cur) + ' more day' + (nextM - cur === 1 ? '' : 's') + (best >= nextM ? ' to get back to ' + nextM + ' days' : ' to your ' + nextM + '-day badge');
  plant(cur);
  $('#plan').innerHTML = ds.map(x => {
    const tk = lg[x.key];
    let st = '';
    if (tk == null) st = nm > x.e ? '<span class="late">Window passed · still take it if you can</span>' : nm >= x.t ? '<span class="due">Due now</span>' : (x.m.vary ? 'Today\'s time, between ' + fmt(x.s) + ' and ' + fmt(x.e) : (x.m.sch ? 'At ' : 'Every day at ') + fmt(x.t));
    return `<li class="${tk != null ? 'done' : ''}"><span class="t">${fmt(x.t)}</span><div><div class="nm">${esc(x.m.name)} ${esc(x.dose)}</div><div class="why">${tk != null ? 'Taken' : st}${x.m.sch && x.m.sch.t === 'taper' ? ' · ' + esc(schedText(x.m)) : ''}${x.m.note ? ' · ' + esc(x.m.note) : ''}</div></div>${tk != null ? `<button class="tk" data-k="${esc(x.key)}" aria-label="Undo taken">✓ ${fmt(tk)}</button>` : `<button class="btn small" data-k="${esc(x.key)}">Taken</button>`}</li>`;
  }).join('');
  $('#refills').innerHTML = refillCards();
  $('#emptyToday').innerHTML = ds.length ? '' : `<div class="empty"><h3>Nothing scheduled yet</h3><p class="muted">Add your first med and your plant starts growing.</p><a class="btn" href="#meds" style="display:inline-flex;align-items:center;text-decoration:none">Add a med</a></div>`;
}

function takeToggle(k) {
  const t = today(), was = isDone(t);
  S.log[t] = S.log[t] || {};
  if (S.log[t][k] != null) delete S.log[t][k]; else S.log[t][k] = nowM();
  save(); renderToday();
  if (!was && isDone(t) && S.celebrated !== t) {
    S.celebrated = t; save();
    const n = S.streak + 1, badge = MILES.includes(n) && S.best < n;
    const fig = $('#fig'); fig.classList.remove('grow'); void fig.offsetWidth; fig.classList.add('grow');
    if (badge) celebrate(n, n + '-day badge!', 'You took every dose for ' + n + ' days in a row. Your plant grew too.');
    else celebrate(n, 'Day ' + n + ' done', 'Every dose taken today.' + (n % 7 === 0 && S.freezes < 2 ? ' You earned a streak freeze.' : ''));
  }
}

// ---- top bar for full-screen sheets: Back on the left (when there's a step to go back to), Close on the right ----
window.sheetBar = (close, back) => `<div class="topbar">${back ? `<button class="barbtn" type="button" ${back}><svg width="10" height="16" viewBox="0 0 10 16" aria-hidden="true"><path d="M8 2L2 8l6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Back</span></button>` : '<span></span>'}${close ? `<button class="barbtn" type="button" ${close} aria-label="Close"><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 2l10 10M12 2L2 12" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg><span>Close</span></button>` : ''}</div>`;

// ---- Meds ----
let flagsAt = -1, flagsFor = {};
function renderMeds() {
  if (window.DDScan && flagsAt !== S.medsAt) { flagsAt = S.medsAt; try { flagsFor = DDScan.flags(S.meds); } catch (e) { flagsFor = {}; } }
  const about = m => `<button class="btn ghost small" data-info="${esc(m.id)}" aria-label="About ${esc(m.name)}">${m.label && m.label.sections.some(s => s[0] === 'Boxed warning') ? '⚠︎ ' : ''}About</button>`;
  const sup = m => { const c = supplyOf(m); return c ? `<p class="${c.low ? 'flag' : 'muted'}">${c.left === 0 ? 'Out' : pills(c.left)}${c.days != null && c.left ? ` · about ${c.days} day${c.days === 1 ? '' : 's'}` : ''}${c.refills != null ? ` · ${c.refills} refill${c.refills === 1 ? '' : 's'}` : ''}</p>` : ''; };
  const flag = m => flagsFor[m.id] ? `<p class="flag">⚠︎ Label mentions ${esc(flagsFor[m.id].join(', '))}</p>` : '';
  const daily = S.meds.filter(m => !m.prn), some = S.meds.filter(m => m.prn);
  $('#meds').innerHTML = daily.map(m => `<div class="med" data-id="${esc(m.id)}"><div><b>${esc(m.name)} ${esc(m.sch && m.sch.t === 'taper' ? (onDay(m, today()) || { dose: m.dose }).dose : m.dose)}</b><p class="muted">${m.w.map(w => fmt(toM(w.s)) + (m.vary ? '–' + fmt(toM(w.e)) : '')).join(', ')} · ${m.sch ? esc(schedText(m)) : m.vary ? 'varies daily' : 'same time daily'}${m.note ? ' · ' + esc(m.note) : ''}</p>${sup(m)}${flag(m)}</div><span class="medb">${about(m)}<button class="btn ghost small" data-e="${esc(m.id)}">Edit</button></span></div>`).join('')
    + (some.length ? `<h2 class="medh">Sometimes I take</h2><p class="muted" style="margin:2px 0 0">No reminders, and they don't count toward your streak.</p>` + some.map(m => {
      const last = lastTook(m.id), recent = last && Date.now() - last.at < 15 * 60000;
      const u = usual(m.id); // Taken logs the number you took last time; the picker below changes it
      const pick = recent ? `<div class="cnt" role="group" aria-label="How many doses of ${esc(m.name)}?"><span>How many doses?</span>${[1, 2, 3, 4, 5, 6].map(n => `<button type="button" data-cnt="${esc(m.id)}" data-n="${n}" aria-pressed="${n === last.n}">${n}</button>`).join('')}</div>` : '';
      return `<div class="med" data-id="${esc(m.id)}"><div><b>${esc(m.name)} ${esc(m.dose)}</b><p class="muted">${last ? 'Last taken ' + esc(last.text) : 'None logged yet'}${m.note ? ' · ' + esc(m.note) : ''}</p>${sup(m)}${flag(m)}</div><span class="medb">${recent ? `<button class="btn ghost small" data-untook="${esc(m.id)}" aria-label="Undo taking ${esc(m.name)}">Undo</button>` : `<button class="btn small" data-took="${esc(m.id)}" aria-label="Taken: ${esc(m.name)}${u > 1 ? ', ' + u + ' doses' : ''}">Taken</button>`}<button class="btn ghost small" data-e="${esc(m.id)}">Edit</button></span>${pick}</div>`;
    }).join('') : '')
    || '<div class="empty" style="margin-top:0"><h3>No meds yet</h3><p class="muted" style="margin:0">Scan a bottle or add one by hand to get started.</p></div>';
}
// ---- Sometimes I take: a simple log of when you took one, so you can space them out ----
// prnLog[day][id] = [minute, …]; prnN[day][id][minute] = how many were taken then, when more than 1.
const cnt = (d, id, mm) => ((((S.prnN || {})[d] || {})[id] || {})[mm]) || 1;
function setCnt(d, id, mm, n) {
  S.prnN = S.prnN || {}; const day = S.prnN[d] = S.prnN[d] || {}, x = day[id] = day[id] || {};
  if (n > 1) x[mm] = n; else delete x[mm];
  if (!Object.keys(x).length) delete day[id]; if (!Object.keys(day).length) delete S.prnN[d];
}
function lastTook(id) {
  const days = Object.keys(S.prnLog || {}).sort().reverse();
  for (const d of days) {
    const ts = (S.prnLog[d][id] || []); if (!ts.length) continue;
    const mm = Math.max(...ts), n = cnt(d, id, mm), at = parseKey(d).getTime() + mm * 60000, t = today();
    const when = d === t ? 'today' : d === addDays(t, -1) ? 'yesterday' : parseKey(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    const ago = d === t ? Math.floor((nowM() - mm) / 60) : -1, total = ts.reduce((a, x) => a + cnt(d, id, x), 0);
    return { d, mm, n, at, text: `${fmt(mm)} ${when}${ago >= 1 ? ` (${ago} h ago)` : ''}${n > 1 ? ` · ${n} doses` : ''}${d === t && total > n ? ` · ${total} today` : ''}` };
  }
  return null;
}
// How many you usually take: the count you used last time (1 to start).
const usual = id => { const l = lastTook(id); return l ? l.n : 1; };
function took(id, undo) {
  const t = today(); S.prnLog = S.prnLog || {}; const day = S.prnLog[t] = S.prnLog[t] || {};
  if (undo) { const a = day[id] || [], mm = Math.max(...a); a.splice(a.indexOf(mm), 1); setCnt(t, id, mm, 1); if (!a.length) delete day[id]; }
  else {
    const n = usual(id), mm = nowM(), a = day[id] = day[id] || [];
    if (a.includes(mm)) setCnt(t, id, mm, cnt(t, id, mm) + n); else { a.push(mm); setCnt(t, id, mm, n); }
  }
  save(); renderMeds(); toast(undo ? 'Removed.' : 'Logged.');
}
function setTook(id, n) {
  const l = lastTook(id); if (!l) return;
  setCnt(l.d, id, l.mm, n); save(); renderMeds();
  const b = document.querySelector(`[data-cnt="${CSS.escape(id)}"][data-n="${n}"]`); if (b) b.focus();
}
// ---- Day by day (Garden): go back to any day, log a dose you forgot to tap or undo a wrong tap ----
// Settled days then get their result worked out again, and the streak, freezes and garden follow.
const replay = () => {
  const ks = Object.keys(S.days).filter(d => d <= S.lastEval).sort();
  let streak = 0, fr = 0, best = 0, broke = false; const rs = {};
  for (const d of ks) {
    const x = S.days[d]; if (!x.r) continue;
    if (x.r === 'd') { streak++; if (streak % 7 === 0 && fr < 2) fr++; rs[d] = 'd'; }
    else if (fr > 0 && streak > 0) { fr--; rs[d] = 'f'; }
    else { streak = 0; broke = true; rs[d] = 'm'; }
    best = Math.max(best, streak);
  }
  return { streak, fr, best, broke, rs };
};
function resettle(k) {
  if (k > (S.lastEval || '')) return;            // today (or later): nothing settled yet
  const before = replay(), ds = dosesFor(k), lg = S.log[k] || {};
  if (!ds.length) { delete S.days[k]; }
  else S.days[k] = { r: isDone(k) ? 'd' : 'x', n: ds.length, o: ds.filter(x => lg[x.key] != null && lg[x.key] <= x.e + 60).length };
  const after = replay();
  for (const [d, r] of Object.entries(after.rs)) S.days[d].r = r;
  // History older than what's kept can't be replayed: carry over the part of the streak from before it.
  S.streak = after.broke ? after.streak : after.streak + Math.max(0, S.streak - before.streak);
  S.freezes = Math.max(0, Math.min(2, after.fr + (S.freezes - before.fr)));
  S.best = Math.max(S.best, S.streak);
  S.hist = Object.keys(S.days).filter(d => d <= S.lastEval && S.days[d].r).sort().slice(-120).map(d => ({ d, r: S.days[d].r }));
}
const longDay = k => parseKey(k).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: parseKey(k).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
const shortDay = k => parseKey(k).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
function firstDay() { return [...S.meds.map(m => m.added), ...Object.keys(S.days), ...Object.keys(S.log), ...Object.keys(S.prnLog || {})].filter(Boolean).sort()[0] || today(); }
function someOn(k) { const pl = (S.prnLog || {})[k] || {}; return Object.entries(pl).flatMap(([id, ts]) => ts.map(mm => ({ id, mm, n: cnt(k, id, mm), m: S.meds.find(x => x.id === id) }))).filter(x => x.m).sort((a, b) => a.mm - b.mm); }
// The calendar: one month at a time, a dot per med each day (filled = taken, hollow = missed), tap a day for details.
const DOTC = ['#1f7a45', '#2f6fd6', '#c2410c', '#8b3fc7', '#0f8c8c', '#b8860b', '#c0306a', '#5b6b61'];
const medColor = id => { const i = S.meds.findIndex(m => m.id === id); return DOTC[(i < 0 ? 0 : i) % DOTC.length]; };
let calY = null, calM = null;
function dayMeds(k) {
  const ds = dosesFor(k), lg = S.log[k] || {}, by = new Map();
  for (const x of ds) { const e = by.get(x.m.id) || { m: x.m, n: 0, k: 0 }; e.n++; if (lg[x.key] != null) e.k++; by.set(x.m.id, e); }
  for (const x of someOn(k)) { const e = by.get(x.id) || { m: x.m, n: 0, k: 0, some: 0 }; e.some = (e.some || 0) + x.n; by.set(x.id, e); }
  return [...by.values()];
}
function renderDays() {
  const el = $('#g-cal'); if (!el) return;
  const t = today(), first = firstDay(), now = parseKey(t);
  if (calY == null) { calY = now.getFullYear(); calM = now.getMonth(); }
  const start = new Date(calY, calM, 1), days = new Date(calY, calM + 1, 0).getDate();
  const firstK = dkey(start), lastK = dkey(new Date(calY, calM, days));
  const canPrev = firstK > first, canNext = lastK < t;
  let cells = '';
  for (let i = 0; i < start.getDay(); i++) cells += '<span class="cd pad" aria-hidden="true"></span>';
  for (let d = 1; d <= days; d++) {
    const k = dkey(new Date(calY, calM, d));
    if (k > t || k < first) { cells += `<span class="cd off" aria-hidden="true"><b>${d}</b></span>`; continue; }
    const ms = dayMeds(k), sched = ms.filter(e => e.n), all = sched.length && sched.every(e => e.k === e.n), r = S.days[k] && S.days[k].r;
    const cls = k === t ? 'now' : !sched.length ? '' : all ? 'ok' : r === 'f' ? 'frz' : 'miss';
    const dots = ms.slice(0, 6).map(e => { const on = e.n ? e.k === e.n : true, part = e.n && e.k > 0 && e.k < e.n; return `<i class="${on ? 'on' : part ? 'part' : ''}${e.n ? '' : ' some'}" style="--c:${medColor(e.m.id)}"></i>`; }).join('');
    const say = ms.map(e => e.n ? `${e.m.name} ${e.k === e.n ? 'taken' : e.k ? e.k + ' of ' + e.n + ' taken' : 'missed'}` : `${e.m.name} ×${e.some}`).join(', ');
    cells += `<button class="cd ${cls}" data-day="${k}" aria-label="${esc(longDay(k) + (say ? ': ' + say : ': nothing scheduled'))}"><b>${d}</b><span class="dots">${dots}</span></button>`;
  }
  const used = S.meds.filter(m => Object.keys(S.log).some(k => k >= firstK && k <= lastK && Object.keys(S.log[k]).some(x => x.startsWith(m.id + '-'))) || dosesFor(t).some(x => x.m.id === m.id) || Object.keys(S.prnLog || {}).some(k => k >= firstK && k <= lastK && (S.prnLog[k][m.id] || []).length));
  el.innerHTML = `<div class="cal-h"><button class="barbtn calnav" type="button" data-cal="-1" aria-label="Previous month"${canPrev ? '' : ' disabled'}>‹</button><b id="cal-t">${start.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</b><button class="barbtn calnav" type="button" data-cal="1" aria-label="Next month"${canNext ? '' : ' disabled'}>›</button></div>
    <div class="cal-w" aria-hidden="true">${['S', 'M', 'T', 'W', 'T', 'F', 'S'].map(x => `<span>${x}</span>`).join('')}</div>
    <div class="cal-g" role="group" aria-labelledby="cal-t">${cells}</div>
    ${used.length ? `<div class="cal-k">${used.map(m => `<span><i style="--c:${medColor(m.id)}"></i>${esc(m.name)}</span>`).join('')}</div>` : ''}`;
}
$('#g-cal').addEventListener('click', e => {
  const n = e.target.closest('[data-cal]'); if (n) { calM += +n.dataset.cal; if (calM < 0) { calM = 11; calY--; } if (calM > 11) { calM = 0; calY++; } renderDays(); $(`[data-cal="${n.dataset.cal}"]`)?.focus(); return; }
  const b = e.target.closest('[data-day]'); if (b) openDay(b.dataset.day);
});
const hhmm = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
function openDay(k, note) {
  const el = $('#rep'), t = today(), ds = dosesFor(k), lg = S.log[k] || {}, so = someOn(k), prn = S.meds.filter(m => m.prn);
  const doses = ds.map(x => { const tk = lg[x.key]; return `<li><div><b>${esc(x.m.name)} ${esc(x.dose)}</b><span>${x.e > x.s ? fmt(x.s) + '–' + fmt(x.e) : fmt(x.t)}</span></div><div class="dctl">${tk != null
    ? `<label class="sr" for="dt-${esc(x.key)}">Time taken, ${esc(x.m.name)}</label><input type="time" id="dt-${esc(x.key)}" data-dt="${esc(x.key)}" value="${hhmm(tk)}"><button class="btn ghost small" type="button" data-dun="${esc(x.key)}" aria-label="Not taken: ${esc(x.m.name)}">Undo</button>`
    : `<button class="btn small" type="button" data-dtake="${esc(x.key)}" data-t="${x.t}" aria-label="Taken: ${esc(x.m.name)}">Taken</button>`}</div></li>`; }).join('');
  const some = so.map(x => `<li><div><b>${esc(x.m.name)} ${esc(x.m.dose)}</b><span>${x.n > 1 ? x.n + ' taken' : '1 taken'}</span></div><div class="dctl"><span>${fmt(x.mm)}</span><button class="btn ghost small" type="button" data-drm="${esc(x.id)}" data-mm="${x.mm}" aria-label="Remove ${esc(x.m.name)} at ${fmt(x.mm)}">Remove</button></div></li>`).join('');
  const add = prn.length ? `<div class="dadd"><div><label for="dmed">Med</label><select id="dmed">${prn.map(m => `<option value="${esc(m.id)}">${esc(m.name)} ${esc(m.dose)}</option>`).join('')}</select></div><div class="row"><div><label for="dtime">Time</label><input type="time" id="dtime" value="12:00"></div><div><label for="dn">How many</label><select id="dn">${[1, 2, 3, 4, 5, 6].map(n => `<option>${n}</option>`).join('')}</select></div></div><button class="btn small" type="button" data-dadd>Add</button></div>` : '';
  el.innerHTML = `${sheetBar('id="rep-x"')}<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="rep-t"><p class="rep-k">Day by day</p><h2 id="rep-t">${esc(k === t ? 'Today' : longDay(k))}</h2>
    <p class="muted">${k === t ? 'Tap Taken for anything you took today.' : 'Forgot to tap Taken? Mark it here with the time you took it. Your streak and garden update to match.'}</p>
    ${note ? `<p class="dnote" role="status">${esc(note)}</p>` : ''}
    ${ds.length ? `<h3 class="fday">Scheduled</h3><ul class="flist dlist">${doses}</ul>` : ''}
    ${so.length || prn.length ? `<h3 class="fday">Sometimes I take</h3>${so.length ? `<ul class="flist dlist">${some}</ul>` : '<p class="muted">None logged this day.</p>'}${add}` : ''}</div>`;
  const first = !el.hidden ? null : true;
  el.hidden = false; document.body.classList.add('noscroll'); if (first) { el.scrollTop = 0; $('#rep-x').focus(); }
  const close = () => { el.hidden = true; el.innerHTML = ''; el.onclick = el.onchange = null; document.body.classList.remove('noscroll'); render(); };
  $('#rep-x').onclick = close; el.onkeydown = e => { if (e.key === 'Escape') close(); };
  const done = (msg, focus) => {
    if (k <= (S.lastEval || '')) resettle(k);
    save(); openDay(k, msg + (k <= (S.lastEval || '') ? ` Streak: ${S.streak} day${S.streak === 1 ? '' : 's'}.` : ''));
    const f = focus && el.querySelector(focus); if (f) f.focus();
  };
  el.onclick = e => {
    const tk = e.target.closest('[data-dtake]'), un = e.target.closest('[data-dun]'), rm = e.target.closest('[data-drm]'), ad = e.target.closest('[data-dadd]');
    if (tk) { (S.log[k] = S.log[k] || {})[tk.dataset.dtake] = +tk.dataset.t; done('Marked taken.', `[data-dt="${CSS.escape(tk.dataset.dtake)}"]`); }
    else if (un) { delete (S.log[k] || {})[un.dataset.dun]; if (S.log[k] && !Object.keys(S.log[k]).length) delete S.log[k]; done('Marked not taken.', `[data-dtake="${CSS.escape(un.dataset.dun)}"]`); }
    else if (rm) { const id = rm.dataset.drm, mm = +rm.dataset.mm, a = S.prnLog[k][id]; a.splice(a.indexOf(mm), 1); setCnt(k, id, mm, 1); if (!a.length) delete S.prnLog[k][id]; done('Removed.'); }
    else if (ad) {
      const id = $('#dmed').value, mm = toM($('#dtime').value || '12:00'), n = +$('#dn').value;
      S.prnLog = S.prnLog || {}; const a = ((S.prnLog[k] = S.prnLog[k] || {})[id] = S.prnLog[k][id] || []);
      if (a.includes(mm)) setCnt(k, id, mm, cnt(k, id, mm) + n); else { a.push(mm); a.sort((x, y) => x - y); setCnt(k, id, mm, n); }
      done('Added.');
    }
  };
  el.onchange = e => { const i = e.target.closest('[data-dt]'); if (i && i.value) { S.log[k][i.dataset.dt] = toM(i.value); done('Time saved.', `[data-dt="${CSS.escape(i.dataset.dt)}"]`); } };
}
// Same med: the same drug name (first word, so "Fluoxetine HCl" = "fluoxetine"), or the same active ingredients on the FDA label.
const drugKey = n => String(n || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').trim().split(/\s+/)[0] || '';
const subsKey = l => l && Array.isArray(l.subs) && l.subs.length ? l.subs.map(x => String(x).toLowerCase()).sort().join('+') : '';
function sameMed(p) {
  if (!p || !p.name) return null;
  const k = drugKey(p.name), sk = subsKey(p.label);
  return S.meds.find(m => (k && drugKey(m.name) === k) || (sk && subsKey(m.label) === sk)) || null;
}
let editing = null, formLabel = null, formSupply = null;
function openForm(id, prefill) {
  editing = id;
  const m = S.meds.find(x => x.id === id) || Object.assign({ name: '', dose: '', note: '', vary: true, w: [{ s: '08:00', e: '10:00' }] }, prefill || {});
  formLabel = prefill && prefill.label ? prefill.label : null;
  const c0 = m.supply ? (m.supply.at ? supplyOf(m) : { left: m.supply.n, refills: m.supply.refills, qty: m.supply.qty }) : null;
  const sv = { left: c0 ? c0.left : '', per: m.supply?.per || 1, refills: c0?.refills ?? '', qty: c0?.qty ?? '' };
  let dupeRead = [];
  if (prefill && prefill.dupe) {
    // Keep what you set up; take only what the scan adds: a dose if there was none, refills and fill size from the label.
    const ps = prefill.supply || {};
    if (!m.dose && prefill.dose) dupeRead.push('fd');
    if (ps.refills != null) { sv.refills = ps.refills; dupeRead.push('fr'); }
    if (ps.qty) { sv.qty = ps.qty; dupeRead.push('ff'); }
  }
  formSupply = c0;
  const sc = { from: (m.sch && m.sch.from) || today(), days: (m.sch && m.sch.days) || [1, 3, 5], steps: (m.sch && m.sch.steps) || [{ dose: '', days: 7, n: '' }, { dose: '', days: 7, n: '' }] };
  const f = $('#form'); f.hidden = false; document.body.classList.add('noscroll');
  const rows = (n, vary) => Array.from({ length: n }, (_, i) => {
    const w = m.w[i] || { s: ['08:00', '13:00', '20:00'][i], e: ['10:00', '15:00', '22:00'][i] };
    return `<div class="row"><div><label for="ws${i}">Dose ${i + 1} ${vary ? 'earliest' : 'time'}</label><input type="time" id="ws${i}" value="${esc(w.s)}"></div>${vary ? `<div><label for="we${i}">Latest</label><input type="time" id="we${i}" value="${esc(w.e)}"></div>` : ''}</div>`;
  }).join('');
  f.innerHTML = `<div class="topbar formbar"><button class="barbtn" type="button" id="fcancel">${'<svg width="10" height="16" viewBox="0 0 10 16" aria-hidden="true"><path d="M8 2L2 8l6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>'}<span>Cancel</span></button><b id="ftitle">${S.meds.some(x => x.id === id) ? 'Edit med' : 'New med'}</b><button class="barbtn save" type="submit">Save</button></div>
  <div class="fbody">
  ${formLabel ? '<p class="attached">FDA label info found. It will be saved with this med (tap About after saving).</p>' : ''}
  ${prefill && prefill.dupe ? `<p class="readnote dupe">${esc(m.name)} is already in your meds, so the scan updates it instead of adding a second one.${dupeRead.length ? ' Check the highlighted details against the bottle.' : ''}</p>` : ''}
  ${prefill && !prefill.dupe && (prefill.read?.length || prefill.unsure) ? `<p class="readnote">⚠︎ Some details were read from your label's photo. Check the highlighted ones against the bottle.</p>` : ''}
  <label for="fn">Name</label><input id="fn" value="${esc(m.name)}" autocomplete="off" required>
  <div class="row"><div><label for="fd">Dose</label><input id="fd" value="${esc(m.dose || (dupeRead.includes('fd') ? prefill.dose : ''))}" placeholder="${prefill && prefill.unsure ? 'Check your label' : '50 mg'}" autocomplete="off">${prefill && prefill.unsure && (!prefill.dupe || !m.dose) ? `<p class="fhint">We read "${esc(prefill.unsure)}", but ${esc(m.name)} doesn't come in that strength. ${m.dose ? 'It most likely says ' + esc(m.dose) + ': check the label.' : 'Type it from the label.'}</p>` : ''}</div><div><label for="fx">Note</label><input id="fx" value="${esc(m.note)}" placeholder="With food" autocomplete="off"></div></div>
  <label for="fsch">Schedule</label><select id="fsch"><option value="0">Every day</option><option value="alt">Every other day</option><option value="week">Certain days of the week</option><option value="taper">Tapering dose</option><option value="1">Only sometimes, no reminders</option></select>
  <div id="fx-alt" class="fextra"><label for="fstart">First dose day</label><input type="date" id="fstart" value="${esc(sc.from)}"><p class="muted">Then every second day after it.</p></div>
  <div id="fx-week" class="fextra"><span class="lbl" id="fdaysl">On these days</span><div class="days" role="group" aria-labelledby="fdaysl">${DAYN.map((d, i) => `<label class="day"><input type="checkbox" value="${i}"${sc.days.includes(i) ? ' checked' : ''}><span>${d}</span></label>`).join('')}</div></div>
  <div id="fx-taper" class="fextra"><label for="fstart2">Start</label><input type="date" id="fstart2" value="${esc(sc.from)}"><p class="muted">Each step: the dose, how many days, and pills per dose (if it changes). Reminders stop after the last step.</p><div id="fsteps"></div><button class="btn ghost small" type="button" id="faddstep">Add a step</button></div>
  <p class="muted fprn" id="fprn">For things like a pain reliever you take now and then. It won't remind you or count toward your streak, and it's still checked against your other meds.</p>
  <div id="fsched"><label for="fv">Reminder time</label><select id="fv"><option value="1">Varies within a window</option><option value="0">Same time every day</option></select>
  <label for="fk">Doses per day</label><select id="fk"><option>1</option><option>2</option><option>3</option></select>
  <div id="fw"></div></div>
  <h3 class="fsec">Supply <span class="muted">(optional)</span></h3>
  <div class="row"><div><label for="fq">Pills left</label><input id="fq" type="number" inputmode="numeric" min="0" max="9999" value="${sv.left}" placeholder="e.g. 30"></div><div><label for="fp">Per dose</label><input id="fp" type="number" inputmode="numeric" min="1" max="20" value="${sv.per}"></div></div>
  <div class="row"><div><label for="fr">Refills left</label><input id="fr" type="number" inputmode="numeric" min="0" max="99" value="${sv.refills}" placeholder="Not sure"></div><div><label for="ff">Pills per fill</label><input id="ff" type="number" inputmode="numeric" min="1" max="9999" value="${sv.qty}" placeholder="e.g. 30"></div></div>
  <p class="muted">Counts down each time you tap Taken. Today reminds you about a week before you run out.</p>
  ${S.meds.some(x => x.id === id) ? '<div class="acts"><button class="btn danger" type="button" id="fdel">Delete this med</button></div>' : ''}</div>`;
  $('#fv').value = m.vary ? '1' : '0'; $('#fk').value = String(Math.max(1, m.w.length));
  $('#fsch').value = m.prn ? '1' : m.sch ? m.sch.t : '0';
  const sched = () => { const v = $('#fsch').value, p = v === '1'; $('#fsched').hidden = p; $('#fprn').hidden = !p; for (const t of ['alt', 'week', 'taper']) $('#fx-' + t).hidden = v !== t; };
  steps = sc.steps.map(x => ({ ...x })); drawSteps();
  $('#faddstep').onclick = () => { readSteps(); const l = steps[steps.length - 1]; steps.push({ dose: '', days: l ? l.days : 7, n: '' }); drawSteps(); $('#fsd' + (steps.length - 1)).focus(); };
  sched(); $('#fsch').onchange = sched;
  const redraw = () => { $('#fw').innerHTML = rows(+$('#fk').value, $('#fv').value === '1'); };
  redraw();
  $('#fk').onchange = redraw; $('#fv').onchange = redraw;
  $('#fcancel').onclick = closeForm;
  f.onkeydown = e => { if (e.key === 'Escape') closeForm(); };
  if ($('#fdel')) $('#fdel').onclick = () => {
    const b = $('#fdel');
    if (b.dataset.sure) { S.meds = S.meds.filter(x => x.id !== id); S.medsAt = Date.now(); closeForm(); save(); renderMeds(); toast('Med deleted.'); }
    else { b.dataset.sure = '1'; b.textContent = 'Tap again to delete'; }
  };
  for (const id of (prefill && (prefill.dupe ? dupeRead : prefill.read)) || []) { const i = $('#' + id); if (i) { i.classList.add('fromlabel'); i.addEventListener('input', () => i.classList.remove('fromlabel'), { once: true }); } }
  if (prefill && prefill.unsure && (!prefill.dupe || !m.dose)) $('#fd').classList.add('fromlabel');
  f.scrollTop = 0;
  if (!id && !prefill) $('#fn').focus(); // only for a brand-new med typed by hand
}
// Taper steps in the form
let steps = [];
function drawSteps() {
  $('#fsteps').innerHTML = steps.map((x, i) => `<div class="step"><span class="stepn">${i + 1}</span><div><label for="fsd${i}">Dose</label><input id="fsd${i}" value="${esc(x.dose)}" placeholder="${['40 mg', '30 mg', '20 mg', '10 mg'][i] || '5 mg'}" autocomplete="off"></div><div><label for="fsn${i}">Days</label><input id="fsn${i}" type="number" inputmode="numeric" min="1" max="365" value="${esc(x.days)}"></div><div><label for="fsp${i}">Pills</label><input id="fsp${i}" type="number" inputmode="numeric" min="1" max="20" value="${esc(x.n ?? '')}" placeholder="–"></div>${steps.length > 1 ? `<button class="barbtn stepx" type="button" data-rmstep="${i}" aria-label="Remove step ${i + 1}">✕</button>` : '<span></span>'}</div>`).join('');
  for (const b of $('#fsteps').querySelectorAll('[data-rmstep]')) b.onclick = () => { readSteps(); steps.splice(+b.dataset.rmstep, 1); drawSteps(); };
}
function readSteps() { steps = steps.map((_, i) => ({ dose: $('#fsd' + i).value.trim(), days: Math.max(1, Math.min(365, Math.round(+$('#fsn' + i).value || 1))), n: +$('#fsp' + i).value > 0 ? Math.round(+$('#fsp' + i).value) : null })); }
function closeForm() { $('#form').hidden = true; document.body.classList.remove('noscroll'); }
$('#form').addEventListener('submit', e => {
  e.preventDefault();
  const kind = $('#fsch').value, prn = kind === '1';
  let sch = null;
  if (kind === 'alt') sch = { t: 'alt', from: $('#fstart').value || today() };
  if (kind === 'week') { const days = [...document.querySelectorAll('#fx-week input:checked')].map(i => +i.value); if (!days.length) { toast('Pick at least one day.'); return; } sch = { t: 'week', days }; }
  if (kind === 'taper') { readSteps(); const st = steps.filter(x => x.dose || x.n); if (!st.length) { toast('Add the dose for at least one step.'); $('#fsd0').focus(); return; } sch = { t: 'taper', from: $('#fstart2').value || today(), steps: st }; }
  const n = prn ? 0 : +$('#fk').value, vary = $('#fv').value === '1', w = [];
  for (let i = 0; i < n; i++) {
    const s = $('#ws' + i).value || '08:00';
    let en = vary ? ($('#we' + i).value || s) : s;
    if (toM(en) < toM(s)) en = s;
    w.push({ s, e: en });
  }
  const old = S.meds.find(x => x.id === editing);
  const m = { id: editing || 'm' + Date.now().toString(36), name: $('#fn').value.trim() || 'Medication', dose: $('#fd').value.trim(), note: $('#fx').value.trim(), vary, w, added: old ? old.added : today() };
  if (prn) m.prn = true;
  if (sch) m.sch = sch;
  const num = id => { const v = $(id).value.trim(); return v === '' || isNaN(+v) ? null : Math.max(0, Math.round(+v)); };
  const q = num('#fq');
  if (q != null) {
    const per = Math.max(1, num('#fp') || 1), same = old && old.supply && formSupply && formSupply.left === q && (old.supply.per || 1) === per;
    m.supply = same ? Object.assign({}, old.supply) : { n: q, at: countFrom(), per };
    m.supply.refills = num('#fr'); m.supply.qty = num('#ff');
  }
  const label = formLabel || (old && old.label);
  if (label) m.label = label;
  const i = S.meds.findIndex(x => x.id === m.id);
  if (i >= 0) S.meds[i] = m; else S.meds.push(m);
  S.medsAt = Date.now();
  closeForm(); save(); renderMeds(); toast('Saved.');
});

// ---- Settings ----
function renderSettings() {
  if (window.DDSync) window.DDSync.render();
  $('#follow').value = String(S.follow);
  $('#ver').textContent = 'v' + VERSION;
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  $('#install').hidden = !!standalone;
}
$('#follow').onchange = e => { S.follow = +e.target.value; save(); };
// (Reminders panel: remind.js.)
$('#export').onclick = () => {
  const blob = new Blob([JSON.stringify(S, null, 2)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'daily-dose-backup-' + today() + '.json';
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
};
$('#import').onchange = async e => {
  const file = e.target.files[0]; if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!data || !Array.isArray(data.meds) || typeof data.log !== 'object') throw new Error('bad');
    S = Object.assign(FRESH(), data); S.medsAt = Date.now(); rollover(); save(); route(); toast('Backup restored.');
  } catch (err) { toast('That file isn\'t a Daily Dose backup.'); }
  e.target.value = '';
};
$('#wipe').onclick = e => {
  const b = e.currentTarget;
  if (b.dataset.sure) { S = FRESH(); S.medsAt = Date.now(); rollover(); save(); delete b.dataset.sure; b.textContent = 'Erase all meds and history'; route(); toast('Everything erased.'); }
  else { b.dataset.sure = '1'; b.textContent = 'Tap again to erase all'; setTimeout(() => { delete b.dataset.sure; b.textContent = 'Erase all meds and history'; }, 5000); }
};

// ---- shared ----
function celebrate(n, t, p) { $('#celN').textContent = n; $('#celT').textContent = t; $('#celP').textContent = p; $('#cel').classList.add('on'); $('#celX').focus(); }
const closeCel = () => $('#cel').classList.remove('on');
$('#celX').onclick = closeCel; $('#celClose').onclick = closeCel;
$('#cel').addEventListener('click', e => { if (e.target.id === 'cel') closeCel(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeCel(); });
let toastT;
function toast(msg) {
  let el = $('.toast'); if (!el) { el = document.createElement('div'); el.className = 'toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
  el.textContent = msg; el.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { el.hidden = true; }, 2200);
}
$('#plan').addEventListener('click', e => { const b = e.target.closest('[data-k]'); if (b) takeToggle(b.dataset.k); });
$('#meds').addEventListener('click', e => {
  const b = e.target.closest('[data-e]'); if (b) return openForm(b.dataset.e);
  const c = e.target.closest('[data-cnt]'); if (c) return setTook(c.dataset.cnt, +c.dataset.n);
  const tk = e.target.closest('[data-took]'), un = e.target.closest('[data-untook]');
  if (tk || un) return took((tk || un).dataset.took || un.dataset.untook, !!un);
  const i = e.target.closest('[data-info]') || e.target.closest('.med[data-id]'); // tapping a med shows its info
  if (i && window.DDScan) DDScan.about(i.dataset.info || i.dataset.id);
});
// Hide the tab bar while typing, so it doesn't ride up on the keyboard.
let typingT = 0;
// Only fields that bring up the keyboard: dropdowns and time pickers open a picker, and the tab bar stays.
const isTyping = el => el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !/^(checkbox|radio|button|submit|file|range|color|time|date)$/.test(el.type)));
document.addEventListener('focusin', e => { if (isTyping(e.target)) { clearTimeout(typingT); document.body.classList.add('typing'); } });
document.addEventListener('focusout', () => { clearTimeout(typingT); typingT = setTimeout(() => { if (!isTyping(document.activeElement)) document.body.classList.remove('typing'); }, 250); });
$('#scanbtn').onclick = () => window.DDScan && DDScan.open();
$('#checkbtn').onclick = () => window.DDScan && DDScan.check();
$('#add').onclick = () => openForm(null);

// On an iPhone Home Screen app, every change to the URL's #hash makes iOS forget the camera permission,
// so it asks again each time the camera opens. There, switch screens without touching the URL.
const STANDALONE = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const VIEWS = ['today', 'garden', 'meds', 'settings'];
let here = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'today';
function go(v) {
  if (!STANDALONE) { if (location.hash !== '#' + v) location.hash = '#' + v; else route(); return; }
  here = v; route();
}
document.addEventListener('click', e => {
  const a = STANDALONE && e.target.closest('a[href^="#"]'), v = a && a.getAttribute('href').slice(1);
  if (VIEWS.includes(v)) { e.preventDefault(); go(v); }
});
function route() {
  if (!STANDALONE) here = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'today';
  const v = here;
  for (const s of document.querySelectorAll('.view')) s.hidden = s.id !== 'v-' + v;
  for (const a of document.querySelectorAll('.tab')) { if (a.dataset.v === v) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); }
  render(v);
  if (v === 'today') growPlant(S.streak + (isDone(today()) ? 1 : 0));
  if (v === 'garden' && window.DDGarden) DDGarden.grow();
  window.scrollTo(0, 0); $('#v-' + v).scrollTop = 0;
}
const curView = () => ['today', 'garden', 'meds', 'settings'].find(v => !$('#v-' + v).hidden) || 'today';
function render(v = curView()) { if (v === 'today') renderToday(); else if (v === 'garden') { if (window.DDGarden) DDGarden.render(); renderDays(); } else if (v === 'meds') renderMeds(); else renderSettings(); }
window.addEventListener('hashchange', route);

// Re-check when the app comes back to the front (it may be a new day).
let lastDay = today();
function refresh() { if (!S) return; if (today() !== lastDay) { lastDay = today(); rollover(); save(); if (window.DDGarden) DDGarden.checkReports(); } if (!$('#v-today').hidden) renderToday(); }
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
setInterval(refresh, 60000);

// Used by account.js for sync.
window.DD = {
  get: () => JSON.parse(JSON.stringify(S)),
  replace(next) { S = Object.assign(FRESH(), next); rollover(); persist(); render(); },
  toast: m => toast(m),
  today: () => today(),
  doneToday: () => isDone(today()),
  show: v => go(v),
  view: () => curView(),
  update(fn) { fn(S); save(); },
  // What a caregiver sees: the last 14 days of scheduled doses and whether each was taken, plus "Sometimes I take" doses.
  // Nothing else (no notes, supply, labels or garden).
  snapshot() {
    const t = today(), days = [];
    for (let i = 0; i < 14; i++) {
      const k = addDays(t, -i), lg = S.log[k] || {}, pl = (S.prnLog || {})[k] || {};
      days.push({ d: k,
        doses: dosesFor(k).map(x => ({ n: x.m.name, d: x.dose, s: x.s, e: x.e, t: x.t, k: lg[x.key] ?? null })),
        some: S.meds.filter(m => m.prn && (pl[m.id] || []).length).map(m => ({ n: m.name, d: m.dose, k: pl[m.id], c: pl[m.id].map(mm => cnt(k, m.id, mm)) })) });
    }
    return { v: 1, at: Date.now(), atM: nowM(), streak: S.streak + (isDone(t) ? 1 : 0), days };
  },
  _test: { lastTook: id => lastTook(id), onDay: (m, k) => onDay(m, k), schedText: (m, k) => schedText(m, k), dosesFor: k => dosesFor(k).map(x => ({ key: x.key, dose: x.dose })), supplyOf: id => supplyOf(S.meds.find(m => m.id === id)), addDays, today },
  // A scanned or checked med you already have opens that med (updated with what the scan found) instead of adding a second one.
  openMedForm(prefill) { if (curView() !== 'meds') go('meds'); const same = sameMed(prefill); setTimeout(() => same ? openForm(same.id, Object.assign({}, prefill, { dupe: true })) : openForm(null, prefill), 60); },
  remindPlan: d => remindPlan(d),
  alertPlan: d => alertPlan(d),
  showDose: keys => showDose(keys),
  setLabel(id, label) { const m = S.meds.find(x => x.id === id); if (!m) return; m.label = label; S.medsAt = Date.now(); save(); if (curView() === 'meds') renderMeds(); },
};

(async () => {
  await load(); rollover(); persist(); route();
  window.DD_READY = true; document.dispatchEvent(new Event('dd-ready'));
  const q = new URLSearchParams(location.search).get('dose');
  if (q) { history.replaceState(null, '', location.pathname + location.hash); showDose(q.split(',')); }
  setTimeout(() => document.body.classList.remove('booting'), 4000); // safety net if account.js fails
})();
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  const hadSW = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
    // Home Screen apps stay open for days: look for an update each time the app comes back to the front.
    document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
  }).catch(() => {});
  navigator.serviceWorker.addEventListener('message', e => { if (e.data && Array.isArray(e.data.dose) && S) showDose(e.data.dose); });
  // A new version took over: reload into it, unless you're in the middle of something.
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadSW || reloaded) return;
    const busy = () => document.querySelector('#rep:not([hidden]), #form:not([hidden]), .dlg') || document.body.classList.contains('typing');
    const go = () => { if (!reloaded && !busy()) { reloaded = true; location.reload(); } };
    go(); if (!reloaded) document.addEventListener('visibilitychange', () => { if (document.hidden) go(); });
  });
}
}
