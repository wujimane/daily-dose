'use strict';
// Emergency contacts: someone you trust gets a text when a dose is still untaken a while after it was due.
// Their name stays in your encrypted data (S.contacts); the server keeps only their number. Texts never name a med.
(() => {
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const picker = 'contacts' in navigator && 'ContactsManager' in window;
  let list = null, on = false, view = 'list', msg = '', busy = false, sig = '', sigAt = 0, timer = null, form = {};

  async function api(method, path, data) {
    const r = await fetch(path, { method, credentials: 'same-origin', headers: data ? { 'content-type': 'application/json' } : {}, body: data ? JSON.stringify(data) : undefined });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || 'Something went wrong. Try again.'), { status: r.status });
    return j;
  }
  const S = () => DD.get();
  const nameOf = c => ((S().contacts || []).find(x => x.id === c.id) || {}).name || c.phone;
  const STATUS = {
    queued: 'Their invite goes out once texting is switched on',
    invited: 'Invite sent. Waiting for them to agree',
    active: 'Gets a text if you miss a dose',
    declined: 'Said no to texts',
    stopped: 'Replied STOP, so they won\'t get texts',
  };

  // The coming week's alert times. Only sent while someone has agreed or might.
  async function upload(force) {
    if (!list || !list.some(c => c.status !== 'declined' && c.status !== 'stopped') || !window.DD_READY) return;
    const items = DD.alertPlan(7), s = JSON.stringify(items);
    if (!force && s === sig && Date.now() - sigAt < 6 * 3600e3) return;
    try { await api('PUT', '/api/sms/plan', { items }); sig = s; sigAt = Date.now(); } catch (e) {}
  }
  const changed = () => { if (!list || !list.length) return; clearTimeout(timer); timer = setTimeout(() => upload().catch(() => {}), 1500); };

  async function load() {
    try { const r = await api('GET', '/api/sms/contacts'); list = r.list; on = r.on; } catch (e) { list = null; }
    render(); upload().catch(() => {});
  }

  function render() {
    const el = $('#alerts'); if (!el) return;
    el.hidden = !list;
    if (!list) return;
    const st = S(), note = msg ? `<p class="flag" role="status">${esc(msg)}</p>` : '';
    let h = '<h3>Emergency contacts</h3>';
    if (view === 'add') {
      h += `<p class="muted">They'll get a text asking them to agree. Until they do, they get nothing.</p>
        ${picker ? '<button class="btn ghost small" type="button" id="alPick">Choose from your contacts</button>' : ''}
        <label for="alName">Their name</label><input id="alName" autocomplete="off" maxlength="40" placeholder="e.g. Mom" value="${esc(form.name || '')}">
        <label for="alPhone">Their mobile number</label><input id="alPhone" type="tel" inputmode="tel" autocomplete="off" placeholder="(555) 123-4567" value="${esc(form.phone || '')}">
        <label for="alSender">Your name in the texts</label><input id="alSender" autocomplete="given-name" maxlength="30" placeholder="e.g. Mason" value="${esc(form.sender ?? st.alertName ?? '')}">
        <p class="muted small">The invite reads: "Daily Dose: <span id="alSays">${esc(form.sender ?? st.alertName ?? '') || 'Your name'}</span> would like to text you if they miss a scheduled medication dose, so you can check in…"</p>${note}
        <div class="acts"><button class="btn" type="button" id="alSend" ${busy ? 'disabled' : ''}>${busy ? 'Adding…' : on ? 'Send invite' : 'Add contact'}</button><button class="btn ghost" type="button" id="alBack">Cancel</button></div>`;
    } else {
      h += `<p class="muted">Pick someone who gets a text if a dose is still unchecked ${hrs(st.alertAfter)} after it was due. Good for a parent, partner or caregiver. Texts never name your meds.</p>`;
      if (!on) h += `<p class="muted small"><b>Texting is being set up.</b> You can add contacts now; their invite goes out as soon as it's switched on.</p>`;
      h += note + list.map(c => `<div class="set"><span><b>${esc(nameOf(c))}</b><br><span class="muted">${esc(STATUS[c.status] || '')}</span></span><span class="medb">${c.status === 'invited' && Date.now() - (c.invited || 0) > 3600e3 ? `<button class="btn ghost small" data-alresend="${esc(c.id)}">Resend</button>` : ''}<button class="btn ghost small" data-alrm="${esc(c.id)}">Remove</button></span></div>`).join('');
      if (list.length) h += `<label for="alAfter">Text them if a dose is still unchecked after</label><select id="alAfter">${[60, 120, 180, 240].map(m => `<option value="${m}" ${m === (st.alertAfter || 120) ? 'selected' : ''}>${hrs(m)}</option>`).join('')}</select>
        <p class="muted small">If you take a dose but don't tap Taken (or your phone is off), they'll still get the text.</p>`;
      if (list.length < 3) h += `<div class="acts"><button class="btn ${list.length ? 'ghost' : ''}" type="button" id="alAdd">Add a contact</button></div>`;
    }
    el.innerHTML = h;
    wire();
  }
  const hrs = m => { m = m || 120; return m % 60 ? m + ' minutes' : (m / 60) + (m === 60 ? ' hour' : ' hours'); };

  function keep() { form = { name: $('#alName')?.value, phone: $('#alPhone')?.value, sender: $('#alSender')?.value }; }
  function wire() {
    const q = (s, f, ev = 'onclick') => { const e = $(s); if (e) e[ev] = f; };
    q('#alAdd', () => { view = 'add'; msg = ''; form = {}; render(); $('#alName')?.focus(); });
    q('#alBack', () => { view = 'list'; msg = ''; render(); });
    q('#alSender', () => { const s = $('#alSays'); if (s) s.textContent = $('#alSender').value || 'Your name'; }, 'oninput');
    q('#alPick', async () => {
      try {
        const [c] = await navigator.contacts.select(['name', 'tel'], { multiple: false }); if (!c) return;
        keep(); form.name = (c.name || [])[0] || form.name; form.phone = (c.tel || [])[0] || form.phone; render();
      } catch (e) {}
    });
    q('#alSend', add);
    q('#alAfter', e => DD.update(S => { S.alertAfter = +e.target.value; }), 'onchange');
    for (const b of document.querySelectorAll('[data-alrm]')) b.onclick = () => remove(b);
    for (const b of document.querySelectorAll('[data-alresend]')) b.onclick = async () => {
      try { await api('POST', '/api/sms/resend', { id: b.dataset.alresend }); DD.toast('Invite sent again.'); await load(); } catch (e) { msg = e.message; render(); }
    };
  }

  async function add() {
    keep();
    const name = (form.name || '').trim(), sender = (form.sender || '').trim();
    if (!name) { msg = 'Enter their name.'; return render(); }
    busy = true; msg = ''; render();
    try {
      const prev = S().alertName, r = await api('POST', '/api/sms/add', { phone: form.phone, sender });
      DD.update(S => { S.contacts = (S.contacts || []).filter(x => x.id !== r.id).concat({ id: r.id, name }); S.alertName = sender; });
      if (prev && sender !== prev) await api('POST', '/api/sms/sender', { sender }).catch(() => {}); // the same name in every text
      busy = false; view = 'list'; form = {};
      DD.toast(r.status === 'invited' ? 'Invite sent to ' + name + '.' : name + ' added.');
      await load(); upload(true).catch(() => {});
    } catch (e) { busy = false; msg = e.message; render(); }
  }
  async function remove(b) {
    if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = 'Tap again'; return; }
    const id = b.dataset.alrm;
    try { await api('POST', '/api/sms/remove', { id }); } catch (e) { if (e.status !== 404) { msg = e.message; return render(); } }
    DD.update(S => { S.contacts = (S.contacts || []).filter(x => x.id !== id); });
    DD.toast('Removed.'); await load();
  }

  document.addEventListener('visibilitychange', () => { if (!document.hidden && list && !document.body.classList.contains('gated')) load(); });
  window.DDAlerts = { changed, load, render, _test: { upload: () => upload(true) } };
  // Signed in or out: account.js re-renders Settings; load when Settings opens.
  // Only once signed in and unlocked (the body loses 'gated'), and again whenever Settings opens.
  const ready = () => !document.body.classList.contains('gated') && !document.body.classList.contains('booting');
  let tried = false;
  const start = () => {
    const go = () => { if (ready() && !tried) { tried = true; load(); } };
    go();
    new MutationObserver(() => { if (!ready()) { tried = false; list = null; render(); } else go(); }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
    new MutationObserver(() => { if (!$('#v-settings').hidden && ready()) load(); }).observe($('#v-settings'), { attributes: true, attributeFilter: ['hidden'] });
  };
  if (window.DD_READY) start(); else document.addEventListener('dd-ready', start, { once: true });
})();
