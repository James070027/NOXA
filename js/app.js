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
let replyTo = null;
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
  if (!res.ok) { const e = new Error(data?.error_description || data?.msg || data?.message || data?.error || 'Something went wrong.'); e.status = res.status; throw e; }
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
  const btn = $('authBtn'); btn.disabled = true; btn.textContent = 'Please wait…';
  try {
    const { authSecret, lockKey } = await NoxaCrypto.fromPassword(handle, password);
    if (creating) {
      const id = await NoxaCrypto.newIdentity(lockKey);
      await http('/functions/v1/signup', { method: 'POST', body: { handle, display_name: name, auth_secret: authSecret, public_key: id.publicKey, wrapped_key: id.wrappedKey, iv: id.iv } });
    }
    keepSession(await http('/auth/v1/token?grant_type=password', { method: 'POST', body: { email: `${handle}@noxa.invalid`, password: authSecret } }));
    const [backup] = await api(`/rest/v1/key_backups?select=wrapped_key,iv&user_id=eq.${session.userId}`);
    privateKey = await NoxaCrypto.unlock(lockKey, backup.wrapped_key, backup.iv);
    await keyDb('readwrite', s => s.put(privateKey, session.userId));
    $('authForm').reset();
    await start();
  } catch (err) {
    toast(/invalid login/i.test(err.message) ? 'Wrong username or password.' : err.message);
  } finally { btn.disabled = false; setMode(creating); }
}
async function signOut() {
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
  status = new Map(); serverNow = 0; newestAt = null;
  avatars.clear(); setReply(null);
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
async function keyFor(chat) {
  if (!chat.is_group) return pairKey(chat.other, chat.id);
  if (!chatKeys.has(chat.id)) {
    const maker = people.find(p => p.id === chat.mine.wrapped_by);
    if (!maker) throw new Error('The person who made this group has left NOXA.');
    const raw = await NoxaCrypto.open(await pairKey(maker, `group|${chat.id}`), chat.mine.wrapped_key, chat.mine.wrap_iv, `${chat.id}|${me.id}`);
    chatKeys.set(chat.id, await NoxaCrypto.importKey(raw));
  }
  return chatKeys.get(chat.id);
}
async function read(chat, m) {
  try { return await NoxaCrypto.open(await keyFor(chat), m.ciphertext, m.iv, `${chat.id}|${m.sender_id}`); }
  catch { return '⚠ This message could not be verified.'; }
}
const live = m => !m.expires_at || Date.parse(m.expires_at) > Date.now();
const chatMessages = id => [...messages.values()].filter(m => m.conversation_id === id && live(m)).sort((a, b) => a.created_at.localeCompare(b.created_at));

// Only new messages are downloaded each time, to save mobile data.
async function refresh() {
  const mine = run;
  const since = newest ? `&created_at=gt.${new Date(newest - 10000).toISOString()}` : '';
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
    await syncAvatars(mine);
  }
  chats = convs.map(c => {
    const rows = members.filter(m => m.conversation_id === c.id);
    const others = rows.filter(m => m.user_id !== me.id).map(m => people.find(p => p.id === m.user_id)).filter(Boolean);
    const other = c.is_group ? null : others[0];
    return { ...c, others, other, mine: rows.find(m => m.user_id === me.id), title: c.is_group ? c.name : other?.display_name, blocked: !!other && blocks.some(b => b.blocked === other.id), last: chatMessages(c.id).pop() };
  }).filter(c => c.mine && c.title)
    .sort((a, b) => (b.last?.created_at || b.created_at).localeCompare(a.last?.created_at || a.created_at));
  await syncStatus(mine);
  await drawList(mine);
  await drawThread(mine);
}
// Tell the server I am here and what I have received and seen; get the same back about others.
async function syncStatus(mine) {
  const looking = !document.hidden && (window.innerWidth > 720 || $('main').classList.contains('mobile-open'));
  const data = await api('/rest/v1/rpc/sync_status', { method: 'POST', body: { upto: newestAt, seen_chat: looking ? activeId : null } }).catch(() => null);
  if (mine !== run || !data) return;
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
async function syncAvatars(mine) {
  const have = await api('/rest/v1/avatars?select=user_id,updated_at').catch(() => null);
  if (mine !== run || !have) return;
  const stale = have.filter(a => avatars.get(a.user_id)?.updated_at !== a.updated_at).map(a => a.user_id);
  const fresh = stale.length ? await api(`/rest/v1/avatars?select=user_id,image,updated_at&user_id=in.(${stale.join(',')})`).catch(() => []) : [];
  if (mine !== run) return;
  fresh.forEach(a => avatars.set(a.user_id, a));
  for (const id of avatars.keys()) if (!have.some(a => a.user_id === id)) avatars.delete(id);
  paintAv($('myAv'), me.display_name, me.id);
  $('photoRemove').hidden = !avatars.has(me.id);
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
async function drawList(mine) {
  const q = $('search').value.toLowerCase().trim();
  const rows = await Promise.all(chats.map(async c => ({ c, preview: c.last ? NoxaMedia.preview(await read(c, c.last)) : 'No messages yet' })));
  if (mine !== run) return;
  const list = $('chatList');
  list.replaceChildren(...rows.filter(({ c }) => `${c.title} ${c.other?.handle || ''}`.toLowerCase().includes(q)).map(({ c, preview }) => {
    const b = el('button', `chat${c.id === activeId ? ' active' : ''}`);
    const meta = el('span', 'meta'), top = el('span');
    top.append(el('strong', '', c.title), el('time', '', c.last ? clock(c.last.created_at) : ''));
    meta.append(top, el('p', '', preview));
    b.append(paintAv(el('span', `av ${c.is_group ? 'av-dc' : 'av-ak'}`), c.title, c.other?.id), meta);
    b.onclick = () => openChat(c.id);
    return b;
  }));
  if (!chats.length) list.append(el('p', 'e2e-note', 'No chats yet. Tap ✎ and enter a friend’s username.'));
}
let drawing = false;
async function drawThread(mine) {
  const chat = chats.find(c => c.id === activeId);
  $('chatActions').hidden = $('chatRibbon').hidden = !chat;
  $('composer').hidden = !chat || NoxaMedia.recording();
  if (!chat) { $('headName').textContent = 'NOXA'; $('headStatus').textContent = 'Choose a chat'; $('headAv').textContent = 'N'; $('thread').replaceChildren(); lastDrawn = ''; return; }
  $('headName').textContent = chat.title;
  $('headStatus').textContent = chat.is_group ? ['You', ...chat.others.map(p => p.display_name)].join(', ') : presenceText(chat);
  paintAv($('headAv'), chat.title, chat.other?.id);
  $('timerBtn').textContent = `Disappearing: ${TIMERS.find(t => t[0] === chat.timer_seconds)[1]}`;
  $('safetyBtn').hidden = chat.is_group;
  $('blockBtn').textContent = chat.is_group ? 'Leave' : chat.blocked ? 'Unblock' : 'Block';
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
    const have = new Set([...t.querySelectorAll('.msg')].map(n => n.dataset.id));
    const atBottom = !have.size || t.scrollHeight - t.scrollTop - t.clientHeight < 160;
    let added = 0;
    for (const m of rows.filter(m => !have.has(m.id))) {
      const text = await read(chat, m);
      if (mine !== run || chat.id !== activeId) return;
      const out = m.sender_id === me.id;
      const row = el('div', `msg ${out ? 'out' : 'in'}`), stack = el('div', 'stack'), bubble = el('div', 'bubble');
      row.dataset.id = m.id;
      if (chat.is_group && !out) stack.append(el('time', '', people.find(p => p.id === m.sender_id)?.display_name || 'Former member'));
      NoxaMedia.fill(bubble, text, m);
      const { reply } = NoxaMedia.unwrap(text);
      if (reply) {
        const box = await quote(chat, reply);
        if (mine !== run || chat.id !== activeId) return;
        bubble.prepend(box);
      }
      const time = el('time', '', clock(m.created_at));
      if (out) { row.dataset.at = Date.parse(m.created_at); time.append(el('span', 'tick')); }
      const answer = el('button', 'reply-btn', '↩ Reply');
      answer.type = 'button';
      answer.onclick = () => { setReply(m.id, senderName(m), NoxaMedia.preview(text)); $('input').focus(); };
      time.append(answer);
      stack.append(bubble, time);
      row.append(stack); t.append(row); added++;
    }
    drawTicks(chat);
    if (added && atBottom) t.scrollTop = t.scrollHeight;
  } finally { drawing = false; }
}
function openChat(id) {
  if (id !== activeId) { activeId = id; lastDrawn = ''; $('input').value = ''; $('thread').replaceChildren(); setReply(null); }
  if (!convs.some(c => c.id === id)) fetchedAll = 0;
  $('main').classList.add('mobile-open');
  poll();
}
async function poll() {
  const mine = ++run; clearTimeout(pollTimer);
  try { if (!document.hidden) await refresh(); }
  catch (e) { if (mine === run) toast(e.message); }
  if (mine === run && session) pollTimer = setTimeout(poll, 3000);
}
async function post(chat, content, extra = {}) {
  if (chat.others.some(keyChanged)) throw new Error('A security key changed. Do not send. Check with them in person.');
  const sealed = await NoxaCrypto.seal(await keyFor(chat), content, `${chat.id}|${me.id}`);
  await api('/rest/v1/messages', { method: 'POST', body: { conversation_id: chat.id, sender_id: me.id, ...sealed, ...extra } });
  NoxaPush.notify(chat.id, 'message');
}
async function send(e) {
  e.preventDefault();
  const chat = chats.find(c => c.id === activeId), text = $('input').value.trim().replace(/[\u0001\u0002]/g, '');
  if (!chat || !text || send.busy) return;
  send.busy = true;
  const reply = replyTo;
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
async function start() {
  const mine = ++run;
  [me] = await api(`/rest/v1/profiles?select=id,handle,display_name,public_key&id=eq.${session.userId}`);
  if (mine !== run) return;
  if (!me) return signOut();
  $('myName').textContent = me.display_name; $('myHandle').textContent = `@${me.handle}`;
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
$('authForm').addEventListener('submit', submitAuth);
$('switchBtn').onclick = () => setMode(!creating);
$('composer').addEventListener('submit', send);
$('input').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('composer').requestSubmit(); } });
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
  const contacts = chats.filter(c => !c.is_group && !c.blocked).map(c => c.other);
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
  if (picked.length < 2 || picked.length > 3) return toast('Choose 2 or 3 friends.');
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

(async () => {
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
  if (!window.crypto?.subtle) return toast('Open NOXA from an https:// address.');
  if (session) {
    try {
      privateKey = await keyDb('readonly', s => s.get(session.userId));
      if (privateKey) return await start();
    } catch (e) { toast(e.message); }
    await signOut();
  }
  setMode(!session); $('authScreen').classList.add('open');
})();
