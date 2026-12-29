// Bottom bar, welcome page, phone back button and instant message delivery.
(() => {
  // ---------- Welcome page ----------
  const welcome = $('welcome'), auth = $('authScreen');
  const choose = isNew => { setMode(isNew); welcome.classList.remove('open'); };
  $('wCreate').onclick = () => choose(true);
  $('wSignIn').onclick = () => choose(false);
  const lang = $('wLang');
  lang.replaceChildren(...[...$('look-lang').options].map(o => o.cloneNode(true)));
  lang.value = store.get('noxa-lang') || 'en';
  lang.onchange = () => { store.set('noxa-lang', lang.value); location.reload(); };

  // ---------- Bottom bar ----------
  const tabs = [...document.querySelectorAll('.tabs>*')];
  const mark = name => tabs.forEach(t => t.classList.toggle('on', t.dataset.tab === name));
  const closeSheets = () => ['settings', 'actions', 'newChat', 'newGroup', 'profile'].forEach(id => $(id).classList.remove('open'));
  const open = { chats: () => {}, status: () => $('statusBtn').click(), channels: () => $('channelsBtn').click(), me: () => $('settingsBtn').click() };
  tabs.forEach(t => { if (open[t.dataset.tab]) t.onclick = () => { closeSheets(); mark(t.dataset.tab); open[t.dataset.tab](); }; });
  $('meCard').onclick = () => { $('settings').classList.remove('open'); $('myAv').click(); };

  // ---------- The phone's back button closes what is on top ----------
  const SHEETS = ['newChat', 'newGroup', 'settings', 'actions', 'profile'];
  const openSheets = () => SHEETS.filter(id => $(id).classList.contains('open'));
  // Everything that can be "backed out of", bottom first. Each entry knows how to close itself.
  function layers() {
    const list = [];
    const sub = $('chatList').querySelector('.archive-row');
    if (sub?.textContent.startsWith('←')) list.push(() => sub.click()); // archived chats, message requests
    if (auth.classList.contains('open') && !welcome.classList.contains('open')) list.push(() => welcome.classList.add('open'));
    if (innerWidth <= 720 && $('main').classList.contains('mobile-open')) list.push(() => $('main').classList.remove('mobile-open'));
    for (const id of openSheets()) list.push(() => $(id).classList.remove('open'));
    for (const layer of document.querySelectorAll('.g4-layer, .once-layer')) list.push(() => layer.querySelector('.once-layer>button, .skip').click());
    if ($('callScreen').classList.contains('open')) list.push(null); // Back must not drop a call or leave the app.
    return list;
  }
  let pushed = 0, ignore = false;
  function sync() {
    if (!openSheets().length) mark('chats');
    if (ignore) return;
    const depth = layers().length;
    while (pushed < depth) { history.pushState({ noxa: ++pushed }, ''); }
    if (pushed > depth) { const extra = pushed - depth; pushed = depth; ignore = true; history.go(-extra); }
  }
  addEventListener('popstate', () => {
    if (ignore) { ignore = false; return sync(); }
    if (!pushed) return;
    pushed--;
    layers().pop()?.();
    sync();
  });
  const watch = new MutationObserver(sync);
  [...SHEETS, 'main', 'callScreen', 'authScreen', 'welcome'].forEach(id => watch.observe($(id), { attributes: true, attributeFilter: ['class'] }));
  watch.observe($('chatList'), { childList: true });
  watch.observe(document.body, { childList: true });
  // Tapping the dark area closes a panel; Escape does the same on a computer.
  SHEETS.forEach(id => $(id).addEventListener('click', e => { if (e.target === $(id) && id !== 'newGroup') $(id).classList.remove('open'); }));
  addEventListener('keydown', e => { if (e.key === 'Escape') layers().pop()?.(); });

  // ---------- Instant delivery: the server tells us when something changes ----------
  let socket = null, beat = null, retry = null, soon = null, wait = 2000, ref = 0, joinedFor = null;
  const live = window.NoxaLive = { ok: false };
  const send = (topic, event, payload) => socket?.readyState === 1 && socket.send(JSON.stringify({ topic, event, payload, ref: String(++ref) }));
  function stop() {
    clearInterval(beat); clearTimeout(retry); live.ok = false; joinedFor = null;
    if (socket) { socket.onclose = null; socket.close(); socket = null; }
  }
  function connect() {
    stop();
    if (!session || !me || document.hidden || !('WebSocket' in window)) return;
    socket = new WebSocket(`${CFG.supabaseUrl.replace(/^http/, 'ws')}/realtime/v1/websocket?apikey=${encodeURIComponent(CFG.supabaseKey)}&vsn=1.0.0`);
    socket.onopen = () => {
      joinedFor = session.access;
      send('realtime:noxa', 'phx_join', { access_token: session.access, config: { postgres_changes: ['INSERT', 'UPDATE'].map(event => ({ event, schema: 'public', table: 'messages' })) } });
      beat = setInterval(() => {
        if (!session) return stop();
        send('phoenix', 'heartbeat', {});
        if (joinedFor !== session.access) { joinedFor = session.access; send('realtime:noxa', 'access_token', { access_token: session.access }); }
      }, 25000);
    };
    socket.onmessage = e => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.event === 'system' && m.payload?.extension === 'postgres_changes') { live.ok = m.payload.status === 'ok'; if (live.ok) { wait = 2000; poll(); } }
      if (m.event === 'postgres_changes') { clearTimeout(soon); soon = setTimeout(poll, 150); }
      if (m.event === 'phx_error' || m.event === 'phx_close') live.ok = false;
    };
    socket.onclose = () => { live.ok = false; clearInterval(beat); retry = setTimeout(connect, wait); wait = Math.min(wait * 2, 60000); };
  }
  document.addEventListener('visibilitychange', () => document.hidden ? stop() : connect());
  addEventListener('online', connect);

  // Show the welcome page whenever the sign-in screen appears; connect once signed in.
  let signedIn = false;
  function state() {
    const out = auth.classList.contains('open');
    if (out) { welcome.classList.add('open'); stop(); closeSheets(); signedIn = false; }
    else welcome.classList.remove('open');
  }
  new MutationObserver(state).observe(auth, { attributes: true, attributeFilter: ['class'] });
  setInterval(() => { if (!signedIn && session && me) { signedIn = true; connect(); } }, 1000);
})();
