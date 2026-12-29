const CFG = window.NOXA_CONFIG;
const TIMERS = [[0, 'Off'], [3600, '1 hour'], [86400, '24 hours'], [604800, '7 days']];

const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  remove(k) { try { localStorage.removeItem(k); } catch {} }
};
// The unlocked private key is kept in IndexedDB as a key that cannot be read out.
function keyDb(mode, run) {
  return new Promise((ok, fail) => {
    const req = indexedDB.open('noxa', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('keys');
    req.onerror = () => fail(req.error);
    req.onsuccess = () => {
      const tx = req.result.transaction('keys', mode), r = run(tx.objectStore('keys'));
      tx.oncomplete = () => { req.result.close(); ok(r.result); };
      tx.onerror = () => fail(tx.error);
    };
  });
}

let session = store.get('noxa-session'), privateKey = null, me = null;
let chats = [], activeId = null, pollTimer = null, lastDrawn = '', run = 0;
let messages = new Map(), convs = [], members = [], people = [], blocks = [], fetchedAll = 0, newest = 0;
const chatKeys = new Map();
const avatars = new Map(); // profile photos, downloaded only when they change
let replyTo = null, editing = null, extras = { typing: [], reactions: [] }, typedAt = 0;
const seenHere = new Map(); // newest message time I have looked at, per chat
const EMOJI = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
let myReads = {};
let status = new Map(), serverNow = 0, newestAt = null; // online, delivered and read

function toast(text) { const t = $('toast'); t.textContent = text; t.classList.add('show'); clearTimeout(toast.timer); toast.timer = setTimeout(() => t.classList.remove('show'), 3500); }

// ---------- Talking to Supabase ----------
async function http(path, { method = 'GET', body, token, headers = {}, raw, file } = {}) {
  let res;
  try {
    res = await fetch(CFG.supabaseUrl + path, { method, headers: { apikey: CFG.supabaseKey, 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...headers }, body: raw || (body && JSON.stringify(body)) });
  } catch { throw new Error('No connection. Check your internet.'); }
  if (file && res.ok) return res.arrayBuffer();
  const data = await res.json().catch(() => null);
  if (!res.ok) { if (data?.message === 'request') data.message = 'They have not accepted yet. Before that you can send 3 text messages only.';
    const e = new Error(data?.error_description || data?.msg || data?.message || data?.error || 'Something went wrong.'); e.status = res.status; throw e; }
  return data;
}
function keepSession(d) {
  session = { access: d.access_token, refresh: d.refresh_token, expires: Date.now() + d.expires_in * 1000, userId: d.user.id };
  store.set('noxa-session', session);
}
let refreshing = null;
async function api(path, options = {}) {
  if (!session) throw new Error('Please sign in.');
  if (Date.now() > session.expires - 60000) {
    refreshing ||= http('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: session.refresh } })
      .then(keepSession)
      .catch(async e => { if (e.status === 400 || e.status === 401) await signOut(); throw e; })
      .finally(() => { refreshing = null; });
    await refreshing;
  }
  return http(path, { ...options, token: session.access });
}

// ---------- Accounts ----------
// A random code for this browser, so a phone whose account the owner removed cannot simply make another.
function deviceId() {
  try {
    let d = localStorage.getItem('noxa-device') || (document.cookie.match(/noxa_d=([a-f0-9]{32})/) || [])[1];
    if (!d) d = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem('noxa-device', d);
    document.cookie = `noxa_d=${d}; max-age=34560000; path=${location.pathname.replace(/[^/]*$/, '')}; SameSite=Lax`;
    return d;
  } catch { return ''; }
}
let creating = true;
function setMode(isNew) {
  creating = isNew;
  $('nameFields').hidden = !isNew;
  $('confirmFields').hidden = !isNew;
  $('authTitle').textContent = isNew ? 'Create a private account.' : 'Welcome back.';
  $('authBtn').textContent = isNew ? 'Create account' : 'Sign in';
  $('switchBtn').textContent = isNew ? 'I already have an account' : 'Create a new account';
  $('password').autocomplete = isNew ? 'new-password' : 'current-password';
}
async function submitAuth(e) {
  e.preventDefault();
  const handle = $('handle').value.trim().toLowerCase(), password = $('password').value, name = $('displayName').value.trim();
  if (!/^[a-z0-9_]{3,24}$/.test(handle)) return toast('Username: 3 to 24 letters, numbers or _.');
  if (creating && !name) return toast('Please enter your name.');
  if (creating && password.length < 12) return toast('Use at least 12 characters. A short sentence works well.');
  if (creating && password !== $('password2').value) return toast('The two passwords do not match.');
  if (creating && !$('agree').checked) return toast('Please read and accept the rules first.');
  const btn = $('authBtn'); btn.disabled = true; btn.textContent = 'Please wait…';
  try {
    const { authSecret, lockKey } = await NoxaCrypto.fromPassword(handle, password);
    if (creating) {
      const id = await NoxaCrypto.newIdentity(lockKey);
      await http('/functions/v1/signup', { method: 'POST', body: { handle, display_name: name, auth_secret: authSecret, public_key: id.publicKey, wrapped_key: id.wrappedKey, iv: id.iv, device: deviceId() } });
    }
    keepSession(await http('/auth/v1/token?grant_type=password', { method: 'POST', body: { email: `${handle}@noxa.invalid`, password: authSecret } }));
    const [backup] = await api(`/rest/v1/key_backups?select=wrapped_key,iv&user_id=eq.${session.userId}`);
    privateKey = await NoxaCrypto.unlock(lockKey, backup.wrapped_key, backup.iv);
    await keyDb('readwrite', s => s.put(privateKey, session.userId));
    if (!creating) NoxaSafety.announce();
    $('authForm').reset();
    await start();
  } catch (err) {
    toast(/invalid login/i.test(err.message) ? 'Wrong username or password.' : err.message);
  } finally { btn.disabled = false; setMode(creating); }
}
async function signOut() {
  if (session) {
    NoxaExtras.forget();
    // Nothing of mine stays on a shared phone.
    for (const key of [`noxa-ai-${session.userId}`, `noxa-pinned-${session.userId}`, `noxa-prefs-${session.userId}`, `noxa-trip-places-${session.userId}`, 'noxa-wall', 'noxa-memory-seen', 'noxa-pin']) store.remove(key);
  }
  run++; clearTimeout(pollTimer);
  NoxaCalls.stop();
  if (session) {
    await NoxaPush.disable().catch(() => {});
    await keyDb('readwrite', s => s.delete(session.userId)).catch(() => {});
    http('/auth/v1/logout?scope=local', { method: 'POST', token: session.access }).catch(() => {});
  }
  store.remove('noxa-session');
  session = privateKey = me = null; chats = []; activeId = null; chatKeys.clear(); lastDrawn = '';
  messages = new Map(); convs = []; members = []; people = []; blocks = []; fetchedAll = newest = 0; NoxaMedia.clear();
  status = new Map(); serverNow = 0; newestAt = null; myReads = {};
  avatars.clear(); drafts.clear(); setReply(null); seenHere.clear(); extras = { typing: [], reactions: [] };
  $('chatList').replaceChildren(); $('thread').replaceChildren(); $('input').value = '';
  $('main').classList.remove('mobile-open');
  document.querySelectorAll('.modal-layer').forEach(m => m.classList.remove('open'));
  setMode(false); $('authScreen').classList.add('open');
}

// ---------- Chats and messages ----------
const initials = name => name.split(/\s+/).map(w => [...w][0]).slice(0, 2).join('').toUpperCase();
const clock = iso => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
function el(tag, className, text) { const n = document.createElement(tag); if (className) n.className = className; if (text !== undefined) n.textContent = text; return n; }

// Remember each contact's key the first time, and refuse to continue if it changes.
function keyChanged(person) {
  const pins = store.get(`noxa-pins-${session.userId}`) || {};
  if (!pins[person.id]) { pins[person.id] = person.public_key; store.set(`noxa-pins-${session.userId}`, pins); }
  return pins[person.id] !== person.public_key;
}
async function pairKey(person, context) {
  if (keyChanged(person)) throw new Error('A security key changed. Check with that person before you continue.');
  const id = `${person.id}|${context}`;
  if (!chatKeys.has(id)) chatKeys.set(id, await NoxaCrypto.chatKey(privateKey, person.public_key, context));
  return chatKeys.get(id);
}
const wrapperOf = chat => people.find(p => p.id === chat.mine.wrapped_by) || (chat.mine.wrapper_key && { id: chat.mine.wrapped_by, public_key: chat.mine.wrapper_key });
async function keyFor(chat) {
  if (!chat.is_group) return pairKey(chat.other, chat.id);
  if (!chatKeys.has(chat.id)) {
    const maker = wrapperOf(chat);
    if (!maker) throw new Error('The person who made this group has left NOXA.');
    const raw = await NoxaCrypto.open(await pairKey(maker, `group|${chat.id}`), chat.mine.wrapped_key, chat.mine.wrap_iv, `${chat.id}|${me.id}`);
    chatKeys.set(chat.id, await NoxaCrypto.importKey(raw));
  }
  return chatKeys.get(chat.id);
}
async function read(chat, m) {
  if (m.deleted) return m.opened ? '👁 Photo opened' : '🚫 This message was deleted';
  try { return await NoxaCrypto.open(await keyFor(chat), m.ciphertext, m.iv, `${chat.id}|${m.sender_id}`); }
  catch { return '⚠ This message could not be verified.'; }
}
const live = m => !m.expires_at || Date.parse(m.expires_at) > Date.now();
const chatMessages = id => [...messages.values()].filter(m => m.conversation_id === id && live(m)).sort((a, b) => a.created_at.localeCompare(b.created_at));

function buildChats() {
  chats = convs.map(c => {
    const rows = members.filter(m => m.conversation_id === c.id);
    const others = rows.filter(m => m.user_id !== me.id).map(m => people.find(p => p.id === m.user_id)).filter(Boolean);
    const other = c.is_group ? null : others[0];
    return { ...c, others, other, mine: rows.find(m => m.user_id === me.id), pending: !c.is_group && rows.some(m => m.user_id === me.id && m.accepted === false), waiting: !c.is_group && rows.some(m => m.user_id !== me.id && m.accepted === false), title: c.is_group ? c.name : other?.display_name, blocked: !!other && blocks.some(b => b.blocked === other.id), last: chatMessages(c.id).pop() };
  }).filter(c => c.mine && c.title)
    .sort((a, b) => (b.last?.created_at || b.created_at).localeCompare(a.last?.created_at || a.created_at));
}
// Only new messages are downloaded each time, to save mobile data.
async function refresh() {
  const mine = run;
  const from = new Date(newest - 10000).toISOString();
  const since = newest ? `&or=(created_at.gt."${from}",changed_at.gt."${from}")` : '';
  const recent = await api(`/rest/v1/messages?select=*&order=created_at.desc&limit=500${since}`);
  if (mine !== run) return;
  recent.forEach(m => { messages.set(m.id, m); if (Date.parse(m.created_at) >= newest) { newest = Date.parse(m.created_at); newestAt = m.created_at; } });
  if (Date.now() - fetchedAll > 15000 || recent.some(m => !convs.some(c => c.id === m.conversation_id))) {
    const all = await Promise.all([
      api('/rest/v1/conversations?select=*'), api('/rest/v1/members?select=*'),
      api('/rest/v1/profiles?select=id,handle,display_name,public_key'), api('/rest/v1/blocks?select=blocked')
    ]);
    if (mine !== run) return;
    [convs, members, people, blocks] = all; fetchedAll = Date.now();
    syncAvatars(session.userId).then(changed => { if (changed && me) drawList(run); }).catch(() => {});
  }
  buildChats();
  await drawList(mine);
  await syncStatus(mine);
  await syncExtras(mine);
  NoxaExtras.save();
  await drawList(mine);
  await drawThread(mine);
}
const looking = () => !document.hidden && (window.innerWidth > 720 || $('main').classList.contains('mobile-open'));
async function syncExtras(mine) {
  const chat = activeId;
  const data = chat && await api('/rest/v1/rpc/chat_extras', { method: 'POST', body: { chat, active: Date.now() - typedAt < 4000 } }).catch(() => null);
  // Keep what we had if one request fails, so reactions and votes do not flicker.
  if (mine === run && chat === activeId) extras = data || { typing: [], reactions: chat ? extras.reactions : [] };
}
function unread(chat) {
  const since = Math.max(Date.parse(chat.mine.read_at || 0) || 0, seenHere.get(chat.id) || 0, Date.parse(myReads[chat.id] || 0) || 0);
  return chatMessages(chat.id).filter(m => !m.deleted && m.sender_id !== me.id && Date.parse(m.created_at) > since).length;
}
// Tell the server I am here and what I have received and seen; get the same back about others.
async function syncStatus(mine) {
  const data = await api('/rest/v1/rpc/sync_status', { method: 'POST', body: { upto: newestAt, seen_chat: looking() ? activeId : null } }).catch(() => null);
  if (mine !== run || !data) return;
  if (data.revoked) { await signOut(); return toast('This phone was signed out from another device.'); }
  myReads = data.mine || {};
  serverNow = Date.parse(data.now);
  status = new Map(data.chats.map(s => [s.chat, s]));
}
function presenceText(chat) {
  const seen = status.get(chat.id)?.seen;
  if (!seen) return `@${chat.other.handle}`;
  return serverNow - Date.parse(seen) < 20000 ? 'online' : `last seen ${clock(seen)}`;
}
// One tick: sent. Two: delivered to their phone. Two blue: seen.
function drawTicks(chat) {
  const s = status.get(chat.id) || {};
  $('thread').querySelectorAll('.msg.out').forEach(row => {
    const at = Number(row.dataset.at), tick = row.querySelector('.tick');
    const state = s.read && Date.parse(s.read) >= at ? 'read' : s.delivered && Date.parse(s.delivered) >= at ? 'delivered' : 'sent';
    tick.textContent = state === 'sent' ? '✓' : '✓✓';
    tick.className = `tick ${state}`;
    tick.title = state === 'read' ? 'Seen' : state === 'delivered' ? 'Delivered' : 'Sent';
  });
}
let photosBusy = false;
async function syncAvatars(who) {
  if (photosBusy) return false;
  photosBusy = true;
  try { return await loadAvatars(who); } finally { photosBusy = false; }
}
async function loadAvatars(who) {
  const before = [...avatars.values()].map(a => a.updated_at).join();
  const have = await api('/rest/v1/avatars?select=user_id,updated_at').catch(() => null);
  if (session?.userId !== who || !have) return;
  const stale = have.filter(a => avatars.get(a.user_id)?.updated_at !== a.updated_at).map(a => a.user_id);
  const fresh = stale.length ? await api(`/rest/v1/avatars?select=user_id,image,updated_at&user_id=in.(${stale.join(',')})`).catch(() => []) : [];
  if (session?.userId !== who) return;
  fresh.forEach(a => avatars.set(a.user_id, a));
  const groups = await api('/rest/v1/group_photos?select=conversation_id,updated_at').catch(() => []);
  for (const g of groups.filter(g => avatars.get(g.conversation_id)?.updated_at !== g.updated_at)) {
    const [row] = await api(`/rest/v1/group_photos?select=image,updated_at&conversation_id=eq.${g.conversation_id}`).catch(() => []);
    if (session?.userId !== who) return;
    if (row) avatars.set(g.conversation_id, row);
  }
  for (const id of avatars.keys()) if (!have.some(a => a.user_id === id) && !groups.some(g => g.conversation_id === id)) avatars.delete(id);
  showMe();
  $('photoRemove').hidden = !avatars.has(me.id);
  return before !== [...avatars.values()].map(a => a.updated_at).join();
}
function paintAv(node, name, userId) {
  const image = avatars.get(userId)?.image;
  if (!image) { node.textContent = initials(name); return node; }
  if (node.firstElementChild?.getAttribute('src') !== image) { const img = el('img'); img.alt = ''; img.src = image; node.replaceChildren(img); }
  return node;
}
// A square, small copy of the chosen picture. Hidden details such as location are dropped.
async function savePhoto(file) {
  try {
    let image = null;
    if (file) {
      const pic = await createImageBitmap(file), side = Math.min(pic.width, pic.height);
      const canvas = el('canvas'); canvas.width = canvas.height = 192;
      canvas.getContext('2d').drawImage(pic, (pic.width - side) / 2, (pic.height - side) / 2, side, side, 0, 0, 192, 192);
      image = canvas.toDataURL('image/jpeg', 0.8);
    }
    await api('/rest/v1/rpc/set_avatar', { method: 'POST', body: { new_image: image } });
    toast(image ? 'Profile photo saved.' : 'Profile photo removed.'); fetchedAll = 0; poll();
  } catch (e) { toast(e.message || 'Could not use that picture.'); }
}
function setReply(id, name, text) {
  if (editing) { editing = null; $('input').value = ''; }
  replyTo = id;
  $('replyBar').hidden = !id;
  if (id) { $('replyName').textContent = `Replying to ${name}`; $('replyText').textContent = text; }
}
const senderName = m => m.sender_id === me.id ? 'You' : people.find(p => p.id === m.sender_id)?.display_name || 'Former member';
// The quote is looked up from the original message, so it cannot be faked by the sender.
async function quote(chat, id) {
  const original = messages.get(id), box = el('button', 'quote');
  box.type = 'button';
  if (!original || original.conversation_id !== chat.id || !live(original)) { box.textContent = 'Original message is no longer available'; return box; }
  box.append(el('strong', '', senderName(original)), el('span', '', NoxaMedia.preview(await read(chat, original))));
  box.onclick = () => $('thread').querySelector(`.msg[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  return box;
}
function setEdit(m, text) {
  setReply(null);
  const { reply, body } = NoxaMedia.unwrap(text);
  editing = { id: m.id, reply };
  $('replyBar').hidden = false; $('replyName').textContent = 'Editing message'; $('replyText').textContent = body;
  $('input').value = body; $('input').focus();
}
async function react(chat, m, emoji, mineNow) {
  try {
    await api(`/rest/v1/reactions?message_id=eq.${m.id}&user_id=eq.${me.id}`, { method: 'DELETE' });
    if (emoji !== mineNow) {
      const sealed = await NoxaCrypto.seal(await keyFor(chat), emoji, `${chat.id}|${me.id}|react|${m.id}`);
      await api('/rest/v1/reactions', { method: 'POST', body: { message_id: m.id, user_id: me.id, conversation_id: chat.id, ...sealed } });
    }
    poll();
  } catch (e) { toast(e.message); }
}
function actions(chat, m, text) {
  const sheet = $('actionList'), close = () => $('actions').classList.remove('open');
  const button = (label, run, className = 'primary') => { const b = el('button', className, label); b.type = 'button'; b.onclick = () => { close(); run(); }; return b; };
  const row = el('div', 'emoji-row');
  const mineNow = $('thread').querySelector(`.msg[data-id="${CSS.escape(m.id)}"]`)?.dataset.mine;
  row.append(...EMOJI.map(x => button(x, () => react(chat, m, x, mineNow), x === mineNow ? 'on' : '')));
  sheet.replaceChildren(row, button('↩ Reply', () => { setReply(m.id, senderName(m), NoxaMedia.preview(text)); $('input').focus(); }));
  if (!NoxaMedia.parse(NoxaMedia.unwrap(text).body)?.v && !NoxaG4.parseBook(NoxaMedia.unwrap(text).body) && !NoxaFun.parseList(NoxaMedia.unwrap(text).body)) sheet.append(button('↪ Forward', () => NoxaExtras.forward(m, text)));
  if (m.sender_id === me.id) {
    if (!m.media_path && !NoxaWorld.parsePoll(text) && !NoxaPlus.parseEvent(NoxaMedia.unwrap(text).body) && !NoxaG4.parseBook(NoxaMedia.unwrap(text).body) && !NoxaFun.parseList(NoxaMedia.unwrap(text).body)) sheet.append(button('✎ Edit', () => setEdit(m, text)));
    sheet.append(button('🗑 Delete for everyone', async () => {
      if (!confirm('Delete this message for everyone?')) return;
      try { await api('/rest/v1/rpc/delete_message', { method: 'POST', body: { msg: m.id } }); poll(); }
      catch (e) { toast(e.message); }
    }, 'primary remove'));
  }
  $('actions').classList.add('open');
}
async function reactionsFor(chat, id) {
  const found = [];
  for (const r of extras.reactions.filter(r => r.message_id === id)) {
    try { const emoji = await NoxaCrypto.open(await keyFor(chat), r.ciphertext, r.iv, `${chat.id}|${r.user_id}|react|${id}`); if (EMOJI.includes(emoji) || /^v[0-5]$/.test(emoji)) found.push({ emoji, user: r.user_id }); }
    catch {}
  }
  return found;
}
async function drawList(mine) {
  const q = $('search').value.toLowerCase().trim();
  const pin = c => typeof NoxaMore !== 'undefined' && NoxaMore.pinned(c.id);
  const rows = await Promise.all(chats.map(async c => {
    let preview = c.last ? NoxaMedia.preview(await read(c, c.last)) : 'No messages yet';
    let show = `${c.title} ${c.other?.handle || ''}`.toLowerCase().includes(q);
    if (q && !show) for (const m of chatMessages(c.id).reverse()) {
      const text = m.deleted ? '' : NoxaMedia.preview(await read(c, m));
      if (text.toLowerCase().includes(q)) { preview = `🔎 ${text}`; show = true; break; }
    }
    return { c, preview, show };
  }));
  rows.sort((x, y) => pin(y.c) - pin(x.c));
  if (mine !== run) return;
  const list = $('chatList');
  const plus = typeof NoxaPlus !== 'undefined' && NoxaPlus;
  list.replaceChildren(...rows.filter(r => r.show && (q || ((!plus || plus.visible(r.c)) && (typeof NoxaG4 === 'undefined' || NoxaG4.visible(r.c))))).map(({ c, preview }) => {
    const muted = plus && plus.muted(c.id);
    const b = el('button', `chat${c.id === activeId ? ' active' : ''}${muted ? ' muted-chat' : ''}`);
    const meta = el('span', 'meta'), top = el('span');
    top.append(el('strong', '', `${pin(c) ? '📌 ' : ''}${c.title}${muted ? ' 🔕' : ''}`), el('time', '', c.last ? clock(c.last.created_at) : ''));
    const line = el('span'), count = unread(c);
    line.append(el('p', '', preview));
    if (count) line.append(el('b', 'unread', count > 99 ? '99+' : count));
    meta.append(top, line);
    b.append(paintAv(el('span', `av ${c.is_group ? 'av-dc' : 'av-ak'}`), c.title, c.other?.id || c.id), meta);
    b.onclick = () => openChat(c.id);
    return b;
  }));
  plus?.decorate(list);
  if (typeof NoxaG4 !== 'undefined') NoxaG4.decorate(list);
  if (!chats.length) list.append(el('p', 'e2e-note', 'No chats yet. Tap ✎ and enter a friend’s username.'));
}
let drawing = false;
async function drawThread(mine) {
  const chat = chats.find(c => c.id === activeId);
  $('chatActions').hidden = $('chatRibbon').hidden = !chat;
  $('composer').hidden = !chat || NoxaMedia.recording();
  if (!chat) { $('headName').textContent = 'NOXA'; $('headStatus').textContent = 'Choose a chat'; $('headAv').textContent = 'N'; $('thread').replaceChildren(); lastDrawn = ''; if (typeof NoxaG4 !== 'undefined') NoxaG4.bar(null); return; }
  $('headName').textContent = chat.title;
  const typers = chat.others.filter(p => extras.typing.includes(p.id)).map(p => p.display_name);
  $('headStatus').textContent = typers.length ? (chat.is_group ? `${typers.join(', ')} typing…` : 'typing…')
    : chat.is_group ? ['You', ...chat.others.map(p => p.display_name)].join(', ') : presenceText(chat);
  paintAv($('headAv'), chat.title, chat.other?.id || chat.id);
  $('timerBtn').textContent = `Disappearing: ${TIMERS.find(t => t[0] === chat.timer_seconds)[1]}`;
  $('safetyBtn').hidden = false; $('safetyBtn').textContent = chat.is_group ? 'Members' : 'Safety';
  $('voiceBtn').hidden = $('videoBtn').hidden = chat.others.length > 3; // calls hold up to 4
  $('blockBtn').textContent = chat.is_group ? 'Leave' : chat.blocked ? 'Unblock' : 'Block';
  if (typeof NoxaG4 !== 'undefined') NoxaG4.bar(chat);
  if (drawing) return;
  drawing = true;
  try {
    const t = $('thread');
    if (lastDrawn !== chat.id) {
      t.replaceChildren(el('p', 'e2e-note', '⌁ Messages, photos, videos and calls here are end-to-end encrypted.'));
      lastDrawn = chat.id;
    }
    const rows = chatMessages(chat.id).slice(-200);
    const wanted = new Set(rows.map(m => m.id));
    t.querySelectorAll('.msg').forEach(n => { if (!wanted.has(n.dataset.id)) n.remove(); });
    const have = new Map([...t.querySelectorAll('.msg')].map(n => [n.dataset.id, n]));
    const atBottom = !have.size || t.scrollHeight - t.scrollTop - t.clientHeight < 160;
    let added = 0;
    for (const m of rows) {
      const old = have.get(m.id), reactions = await reactionsFor(chat, m.id);
      const original = old ? old.dataset.q : NoxaMedia.unwrap(await read(chat, m)).reply;
      const version = `${m.changed_at}|${messages.get(original)?.changed_at}|${reactions.map(r => r.user + r.emoji).sort()}`;
      if (old?.dataset.v === version) continue;
      const text = await read(chat, m);
      if (mine !== run || chat.id !== activeId) return;
      const out = m.sender_id === me.id;
      const row = el('div', `msg ${out ? 'out' : 'in'}`), stack = el('div', 'stack'), bubble = el('div', 'bubble');
      row.dataset.id = m.id; row.dataset.v = version;
      row.dataset.mine = reactions.find(r => r.user === me.id)?.emoji || '';
      if (chat.is_group && !out) stack.append(el('time', '', people.find(p => p.id === m.sender_id)?.display_name || 'Former member'));
      NoxaMedia.fill(bubble, text, m);
      if (!m.deleted) { NoxaWorld.drawPoll(bubble, chat, m, NoxaMedia.unwrap(text).body, reactions.filter(r => r.emoji[0] === 'v')); NoxaWorld.mentions(bubble, chat); NoxaPlus.drawEvent(bubble, NoxaMedia.unwrap(text).body); if (typeof NoxaG4 !== 'undefined') NoxaG4.drawBook(bubble, chat, m, NoxaMedia.unwrap(text).body); if (typeof NoxaFun !== 'undefined') NoxaFun.drawList(bubble, chat, m, NoxaMedia.unwrap(text).body); }
      const { reply } = NoxaMedia.unwrap(text);
      row.dataset.q = reply || '';
      if (reply) {
        const box = await quote(chat, reply);
        if (mine !== run || chat.id !== activeId) return;
        bubble.prepend(box);
      }
      const time = el('time', '', clock(m.created_at));
      if (out) { row.dataset.at = Date.parse(m.created_at); time.append(el('span', 'tick')); }
      if (m.edited && !m.deleted) time.prepend('edited · ');
      stack.append(bubble);
      const faces = reactions.filter(r => EMOJI.includes(r.emoji));
      if (faces.length) {
        const tally = {};
        faces.forEach(r => tally[r.emoji] = (tally[r.emoji] || 0) + 1);
        stack.append(el('div', 'reactions', Object.entries(tally).map(([e, n]) => n > 1 ? `${e} ${n}` : e).join('  ')));
      }
      if (!m.deleted) {
        const more = el('button', 'reply-btn', '⋯');
        more.type = 'button'; more.setAttribute('aria-label', 'Message options');
        more.onclick = () => actions(chat, m, text);
        time.append(more);
      }
      stack.append(time);
      row.append(stack);
      if (old) old.replaceWith(row); else { t.append(row); added++; }
    }
    drawTicks(chat);
    if (typeof NoxaFun !== 'undefined') NoxaFun.days();
    if (looking() && rows.length) { const had = unread(chat); seenHere.set(chat.id, Date.parse(rows[rows.length - 1].created_at)); if (had) drawList(mine); }
    if (added && atBottom) t.scrollTop = t.scrollHeight;
  } finally { drawing = false; }
}
const drafts = new Map();
function openChat(id) {
  $('main').querySelector('.jump')?.setAttribute('hidden', '');
  if (id !== activeId) { if (activeId) drafts.set(activeId, $('input').value); activeId = id; lastDrawn = ''; setReply(null); $('input').value = drafts.get(id) || ''; $('thread').replaceChildren(); extras = { typing: [], reactions: [] }; typedAt = 0; }
  if (!convs.some(c => c.id === id)) fetchedAll = 0;
  $('main').classList.add('mobile-open');
  poll();
}
async function poll() {
  const mine = ++run; clearTimeout(pollTimer);
  try { if (!document.hidden) { await NoxaExtras.flush(); await refresh(); } }
  catch (e) {
    if (mine !== run) return;
    if (/No connection/.test(e.message)) {
      buildChats(); await drawList(mine); await drawThread(mine);
      if (activeId) $('headStatus').textContent = 'No internet · showing saved messages';
    } else toast(e.message);
  }
  // With instant delivery on, the list only needs an occasional check. An open chat still shows typing and ticks.
  if (mine === run && session) pollTimer = setTimeout(poll, window.NoxaLive?.ok && !activeId ? 20000 : 3000);
}
async function post(chat, content, extra = {}) {
  if (chat.others.some(keyChanged)) throw new Error('A security key changed. Do not send. Check with them in person.');
  const sealed = await NoxaCrypto.seal(await keyFor(chat), content, `${chat.id}|${me.id}`);
  const body = { conversation_id: chat.id, sender_id: me.id, ...sealed, ...extra };
  try { await api('/rest/v1/messages', { method: 'POST', body }); }
  catch (e) {
    if (!/No connection/.test(e.message) || extra.media_path) throw e;
    NoxaExtras.queue(body); return toast('No internet. It will be sent when you are back online.');
  }
  NoxaPush.notify(chat.id, 'message');
}
async function send(e) {
  e.preventDefault();
  const chat = chats.find(c => c.id === activeId), text = $('input').value.trim().replace(/[\u0001-\u0006]/g, '');
  if (!chat || !text || send.busy) return;
  send.busy = true;
  const reply = replyTo;
  typedAt = 0;
  if (editing) {
    try {
      const body = editing.reply ? '\u0002' + JSON.stringify({ r: editing.reply, t: text }) : text;
      const sealed = await NoxaCrypto.seal(await keyFor(chat), body, `${chat.id}|${me.id}`);
      await api('/rest/v1/rpc/edit_message', { method: 'POST', body: { msg: editing.id, new_ciphertext: sealed.ciphertext, new_iv: sealed.iv } });
      setReply(null); poll();
    } catch (err) { toast(err.message); }
    finally { send.busy = false; }
    return;
  }
  try { await post(chat, reply ? '\u0002' + JSON.stringify({ r: reply, t: text }) : text); if (activeId === chat.id) { $('input').value = ''; setReply(null); } poll(); }
  catch (err) { toast(/blocked/.test(err.message) ? 'Messages are blocked in this chat.' : err.message); }
  finally { send.busy = false; }
}
async function addPerson(handle) {
  try {
    const id = await api('/rest/v1/rpc/start_chat', { method: 'POST', body: { other_handle: handle.trim().replace(/^@/, '') } });
    $('newChat').classList.remove('open'); $('newHandle').value = '';
    fetchedAll = 0; openChat(id);
  } catch (e) { toast(/not found/.test(e.message) ? 'No one has that username.' : e.message); }
}
function showMe() {
  $('myName').textContent = $('meName').textContent = me.display_name; $('myHandle').textContent = $('meHandle').textContent = `@${me.handle}`;
  paintAv($('myAv'), me.display_name, me.id); paintAv($('meAv'), me.display_name, me.id);
  $('aiLink').hidden = $('aiTab').hidden = !CFG.aiUrl;
}
async function start() {
  const mine = ++run;
  api('/rest/v1/rpc/note_device', { method: 'POST', body: { device: deviceId() } }).catch(() => {});
  if (NoxaExtras.load()) {
    showMe();
    $('authScreen').classList.remove('open');
    buildChats(); await drawList(mine);
  }
  try { [me] = await api(`/rest/v1/profiles?select=id,handle,display_name,public_key&id=eq.${session.userId}`); }
  catch (e) { if (!/No connection/.test(e.message) || !me) throw e; }
  if (mine !== run) return;
  if (!me) return signOut();
  showMe();
  $('inviteLink').value = `${location.origin}${location.pathname}#add=${me.handle}`;
  NoxaQR.draw($('inviteQr'), $('inviteLink').value);
  $('authScreen').classList.remove('open');
  await poll();
  NoxaCalls.start();
  NoxaPush.sync();
  const add = location.hash.match(/^#add=([a-z0-9_]{3,24})$/);
  if (add) { history.replaceState(null, '', location.pathname); if (add[1] !== me.handle && confirm(`Start a chat with @${add[1]}?`)) addPerson(add[1]); }
}

// ---------- Buttons ----------
const jump = el('button', 'jump', '↓'); jump.type = 'button'; jump.hidden = true; jump.setAttribute('aria-label', 'Go to newest message');
$('composer').before(jump);
const farUp = () => { const t = $('thread'); jump.hidden = !activeId || t.scrollHeight - t.scrollTop - t.clientHeight < 300; };
$('thread').addEventListener('scroll', farUp, { passive: true });
jump.onclick = () => $('thread').scrollTo({ top: $('thread').scrollHeight, behavior: 'smooth' });
$('authForm').addEventListener('submit', submitAuth);
$('switchBtn').onclick = () => setMode(!creating);
$('composer').addEventListener('submit', send);
$('input').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('composer').requestSubmit(); } });
$('input').addEventListener('input', () => {
  const now = Date.now(), first = now - typedAt > 3000;
  if (!$('input').value) return;
  if (first) { typedAt = now; syncExtras(run); }
});
$('search').addEventListener('input', () => drawList(run));
$('backBtn').onclick = () => $('main').classList.remove('mobile-open');
$('newChatBtn').onclick = () => $('newChat').classList.add('open');
$('newForm').addEventListener('submit', e => { e.preventDefault(); addPerson($('newHandle').value); });
$('settingsBtn').onclick = () => $('settings').classList.add('open');
document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => $(b.dataset.close).classList.remove('open'));
$('copyInvite').onclick = async () => { try { await navigator.clipboard.writeText($('inviteLink').value); toast('Link copied.'); } catch { $('inviteLink').select(); toast('Press and hold the link to copy it.'); } };
$('saveQr').onclick = () => { const a = el('a'); a.href = $('inviteQr').toDataURL('image/png'); a.download = `noxa-qr-${me.handle}.png`; a.click(); };
$('signOutBtn').onclick = signOut;
$('replyCancel').onclick = () => setReply(null);
$('photoBtn').onclick = () => $('photoInput').click();
$('photoInput').onchange = e => { if (e.target.files[0]) savePhoto(e.target.files[0]); e.target.value = ''; };
$('photoRemove').onclick = () => savePhoto(null);
$('deleteBtn').onclick = async () => {
  if (!confirm('Delete your account and all its chats for good?')) return;
  try { await api('/rest/v1/rpc/delete_account', { method: 'POST', body: {} }); await signOut(); setMode(true); toast('Account deleted.'); }
  catch (e) { toast(e.message); }
};
$('timerBtn').onclick = async () => {
  const chat = chats.find(c => c.id === activeId); if (!chat) return;
  const next = TIMERS[(TIMERS.findIndex(t => t[0] === chat.timer_seconds) + 1) % TIMERS.length];
  try { await api(`/rest/v1/conversations?id=eq.${chat.id}`, { method: 'PATCH', body: { timer_seconds: next[0] } }); toast(`New messages: disappearing ${next[1].toLowerCase()}.`); fetchedAll = 0; poll(); }
  catch (e) { toast(e.message); }
};
$('safetyBtn').onclick = async () => {
  const chat = chats.find(c => c.id === activeId); if (!chat) return;
  const number = await NoxaCrypto.safetyNumber(me.public_key, chat.other.public_key);
  alert(`Safety number with ${chat.other.display_name}:\n\n${number}\n\nCompare it in person or on a call. Both phones must show the same number.`);
};
$('blockBtn').onclick = async () => {
  const chat = chats.find(c => c.id === activeId); if (!chat) return;
  try {
    if (chat.is_group) {
      if (!confirm(`Leave ${chat.title}? You cannot rejoin.`)) return;
      await api('/rest/v1/rpc/leave_group', { method: 'POST', body: { chat: chat.id } }); activeId = null; $('main').classList.remove('mobile-open');
    }
    else if (chat.blocked) await api(`/rest/v1/blocks?blocked=eq.${chat.other.id}`, { method: 'DELETE' });
    else if (confirm(`Block ${chat.title}?`)) await api('/rest/v1/blocks', { method: 'POST', body: { blocker: me.id, blocked: chat.other.id } });
    fetchedAll = 0; poll();
  } catch (e) { toast(e.message); }
};
$('groupBtn').onclick = () => {
  const contacts = chats.filter(c => !c.is_group && !c.blocked && !c.pending && !c.waiting).map(c => c.other);
  if (contacts.length < 2) return toast('Start a chat with at least two friends first.');
  $('contactList').replaceChildren(...contacts.map(p => {
    const label = el('label', 'check'), box = el('input'); box.type = 'checkbox'; box.value = p.id;
    label.append(box, el('span', '', `${p.display_name} (@${p.handle})`)); return label;
  }));
  $('newChat').classList.remove('open'); $('newGroup').classList.add('open');
};
$('groupForm').addEventListener('submit', async e => {
  e.preventDefault();
  const name = $('groupName').value.trim(), picked = [...$('contactList').querySelectorAll(':checked')].map(b => people.find(p => p.id === b.value));
  if (!name) return toast('Give the group a name.');
  if (picked.length < 2 || picked.length > 19) return toast('Choose 2 to 19 friends.');
  try {
    const id = crypto.randomUUID(), groupKey = NoxaCrypto.newKey();
    const member_keys = await Promise.all([me, ...picked].map(async p => {
      const sealed = await NoxaCrypto.seal(await pairKey(p, `group|${id}`), groupKey, `${id}|${p.id}`);
      return { user_id: p.id, wrapped_key: sealed.ciphertext, iv: sealed.iv };
    }));
    await api('/rest/v1/rpc/create_group', { method: 'POST', body: { chat: id, group_name: name, member_keys } });
    $('newGroup').classList.remove('open'); $('groupForm').reset(); fetchedAll = 0; openChat(id);
  } catch (err) { toast(err.message); }
});
document.addEventListener('visibilitychange', () => { if (!document.hidden && me) poll(); });

addEventListener('DOMContentLoaded', async () => {
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
  if (!window.crypto?.subtle) return toast('Open NOXA from an https:// address.');
  if (session) {
    try {
      privateKey = await keyDb('readonly', s => s.get(session.userId));
      if (privateKey) return await start();
    } catch (e) {
      toast(e.message);
      // No internet must never sign you out.
      if (/No connection/.test(e.message)) return;
    }
    await signOut();
  }
  setMode(!session); $('authScreen').classList.add('open');
});
