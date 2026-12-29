// Look and feel, profiles, stickers, location, forwarding and offline use.
const NoxaExtras = (() => {
  // ---------- Appearance (kept on this phone only) ----------
  const look = Object.assign({ theme: 'light', accent: 'blue', size: '14', font: 'standard', wall: 'plain' }, store.get('noxa-look2'));
  function paint() {
    const d = document.documentElement;
    d.dataset.theme = look.theme; d.dataset.accent = look.accent; d.dataset.font = look.font; d.dataset.wall = look.wall;
    document.querySelector('meta[name=theme-color]').content = look.theme === 'dark' ? '#07090b' : '#ffffff';
    document.querySelectorAll('#dots button').forEach(b => b.setAttribute('aria-pressed', b.dataset.accent === look.accent));
    d.style.setProperty('--chat-size', `${look.size}px`);
  }
  paint();
  for (const key of Object.keys(look).filter(k => $(`look-${k}`))) {
    const select = $(`look-${key}`);
    select.value = look[key];
    select.onchange = () => { look[key] = select.value; store.set('noxa-look2', look); paint(); };
  }

  const DOTS = { blue: '#1d7fe0', purple: '#7442e8', red: '#d8452f', black: '#1f2a30' };
  document.querySelectorAll('#dots button').forEach(b => {
    b.style.background = DOTS[b.dataset.accent];
    b.onclick = () => { look.accent = b.dataset.accent; store.set('noxa-look2', look); paint(); };
  });

  // ---------- Offline: keep what is already encrypted, so chats open without internet ----------
  const photoKey = () => `noxa-photos-${session.userId}`;
  const boxKey = () => `noxa-offline-${session.userId}`, outKey = () => `noxa-outbox-${session.userId}`;
  function save() {
    if (!session || !me) return;
    const kept = [...messages.values()].filter(live).sort((a, b) => a.created_at.localeCompare(b.created_at)).slice(-300);
    store.set(boxKey(), { me, convs, members, people, blocks, messages: kept });
    store.set(photoKey(), [...avatars]);
  }
  function load() {
    const saved = store.get(boxKey());
    if (!saved) return false;
    ({ me, convs, members, people, blocks } = saved);
    saved.messages.forEach(m => messages.set(m.id, m));
    for (const [id, photo] of store.get(photoKey()) || []) avatars.set(id, photo);
    return true;
  }
  const waiting = () => store.get(outKey()) || [];
  const queue = body => store.set(outKey(), [...waiting(), body]);
  let flushing = false;
  async function flush() {
    if (flushing || !session) return;
    flushing = true;
    try {
      for (let list = waiting(); list.length; list = waiting()) {
        try { await api('/rest/v1/messages', { method: 'POST', body: list[0] }); NoxaPush.notify(list[0].conversation_id, 'message'); }
        catch (e) { if (!e.status || e.status >= 500) break; toast('A waiting message could not be sent.'); }
        store.set(outKey(), waiting().slice(1));
      }
    } finally { flushing = false; }
  }
  function forget() { store.remove(boxKey()); store.remove(outKey()); store.remove(photoKey()); }
  addEventListener('online', () => { if (me) poll(); });

  // ---------- A small sheet used by stickers and forwarding ----------
  function sheet(...nodes) { $('actionList').replaceChildren(...nodes); $('actions').classList.add('open'); }
  const close = () => $('actions').classList.remove('open');
  function button(label, run, className = 'primary') { const b = el('button', className, label); b.type = 'button'; b.onclick = () => { close(); run(); }; return b; }
  const current = () => chats.find(c => c.id === activeId);
  async function sendText(chat, text) {
    try { if (chat.blocked) throw new Error('Messages are blocked in this chat.'); await post(chat, text); poll(); }
    catch (e) { toast(e.message); }
  }

  // ---------- Stickers and location ----------
  const STICKERS = ['😀', '😂', '🥰', '😎', '🤔', '😭', '😡', '🥳', '👍', '👏', '🙏', '💪', '🔥', '🎉', '❤️', '💔', '🌹', '☕', '⚽', '🚚', '🇺🇬', '✅', '❓', '😴'];
  function shareLocation() {
    const chat = current();
    if (!chat) return;
    if (!navigator.geolocation) return toast('This phone cannot share location here.');
    if (!confirm(`Send where you are now to ${chat.title}?`)) return;
    toast('Finding you…');
    navigator.geolocation.getCurrentPosition(
      p => sendText(chat, `📍 My location\nhttps://maps.google.com/?q=${p.coords.latitude.toFixed(5)},${p.coords.longitude.toFixed(5)}`),
      () => toast('Turn on location and allow NOXA to use it.'), { enableHighAccuracy: true, timeout: 15000 });
  }
  $('moreBtn').onclick = () => {
    const grid = el('div', 'sticker-grid');
    grid.append(...STICKERS.map(s => button(s, () => sendText(current(), s), '')));
    sheet(grid, button('📍 Share my location', shareLocation), button('📊 Create a poll', () => NoxaWorld.newPoll()));
  };

  // ---------- Forwarding ----------
  function forward(message, text) {
    const list = chats.filter(c => !c.blocked && !c.pending).map(c => button(c.title, async () => {
      try {
        const body = NoxaMedia.unwrap(text).body, file = NoxaMedia.parse(body);
        if (!file) return sendText(c, body);
        const data = await api(`/storage/v1/object/authenticated/media/${file.path}`, { file: true });
        const blob = new Blob([await NoxaCrypto.openFile(data, file.key, file.iv)], { type: file.mime });
        blob.name = file.n;
        await NoxaMedia.sendFile(blob, c, file.d, null);
      } catch (e) { toast(e.message); }
    }));
    sheet(el('p', 'center-sub', 'Forward to'), ...list);
  }

  // ---------- Profile page ----------
  async function profile(userId) {
    const own = userId === me.id, person = own ? me : people.find(p => p.id === userId);
    if (!person) return;
    const [details] = await api(`/rest/v1/profile_details?select=about,hidden&user_id=eq.${userId}`).catch(() => [undefined]);
    paintAv($('pAv'), person.display_name, userId);
    $('pName').textContent = person.display_name; $('pHandle').textContent = `@${person.handle}`;
    $('pAbout').textContent = details?.about || (own ? 'You have not written anything about yourself yet.' : 'Nothing to show. This person has not added details, or keeps them private.');
    $('pEdit').hidden = !own;
    if (own) { $('pInput').value = details?.about || ''; $('pHidden').checked = !!details?.hidden; }
    $('profile').classList.add('open');
  }
  $('pSave').onclick = async () => {
    try {
      await api('/rest/v1/rpc/save_profile', { method: 'POST', body: { new_about: $('pInput').value.trim(), is_hidden: $('pHidden').checked } });
      toast($('pHidden').checked ? '🔒 Profile saved and locked.' : 'Profile saved.'); profile(me.id);
    } catch (e) { toast(e.message); }
  };
  // The button is only shown to the owner. The server checks again before giving any data.
  $('settingsBtn').addEventListener('click', async () => {
    $('ownerLink').hidden = true;
    $('ownerLink').hidden = await api('/rest/v1/rpc/is_owner', { method: 'POST', body: {} }).catch(() => false) !== true;
  });
  $('myAv').onclick = () => profile(me.id);
  $('headPerson').onclick = () => { const c = current(); if (c && !c.is_group) profile(c.other.id); };

  return { save, load, queue, flush, forget, forward, waiting };
})();
