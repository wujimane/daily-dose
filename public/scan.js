'use strict';
// Scan a medication: photo of a barcode (UPC / NDC / GS1 DataMatrix) or of the label text, then look it up in
// the FDA's public database (openFDA). Photos never leave the phone. Lookups send only a barcode number or drug name,
// straight from the phone to api.fda.gov, never through Daily Dose's server.
{
const FDA = 'https://api.fda.gov/drug';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const abs = p => new URL(p, location.href).href;
const SECTIONS = [
  ['boxed_warning', 'Boxed warning'], ['indications_and_usage', 'What it\'s for'], ['purpose', 'Purpose'],
  ['dosage_and_administration', 'How to take it'], ['directions', 'Directions'],
  ['contraindications', 'Do not take if'], ['do_not_use', 'Do not use'],
  ['warnings_and_cautions', 'Warnings and precautions'], ['warnings', 'Warnings'], ['ask_doctor', 'Ask a doctor before use if'],
  ['ask_doctor_or_pharmacist', 'Ask a doctor or pharmacist before use if'], ['when_using', 'When using this product'],
  ['stop_use', 'Stop use and ask a doctor if'], ['drug_interactions', 'Interactions'], ['adverse_reactions', 'Side effects'],
  ['pregnancy_or_breast_feeding', 'Pregnancy or breastfeeding'], ['information_for_patients', 'Information for patients'],
  ['storage_and_handling', 'Storage'], ['keep_out_of_reach_of_children', 'Keep out of reach of children'],
];
const CAP = 2500; // characters kept per section; the full label is a link away on DailyMed

// ---- helpers ----
const loaded = {};
const loadScript = src => loaded[src] ??= new Promise((res, rej) => {
  const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => { delete loaded[src]; rej(new Error('Couldn\'t load the scanner. Check your connection.')); };
  document.head.appendChild(s);
});
const title = s => String(s || '').toLowerCase().replace(/\b([a-z])/g, c => c.toUpperCase()).replace(/\b(Mg|Mcg|Ml|Iu|Hcl|Er|Xr|Sr|Dr|Odt)\b/g, w => ({ Mg: 'mg', Mcg: 'mcg', Ml: 'mL', Iu: 'IU', Hcl: 'HCl' }[w] || w.toUpperCase()));
function clean(arr, heading) {
  let t = (Array.isArray(arr) ? arr.join('\n') : String(arr || '')).replace(/\s+/g, ' ').trim();
  t = t.replace(new RegExp('^(' + heading.replace(/[^a-z ]/gi, '').split(' ')[0] + '\\S*\\s*)', 'i'), '').replace(/^[\d.\s]*[A-Z][A-Z &,/-]{3,}[:.]?\s+(?=[A-Z])/, '').trim();
  return t.length > CAP ? t.slice(0, CAP).replace(/\s+\S*$/, '') + '…' : t;
}
async function fda(path) {
  let r;
  try { r = await fetch(FDA + path); } catch (e) { throw new Error('Couldn\'t reach the FDA database. Check your connection.'); }
  if (r.status === 404) return [];
  if (!r.ok) throw new Error('The FDA database didn\'t answer. Try again in a moment.');
  return (await r.json()).results || [];
}
const q = s => encodeURIComponent(s);
const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

// Keep a trimmed copy of the label on the med, so it's readable offline.
function labelFrom(r) {
  const o = r.openfda || {};
  const sections = SECTIONS.map(([k, t]) => r[k] ? [t, clean(r[k], t)] : null).filter(x => x && x[1]);
  return { at: today(), checked: today(), ver: String(r.version || '') + '/' + String(r.effective_time || ''), eff: fmtEff(r.effective_time), setId: r.set_id || o.spl_set_id?.[0] || '', brand: o.brand_name?.[0] || '', generic: o.generic_name?.[0] || '', maker: o.manufacturer_name?.[0] || '', sections };
}
const fmtEff = v => /^\d{8}$/.test(v || '') ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` : '';
const strengthOf = p => (p.active_ingredients || []).map(a => String(a.strength || '').replace(/\/1$|\/1 /g, ' ').replace(/\s+/g, ' ').trim().toLowerCase()).filter(Boolean).join(' / ');

// ---- barcode → NDC ----
function ndcFrom(text) {
  const raw = String(text || ''), d = raw.replace(/\D/g, '');
  const gs1 = /(?:^|\D|\x1d)01(\d{14})/.exec(raw) || (d.length >= 16 && d.startsWith('01') ? [0, d.slice(2, 16)] : null);
  if (gs1 && gs1[1].startsWith('003')) return gs1[1].slice(3, 13);
  if (d.length === 14 && d.startsWith('003')) return d.slice(3, 13);
  if (d.length === 12 && d[0] === '3') return d.slice(1, 11);
  if (d.length === 13 && d.startsWith('03')) return d.slice(2, 12);
  if (d.length === 10 || d.length === 11) return d;
  return null;
}
function productNdcs(ndc) {
  if (ndc.length === 11) return [ndc.slice(0, 5) + '-' + ndc.slice(5, 9), ndc.slice(1, 5) + '-' + ndc.slice(5, 9), ndc.slice(0, 5) + '-' + ndc.slice(6, 9)];
  return [ndc.slice(0, 4) + '-' + ndc.slice(4, 8), ndc.slice(0, 5) + '-' + ndc.slice(5, 8), ndc.slice(0, 5) + '-' + ndc.slice(5, 9)];
}
async function byNdc(ndc) {
  const found = await fda(`/ndc.json?search=${q(productNdcs(ndc).map(c => `product_ndc:"${c}"`).join(' OR '))}&limit=5`);
  return Promise.all(found.filter(p => !/BULK/i.test(p.product_type || '')).map(async p => {
    const lab = (await fda(`/label.json?search=${q(`openfda.product_ndc:"${p.product_ndc}"`)}&limit=1`).catch(() => []))[0];
    return { name: title(p.brand_name || p.generic_name), generic: title(p.generic_name), dose: strengthOf(p), form: title(p.dosage_form), maker: p.labeler_name || '', label: lab ? labelFrom(lab) : null };
  }));
}

// ---- name → label ----
async function byNames(words, text = '') {
  const uniq = [...new Set(words.map(w => w.toLowerCase().replace(/[^a-z0-9 -]/g, '').trim()).filter(w => w.length >= 3))].slice(0, 10);
  if (!uniq.length) return [];
  const query = uniq.map(w => `openfda.brand_name:"${w}" OR openfda.generic_name:"${w}"`).join(' OR ');
  const res = await fda(`/label.json?search=${q(`(${query}) AND _exists_:openfda.product_type`)}&limit=25`);
  const seen = new Set(), out = [], low = text.toLowerCase();
  for (const r of res) {
    const o = r.openfda || {};
    if (/BULK/i.test(o.product_type?.[0] || '')) continue;
    const name = title(o.brand_name?.[0] || o.generic_name?.[0]), key = (name + '|' + (o.generic_name?.[0] || '')).toLowerCase();
    if (!name || seen.has(key)) continue; seen.add(key);
    const hit = uniq.findIndex(w => (o.brand_name?.[0] || '').toLowerCase().includes(w) || (o.generic_name?.[0] || '').toLowerCase().includes(w));
    out.push({ name, generic: title(o.generic_name?.[0]), dose: '', form: title(o.dosage_form?.[0] || ''), maker: o.manufacturer_name?.[0] || '', label: labelFrom(r), score: (hit < 0 ? 99 : hit) - (low && low.includes(name.toLowerCase()) ? 50 : 0) + (/,| and /i.test(o.generic_name?.[0] || '') ? 0.5 : 0) });
  }
  return out.sort((a, b) => a.score - b.score).slice(0, 6);
}

// ---- photo ----
async function shrink(file, max = 1600) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode();
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c;
  } finally { URL.revokeObjectURL(url); }
}
async function readBarcode(canvas) {
  await loadScript(abs('vendor/zxing.min.js'));
  const Z = window.ZXing, hints = new Map();
  hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.UPC_A, Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.DATA_MATRIX, Z.BarcodeFormat.CODE_128]);
  hints.set(Z.DecodeHintType.TRY_HARDER, true);
  const reader = new Z.MultiFormatReader(); reader.setHints(hints);
  const tryCanvas = c => {
    const src = new Z.HTMLCanvasElementLuminanceSource(c);
    for (const B of [Z.HybridBinarizer, Z.GlobalHistogramBinarizer]) { try { return reader.decode(new Z.BinaryBitmap(new B(src))).getText(); } catch (e) { /* not found */ } }
    return null;
  };
  let text = tryCanvas(canvas);
  if (!text) { // try the photo turned sideways
    const r = document.createElement('canvas'); r.width = canvas.height; r.height = canvas.width;
    const g = r.getContext('2d'); g.translate(r.width, 0); g.rotate(Math.PI / 2); g.drawImage(canvas, 0, 0);
    text = tryCanvas(r);
  }
  return text;
}
let ocrWorker = null;
async function readText(canvas, progress) {
  await loadScript(abs('vendor/tesseract/tesseract.min.js'));
  if (!ocrWorker) ocrWorker = await Tesseract.createWorker('eng', 1, {
    workerPath: abs('vendor/tesseract/worker.min.js'), corePath: abs('vendor/tesseract/core'), langPath: abs('vendor/tesseract/lang'),
    workerBlobURL: false, logger: m => { if (m.status === 'recognizing text') progress(Math.round(m.progress * 100)); },
  });
  return (await ocrWorker.recognize(canvas)).data.text || '';
}
const STOP = new Set('take tablet tablets capsule capsules daily mouth once twice times every hours with without food water pharmacy refills refill quantity qty date rx only prescriber doctor generic substitute caution federal law prohibits transfer drug store patient expires discard after before bedtime morning evening store room temperature keep reach children directions orally each needed dose doses label warning may cause drowsiness alcohol avoid drinking manufacturer mfg ndc lot exp walgreens cvs walmart kroger rite aid costco target safeway publix'.split(' '));
function nameWords(text) {
  return (text.match(/[A-Za-z][A-Za-z-]{3,}/g) || []).map(w => w.toLowerCase()).filter(w => !STOP.has(w));
}
const strengthIn = text => (/(\d+(?:\.\d+)?)\s?(mg|mcg|g|ml|iu|units?)\b/i.exec(text) || [])[0]?.replace(/\s+/, ' ').toLowerCase() || '';

// ---- sheet UI ----
let state = { busy: false, status: '', results: [], err: '', attachTo: null };
function sheet(html) {
  const el = $('#rep');
  el.innerHTML = `<div class="sheet scan" role="dialog" aria-modal="true" aria-labelledby="sc-t">${html}</div>`;
  el.hidden = false; document.body.classList.add('noscroll'); el.scrollTop = 0;
}
function close() { const el = $('#rep'); el.hidden = true; el.innerHTML = ''; document.body.classList.remove('noscroll'); state.attachTo = null; }
function results() {
  if (state.busy) return `<p class="sc-status" role="status"><span class="spin"></span>${esc(state.status)}</p>`;
  if (state.err) return `<p class="sc-status" role="status">${esc(state.err)}</p>`;
  if (!state.results.length) return '';
  return `<h3>${state.results.length === 1 ? 'Is this it?' : 'Which one is it?'}</h3>` + state.results.map((r, i) => `<div class="sc-r"><div><b>${esc(r.name)}${r.dose ? ' ' + esc(r.dose) : ''}</b><span>${esc([r.generic !== r.name ? r.generic : '', r.form, r.maker].filter(Boolean).join(' · '))}</span>${r.label ? '' : '<span>No label information found</span>'}</div><button class="btn small" data-sc="pick" data-i="${i}">${state.attachTo ? 'Use this label' : 'Use this'}</button></div>`).join('');
}
function renderScan() {
  const m = state.attachTo && DD.get().meds.find(x => x.id === state.attachTo);
  sheet(`<p class="rep-k">${m ? esc(m.name) : 'Add a med'}</p><h2 id="sc-t">${m ? 'Find its label' : 'Scan a medication'}</h2>
  <p class="muted">Take a photo of the barcode on the box or bottle. No barcode? Take a clear photo of the label and the app will read the name.</p>
  <div class="acts"><label class="btn" for="sc-file" style="display:inline-flex;align-items:center;margin:0">Take a photo</label><input type="file" id="sc-file" accept="image/*" capture="environment" hidden></div>
  <label for="sc-q">Or search by name</label><div class="sc-search"><input id="sc-q" autocomplete="off" placeholder="e.g. sertraline" value="${esc(m ? m.name : '')}"><button class="btn ghost" data-sc="search">Search</button></div>
  <div id="sc-res">${results()}</div>
  <p class="sc-note">Your photo stays on this phone. Lookups go straight to the FDA's public drug database and include only the barcode number or drug name.</p>
  <div class="acts" style="justify-content:center"><button class="btn ghost" data-sc="close">Close</button></div>`);
}
const update = () => { const r = $('#sc-res'); if (r) r.innerHTML = results(); };
async function run(fn) {
  state.busy = true; state.err = ''; state.results = []; update();
  try { state.results = await fn(); if (!state.results.length && !state.err) state.err = 'Nothing matched. Try a closer, sharper photo of the barcode, or search by name.'; }
  catch (e) { state.err = e.message || 'Something went wrong.'; }
  state.busy = false; update();
}
const setStatus = s => { state.status = s; update(); };
async function fromPhoto(file) {
  await run(async () => {
    setStatus('Reading the barcode…');
    const c = await shrink(file);
    const code = await readBarcode(c).catch(() => null), ndc = code && ndcFrom(code);
    if (ndc) {
      setStatus('Looking it up…');
      const r = await byNdc(ndc);
      if (r.length) return r;
    }
    setStatus('No barcode found. Reading the label text…');
    const text = await readText(await shrink(file, 2000), p => setStatus(`Reading the label text… ${p}%`));
    setStatus('Looking it up…');
    const r = await byNames(nameWords(text), text);
    const dose = strengthIn(text);
    r.forEach(x => { if (!x.dose) x.dose = dose; });
    return r;
  });
}
function pick(i) {
  const r = state.results[i]; if (!r) return;
  if (state.attachTo) {
    const id = state.attachTo;
    DD.setLabel(id, r.label);
    close(); about(id); return;
  }
  close();
  DD.openMedForm({ name: r.name, dose: r.dose, note: r.form, label: r.label });
}

// ---- "About this med" ----
function about(id) {
  const m = DD.get().meds.find(x => x.id === id); if (!m) return;
  const L = m.label;
  if (!L) {
    sheet(`<p class="rep-k">${esc(m.name)}</p><h2 id="sc-t">About this med</h2><p class="muted">There's no label information saved for this med yet. Look it up in the FDA's database to see its warnings, side effects and directions here, even offline.</p>
    <div class="acts"><button class="btn" data-sc="find" data-id="${esc(id)}">Look it up</button><button class="btn ghost" data-sc="close">Close</button></div>`);
    return;
  }
  const boxed = L.sections.find(s => s[0] === 'Boxed warning'), rest = L.sections.filter(s => s !== boxed);
  sheet(`<p class="rep-k">About this med</p><h2 id="sc-t">${esc(m.name)}${m.dose ? ' ' + esc(m.dose) : ''}</h2>
  <p class="muted">${esc([L.generic && L.generic.toLowerCase() !== m.name.toLowerCase() ? title(L.generic) : '', L.maker].filter(Boolean).join(' · '))}</p>
  ${boxed ? `<div class="boxed"><b>Boxed warning</b><p>${esc(boxed[1])}</p></div>` : ''}
  <div class="secs">${rest.map(([t, x]) => `<details><summary>${esc(t)}</summary><p>${esc(x)}</p></details>`).join('') || '<p>No details in this label.</p>'}</div>
  ${L.updated && daysSince(L.updated) <= 45 ? `<p class="sc-status">The FDA updated this label${L.eff ? ` (revised ${esc(L.eff)})` : ''}. What you see here is the new version.</p>` : ''}
  <p class="sc-note">From the FDA label${L.eff ? ` revised ${esc(L.eff)}` : ''}, last checked ${esc(L.checked || L.at)}. Sections are shortened.${L.setId ? ` <a href="https://dailymed.nlm.nih.gov/dailymed/lookup.cfm?setid=${encodeURIComponent(L.setId)}" target="_blank" rel="noopener">Read the full label on DailyMed</a>.` : ''} This isn't medical advice: follow your prescriber and pharmacist, and ask them about anything here.</p>
  <div class="acts" style="justify-content:center"><button class="btn ghost" data-sc="find" data-id="${esc(id)}">Update label</button><button class="btn" data-sc="close">Close</button></div>`);
}

function open(attachTo = null) { state = { busy: false, status: '', results: [], err: '', attachTo }; renderScan(); }
document.addEventListener('click', e => {
  const b = e.target.closest('[data-sc]'); if (!b) return;
  const a = b.dataset.sc;
  if (a === 'close') close();
  else if (a === 'pick') pick(+b.dataset.i);
  else if (a === 'find') { open(b.dataset.id); const v = $('#sc-q').value.trim(); if (v) run(() => byNames(v.split(/\s+/).concat([v]))); }
  else if (a === 'search') { const v = $('#sc-q').value.trim(); if (v) run(() => byNames(v.split(/\s+/).concat([v]))); }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.id === 'sc-q') { e.preventDefault(); $('[data-sc=search]').click(); }
  if (e.key === 'Escape' && $('.sheet.scan')) close();
});
document.addEventListener('change', e => { if (e.target.id === 'sc-file' && e.target.files[0]) fromPhoto(e.target.files[0]); });

// ---- keep saved labels current ----
// The FDA refreshes its label data weekly. About once a month, on an app open while online, re-check each saved
// label (a few per visit) and replace it if the FDA has a newer version. Runs on the phone: the server can't read your meds.
const REFRESH_DAYS = 30, PER_VISIT = 4;
const daysSince = k => k ? Math.floor((Date.now() - new Date(k + 'T12:00:00').getTime()) / 864e5) : 1e9;
let refreshing = false;
async function refreshLabels() {
  if (refreshing || !navigator.onLine || document.body.classList.contains('gated')) return;
  refreshing = true;
  try {
    const due = DD.get().meds.filter(m => m.label && m.label.setId && daysSince(m.label.checked || m.label.at) >= REFRESH_DAYS).slice(0, PER_VISIT);
    for (const m of due) {
      const r = (await fda(`/label.json?search=${q(`set_id:"${m.label.setId}"`)}&limit=1`).catch(() => null));
      if (r === null) break; // offline or FDA down: try another day
      const cur = DD.get().meds.find(x => x.id === m.id); if (!cur || !cur.label) continue;
      if (r[0]) {
        const fresh = labelFrom(r[0]);
        if (fresh.ver !== cur.label.ver) DD.setLabel(m.id, Object.assign(fresh, { updated: today() }), true);
        else DD.setLabel(m.id, Object.assign({}, cur.label, { checked: today() }), true);
      } else DD.setLabel(m.id, Object.assign({}, cur.label, { checked: today() }), true);
    }
  } finally { refreshing = false; }
}
const kick = () => setTimeout(refreshLabels, 4000);
if (window.DD_READY) kick(); else document.addEventListener('dd-ready', kick, { once: true });
document.addEventListener('visibilitychange', () => { if (!document.hidden) kick(); });

window.DDScan = { open, about, _test: { refreshLabels, ndcFrom, productNdcs, byNdc, byNames, nameWords, strengthIn, labelFrom, readBarcode, shrink } };
}
