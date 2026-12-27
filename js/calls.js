// Voice and video calls (WebRTC), one-to-one and groups of up to 4.
// Connection details are encrypted and signed with each pair's own key, so the server cannot
// swap in its own and listen. Sound and picture are then encrypted by WebRTC itself.
const NoxaCalls = (() => {
  let call = null, timer = null, watching = false, generation = 0, ice = null;
  const chatOf = id => chats.find(c => c.id === id);

  async function signal(chat, person, data) {
    const sealed = await NoxaCrypto.seal(await pairKey(person, `signal|${chat.id}`), JSON.stringify(data), `${chat.id}|${me.id}|${person.id}`);
    await api('/rest/v1/signals', { method: 'POST', body: { conversation_id: chat.id, sender_id: me.id, recipient_id: person.id, ...sealed } });
  }
  const tellAll = (chat, data) => Promise.allSettled(chat.others.map(p => signal(chat, p, data)));

  function screen(mode, status) {
    $('callScreen').classList.add('open');
    $('incomingControls').hidden = mode !== 'incoming';
    $('liveControls').hidden = mode !== 'live';
    $('callName').textContent = chatOf(call.chatId)?.title || '';
    $('callStatus').textContent = status;
  }
  function tile(id, stream, label, muted, userId = id) {
    let box = $(`v-${id}`);
    if (!box) {
      box = el('div', 'tile'); box.id = `v-${id}`;
      const v = el('video'); v.autoplay = true; v.playsInline = true; v.muted = muted;
      box.append(v, el('span', '', label)); $('videos').append(box);
      if (!call.video) { box.classList.add('voice'); box.append(paintAv(el('b', 'av xl'), userId === me.id ? me.display_name : label, userId)); }
    }
    box.firstChild.srcObject = stream; box.firstChild.play().catch(() => {});
  }
  async function media(video) {
    if (!navigator.mediaDevices) throw new Error('Calls need NOXA to be opened from an https:// address.');
    try { return await navigator.mediaDevices.getUserMedia({ audio: true, video: video && { width: 480, facingMode: 'user' } }); }
    catch { throw new Error('Allow the microphone and camera, then try again.'); }
  }
  async function prepare(current) {
    const stream = await media(current.video);
    if (call !== current) { stream.getTracks().forEach(t => t.stop()); return false; }
    current.stream = stream;
    ice = await api('/functions/v1/push', { method: 'POST', body: { action: 'ice' } }).catch(() => ({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] }));
    tile('me', stream, 'You', true, me.id);
    $('flipCall').hidden = !current.video; current.facing = 'user';
    $('cameraCall').hidden = !current.video; $('muteCall').textContent = 'Mute'; $('cameraCall').textContent = 'Camera off';
    return call === current;
  }
  let ringer = null, audio = null;
  function quiet() { clearInterval(ringer); ringer = null; navigator.vibrate?.(0); }
  function ring() {
    quiet();
    const beep = () => {
      try {
        audio ||= new AudioContext(); audio.resume();
        [0, .25, .5, .75].forEach((at, i) => {
          const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + at;
          o.frequency.value = i % 2 ? 660 : 880; g.gain.setValueAtTime(.5, t); g.gain.exponentialRampToValueAtTime(.001, t + .22);
          o.connect(g).connect(audio.destination); o.start(t); o.stop(t + .23);
        });
      } catch {}
      navigator.vibrate?.([500, 300, 500]);
    };
    beep(); ringer = setInterval(beep, 2000);
  }
  async function flip() {
    const current = call, old = current?.stream?.getVideoTracks()[0];
    if (!old) return;
    const facing = current.facing === 'user' ? 'environment' : 'user';
    old.stop(); // many phones allow only one camera at a time
    const open = mode => navigator.mediaDevices.getUserMedia({ video: { width: 480, facingMode: mode } });
    let fresh;
    try { fresh = await open(facing); current.facing = facing; }
    catch { toast('Could not switch camera.'); fresh = await open(current.facing).catch(() => null); }
    if (!fresh) return;
    const track = fresh.getVideoTracks()[0];
    if (call !== current) return track.stop();
    track.enabled = old.enabled;
    current.stream.removeTrack(old); current.stream.addTrack(track);
    current.peers.forEach(pc => pc.getSenders().find(s => s.track?.kind === 'video')?.replaceTrack(track));
    tile('me', current.stream, 'You', true, me.id);
  }
  function stop(message) {
    if (!call) return;
    quiet();
    clearTimeout(call.ringing);
    call.peers.forEach(pc => pc.close());
    call.stream?.getTracks().forEach(t => t.stop());
    call = null;
    $('videos').replaceChildren(); $('callScreen').classList.remove('open');
    if (message) toast(message);
  }
  async function hangUp(type = 'leave', message) {
    if (!call) return;
    const chat = chatOf(call.chatId), id = call.id;
    stop(message);
    if (chat) await tellAll(chat, { type, call: id });
  }
  async function begin(video) {
    const chat = chatOf(activeId);
    if (!chat || call) return;
    if (chat.blocked) return toast('Calls are blocked in this chat.');
    const current = call = { id: crypto.randomUUID(), chatId: chat.id, video, peers: new Map(), joined: true };
    screen('live', 'Starting…');
    try {
      if (!await prepare(current)) return;
      screen('live', 'Ringing…');
      await Promise.all(chat.others.map(p => signal(chat, p, { type: 'ring', call: current.id, video })));
      NoxaPush.notify(chat.id, 'call');
      current.ringing = setTimeout(() => { if (call === current && !current.connected) hangUp('leave', 'No answer.'); }, 45000);
    } catch (e) { if (call === current) stop(e.message); }
  }
  async function accept() {
    const current = call, chat = current && chatOf(current.chatId);
    if (!chat || current.joined) return;
    quiet();
    screen('live', 'Connecting…');
    try {
      if (!await prepare(current)) return;
      current.joined = true; clearTimeout(current.ringing);
      await tellAll(chat, { type: 'join', call: current.id });
      current.ringing = setTimeout(() => { if (call === current && !current.connected) hangUp('leave', 'Could not connect.'); }, 45000);
    } catch (e) { if (call === current) hangUp('decline', e.message); }
  }
  function peer(current, chat, person) {
    const pc = new RTCPeerConnection({ iceServers: ice.iceServers });
    current.peers.set(person.id, pc);
    current.stream.getTracks().forEach(t => pc.addTrack(t, current.stream));
    pc.ontrack = e => { if (call === current) tile(person.id, e.streams[0], person.display_name, false); };
    pc.onconnectionstatechange = () => {
      if (call !== current) return;
      if (pc.connectionState === 'connected') { current.connected = true; clearTimeout(current.ringing); screen('live', 'Connected · encrypted'); }
      if (pc.connectionState === 'failed') drop(current, person.id, ice.relay ? 'The connection was lost.' : 'Could not connect. On mobile data, calls need the relay set up (see README).');
    };
    return pc;
  }
  function drop(current, id, message) {
    current.peers.get(id)?.close(); current.peers.delete(id); $(`v-${id}`)?.remove();
    if (!current.peers.size) hangUp('leave', message);
  }
  // Wait until this device knows its network routes, then send them all at once.
  const gathered = pc => new Promise(done => {
    if (pc.iceGatheringState === 'complete') return done();
    pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') done(); });
    setTimeout(done, 4000);
  });
  async function describe(current, chat, person, pc, type) {
    await pc.setLocalDescription(type === 'offer' ? await pc.createOffer() : await pc.createAnswer());
    await gathered(pc);
    if (call === current) await signal(chat, person, { type, call: current.id, sdp: pc.localDescription.sdp });
  }
  const offer = (current, chat, person) => current.peers.has(person.id) ? null : describe(current, chat, person, peer(current, chat, person), 'offer');

  async function handle(row) {
    const chat = chatOf(row.conversation_id), person = chat?.others.find(p => p.id === row.sender_id);
    if (!person) return false; // chat list not loaded yet: try again shortly
    const data = JSON.parse(await NoxaCrypto.open(await pairKey(person, `signal|${chat.id}`), row.ciphertext, row.iv, `${chat.id}|${person.id}|${me.id}`));
    const current = call, same = current && current.id === data.call && current.chatId === chat.id;
    if (data.type === 'ring') {
      if (chat.blocked) return true;
      if (current) { if (!same) await signal(chat, person, { type: 'decline', call: data.call }); return true; }
      call = { id: data.call, chatId: chat.id, video: !!data.video, peers: new Map(), joined: false, from: person.id };
      screen('incoming', `${chat.is_group ? person.display_name + ': ' : ''}Incoming ${data.video ? 'video' : 'voice'} call`);
      ring();
      const incoming = call;
      incoming.ringing = setTimeout(() => { if (call === incoming && !incoming.joined) stop('Missed call.'); }, 45000);
      return true;
    }
    if (!same) return true;
    if (!current.joined) { if (data.type === 'leave' && current.from === person.id) stop('Missed call.'); return true; }
    if (data.type === 'decline') { if (!chat.is_group) stop('Call declined.'); }
    else if (data.type === 'leave') { if (current.peers.has(person.id)) drop(current, person.id, 'Call ended.'); else if (!chat.is_group) stop('Call ended.'); }
    else if (!current.stream) return false;
    else if (data.type === 'join') { if (me.id < person.id) await offer(current, chat, person); else await signal(chat, person, { type: 'here', call: current.id }); }
    else if (data.type === 'here') { if (me.id < person.id) await offer(current, chat, person); }
    else if (data.type === 'offer' && !current.peers.has(person.id)) {
      const pc = peer(current, chat, person);
      await pc.setRemoteDescription({ type: 'offer', sdp: data.sdp });
      await describe(current, chat, person, pc, 'answer');
    } else if (data.type === 'answer') await current.peers.get(person.id)?.setRemoteDescription({ type: 'answer', sdp: data.sdp });
    return true;
  }
  async function watch(mine) {
    try {
      if (me && (!document.hidden || call)) {
        const rows = await api(`/rest/v1/signals?select=*&recipient_id=eq.${me.id}&order=created_at.asc`);
        const done = [];
        for (const row of rows) {
          if (mine !== generation) return;
          try { if (await handle(row)) done.push(row.id); else fetchedAll = 0; }
          catch { done.push(row.id); }
        }
        if (done.length) await api(`/rest/v1/signals?id=in.(${done.join()})`, { method: 'DELETE' });
      }
    } catch {}
    if (mine === generation) timer = setTimeout(() => watch(mine), call ? 1000 : 2500);
  }
  function start() { if (watching) return; watching = true; watch(++generation); }

  $('voiceBtn').onclick = () => begin(false);
  $('videoBtn').onclick = () => begin(true);
  $('acceptCall').onclick = accept;
  $('declineCall').onclick = () => hangUp('decline');
  $('flipCall').onclick = flip;
  $('endCall').onclick = () => hangUp();
  $('muteCall').onclick = () => { const t = call?.stream?.getAudioTracks()[0]; if (t) { t.enabled = !t.enabled; $('muteCall').textContent = t.enabled ? 'Mute' : 'Unmute'; } };
  $('cameraCall').onclick = () => { const t = call?.stream?.getVideoTracks()[0]; if (t) { t.enabled = !t.enabled; $('cameraCall').textContent = t.enabled ? 'Camera off' : 'Camera on'; } };
  return { start, stop() { hangUp(); generation++; watching = false; clearTimeout(timer); } };
})();
