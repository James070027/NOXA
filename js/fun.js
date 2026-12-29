// One-tap invite, day labels, own wallpaper, shared lists and "On this day".
const NoxaFun = (() => {
  function sheet(...nodes) { $('actionList').replaceChildren(...nodes); $('actions').classList.add('open'); }
  const close = () => $('actions').classList.remove('open');
  function button(label, run, className = 'primary') { const b = el('button', className, label); b.type = 'button'; b.onclick = run; return b; }
  function row(title, sub, label, run) {
    const box = el('div', 'setting'), text = el('div');
    text.append(el('strong', '', title), el('small', '', sub));
    box.append(text, button(label, run, 'text-btn'));
    return box;
  }

  // ---------- Invite friends ----------
  async function invite() {
    const link = `${location.origin}${location.pathname}#add=${me.handle}`;
    const text = `I’m on NOXA, a private messenger with no phone number. Tap to chat with me (@${me.handle}):`;
    if (navigator.share) {
      try { return await navigator.share({ title: 'Join me on NOXA', text, url: link }); }
      catch (e) { if (e.name === 'AbortError') return; }
    }
    const full = encodeURIComponent(`${text} ${link}`);
    const to = (label, href) => { const a = el('a', 'primary invite-link', label); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; return a; };
    sheet(el('h2', '', 'Invite a friend'), to('Send on WhatsApp', `https://wa.me/?text=${full}`), to('Send by SMS', `sms:?body=${full}`),
      button('Copy invitation', async () => { try { await navigator.clipboard.writeText(`${text} ${link}`); toast('Copied.'); close(); } catch { toast('Copy the link on the Me page instead.'); } }, 'text-btn'));
  }
  const inviteButton = button('💌 Invite a friend', () => { $('newChat').classList.remove('open'); invite(); }, 'skip');
  $('groupBtn').before(inviteButton);
  $('meCard').after(row('Invite a friend', 'Send your link on WhatsApp or SMS.', 'Invite', () => { $('settings').classList.remove('open'); invite(); }));

  // ---------- "Today" and "Yesterday" between messages ----------
  function dayName(date) {
    const start = d => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const ago = Math.round((start(new Date()) - start(date)) / 86400000);
    if (ago === 0) return 'Today';
    if (ago === 1) return 'Yesterday';
    return date.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', ...(date.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) });
  }
  function days() {
    const thread = $('thread');
    thread.querySelectorAll('.day-sep').forEach(n => n.remove());
    let last = '';
    for (const msg of thread.querySelectorAll('.msg')) {
      const m = messages.get(msg.dataset.id);
      if (!m) continue;
      const name = dayName(new Date(m.created_at));
      if (name !== last) msg.before(el('p', 'day-sep', name));
      last = name;
    }
  }

  // ---------- My own photo as chat wallpaper (stays on this phone) ----------
  const WALL = 'noxa-wall';
  const paintWall = () => {
    const picture = store.get(WALL);
    if (picture) document.documentElement.style.setProperty('--wall-photo', `url("${picture}")`);
    else document.documentElement.style.removeProperty('--wall-photo');
  };
  const picker = el('input'); picker.type = 'file'; picker.accept = 'image/*'; picker.hidden = true;
  document.body.append(picker);
  function choose(value) { const select = $('look-wall'); select.value = value; select.dispatchEvent(new Event('change')); }
  picker.onchange = async () => {
    const file = picker.files[0]; picker.value = '';
    if (!file) return;
    try {
      const img = await createImageBitmap(file), scale = Math.min(1, 1000 / Math.max(img.width, img.height));
      const canvas = el('canvas'); canvas.width = Math.round(img.width * scale); canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL('image/jpeg', 0.75);
      store.set(WALL, data);
      if (store.get(WALL) !== data) throw new Error('full');
      paintWall(); choose('photo'); toast('Wallpaper set.');
    } catch { toast('That picture could not be used. Try another one.'); }
  };
  $('look-wall').closest('.setting').after(row('My own wallpaper', 'A photo from your phone. It stays on this phone.', 'Choose photo', () => picker.click()));
  paintWall();

  // ---------- Shared lists anyone in the chat can tick ----------
  function parseList(text) {
    if (text?.[0] !== '\u0006') return null;
    try {
      const l = JSON.parse(text.slice(1));
      if (typeof l.t !== 'string' || !Array.isArray(l.i)) return null;
      return { t: l.t, i: l.i.slice(0, 60).map(x => [String(x[0]), x[1] ? 1 : 0, String(x[2] || '')]) };
    } catch { return null; }
  }
  const pack = list => '\u0006' + JSON.stringify(list);
  // Always change the newest copy, and try again if someone else ticked at the same moment.
  async function change(chat, id, edit) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const [m] = await api(`/rest/v1/messages?select=*&id=eq.${id}`);
      const list = m && !m.deleted && parseList(await read(chat, m));
      if (!list) throw new Error('This list is no longer there.');
      edit(list);
      const sealed = await NoxaCrypto.seal(await keyFor(chat), pack(list), `${chat.id}|${m.sender_id}`);
      if (await api('/rest/v1/rpc/edit_shared', { method: 'POST', body: { msg: id, new_ciphertext: sealed.ciphertext, new_iv: sealed.iv, seen: m.changed_at || null } })) {
        NoxaPush.notify(chat.id, 'message');
        return poll();
      }
    }
    throw new Error('Could not save. Please try again.');
  }
  function drawList(box, chat, message, text) {
    const list = parseList(text);
    if (!list) return;
    const card = el('div', 'todo no-tr');
    card.append(el('strong', '', `📝 ${list.t}`), el('small', '', `${list.i.filter(x => x[1]).length} of ${list.i.length} done`));
    list.i.forEach(([item, done, who], index) => {
      const line = button(`${done ? '☑' : '☐'} ${item}${done && who ? ` · ${who}` : ''}`, async () => {
        line.disabled = true;
        try {
          await change(chat, message.id, fresh => {
            const found = fresh.i[index];
            if (found && found[0] === item) { found[1] = done ? 0 : 1; found[2] = done ? '' : me.display_name; }
          });
        } catch (e) { toast(e.message); line.disabled = false; }
      }, `todo-line${done ? ' done' : ''}`);
      line.setAttribute('aria-pressed', String(!!done));
      card.append(line);
    });
    card.append(button('+ Add item', () => addItem(chat, message.id), 'text-btn'));
    box.replaceChildren(card);
  }
  function field(label, tag = 'input') {
    const box = el('label', 'g4-field', label), input = el(tag);
    if (tag === 'textarea') input.rows = 6;
    box.append(input);
    return [box, input];
  }
  function addItem(chat, id) {
    const [box, input] = field('New item');
    input.maxLength = 100;
    sheet(el('h2', '', 'Add to the list'), box, button('Add', async () => {
      const item = input.value.trim();
      if (!item) return;
      try {
        await change(chat, id, list => { if (list.i.length >= 60) throw new Error('A list holds 60 items.'); list.i.push([item, 0, '']); });
        close();
      } catch (e) { toast(e.message); }
    }));
  }
  function newList(chat) {
    const [a, title] = field('List name'), [b, items] = field('Items, one on each line', 'textarea');
    title.maxLength = 80;
    sheet(el('h2', '', 'Shared to-do list'), el('p', 'center-sub', 'Everyone in this chat can tick and add items.'), a, b, button('Add to this chat', async () => {
      const lines = items.value.split('\n').map(x => x.trim().slice(0, 100)).filter(Boolean).slice(0, 60);
      if (!title.value.trim() || !lines.length) return toast('Add a name and at least one item.');
      try { await post(chat, pack({ t: title.value.trim(), i: lines.map(x => [x, 0, '']) }), { shared: true }); close(); poll(); }
      catch (e) { toast(e.message); }
    }));
  }
  const menu = (chat, item) => chat.pending || chat.waiting || chat.blocked ? [] : [item('📝 Shared to-do list', () => newList(chat))];

  // ---------- On this day: starred messages from a month or more ago ----------
  const memory = el('div', 'memory'); memory.hidden = true;
  $('chatList').before(memory);
  const today = () => new Date().toDateString();
  let checked = '';
  async function onThisDay() {
    const ids = (NoxaPlus.value('starred') || []).slice(-100);
    if (!ids.length || store.get('noxa-memory-seen') === today()) return;
    const rows = await api(`/rest/v1/messages?select=*&id=in.(${ids.join(',')})`);
    const now = new Date();
    const found = rows.find(m => !m.deleted && live(m) && new Date(m.created_at).getDate() === now.getDate() && now - new Date(m.created_at) > 26 * 86400000);
    const chat = found && chats.find(c => c.id === found.conversation_id);
    if (!chat || chat.pending) return;
    const words = NoxaMedia.preview(await read(chat, found)).slice(0, 80);
    const when = new Date(found.created_at).toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' });
    const open = button(`✨ On this day, ${when}: ${words}`, () => { messages.set(found.id, found); openChat(chat.id); }, 'text-btn no-tr');
    memory.replaceChildren(open, button('Hide', () => { store.set('noxa-memory-seen', today()); memory.hidden = true; }, 'text-btn'));
    memory.hidden = false;
  }
  setInterval(() => {
    if (!session || !me) { checked = ''; memory.hidden = true; return; }
    const key = `${session.userId}|${today()}`;
    if (document.hidden || checked === key || !chats.length || !(NoxaPlus.value('starred') || []).length) return;
    checked = key;
    onThisDay().catch(() => { checked = ''; });
  }, 3000);

  return { days, parseList, drawList, menu, invite };
})();
