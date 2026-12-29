// Safety: signed-in phones, new sign-in alerts, private "seen", view-once photos.
const NoxaSafety = (() => {
  const rpc = (name, body = {}) => api(`/rest/v1/rpc/${name}`, { method: 'POST', body });
  function sheet(...nodes) { $('actionList').replaceChildren(...nodes); $('actions').classList.add('open'); }
  const close = () => $('actions').classList.remove('open');
  function button(label, run, className = 'primary') { const b = el('button', className, label); b.type = 'button'; b.onclick = run; return b; }
  function row(title, sub, label, run) {
    const box = el('div', 'setting'), words = el('div'), act = button(label, () => run(act), 'text-btn');
    words.append(el('strong', '', title), el('small', '', sub)); box.append(words, act);
    return box;
  }

  // ---------- Me page ----------
  const privacyRow = (title, sub, flag) => row(title, sub, 'Off', b => {
    const on = !NoxaPlus.flag(flag); NoxaPlus.setFlag(flag, on); paint();
    toast(on ? 'Hidden. You also will not see other people’s.' : 'Showing again.');
  });
  const seenRow = privacyRow('Hide my last seen', 'Also hides “online”.', 'hideSeen');
  const readRow = privacyRow('Hide my seen ticks', 'People only see that it arrived.', 'hideRead');
  function paint() {
    for (const [box, flag] of [[seenRow, 'hideSeen'], [readRow, 'hideRead']]) box.querySelector('button').textContent = session && NoxaPlus.flag(flag) ? 'On' : 'Off';
  }
  const devicesRow = row('Signed-in phones', 'See where your account is open.', 'Open', () => { $('settings').classList.remove('open'); devicesPage(); });
  const page = row('Privacy', 'What NOXA can and cannot see.', 'Read', () => window.open('privacy.html', '_blank', 'noopener'));
  $('meCard').after(devicesRow, seenRow, readRow, page);
  $('settingsBtn').addEventListener('click', paint);
  document.querySelector('[data-tab="me"]')?.addEventListener('click', paint);

  // ---------- Signed-in phones ----------
  function deviceName(agent = '') {
    const system = /iPhone/.test(agent) ? 'iPhone' : /iPad/.test(agent) ? 'iPad' : /Android/.test(agent) ? 'Android phone' : /Windows/.test(agent) ? 'Windows computer' : /Mac OS/.test(agent) ? 'Mac' : /Linux/.test(agent) ? 'Linux computer' : 'Unknown device';
    const app = /Edg\//.test(agent) ? 'Edge' : /OPR\//.test(agent) ? 'Opera' : /SamsungBrowser/.test(agent) ? 'Samsung Internet' : /Firefox|FxiOS/.test(agent) ? 'Firefox' : /Chrome|CriOS/.test(agent) ? 'Chrome' : /Safari/.test(agent) ? 'Safari' : '';
    return app ? `${system} · ${app}` : system;
  }
  const knownKey = () => `noxa-devices-${session.userId}`;
  const thisEndpoint = async () => (await (await navigator.serviceWorker?.getRegistration())?.pushManager?.getSubscription())?.endpoint || null;
  async function devicesPage() {
    let list;
    try { list = await rpc('my_sessions'); } catch (e) { return toast(e.message); }
    store.set(knownKey(), list.map(d => d.id)); alertBox.hidden = true;
    const end = async (target, question) => {
      if (!confirm(question)) return;
      try {
        await rpc('end_sessions', { target, keep_endpoint: await thisEndpoint().catch(() => null) });
        toast('Signed out.'); devicesPage();
      } catch (e) { toast(e.message); }
    };
    const cards = list.map(d => {
      const card = el('div', 'device-card'), words = el('span');
      words.append(el('strong', '', d.current ? `${deviceName(d.agent)} (this one)` : deviceName(d.agent)), el('small', '', `Signed in ${clock(d.created)} · last used ${clock(d.active)}`));
      card.append(words);
      if (!d.current) card.append(button('Sign out', () => end(d.id, 'Sign out that device?'), 'text-btn danger-text'));
      return card;
    });
    sheet(el('h2', '', 'Signed-in phones'), ...cards,
      ...(list.length > 1 ? [button('Sign out everywhere else', () => end(null, 'Sign out every device except this one?'), 'primary remove')] : []),
      el('p', 'center-sub', 'A signed-out device closes within an hour, usually in seconds. If someone knows your password they can sign in again, so keep it private.'));
  }

  // ---------- New sign-in alert ----------
  const alertBox = button('', () => devicesPage(), 'signin-alert');
  alertBox.hidden = true;
  $('chatList').before(alertBox);
  let checkedFor = null, checkedAt = 0;
  async function check() {
    const list = await rpc('my_sessions').catch(() => null);
    if (!list || !session) return;
    const known = store.get(knownKey());
    if (!known) return store.set(knownKey(), list.map(d => d.id));
    const fresh = list.find(d => !d.current && !known.includes(d.id));
    alertBox.hidden = !fresh;
    if (fresh) alertBox.textContent = `🔐 New sign-in: ${deviceName(fresh.agent)}, ${clock(fresh.created)}. Tap to check.`;
    // My own sign-in is never news later.
    const mine = list.find(d => d.current);
    if (mine && !known.includes(mine.id)) store.set(knownKey(), [...known, mine.id]);
  }
  setInterval(() => {
    if (!session || !me) { checkedFor = null; alertBox.hidden = true; return; }
    if (document.hidden || (checkedFor === session.userId && Date.now() - checkedAt < 120000)) return;
    checkedFor = session.userId; checkedAt = Date.now(); check(); paint();
  }, 2000);
  const announce = () => api('/functions/v1/push', { method: 'POST', body: { action: 'signin' } }).catch(() => {});

  // ---------- View-once photos ----------
  const picker = el('input'); picker.type = 'file'; picker.accept = 'image/jpeg,image/png,image/webp'; picker.hidden = true;
  document.body.append(picker);
  let target = null;
  picker.onchange = () => {
    const file = picker.files[0]; picker.value = '';
    if (file && target) NoxaMedia.sendFile(file, target, undefined, null, true);
  };
  function sendOnce(chat) { target = chat; picker.click(); }
  function drawOnce(box, f, message) {
    if (message.sender_id === me.id) return box.append(el('span', 'once-note', '👁 View-once photo · not opened yet'));
    const b = button('👁 View-once photo · tap to open', async () => {
      b.disabled = true; b.textContent = 'Opening…';
      try {
        const data = await api(`/storage/v1/object/authenticated/media/${f.path}`, { file: true });
        const url = URL.createObjectURL(new Blob([await NoxaCrypto.openFile(data, f.key, f.iv)], { type: f.mime }));
        await rpc('open_once', { msg: message.id });
        show(url); poll();
      } catch (e) { b.disabled = false; b.textContent = '👁 Could not open. Tap to retry.'; }
    }, 'text-btn');
    box.append(b);
  }
  function show(url) {
    const layer = el('div', 'once-layer'), img = el('img'), done = () => { URL.revokeObjectURL(url); layer.remove(); };
    img.src = url; img.alt = 'View-once photo'; img.draggable = false; img.oncontextmenu = e => e.preventDefault();
    layer.append(el('p', '', 'You can only see this once.'), img, button('Close', done));
    document.body.append(layer);
  }

  return { sendOnce, drawOnce, announce, devicesPage };
})();
