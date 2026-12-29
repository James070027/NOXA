// Recovery code, message requests, reports, safe arrival, contribution book, message reminders.
const NoxaG4 = (() => {
  const rpc = (name, body = {}) => api(`/rest/v1/rpc/${name}`, { method: 'POST', body });
  function sheet(...nodes) { $('actionList').replaceChildren(...nodes); $('actions').classList.add('open'); }
  const close = () => $('actions').classList.remove('open');
  function button(label, run, className = 'primary') { const b = el('button', className, label); b.type = 'button'; b.onclick = run; return b; }
  function field(label, type = 'text', value = '', tag = 'input') {
    const box = el('label', 'g4-field', label), input = el(tag);
    if (tag === 'input') input.type = type; else input.rows = 5;
    input.value = value; box.append(input);
    return [box, input];
  }
  const note = text => el('p', 'center-sub', text);
  const chatById = id => chats.find(c => c.id === id);
  // A date for <input type="datetime-local">, in the phone's own time.
  const local = at => new Date(at - new Date(at).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  const busy = fn => async function () {
    this.disabled = true;
    try { await fn(); } catch (e) { toast(e.message); }
    finally { this.disabled = false; }
  };

  // ---------- A. Recovery code ----------
  const LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const clean = code => code.toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  const call = (body, token) => http('/functions/v1/recover', { method: 'POST', body, token });
  function recoverySetup() {
    const [box, password] = field('Your NOXA password', 'password');
    sheet(el('h2', '', 'Recovery code'), note('If you forget your password, this code is the only way back in. Making a new code cancels the old one.'), box,
      button('Make my code', busy(async () => {
        const { authSecret, lockKey } = await NoxaCrypto.fromPassword(me.handle, password.value);
        const [backup] = await api(`/rest/v1/key_backups?select=wrapped_key,iv&user_id=eq.${session.userId}`);
        const code = [...crypto.getRandomValues(new Uint8Array(20))].map(n => LETTERS[n % 32]).join('');
        const second = await NoxaCrypto.fromPassword(me.handle, code);
        let locked;
        try { locked = await NoxaCrypto.rewrap(lockKey, backup.wrapped_key, backup.iv, second.lockKey); }
        catch { throw new Error('Wrong password.'); }
        await api('/functions/v1/recover', { method: 'POST', body: { action: 'set', auth_secret: authSecret, recovery_secret: second.authSecret, wrapped_key: locked.wrappedKey, iv: locked.iv } });
        const shown = code.match(/.{4}/g).join('-');
        sheet(el('h2', '', 'Write this down now'), el('p', 'recovery-code no-tr', shown),
          note('Keep it on paper, somewhere safe. NOXA will not show it again. Anyone who has it and your username can take your account.'),
          button('Copy', async () => { try { await navigator.clipboard.writeText(shown); toast('Copied. Paste it somewhere safe.'); } catch { toast('Please write it down.'); } }, 'text-btn'),
          button('I have saved it', close));
      })));
  }
  function forgot() {
    const layer = el('div', 'g4-layer'), card = el('form', 'g4-card');
    const [a, handle] = field('Username'), [b, code] = field('Recovery code'), [c, one] = field('New password', 'password'), [d, two] = field('New password again', 'password');
    handle.value = $('handle').value.trim().toLowerCase(); handle.autocapitalize = 'none';
    const go = el('button', 'primary', 'Change my password');
    card.append(el('h2', '', 'Forgot password'), note('You need the recovery code you wrote down.'), a, b, c, d, go, button('Cancel', () => layer.remove(), 'skip'));
    card.onsubmit = async e => {
      e.preventDefault();
      const name = handle.value.trim().toLowerCase().replace(/^@/, '');
      if (one.value.length < 12) return toast('Use at least 12 characters. A short sentence works well.');
      if (one.value !== two.value) return toast('The two passwords do not match.');
      go.disabled = true; go.textContent = 'Please wait…';
      try {
        const old = await NoxaCrypto.fromPassword(name, clean(code.value));
        const found = await call({ action: 'start', handle: name, recovery_secret: old.authSecret });
        const next = await NoxaCrypto.fromPassword(name, one.value);
        const locked = await NoxaCrypto.rewrap(old.lockKey, found.wrapped_key, found.iv, next.lockKey);
        await call({ action: 'finish', handle: name, recovery_secret: old.authSecret, auth_secret: next.authSecret, wrapped_key: locked.wrappedKey, iv: locked.iv });
        layer.remove(); $('handle').value = name;
        toast('Password changed. Sign in, then make a new recovery code.');
      } catch (err) { toast(err.message); go.disabled = false; go.textContent = 'Change my password'; }
    };
    layer.append(card); document.body.append(layer);
  }
  $('authForm').append(button('Forgot password?', forgot, 'skip forgot'));

  // ---------- B. Message requests ----------
  let showRequests = false;
  const visible = chat => !!chat.pending === showRequests;
  function decorate(list) {
    const count = chats.filter(c => c.pending).length;
    if (!count) { if (showRequests) { showRequests = false; drawList(run); } return; }
    list.prepend(button(showRequests ? '← Back to all chats' : `📨 Message requests (${count})`, () => { showRequests = !showRequests; drawList(run); }, 'archive-row'));
  }
  const requestBar = el('div', 'request-bar'); requestBar.hidden = true;
  $('composer').before(requestBar);
  let barFor = '';
  function bar(chat) {
    const state = chat?.pending ? 'pending' : chat?.waiting ? 'waiting' : '';
    requestBar.hidden = !state;
    if (chat?.pending) $('composer').hidden = true;
    if (state) $('voiceBtn').hidden = $('videoBtn').hidden = true;
    const key = `${chat?.id}|${state}`;
    if (key === barFor) return;
    barFor = key;
    if (state === 'waiting') requestBar.replaceChildren(el('p', '', 'Waiting for them to accept. You can send up to 3 text messages.'));
    if (state !== 'pending') return;
    const leave = () => { activeId = null; $('main').classList.remove('mobile-open'); showRequests = false; fetchedAll = 0; poll(); };
    requestBar.replaceChildren(el('p', '', `${chat.title} (@${chat.other.handle}) wants to chat with you. They cannot see that you have read this.`),
      button('Accept', busy(async () => { await rpc('accept_request', { chat: chat.id }); showRequests = false; fetchedAll = 0; poll(); })),
      button('Delete', busy(async () => { if (confirm('Delete this request?')) { await rpc('decline_request', { chat: chat.id }); leave(); } }), 'text-btn'),
      button('Block', busy(async () => {
        if (!confirm(`Block ${chat.title}?`)) return;
        await api('/rest/v1/blocks', { method: 'POST', body: { blocker: session.userId, blocked: chat.other.id } });
        await rpc('decline_request', { chat: chat.id }); leave();
      }), 'text-btn danger-text'),
      button('Report', () => reportPage(chat), 'text-btn danger-text'));
  }

  // ---------- C. Report a person ----------
  function reportPage(chat) {
    const [box, why] = field('What happened?', 'text', '', 'textarea');
    why.maxLength = 500;
    sheet(el('h2', '', `Report ${chat.title}`), note('The NOXA owner sees their username and what you write here. They cannot read your chat.'), box,
      button('Send report', busy(async () => {
        if (!why.value.trim()) return toast('Please say what happened.');
        await rpc('report_user', { target: chat.other.id, why: why.value.trim() });
        close(); toast(chat.blocked ? 'Report sent.' : 'Report sent. You can also block them from the ⋮ menu.');
      })));
  }

  // ---------- I reached safely ----------
  const placeKey = () => `noxa-trip-places-${session.userId}`;
  const trips = () => (NoxaPlus.value('trips') || []).map(t => ({ ...t, place: (store.get(placeKey()) || {})[t.id] || '' }));
  const saveTrips = list => {
    store.set(placeKey(), Object.fromEntries(list.filter(t => t.place).map(t => [t.id, t.place])));
    NoxaPlus.setFlag('trips', list.map(({ place, ...t }) => t)); drawBanners();
  };
  async function scheduleAlert(chat, due, place) {
    const text = `🛟 SAFETY ALERT: I have not confirmed that I arrived safely. I expected to arrive by ${clock(new Date(due).toISOString())}.${place ? ` Trip: ${place}.` : ''} Please try to reach me.`;
    const sealed = await NoxaCrypto.seal(await keyFor(chat), text, `${chat.id}|${me.id}`);
    const [row] = await api('/rest/v1/scheduled?select=id', { method: 'POST', headers: { Prefer: 'return=representation' }, body: { sender_id: session.userId, conversation_id: chat.id, ...sealed, send_at: new Date(due).toISOString(), urgent: true } });
    return { id: row.id, chat: chat.id, due, place };
  }
  const cancelAlert = async id => (await api(`/rest/v1/scheduled?id=eq.${id}`, { method: 'DELETE', headers: { Prefer: 'return=representation' } }))?.length > 0;
  function tripPage(chat) {
    const [a, place] = field('Where are you going? (optional)'), [b, when] = field('I should arrive by', 'datetime-local', local(Date.now() + 3600000));
    place.maxLength = 100;
    sheet(el('h2', '', 'I reached safely'), note(`If you have not tapped “I’m safe” by this time, ${chat.title} gets an alert from you.`), a, b,
      button('Start', busy(async () => {
        const due = new Date(when.value).getTime();
        if (!(due > Date.now() + 60000 && due < Date.now() + 30 * 86400000)) return toast('Choose a time in the next 30 days.');
        const trip = await scheduleAlert(chat, due, place.value.trim());
        saveTrips([...trips(), trip]);
        await post(chat, `🛟 I am travelling${trip.place ? ` to ${trip.place}` : ''}. If I do not confirm by ${clock(new Date(due).toISOString())}, you will get an alert from me.`);
        close(); toast('Started. Tap “I’m safe” when you arrive.'); poll();
      })),
      note('This needs internet to confirm, and it is not a replacement for calling for help in an emergency.'));
  }
  async function safe(trip) {
    const stopped = await cancelAlert(trip.id) || trip.due > Date.now(), chat = chatById(trip.chat);
    saveTrips(trips().filter(t => t.id !== trip.id));
    if (chat) await post(chat, stopped ? '✅ I have arrived safely.' : '✅ I am safe now.');
    toast(stopped ? 'Alert cancelled.' : 'The alert had already gone, so NOXA told them you are safe.'); poll();
  }
  async function later(trip) {
    const chat = chatById(trip.chat); if (!chat) return;
    const next = await scheduleAlert(chat, Math.max(Date.now(), trip.due) + 30 * 60000, trip.place);
    await cancelAlert(trip.id);
    saveTrips(trips().map(t => t.id === trip.id ? next : t));
    toast('30 more minutes.');
  }

  // ---------- Group contribution book (no money moves) ----------
  function parseBook(text) {
    if (text?.[0] !== '\u0005') return null;
    try {
      const b = JSON.parse(text.slice(1));
      if (typeof b.t !== 'string' || !Array.isArray(b.r)) return null;
      return { t: b.t, u: String(b.u || ''), e: Number(b.e) || 0, r: b.r.slice(0, 60).map(x => [String(x[0]), Number(x[1]) || 0]) };
    } catch { return null; }
  }
  const money = (n, unit) => `${unit ? `${unit} ` : ''}${n.toLocaleString()}`;
  function drawBook(box, chat, message, text) {
    const book = parseBook(text);
    if (!book) return;
    const paid = book.r.filter(([, n]) => book.e ? n >= book.e : n > 0).length;
    const card = el('div', 'book no-tr');
    card.append(el('strong', '', `💰 ${book.t}`),
      el('small', '', `${paid} of ${book.r.length} ${book.e ? 'paid in full' : 'have paid'} · Total ${money(book.r.reduce((s, [, n]) => s + n, 0), book.u)}${book.e ? ` · Each ${money(book.e, book.u)}` : ''}`));
    for (const [name, n] of book.r) {
      const line = el('span', 'book-line');
      line.append(el('span', '', name), el('b', '', n <= 0 ? 'not yet' : `${money(n, book.u)}${book.e && n >= book.e ? ' ✓' : ''}`));
      card.append(line);
    }
    if (message.sender_id === me.id) card.append(button('Update payments', () => updatePage(chat, message, book), 'text-btn'));
    box.replaceChildren(card);
  }
  function newBook(chat) {
    if (chat.timer_seconds) return toast('Turn off disappearing messages first, or the book will vanish.');
    const [a, title] = field('What is it for?'), [b, each] = field('Amount each person gives (optional)', 'number'), [c, unit] = field('Money unit (optional)'),
      [d, names] = field('Names, one on each line', 'text', [me, ...chat.others].map(p => p.display_name).join('\n'), 'textarea');
    title.maxLength = 80; unit.maxLength = 8;
    sheet(el('h2', '', 'Contribution book'), note('Only a record of who has paid. No money moves through NOXA.'), a, b, c, d,
      button('Add to this chat', busy(async () => {
        const list = names.value.split('\n').map(n => n.trim().slice(0, 40)).filter(Boolean).slice(0, 60);
        if (!title.value.trim() || !list.length) return toast('Add a title and at least one name.');
        await post(chat, '\u0005' + JSON.stringify({ t: title.value.trim(), e: Number(each.value) || 0, u: unit.value.trim(), r: list.map(n => [n, 0]) }));
        close(); poll();
      })));
  }
  function updatePage(chat, message, book) {
    const rows = book.r.map(([name, n]) => { const [box, input] = field(name, 'number', n || ''); box.classList.add('book-input', 'no-tr'); return { name, box, input }; });
    const [a, extra] = field('Add a name (optional)');
    extra.maxLength = 40;
    sheet(el('h2', 'no-tr', book.t), note('Type what each person has given in total.'), ...rows.map(r => r.box), a,
      button('Save', busy(async () => {
        const r = rows.map(x => [x.name, Math.max(0, Number(x.input.value) || 0)]);
        if (extra.value.trim()) r.push([extra.value.trim(), 0]);
        const sealed = await NoxaCrypto.seal(await keyFor(chat), '\u0005' + JSON.stringify({ ...book, r }), `${chat.id}|${me.id}`);
        await rpc('edit_message', { msg: message.id, new_ciphertext: sealed.ciphertext, new_iv: sealed.iv });
        close(); toast('Saved.'); poll();
      })));
  }

  // ---------- Turn a message into a reminder ----------
  let reminders = [];
  async function loadReminders() {
    const rows = await api('/rest/v1/reminders?select=*&order=remind_at').catch(() => null);
    if (rows) { reminders = rows; drawBanners(); }
  }
  async function words(r) {
    const chat = chatById(r.conversation_id), m = messages.get(r.message_id);
    if (!chat) return 'A message';
    return m ? NoxaMedia.preview(await read(chat, m)).slice(0, 80) : `A message in ${chat.title}`;
  }
  function remindPage(chat, m) {
    const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1); tomorrow.setHours(8, 0, 0, 0);
    const [box, when] = field('Or choose a time', 'datetime-local', local(Date.now() + 3600000));
    const set = async at => {
      try {
        if (!(at > Date.now())) return toast('Choose a time in the future.');
        await api('/rest/v1/reminders', { method: 'POST', body: { conversation_id: chat.id, message_id: m.id, remind_at: new Date(at).toISOString() } });
        close(); toast(`Reminder set for ${clock(new Date(at).toISOString())}.`); loadReminders();
      } catch (e) { toast(e.message); }
    };
    sheet(el('h2', '', 'Remind me'), note('Only you see this reminder.'),
      button('In 1 hour', () => set(Date.now() + 3600000)), button('Tomorrow at 8:00', () => set(tomorrow.getTime())), box,
      button('Set this time', () => set(new Date(when.value).getTime())));
  }
  async function done(r) {
    try { await api(`/rest/v1/reminders?id=eq.${r.id}`, { method: 'DELETE' }); reminders = reminders.filter(x => x.id !== r.id); drawBanners(); }
    catch (e) { toast(e.message); }
  }
  function show(r) {
    close(); $('settings').classList.remove('open');
    if (!chatById(r.conversation_id)) return;
    openChat(r.conversation_id);
    setTimeout(() => $('thread').querySelector(`.msg[data-id="${CSS.escape(r.message_id)}"]`)?.scrollIntoView({ block: 'center' }), 700);
  }
  async function remindersPage() {
    await loadReminders();
    const cards = await Promise.all(reminders.map(async r => {
      const card = el('div', 'device-card'), text = el('span');
      text.append(el('strong', 'no-tr', await words(r)), el('small', '', clock(r.remind_at)));
      text.onclick = () => show(r);
      card.append(text, button('Remove', async () => { await done(r); remindersPage(); }, 'text-btn danger-text'));
      return card;
    }));
    sheet(el('h2', '', 'Reminders'), ...(cards.length ? cards : [note('Tap ⋯ under a message and choose Remind me.')]));
  }

  // ---------- Banners above the chat list ----------
  const banners = el('div', 'banners');
  $('chatList').before(banners);
  let drawn = '', drawing = false;
  async function drawBanners() {
    if (drawing || !session || !me) return;
    drawing = true;
    try {
      const nodes = [], mine = trips(), due = reminders.filter(r => Date.parse(r.remind_at) <= Date.now());
      const texts = await Promise.all(due.map(words));
      const state = JSON.stringify([mine.map(t => [t.id, t.due < Date.now()]), due.map(r => r.id), texts]);
      if (state === drawn) return;
      drawn = state;
      for (const trip of mine) {
        const box = el('div', 'banner trip');
        box.append(el('strong', '', trip.due < Date.now() ? '🛟 Your safety alert has been sent' : `🛟 Safe arrival by ${clock(new Date(trip.due).toISOString())}`),
          button('I’m safe', busy(() => safe(trip))));
        if (trip.due > Date.now()) box.append(button('+30 min', busy(() => later(trip)), 'text-btn'));
        nodes.push(box);
      }
      due.forEach((r, i) => {
        const box = el('div', 'banner'), open = button(`⏰ ${texts[i]}`, () => show(r), 'text-btn no-tr');
        box.append(open, button('Done', () => done(r), 'text-btn'));
        nodes.push(box);
      });
      banners.replaceChildren(...nodes);
    } finally { drawing = false; }
  }

  // ---------- Menus ----------
  function menu(chat, item) {
    const open = !chat.pending && !chat.waiting && !chat.blocked;
    return [
      ...(open ? [item('🛟 I reached safely', () => tripPage(chat)), item('💰 Contribution book', () => newBook(chat))] : []),
      ...(chat.is_group ? [] : [item('🚩 Report', () => reportPage(chat))])
    ];
  }
  const baseActions = actions;
  actions = (chat, m, text) => {
    baseActions(chat, m, text);
    $('actionList').append(button('⏰ Remind me', () => remindPage(chat, m)));
  };
  function row(title, sub, label, run) {
    const box = el('div', 'setting'), text = el('div');
    text.append(el('strong', '', title), el('small', '', sub));
    box.append(text, button(label, () => { $('settings').classList.remove('open'); run(); }, 'text-btn'));
    return box;
  }
  $('meCard').after(row('Recovery code', 'Your way back if you forget your password.', 'Set up', recoverySetup), row('Reminders', 'Messages you asked to be reminded of.', 'Open', remindersPage));

  let ticks = 0, loadedFor = null;
  setInterval(() => {
    if (!session || !me) { loadedFor = null; reminders = []; drawn = ''; banners.replaceChildren(); barFor = ''; requestBar.hidden = true; return; }
    if (document.hidden) return;
    if (loadedFor !== session.userId || ++ticks % 30 === 0) { loadedFor = session.userId; loadReminders(); }
    drawBanners();
  }, 2000);

  return { visible, decorate, bar, menu, parseBook, drawBook };
})();
