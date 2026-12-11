'use strict';
// Accounts and end-to-end encrypted sync.
// You sign in with your email (a one-time code, no password). Face ID is an optional shortcut.
// Your data is encrypted on this phone with a random data key (DEK) before it is uploaded.
// The server only ever holds the DEK in wrapped (encrypted) form:
//   - per Face ID passkey, wrapped with a secret only that passkey can produce (WebAuthn PRF);
//   - with your recovery key, if you create one (the key itself never leaves your phone);
//   - briefly, encrypted to a new phone you approve from this one (ECDH key exchange).
{
const CONSENT_VERSION = '2026-12-beta';
const te = new TextEncoder(), td = new TextDecoder();
const PRF_SALT = te.encode('daily-dose/prf/v1');
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
const rand = n => crypto.getRandomValues(new Uint8Array(n));
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---- crypto ----
async function hkdfKey(secret, info) {
  const base = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: te.encode('daily-dose'), info: te.encode(info) }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function hkdfBits(secret, info) {
  const base = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: te.encode('daily-dose'), info: te.encode(info) }, base, 256));
}
async function seal(key, bytes) { const iv = rand(12); return { iv: b64u(iv), ct: b64u(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes)) }; }
async function open(key, box) { return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(box.iv) }, key, unb64u(box.ct))); }
const wrapStr = async (key, raw) => JSON.stringify(await seal(key, raw));
const unwrapStr = async (key, s) => open(key, JSON.parse(s));
const importDek = raw => crypto.subtle.importKey('raw', raw, 'AES-GCM', true, ['encrypt', 'decrypt']);

// Recovery key: 20 random bytes shown as 8 groups of 4 letters/digits.
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
function rkToText(bytes) {
  let bits = '', out = '';
  for (const b of bytes) bits += b.toString(2).padStart(8, '0');
  for (let i = 0; i < bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)];
  return out.match(/.{1,4}/g).join('-');
}
function rkFromText(text) {
  const clean = text.toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1').replace(/U/g, 'V').replace(/[^0-9A-Z]/g, '');
  if (clean.length !== 32) return null;
  let bits = '';
  for (const c of clean) { const v = B32.indexOf(c); if (v < 0) return null; bits += v.toString(2).padStart(5, '0'); }
  return Uint8Array.from(bits.slice(0, 160).match(/.{8}/g), b => parseInt(b, 2));
}

// ---- passkeys (WebAuthn) ----
const passkeysOK = () => !!(window.PublicKeyCredential && navigator.credentials);
function creationOptions(o) {
  return {
    ...o, challenge: unb64u(o.challenge), user: { ...o.user, id: unb64u(o.user.id) },
    excludeCredentials: (o.excludeCredentials || []).map(c => ({ ...c, id: unb64u(c.id) })),
    extensions: { ...(o.extensions || {}), prf: { eval: { first: PRF_SALT } } },
  };
}
function requestOptions(o, credId) {
  return {
    ...o, challenge: unb64u(o.challenge),
    allowCredentials: credId ? [{ type: 'public-key', id: unb64u(credId) }] : (o.allowCredentials || []).map(c => ({ ...c, id: unb64u(c.id) })),
    extensions: { prf: { eval: { first: PRF_SALT } } },
  };
}
function regJSON(c) {
  return { id: c.id, rawId: b64u(c.rawId), type: c.type, authenticatorAttachment: c.authenticatorAttachment ?? undefined, clientExtensionResults: {},
    response: { clientDataJSON: b64u(c.response.clientDataJSON), attestationObject: b64u(c.response.attestationObject), transports: c.response.getTransports ? c.response.getTransports() : [] } };
}
function authJSON(c) {
  return { id: c.id, rawId: b64u(c.rawId), type: c.type, authenticatorAttachment: c.authenticatorAttachment ?? undefined, clientExtensionResults: {},
    response: { clientDataJSON: b64u(c.response.clientDataJSON), authenticatorData: b64u(c.response.authenticatorData), signature: b64u(c.response.signature), userHandle: c.response.userHandle ? b64u(c.response.userHandle) : undefined } };
}
const prfOf = c => { const r = c.getClientExtensionResults?.().prf?.results?.first; return r ? new Uint8Array(r) : null; };
// Ask the passkey for its PRF secret (one more Face ID). The challenge is local: this proves nothing to the server.
async function prfFor(credId) {
  const c = await navigator.credentials.get({ publicKey: requestOptions({ challenge: b64u(rand(32)), userVerification: 'required', timeout: 60000 }, credId) });
  return prfOf(c);
}

// ---- device approval (ECDH P-256) ----
const ECDH = { name: 'ECDH', namedCurve: 'P-256' };
async function ecdhKey(priv, pubB64) {
  const pub = await crypto.subtle.importKey('raw', unb64u(pubB64), ECDH, false, []);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, priv, 256));
  return hkdfKey(bits, 'pair-wrap');
}
// A short number both phones show, so you can tell your request wasn't swapped for someone else's.
async function matchCode(pubB64) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', unb64u(pubB64)));
  const n = String(((h[0] << 16) | (h[1] << 8) | h[2]) % 1e6).padStart(6, '0');
  return n.slice(0, 3) + ' ' + n.slice(3);
}

// ---- server ----
async function api(method, path, data) {
  const res = await fetch(path, { method, credentials: 'same-origin', headers: data ? { 'content-type': 'application/json' } : {}, body: data ? JSON.stringify(data) : undefined });
  let out = {};
  try { out = await res.json(); } catch (e) { /* empty */ }
  if (!res.ok && res.status !== 409) { const err = new Error(out.error || 'Couldn\'t reach Daily Dose. Check your connection.'); err.status = res.status; throw err; }
  return { status: res.status, ...out };
}

// ---- local account state ----
let acct = { signedIn: false, version: 0, credId: null, lastSync: null, email: '' };
let info = {};               // from /api/me
let dek = null, busy = false, msg = '', view = '', pendingRk = null, dirty = false, timer = null, locked = false;
let form = { email: '', screenCode: '' };
let onboarding = false;     // just signed up: show the optional extras before entering the app
let pairing = null;          // { id, token, priv, code, signedOut } while this device waits for approval
const saveAcct = () => DDStore.set('acct', acct).catch(() => {});
async function setDek(raw) { dek = await importDek(raw); await DDStore.set('dek', dek); }
const rawDek = async () => new Uint8Array(await crypto.subtle.exportKey('raw', dek));
async function refreshInfo() { try { info = await api('GET', '/api/me'); if (info.email) acct.email = info.email; } catch (e) { /* offline */ } }

// ---- sync ----
function merge(local, remote) {
  // The copy that has settled more days wins the streak counters; on a tie, the one with more history.
  const score = x => [x.lastEval || '', String((x.hist || []).length).padStart(6, '0'), String(x.streak || 0).padStart(6, '0')].join('|');
  const base = score(remote) >= score(local) ? remote : local;
  const out = JSON.parse(JSON.stringify(base));
  const medsFrom = (remote.medsAt || 0) > (local.medsAt || 0) ? remote : local;
  out.meds = medsFrom.meds; out.medsAt = medsFrom.medsAt || 0;
  out.log = {};
  for (const src of [remote.log || {}, local.log || {}]) for (const [d, m] of Object.entries(src)) out.log[d] = Object.assign({}, out.log[d], m);
  out.prnLog = {};
  for (const src of [remote.prnLog || {}, local.prnLog || {}]) for (const [d, ids] of Object.entries(src)) for (const [id, ts] of Object.entries(ids)) {
    const day = out.prnLog[d] = out.prnLog[d] || {}; day[id] = [...new Set([...(day[id] || []), ...ts])].sort((a, b) => a - b);
  }
  out.prnN = {};
  for (const src of [remote.prnN || {}, local.prnN || {}]) for (const [d, ids] of Object.entries(src)) for (const [id, c] of Object.entries(ids)) {
    const day = out.prnN[d] = out.prnN[d] || {}; day[id] = Object.assign({}, day[id], c);
  }
  for (const k of ['shares', 'following']) {
    const m = new Map();
    for (const x of [...(remote[k] || []), ...(local[k] || [])]) { const y = m.get(x.id); m.set(x.id, y && y.gone ? y : x); }
    out[k] = [...m.values()];
  }
  out.celebrated = [local.celebrated || '', remote.celebrated || ''].sort().pop();
  out.days = Object.assign({}, remote.days || {}, local.days || {}, base.days || {});
  for (const k of ['repSeen', 'yearSeen']) out[k] = [local[k] || '', remote[k] || ''].sort().pop();
  return out;
}
async function pull() {
  const r = await api('GET', '/api/data');
  if (r.version > acct.version && r.data) {
    const remote = JSON.parse(td.decode(await open(dek, r.data)));
    const merged = merge(DD.get(), remote);
    DD.replace(merged);
    acct.version = r.version;
    dirty = JSON.stringify(merged) !== JSON.stringify(remote) || dirty;
  } else if (r.version > acct.version) acct.version = r.version;
  if (r.version === 0) dirty = true;
}
async function push() {
  for (let tries = 0; tries < 3 && dirty; tries++) {
    const data = await seal(dek, te.encode(JSON.stringify(DD.get())));
    dirty = false;
    const r = await api('PUT', '/api/data', { base: acct.version, data });
    if (r.status === 409) { dirty = true; await pull(); continue; }
    acct.version = r.version;
  }
}
let syncing = null;
async function sync() {
  if (!acct.signedIn || !dek || !navigator.onLine) return;
  if (syncing) return syncing;
  syncing = (async () => {
    try { await pull(); await push(); acct.lastSync = Date.now(); msg = ''; publishShares(); refreshFollowing(); }
    catch (e) {
      if (e.status === 401) { acct.signedIn = false; msg = 'You were signed out. Sign in again to keep syncing.'; }
      else msg = 'Last sync failed. It will retry automatically.';
    }
    await saveAcct(); syncing = null; render();
  })();
  return syncing;
}

// ---- email sign-in ----
async function emailStart(again) {
  const e = again ? form.email : ($('#em')?.value || '').trim();
  if (!e) { msg = 'Enter your email address.'; return; }
  form.email = e;
  const r = await api('POST', '/api/email/start', { email: e });
  if (r.emailOff) { view = 'approve-signin'; msg = ''; return; }
  form.screenCode = r.screenCode || '';
  view = 'code'; msg = again ? 'New code sent.' : '';
}
async function emailVerify(withConsent) {
  const code = withConsent ? form.code : ($('#code')?.value || '');
  form.code = code;
  if (withConsent && !$('#consent')?.checked) { msg = 'Please tick the box to agree first.'; return; }
  const r = await api('POST', '/api/email/verify', { email: form.email, code, consent: withConsent ? CONSENT_VERSION : undefined });
  if (r.needConsent) { view = 'consent'; msg = ''; return; }
  acct = { signedIn: true, version: 0, credId: null, lastSync: null, email: form.email };
  await saveAcct(); await refreshInfo();
  form = { email: '', screenCode: '' };
  if (r.created) {
    // Brand-new account (or one with nothing stored yet): this phone makes the data key.
    await setDek(rand(32)); onboarding = true; view = ''; msg = '';
    dirty = true; await sync();
  } else if (dek) { view = ''; await sync(); }
  else { view = 'unlock'; msg = ''; }
}

// ---- approve a new phone ----
// On the NEW phone: ask an existing phone for the key (and, if signed out, for sign-in).
async function pairStart() {
  const kp = await crypto.subtle.generateKey(ECDH, true, ['deriveBits']);
  const pub = b64u(await crypto.subtle.exportKey('raw', kp.publicKey));
  const signedOut = !acct.signedIn;
  const r = await api('POST', '/api/pair/start', { pub, email: signedOut ? form.email : undefined });
  pairing = { id: r.id, token: r.token, priv: kp.privateKey, code: await matchCode(pub), signedOut };
  view = 'waiting'; msg = ''; render();
  const until = Date.now() + 10 * 60e3;
  while (pairing && pairing.id === r.id && Date.now() < until) {
    await sleep(2500);
    if (!pairing || pairing.id !== r.id) return;
    let s;
    try { s = await api('POST', '/api/pair/status', { id: r.id, token: r.token }); } catch (e) { continue; }
    if (s.status === 'pending') continue;
    const p = pairing; pairing = null;
    if (s.status !== 'approved') { view = acct.signedIn ? 'unlock' : 'approve-signin'; msg = s.status === 'denied' ? 'The request was declined on your other device.' : 'The request expired. Try again.'; return; }
    await setDek(await unwrapStr(await ecdhKey(p.priv, s.epub), s.wrap));
    if (p.signedOut) acct = { signedIn: true, version: 0, credId: null, lastSync: null, email: form.email };
    await saveAcct(); await refreshInfo();
    view = ''; msg = 'This device is approved and your data is unlocked.';
    await sync(); return;
  }
  if (pairing && pairing.id === r.id) { pairing = null; view = acct.signedIn ? 'unlock' : 'approve-signin'; msg = 'The request expired. Try again.'; }
}
// On the EXISTING phone: look for requests and ask the user.
const answered = new Set();
let asking = false;
async function checkRequests() {
  if (!acct.signedIn || !dek || asking || locked || document.hidden) return;
  let r; try { r = await api('GET', '/api/pair/pending'); } catch (e) { return; }
  const req = (r.requests || []).find(x => !answered.has(x.id));
  if (!req) return;
  asking = true;
  const code = await matchCode(req.pub);
  const dlg = document.createElement('div');
  dlg.className = 'dlg on'; dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-modal', 'true');
  dlg.innerHTML = `<div class="box"><h2>Approve a new device?</h2><p class="muted">A device is asking to sign in to your Daily Dose account and unlock your data. Only approve it if it's yours and it shows this number:</p><p class="mcode">${esc(code)}</p><div class="acts" style="justify-content:center"><button class="btn" data-x="yes">Approve</button><button class="btn ghost" data-x="no">Decline</button></div></div>`;
  document.body.appendChild(dlg);
  dlg.querySelector('[data-x=yes]').focus();
  const yes = await new Promise(res => dlg.addEventListener('click', e => { const b = e.target.closest('[data-x]'); if (b) res(b.dataset.x === 'yes'); }));
  dlg.remove(); answered.add(req.id);
  try {
    if (yes) {
      const kp = await crypto.subtle.generateKey(ECDH, true, ['deriveBits']);
      const epub = b64u(await crypto.subtle.exportKey('raw', kp.publicKey));
      await api('POST', '/api/pair/answer', { id: req.id, approve: true, epub, wrap: await wrapStr(await ecdhKey(kp.privateKey, req.pub), await rawDek()) });
      DD.toast('New device approved.');
    } else { await api('POST', '/api/pair/answer', { id: req.id, approve: false }); DD.toast('Request declined.'); }
  } catch (e) { DD.toast(e.message); }
  asking = false;
}

// ---- recovery key ----
async function makeRecovery() {
  const rk = rand(20);
  await api('POST', '/api/recovery/set', { rauth: b64u(await hkdfBits(rk, 'recovery-auth')), rwrap: await wrapStr(await hkdfKey(rk, 'recovery-wrap'), await rawDek()) });
  pendingRk = rkToText(rk); await DDStore.set('pendingRk', pendingRk);
  await refreshInfo(); view = ''; msg = '';
}
async function useRecovery() {
  const rk = rkFromText($('#rkin')?.value || '');
  if (!rk) { msg = 'That doesn\'t look like a recovery key. It has 32 letters and numbers.'; return; }
  const r = await api('POST', '/api/login/recovery', { rauth: b64u(await hkdfBits(rk, 'recovery-auth')) });
  let raw;
  try { raw = await unwrapStr(await hkdfKey(rk, 'recovery-wrap'), r.rwrap); } catch (e) { msg = 'That recovery key didn\'t unlock the data.'; return; }
  await setDek(raw);
  acct.signedIn = true; locked = false; await saveAcct(); await refreshInfo();
  view = ''; msg = 'Unlocked.'; await sync();
}

// ---- optional Face ID ----
async function linkPasskey(credId, prf) {
  try { prf = prf || await prfFor(credId); } catch (e) { prf = null; }
  if (!prf) return false;
  await api('POST', '/api/cred/wrap', { credId, wrap: await wrapStr(await hkdfKey(prf, 'passkey-wrap'), await rawDek()) });
  return true;
}
async function addFaceId() {
  const { cid, options } = await api('POST', '/api/reg/options', {});
  const cred = await navigator.credentials.create({ publicKey: creationOptions(options) });
  const { credId } = await api('POST', '/api/reg/verify', { cid, response: regJSON(cred) });
  acct.credId = credId; if (acct.lock == null) acct.lock = 5; await saveAcct(); await DDStore.set('awayAt', Date.now()).catch(() => {});
  const unlocks = await linkPasskey(credId, prfOf(cred));
  await refreshInfo();
  msg = unlocks ? 'Face ID is on. It signs you in and unlocks your data, including on new iPhones with the same Apple Account.' : 'Face ID sign-in is on for this device.';
}
async function faceIdSignIn() {
  const { cid, options } = await api('POST', '/api/login/options', {});
  const cred = await navigator.credentials.get({ publicKey: requestOptions(options) });
  const r = await api('POST', '/api/login/verify', { cid, response: authJSON(cred) });
  acct = { signedIn: true, version: 0, credId: r.credId, lastSync: null, email: '' };
  await saveAcct(); await refreshInfo();
  const prf = prfOf(cred);
  if (!dek && prf && r.wrap) { try { await setDek(await unwrapStr(await hkdfKey(prf, 'passkey-wrap'), r.wrap)); } catch (e) { /* fall through */ } }
  if (!dek) { view = 'unlock'; msg = 'Signed in. Unlock your data on this device once.'; return; }
  view = ''; await sync();
}

// ---- auto-lock: after time away, ask for Face ID before showing anything ----
// Per device. Needs Face ID on this device, since the other ways in (approval from another device, recovery key)
// are too slow for every open. Unlocking is a real sign-in checked by the server, with this device's passkey.
const LOCKS = [[0, 'Immediately'], [1, '1 minute'], [5, '5 minutes'], [15, '15 minutes'], [60, '1 hour'], [-1, 'Off']];
const lockMins = () => acct.credId ? (acct.lock ?? 5) : -1;
const lockable = () => acct.signedIn && dek && !onboarding && lockMins() >= 0;
async function noteAway() { if (lockable()) { await DDStore.set('awayAt', Date.now()).catch(() => {}); if (lockMins() === 0) { locked = true; render(); } } }
async function checkLock() {
  if (!lockable() || locked) return;
  const away = await DDStore.get('awayAt').catch(() => null);
  if (!away || Date.now() - away >= lockMins() * 60000) { locked = true; msg = ''; render(); }
}
async function unlockFaceId() {
  const { cid, options } = await api('POST', '/api/login/options', {});
  const cred = await navigator.credentials.get({ publicKey: requestOptions(options, acct.credId) });
  await api('POST', '/api/login/verify', { cid, response: authJSON(cred) });
  locked = false; msg = ''; view = ''; await DDStore.set('awayAt', Date.now()).catch(() => {});
  sync();
}

// ---- sign out / delete ----
async function signOut() {
  await api('POST', '/api/logout', {}).catch(() => {});
  await clearLocal(); msg = 'Signed out. Your meds and history stay on this device.';
}
async function deleteAccount() {
  await api('DELETE', '/api/account');
  await clearLocal(); msg = 'Account deleted. Everything stored on our server is gone. Your data on this device is untouched.';
}
async function clearLocal() {
  for (const k in seen) delete seen[k]; famView = ''; follow = null;
  acct = { signedIn: false, version: 0, credId: null, lastSync: null, email: '' }; dek = null; pendingRk = null; view = ''; locked = false; info = {}; pairing = null; onboarding = false;
  await Promise.all([DDStore.del('dek'), DDStore.del('pendingRk'), saveAcct()]).catch(() => {});
}

// ---- family sharing ----
// Someone you trust (with their own account) asks to follow you. You approve on your phone, after checking the
// same number shows on both, like approving a new device. Your phone then gives them a separate share key (never
// your data key) and uploads a small summary encrypted with it: med names, doses and times for the last 14 days,
// and whether each was taken. They can't see anything else or change anything. Either of you can end it.
const shareKey = k => crypto.subtle.importKey('raw', unb64u(k), 'AES-GCM', false, ['encrypt', 'decrypt']);
const live = k => ((window.DD && DD.get()[k]) || []).filter(x => !x.gone);
const published = {};          // share id → { body, t } last uploaded from this device
async function publishShares(force) {
  if (!acct.signedIn || !dek || !navigator.onLine || !window.DD) return;
  const sh = live('shares'); if (!sh.length) return;
  const snap = DD.snapshot(), body = JSON.stringify(snap.days) + snap.streak;
  for (const x of sh) {
    const p = published[x.id];
    if (!force && p && p.body === body && Date.now() - p.t < 30 * 60e3) continue; // unchanged: refresh "updated" every half hour
    try { await api('PUT', '/api/share/data', { id: x.id, data: await seal(await shareKey(x.key), te.encode(JSON.stringify(snap))) }); published[x.id] = { body, t: Date.now() }; }
    catch (e) { if (e.status === 404) drop('shares', x.id); }
  }
}
function drop(k, id) { DD.update(S => { S[k] = (S[k] || []).map(x => x.id === id ? { id, gone: true } : x); }); }
// On the owner's phone: someone asked to follow.
const shareAnswered = new Set();
async function checkShareRequests() {
  if (!acct.signedIn || !dek || asking || locked || document.hidden) return;
  let r; try { r = await api('GET', '/api/share/pending'); } catch (e) { return; }
  const req = (r.requests || []).find(x => !shareAnswered.has(x.id));
  if (!req) return;
  asking = true;
  const code = await matchCode(req.pub);
  const dlg = document.createElement('div');
  dlg.className = 'dlg on'; dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-modal', 'true');
  dlg.innerHTML = `<div class="box"><h2>Share your doses?</h2><p class="muted"><b>${esc(req.email)}</b> is asking to see whether you've taken your doses: your med names, doses and times for the last 14 days. They can't change anything, and you can stop sharing any time in Settings. Only approve if you know them and their phone shows this number:</p><p class="mcode">${esc(code)}</p><div class="acts" style="justify-content:center"><button class="btn" data-x="yes">Share</button><button class="btn ghost" data-x="no">Decline</button></div></div>`;
  document.body.appendChild(dlg);
  dlg.querySelector('[data-x=no]').focus();
  const yes = await new Promise(res => dlg.addEventListener('click', e => { const b = e.target.closest('[data-x]'); if (b) res(b.dataset.x === 'yes'); }));
  dlg.remove(); shareAnswered.add(req.id);
  try {
    if (yes) {
      const sk = rand(32), kp = await crypto.subtle.generateKey(ECDH, true, ['deriveBits']);
      const epub = b64u(await crypto.subtle.exportKey('raw', kp.publicKey));
      await api('POST', '/api/share/answer', { id: req.id, approve: true, epub, wrap: await wrapStr(await ecdhKey(kp.privateKey, req.pub), sk) });
      DD.update(S => { S.shares = (S.shares || []).concat({ id: req.id, email: req.email, key: b64u(sk), at: Date.now() }); });
      await publishShares(true);
      DD.toast('Sharing with ' + req.email + '.');
    } else { await api('POST', '/api/share/answer', { id: req.id, approve: false }); DD.toast('Request declined.'); }
  } catch (e) { DD.toast(e.message); }
  asking = false; render();
}
// On the caregiver's phone: ask to follow someone, then wait for them to approve.
let famView = '', famMsg = '', follow = null;   // follow: { id, token, priv, code, email, label } while waiting
const seen = {};                                  // share id → { snap, updated } or { err }
async function followStart() {
  const e = ($('#fem')?.value || '').trim(), label = ($('#flabel')?.value || '').trim().slice(0, 40);
  if (!e) { famMsg = 'Enter their email address.'; return; }
  if (e.toLowerCase() === (acct.email || info.email || '').toLowerCase()) { famMsg = 'That\'s your own email. Enter the email they use for Daily Dose.'; return; }
  const kp = await crypto.subtle.generateKey(ECDH, true, ['deriveBits']);
  const pub = b64u(await crypto.subtle.exportKey('raw', kp.publicKey));
  const r = await api('POST', '/api/share/request', { email: e, pub });
  follow = { id: r.id, token: r.token, priv: kp.privateKey, code: await matchCode(pub), email: e, label };
  famView = 'fwait'; famMsg = ''; render();
  const until = Date.now() + 10 * 60e3, id = r.id;
  while (follow && follow.id === id && Date.now() < until) {
    await sleep(2500);
    if (!follow || follow.id !== id) return;
    let st; try { st = await api('POST', '/api/share/status', { id, token: r.token }); } catch (err) { continue; }
    if (st.status === 'pending') continue;
    const f = follow; follow = null;
    if (st.status !== 'approved') { famView = 'follow'; famMsg = st.status === 'expired' ? 'The request expired. Check the email they use for Daily Dose and try again.' : 'The request was declined.'; return; }
    const key = await unwrapStr(await ecdhKey(f.priv, st.epub), st.wrap);
    DD.update(S => { S.following = (S.following || []).concat({ id, email: f.email, label: f.label, key: b64u(key), at: Date.now() }); });
    famView = ''; famMsg = ''; DD.toast('You can now see ' + (f.label || f.email) + '\'s doses.');
    await refreshFollowing(); return;
  }
  if (follow && follow.id === id) { follow = null; famView = 'follow'; famMsg = 'The request expired. Check the email they use for Daily Dose and try again.'; }
}
async function refreshFollowing() {
  if (!acct.signedIn || !dek || !navigator.onLine || !window.DD) return;
  for (const f of live('following')) {
    try {
      const r = await api('POST', '/api/share/view', { id: f.id });
      seen[f.id] = r.data ? { snap: JSON.parse(td.decode(await open(await shareKey(f.key), r.data))), updated: r.updated } : { waiting: true };
    } catch (e) { if (e.status === 404) seen[f.id] = { err: 'stopped' }; }
  }
  renderFollowing(); if (!$('#family')?.hidden) render();
}
const fmtM = m => { let h = Math.floor(m / 60); const mm = m % 60, ap = h < 12 ? 'am' : 'pm'; h = h % 12 || 12; return h + ':' + String(mm).padStart(2, '0') + ' ' + ap; };
const dayName = (k, t) => k === t ? 'Today' : (() => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }); })();
const ago = t => { const m = Math.round((Date.now() - t) / 60000); return m < 2 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' days ago'; };
const nameOf = f => f.label || f.email;
function todayLine(v) {
  if (!v) return 'Loading…';
  if (v.err) return 'They stopped sharing with you.';
  if (v.waiting) return 'Nothing shared yet. It appears once their phone syncs.';
  const d0 = v.snap.days[0], t = DD.today();
  if (d0.d !== t) return `Their phone hasn't synced today. Last update ${ago(v.updated)}.`;
  const n = d0.doses.length, k = d0.doses.filter(x => x.k != null).length;
  return (n ? `${k} of ${n} dose${n === 1 ? '' : 's'} taken today` : 'Nothing scheduled today') + ` · updated ${ago(v.updated)}`;
}
function renderFollowing() {
  const el = $('#following'); if (!el) return;
  const fs = acct.signedIn && dek ? live('following') : [];
  el.innerHTML = fs.map(f => `<div class="fcard"><div><b>${esc(nameOf(f))}</b><p>${esc(todayLine(seen[f.id]))}</p></div><button class="btn ghost small" data-fview="${esc(f.id)}">See doses</button></div>`).join('');
}
function showFollowed(id) {
  const f = live('following').find(x => x.id === id), v = seen[id]; if (!f) return;
  const el = $('#rep');
  let body = `<p class="rep-k">Family sharing</p><h2 id="rep-t">${esc(nameOf(f))}</h2>`;
  if (!v || v.err || v.waiting) body += `<p class="muted">${esc(todayLine(v))}</p>`;
  else {
    const s = v.snap, t = DD.today();
    body += `<p class="muted">Updated ${esc(ago(v.updated))}. Doses show as taken once their phone syncs. Times are their phone's time.${s.streak ? ` Streak: ${s.streak} day${s.streak === 1 ? '' : 's'}.` : ''}</p>`;
    const status = (x, d, i) => x.k != null ? `<span class="fok">✓ Taken ${fmtM(x.k)}</span>` : i === 0 && s.atM <= x.e ? `<span>Due ${fmtM(x.s)}${x.e > x.s ? '–' + fmtM(x.e) : ''}</span>` : `<span class="fmiss">Not marked taken</span>`;
    s.days.forEach((d, i) => {
      if (!d.doses.length && !d.some.length) return;
      if (i === 0) body += `<h3 class="fday">${esc(dayName(d.d, t))}</h3><ul class="flist">${d.doses.map(x => `<li><b>${esc(x.n)} ${esc(x.d)}</b>${status(x, d, i)}</li>`).join('')}${d.some.map(x => `<li><b>${esc(x.n)} ${esc(x.d)}</b><span>Took ${x.k.map((t, j) => (x.c && x.c[j] > 1 ? x.c[j] + ' at ' : '') + fmtM(t)).join(', ')}</span></li>`).join('')}</ul>`;
      else {
        if (i === 1) body += `<h3 class="fday">Earlier</h3><ul class="flist">`;
        const n = d.doses.length, k = d.doses.filter(x => x.k != null).length, miss = d.doses.filter(x => x.k == null);
        body += `<li><b>${esc(dayName(d.d, t))}</b><span class="${k < n ? 'fmiss' : 'fok'}">${n ? (k === n ? `All ${n} taken` : `${k} of ${n} taken · missed ${esc(miss.map(x => x.n).join(', '))}`) : ''}${d.some.length ? `${n ? ' · ' : ''}${esc(d.some.map(x => x.n + ' ×' + (x.c ? x.c.reduce((a, b) => a + b, 0) : x.k.length)).join(', '))}` : ''}</span></li>`;
      }
    });
    if (s.days.length > 1) body += '</ul>';
  }
  el.innerHTML = `${sheetBar('id="rep-x"')}<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="rep-t">${body}</div>`;
  el.hidden = false; document.body.classList.add('noscroll'); el.scrollTop = 0; $('#rep-x').focus();
  const close = () => { el.hidden = true; el.innerHTML = ''; document.body.classList.remove('noscroll'); };
  $('#rep-x').onclick = close; el.onkeydown = e => { if (e.key === 'Escape') close(); };
}
document.addEventListener('click', e => { const b = e.target.closest('[data-fview]'); if (b) showFollowed(b.dataset.fview); });
function familyPanel() {
  const back = `<button class="backlink" data-a="famback"><svg width="10" height="16" viewBox="0 0 10 16" aria-hidden="true"><path d="M8 2L2 8l6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Back</span></button>`;
  const note = famMsg ? `<p class="acct-msg" role="status">${esc(famMsg)}</p>` : '';
  let h = '<h3>Family sharing</h3>';
  if (famView === 'fwait' && follow) return h + back + `<p style="margin:0">Ask <b>${esc(follow.email)}</b> to open Daily Dose. They'll be asked to share with you. Check their phone shows this number:</p><p class="mcode">${esc(follow.code)}</p><p class="muted" style="margin:0">Waiting for them to approve…</p>`;
  if (famView === 'follow') return h + back + `<p style="margin:0">Enter the email they use for Daily Dose. They'll be asked on their phone whether to share their doses with you.</p>
    <label for="fem">Their email</label><input id="fem" type="email" autocomplete="off" inputmode="email">
    <label for="flabel">Name to show <span class="muted">(optional)</span></label><input id="flabel" autocomplete="off" placeholder="e.g. Mom" maxlength="40">${note}
    <div class="acts"><button class="btn" data-a="followgo">Send request</button></div>`;
  const sh = live('shares'), fs = live('following');
  h += `<p class="muted" style="margin:0">Let someone you trust see whether you've taken your doses. They see your med names, doses and times for the last 14 days. Nothing else, and they can't change anything. It's end-to-end encrypted, so we can't read it.</p>${note}`;
  h += sh.length ? sh.map(x => `<div class="set"><span><b>${esc(x.email)}</b><br><span class="muted">Can see your doses</span></span><button class="btn ghost small" data-a="unshare" data-id="${esc(x.id)}">Stop sharing</button></div>`).join('')
    : `<p class="muted">To share with someone: ask them to tap <b>Follow someone</b> here in their Daily Dose Settings and enter your email. You'll approve it on this phone.</p>`;
  h += fs.map(f => `<div class="set"><span><b>${esc(nameOf(f))}</b><br><span class="muted">${esc(todayLine(seen[f.id]))}</span></span><span class="medb">${seen[f.id]?.err ? '' : `<button class="btn ghost small" data-fview="${esc(f.id)}">See doses</button>`}<button class="btn ghost small" data-a="unfollow" data-id="${esc(f.id)}">${seen[f.id]?.err ? 'Remove' : 'Stop'}</button></span></div>`).join('');
  return h + `<div class="acts"><button class="btn ghost" data-a="follow">Follow someone</button></div>`;
}
async function endShare(kind, b) {
  if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = 'Tap again'; return 'keep'; }
  const id = b.dataset.id;
  await api('POST', '/api/share/remove', { id }).catch(e => { if (e.status !== 404) throw e; });
  drop(kind, id); delete seen[id]; delete published[id]; renderFollowing();
  DD.toast(kind === 'shares' ? 'Stopped sharing.' : 'Stopped following.');
}

// ---- UI: the Account panel in Settings ----
const rkInput = '<label for="rkin">Recovery key</label><input id="rkin" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX">';
// Until you're signed in and your data is unlocked, the whole app is covered by a welcome screen.
let wasGated = null;
function render() {
  const gated = !acct.signedIn || !dek || onboarding || locked;
  document.body.classList.toggle('gated', gated);
  if (locked) { const r = $('#rep'); if (r && !r.hidden) { r.hidden = true; r.innerHTML = ''; document.body.classList.remove('noscroll'); } document.querySelectorAll('.dlg').forEach(d => d.remove()); $('#cel')?.classList.remove('on'); }
  document.body.classList.remove('booting');
  if (wasGated && !gated) { if (window.DD) { if (DD.view() !== 'today') DD.show('today'); } else if (location.hash !== '#today') location.hash = '#today'; window.scrollTo(0, 0); if (window.DDGarden) setTimeout(DDGarden.checkReports, 800); }
  wasGated = gated;
  const el = gated ? $('#gatebody') : $('#acct'), other = gated ? $('#acct') : $('#gatebody');
  if (other) other.innerHTML = '';
  if (!el) return;
  const note = msg ? `<p class="acct-msg" role="status">${esc(msg)}</p>` : '';
  const faceOK = passkeysOK();
  const extras = () => `<div class="set"><span><b>Recovery key</b><br><span class="muted">${info.hasRecovery ? 'Saved. You can make a new one, which replaces the old key.' : 'None yet. Without one, losing all your devices means losing your data.'}</span></span><button class="btn ${info.hasRecovery ? 'ghost' : ''} small" data-a="mkrk">${info.hasRecovery ? 'Replace' : 'Create'}</button></div>`
    + (faceOK ? `<div class="set"><span><b>Face ID sign-in</b><br><span class="muted">${acct.credId ? 'On for this device.' : 'Sign in with a glance instead of an email code.'}</span></span>${acct.credId ? '<span class="soon">On</span>' : '<button class="btn ghost small" data-a="addface">Turn on</button>'}</div>` : '');
  let h = gated ? '' : '<h3>Account &amp; sync</h3>';
  if (locked && view !== 'recover') {
    h += `<h2>Daily Dose is locked</h2><p style="margin:0">Signed in as <b>${esc(acct.email || info.email || '')}</b>. Unlock with Face ID to see your meds.</p>${note}
    <div class="acts"><button class="btn" data-a="unlock">Unlock with Face ID</button></div>
    <div class="links"><button class="linkbtn" data-a="userk">Use recovery key</button><button class="linkbtn" data-a="signout">Sign out</button></div>`;
  } else if (pendingRk) {
    h += `<p style="margin:0">This is your <b>recovery key</b>. If you ever lose all your devices, it's the only way back into your data. We can't reset it for you. Save it somewhere safe, like your password manager.</p>
    <p class="rk">${esc(pendingRk)}</p>
    <div class="acts"><button class="btn ghost" data-a="copyrk">Copy</button><button class="btn" data-a="rkdone">I've saved it</button></div>`;
  } else if (view === 'waiting' && pairing) {
    h += `<button class="backlink" data-a="cancelpair"><svg width="10" height="16" viewBox="0 0 10 16" aria-hidden="true"><path d="M8 2L2 8l6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Back</span></button><p style="margin:0">Open Daily Dose on your other device and approve the request. Check it shows this number:</p><p class="mcode">${esc(pairing.code)}</p><p class="muted" style="margin:0">Waiting for approval…</p>`;
  } else if (!acct.signedIn && view === 'code') {
    h += `<button class="backlink" data-a="back"><svg width="10" height="16" viewBox="0 0 10 16" aria-hidden="true"><path d="M8 2L2 8l6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Back</span></button><p style="margin:0">Enter the 6-digit code sent to <b>${esc(form.email)}</b>.</p>`
      + (form.screenCode ? `<p class="acct-msg">Email isn't connected yet, so here's your code: <b class="mono">${esc(form.screenCode)}</b></p>` : '')
      + `<label for="code">Code</label><input id="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6">${note}
    <div class="acts"><button class="btn" data-a="verify">Continue</button><button class="btn ghost" data-a="resend">Send a new code</button></div>`;
  } else if (!acct.signedIn && view === 'consent') {
    h += `<button class="backlink" data-a="back"><svg width="10" height="16" viewBox="0 0 10 16" aria-hidden="true"><path d="M8 2L2 8l6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Back</span></button><p style="margin:0">Welcome! Before we create your account:</p>
    <ul class="pts"><li>Your meds and dose history are encrypted on your device before they sync. We can't read them.</li><li>We store your email address to sign you in. Nothing else about you.</li><li>Reminders will only ever carry a random ID, never a med name.</li><li>We never sell or share your data. No ads, no trackers.</li><li>You can delete your account any time here in Settings.</li></ul>
    <label class="chk"><input type="checkbox" id="consent"> I agree to Daily Dose storing my encrypted health data this way.</label>${note}
    <div class="acts"><button class="btn" data-a="consent">Create my account</button></div>`;
  } else if (!acct.signedIn && view === 'approve-signin') {
    h += `<button class="backlink" data-a="back"><svg width="10" height="16" viewBox="0 0 10 16" aria-hidden="true"><path d="M8 2L2 8l6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Back</span></button><p style="margin:0">${info.emailOn ? 'Signing in' : 'Email sign-in codes aren\'t switched on yet. To sign in'} to <b>${esc(form.email)}</b> on this device, approve it from a device that's already signed in, or use your recovery key.</p>${note}
    <div class="acts"><button class="btn" data-a="pair">Approve from my other device</button><button class="btn ghost" data-a="userk">Use recovery key</button></div>`;
  } else if (view === 'recover') {
    h += `<button class="backlink" data-a="back"><svg width="10" height="16" viewBox="0 0 10 16" aria-hidden="true"><path d="M8 2L2 8l6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Back</span></button><p style="margin:0">Enter the recovery key you saved when you set up your account.</p>${rkInput}${note}
    <div class="acts"><button class="btn" data-a="recover">Unlock</button></div>`;
  } else if (acct.signedIn && (!dek || view === 'unlock')) {
    h += `<p style="margin:0">Signed in as <b>${esc(acct.email || info.email || '')}</b>. To unlock your meds and history on this device, choose one:</p>${note}
    <div class="acts"><button class="btn" data-a="pair">Approve from my other device</button>${faceOK && info.passkeys ? '<button class="btn ghost" data-a="faceid">Use Face ID</button>' : ''}<button class="btn ghost" data-a="userk">Use recovery key</button></div>
    <button class="linkbtn" data-a="signout">Sign out</button>`;
  } else if (acct.signedIn && onboarding) {
    h += `<h2>You're all set</h2><p style="margin:0">Your account is ready and encrypted sync is on. Two optional extras you can also set up later in Settings:</p>${note}${extras()}
    <div class="acts"><button class="btn" data-a="enter">Start using Daily Dose</button></div>`;
  } else if (acct.signedIn) {
    const when = acct.lastSync ? new Date(acct.lastSync).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'not yet';
    h += `<p style="margin:0">Signed in as <b>${esc(acct.email || info.email || '')}</b>. Encrypted sync is on. Last synced: ${esc(when)}.</p>${note}`;
    h += extras();
    if (faceOK) h += `<div class="set"><span><b>Auto-lock</b><br><span class="muted">${acct.credId ? 'Ask for Face ID when you come back after this long.' : 'Turn on Face ID sign-in to lock the app when you leave it.'}</span></span>${acct.credId ? `<select id="locksel" aria-label="Auto-lock" style="width:auto;flex:none;margin:0">${LOCKS.map(([v, t]) => `<option value="${v}"${v === lockMins() ? ' selected' : ''}>${t}</option>`).join('')}</select>` : ''}</div>`;
    h += `<div class="acts"><button class="btn ghost" data-a="sync">Sync now</button><button class="btn ghost" data-a="signout">Sign out</button></div>
    <div class="acts"><button class="btn danger" data-a="delete" id="delacct">Delete account</button></div>`;
  } else {
    const local = window.DD && DD.get().meds.length;
    h += `<h2>Sign in or sign up</h2><p class="muted" style="margin:0">Enter your email and we'll send you a 6-digit code. No password needed.${local ? ' The meds already on this device will be added to your account.' : ''}</p>
    <label for="em">Email</label><input id="em" type="email" autocomplete="email" inputmode="email" value="${esc(form.email)}">${note}
    <div class="acts"><button class="btn" data-a="email">Continue</button>${faceOK ? '<button class="btn ghost" data-a="faceid">Sign in with Face ID</button>' : ''}</div>
    <button class="linkbtn" data-a="userk">Use a recovery key</button>`;
  }
  el.innerHTML = h;
  const fam = $('#family');
  if (fam) { fam.hidden = gated || !acct.signedIn || !dek; fam.innerHTML = fam.hidden ? '' : familyPanel(); }
  renderFollowing();
}

let lastBtn = null;
const actions = {
  email: () => emailStart(false),
  resend: () => emailStart(true),
  verify: () => emailVerify(false),
  consent: () => emailVerify(true),
  back: () => { view = ''; msg = ''; pairing = null; },
  pair: pairStart,
  cancelpair: () => { pairing = null; view = acct.signedIn ? 'unlock' : ''; msg = ''; },
  userk: () => { view = 'recover'; msg = ''; },
  recover: useRecovery,
  mkrk: makeRecovery,
  faceid: faceIdSignIn,
  unlock: unlockFaceId,
  addface: addFaceId,
  sync: async () => { dirty = true; await sync(); if (!msg) DD.toast('Synced.'); },
  signout: signOut,
  copyrk: async () => { try { await navigator.clipboard.writeText(pendingRk); DD.toast('Recovery key copied.'); } catch (e) { DD.toast('Copy failed. Select the key and copy it.'); } },
  enter: () => { onboarding = false; msg = ''; },
  follow: () => { famView = 'follow'; famMsg = ''; },
  famback: () => { famView = ''; famMsg = ''; follow = null; },
  followgo: followStart,
  unshare: () => endShare('shares', lastBtn),
  unfollow: () => endShare('following', lastBtn),
  rkdone: async () => { pendingRk = null; await DDStore.del('pendingRk').catch(() => {}); },
  delete: async () => {
    const b = $('#delacct');
    if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = 'Tap again to delete your account for good'; return 'keep'; }
    await deleteAccount();
  },
};
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-acct] [data-a]'); if (!b) return;
  if (busy && b.dataset.a !== 'cancelpair' && b.dataset.a !== 'famback') return;
  lastBtn = b; busy = b.dataset.a !== 'pair' && b.dataset.a !== 'followgo'; b.disabled = true;
  try { const r = await actions[b.dataset.a](); if (r === 'keep') { busy = false; b.disabled = false; return; } }
  catch (err) {
    msg = err.name === 'NotAllowedError' || err.name === 'AbortError' ? 'Cancelled. Nothing was changed.'
      : err.name === 'InvalidStateError' ? 'Face ID is already set up for this account on this device.'
      : err.message || 'Something went wrong.';
    if (b.dataset.a === 'pair') { pairing = null; view = acct.signedIn ? 'unlock' : 'approve-signin'; }
    if (b.dataset.a === 'followgo') { follow = null; famView = 'follow'; famMsg = msg; msg = ''; }
  }
  busy = false; render();
});
document.addEventListener('change', async e => {
  if (e.target.id !== 'locksel') return;
  acct.lock = +e.target.value; await saveAcct(); await DDStore.set('awayAt', Date.now()).catch(() => {});
  DD.toast(acct.lock < 0 ? 'Auto-lock is off.' : acct.lock === 0 ? 'Locks as soon as you leave.' : 'Locks after ' + LOCKS.find(l => l[0] === acct.lock)[1] + ' away.');
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Enter') return;
  const id = e.target.id, a = { em: 'email', code: 'verify', rkin: 'recover', fem: 'followgo', flabel: 'followgo' }[id];
  if (a) { e.preventDefault(); $(`[data-acct] [data-a="${a}"]`)?.click(); }
});

window.DDSync = {
  render,
  changed() { if (!acct.signedIn || !dek) return; dirty = true; clearTimeout(timer); timer = setTimeout(sync, 1500); },
};

async function boot() {
  try {
    acct = Object.assign(acct, await DDStore.get('acct'));
    dek = (await DDStore.get('dek')) || null;
    pendingRk = (await DDStore.get('pendingRk')) || null;
  } catch (e) { /* storage unavailable: stay local-only */ }
  await checkLock();
  render();
  await refreshInfo();
  if (acct.signedIn && info.signedIn === false) { await clearLocal(); msg = 'You were signed out. Sign in again to keep syncing.'; }
  render();
  sync(); checkRequests(); checkShareRequests();
}
if (window.DD_READY) boot(); else document.addEventListener('dd-ready', boot, { once: true });
document.addEventListener('visibilitychange', () => { if (document.hidden) noteAway(); else { checkLock(); sync(); checkRequests(); checkShareRequests(); } });
window.addEventListener('pagehide', noteAway);
// while the app is open and unlocked, keep the last-seen time fresh (a save made while the page closes can be lost)
setInterval(() => { if (!document.hidden && lockable() && !locked) DDStore.set('awayAt', Date.now()).catch(() => {}); }, 20000);
window.addEventListener('online', () => sync());
setInterval(() => { checkRequests(); checkShareRequests(); }, 8000);
setInterval(() => { if (!document.hidden) { publishShares(); refreshFollowing(); } }, 5 * 60e3);
}
