// Status, group members, pinned chats and the app lock.
const NoxaMore = (() => {
  const contacts = () => chats.filter(c => !c.is_group && !c.blocked && !c.pending && !c.waiting).map(c => c.other);
  const button = (label, run, className = 'primary') => { const b = el('button', className, label); b.type = 'button'; b.onclick = run; return b; };
  function sheet(...nodes) { $('actionList').replaceChildren(...nodes); $('actions').classList.add('open'); }
  const close = () => $('actions').classList.remove('open');

  // ---------- Status: text or one small photo, encrypted separately for each contact, gone in 24 hours ----------
  async function shrinkPhoto(file) {
    const pic = await createImageBitmap(file), scale = Math.min(1, 720 / Math.max(pic.width, pic.height));
    const canvas = el('canvas'); canvas.width = Math.round(pic.width * scale); canvas.height = Math.round(pic.height * scale);
    canvas.getContext('2d').drawImage(pic, 0, 0, canvas.width, canvas.height);
    for (const quality of [.75, .55, .35]) { const url = canvas.toDataURL('image/jpeg', quality); if (url.length < 100000) return url; }
    throw new Error('That photo is too detailed. Try another.');
  }
  async function publish(text, image) {
    const post = crypto.randomUUID(), content = JSON.stringify({ text, image });
    const made = await Promise.allSettled([me, ...contacts()].map(async p => ({ post, owner: me.id, recipient: p.id, ...await NoxaCrypto.seal(await pairKey(p, 'status'), content, `${me.id}|${p.id}`) })));
    // One contact with a changed security key must not stop the others.
    const rows = made.filter(r => r.status === 'fulfilled').map(r => r.value);
    await api('/rest/v1/statuses', { method: 'POST', body: rows });
  }
  async function statusPage() {
    const input = el('textarea', 'field'); input.maxLength = 300; input.rows = 2; input.placeholder = 'What is on your mind?';
    const file = el('input'); file.type = 'file'; file.accept = 'image/*';
    const send = button('Post status', async () => {
      const text = input.value.trim();
      if (!text && !file.files[0]) return toast('Write something or choose a photo.');
      send.disabled = true;
      try { await publish(text, file.files[0] ? await shrinkPhoto(file.files[0]) : null); toast('Status posted for 24 hours.'); statusPage(); }
      catch (e) { toast(e.message); send.disabled = false; }
    });
    const list = el('div', '', 'Loading…');
    sheet(el('h2', '', 'Status'), el('p', 'center-sub', 'Seen by people you chat with, for 24 hours.'), input, file, send, list);
    try {
      const rows = await api(`/rest/v1/statuses?select=post,owner,ciphertext,iv,created_at&recipient=eq.${me.id}&order=created_at.desc&limit=60`);
      const cards = [];
      for (const row of rows) {
        const person = row.owner === me.id ? me : people.find(p => p.id === row.owner);
        if (!person) continue;
        try {
          const data = JSON.parse(await NoxaCrypto.open(await pairKey(person, 'status'), row.ciphertext, row.iv, `${row.owner}|${me.id}`));
          const card = el('article', 'status-card');
          card.append(el('strong', '', row.owner === me.id ? 'You' : person.display_name), el('time', '', clock(row.created_at)));
          if (typeof data.image === 'string' && data.image.startsWith('data:image/jpeg;base64,')) { const img = el('img'); img.src = data.image; img.alt = 'Status photo'; card.append(img); }
          if (data.text) card.append(el('p', '', String(data.text)));
          if (row.owner === me.id) card.append(button('Delete', async () => {
            try { await api(`/rest/v1/statuses?post=eq.${row.post}&owner=eq.${me.id}`, { method: 'DELETE' }); statusPage(); } catch (e) { toast(e.message); }
          }, 'text-btn danger-text'));
          cards.push(card);
        } catch {}
      }
      list.textContent = cards.length ? '' : 'No status yet.'; list.append(...cards);
    } catch (e) { list.textContent = e.message; }
  }
  $('statusBtn').onclick = statusPage;

  // ---------- Group members ----------
  function membersPage(chat) {
    const creator = chat.created_by === me.id, admin = creator || chat.mine.is_admin;
    const roles = new Map(members.filter(m => m.conversation_id === chat.id).map(m => [m.user_id, m.user_id === chat.created_by ? 'Creator' : m.is_admin ? 'Admin' : '']));
    const row = (person, label, run) => { const r = el('div', 'setting'), name = el('div'); name.append(el('strong', 'no-tr', person.display_name), el('small', 'no-tr', `@${person.handle} ${roles.get(person.id) || ''}`)); r.append(name); if (run) r.append(button(label, run, 'text-btn')); return r; };
    const change = async (path, body) => {
      try { await api(`/rest/v1/rpc/${path}`, { method: 'POST', body }); close(); fetchedAll = 0; poll(); toast('Group updated.'); }
      catch (e) { toast(e.message); }
    };
    const nodes = [el('h2', '', chat.title), el('p', 'center-sub', `${chat.others.length + 1} of 20 people`), row(me),
      ...chat.others.map(p => {
        const r = row(p, 'Remove', admin && p.id !== chat.created_by && (() => { if (confirm(`Remove ${p.display_name}?`)) change('remove_member', { chat: chat.id, person: p.id }); }));
        const isAdmin = roles.get(p.id) === 'Admin';
        if (creator) r.append(button(isAdmin ? 'Remove admin' : 'Make admin', () => change('set_admin', { chat: chat.id, person: p.id, make: !isAdmin }), 'text-btn'));
        return r;
      })];
    if (admin) {
      const file = el('input'); file.type = 'file'; file.accept = 'image/*'; file.hidden = true;
      file.onchange = async () => {
        try {
          const pic = await createImageBitmap(file.files[0]), side = Math.min(pic.width, pic.height), canvas = el('canvas'); canvas.width = canvas.height = 192;
          canvas.getContext('2d').drawImage(pic, (pic.width - side) / 2, (pic.height - side) / 2, side, side, 0, 0, 192, 192);
          await change('set_group_photo', { chat: chat.id, new_image: canvas.toDataURL('image/jpeg', .8) });
        } catch { toast('Could not use that picture.'); }
      };
      nodes.push(file, button('Change group photo', () => file.click()));
    }
    const extra = admin ? contacts().filter(p => !chat.others.some(o => o.id === p.id)) : [];
    if (extra.length) nodes.push(el('p', 'center-sub', 'Add people (they will also see earlier messages)'), ...extra.map(p => row(p, 'Add', async () => {
      try {
        const raw = await NoxaCrypto.open(await pairKey(wrapperOf(chat), `group|${chat.id}`), chat.mine.wrapped_key, chat.mine.wrap_iv, `${chat.id}|${me.id}`);
        const sealed = await NoxaCrypto.seal(await pairKey(p, `group|${chat.id}`), raw, `${chat.id}|${p.id}`);
        await change('add_member', { chat: chat.id, person: p.id, key: sealed.ciphertext, key_iv: sealed.iv });
      } catch (e) { toast(e.message); }
    })));
    sheet(...nodes);
  }
  const safety = $('safetyBtn').onclick;
  $('safetyBtn').onclick = () => { const chat = chats.find(c => c.id === activeId); if (chat?.is_group) membersPage(chat); else safety(); };

  // ---------- Pinned chats (kept on this phone) ----------
  const pinKey = () => `noxa-pinned-${session.userId}`;
  const pinned = id => (store.get(pinKey()) || []).includes(id);
  $('pinBtn').onclick = () => {
    if (!activeId) return;
    const list = store.get(pinKey()) || [], on = list.includes(activeId);
    store.set(pinKey(), on ? list.filter(x => x !== activeId) : [...list, activeId]);
    toast(on ? 'Chat unpinned.' : 'Chat pinned to the top.'); drawList(run);
  };

  // ---------- App lock: hides the screen until the PIN is typed ----------
  const PIN = 'noxa-pin';
  async function hash(pin, salt) {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations: 200000 }, key, 256);
    return [...new Uint8Array(bits)].join('.');
  }
  const lock = () => { if (store.get(PIN) && session) { $('pinInput').value = ''; $('lockLayer').classList.add('open'); } };
  const paintLock = () => { $('lockBtn').textContent = store.get(PIN) ? 'Turn off' : 'Turn on'; };
  $('lockBtn').onclick = async () => {
    if (store.get(PIN)) { store.remove(PIN); paintLock(); return toast('App lock is off.'); }
    const pin = prompt('Choose a PIN of 4 to 8 numbers'); if (pin === null) return;
    if (!/^\d{4,8}$/.test(pin)) return toast('Use 4 to 8 numbers.');
    if (prompt('Type the PIN again') !== pin) return toast('The PINs do not match.');
    const salt = crypto.randomUUID(); store.set(PIN, { salt, hash: await hash(pin, salt) }); paintLock(); toast('App lock is on.');
  };
  let wrong = 0;
  $('lockForm').onsubmit = async e => {
    e.preventDefault();
    const saved = store.get(PIN);
    if (saved && await hash($('pinInput').value, saved.salt) !== saved.hash) {
      $('pinInput').value = '';
      if (++wrong >= 5) { wrong = 0; store.remove(PIN); $('lockLayer').classList.remove('open'); await signOut(); return toast('Too many wrong PINs. Sign in with your password.'); }
      return toast('Wrong PIN.');
    }
    wrong = 0; $('lockLayer').classList.remove('open');
  };
  $('forgotPin').onclick = async () => { store.remove(PIN); $('lockLayer').classList.remove('open'); paintLock(); await signOut(); };
  let away = 0;
  document.addEventListener('visibilitychange', () => { if (document.hidden) away = Date.now(); else if (away && Date.now() - away > 60000) lock(); });
  paintLock(); lock();
  return { pinned };
})();
