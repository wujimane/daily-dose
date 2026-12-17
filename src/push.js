// Web Push reminders.
// Privacy: a phone uploads only times and random IDs ("at 08:00 UTC, send rid X"). The server never learns a med
// name or dose. The phone's service worker turns the random ID back into "Time for Fluoxetine" from its own storage.
// Push messages are encrypted for the phone (RFC 8291) and signed with this server's VAPID key (RFC 8292),
// which is made on first use and kept in the database, so there's no setup and no secret to handle.

const enc = new TextEncoder();
const b64u = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
const cat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };

export const PUSH_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS vapid (id INTEGER PRIMARY KEY, pub TEXT NOT NULL, priv TEXT NOT NULL, sub TEXT NOT NULL)`,
  // One row per phone that turned reminders on. Not tied to an account: the server can't link reminders to an email.
  `CREATE TABLE IF NOT EXISTS push_devs (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL, endpoint TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created INTEGER NOT NULL, seen INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS push_due (dev TEXT NOT NULL, at INTEGER NOT NULL, rid TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS push_due_at ON push_due(at)`,
  `CREATE INDEX IF NOT EXISTS push_due_dev ON push_due(dev)`,
  // The last reminder sent to each phone and what the push service answered, so the phone can show it.
  `CREATE TABLE IF NOT EXISTS push_last (dev TEXT PRIMARY KEY, at INTEGER NOT NULL, st INTEGER NOT NULL)`,
  // A short history per phone, kept 14 days: each reminder sent (when it was due, when it went, the push service's
  // answer) and each plan the phone uploaded (how many). Times, counts and status codes only.
  `CREATE TABLE IF NOT EXISTS push_log (dev TEXT NOT NULL, kind TEXT NOT NULL, due INTEGER, at INTEGER NOT NULL, st INTEGER, n INTEGER)`,
  `CREATE INDEX IF NOT EXISTS push_log_dev ON push_log(dev, at)`,
  // When the every-minute sender last ran.
  `CREATE TABLE IF NOT EXISTS push_meta (k TEXT PRIMARY KEY, v INTEGER NOT NULL)`,
];

// Only real push services (Apple, Google, Mozilla, Microsoft). PUSH_TEST_HOSTS adds a local host for tests.
export function pushHostOk(env, endpoint) {
  let u; try { u = new URL(endpoint); } catch { return false; }
  const extra = String(env.PUSH_TEST_HOSTS || '').split(',').filter(Boolean);
  if (extra.includes(u.hostname)) return true;
  return u.protocol === 'https:' && /(^|\.)(push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/.test(u.hostname);
}

let vapidP = null;
export function vapid(env, origin) {
  return vapidP ??= (async () => {
    let row = await env.DB.prepare('SELECT pub, priv, sub FROM vapid WHERE id = 1').first();
    if (!row) {
      const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
      const pub = b64u(await crypto.subtle.exportKey('raw', kp.publicKey));
      const priv = JSON.stringify(await crypto.subtle.exportKey('jwk', kp.privateKey));
      await env.DB.prepare('INSERT OR IGNORE INTO vapid (id, pub, priv, sub) VALUES (1, ?, ?, ?)').bind(pub, priv, origin || 'https://daily-dose.mkarstet.workers.dev').run();
      row = await env.DB.prepare('SELECT pub, priv, sub FROM vapid WHERE id = 1').first();
    }
    const key = await crypto.subtle.importKey('jwk', JSON.parse(row.priv), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    return { pub: row.pub, key, sub: row.sub };
  })().catch(e => { vapidP = null; throw e; });
}

async function vapidAuth(v, endpoint) {
  const aud = new URL(endpoint).origin;
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: v.sub })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, v.key, enc.encode(head + '.' + claims));
  return `vapid t=${head}.${claims}.${b64u(sig)}, k=${v.pub}`;
}

const hkdf = async (salt, ikm, info, len) => new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info },
  await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), len * 8));

// RFC 8291 "aes128gcm": one record.
async function encrypt(sub, text) {
  const uaPub = unb64u(sub.p256dh), auth = unb64u(sub.auth);
  const as = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey));
  const ua = await crypto.subtle.importKey('raw', uaPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: ua }, as.privateKey, 256));
  const ikm = await hkdf(auth, shared, cat(enc.encode('WebPush: info\0'), uaPub, asPub), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, cat(enc.encode(text), new Uint8Array([2]))));
  const rs = new Uint8Array(4); new DataView(rs.buffer).setUint32(0, 4096);
  return cat(salt, rs, new Uint8Array([asPub.length]), asPub, ct);
}

// Returns the push service's HTTP status (0 = network error).
export async function sendPush(env, dev, data) {
  const v = await vapid(env);
  try {
    const r = await fetch(dev.endpoint, {
      method: 'POST',
      headers: { authorization: await vapidAuth(v, dev.endpoint), ttl: '3600', urgency: 'high', 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream' },
      body: await encrypt(dev, JSON.stringify(data)),
    });
    return r.status;
  } catch (e) { console.error('push', e); return 0; }
}

// Every minute: send what's due. A reminder more than 30 minutes late (server was down) is dropped, not sent late.
export async function sendDue(env) {
  const t = Date.now();
  const { results } = await env.DB.prepare('SELECT d.rid, d.at, v.id, v.endpoint, v.p256dh, v.auth FROM push_due d JOIN push_devs v ON v.id = d.dev WHERE d.at <= ? AND d.at > ? LIMIT 500').bind(t, t - 30 * 60e3).all();
  await env.DB.prepare('DELETE FROM push_due WHERE at <= ?').bind(t).run();
  const gone = new Set(), last = new Map(), log = [];
  await Promise.all(results.map(async row => {
    const st = await sendPush(env, row, { r: row.rid });
    log.push(env.DB.prepare("INSERT INTO push_log (dev, kind, due, at, st) VALUES (?, 'send', ?, ?, ?)").bind(row.id, row.at, Date.now(), st));
    if (!last.has(row.id) || st < 200 || st >= 300) last.set(row.id, st);
    if (st === 404 || st === 410) gone.add(row.id); // the phone turned notifications off or the subscription expired
  }));
  log.push(env.DB.prepare('INSERT OR REPLACE INTO push_meta (k, v) VALUES (?, ?)').bind('cron', t));
  for (const [id, st] of last) { log.push(env.DB.prepare('INSERT OR REPLACE INTO push_last (dev, at, st) VALUES (?, ?, ?)').bind(id, t, st)); if (st < 200 || st >= 300) console.error('push refused', st); }
  await env.DB.batch(log);
  for (const id of gone) await env.DB.batch([env.DB.prepare('DELETE FROM push_devs WHERE id = ?').bind(id), env.DB.prepare('DELETE FROM push_due WHERE dev = ?').bind(id), env.DB.prepare('DELETE FROM push_last WHERE dev = ?').bind(id)]);
  await env.DB.prepare('DELETE FROM push_last WHERE dev NOT IN (SELECT id FROM push_devs)').run();
  if (new Date(t).getUTCMinutes() === 0) await env.DB.prepare('DELETE FROM push_log WHERE at < ?').bind(t - 14 * 864e5).run();
  // Phones not heard from in 60 days: forget them.
  await env.DB.prepare('DELETE FROM push_devs WHERE seen < ?').bind(t - 60 * 864e5).run();
  return results.length;
}
