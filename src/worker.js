// Daily Dose API.
// Accounts are tied to an email address (sign-in codes, no passwords). Face ID passkeys are optional.
// The server never sees medication data in readable form: it stores an encrypted blob, and only
// wrapped (encrypted) copies of each user's data key. New phones get the key from an existing phone
// (approve-a-device, using an ECDH key exchange) or from the user's recovery key.
import {
  generateRegistrationOptions, verifyRegistrationResponse,
  generateAuthenticationOptions, verifyAuthenticationResponse,
} from '@simplewebauthn/server';
import { PUSH_SCHEMA, pushHostOk, vapid, sendPush, sendDue } from './push.js';
import { SMS_SCHEMA, MAX_CONTACTS, smsOn, emailOn, channelOn, phone, emailAddr, masked, invite, invitesLeft, sendAlerts, okPage, escHtml, senderOk, labelOk, sendTo, welcomeMsg } from './sms.js';

const RP_NAME = 'Daily Dose';
const SESSION_DAYS = 90;
const CONSENT_VERSION = '2026-12-beta';
const MAX_BLOB = 1536 * 1024; // room for saved FDA label text on each med
const CODE_MINUTES = 10;
const PAIR_MINUTES = 10;
const MAX_SHARE = 64 * 1024;
const MAX_SHARES = 10;
const MAX_PUSH = 400; // upcoming reminders per phone

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, created INTEGER NOT NULL, consent_at INTEGER NOT NULL, consent_ver TEXT NOT NULL, rauth TEXT UNIQUE, rwrap TEXT)`,
  `CREATE TABLE IF NOT EXISTS codes (email TEXT PRIMARY KEY, hash TEXT NOT NULL, exp INTEGER NOT NULL, tries INTEGER NOT NULL, sent INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS creds (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, public_key TEXT NOT NULL, counter INTEGER NOT NULL, transports TEXT, wrap TEXT, created INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS creds_user ON creds(user_id)`,
  `CREATE TABLE IF NOT EXISTS challenges (id TEXT PRIMARY KEY, challenge TEXT NOT NULL, kind TEXT NOT NULL, user_id TEXT, exp INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, exp INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id)`,
  `CREATE TABLE IF NOT EXISTS pairings (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL, user_id TEXT, pub TEXT NOT NULL, status TEXT NOT NULL, epub TEXT, wrap TEXT, authed INTEGER NOT NULL, exp INTEGER NOT NULL, created INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS pairings_user ON pairings(user_id)`,
  // Family sharing: a viewer (caregiver) asks, the owner approves on their phone (same ECDH flow as a new device),
  // and gets a separate share key, never the owner's data key. The owner's phones upload a small summary encrypted with it.
  `CREATE TABLE IF NOT EXISTS shares (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL, owner_id TEXT, viewer_id TEXT NOT NULL, pub TEXT NOT NULL, status TEXT NOT NULL, epub TEXT, wrap TEXT, data TEXT, updated INTEGER, exp INTEGER NOT NULL, created INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS shares_owner ON shares(owner_id)`,
  `CREATE INDEX IF NOT EXISTS shares_viewer ON shares(viewer_id)`,
  `CREATE TABLE IF NOT EXISTS blobs (user_id TEXT PRIMARY KEY, version INTEGER NOT NULL, data TEXT NOT NULL, updated INTEGER NOT NULL)`,
];
let schemaReady = null;
const ensureSchema = env => schemaReady ??= env.DB.batch(SCHEMA.concat(PUSH_SCHEMA, SMS_SCHEMA).map(s => env.DB.prepare(s))).catch(e => { schemaReady = null; throw e; });

// ---- helpers ----
const enc = new TextEncoder();
const b64u = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
const randId = (n = 16) => b64u(crypto.getRandomValues(new Uint8Array(n)));
const sha256 = async s => b64u(await crypto.subtle.digest('SHA-256', typeof s === 'string' ? enc.encode(s) : s));
const now = () => Date.now();

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
});
async function body(req) {
  if (!(req.headers.get('content-type') || '').includes('application/json')) throw new HttpError(415, 'Expected JSON');
  const text = await req.text();
  if (text.length > MAX_BLOB + 4096) throw new HttpError(413, 'Too large');
  try { return JSON.parse(text || '{}'); } catch { throw new HttpError(400, 'Bad JSON'); }
}
const str = (v, max = 4096) => { if (typeof v !== 'string' || !v || v.length > max) throw new HttpError(400, 'Bad request'); return v; };
function email(v) {
  const e = String(v || '').trim().toLowerCase();
  if (e.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new HttpError(400, 'Enter a valid email address.');
  return e;
}
function rp(req) { const u = new URL(req.url); return { rpID: u.hostname, origin: u.origin, secure: u.protocol === 'https:' }; }

// ---- email ----
// EMAIL_MODE "resend" sends real email (needs RESEND_KEY secret and EMAIL_FROM on a domain you own).
// Anything else is "screen" mode: no email provider yet. Then a code is shown on screen only when
// creating a brand-new account; signing in to an existing account needs another phone or the recovery key.
const realEmail = env => env.EMAIL_MODE === 'resend' && env.RESEND_KEY && env.EMAIL_FROM;
async function sendCode(env, to, code) {
  const r = await fetch((env.RESEND_API || 'https://api.resend.com') + '/emails', { // RESEND_API: tests only
    method: 'POST',
    headers: { authorization: `Bearer ${env.RESEND_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      from: env.EMAIL_FROM, to, subject: `${code} is your Daily Dose code`,
      text: `Your Daily Dose sign-in code is ${code}. It expires in ${CODE_MINUTES} minutes.\n\nIf you didn't ask for this, you can ignore this email.`,
    }),
  });
  if (!r.ok) throw new HttpError(502, 'We couldn\'t send the email. Try again in a minute.');
}

// ---- sessions ----
function cookie(req, value, maxAge) {
  return `dd_s=${value}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${rp(req).secure ? '; Secure' : ''}`;
}
async function newSession(env, req, userId) {
  const token = randId(32);
  await env.DB.prepare('INSERT INTO sessions (hash, user_id, exp) VALUES (?, ?, ?)').bind(await sha256(token), userId, now() + SESSION_DAYS * 864e5).run();
  return cookie(req, token, SESSION_DAYS * 86400);
}
const sessionToken = req => (/(?:^|;\s*)dd_s=([A-Za-z0-9_-]+)/.exec(req.headers.get('cookie') || '') || [])[1];
async function currentUser(env, req) {
  const t = sessionToken(req); if (!t) return null;
  const row = await env.DB.prepare('SELECT s.user_id, s.exp FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.hash = ?').bind(await sha256(t)).first();
  return row && row.exp > now() ? row.user_id : null;
}
async function requireUser(env, req) { const u = await currentUser(env, req); if (!u) throw new HttpError(401, 'Not signed in'); return u; }

async function saveChallenge(env, challenge, kind, userId = null) {
  const id = randId();
  await env.DB.prepare('INSERT INTO challenges (id, challenge, kind, user_id, exp) VALUES (?, ?, ?, ?, ?)').bind(id, challenge, kind, userId, now() + 5 * 60e3).run();
  return id;
}
async function takeChallenge(env, id, kind) {
  const row = await env.DB.prepare('SELECT * FROM challenges WHERE id = ?').bind(str(id, 64)).first();
  await env.DB.prepare('DELETE FROM challenges WHERE id = ? OR exp < ?').bind(id, now()).run();
  if (!row || row.kind !== kind || row.exp < now()) throw new HttpError(400, 'That attempt expired. Try again.');
  return row;
}

const chunks = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
async function pushDev(env, b, must) {
  const row = typeof b.dev === 'string' && typeof b.token === 'string' && b.dev.length < 64 && b.token.length < 100
    ? await env.DB.prepare('SELECT id, token_hash FROM push_devs WHERE id = ?').bind(b.dev).first() : null;
  const ok = row && row.token_hash === await sha256(b.token);
  if (!ok && must) throw new HttpError(404, 'Reminders are off on this phone.');
  return ok ? row.id : null;
}

// ---- routes ----
const routes = {
  // Step 1 of email sign-in or sign-up: make a 6-digit code.
  async 'POST /api/email/start'(env, req) {
    const e = email((await body(req)).email);
    const prev = await env.DB.prepare('SELECT sent FROM codes WHERE email = ?').bind(e).first();
    if (prev && now() - prev.sent < 30e3) throw new HttpError(429, 'A code was just sent. Wait 30 seconds before asking again.');
    const user = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(e).first();
    if (!realEmail(env) && user) return json({ ok: true, emailOff: true });
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1e6).padStart(6, '0');
    await env.DB.prepare('INSERT OR REPLACE INTO codes (email, hash, exp, tries, sent) VALUES (?, ?, ?, 0, ?)').bind(e, await sha256(e + ':' + code), now() + CODE_MINUTES * 60e3, now()).run();
    if (realEmail(env)) { await sendCode(env, e, code); return json({ ok: true }); }
    return json({ ok: true, screenCode: code });
  },

  // Step 2: check the code. New addresses must also send consent; then the account is created.
  async 'POST /api/email/verify'(env, req) {
    const b = await body(req);
    const e = email(b.email), code = String(b.code || '').replace(/\D/g, '');
    const row = await env.DB.prepare('SELECT * FROM codes WHERE email = ?').bind(e).first();
    if (!row || row.exp < now() || row.tries >= 5) throw new HttpError(400, 'That code expired. Ask for a new one.');
    if (row.hash !== await sha256(e + ':' + code)) {
      await env.DB.prepare('UPDATE codes SET tries = tries + 1 WHERE email = ?').bind(e).run();
      throw new HttpError(400, 'That code isn\'t right. Check it and try again.');
    }
    let user = await env.DB.prepare('SELECT id, rauth FROM users WHERE email = ?').bind(e).first();
    if (!user) {
      if (b.consent !== CONSENT_VERSION) return json({ needConsent: true });
      user = { id: randId(), rauth: null };
      await env.DB.prepare('INSERT INTO users (id, email, created, consent_at, consent_ver) VALUES (?, ?, ?, ?, ?)').bind(user.id, e, now(), now(), CONSENT_VERSION).run();
    }
    await env.DB.prepare('DELETE FROM codes WHERE email = ?').bind(e).run();
    const hasData = !!(await env.DB.prepare('SELECT 1 FROM blobs WHERE user_id = ?').bind(user.id).first());
    return json({ ok: true, created: !hasData && !user.rauth, hasData, hasRecovery: !!user.rauth }, 200, { 'set-cookie': await newSession(env, req, user.id) });
  },

  // Approve a new phone from one that's already signed in.
  // The new phone sends an ECDH public key. The approving phone encrypts the data key to it.
  // Signed out, the new phone names the account by email; approval then also signs it in.
  async 'POST /api/pair/start'(env, req) {
    const b = await body(req);
    const pub = str(b.pub, 300);
    let userId = await currentUser(env, req), authed = 1;
    if (!userId) {
      authed = 0;
      const u = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email(b.email)).first();
      userId = u ? u.id : null; // unknown address: the request can never be approved (no hint either way)
    }
    if (userId) {
      const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM pairings WHERE user_id = ? AND status = ? AND exp > ?').bind(userId, 'pending', now()).first();
      if (n.n >= 3) throw new HttpError(429, 'Too many requests are waiting. Try again in a few minutes.');
    }
    const id = randId(), token = randId(24);
    await env.DB.prepare('DELETE FROM pairings WHERE exp < ?').bind(now()).run();
    await env.DB.prepare('INSERT INTO pairings (id, token_hash, user_id, pub, status, authed, exp, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, await sha256(token), userId, pub, 'pending', authed, now() + PAIR_MINUTES * 60e3, now()).run();
    return json({ id, token });
  },

  async 'GET /api/pair/pending'(env, req) {
    const userId = await requireUser(env, req);
    const { results } = await env.DB.prepare('SELECT id, pub, created FROM pairings WHERE user_id = ? AND status = ? AND exp > ? ORDER BY created').bind(userId, 'pending', now()).all();
    return json({ requests: results });
  },

  async 'POST /api/pair/answer'(env, req) {
    const userId = await requireUser(env, req);
    const b = await body(req);
    const approve = b.approve === true;
    const r = approve
      ? await env.DB.prepare('UPDATE pairings SET status = ?, epub = ?, wrap = ? WHERE id = ? AND user_id = ? AND status = ? AND exp > ?').bind('approved', str(b.epub, 300), str(b.wrap, 1024), str(b.id, 64), userId, 'pending', now()).run()
      : await env.DB.prepare('UPDATE pairings SET status = ? WHERE id = ? AND user_id = ? AND status = ?').bind('denied', str(b.id, 64), userId, 'pending').run();
    if (!r.meta.changes) throw new HttpError(404, 'That request expired.');
    return json({ ok: true });
  },

  // Polled by the new phone. Once approved it gets the encrypted key once (and a session if it had none).
  async 'POST /api/pair/status'(env, req) {
    const b = await body(req);
    const p = await env.DB.prepare('SELECT * FROM pairings WHERE id = ?').bind(str(b.id, 64)).first();
    if (!p || p.token_hash !== await sha256(str(b.token, 64))) throw new HttpError(404, 'Request not found.');
    if (p.status === 'pending') return json({ status: p.exp > now() ? 'pending' : 'expired' });
    await env.DB.prepare('DELETE FROM pairings WHERE id = ?').bind(p.id).run();
    if (p.status !== 'approved') return json({ status: 'denied' });
    const headers = p.authed ? {} : { 'set-cookie': await newSession(env, req, p.user_id) };
    return json({ status: 'approved', epub: p.epub, wrap: p.wrap }, 200, headers);
  },

  // ---- family sharing ----
  // The viewer (signed in to their own account) asks to follow someone by email.
  async 'POST /api/share/request'(env, req) {
    const viewerId = await requireUser(env, req);
    const b = await body(req);
    const pub = str(b.pub, 300), e = email(b.email);
    const u = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(e).first();
    const ownerId = u && u.id !== viewerId ? u.id : null; // unknown address (or yourself): can never be approved, no hint either way
    await env.DB.prepare('DELETE FROM shares WHERE status = ? AND exp < ?').bind('pending', now()).run();
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM shares WHERE viewer_id = ? AND status = ?').bind(viewerId, 'pending').first();
    if (n.n >= 3) throw new HttpError(429, 'Too many requests are waiting. Try again in a few minutes.');
    if (ownerId) {
      const m = await env.DB.prepare('SELECT COUNT(*) AS n FROM shares WHERE owner_id = ? AND status = ?').bind(ownerId, 'pending').first();
      if (m.n >= 3) throw new HttpError(429, 'Too many requests are waiting. Try again in a few minutes.');
    }
    const id = randId(), token = randId(24);
    await env.DB.prepare('INSERT INTO shares (id, token_hash, owner_id, viewer_id, pub, status, exp, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, await sha256(token), ownerId, viewerId, pub, 'pending', now() + PAIR_MINUTES * 60e3, now()).run();
    return json({ id, token });
  },

  async 'GET /api/share/pending'(env, req) {
    const ownerId = await requireUser(env, req);
    const { results } = await env.DB.prepare('SELECT s.id, s.pub, s.created, u.email FROM shares s JOIN users u ON u.id = s.viewer_id WHERE s.owner_id = ? AND s.status = ? AND s.exp > ? ORDER BY s.created').bind(ownerId, 'pending', now()).all();
    return json({ requests: results });
  },

  async 'POST /api/share/answer'(env, req) {
    const ownerId = await requireUser(env, req);
    const b = await body(req);
    if (b.approve === true) {
      const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM shares WHERE owner_id = ? AND status IN (?, ?)').bind(ownerId, 'approved', 'active').first();
      if (n.n >= MAX_SHARES) throw new HttpError(429, `You can share with up to ${MAX_SHARES} people.`);
    }
    const r = b.approve === true
      ? await env.DB.prepare('UPDATE shares SET status = ?, epub = ?, wrap = ? WHERE id = ? AND owner_id = ? AND status = ? AND exp > ?').bind('approved', str(b.epub, 300), str(b.wrap, 1024), str(b.id, 64), ownerId, 'pending', now()).run()
      : await env.DB.prepare('DELETE FROM shares WHERE id = ? AND owner_id = ? AND status = ?').bind(str(b.id, 64), ownerId, 'pending').run();
    if (!r.meta.changes) throw new HttpError(404, 'That request expired.');
    return json({ ok: true });
  },

  // Polled by the viewer. Once approved it gets the encrypted share key, once.
  async 'POST /api/share/status'(env, req) {
    const viewerId = await requireUser(env, req);
    const b = await body(req);
    const s = await env.DB.prepare('SELECT * FROM shares WHERE id = ? AND viewer_id = ?').bind(str(b.id, 64), viewerId).first();
    if (!s || s.token_hash !== await sha256(str(b.token, 64))) return json({ status: 'denied' });
    if (s.status === 'pending') return json({ status: s.exp > now() ? 'pending' : 'expired' });
    if (s.status !== 'approved') return json({ status: 'denied' });
    await env.DB.prepare('UPDATE shares SET status = ?, epub = NULL, wrap = NULL, token_hash = ? WHERE id = ?').bind('active', '-', s.id).run();
    return json({ status: 'approved', epub: s.epub, wrap: s.wrap });
  },

  // The owner's phones upload the encrypted summary for each person they share with.
  async 'PUT /api/share/data'(env, req) {
    const ownerId = await requireUser(env, req);
    const { id, data } = await body(req);
    if (!data || typeof data.iv !== 'string' || typeof data.ct !== 'string') throw new HttpError(400, 'Bad request');
    const text = JSON.stringify({ v: 1, iv: data.iv, ct: data.ct });
    if (text.length > MAX_SHARE) throw new HttpError(413, 'Too large');
    const r = await env.DB.prepare('UPDATE shares SET data = ?, updated = ? WHERE id = ? AND owner_id = ? AND status IN (?, ?)').bind(text, now(), str(id, 64), ownerId, 'approved', 'active').run();
    if (!r.meta.changes) throw new HttpError(404, 'Not shared anymore.');
    return json({ ok: true });
  },

  async 'POST /api/share/view'(env, req) {
    const viewerId = await requireUser(env, req);
    const { id } = await body(req);
    const s = await env.DB.prepare('SELECT data, updated FROM shares WHERE id = ? AND viewer_id = ? AND status = ?').bind(str(id, 64), viewerId, 'active').first();
    if (!s) throw new HttpError(404, 'This person stopped sharing with you.');
    return json({ data: s.data ? JSON.parse(s.data) : null, updated: s.updated });
  },

  // Either side can end a share; the stored summary goes with it.
  async 'POST /api/share/remove'(env, req) {
    const userId = await requireUser(env, req);
    const { id } = await body(req);
    await env.DB.prepare('DELETE FROM shares WHERE id = ? AND (owner_id = ? OR viewer_id = ?)').bind(str(id, 64), userId, userId).run();
    return json({ ok: true });
  },

  // Create or replace the recovery key (only its wrapped data key and a hash of its sign-in secret are stored).
  async 'POST /api/recovery/set'(env, req) {
    const userId = await requireUser(env, req);
    const { rauth, rwrap } = await body(req);
    await env.DB.prepare('UPDATE users SET rauth = ?, rwrap = ? WHERE id = ?').bind(await sha256(unb64u(str(rauth, 128))), str(rwrap, 1024), userId).run();
    return json({ ok: true });
  },

  async 'POST /api/login/recovery'(env, req) {
    const { rauth } = await body(req);
    const user = await env.DB.prepare('SELECT id, rwrap FROM users WHERE rauth = ?').bind(await sha256(unb64u(str(rauth, 128)))).first();
    if (!user) throw new HttpError(404, 'That recovery key doesn\'t match an account.');
    return json({ ok: true, rwrap: user.rwrap }, 200, { 'set-cookie': await newSession(env, req, user.id) });
  },

  // Optional Face ID: add a passkey to the signed-in account.
  async 'POST /api/reg/options'(env, req) {
    const userId = await requireUser(env, req);
    const u = await env.DB.prepare('SELECT email FROM users WHERE id = ?').bind(userId).first();
    const { results } = await env.DB.prepare('SELECT id, transports FROM creds WHERE user_id = ?').bind(userId).all();
    const options = await generateRegistrationOptions({
      rpName: RP_NAME, rpID: rp(req).rpID, userName: u.email, userDisplayName: u.email,
      userID: enc.encode(userId), attestationType: 'none',
      excludeCredentials: results.map(r => ({ id: r.id, transports: r.transports ? JSON.parse(r.transports) : undefined })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    return json({ cid: await saveChallenge(env, options.challenge, 'add', userId), options });
  },

  async 'POST /api/reg/verify'(env, req) {
    const userId = await requireUser(env, req);
    const b = await body(req);
    const ch = await takeChallenge(env, b.cid, 'add');
    if (ch.user_id !== userId) throw new HttpError(403, 'Wrong account');
    const { rpID, origin } = rp(req);
    let v;
    try { v = await verifyRegistrationResponse({ response: b.response, expectedChallenge: ch.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true }); }
    catch (e) { throw new HttpError(400, 'Face ID setup could not be verified.'); }
    if (!v.verified) throw new HttpError(400, 'Face ID setup could not be verified.');
    const c = v.registrationInfo.credential;
    await env.DB.prepare('INSERT INTO creds (id, user_id, public_key, counter, transports, created) VALUES (?, ?, ?, ?, ?, ?)').bind(c.id, userId, b64u(c.publicKey), c.counter, JSON.stringify(c.transports || []), now()).run();
    return json({ ok: true, credId: c.id });
  },

  async 'POST /api/cred/wrap'(env, req) {
    const userId = await requireUser(env, req);
    const { credId, wrap } = await body(req);
    const r = await env.DB.prepare('UPDATE creds SET wrap = ? WHERE id = ? AND user_id = ?').bind(str(wrap, 1024), str(credId, 512), userId).run();
    if (!r.meta.changes) throw new HttpError(404, 'Passkey not found');
    return json({ ok: true });
  },

  async 'POST /api/login/options'(env, req) {
    const options = await generateAuthenticationOptions({ rpID: rp(req).rpID, userVerification: 'required' });
    return json({ cid: await saveChallenge(env, options.challenge, 'login'), options });
  },

  async 'POST /api/login/verify'(env, req) {
    const b = await body(req);
    const ch = await takeChallenge(env, b.cid, 'login');
    const cred = await env.DB.prepare('SELECT * FROM creds WHERE id = ?').bind(str(b.response?.id, 512)).first();
    if (!cred) throw new HttpError(404, 'This passkey isn\'t linked to an account anymore. Sign in with email instead.');
    const { rpID, origin } = rp(req);
    let v;
    try {
      v = await verifyAuthenticationResponse({
        response: b.response, expectedChallenge: ch.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
        credential: { id: cred.id, publicKey: unb64u(cred.public_key), counter: cred.counter, transports: JSON.parse(cred.transports || '[]') },
      });
    } catch (e) { throw new HttpError(400, 'Face ID sign-in could not be verified.'); }
    if (!v.verified) throw new HttpError(400, 'Face ID sign-in could not be verified.');
    await env.DB.prepare('UPDATE creds SET counter = ? WHERE id = ?').bind(v.authenticationInfo.newCounter, cred.id).run();
    return json({ ok: true, credId: cred.id, wrap: cred.wrap }, 200, { 'set-cookie': await newSession(env, req, cred.user_id) });
  },

  async 'GET /api/me'(env, req) {
    const userId = await currentUser(env, req);
    if (!userId) return json({ signedIn: false, emailOn: !!realEmail(env) });
    const u = await env.DB.prepare('SELECT email, created, rauth FROM users WHERE id = ?').bind(userId).first();
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM creds WHERE user_id = ?').bind(userId).first();
    const blob = await env.DB.prepare('SELECT version, updated FROM blobs WHERE user_id = ?').bind(userId).first();
    return json({ signedIn: true, emailOn: !!realEmail(env), email: u.email, created: u.created, hasRecovery: !!u.rauth, passkeys: n.n, version: blob?.version ?? 0, updated: blob?.updated ?? null });
  },

  async 'GET /api/data'(env, req) {
    const userId = await requireUser(env, req);
    const blob = await env.DB.prepare('SELECT version, data, updated FROM blobs WHERE user_id = ?').bind(userId).first();
    return json(blob ? { version: blob.version, data: JSON.parse(blob.data), updated: blob.updated } : { version: 0, data: null });
  },

  // Save the encrypted data. base must match the stored version, so two devices never overwrite each other blindly.
  async 'PUT /api/data'(env, req) {
    const userId = await requireUser(env, req);
    const { base, data } = await body(req);
    if (!Number.isInteger(base) || !data || typeof data.iv !== 'string' || typeof data.ct !== 'string') throw new HttpError(400, 'Bad request');
    const text = JSON.stringify({ v: 1, iv: data.iv, ct: data.ct });
    if (text.length > MAX_BLOB) throw new HttpError(413, 'Too large');
    const t = now();
    const r = base === 0
      ? await env.DB.prepare('INSERT OR IGNORE INTO blobs (user_id, version, data, updated) VALUES (?, 1, ?, ?)').bind(userId, text, t).run()
      : await env.DB.prepare('UPDATE blobs SET version = version + 1, data = ?, updated = ? WHERE user_id = ? AND version = ?').bind(text, t, userId, base).run();
    if (!r.meta.changes) {
      const cur = await env.DB.prepare('SELECT version FROM blobs WHERE user_id = ?').bind(userId).first();
      return json({ conflict: true, version: cur?.version ?? 0 }, 409);
    }
    return json({ ok: true, version: base + 1, updated: t });
  },

  async 'POST /api/logout'(env, req) {
    const t = sessionToken(req);
    if (t) await env.DB.prepare('DELETE FROM sessions WHERE hash = ?').bind(await sha256(t)).run();
    return json({ ok: true }, 200, { 'set-cookie': cookie(req, '', 0) });
  },

  // ---- reminders (Web Push). A phone is known only by a random id and token, not by account. ----
  async 'GET /api/push/key'(env, req) { return json({ key: (await vapid(env, new URL(req.url).origin)).pub }); },
  // Turn reminders on, or give a phone's new push address. Returns the phone's id and token (kept on the phone).
  async 'POST /api/push/subscribe'(env, req) {
    const b = await body(req), sub = b.sub || {}, keys = sub.keys || {};
    const endpoint = str(sub.endpoint, 1024), p256dh = str(keys.p256dh, 200), auth = str(keys.auth, 100);
    if (!pushHostOk(env, endpoint)) throw new HttpError(400, 'That push service isn\'t supported.');
    await vapid(env, new URL(req.url).origin);
    const dev = b.dev && b.token ? await pushDev(env, b) : null;
    if (dev) {
      await env.DB.prepare('UPDATE push_devs SET endpoint = ?, p256dh = ?, auth = ?, seen = ? WHERE id = ?').bind(endpoint, p256dh, auth, now(), dev).run();
      return json({ dev, token: b.token });
    }
    const id = randId(), token = randId(32);
    await env.DB.prepare('INSERT INTO push_devs (id, token_hash, endpoint, p256dh, auth, created, seen) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(id, await sha256(token), endpoint, p256dh, auth, now(), now()).run();
    return json({ dev: id, token });
  },
  // The phone's upcoming reminders: [{ at: ms, rid }]. Replaces everything still to come for this phone.
  async 'PUT /api/push/plan'(env, req) {
    const b = await body(req), dev = await pushDev(env, b, true);
    const items = Array.isArray(b.items) ? b.items : null;
    if (!items || items.length > MAX_PUSH) throw new HttpError(400, 'Bad request');
    const t = now();
    const rows = items.map(x => ({ at: Math.round(+x.at), rid: str(x.rid, 40) })).filter(x => x.at > t && x.at < t + 15 * 864e5);
    if (rows.some(x => !/^[A-Za-z0-9_-]+$/.test(x.rid))) throw new HttpError(400, 'Bad request');
    await env.DB.batch([env.DB.prepare('DELETE FROM push_due WHERE dev = ?').bind(dev), env.DB.prepare('UPDATE push_devs SET seen = ? WHERE id = ?').bind(t, dev)]
      .concat(chunks(rows, 30).map(c => env.DB.prepare('INSERT INTO push_due (dev, at, rid) VALUES ' + c.map(() => '(?, ?, ?)').join(', ')).bind(...c.flatMap(x => [dev, x.at, x.rid])))));
    return json({ ok: true, n: rows.length });
  },
  async 'POST /api/push/test'(env, req) {
    const dev = await pushDev(env, await body(req), true);
    const row = await env.DB.prepare('SELECT id, endpoint, p256dh, auth FROM push_devs WHERE id = ?').bind(dev).first();
    const st = await sendPush(env, row, { r: 'test' });
    if (st === 404 || st === 410) { await env.DB.batch([env.DB.prepare('DELETE FROM push_devs WHERE id = ?').bind(dev), env.DB.prepare('DELETE FROM push_due WHERE dev = ?').bind(dev)]); return json({ ok: false, gone: true }); }
    return json({ ok: st >= 200 && st < 300, status: st });
  },
  async 'POST /api/push/off'(env, req) {
    const b = await body(req), dev = await pushDev(env, b);
    if (dev) await env.DB.batch([env.DB.prepare('DELETE FROM push_devs WHERE id = ?').bind(dev), env.DB.prepare('DELETE FROM push_due WHERE dev = ?').bind(dev)]);
    return json({ ok: true });
  },

  // ---- emergency contacts (text alerts) ----
  async 'GET /api/sms/contacts'(env, req) {
    const userId = await requireUser(env, req);
    const { results } = await env.DB.prepare('SELECT id, kind, phone, status, invited FROM sms_contacts WHERE user_id = ? ORDER BY created').bind(userId).all();
    return json({ on: { sms: smsOn(env), email: emailOn(env) }, list: results.map(c => ({ id: c.id, kind: c.kind, addr: masked(c.phone), status: c.status, invited: c.invited })) });
  },
  async 'POST /api/sms/add'(env, req) {
    const userId = await requireUser(env, req), b = await body(req), kind = b.kind === 'email' ? 'email' : 'sms';
    const p = kind === 'email' ? emailAddr(b.addr) : phone(b.addr);
    if (!p) throw new HttpError(400, kind === 'email' ? 'Enter their email address.' : 'Enter a mobile number, like (555) 123-4567.');
    if (!senderOk(b.sender)) throw new HttpError(400, 'Enter your first name or a nickname (letters and numbers only).');
    const { results } = await env.DB.prepare('SELECT phone FROM sms_contacts WHERE user_id = ?').bind(userId).all();
    if (results.length >= MAX_CONTACTS) throw new HttpError(400, `You can have up to ${MAX_CONTACTS} emergency contacts.`);
    if (results.some(c => c.phone === p)) throw new HttpError(400, 'That\'s already one of your contacts.');
    const c = { id: randId(), user_id: userId, kind, phone: p, sender: b.sender.trim() };
    await env.DB.prepare('INSERT INTO sms_contacts (id, user_id, kind, phone, sender, status, tok_hash, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(c.id, userId, kind, p, c.sender, 'queued', '-', now()).run();
    let status = 'queued';
    if (channelOn(env, kind) && await invitesLeft(env, userId) > 0) { const r = await invite(env, c, new URL(req.url).origin, sha256, randId); status = r === 'ok' ? 'invited' : r === 'stopped' ? 'stopped' : 'queued'; }
    return json({ id: c.id, kind, addr: masked(p), status });
  },
  async 'POST /api/sms/resend'(env, req) {
    const userId = await requireUser(env, req), b = await body(req);
    const c = await env.DB.prepare('SELECT * FROM sms_contacts WHERE id = ? AND user_id = ?').bind(str(b.id, 64), userId).first();
    if (!c) throw new HttpError(404, 'Not found');
    if (c.status !== 'invited' || now() - (c.invited || 0) < 3600e3) throw new HttpError(400, 'You can send the invite again an hour after the last one.');
    if (await invitesLeft(env, userId) <= 0) throw new HttpError(429, 'That\'s enough invites for today. Try again tomorrow.');
    const r = await invite(env, c, new URL(req.url).origin, sha256, randId);
    if (r !== 'ok') throw new HttpError(502, r === 'stopped' ? 'They\'ve opted out of texts from Daily Dose.' : 'The invite didn\'t go through. Try again later.');
    return json({ ok: true });
  },
  async 'POST /api/sms/remove'(env, req) {
    const userId = await requireUser(env, req), b = await body(req);
    await env.DB.prepare('DELETE FROM sms_contacts WHERE id = ? AND user_id = ?').bind(str(b.id, 64), userId).run();
    const left = await env.DB.prepare('SELECT COUNT(*) n FROM sms_contacts WHERE user_id = ?').bind(userId).first();
    if (!left.n) await env.DB.prepare('DELETE FROM sms_due WHERE user_id = ?').bind(userId).run();
    return json({ ok: true });
  },
  // Your name as it appears in texts.
  async 'POST /api/sms/sender'(env, req) {
    const userId = await requireUser(env, req), b = await body(req);
    if (!senderOk(b.sender)) throw new HttpError(400, 'Enter your first name or a nickname (letters and numbers only).');
    await env.DB.prepare('UPDATE sms_contacts SET sender = ? WHERE user_id = ?').bind(b.sender.trim(), userId).run();
    return json({ ok: true });
  },
  // The coming week's alert times: [{ at: ms, label: "8:00 AM" }]. Replaces everything still to come.
  async 'PUT /api/sms/plan'(env, req) {
    const userId = await requireUser(env, req), b = await body(req), t = now();
    if (!Array.isArray(b.items) || b.items.length > 200) throw new HttpError(400, 'Bad request');
    const rows = b.items.map(x => ({ at: Math.round(+x.at), label: x.label })).filter(x => x.at > t && x.at < t + 15 * 864e5);
    if (rows.some(x => !labelOk(x.label))) throw new HttpError(400, 'Bad request');
    await env.DB.batch([env.DB.prepare('DELETE FROM sms_due WHERE user_id = ?').bind(userId)]
      .concat(chunks(rows, 30).map(c => env.DB.prepare('INSERT INTO sms_due (user_id, at, label) VALUES ' + c.map(() => '(?, ?, ?)').join(', ')).bind(...c.flatMap(x => [userId, x.at, x.label])))));
    return json({ ok: true, n: rows.length });
  },
  // The page an invited contact opens.
  async 'GET /api/sms/ok'(env, req) {
    const t = new URL(req.url).searchParams.get('t') || '';
    const c = t.length < 64 ? await env.DB.prepare('SELECT kind, sender, status FROM sms_contacts WHERE tok_hash = ?').bind(await sha256(t)).first() : null;
    if (!c) return okPage('This link has expired', '<p>Ask the person who invited you to send it again from Daily Dose.</p>');
    const who = escHtml(c.sender);
    const em = c.kind === 'email', word = em ? 'an email' : 'a text', words = em ? 'emails' : 'texts';
    if (c.status === 'active') return okPage('You\'re all set', `<p>You'll get ${word} if ${who} misses a dose. ${em ? 'Every email has a link to stop them.' : 'Reply STOP to any of the texts to stop them.'}</p>`);
    return okPage(`${who} would like to ${em ? 'email' : 'text'} you if they miss a dose`, `<p>${who} uses Daily Dose to keep track of their medication. If a dose is still unchecked a while after it was due, we'll send you ${word} so you can check in on them.</p>
<p class="m">${em ? 'Emails' : 'Texts'} say only that a dose was missed and when. They never name a medication. We keep your ${em ? 'email address' : 'number'} only to send these ${words}, and you can stop them any time${em ? ' with the link in each email' : ' by replying STOP'}.</p>`,
      `<form method="post" action="/api/sms/answer"><input type="hidden" name="t" value="${escHtml(t)}"><button name="a" value="yes">I agree</button><button class="no" name="a" value="no">No thanks</button></form>`);
  },
  async 'POST /api/sms/answer'(env, req) {
    const f = new URLSearchParams((await req.text()).slice(0, 500)), t = f.get('t') || '', yes = f.get('a') === 'yes';
    const c = t.length < 64 ? await env.DB.prepare('SELECT id, kind, phone, sender, status, unsub FROM sms_contacts WHERE tok_hash = ?').bind(await sha256(t)).first() : null;
    if (!c) return okPage('This link has expired', '<p>Ask the person who invited you to send it again from Daily Dose.</p>');
    const who = escHtml(c.sender);
    if (!yes) {
      await env.DB.prepare('UPDATE sms_contacts SET status = ?, answered = ? WHERE id = ?').bind('declined', now(), c.id).run();
      return okPage('No problem', `<p>You won't hear from us about ${who}. We'll let them know you said no.</p>`);
    }
    const em = c.kind === 'email';
    if (c.status !== 'active') {
      const unsub = randId(18);
      await env.DB.prepare('UPDATE sms_contacts SET status = ?, answered = ?, unsub = ? WHERE id = ?').bind('active', now(), unsub, c.id).run();
      await sendTo(env, c, welcomeMsg(c.sender, `${new URL(req.url).origin}/api/sms/stop?u=${unsub}`));
    }
    return okPage('Thank you', `<p>You'll get ${em ? 'an email' : 'a text'} if ${who} misses a dose. ${em ? 'Every email has a link to stop them.' : 'Reply STOP to any of the texts to stop them.'}</p>`);
  },
  // Stop link in every alert email. A button again, so a mail scanner opening the link doesn't stop them.
  async 'GET /api/sms/stop'(env, req) {
    const u = new URL(req.url).searchParams.get('u') || '';
    const c = u.length < 64 && u ? await env.DB.prepare('SELECT sender, status FROM sms_contacts WHERE unsub = ?').bind(u).first() : null;
    if (!c) return okPage('This link has expired', '<p>You won\'t get any more of these emails.</p>');
    if (c.status === 'stopped') return okPage('Stopped', `<p>You won't get any more emails about ${escHtml(c.sender)}.</p>`);
    return okPage(`Stop emails about ${escHtml(c.sender)}?`, `<p>You won't get any more emails when ${escHtml(c.sender)} misses a dose.</p>`,
      `<form method="post" action="/api/sms/stop"><input type="hidden" name="u" value="${escHtml(u)}"><button name="a" value="stop">Stop these emails</button></form>`);
  },
  async 'POST /api/sms/stop'(env, req) {
    const u = new URLSearchParams((await req.text()).slice(0, 300)).get('u') || '';
    const c = u.length < 64 && u ? await env.DB.prepare('SELECT id, sender FROM sms_contacts WHERE unsub = ?').bind(u).first() : null;
    if (c) await env.DB.prepare('UPDATE sms_contacts SET status = ? WHERE id = ?').bind('stopped', c.id).run();
    return okPage('Stopped', `<p>You won't get any more emails${c ? ' about ' + escHtml(c.sender) : ''}.</p>`);
  },
  // Permanently delete the account and everything stored for it.
  async 'DELETE /api/account'(env, req) {
    const userId = await requireUser(env, req);
    const u = await env.DB.prepare('SELECT email FROM users WHERE id = ?').bind(userId).first();
    await env.DB.batch(['blobs', 'creds', 'sessions', 'pairings', 'sms_contacts', 'sms_due', 'sms_sent'].map(t => env.DB.prepare(`DELETE FROM ${t} WHERE user_id = ?`).bind(userId))
      .concat(env.DB.prepare('DELETE FROM shares WHERE owner_id = ? OR viewer_id = ?').bind(userId, userId), env.DB.prepare('DELETE FROM codes WHERE email = ?').bind(u?.email ?? ''), env.DB.prepare('DELETE FROM users WHERE id = ?').bind(userId)));
    return json({ ok: true }, 200, { 'set-cookie': cookie(req, '', 0) });
  },
};

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    const handler = routes[`${req.method} ${url.pathname}`];
    if (!handler) return json({ error: 'Not found' }, 404);
    if (req.method !== 'GET') {
      const o = req.headers.get('origin');
      if (o && o !== url.origin) return json({ error: 'Bad origin' }, 403);
    }
    try {
      await ensureSchema(env);
      return await handler(env, req);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: 'Something went wrong. Try again.' }, 500);
    }
  },
  // Cron (every minute): send reminders that are due.
  async scheduled(event, env, ctx) {
    await ensureSchema(env);
    ctx.waitUntil(Promise.all([sendDue(env), sendAlerts(env, env.ORIGIN || 'https://daily-dose.mkarstet.workers.dev', sha256, randId)]));
  },
};
