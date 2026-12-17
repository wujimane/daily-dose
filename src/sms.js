// Emergency contacts: a text to someone you trust when a dose is still untaken some time after it was due.
// Privacy: the phone uploads only alert times and the dose time to quote ("8:00 AM"). No med names reach the server
// or the texting provider. The server stores each contact's number to text them, and nothing about them else
// (their name stays in your encrypted data). A contact gets nothing until they agree on a page we text them.
// Texting needs a Twilio account: TWILIO_SID, TWILIO_TOKEN (secrets) and TWILIO_FROM (the number).
// Without them, contacts can still be added, and their invites go out once texting is switched on.

export const SMS_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS sms_contacts (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, phone TEXT NOT NULL, sender TEXT NOT NULL, status TEXT NOT NULL, tok_hash TEXT NOT NULL, invited INTEGER, answered INTEGER, created INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS sms_contacts_user ON sms_contacts(user_id)`,
  `CREATE TABLE IF NOT EXISTS sms_due (user_id TEXT NOT NULL, at INTEGER NOT NULL, label TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS sms_due_at ON sms_due(at)`,
  `CREATE INDEX IF NOT EXISTS sms_due_user ON sms_due(user_id)`,
  `CREATE TABLE IF NOT EXISTS sms_sent (user_id TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS sms_sent_user ON sms_sent(user_id, at)`,
];
export const MAX_CONTACTS = 3;
const ALERTS_PER_DAY = 4; // per person, so a broken schedule can't flood anyone
const INVITES_PER_DAY = 5;

export const smsOn = env => !!(env.TWILIO_SID && env.TWILIO_TOKEN && env.TWILIO_FROM);

// US numbers by default: "(555) 123-4567" → "+15551234567". Other countries need the + and country code.
export function phone(v) {
  const s = String(v || '').trim(), d = s.replace(/[^\d]/g, '');
  if (s.startsWith('+')) return d.length >= 8 && d.length <= 15 ? '+' + d : null;
  if (d.length === 10) return '+1' + d;
  if (d.length === 11 && d[0] === '1') return '+' + d;
  return null;
}
export const masked = p => p.slice(0, -4).replace(/\d/g, '•') + p.slice(-4);

// Returns 'ok', 'stopped' (they replied STOP), or 'fail'.
export async function sendText(env, to, body) {
  if (!smsOn(env)) return 'fail';
  const base = env.TWILIO_API || 'https://api.twilio.com';
  try {
    const r = await fetch(`${base}/2010-04-01/Accounts/${env.TWILIO_SID}/Messages.json`, {
      method: 'POST',
      headers: { authorization: 'Basic ' + btoa(env.TWILIO_SID + ':' + env.TWILIO_TOKEN), 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ To: to, [env.TWILIO_FROM.startsWith('MG') ? 'MessagingServiceSid' : 'From']: env.TWILIO_FROM, Body: body }),
    });
    if (r.ok) return 'ok';
    const j = await r.json().catch(() => ({}));
    if (j.code === 21610) return 'stopped'; // the number replied STOP
    console.error('sms', r.status, j.code, j.message);
    return 'fail';
  } catch (e) { console.error('sms', e); return 'fail'; }
}

export const inviteText = (sender, url) => `Daily Dose: ${sender} would like to text you if they miss a scheduled medication dose, so you can check in. To agree, open ${url} . Reply STOP to opt out.`;
export const alertText = (sender, when) => `Daily Dose: ${sender} hasn't checked off a medication dose that was due at ${when}. You may want to check in with them. Reply STOP to stop these texts.`;
export const welcomeText = sender => `Daily Dose: Thanks. You'll get a text if ${sender} misses a dose. Reply STOP any time to stop.`;

const sentToday = async (env, userId, kind) => (await env.DB.prepare('SELECT COUNT(*) n FROM sms_sent WHERE user_id = ? AND kind = ? AND at > ?').bind(userId, kind, Date.now() - 864e5).first()).n;
export const invitesLeft = async (env, userId) => INVITES_PER_DAY - await sentToday(env, userId, 'invite');

// Invite one contact (its token is made fresh, so an old link stops working).
export async function invite(env, c, origin, sha256, randId) {
  const tok = randId(18);
  const r = await sendText(env, c.phone, inviteText(c.sender, `${origin}/api/sms/ok?t=${tok}`));
  if (r === 'ok') {
    await env.DB.batch([env.DB.prepare('UPDATE sms_contacts SET status = ?, tok_hash = ?, invited = ? WHERE id = ?').bind('invited', await sha256(tok), Date.now(), c.id),
      env.DB.prepare('INSERT INTO sms_sent (user_id, at, kind) VALUES (?, ?, ?)').bind(c.user_id, Date.now(), 'invite')]);
  } else if (r === 'stopped') await env.DB.prepare('UPDATE sms_contacts SET status = ? WHERE id = ?').bind('stopped', c.id).run();
  return r;
}

// Every minute: invites waiting for texting to be switched on, then alerts that are due.
export async function sendAlerts(env, origin, sha256, randId) {
  const t = Date.now();
  if (!smsOn(env)) return 0;
  const { results: queued } = await env.DB.prepare('SELECT * FROM sms_contacts WHERE status = ? LIMIT 20').bind('queued').all();
  for (const c of queued) if (await invitesLeft(env, c.user_id) > 0) await invite(env, c, origin, sha256, randId);
  const { results: due } = await env.DB.prepare('SELECT user_id, at, label FROM sms_due WHERE at <= ? AND at > ? ORDER BY at LIMIT 200').bind(t, t - 30 * 60e3).all();
  await env.DB.prepare('DELETE FROM sms_due WHERE at <= ?').bind(t).run();
  let n = 0;
  for (const d of due) {
    if (await sentToday(env, d.user_id, 'alert') >= ALERTS_PER_DAY) continue;
    const { results: cs } = await env.DB.prepare('SELECT id, phone, sender FROM sms_contacts WHERE user_id = ? AND status = ?').bind(d.user_id, 'active').all();
    for (const c of cs) {
      const r = await sendText(env, c.phone, alertText(c.sender, d.label));
      if (r === 'stopped') await env.DB.prepare('UPDATE sms_contacts SET status = ? WHERE id = ?').bind('stopped', c.id).run();
      if (r === 'ok') n++;
    }
    if (cs.length) await env.DB.prepare('INSERT INTO sms_sent (user_id, at, kind) VALUES (?, ?, ?)').bind(d.user_id, t, 'alert').run();
  }
  await env.DB.prepare('DELETE FROM sms_sent WHERE at < ?').bind(t - 2 * 864e5).run();
  return n;
}

// The page a contact opens from the invite text. Agreeing is a button (a POST), so a link preview can't agree for them.
export const escHtml = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// What may go into a text: a first name or nickname, and a time like "8:00 AM" (made on the phone). Nothing else.
export const senderOk = v => typeof v === 'string' && /^[\p{L}\p{N}][\p{L}\p{N} '-]{0,29}$/u.test(v.trim());
export const labelOk = v => typeof v === 'string' && /^(1[0-2]|[1-9]):[0-5]\d (AM|PM)$/.test(v);
export function okPage(title, body, form) {
  const h = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Daily Dose</title>
<style>:root{color-scheme:light dark}body{font:17px/1.5 -apple-system,system-ui,sans-serif;max-width:30em;margin:0 auto;padding:28px 20px;background:light-dark(#fff,#0d1711);color:light-dark(#13221a,#e8f3ec)}
h1{font-size:24px;margin:0 0 10px}p{margin:0 0 14px}.m{color:light-dark(#5b6b61,#9db3a5);font-size:15px}
button{font:inherit;font-weight:700;border-radius:12px;padding:12px 18px;margin:0 8px 8px 0;border:2px solid #1d7a45;background:#1d7a45;color:#fff}button.no{background:transparent;color:light-dark(#1d7a45,#4cc27a)}</style></head>
<body><h1>${title}</h1>${body}${form || ''}</body></html>`;
  return new Response(h, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'referrer-policy': 'same-origin' } });
}
