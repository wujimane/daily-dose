// Daily Dose API. The server never sees medication data in readable form:
// it stores an encrypted blob, passkey public keys, and wrapped (encrypted) copies of each user's data key.
import {
  generateRegistrationOptions, verifyRegistrationResponse,
  generateAuthenticationOptions, verifyAuthenticationResponse,
} from '@simplewebauthn/server';

const RP_NAME = 'Daily Dose';
const SESSION_DAYS = 90;
const CONSENT_VERSION = '2026-12-beta';
const MAX_BLOB = 512 * 1024;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, created INTEGER NOT NULL, consent_at INTEGER NOT NULL, consent_ver TEXT NOT NULL, rauth TEXT UNIQUE, rwrap TEXT)`,
  `CREATE TABLE IF NOT EXISTS creds (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, public_key TEXT NOT NULL, counter INTEGER NOT NULL, transports TEXT, wrap TEXT, created INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS creds_user ON creds(user_id)`,
  `CREATE TABLE IF NOT EXISTS challenges (id TEXT PRIMARY KEY, challenge TEXT NOT NULL, kind TEXT NOT NULL, user_id TEXT, exp INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, exp INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id)`,
  `CREATE TABLE IF NOT EXISTS blobs (user_id TEXT PRIMARY KEY, version INTEGER NOT NULL, data TEXT NOT NULL, updated INTEGER NOT NULL)`,
];
let schemaReady = null;
const ensureSchema = env => schemaReady ??= env.DB.batch(SCHEMA.map(s => env.DB.prepare(s))).catch(e => { schemaReady = null; throw e; });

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

function rp(req) { const u = new URL(req.url); return { rpID: u.hostname, origin: u.origin, secure: u.protocol === 'https:' }; }

// ---- sessions ----
function cookie(req, value, maxAge) {
  return `dd_s=${value}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${rp(req).secure ? '; Secure' : ''}`;
}
async function newSession(env, req, userId) {
  const token = randId(32);
  await env.DB.prepare('INSERT INTO sessions (hash, user_id, exp) VALUES (?, ?, ?)').bind(await sha256(token), userId, now() + SESSION_DAYS * 864e5).run();
  return cookie(req, token, SESSION_DAYS * 86400);
}
async function currentUser(env, req) {
  const m = /(?:^|;\s*)dd_s=([A-Za-z0-9_-]+)/.exec(req.headers.get('cookie') || '');
  if (!m) return null;
  const row = await env.DB.prepare('SELECT user_id, exp FROM sessions WHERE hash = ?').bind(await sha256(m[1])).first();
  if (!row || row.exp < now()) return null;
  return row.user_id;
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
  if (!row || row.kind !== kind || row.exp < now()) throw new HttpError(400, 'That sign-in attempt expired. Try again.');
  return row;
}

// ---- routes ----
const routes = {
  // Start creating a passkey: for a new account, or to add one to the signed-in account.
  async 'POST /api/reg/options'(env, req) {
    const { mode } = await body(req);
    const { rpID } = rp(req);
    let userId = null, exclude = [];
    if (mode === 'add') {
      userId = await requireUser(env, req);
      const { results } = await env.DB.prepare('SELECT id, transports FROM creds WHERE user_id = ?').bind(userId).all();
      exclude = results.map(r => ({ id: r.id, transports: r.transports ? JSON.parse(r.transports) : undefined }));
    } else userId = randId();
    const options = await generateRegistrationOptions({
      rpName: RP_NAME, rpID, userName: 'Daily Dose', userDisplayName: 'Daily Dose',
      userID: enc.encode(userId), attestationType: 'none', excludeCredentials: exclude,
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    const cid = await saveChallenge(env, options.challenge, mode === 'add' ? 'add' : 'new', userId);
    return json({ cid, options });
  },

  async 'POST /api/reg/verify'(env, req) {
    const b = await body(req);
    const ch = await takeChallenge(env, b.cid, b.mode === 'add' ? 'add' : 'new');
    const { rpID, origin } = rp(req);
    let userId = ch.user_id;
    if (ch.kind === 'add' && (await requireUser(env, req)) !== userId) throw new HttpError(403, 'Wrong account');
    if (ch.kind === 'new') {
      if (b.consent !== CONSENT_VERSION) throw new HttpError(400, 'Consent is required to create an account.');
      str(b.rauth, 128); str(b.rwrap, 1024);
    }
    let v;
    try {
      v = await verifyRegistrationResponse({ response: b.response, expectedChallenge: ch.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true });
    } catch (e) { throw new HttpError(400, 'Passkey could not be verified.'); }
    if (!v.verified) throw new HttpError(400, 'Passkey could not be verified.');
    const c = v.registrationInfo.credential;
    const stmts = [];
    if (ch.kind === 'new') stmts.push(env.DB.prepare('INSERT INTO users (id, created, consent_at, consent_ver, rauth, rwrap) VALUES (?, ?, ?, ?, ?, ?)').bind(userId, now(), now(), CONSENT_VERSION, await sha256(unb64u(b.rauth)), b.rwrap));
    stmts.push(env.DB.prepare('INSERT INTO creds (id, user_id, public_key, counter, transports, created) VALUES (?, ?, ?, ?, ?, ?)').bind(c.id, userId, b64u(c.publicKey), c.counter, JSON.stringify(c.transports || []), now()));
    await env.DB.batch(stmts);
    const headers = ch.kind === 'new' ? { 'set-cookie': await newSession(env, req, userId) } : {};
    return json({ ok: true, credId: c.id }, 200, headers);
  },

  // Store this passkey's encrypted copy of the data key (made on the device with the passkey's PRF secret).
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
    const id = str(b.response?.id, 512);
    const cred = await env.DB.prepare('SELECT * FROM creds WHERE id = ?').bind(id).first();
    if (!cred) throw new HttpError(404, 'This passkey isn\'t linked to an account anymore.');
    const { rpID, origin } = rp(req);
    let v;
    try {
      v = await verifyAuthenticationResponse({
        response: b.response, expectedChallenge: ch.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
        credential: { id: cred.id, publicKey: unb64u(cred.public_key), counter: cred.counter, transports: JSON.parse(cred.transports || '[]') },
      });
    } catch (e) { throw new HttpError(400, 'Passkey could not be verified.'); }
    if (!v.verified) throw new HttpError(400, 'Passkey could not be verified.');
    await env.DB.prepare('UPDATE creds SET counter = ? WHERE id = ?').bind(v.authenticationInfo.newCounter, cred.id).run();
    const user = await env.DB.prepare('SELECT rwrap FROM users WHERE id = ?').bind(cred.user_id).first();
    return json({ ok: true, credId: cred.id, wrap: cred.wrap, rwrap: user?.rwrap ?? null }, 200, { 'set-cookie': await newSession(env, req, cred.user_id) });
  },

  // Sign in on a device without the passkey, using the recovery key.
  async 'POST /api/login/recovery'(env, req) {
    const { rauth } = await body(req);
    const user = await env.DB.prepare('SELECT id, rwrap FROM users WHERE rauth = ?').bind(await sha256(unb64u(str(rauth, 128)))).first();
    if (!user) throw new HttpError(404, 'That recovery key doesn\'t match an account.');
    return json({ ok: true, rwrap: user.rwrap }, 200, { 'set-cookie': await newSession(env, req, user.id) });
  },

  async 'GET /api/me'(env, req) {
    const userId = await currentUser(env, req);
    if (!userId) return json({ signedIn: false });
    const u = await env.DB.prepare('SELECT created FROM users WHERE id = ?').bind(userId).first();
    if (!u) return json({ signedIn: false });
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM creds WHERE user_id = ?').bind(userId).first();
    const blob = await env.DB.prepare('SELECT version, updated FROM blobs WHERE user_id = ?').bind(userId).first();
    return json({ signedIn: true, created: u.created, passkeys: n.n, version: blob?.version ?? 0, updated: blob?.updated ?? null });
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
    const m = /(?:^|;\s*)dd_s=([A-Za-z0-9_-]+)/.exec(req.headers.get('cookie') || '');
    if (m) await env.DB.prepare('DELETE FROM sessions WHERE hash = ?').bind(await sha256(m[1])).run();
    return json({ ok: true }, 200, { 'set-cookie': cookie(req, '', 0) });
  },

  // Permanently delete the account and everything stored for it.
  async 'DELETE /api/account'(env, req) {
    const userId = await requireUser(env, req);
    await env.DB.batch(['blobs', 'creds', 'sessions'].map(t => env.DB.prepare(`DELETE FROM ${t} WHERE user_id = ?`).bind(userId))
      .concat(env.DB.prepare('DELETE FROM users WHERE id = ?').bind(userId)));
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
};
