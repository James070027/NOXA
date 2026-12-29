// Swipe to reply, double-tap, voice speed, stars, mute, archive, events, scheduled messages, install and QR scan.
const NoxaPlus = (() => {
  const button = (label, run, className = 'primary') => { const b = el('button', className, label); b.type = 'button'; b.onclick = run; return b; };
  function sheet(...nodes) { $('actionList').replaceChildren(...nodes); $('actions').classList.add('open'); }
  const close = () => $('actions').classList.remove('open');
  const current = () => chats.find(c => c.id === activeId);
  const messageOf = row => messages.get(row.dataset.id);

  // ---------- Stars, mute and archive (kept with the account) ----------
  const key = () => `noxa-prefs-${session.userId}`;
  const prefs = () => ({ starred: [], muted: [], archived: [], ...(session && store.get(key())) });
  const has = (list, id) => prefs()[list].includes(id);
  let saving = null;
  function toggle(list, id) {
    const data = prefs(), on = data[list].includes(id);
    data[list] = on ? data[list].filter(x => x !== id) : [...data[list], id].slice(-200);
    data.changed = true; store.set(key(), data);
    clearTimeout(saving); saving = setTimeout(push, 500);
    return !on;
  }
  async function push() {
    if (!session) return;
    const { changed, ...data } = prefs();
    try {
      await api('/rest/v1/prefs', { method: 'POST', body: { user_id: session.userId, data }, headers: { Prefer: 'resolution=merge-duplicates' } });
      store.set(key(), data);
    } catch {}
  }
  async function pull() {
    if (prefs().changed) return push();
    const rows = await api(`/rest/v1/prefs?select=data&user_id=eq.${session.userId}`).catch(() => null);
    if (rows?.[0] && !prefs().changed) { store.set(key(), rows[0].data); drawList(run); }
  }

  // ---------- Chat list: archived chats live behind one row ----------
  let showArchived = false;
  const visible = chat => showArchived ? has('archived', chat.id) : !has('archived', chat.id);
  function decorate(list) {
    const count = chats.filter(c => has('archived', c.id)).length;
    if (!count) { if (showArchived) { showArchived = false; drawList(run); } return; }
    list.prepend(button(showArchived ? '← Back to all chats' : `🗄 Archived (${count})`, () => { showArchived = !showArchived; drawList(run); }, 'archive-row'));
  }

  // ---------- The ⋮ menu of a chat ----------
  function chatMenu() {
    const chat = current();
    if (!chat) return;
    const item = (label, run) => button(label, () => { close(); run(); });
    const pinned = NoxaMore.pinned(chat.id);
    sheet(el('h2', 'no-tr', chat.title),
      item(pinned ? '📌 Unpin chat' : '📌 Pin chat', () => $('pinBtn').click()),
      item(has('muted', chat.id) ? '🔔 Turn alerts back on' : '🔕 Mute message alerts', () => { toast(toggle('muted', chat.id) ? 'Muted. Calls still ring.' : 'Alerts are on again.'); drawList(run); }),
      item(has('archived', chat.id) ? '🗄 Unarchive chat' : '🗄 Archive chat', () => { const on = toggle('archived', chat.id); toast(on ? 'Chat archived.' : 'Chat is back in your list.'); if (on) { activeId = null; $('main').classList.remove('mobile-open'); } poll(); }),
      ...(chat.is_group || chat.blocked ? [] : [item('👁 Send a view-once photo', () => NoxaSafety.sendOnce(chat))]),
      item('⏰ Schedule a message', () => schedulePage(chat)),
      item('🎂 Add a birthday or event', () => eventPage(chat)),
      item('★ Starred messages', starredPage),
      ...NoxaG4.menu(chat, item),
      ...NoxaFun.menu(chat, item),
      item(chat.is_group ? '👥 Members' : '🛡 Safety number', () => $('safetyBtn').click()),
      item(chat.is_group ? '🚪 Leave group' : chat.blocked ? '✅ Unblock' : '⛔ Block', () => $('blockBtn').click()));
  }
  const more = button('⋮', chatMenu, 'icon-btn');
  more.id = 'menuBtn'; more.setAttribute('aria-label', 'Chat options');
  $('chatActions').append(more);

  // ---------- Stars ----------
  const baseActions = actions;
  actions = (chat, m, text) => {
    baseActions(chat, m, text);
    $('actionList').append(button(has('starred', m.id) ? '★ Remove star' : '☆ Star message', () => { close(); toast(toggle('starred', m.id) ? 'Starred.' : 'Star removed.'); markStars(); }));
  };
  const markStars = () => { const s = new Set(prefs().starred); $('thread').querySelectorAll('.msg').forEach(r => r.classList.toggle('starred', s.has(r.dataset.id))); };
  async function starredPage() {
    const found = [];
    for (const id of prefs().starred.slice().reverse()) {
      const m = messages.get(id), chat = m && chats.find(c => c.id === m.conversation_id);
      if (!chat || m.deleted || !live(m)) continue;
      const card = button('', () => { close(); openChat(chat.id); setTimeout(() => $('thread').querySelector(`.msg[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'center' }), 600); }, 'star-card');
      card.append(el('strong', 'no-tr', `${senderName(m)} · ${chat.title}`), el('span', 'no-tr', NoxaMedia.preview(await read(chat, m))), el('time', '', clock(m.created_at)));
      found.push(card);
    }
    sheet(el('h2', '', 'Starred messages'), ...(found.length ? found : [el('p', 'center-sub', 'Tap ⋯ under a message and choose Star.')]));
  }

  // ---------- Swipe right to reply, double-tap for a heart ----------
  let drag = null, lastTap = { id: null, at: 0 };
  const thread = $('thread');
  async function replyTo_(row) {
    const chat = current(), m = chat && messageOf(row);
    if (!m || m.deleted) return;
    setReply(m.id, senderName(m), NoxaMedia.preview(await read(chat, m)));
    $('input').focus();
  }
  thread.addEventListener('touchstart', e => {
    const row = e.target.closest('.msg');
    drag = row && e.touches.length === 1 && !e.target.closest('audio,video') ? { row, x: e.touches[0].clientX, y: e.touches[0].clientY, dx: 0, side: false } : null;
  }, { passive: true });
  thread.addEventListener('touchmove', e => {
    if (!drag) return;
    const dx = e.touches[0].clientX - drag.x, dy = e.touches[0].clientY - drag.y;
    if (!drag.side) {
      if (Math.abs(dy) > 12) { drag = null; return; }
      if (dx < 14) return;
      drag.side = true;
    }
    drag.dx = Math.max(0, Math.min(80, dx));
    drag.row.style.transform = `translateX(${drag.dx}px)`;
  }, { passive: true });
  const drop = () => {
    if (!drag) return;
    const { row, dx } = drag; drag = null;
    row.style.transform = '';
    if (dx > 55) replyTo_(row);
  };
  thread.addEventListener('touchend', drop);
  thread.addEventListener('touchcancel', drop);
  thread.addEventListener('click', e => {
    const bubble = e.target.closest('.bubble');
    if (!bubble || e.target.closest('button,a,audio,video,img,input')) return;
    const row = bubble.closest('.msg'), now = Date.now();
    if (lastTap.id === row.dataset.id && now - lastTap.at < 350) {
      lastTap = { id: null, at: 0 };
      const chat = current(), m = chat && messageOf(row);
      if (m && !m.deleted && row.dataset.mine !== '❤️') react(chat, m, '❤️', row.dataset.mine);
    } else lastTap = { id: row.dataset.id, at: now };
  });

  // ---------- Faster voice notes ----------
  let speed = 1;
  function addSpeed(audio) {
    if (audio.dataset.speed) return;
    audio.dataset.speed = '1'; audio.playbackRate = speed;
    const b = button(`${speed}×`, () => {
      speed = speed === 1 ? 1.5 : speed === 1.5 ? 2 : 1;
      thread.querySelectorAll('audio').forEach(a => { a.playbackRate = speed; });
      thread.querySelectorAll('.speed').forEach(s => { s.textContent = `${speed}×`; });
    }, 'speed');
    audio.addEventListener('play', () => { audio.playbackRate = speed; });
    audio.after(b);
  }
  new MutationObserver(() => { thread.querySelectorAll('audio').forEach(addSpeed); markStars(); }).observe(thread, { childList: true, subtree: true });

  // ---------- Birthdays and events: an encrypted message that reminds everyone in the chat ----------
  function parseEvent(text) {
    if (text[0] !== '\u0004') return null;
    try { const e = JSON.parse(text.slice(1)); return typeof e.n === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.d) ? e : null; }
    catch { return null; }
  }
  const nice = d => new Date(`${d}T12:00`).toLocaleDateString([], { day: 'numeric', month: 'long' });
  function daysUntil(event) {
    const today = new Date(); today.setHours(12, 0, 0, 0);
    const day = new Date(`${event.d}T12:00`);
    if (event.y) { day.setFullYear(today.getFullYear()); if (day - today < -43200000) day.setFullYear(today.getFullYear() + 1); }
    return Math.round((day - today) / 86400000);
  }
  function drawEvent(box, text) {
    const event = parseEvent(text);
    if (!event) return;
    box.replaceChildren(el('strong', 'poll-q no-tr', `${event.y ? '🎂' : '📅'} ${event.n}`), el('span', '', `${nice(event.d)}${event.y ? ' · every year' : ''}`));
  }
  function eventPage(chat) {
    const name = el('input', 'field'); name.maxLength = 80; name.placeholder = 'Name, e.g. Mum’s birthday';
    const date = el('input', 'field'); date.type = 'date';
    const yearly = el('input'); yearly.type = 'checkbox'; yearly.checked = true;
    const label = el('label', 'check'); label.append(yearly, el('span', '', 'Remind every year'));
    sheet(el('h2', '', 'Birthday or event'), el('p', 'center-sub', 'Everyone in this chat sees a reminder when they open NOXA, the day before and on the day.'), name, date, label,
      button('Add to this chat', async () => {
        if (!name.value.trim() || !date.value) return toast('Write a name and pick the date.');
        try { if (chat.blocked) throw new Error('Messages are blocked in this chat.'); await post(chat, '\u0004' + JSON.stringify({ n: name.value.trim(), d: date.value, y: yearly.checked })); close(); poll(); }
        catch (e) { toast(e.message); }
      }));
  }
  const banner = el('div', 'reminders'); banner.hidden = true;
  $('chatList').before(banner);
  const checked = new Map(); // message id -> event or null, so each is opened once
  async function reminders() {
    if (!me) { banner.hidden = true; checked.clear(); return; }
    for (const m of [...messages.values()]) {
      const chat = chats.find(c => c.id === m.conversation_id);
      if (chat && !checked.has(m.id)) checked.set(m.id, parseEvent(await read(chat, m)));
    }
    const due = [];
    for (const [id, event] of checked) {
      const m = messages.get(id);
      if (!event || !m || m.deleted || !live(m)) continue;
      const days = daysUntil(event);
      if (days === 0 || days === 1) due.push({ event, days, chat: m.conversation_id });
    }
    banner.replaceChildren(...due.slice(0, 3).map(d => button(`${d.event.y ? '🎂' : '📅'} ${d.days ? 'Tomorrow' : 'Today'}: ${d.event.n}`, () => openChat(d.chat), 'no-tr')));
    banner.hidden = !due.length;
  }

  // ---------- Scheduled messages: the server sends them, even if your phone is off ----------
  async function schedulePage(chat) {
    if (chat.blocked) return toast('Messages are blocked in this chat.');
    const text = el('textarea', 'field'); text.rows = 3; text.maxLength = 2000; text.placeholder = 'Message'; text.value = $('input').value;
    const when = el('input', 'field'); when.type = 'datetime-local';
    const local = t => new Date(t - new Date(t).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    when.min = local(Date.now() + 60000); when.value = local(Date.now() + 3600000);
    const list = el('div');
    const add = button('Schedule', async () => {
      const body = text.value.trim(), at = new Date(when.value);
      if (!body) return toast('Write the message first.');
      if (!(at > Date.now())) return toast('Pick a time in the future.');
      add.disabled = true;
      try {
        if (chat.others.some(keyChanged)) throw new Error('A security key changed. Check with them in person first.');
        const sealed = await NoxaCrypto.seal(await keyFor(chat), body, `${chat.id}|${me.id}`);
        await api('/rest/v1/scheduled', { method: 'POST', body: { sender_id: me.id, conversation_id: chat.id, send_at: at.toISOString(), ...sealed } });
        $('input').value = ''; toast('Scheduled.'); schedulePage(chat);
      } catch (e) { toast(e.message); add.disabled = false; }
    });
    sheet(el('h2', '', 'Schedule a message'), text, when, add, list);
    const rows = await api(`/rest/v1/scheduled?select=id,ciphertext,iv,send_at&conversation_id=eq.${chat.id}&order=send_at.asc`).catch(() => []);
    for (const row of rows) {
      const card = el('div', 'star-card');
      const body = await NoxaCrypto.open(await keyFor(chat), row.ciphertext, row.iv, `${chat.id}|${me.id}`).catch(() => '⚠');
      card.append(el('strong', '', `⏰ ${clock(row.send_at)}`), el('span', 'no-tr', body), button('Cancel', async () => {
        try { await api(`/rest/v1/scheduled?id=eq.${row.id}`, { method: 'DELETE' }); card.remove(); } catch (e) { toast(e.message); }
      }, 'text-btn danger-text'));
      list.append(card);
    }
  }

  // ---------- Install on the phone ----------
  let offer = null;
  const row = (title, small, label, run) => { const r = el('div', 'setting'), t = el('div'); t.append(el('strong', '', title), el('small', '', small)); r.append(t, button(label, run, 'text-btn')); return r; };
  const installed = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); offer = e; });
  const installRow = row('Install NOXA', 'Put it on your home screen like any app.', 'Install', async () => {
    if (offer) { offer.prompt(); offer = null; return; }
    toast(/iphone|ipad/i.test(navigator.userAgent) ? 'In Safari tap Share, then Add to Home Screen.' : 'Open your browser menu (⋮) and tap Install app or Add to Home screen.');
  });
  installRow.hidden = installed();
  const starRow = row('Starred messages', 'Messages you saved.', 'Open', () => { $('settings').classList.remove('open'); starredPage(); });
  $('meCard').after(starRow, installRow);

  // ---------- Scan a friend's QR code ----------
  async function scan() {
    if (!('BarcodeDetector' in window) || !navigator.mediaDevices) return toast('Point your phone camera at your friend’s code. It opens NOXA.');
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }); }
    catch { return toast('Allow the camera to scan.'); }
    $('newChat').classList.remove('open');
    const video = el('video', 'scanner'); video.srcObject = stream; video.muted = true; video.playsInline = true;
    sheet(el('h2', '', 'Scan a code'), video);
    await video.play().catch(() => {});
    const detector = new BarcodeDetector({ formats: ['qr_code'] });
    const stop = () => stream.getTracks().forEach(t => t.stop());
    (async function look() {
      if (!$('actions').classList.contains('open') || !video.isConnected) return stop();
      const [code] = await detector.detect(video).catch(() => []);
      const found = code?.rawValue.match(/#add=([a-z0-9_]{3,24})$/);
      if (!found) return setTimeout(look, 250);
      stop(); close();
      if (found[1] !== me.handle && confirm(`Start a chat with @${found[1]}?`)) addPerson(found[1]);
    })();
  }
  $('groupBtn').before(button('📷 Scan a friend’s QR code', scan, 'skip'));

  // Pull saved choices once signed in, and keep reminders fresh.
  let pulledFor = null;
  setInterval(() => {
    if (session && me && pulledFor !== session.userId) { pulledFor = session.userId; pull(); }
    if (!session) pulledFor = null;
    if (!document.hidden) reminders().catch(() => {});
  }, 2000);

  const setFlag = (name, on) => { const data = prefs(); data[name] = on; data.changed = true; store.set(key(), data); push(); };
  return { flag: name => !!prefs()[name], value: name => prefs()[name], setFlag, visible, decorate, muted: id => has('muted', id), parseEvent, drawEvent };
})();
