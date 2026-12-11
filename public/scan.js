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
// The Medication Guide is the plain-language leaflet for patients. Split it at its question headings
// ("What is the most important information I should know about …?", "How should I take …?").
const FMT = 4; // bump when what's saved from a label changes, so saved labels are fetched again
function guideFrom(arr) {
  const t = (Array.isArray(arr) ? arr.join(' ') : String(arr || '')).replace(/\s+/g, ' ').trim();
  if (!t) return null;
  const re = /(?:^|[.:!)\]]\s+|\s)((?:What|Who|How|Can|Should|Is|Are|Do|Does|When|Where|Why)\b[^.?!]{8,160}\?)\s+/g;
  const heads = []; let m;
  while ((m = re.exec(t))) heads.push({ q: m[1].trim(), at: m.index + m[0].length, from: m.index + m[0].indexOf(m[1]) });
  const out = [];
  heads.forEach((h, i) => {
    let body = t.slice(h.at, i + 1 < heads.length ? heads[i + 1].from : undefined).trim();
    body = body.replace(/\s*(This Medication Guide has been approved|For more information,? (go to|call)|Manufactured (by|for):?|Distributed by:?|Revised:?)\b[\s\S]*$/i, '').trim();
    const max = CAP * 3; // the patient guide is what people read: keep much more of it
    if (body.length > 20 && !/^(what is in|what are the ingredients)/i.test(h.q)) out.push([h.q, body.length > max ? body.slice(0, max).replace(/\s+\S*$/, '') + '…' : body]);
  });
  return out.length ? out.slice(0, 12) : null;
}
function labelFrom(r) {
  const o = r.openfda || {};
  const sections = SECTIONS.map(([k, t]) => r[k] ? [t, clean(r[k], t)] : null).filter(x => x && x[1]);
  return { fmt: FMT, ix: ixOf(r), subs: (o.substance_name || []).map(plain).filter(Boolean).slice(0, 4), cls: epc(o.pharm_class_epc), guide: guideFrom(r.spl_medguide), at: today(), checked: today(), ver: String(r.version || '') + '/' + String(r.effective_time || ''), eff: fmtEff(r.effective_time), setId: r.set_id || o.spl_set_id?.[0] || '', brand: o.brand_name?.[0] || '', generic: o.generic_name?.[0] || '', maker: o.manufacturer_name?.[0] || '', sections };
}
// ---- checking meds against each other ----
// Labels warn about other drugs by name ("warfarin") and by kind ("NSAIDs"). Keep the parts of the label that do that,
// plus the drug's ingredients and its FDA drug class, so the check runs on the phone, offline, with nothing sent anywhere.
const IX = ['drug_interactions', 'contraindications', 'boxed_warning', 'do_not_use', 'ask_doctor', 'ask_doctor_or_pharmacist', 'when_using', 'stop_use', 'warnings_and_cautions', 'warnings', 'precautions', 'spl_medguide'];
const IX_CAP = 20000;
const ixOf = r => IX.map(k => r[k] ? (Array.isArray(r[k]) ? r[k].join(' ') : String(r[k])) : '').filter(Boolean).join(' \n ').replace(/\s+/g, ' ').slice(0, IX_CAP);
const epc = a => [...new Set((a || []).filter(c => /\[EPC\]/.test(c)).map(c => c.replace(/\s*\[EPC\]/, '')))];
// Many labels leave out the drug class; the FDA's product list has it. One small lookup per ingredient.
async function enrich(L) {
  if (!L || L.cls?.length || !L.subs?.length) return L;
  const found = await Promise.all(L.subs.slice(0, 3).map(s => fda(`/ndc.json?search=${q(`generic_name:"${s}"`)}&limit=5`).catch(() => [])));
  L.cls = epc(found.flat().flatMap(p => p.pharm_class || []));
  return L;
}
// FDA class → [what to call it, words labels use for it]
const KINDS = [
  [/nonsteroidal anti-inflammatory/i, 'NSAIDs', ['nsaid', 'nonsteroidal anti-inflammatory', 'non-steroidal anti-inflammatory']],
  [/serotonin reuptake|serotonin and norepinephrine/i, 'SSRI/SNRI antidepressants', ['ssri', 'snri', 'selective serotonin reuptake inhibitor', 'serotonergic']],
  [/monoamine oxidase/i, 'MAOIs', ['maoi', 'monoamine oxidase inhibitor']],
  [/angiotensin converting enzyme/i, 'ACE inhibitors', ['ace inhibitor', 'angiotensin-converting enzyme inhibitor', 'angiotensin converting enzyme inhibitor']],
  [/angiotensin 2 receptor/i, 'ARBs', ['arb', 'angiotensin ii receptor blocker', 'angiotensin receptor blocker']],
  [/diuretic/i, 'diuretics', ['diuretic', 'water pill']],
  [/vitamin k antagonist|factor xa|thrombin inhibitor/i, 'blood thinners', ['anticoagulant', 'blood thinner', 'blood thinning']],
  [/platelet aggregation inhibitor/i, 'antiplatelet drugs', ['antiplatelet', 'platelet aggregation inhibitor']],
  [/opioid agonist/i, 'opioids', ['opioid', 'narcotic']],
  [/benzodiazepine/i, 'benzodiazepines', ['benzodiazepine']],
  [/serotonin-1b|serotonin 1b/i, 'triptans', ['triptan']],
  [/hmg-coa reductase/i, 'statins', ['statin']],
  [/histamine-1 receptor/i, 'antihistamines', ['antihistamine']],
  [/proton pump/i, 'PPIs', ['proton pump inhibitor']],
  [/corticosteroid/i, 'steroids', ['corticosteroid']],
  [/beta-adrenergic blocker/i, 'beta blockers', ['beta blocker', 'beta-adrenergic blocking']],
  [/calcium channel blocker/i, 'calcium channel blockers', ['calcium channel blocker']],
];
const reEsc = t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const termRe = t => new RegExp('\\b' + reEsc(t).replace(/[ -]/g, '[\\s-]') + '(?:e?s)?\\b', 'gi');
// A med as something to look for: its names, its ingredients, its kinds.
function lookFor(m) {
  const L = m.label || {};
  const names = [...new Set([m.name, L.brand, ...(L.subs || [])].map(plain).filter(n => n && n.length >= 4))];
  const kinds = KINDS.filter(([re]) => (L.cls || []).some(c => re.test(c)));
  return { names, kinds, subs: L.subs || [] };
}
const textOf = L => L ? (L.ix || L.sections.map(s => s[1]).join(' ')) : '';
// sentences that tell how to treat a reaction ("treated with antihistamines") aren't warnings about taking them
const NOT_A_WARNING = /\b(treat(ed|ment|ing)? (with|by)|adjunctive|were given|was given|responded to)\b/i;
// sentence edges, not counting "e.g." and "i.e."; bullets start a new line of thought too
const ABBR = /(?:\be\.g|\bi\.e|\bvs|\betc|\bDr|\bapprox)$/i;
function sentStart(t, i) {
  for (let k = i - 1; k > 0 && i - k < 600; k--) {
    if (t[k] === '•') return k + 1;
    if (/[.!?]/.test(t[k]) && t[k + 1] === ' ' && !ABBR.test(t.slice(Math.max(0, k - 6), k))) return k + 2;
  }
  return Math.max(0, i - 600);
}
function sentEnd(t, i) {
  for (let k = i; k < t.length - 1 && k - i < 600; k++) {
    if (t[k] === '•') return k - 1;
    if (/[.!?]/.test(t[k]) && t[k + 1] === ' ' && !ABBR.test(t.slice(Math.max(0, k - 6), k))) return k;
  }
  return -1;
}
const tidy = t => t.replace(/\(\s*\d+(\.\d+)*(\s*,\s*\d+(\.\d+)*)*\s*\)/g, '').replace(/\s+([.,;:])/g, '$1').replace(/\s{2,}/g, ' ');
// a long sentence: start at the nearest heading or clause before the match ("…) Drugs that Interfere with…"), end near it
function trimQuote(t, s, e, at, len) {
  if (e - s <= 260) return t.slice(s, e).trim();
  let a = Math.max(s, at - 150);
  const w = t.slice(a, at), cut = [...w.matchAll(/(?:\)|:|;)\s+(?=[A-Z])/g)].pop();
  if (cut) a += cut.index + cut[0].length; else if (a > s) a = t.indexOf(' ', a) + 1;
  let b = Math.min(e, at + len + 160);
  const nx = /\s(?=[A-Z][\w-]*(?:\s[\w-]+){0,6}:\s)/g; nx.lastIndex = at + len; const h = nx.exec(t); // the next "Heading:"
  if (h && h.index < b) b = h.index;
  if (b < e) { const sp = t.lastIndexOf(' ', b); if (sp > at + len) b = sp; }
  return (a > s ? '…' : '') + t.slice(a, b).trim().replace(/[,;:]$/, '') + (b < e ? '…' : '');
}
function mention(text, who) {
  text = tidy(text);
  const tries = [...who.names.map(n => [n, title(n), false]), ...who.kinds.flatMap(([, label, words]) => words.map(w => [w, label, true]))];
  for (const [word, said, kind] of tries) {
    const re = termRe(word); let m;
    while ((m = re.exec(text))) {
      const s = sentStart(text, m.index), e0 = sentEnd(text, m.index + m[0].length), e = e0 < 0 ? text.length : e0 + 1;
      if (NOT_A_WARNING.test(text.slice(s, e))) continue;
      return { said, word, quote: trimQuote(text, s, e, m.index, m[0].length), kind };
    }
  }
  return null;
}
// What one med's label says about another, both ways, plus a shared ingredient or kind.
function between(a, b) {
  const A = lookFor(a), B = lookFor(b), out = [];
  const same = A.subs.filter(s => B.subs.includes(s));
  if (same.length) out.push({ same: true, text: `Both contain ${same.join(' and ')}. Taking both could add up to too much.` });
  else { const k = A.kinds.find(x => B.kinds.includes(x)); if (k) out.push({ same: true, text: `Both are ${k[1]}.` }); }
  const inB = mention(textOf(b.label), A); if (inB) out.push({ from: b.name, about: a.name, ...inB });
  const inA = mention(textOf(a.label), B); if (inA) out.push({ from: a.name, about: b.name, ...inA });
  return out;
}
function checkAgainst(x, meds) {
  return meds.filter(m => m.id !== x.id).map(m => ({ med: m, hits: between(x, m) }));
}
const aside = (h, name, your) => plain(h.said) === plain(name) ? '' : h.kind ? ` (${your}${esc(name)} is one)` : ` (in ${your}${esc(name)})`;
const mark = (quote, word) => esc(quote).replace(termRe(esc(word)), w => `<mark>${w}</mark>`);
function hitCards(rows, me) {
  return rows.filter(r => r.hits.length).map(({ med, hits }) => `<div class="ck"><b>${esc(med.name)}</b>${hits.map(h => h.same
    ? `<p>${esc(h.text)}</p>`
    : `<p>${h.from === med.name ? `Your ${esc(med.name)} label mentions <b>${esc(h.said)}</b>${aside(h, me, '')}:` : `The ${esc(me)} label mentions <b>${esc(h.said)}</b>${aside(h, med.name, 'your ')}:`}</p><blockquote>${mark(h.quote, h.word)}</blockquote>`).join('')}</div>`).join('');
}
const fmtEff = v => /^\d{8}$/.test(v || '') ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` : '';
const strengthOf = p => (p.active_ingredients || []).map(a => String(a.strength || '').replace(/\/1$|\/1 /g, ' ').replace(/\s+/g, ' ').trim().toLowerCase()).filter(Boolean).join(' / ');

// ---- barcode → NDC ----
function ndcFrom(text, fromBarcode = true) {
  const raw = String(text || ''), d = raw.replace(/\D/g, '');
  const gs1 = /(?:^|\D|\x1d)01(\d{14})/.exec(raw) || (d.length >= 16 && d.startsWith('01') ? [0, d.slice(2, 16)] : null);
  if (gs1 && gs1[1].startsWith('003')) return gs1[1].slice(3, 13);
  if (d.length === 14 && d.startsWith('003')) return d.slice(3, 13);
  if (d.length === 12 && d[0] === '3') return d.slice(1, 11);
  if (d.length === 13 && d.startsWith('03')) return d.slice(2, 12);
  if (!fromBarcode && (d.length === 10 || d.length === 11)) return d;
  return null;
}
// "NDC 50090-1234-0" printed on a pharmacy label → product NDCs to try, exact first
function ndcInText(text) {
  const m = /\bN\s?D\s?C\W{0,4}(\d{4,5})\s?-\s?(\d{3,4})\s?-\s?(\d{1,2})\b/i.exec(text);
  if (m) { const exact = m[1] + '-' + m[2]; return [exact, ...productNdcs((m[1] + m[2] + m[3]).padEnd(10, '0').slice(0, 11)).filter(x => x !== exact)]; }
  const n = /\bN\s?D\s?C\W{0,4}(\d{10,11})\b/i.exec(text);
  return n ? productNdcs(n[1]) : null;
}
function productNdcs(ndc) {
  if (ndc.length === 11) return [ndc.slice(0, 5) + '-' + ndc.slice(5, 9), ndc.slice(1, 5) + '-' + ndc.slice(5, 9), ndc.slice(0, 5) + '-' + ndc.slice(6, 9)];
  return [ndc.slice(0, 4) + '-' + ndc.slice(4, 8), ndc.slice(0, 5) + '-' + ndc.slice(5, 8), ndc.slice(0, 5) + '-' + ndc.slice(5, 9)];
}
async function byNdc(ndc, list = productNdcs(ndc)) {
  const found = await fda(`/ndc.json?search=${q(list.map(c => `product_ndc:"${c}"`).join(' OR '))}&limit=5`);
  return Promise.all(found.filter(p => !/BULK/i.test(p.product_type || '')).map(async p => {
    const lab = (await fda(`/label.json?search=${q(`openfda.product_ndc:"${p.product_ndc}"`)}&limit=1`).catch(() => []))[0];
    return { name: title(p.brand_name || p.generic_name), generic: title(p.generic_name), dose: strengthOf(p), form: formName(p.dosage_form), label: lab ? labelFrom(lab) : null };
  })).then(rows => rows.filter((r, i) => rows.findIndex(x => x.name === r.name && x.dose === r.dose && x.form === r.form) === i));
}

// ---- name → label ----
const SALTS = /\b(hydrochloride|hcl|hydrobromide|sodium|potassium|calcium|magnesium|sulfate|tartrate|succinate|maleate|besylate|mesylate|citrate|acetate|phosphate|bromide|fumarate|monohydrate|dihydrate|anhydrous)\b/gi;
const SALT1 = new RegExp(SALTS.source, 'i');
const plain = s => String(s || '').replace(SALTS, '').replace(/\s+/g, ' ').trim().toLowerCase();
const formName = f => title(String(f || '').replace(/,?\s*(film coated|coated)\b/i, '').trim());
const FORMS = [[/oral (solution|suspension)|\bsolution\b|\bsyrup\b|\belixir\b/i, 'Liquid'], [/delayed[- ]release capsule/i, 'Delayed-release capsule'], [/extended[- ]release tablet/i, 'Extended-release tablet'], [/extended[- ]release capsule/i, 'Extended-release capsule'], [/delayed[- ]release tablet/i, 'Delayed-release tablet'], [/\bcapsules?\b/i, 'Capsule'], [/\btablets?\b/i, 'Tablet'], [/\binjection\b/i, 'Injection'], [/\bpatch\b/i, 'Patch'], [/\bcream\b/i, 'Cream'], [/\binhal/i, 'Inhaler']];
function formOf(r) {
  const t = [r.package_label_principal_display_panel, r.dosage_forms_and_strengths, r.spl_product_data_elements, r.description].map(x => (Array.isArray(x) ? x.join(' ') : x || '').slice(0, 600)).join(' ');
  return (FORMS.find(([re]) => re.test(t)) || [0, ''])[1];
}
async function byNames(words, text = '') {
  const uniq = [...new Set(words.map(w => w.toLowerCase().replace(/[^a-z0-9 -]/g, '').trim()).filter(w => w.length >= 3))].slice(0, 10);
  if (!uniq.length) return [];
  const query = uniq.map(w => `openfda.brand_name:"${w}" OR openfda.generic_name:"${w}"`).join(' OR ');
  const res = await fda(`/label.json?search=${q(`(${query}) AND _exists_:openfda.product_type`)}&limit=25`);
  // Many companies repackage the same generic under the same FDA label text, so show one row per drug and form
  // (keeping the newest label), not one per company.
  const groups = new Map(), low = text.toLowerCase();
  for (const r of res) {
    const o = r.openfda || {};
    if (/BULK/i.test(o.product_type?.[0] || '')) continue;
    const gen = plain(o.generic_name?.[0]), brand = plain(o.brand_name?.[0]);
    if (!gen && !brand) continue;
    const isBrand = brand && gen && !brand.includes(gen) && !gen.includes(brand);
    const form = formOf(r), key = (isBrand ? 'b:' + brand : 'g:' + gen) + '|' + form;
    const hit = uniq.findIndex(w => brand.includes(w) || gen.includes(w));
    const name = title(isBrand ? brand : gen);
    const row = { name, generic: isBrand ? title(gen) : '', brand: isBrand, dose: '', form, eff: r.effective_time || '', label: labelFrom(r),
      score: (hit < 0 ? 99 : hit) - (low && low.includes(name.toLowerCase()) ? 50 : 0) + (/,| and /i.test(gen) ? 0.5 : 0) + (isBrand ? 0.2 : 0) + (form ? 0 : 0.1)
      - (uniq.includes(name.toLowerCase()) ? 1 : 0) + 0.05 * (name.split(' ').length - 1)
      + (/\b(infants?|child(ren)?'?s?|junior|jr|kids?|pediatric|baby)\b/i.test(name) ? 0.5 : 0) }; // adult products before children's // "advil" → Advil before Junior Strength Advil
    const had = groups.get(key);
    const g = x => x.label.guide ? 1 : 0; // prefer a label that has the patient Medication Guide
    if (!had || g(row) > g(had) || (g(row) === g(had) && row.eff > had.eff)) groups.set(key, row);
  }
  let out = [...groups.values()];
  // a label whose form couldn't be told joins a same-drug row that has one
  out = out.filter(r => r.form || !out.some(x => x !== r && x.form && x.name === r.name && x.brand === r.brand));
  // A brand name can cover different drugs ("Tylenol Precise" is a lidocaine cream). Keep the rows that share the
  // main ingredient most of the results have; combination products that include it stay.
  const ingr = r => new Set((r.label?.subs?.length ? r.label.subs : plain(r.generic || r.name).split(/,| and /)).map(x => plain(x)).filter(Boolean));
  const sets = out.map(ingr), count = new Map();
  sets.forEach(st => st.forEach(x => count.set(x, (count.get(x) || 0) + 1)));
  const [main, n] = [...count].sort((a, b) => b[1] - a[1])[0] || [];
  if (main && n >= 2 && n >= out.length / 2) out = out.filter((r, i) => sets[i].has(main) || !sets[i].size);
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
  hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.UPC_A, Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.DATA_MATRIX, Z.BarcodeFormat.CODE_128, Z.BarcodeFormat.QR_CODE]);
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
let ocrProgress = () => {};
// Before reading: grayscale (drug names often sit on a gray band), or high contrast against each area's own
// brightness, which copes with shadows on a curved bottle. Reads alternate between the two.
function prep(src, mode) {
  const c = document.createElement('canvas'); c.width = src.width; c.height = src.height;
  const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(src, 0, 0);
  const W = c.width, H = c.height, im = x.getImageData(0, 0, W, H), d = im.data, g = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  if (mode === 'contrast') {
    const I = new Float64Array((W + 1) * (H + 1)), r = Math.max(8, Math.round(W / 24));
    for (let y = 0; y < H; y++) { let row = 0; for (let k = 0; k < W; k++) { row += g[y * W + k]; I[(y + 1) * (W + 1) + k + 1] = I[y * (W + 1) + k + 1] + row; } }
    for (let y = 0; y < H; y++) for (let k = 0; k < W; k++) {
      const x0 = Math.max(0, k - r), x1 = Math.min(W, k + r), y0 = Math.max(0, y - r), y1 = Math.min(H, y + r);
      const m = (I[y1 * (W + 1) + x1] - I[y0 * (W + 1) + x1] - I[y1 * (W + 1) + x0] + I[y0 * (W + 1) + x0]) / ((x1 - x0) * (y1 - y0));
      g[y * W + k] = g[y * W + k] < m * 0.85 ? 0 : 255;
    }
  }
  for (let i = 0; i < W * H; i++) d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = g[i];
  x.putImageData(im, 0, 0); return c;
}
async function readText(canvas, progress) {
  await loadScript(abs('vendor/tesseract/tesseract.min.js'));
  if (!ocrWorker) ocrWorker = await Tesseract.createWorker('eng', 1, {
    workerPath: abs('vendor/tesseract/worker.min.js'), corePath: abs('vendor/tesseract/core'), langPath: abs('vendor/tesseract/lang'),
    workerBlobURL: false, logger: m => { if (m.status === 'recognizing text') ocrProgress(Math.round(m.progress * 100)); },
  });
  ocrProgress = progress || (() => {});
  return (await ocrWorker.recognize(canvas)).data.text || '';
}
const STOP = new Set('common brand brands please attached detailed meals times take tablet tablets capsule capsules daily mouth once twice times every hours with without food water pharmacy refills refill quantity qty date rx only prescriber doctor generic substitute caution federal law prohibits transfer drug store patient expires discard after before bedtime morning evening store room temperature keep reach children directions orally each needed dose doses label warning may cause drowsiness alcohol avoid drinking manufacturer mfg ndc lot exp walgreens cvs walmart kroger rite aid costco target safeway publix'.split(' '));
function nameWords(text) {
  return (text.match(/[A-Za-z][A-Za-z-]{3,}/g) || []).map(w => w.toLowerCase()).filter(w => !STOP.has(w));
}
// A QR code or other code that isn't a plain product barcode: look for a drug code (NDC) or a drug name inside it.
// Links are never opened: only what's written in the code itself is used.
function fromCode(code) {
  const t = String(code || '');
  const gs1 = /\/01\/(\d{14})\b/.exec(t), g = gs1 && ndcFrom('01' + gs1[1]);
  if (g) return { list: productNdcs(g) };
  const param = /[?&#]ndc\d*=([\d-]{10,13})/i.exec(t);
  const hy = /(?:^|[^\d-])(\d{4,5})-(\d{3,4})-(\d{1,2})(?![\d-])/.exec(t);
  const list = ndcInText(t) || (param && (/-/.test(param[1]) ? ndcInText('NDC ' + param[1]) : productNdcs(param[1].replace(/\D/g, '')))) || (hy && ndcInText('NDC ' + hy[1] + '-' + hy[2] + '-' + hy[3]));
  if (list) return { list };
  let host = ''; try { host = /^https?:/i.test(t) ? new URL(t).hostname.replace(/^www\./, '') : ''; } catch (e) {}
  if (!host) { const name = drugName(t); if (name) return { name }; }
  return { host };
}
// Words in the drug-name list that aren't drug names (sunscreen and cleaning ingredients, product words).
const NOT_DRUG = new Set(('oxide alcohol chloride dioxide titanium relief ethyl oxygen aluminum carbonate isopropyl peroxide allergy nitrate sanitizer methyl hydroxide '
  + 'sunscreen nitrogen strength degree antiseptic iodine childrens extra hydrogen mineral oatmeal magnesia glycol sulfur white colloidal nighttime mucus water '
  + 'ammonium anesthetic folic witch hazel antibacterial stool softener antacid sleep laxative system tinted cough banana drops rinse patch original headache '
  + 'treatment medicated motion sickness wipes spray rubbing flower remedies leafy stomach vanilla black scrub nerve sense regular health first instant complete '
  + 'blister removers percent ultra clean nasal mouth radiant serum chest gentle moisturizing cleanser menstrual moisturizer basic clear severe cocoa butter cherry '
  + 'clinical dental solutions awake everyday arthritis processed foundation numbing athletes scalp minis bandage lotion purified diaper maximum deodorant copper '
  + 'synthetic activated charcoal cloth stick coffee juice roasted daily multi symptom support powder sheer healing discount adult saline fruit onion jelly micro '
  + 'guard vitamin company family wellness happy place premier value regrowth smooth hydrating apricot medium unlimited thrive sugar defend genuine syrup tension '
  + 'liquid fever diarrheal remover daytime broad spectrum carbon antibiotic reliever sterile walgreens equate makeup suspension transdermal ophthalmic advanced '
  + 'tropic hawaiian beach suncare dragon relieving formula silver venom crude oyster shell skeleton graft allograft lactated ringers diskus intralipid citric epsom '
  + 'mononitrate dinitrate ferrous ferric mercurius argentum aurum cuprum ferrum natrum zincum calcarea baryta sepia sulphur acidum').split(' '));
const BRAND_LINE = /brand|generic for|compare to/i;
const RX_STRENGTH = /(\d+(?:[.,]\d+)?)\s?(mg|mcg|ml|iu)\b/i;
function drugName(text) {
  // A word from the drug-name list, nearest above (or on) the line with the strength: labels print
  // "NAPROXEN / 500 MG TABLET" on two lines, and names wrap ("CYCLOBENZAPRI- / NE 5 MG").
  if (NAMES) {
    const lines = String(text).split(/\n/), at = lines.map(l => RX_STRENGTH.test(l) || /\b(MG|MCG|ML)\b/.test(l)); // "5 MG", or "MG" with a garbled number
    let best = null;
    lines.forEach((l, i) => {
      const raw = (l.match(/[A-Za-z]{4,}/g) || []).filter(w => { const x = w.toLowerCase(); return NAMES.has(x) && !NOT_DRUG.has(x) && !STOP.has(x) && !SALT1.test(x); });
      if (!raw.length) return;
      const ws = raw.map(w => w.toLowerCase()), big = Math.max(...raw.map(w => w.length));
      const gap = (at[i] ? 0 : at[i + 1] ? 1 : at[i + 2] ? 2 : at[i + 3] ? 3 : 9) + (BRAND_LINE.test(l) ? 12 : 0); // "Common brand(s): Aleve" is a fallback
      // nearest the strength first; then printed in capitals (labels print the drug that way), then longer
      const score = gap * 10 - (raw.some(w => w === w.toUpperCase()) ? 3 : 0) - big * 0.1 + i * 0.01;
      if (!best || score < best.score) best = { score, name: [...new Set(ws)].slice(0, 2).join(' ').toUpperCase() };
    });
    if (best) return best.name;
  }
  for (const line of String(text).split(/\n/)) {
    const m = /(\d+(?:\.\d+)?)\s?(mg|mcg|ml|iu)\b/i.exec(line);
    if (!m) continue;
    const words = (line.slice(0, m.index).match(/[A-Za-z][A-Za-z-]{2,}/g) || []).filter(w => !STOP.has(w.toLowerCase()) && !SALT1.test(w));
    if (words.length) return words.slice(-3).join(' ');
  }
  return '';
}
const strengthIn = text => { // the first real strength ("0 MG" is a number cut off at the label's edge)
  const re = /(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s?(mg|mcg|g|ml|iu|units?)\b/gi; let m;
  while ((m = re.exec(text))) { const n = +m[1].replace(/,/g, ''); if (n > 0) return n + ' ' + m[2].toLowerCase(); }
  return '';
};

// ---- sheet UI ----
let state = { busy: false, status: '', results: [], err: '', hint: '', attachTo: null, check: false };
function sheet(html, back = '') {
  const el = $('#rep');
  el.innerHTML = `${sheetBar('data-sc="close"', back)}<div class="sheet scan" role="dialog" aria-modal="true" aria-labelledby="sc-t">${html}</div>`;
  el.hidden = false; document.body.classList.add('noscroll'); el.scrollTop = 0;
}
function close() { stopCam(); const el = $('#rep'); el.hidden = true; el.innerHTML = ''; document.body.classList.remove('noscroll'); state.attachTo = null; }
function results() {
  if (state.busy) return `<p class="sc-status" role="status"><span class="spin"></span>${esc(state.status)}</p>`;
  if (state.err) return `<p class="sc-status" role="status">${esc(state.err)}</p>`;
  if (!state.results.length) return '';
  return `<h3>${state.results.length === 1 ? 'Is this it?' : 'Which one is it?'}</h3>` + state.results.map((r, i) => `<div class="sc-r"><div><b>${esc(r.name)}${r.dose ? ' ' + esc(r.dose) : ''}</b><span>${esc([r.brand ? 'Brand name' + (r.generic ? ' for ' + r.generic.toLowerCase() : '') : '', r.form].filter(Boolean).join(' · '))}</span>${r.label ? '' : '<span>No label information found</span>'}</div><button class="btn small" data-sc="pick" data-i="${i}">${state.check ? 'Check this' : state.attachTo ? 'Use this label' : 'Use this'}</button></div>`).join('');
}
function renderScan(query = '') {
  const m = state.attachTo && DD.get().meds.find(x => x.id === state.attachTo);
  const ck = state.check;
  sheet(`<p class="rep-k">${ck ? 'Quick check' : m ? esc(m.name) : 'Add a med'}</p><h2 id="sc-t">${ck ? 'Can I take this?' : m ? 'Find its label' : 'Scan a medication'}</h2>
  ${ck ? '<p class="muted">Scan or search for something you\'re thinking of taking, like a pain reliever or allergy pill. We\'ll check its label against yours. Nothing is saved.</p>' : ''}
  <div class="cam" id="sc-cam" hidden><video id="sc-v" playsinline muted autoplay></video><div class="cam-box"></div><p class="cam-hint" id="sc-hint" role="status">Hold the label in view</p></div>
  <div class="acts" id="sc-camacts">
    <button class="btn" data-sc="cam" id="sc-start">Open camera</button>
    <label class="btn ghost" for="sc-file" style="display:inline-flex;align-items:center;margin:0">Use a photo</label><input type="file" id="sc-file" accept="image/*" hidden>
  </div>
  <p class="muted" style="margin-top:4px">Hold the label steady with the drug's name and strength facing you. It reads on its own. Barcodes on a drug maker's box work too.</p>
  <label for="sc-q">Or search by name</label><div class="sc-search"><input id="sc-q" autocomplete="off" placeholder="${ck ? 'e.g. Advil' : 'e.g. sertraline'}" value="${esc(query || (m ? m.name : ''))}"><button class="btn ghost" data-sc="search">Search</button></div>
  <div id="sc-res">${results()}</div>
  <p class="sc-note">Nothing from the camera is saved or sent. Lookups go straight to the FDA's public drug database and include only the drug code or name.</p>`, m ? `data-sc="about" data-id="${esc(m.id)}"` : '');
}
const update = () => { const r = $('#sc-res'); if (r) r.innerHTML = results(); };
async function run(fn) {
  state.busy = true; state.err = ''; state.results = []; update();
  try { state.results = await fn(); if (!state.results.length && !state.err) state.err = 'Nothing matched. Try the barcode on the drug\'s box, read the label again in good light, or search by name.'; }
  catch (e) { state.err = e.message || 'Something went wrong.'; }
  state.busy = false; update();
  if (state.results.length) $('#sc-res')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
const setStatus = s => { state.status = s; update(); };
const setQuery = v => { const i = $('#sc-q'); if (i && v) i.value = v; };
// the same search the Search button runs
// Typed or read name → the whole name first; for several words, every word must appear in the result's name
// (so "vitamin d3" doesn't list everything with "vitamin" in it).
async function searchName(v, text = '') {
  const words = v.toLowerCase().split(/\s+/).filter(Boolean);
  const whole = await byNames([v], text);
  if (whole.length || words.length < 2) return whole;
  const all = r => { const t = (r.name + ' ' + (r.generic || '') + ' ' + (r.label?.brand || '') + ' ' + (r.label?.generic || '')).toLowerCase(); return words.every(w => t.includes(w)); };
  const r = (await byNames(words.concat([v]), text)).filter(all);
  if (!r.length) state.err = `Nothing in the FDA's database matched "${v}". Vitamins and supplements usually aren't in it. Check the spelling, or try just the drug's name.`;
  return r;
}

async function fromNdc(ndc, list) { setStatus('Looking it up…'); const r = await byNdc(ndc, list); if (r[0]) setQuery(r[0].name); return r; }
// Label text → printed NDC if there is one (exact), else the drug name next to the strength, else any likely words.
// ---- reading a label well ----
// 1. Fix misread letters in drug names ("FLUOXETlNE", "LISIN0PRIL") against a list of real drug-name words.
let NAMES = null;
const names = async () => { if (!NAMES) { await loadScript(abs('drugnames.js')); NAMES = new Set(window.DD_NAMES.split(' ').concat(SALTS.source.replace(/\\b|[()]/g, '').split('|'))); } return NAMES; };
const LOOKALIKE = ['li', 'l1', 'i1', 'o0', 's5', 'b8', 'ec', 'uv', 'nh', 'gq', 'z2', 'mn', 'rn'];
const subCost = (a, b) => a === b ? 0 : LOOKALIKE.some(p => (p[0] === a && p[1] === b) || (p[0] === b && p[1] === a)) ? 0.5 : 1;
function dist(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]; let low = i;
    for (let j = 1; j <= b.length; j++) { cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + subCost(a[i - 1], b[j - 1])); low = Math.min(low, cur[j]); }
    if (low > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}
function fixWord(w) {
  const low = w.toLowerCase();
  if (!/[a-z]/.test(low) || /^\d/.test(low) || NAMES.has(low) || STOP.has(low)) return w;
  const max = low.length >= 10 ? 2 : low.length >= 7 ? 1.5 : 1;
  let best = null, bd = max + 1, tie = false;
  for (const n of NAMES) { const d = dist(low, n, max); if (d < bd) { bd = d; best = n; tie = false; } else if (d === bd) tie = true; }
  if (!best || bd > max || tie) { // a word cut off at the edge of a curved label: "PROXEN" → naproxen, "CYCLOBENZAPH" → cyclobenzaprine
    if (low.length < 6 || w !== w.toUpperCase()) return w; // only capitals: pharmacies print the drug that way
    best = null; bd = 99; tie = false;
    const m2 = low.length >= 10 ? 2 : 1;
    for (const n of NAMES) {
      if (n.length < low.length + 2 || NOT_DRUG.has(n)) continue;
      const d = Math.min(dist(low, n.slice(0, low.length), m2), dist(low, n.slice(-low.length), m2));
      if (d < bd) { bd = d; best = n; tie = false; } else if (d === bd && n !== best) tie = true;
    }
    if (!best || bd > m2 || tie) return w;
  }
  const up = (w.match(/[A-Z]/g) || []).length, lo = (w.match(/[a-z]/g) || []).length;
  return up >= lo ? best.toUpperCase() : w[0] === w[0].toUpperCase() ? best[0].toUpperCase() + best.slice(1) : best;
}
const fixText = t => t.replace(/([A-Za-z]{3,})[-‐‑]\s*\n\s*([A-Za-z]{2,})/g, '$1$2') // "CYCLOBENZAPRI-" + "NE"
  .replace(/[A-Za-z0-9]{5,}/g, w => /[A-Za-z]{3}/.test(w) ? fixWord(w) : w);
// The strength printed with the name: on its line or the next few, else the first one on the label.
function doseNear(text, name) {
  const lines = text.split('\n'), w = name && name.toLowerCase().split(' ')[0];
  const i = w ? lines.findIndex(l => l.toLowerCase().includes(w)) : -1;
  return strengthIn(i >= 0 ? lines.slice(i, i + 4).join(' ') : '') || strengthIn(text);
}
// What a label says, field by field.
function parseLabel(raw) {
  const text = fixText(raw), name = drugName(text);
  const w0 = name && name.toLowerCase().split(' ')[0], on = w0 ? text.split('\n').filter(l => l.toLowerCase().includes(w0)) : [];
  return { text, ndcs: ndcInText(raw) || ndcInText(text), name, known: !!name && name.toLowerCase().split(' ').some(w => NAMES.has(w)),
    weak: on.length > 0 && on.every(l => BRAND_LINE.test(l)), // only seen in "Common brand(s): …"
    dose: doseNear(text, name),
    want: /\b(CAP|CAPS|CAPSULES?)\b/i.test(text) ? 'Capsule' : /\b(TAB|TABS|TABLETS?)\b/i.test(text) ? 'Tablet' : '', rx: rxInfo(text) };
}
// 3. Several reads of the label: keep, field by field, what most of them say.
const key = p => p.ndcs ? p.ndcs[0] : p.name.toLowerCase(); // reads agree on the drug; strength and counts are voted
const sure = p => !!(p.ndcs || (p.known && !p.weak));
function vote(reads) {
  const pick = f => { const c = new Map(); reads.forEach(r => { const v = f(r); if (v != null && v !== '') c.set(JSON.stringify(v), (c.get(JSON.stringify(v)) || 0) + 1); });
    const best = [...c].sort((a, b) => b[1] - a[1])[0]; return best ? JSON.parse(best[0]) : null; };
  const out = Object.assign({}, reads.find(r => r.known) || reads[0]);
  out.name = pick(r => r.known ? r.name : null) || pick(r => r.name) || '';
  out.dose = pick(r => r.dose) || ''; out.ndcs = pick(r => r.ndcs); out.want = pick(r => r.want) || '';
  const n = pick(r => r.rx?.n), rf = pick(r => r.rx?.refills);
  out.rx = n == null && rf == null ? null : { n, qty: n, refills: rf, per: 1 };
  out.text = reads.map(r => r.text).join('\n');
  return out;
}

// "QTY: 30" and "REFILLS: 3" (or "NO REFILLS") on a pharmacy label → the med's supply
function rxInfo(text) {
  const q = /\b(?:QTY|QUANTITY|DISP(?:ENSED)?)\W{0,4}(\d{1,4})\b/i.exec(text), r = /\bREF(?:ILLS?)?(?:\s*LEFT|\s*REMAINING)?\W{0,4}(\d{1,2})\b/i.exec(text);
  const none = /\bNO\s+REFILLS?\b/i.test(text);
  if (!q && !r && !none) return null;
  return { n: q ? +q[1] : null, qty: q ? +q[1] : null, refills: none ? 0 : r ? +r[1] : null, per: 1 };
}
async function fromText(text) { await names(); return fromParsed(parseLabel(text)); }
async function fromParsed(p) {
  state.rx = p.rx;
  const { text, dose, want } = p;
  const withDose = r => { r.forEach(x => { if (!x.dose && dose && !/\d\s?(mg|mcg|ml)\b/i.test(x.name)) { x.dose = dose; x.doseRead = true; } }); const fit = x => (p.name && plain(x.name) === plain(p.name) ? 4 : 0) + (!want ? 0 : x.form === want ? 2 : x.form.toLowerCase().endsWith(want.toLowerCase()) ? 1 : 0); return r.sort((a, b) => fit(b) - fit(a)); }; // the drug the label names, in the form it says, first
  const ndcs = p.ndcs;
  if (ndcs) { const r = await fromNdc('', ndcs); if (r.length) return r; }
  const name = p.name;
  setStatus('Looking it up…');
  if (name) { setQuery(name.toLowerCase()); const r = await searchName(name.toLowerCase(), text); if (r.length) return checkDose(withDose(r)); }
  return checkDose(withDose(await byNames(nameWords(text), text)));
}
// Check a strength read off the label once, against the top result, before the list shows it.
async function checkDose(rows) {
  const top = rows.find(x => x.doseRead); if (!top) return rows;
  setStatus('Checking the strength…');
  const ok = await strengthOk(top).catch(() => true);
  if (ok !== true) rows.forEach(x => { if (x.doseRead) { x.unsure = x.dose; x.dose = ok || ''; } });
  rows.forEach(x => { x.doseChecked = true; });
  return rows;
}
async function fromPhoto(file) {
  stopCam();
  await run(async () => {
    setStatus('Reading the barcode…');
    const code = await readBarcode(await shrink(file)).catch(() => null), ndc = code && ndcFrom(code);
    if (ndc) { const r = await fromNdc(ndc); if (r.length) return r; }
    await names();
    const img = await shrink(file, 2000), reads = [];
    for (const mode of ['gray', 'contrast']) {
      const what = mode === 'gray' ? 'Reading the label…' : 'Checking it again…';
      setStatus(what); reads.push(parseLabel(await readText(prep(img, mode), pc => setStatus(`${what} ${pc}%`))));
    }
    return fromParsed(vote(reads.filter(r => r.name || r.ndcs).length ? reads.filter(r => r.name || r.ndcs) : reads));
  });
}

// ---- live camera: reads barcodes as you point; "Read the label" reads the text of the current view ----
let cam = null; // { stream, timer }
// The phone's own permission, not the app's Settings screen.
function camError(e) {
  if (e && e.name === 'NotFoundError') return 'No camera was found on this device. Use a photo instead.';
  if (e && (e.name === 'NotReadableError' || e.name === 'AbortError')) return 'The camera is busy in another app. Close it and try again, or use a photo instead.';
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  return ios ? 'Camera access was blocked. Tap Open camera again and choose Allow. If it doesn\'t ask, open the iPhone Settings app → Safari → Camera (under Apps on iOS 18 and later) and choose Ask. Or use a photo instead.'
    : 'Camera access was blocked. Allow the camera for this site in your browser\'s site settings (the icon next to the address), then try again. Or use a photo instead.';
}
async function startCam() {
  if (cam) return;
  const box = $('#sc-cam'), v = $('#sc-v');
  if (!navigator.mediaDevices?.getUserMedia) { state.err = 'This browser can\'t use the camera here. Use a photo instead.'; update(); return; }
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false }); }
  catch (e) { state.err = camError(e); update(); return; }
  if (!$('#sc-v')) { stream.getTracks().forEach(t => t.stop()); return; } // sheet closed meanwhile
  cam = { stream, timer: 0, lastHint: 0, reads: 0 };
  v.srcObject = stream; box.hidden = false; $('#sc-start').hidden = true;
  state.err = ''; state.results = []; update();
  await v.play().catch(() => {});
  await loadScript(abs('vendor/zxing.min.js')).catch(e => { state.err = e.message; update(); });
  tick(); autoRead();
}
function stopCam() {
  if (!cam) return;
  clearTimeout(cam.timer); cam.stream.getTracks().forEach(t => t.stop()); cam = null;
  const box = $('#sc-cam'); if (box) box.hidden = true;
  const st = $('#sc-start'); if (st) { st.hidden = false; st.textContent = 'Open camera again'; }
}
// The part of the video frame under the on-screen box (the video fills its frame with object-fit: cover).
function frame(onlyBox) {
  const v = $('#sc-v'), vw = v.videoWidth, vh = v.videoHeight; if (!vw) return null;
  let sx = 0, sy = 0, sw = vw, sh = vh;
  if (onlyBox) {
    const cw = v.clientWidth, ch = v.clientHeight, k = Math.max(cw / vw, ch / vh), b = v.parentNode.querySelector('.cam-box');
    const vr = v.getBoundingClientRect(), br = b.getBoundingClientRect();
    sx = Math.max(0, (br.left - vr.left - (cw - vw * k) / 2) / k); sy = Math.max(0, (br.top - vr.top - (ch - vh * k) / 2) / k);
    sw = Math.min(vw - sx, br.width / k); sh = Math.min(vh - sy, br.height / k);
  }
  const s = Math.min(1, 1280 / sw), c = document.createElement('canvas');
  c.width = Math.round(sw * s); c.height = Math.round(sh * s);
  c.getContext('2d').drawImage(v, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return c;
}
let liveReader = null;
function decodeLive(c) {
  const Z = window.ZXing; if (!Z) return null;
  if (!liveReader) { const h = new Map(); h.set(Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.UPC_A, Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.DATA_MATRIX, Z.BarcodeFormat.CODE_128, Z.BarcodeFormat.QR_CODE]); liveReader = new Z.MultiFormatReader(); liveReader.setHints(h); }
  try { return liveReader.decode(new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.HTMLCanvasElementLuminanceSource(c)))).getText(); } catch (e) { return null; }
}
const hint = t => { const h = $('#sc-hint'); if (h) h.textContent = t; };
function tick() {
  if (!cam) return;
  const c = !state.busy && frame(true), code = c && decodeLive(c);
  if (code) {
    const ndc = ndcFrom(code), q = ndc ? null : fromCode(code);
    if (ndc || q?.list || q?.name) {
      navigator.vibrate?.(60); stopCam();
      run(async () => {
        const r = ndc ? await fromNdc(ndc) : q.list ? await fromNdc('', q.list) : (setQuery(q.name.toLowerCase()), await searchName(q.name.toLowerCase()));
        if (!r.length) state.err = 'That code isn\'t in the FDA\'s database. Open the camera again and hold the label in view, or search by name.';
        return r;
      });
      return;
    }
    if (Date.now() - cam.lastHint > 3000) { cam.lastHint = Date.now(); hint(q?.host ? `That QR code links to ${q.host}, not the drug. Reading the label instead…` : 'That\'s the pharmacy\'s own code. Reading the label instead…'); }
  }
  cam.timer = setTimeout(tick, 180);
}
// Pharmacy barcodes and QR codes rarely name the drug, so the label is read on its own while the camera is open:
// a read every second or two (in the background, while barcodes are still checked), done once two reads agree,
// so one blurry or misread frame can't decide it.
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function autoRead() {
  const me = cam; if (!me) return;
  const t0 = Date.now(), reads = []; let warned = 0;
  const say = t => { if (Date.now() - me.lastHint > 3000) hint(t); }; // a barcode hint stays up for a moment
  await names().catch(() => {}); await sleep(600);
  while (cam === me) {
    const c = frame(false); if (!c) { await sleep(300); continue; }
    say(reads.length ? 'Reading the label… checking it again' : 'Reading the label… hold it steady');
    const text = await readText(prep(c, me.reads++ % 2 ? 'contrast' : 'gray')).catch(() => ''); if (cam !== me) return;
    const p = parseLabel(text); if (p.name || p.ndcs) reads.push(p);
    let good = reads.filter(sure).slice(-5);
    let agree = good.some((a, i) => good.some((b, j) => j > i && key(a) === key(b)));
    if (!agree && good.length < 3 && reads.length >= 6) { good = reads.slice(-5); agree = good.some((a, i) => good.some((b, j) => j > i && key(a) === key(b))); } // only a brand name to go on
    if (agree || good.length >= 3) {
      navigator.vibrate?.(60); stopCam();
      run(async () => { setStatus('Looking it up…'); return fromParsed(vote(good)); });
      return;
    }
    const secs = (Date.now() - t0) / 1000;
    if (secs > 60) { stopCam(); state.err = 'Couldn\'t read the label. Try again in brighter light, use a photo, or search by name.'; update(); return; }
    if (secs > 15 && !warned) { warned = 1; me.lastHint = Date.now(); hint('Still reading… try more light, and turn the bottle so the drug name faces you.'); }
  }
}

async function pick(i) {
  const r = state.results[i]; if (!r || state.busy) return;
  if (r.label && !r.label.cls?.length) { state.busy = true; setStatus(state.check ? 'Checking it against your meds…' : 'Getting its details…'); await enrich(r.label).catch(() => {}); state.busy = false; }
  if (state.check) { stopCam(); showCheck(r); return; }
  let unsure = r.unsure || '';
  if (r.doseRead && r.dose && !r.doseChecked) { state.busy = true; setStatus('Checking the strength…'); const ok = await strengthOk(r).catch(() => true); state.busy = false; if (ok !== true) { unsure = r.dose; r.dose = ok || ''; } }
  if (state.attachTo) {
    const id = state.attachTo;
    DD.setLabel(id, r.label);
    close(); about(id); return;
  }
  close();
  const sup = state.rx && state.rx.n != null ? state.rx : null;
  // 4. mark what came from the photo, so it gets checked
  const read = [r.doseRead && r.dose ? 'fd' : '', sup ? 'fq' : '', sup && sup.refills != null ? 'fr' : '', sup && sup.qty ? 'ff' : ''].filter(Boolean);
  DD.openMedForm({ name: r.name, dose: r.dose, note: r.form, label: r.label, ...(sup ? { supply: sup } : {}), read, unsure });
}

// 2. A strength read off a label must be one the drug comes in (28 mg fluoxetine doesn't exist; 20 mg does).
const amount = d => { const m = /(\d+(?:\.\d+)?)\s*(mg|mcg|g|ml|iu|units?)\b/i.exec(d || ''); return m ? +m[1] + ' ' + m[2].toLowerCase().replace(/s$/, '') : ''; };
// Returns true, or the strength it most likely is ("1500 mg" with a stray mark → "500 mg"), or false.
async function strengthOk(r) {
  const want = amount(r.dose); if (!want) return true;
  const ing = r.label?.subs?.[0] || plain(r.generic || r.label?.generic || r.name);
  const found = await fda(`/ndc.json?search=${q(`generic_name:"${ing}"`)}&limit=100`);
  const have = new Set(found.flatMap(p => (p.active_ingredients || []).map(a => amount(String(a.strength || '').replace(/\/1$/, '')))).filter(Boolean));
  if (!have.size || have.has(want)) return true;
  const [n, unit] = want.split(' '), alt = [n.slice(1), n.slice(0, -1)].filter(x => +x > 0).map(x => +x + ' ' + unit).find(x => have.has(x));
  return alt || false;
}

// ---- "About this med" ----
// FDA label text arrives as one flat run (its layout is stripped). Make it readable: drop cross-references,
// break at numbered subsections, topic labels ("Serotonin Syndrome:") and bullets, and keep paragraphs short.
const sentence = t => t.toLowerCase().replace(/(^|[.!?]\s+)([a-z])/g, (m, a, b) => a + b.toUpperCase()).replace(/\b(ssris?|snris?|maois?|cyp\w+|ocd|mdd|hiv|fda|nsaids?|i|ii)\b/gi, w => w.toUpperCase());
function readable(raw, boxed) {
  let t = String(raw || '');
  if (boxed) { const i = t.search(/\sWARNING:/); if (i > 40) t = t.slice(0, i); } // the label repeats the boxed warning in short form
  t = t.replace(/\[\s*see [^\]]*\]/gi, '').replace(/\(\s*(see [^)]*|\d+(\.\d+)*(\s*,\s*\d+(\.\d+)*)*)\s*\)/gi, '')
    .replace(/\s+([.,;:])/g, '$1').replace(/\s{2,}/g, ' ').trim();
  let head = '';
  const caps = /^(WARNING:?\s*)?([A-Z][A-Z0-9 ,'&/()-]{6,}?)(?=\s+[A-Z][a-z])/.exec(t); // ALL-CAPS heading at the start
  if (caps) { head = sentence(caps[2].trim()); t = t.slice(caps[0].length).trim(); }
  const parts = t
    .replace(/\s*[•●▪■]\s*/g, '\n• ')
    .replace(/\s(\d{1,2}\.\d{1,2})\s+(?=[A-Z])/g, '\n')                          // "17.1 General Information"
    .replace(/\s(\d{1,2}\.)\s+(?=[A-Z])/g, '\n$1 ')                                // "2. Serotonin syndrome"
    .replace(/(^|\n\d{1,2}\.\s+|[A-Za-z\])]\.\s+|\)\s+)([A-Z][A-Za-z0-9 ,'/()-]{2,70}?):\s+/g, (m, a, term) => term.split(' ').length > 5 ? m : /^\n\d/.test(a) ? `\n§${a.trim()} ${term}§ ` : `${a}\n§${term}§ `)
    .split('\n').map(x => x.trim()).filter(Boolean);
  const out = [];
  for (const p of parts) {
    if (p.startsWith('• ')) { out.push(`<li>${esc(p.slice(2))}</li>`); continue; }
    let lead = '', body = p;
    const m = /^§([^§]+)§\s*/.exec(p); if (m) { lead = `<b>${esc(m[1])}:</b> `; body = p.slice(m[0].length); }
    // split long paragraphs into chunks of two or three sentences
    const sents = body.match(/[^.!?]+(?:[.!?]+(?=\s+[A-Z(]|$)|$)/g) || [body];
    let cur = lead;
    for (const x of sents) { cur += esc(x.trim()) + ' '; if (cur.length > 280) { out.push(`<p>${cur.trim()}</p>`); cur = ''; } }
    if (cur.trim()) out.push(`<p>${cur.trim()}</p>`);
  }
  const html = out.join('').replace(/(<li>.*?<\/li>)+/g, x => `<ul>${x}</ul>`);
  return (head ? `<p class="lh">${esc(head)}</p>` : '') + html;
}

function about(id) {
  const m = DD.get().meds.find(x => x.id === id); if (!m) return;
  const L = m.label;
  if (!L) {
    sheet(`<p class="rep-k">About this med</p><h2 id="sc-t">${esc(m.name)}${m.dose ? ' ' + esc(m.dose) : ''}</h2><p class="muted">There's no label information saved for this med yet. Look it up in the FDA's database to see its warnings, side effects and directions here, even offline. Vitamins and supplements usually aren't in it.</p>
    <div class="acts"><button class="btn" data-sc="find" data-id="${esc(id)}">Look it up</button></div>`);
    return;
  }
  const boxed = L.sections.find(s => s[0] === 'Boxed warning'), rest = L.sections.filter(s => s !== boxed);
  sheet(`<p class="rep-k">About this med</p><h2 id="sc-t">${esc(m.name)}${m.dose ? ' ' + esc(m.dose) : ''}</h2>
  ${L.generic && plain(L.generic) !== plain(m.name) ? `<p class="muted">${esc(title(plain(L.generic)))}</p>` : ''}
  ${boxed ? `<div class="boxed"><b class="bw">⚠︎ Boxed warning</b>${readable(boxed[1], true)}</div>` : ''}
  ${L.guide ? `<h3 class="sech">From the Medication Guide</h3><p class="muted">The plain-language guide for patients.</p>
  <div class="secs">${L.guide.map(([t, x], i) => `<details${i === 0 ? ' open' : ''}><summary>${esc(t)}</summary><div class="sx">${readable(x)}</div></details>`).join('')}</div>
  <details class="pro"><summary>Prescribing details (written for doctors)</summary><div class="secs">${rest.map(([t, x]) => `<details><summary>${esc(t)}</summary><div class="sx">${readable(x)}</div></details>`).join('')}</div></details>`
  : `<div class="secs">${rest.map(([t, x]) => `<details><summary>${esc(t)}</summary><div class="sx">${readable(x)}</div></details>`).join('') || '<p>No details in this label.</p>'}</div>`}
  ${(() => { const c = hitCards(checkAgainst(m, DD.get().meds), m.name); return c ? `<h3 class="sech">With your other meds</h3><p class="muted">What the labels say. Ask your pharmacist if you haven't already.</p>${c}` : ''; })()}
  ${L.updated && daysSince(L.updated) <= 45 ? `<p class="sc-status">The FDA updated this label${L.eff ? ` (revised ${esc(L.eff)})` : ''}. What you see here is the new version.</p>` : ''}
  <p class="sc-note">From the FDA label${L.eff ? ` revised ${esc(L.eff)}` : ''}, last checked ${esc(L.checked || L.at)}. Sections are shortened.${L.setId ? ` <a href="https://dailymed.nlm.nih.gov/dailymed/lookup.cfm?setid=${encodeURIComponent(L.setId)}" target="_blank" rel="noopener">Read the full label on DailyMed</a>.` : ''} This isn't medical advice: follow your prescriber and pharmacist, and ask them about anything here.</p>
  <div class="acts" style="justify-content:center"><button class="btn ghost" data-sc="find" data-id="${esc(id)}">Update label</button></div>`);
}

// ---- "Can I take this?" ----
// Nothing here is saved: the result lives on screen until you close it.
let checked = null;
function showCheck(r) {
  checked = r;
  const meds = DD.get().meds, x = { id: '', name: r.name, label: r.label };
  const rows = checkAgainst(x, meds), cards = hitCards(rows, r.name);
  const unchecked = meds.filter(m => !m.label).map(m => m.name);
  const sub = r.generic && plain(r.generic) !== plain(r.name) ? r.generic : (r.label?.generic && plain(r.label.generic) !== plain(r.name) ? title(plain(r.label.generic)) : '');
  sheet(`<p class="rep-k">Quick check</p><h2 id="sc-t">${esc(r.name)}${r.dose ? ' ' + esc(r.dose) : ''}</h2>${sub ? `<p class="muted">${esc(sub)}</p>` : ''}
  ${!meds.length ? '<p class="muted">Add your meds first, so there\'s something to check it against.</p>'
    : !r.label ? '<div class="ck"><b>No label to check</b><p>The FDA has no label text for this one, so there\'s nothing to compare. Ask your pharmacist.</p></div>'
    : cards ? `<p class="ck-lead">⚠︎ ${rows.filter(x => x.hits.length).length === 1 ? 'One of your meds comes' : 'Some of your meds come'} up. Ask your pharmacist or doctor before taking it.</p>${cards}`
    : `<div class="ck ok"><b>Nothing found</b><p>Neither its label nor your ${meds.length === 1 ? 'med\'s' : `${meds.length} meds'`} labels mention each other.</p></div>`}
  ${unchecked.length && r.label ? `<p class="muted">Not checked, no label saved: ${esc(unchecked.join(', '))}.</p>` : ''}
  <p class="sc-note">This only searches the FDA label text on your device. It can miss things, and a mention isn't always a problem. It isn't medical advice: a pharmacist can check for free.</p>
  <div class="acts"><button class="btn" data-sc="check">Check another</button>${r.label ? '<button class="btn ghost" data-sc="sometimes">Add to Sometimes I take</button>' : ''}</div>`, 'data-sc="check"');
}

function open(attachTo = null, check = false) { state = { busy: false, status: '', results: [], err: '', attachTo, check }; renderScan(); if (!attachTo) startCam(); }
document.addEventListener('click', e => {
  const b = e.target.closest('[data-sc]'); if (!b) return;
  const a = b.dataset.sc;
  if (a === 'close') close();
  else if (a === 'pick') pick(+b.dataset.i);
  else if (a === 'cam') startCam();
  else if (a === 'about') { const id = b.dataset.id; stopCam(); about(id); }
  else if (a === 'check') { stopCam(); open(null, true); }
  else if (a === 'sometimes' && checked) { const r = checked; close(); DD.openMedForm({ name: r.name, dose: r.dose, note: r.form, label: r.label, prn: true }); }
  else if (a === 'find') { open(b.dataset.id); const v = $('#sc-q').value.trim(); if (v) run(() => searchName(v)); }
  else if (a === 'search') { const v = $('#sc-q').value.trim(); if (v) { stopCam(); run(() => searchName(v)); } }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.id === 'sc-q') { e.preventDefault(); $('[data-sc=search]').click(); }
  if (e.key === 'Escape' && $('.sheet.scan')) close();
});
document.addEventListener('change', e => { if (e.target.id === 'sc-file' && e.target.files[0]) fromPhoto(e.target.files[0]); });
document.addEventListener('visibilitychange', () => { if (document.hidden) stopCam(); });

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
    const due = DD.get().meds.filter(m => m.label && m.label.setId && (m.label.fmt !== FMT || daysSince(m.label.checked || m.label.at) >= REFRESH_DAYS)).slice(0, PER_VISIT);
    for (const m of due) {
      const r = (await fda(`/label.json?search=${q(`set_id:"${m.label.setId}"`)}&limit=1`).catch(() => null));
      if (r === null) break; // offline or FDA down: try another day
      const cur = DD.get().meds.find(x => x.id === m.id); if (!cur || !cur.label) continue;
      if (r[0]) {
        const fresh = await enrich(labelFrom(r[0])).catch(() => labelFrom(r[0]));
        if (fresh.ver !== cur.label.ver) DD.setLabel(m.id, Object.assign(fresh, { updated: today() }), true);
        else if (cur.label.fmt !== FMT) DD.setLabel(m.id, Object.assign(fresh, { updated: cur.label.updated }), true);
        else DD.setLabel(m.id, Object.assign({}, cur.label, { checked: today() }), true);
      } else DD.setLabel(m.id, Object.assign({}, cur.label, { checked: today() }), true);
    }
  } finally { refreshing = false; }
}
const kick = () => setTimeout(refreshLabels, 4000);
if (window.DD_READY) kick(); else document.addEventListener('dd-ready', kick, { once: true });
document.addEventListener('visibilitychange', () => { if (!document.hidden) kick(); });

// Meds whose labels mention another of your meds, for a note on the list.
function flags(meds) {
  const out = {};
  for (const m of meds) { const h = checkAgainst(m, meds).filter(r => r.hits.length); if (h.length) out[m.id] = h.map(r => r.med.name); }
  return out;
}
window.DDScan = { open, about, check: () => open(null, true), flags, _test: { prep, drugName, readText: (c, p) => readText(c, p), fixText: t => names().then(() => fixText(t)), parseLabel: t => names().then(() => parseLabel(t)), vote, strengthOk, amount, rxInfo, between, checkAgainst, lookFor, enrich, searchName, guideFrom, readable, fromCode, refreshLabels, fromText, drugName, ndcInText, ndcFrom, productNdcs, byNdc, byNames, nameWords, strengthIn, labelFrom, readBarcode, shrink } };
}
