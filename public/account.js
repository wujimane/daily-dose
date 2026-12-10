'use strict';
// Accounts and end-to-end encrypted sync.
// Your data is encrypted on this device with a random data key (DEK) before it is uploaded.
// The DEK is stored on the server only in wrapped (encrypted) form:
//   - once per passkey, wrapped with a secret only that passkey can produce (WebAuthn PRF), and
//   - once with your recovery key, which is shown to you once and never sent to the server.
{
const CONSENT_VERSION = '2026-12-beta';
const te = new TextEncoder(), td = new TextDecoder();
const PRF_SALT = te.encode('daily-dose/prf/v1');
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
const rand = n => crypto.getRandomValues(new Uint8Array(n));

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

// ---- server ----
async function api(method, path, data) {
  const res = await fetch(path, { method, credentials: 'same-origin', headers: data ? { 'content-type': 'application/json' } : {}, body: data ? JSON.stringify(data) : undefined });
  let out = {};
  try { out = await res.json(); } catch (e) { /* empty */ }
  if (!res.ok && res.status !== 409) { const err = new Error(out.error || 'Couldn\'t reach Daily Dose. Check your connection.'); err.status = res.status; throw err; }
  return { status: res.status, ...out };
}

// ---- local account state ----
let acct = { signedIn: false, version: 0, credId: null, lastSync: null };
let dek = null, busy = false, msg = '', mode = '', pendingRk = null, dirty = false, timer = null;
const saveAcct = () => DDStore.set('acct', acct).catch(() => {});

async function setDek(raw) { dek = await importDek(raw); await DDStore.set('dek', dek); }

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
  out.celebrated = [local.celebrated || '', remote.celebrated || ''].sort().pop();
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
    try { await pull(); await push(); acct.lastSync = Date.now(); msg = ''; }
    catch (e) {
      if (e.status === 401) { acct.signedIn = false; msg = 'You were signed out. Sign in again to keep syncing.'; }
      else msg = 'Last sync failed. It will retry automatically.';
    }
    await saveAcct(); syncing = null; render();
  })();
  return syncing;
}

// ---- flows ----
async function createAccount() {
  if (!$('#consent')?.checked) { msg = 'Please tick the box to agree first.'; return render(); }
  const raw = rand(32), rk = rand(20);
  const rauth = b64u(await hkdfBits(rk, 'recovery-auth'));
  const rwrap = await wrapStr(await hkdfKey(rk, 'recovery-wrap'), raw);
  const { cid, options } = await api('POST', '/api/reg/options', { mode: 'new' });
  const cred = await navigator.credentials.create({ publicKey: creationOptions(options) });
  const { credId } = await api('POST', '/api/reg/verify', { cid, mode: 'new', response: regJSON(cred), consent: CONSENT_VERSION, rauth, rwrap });
  await setDek(raw);
  acct = { signedIn: true, version: 0, credId, lastSync: null };
  pendingRk = rkToText(rk); await DDStore.set('pendingRk', pendingRk);
  await saveAcct();
  await linkPasskey(credId, raw, prfOf(cred));
  dirty = true; await sync();
}
// Store this passkey's wrapped copy of the data key so it can unlock your data on other devices.
async function linkPasskey(credId, raw, prf) {
  try { prf = prf || await prfFor(credId); } catch (e) { prf = null; }
  if (!prf) { msg = 'Signed in. This device can\'t unlock with Face ID alone, so keep your recovery key for new devices.'; return; }
  await api('POST', '/api/cred/wrap', { credId, wrap: await wrapStr(await hkdfKey(prf, 'passkey-wrap'), raw) });
}
async function signIn() {
  const { cid, options } = await api('POST', '/api/login/options', {});
  const cred = await navigator.credentials.get({ publicKey: requestOptions(options) });
  const r = await api('POST', '/api/login/verify', { cid, response: authJSON(cred) });
  acct = { signedIn: true, version: 0, credId: r.credId, lastSync: null };
  await saveAcct();
  const prf = prfOf(cred);
  if (prf && r.wrap) {
    try { await setDek(await unwrapStr(await hkdfKey(prf, 'passkey-wrap'), r.wrap)); } catch (e) { dek = null; }
  }
  if (!dek) { mode = 'unlock'; msg = 'Signed in. Enter your recovery key once to unlock your data on this device.'; return; }
  await sync();
}
async function recover(text, unlockOnly) {
  const rk = rkFromText(text || '');
  if (!rk) { msg = 'That doesn\'t look like a recovery key. It has 32 letters and numbers.'; return; }
  let rwrap;
  if (unlockOnly) { rwrap = (await api('POST', '/api/login/recovery', { rauth: b64u(await hkdfBits(rk, 'recovery-auth')) })).rwrap; }
  else {
    const r = await api('POST', '/api/login/recovery', { rauth: b64u(await hkdfBits(rk, 'recovery-auth')) });
    rwrap = r.rwrap; acct = { signedIn: true, version: 0, credId: null, lastSync: null };
  }
  let raw;
  try { raw = await unwrapStr(await hkdfKey(rk, 'recovery-wrap'), rwrap); } catch (e) { msg = 'That recovery key didn\'t unlock the data.'; return; }
  await setDek(raw); acct.signedIn = true; await saveAcct();
  if (unlockOnly && acct.credId) await linkPasskey(acct.credId, raw, null).catch(() => {});
  mode = acct.credId ? '' : 'addkey';
  msg = acct.credId ? '' : 'Unlocked. Add a passkey so next time Face ID is enough.';
  await sync();
}
async function addPasskey() {
  const { cid, options } = await api('POST', '/api/reg/options', { mode: 'add' });
  const cred = await navigator.credentials.create({ publicKey: creationOptions(options) });
  const { credId } = await api('POST', '/api/reg/verify', { cid, mode: 'add', response: regJSON(cred) });
  acct.credId = credId; await saveAcct();
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', dek));
  await linkPasskey(credId, raw, prfOf(cred));
  mode = ''; if (!msg) msg = 'Passkey added. Face ID will unlock your account on this device.';
}
async function signOut() {
  await api('POST', '/api/logout', {}).catch(() => {});
  await clearLocal(); msg = 'Signed out. Your meds and history stay on this phone.';
}
async function deleteAccount() {
  await api('DELETE', '/api/account');
  await clearLocal(); msg = 'Account deleted. Everything stored on our server is gone. Your data on this phone is untouched.';
}
async function clearLocal() {
  acct = { signedIn: false, version: 0, credId: null, lastSync: null }; dek = null; pendingRk = null; mode = '';
  await Promise.all([DDStore.del('dek'), DDStore.del('pendingRk'), saveAcct()]).catch(() => {});
}

// ---- UI (the Account panel in Settings) ----
function render() {
  const el = $('#acct'); if (!el) return;
  const note = msg ? `<p class="acct-msg" role="status">${esc(msg)}</p>` : '';
  let h = '<h3>Account &amp; sync</h3>';
  if (pendingRk) {
    h += `<p style="margin:0">Your account is ready. This is your <b>recovery key</b>. It's the only way back into your data if you lose your passkey, and we can't reset it for you. Save it somewhere safe, like your password manager.</p>
    <p class="rk" id="rk">${esc(pendingRk)}</p>
    <div class="acts"><button class="btn ghost" data-a="copyrk">Copy</button><button class="btn" data-a="rkdone">I've saved it</button></div>`;
  } else if (acct.signedIn && mode === 'unlock') {
    h += `${note}<label for="rkin">Recovery key</label><input id="rkin" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX">
    <div class="acts"><button class="btn" data-a="unlock">Unlock</button><button class="btn ghost" data-a="signout">Sign out</button></div>`;
  } else if (acct.signedIn) {
    const when = acct.lastSync ? new Date(acct.lastSync).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'not yet';
    h += `<p style="margin:0">Signed in. Your meds and history are encrypted on this phone before they sync. Last synced: ${esc(when)}.</p>${note}
    <div class="acts"><button class="btn ghost" data-a="sync">Sync now</button>${mode === 'addkey' || !acct.credId ? '<button class="btn" data-a="addkey">Add a passkey on this device</button>' : ''}<button class="btn ghost" data-a="signout">Sign out</button></div>
    <div class="acts"><button class="btn danger" data-a="delete" id="delacct">Delete account</button></div>`;
  } else if (!passkeysOK()) {
    h += `<p class="muted" style="margin:0">This browser doesn't support passkeys, so accounts aren't available here. Your data stays on this device.</p>`;
  } else if (mode === 'recover') {
    h += `${note}<label for="rkin">Recovery key</label><input id="rkin" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX">
    <div class="acts"><button class="btn" data-a="recover">Sign in</button><button class="btn ghost" data-a="back">Back</button></div>`;
  } else if (mode === 'create') {
    h += `<p style="margin:0">Daily Dose will keep an encrypted copy of your meds and dose history on our server, so you can use it on other devices and never lose your streak.</p>
    <ul class="pts"><li>It's encrypted on this phone with a key only you hold. We can't read it.</li><li>Reminders will only ever carry a random ID, never a med name.</li><li>We never sell or share your data. No ads, no trackers.</li><li>Delete your account any time here in Settings.</li></ul>
    <label class="chk"><input type="checkbox" id="consent"> I agree to store my encrypted health data this way.</label>${note}
    <div class="acts"><button class="btn" data-a="create">Create account with Face ID</button><button class="btn ghost" data-a="back">Back</button></div>`;
  } else {
    h += `<p class="muted" style="margin:0">Right now your data is only on this phone. Create an account to sync between devices and keep a safe backup.</p>${note}
    <div class="acts"><button class="btn" data-a="start">Create account</button><button class="btn ghost" data-a="signin">Sign in</button></div>
    <button class="linkbtn" data-a="userk">Lost your passkey? Use your recovery key</button>`;
  }
  el.innerHTML = h;
}

const actions = {
  start: () => { mode = 'create'; msg = ''; },
  back: () => { mode = ''; msg = ''; },
  userk: () => { mode = 'recover'; msg = ''; },
  create: createAccount,
  signin: signIn,
  recover: () => recover($('#rkin').value, false),
  unlock: () => recover($('#rkin').value, true),
  addkey: addPasskey,
  sync: async () => { dirty = true; await sync(); if (!msg) DD.toast('Synced.'); },
  signout: signOut,
  copyrk: async () => { try { await navigator.clipboard.writeText(pendingRk); DD.toast('Recovery key copied.'); } catch (e) { DD.toast('Copy failed. Select the key and copy it.'); } },
  rkdone: async () => { pendingRk = null; await DDStore.del('pendingRk').catch(() => {}); },
  delete: async () => {
    const b = $('#delacct');
    if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = 'Tap again to delete your account for good'; return 'keep'; }
    await deleteAccount();
  },
};
document.addEventListener('click', async e => {
  const b = e.target.closest('#acct [data-a]'); if (!b || busy) return;
  busy = true; b.disabled = true;
  try { const r = await actions[b.dataset.a](); if (r === 'keep') { busy = false; b.disabled = false; return; } }
  catch (err) {
    msg = err.name === 'NotAllowedError' || err.name === 'AbortError' ? 'Cancelled. Nothing was changed.'
      : err.name === 'InvalidStateError' ? 'This device already has a passkey for your account.'
      : err.message || 'Something went wrong.';
  }
  busy = false; render();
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
  render();
  sync();
}
if (window.DD_READY) boot(); else document.addEventListener('dd-ready', boot, { once: true });
document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
window.addEventListener('online', () => sync());
}
