// Encrypted photos and videos.
const NoxaMedia = (() => {
  const LIMIT = 20 * 1024 * 1024;
  const TYPES = /^(image\/(jpeg|png|gif|webp)|video\/(mp4|webm|quicktime)|audio\/(webm|mp4|ogg)|application\/(pdf|zip|msword|vnd\.ms-excel|vnd\.ms-powerpoint|vnd\.openxmlformats-officedocument\.[a-z.]+))$/;
  const urls = new Map();
  function parse(text) {
    if (text[0] !== '\u0001') return null;
    try { const f = JSON.parse(text.slice(1)); return TYPES.test(f.mime) && /^[0-9a-f-]{36}\/[0-9a-f-]{36}$/.test(f.path) ? f : null; }
    catch { return null; }
  }
  const kind = f => f.mime.split('/')[0];
  const length = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  // A text reply is \u0002 + JSON; a file reply carries the same "r" inside its file details.
  function unwrap(text) {
    if (text[0] === '\u0002') {
      try { const m = JSON.parse(text.slice(1)); if (typeof m.t === 'string') return { reply: String(m.r), body: m.t }; } catch {}
    }
    return { reply: parse(text)?.r || null, body: text };
  }
  const preview = text => { const { body } = unwrap(text), f = parse(body), p = typeof NoxaWorld !== 'undefined' && NoxaWorld.parsePoll(body); if (p) return `📊 ${p.q}`; const ls = typeof NoxaFun !== 'undefined' && NoxaFun.parseList(body); if (ls) return `📝 ${ls.t}`; const bk = typeof NoxaG4 !== 'undefined' && NoxaG4.parseBook(body); if (bk) return `💰 ${bk.t}`; const ev = typeof NoxaPlus !== 'undefined' && NoxaPlus.parseEvent(body); if (ev) return `📅 ${ev.n}`; return f?.v ? '👁 View-once photo' : f ? { image: '📷 Photo', video: '🎬 Video', audio: '🎤 Voice message', application: `📄 ${f.n || 'Document'}` }[kind(f)] : body; };

  async function load(box, f) {
    if (!urls.has(f.path)) {
      const data = await api(`/storage/v1/object/authenticated/media/${f.path}`, { file: true });
      urls.set(f.path, URL.createObjectURL(new Blob([await NoxaCrypto.openFile(data, f.key, f.iv)], { type: f.mime })));
    }
    if (kind(f) === 'application') {
      const a = document.createElement('a');
      a.href = urls.get(f.path); a.download = String(f.n || 'document'); a.className = 'doc';
      a.textContent = `⬇ Save ${a.download}`;
      box.replaceChildren(a); return;
    }
    const node = document.createElement({ image: 'img', video: 'video', audio: 'audio' }[kind(f)]);
    node.src = urls.get(f.path);
    if (kind(f) === 'image') node.alt = 'Photo'; else { node.controls = true; node.playsInline = true; }
    box.replaceChildren(node);
    if (kind(f) === 'audio') node.play().catch(() => {});
  }
  function fill(box, text, message) {
    text = unwrap(text).body;
    const f = parse(text);
    // The file named inside the message must be the one the message is attached to.
    if (!f || f.path !== message.media_path) {
      box.textContent = text[0] === '\u0001' ? '⚠ This file could not be verified.' : text;
      const place = text.match(/^📍 My location\n(https:\/\/maps\.google\.com\/\?q=-?[\d.]+,-?[\d.]+)$/);
      if (place) {
        const a = document.createElement('a'); a.href = place[1]; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.className = 'doc'; a.textContent = '📍 Open location in Maps';
        box.replaceChildren(a);
      }
      if (/^(\p{Extended_Pictographic}\uFE0F?|\p{Regional_Indicator}{2}){1,3}$/u.test(text)) box.classList.add('sticker');
      return;
    }
    if (f.v) return NoxaSafety.drawOnce(box, f, message);
    const button = document.createElement('button');
    button.className = 'text-btn';
    button.textContent = { image: 'Loading photo…', video: `▶ Play video (${(f.size / 1048576).toFixed(1)} MB)`, audio: `▶ Voice message (${length(f.d || 0)})`, application: `📄 ${f.n || 'Document'} (${(f.size / 1048576).toFixed(1)} MB)` }[kind(f)];
    const go = () => load(box, f).catch(() => { button.textContent = 'Could not open. Tap to retry.'; });
    button.onclick = go;
    box.append(button);
    if (f.mime.startsWith('image/')) go();
  }
  // Shrinks photos (saves data) and drops hidden details such as GPS location.
  async function shrink(file) {
    if (file.type === 'image/gif') return file;
    const img = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.width * scale); canvas.height = Math.round(img.height * scale);
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return new Promise((ok, fail) => canvas.toBlob(b => b ? ok(b) : fail(new Error('Could not read that photo.')), 'image/jpeg', 0.82));
  }
  async function sendFile(file, chat = chats.find(c => c.id === activeId), seconds, reply = replyTo, once = false) {
    if (!chat || !file) return;
    try {
      if (chat.blocked) throw new Error('Messages are blocked in this chat.');
      if (!TYPES.test(file.type) && !/^(image|video|audio)\//.test(file.type)) throw new Error('Send a photo, video, PDF or Office document.');
      toast('Encrypting and sending…');
      const blob = file.type.startsWith('image/') ? await shrink(file) : file;
      if (!TYPES.test(blob.type)) throw new Error('That file type is not supported.');
      if (blob.size > LIMIT) throw new Error('That file is over 20 MB. Choose a shorter video.');
      const sealed = await NoxaCrypto.sealFile(await blob.arrayBuffer());
      const path = `${chat.id}/${crypto.randomUUID()}`;
      await api(`/storage/v1/object/media/${path}`, { method: 'POST', raw: sealed.data, headers: { 'Content-Type': 'application/octet-stream' } });
      await post(chat, '\u0001' + JSON.stringify({ path, key: sealed.key, iv: sealed.iv, mime: blob.type, size: blob.size, ...(blob.type.startsWith('application/') && { n: String(file.name || 'document').slice(0, 120) }), ...(seconds && { d: seconds }), ...(reply && { r: reply }), ...(once && { v: 1 }) }), { media_path: path, ...(once && { view_once: true }) });
      if (replyTo === reply) setReply(null);
      toast('Sent.'); poll();
    } catch (e) { toast(e.message); }
  }
  // ---------- Voice messages ----------
  let rec = null;
  function stopRecording(send) {
    if (!rec) return;
    rec.send = send;
    if (rec.recorder.state !== 'inactive') rec.recorder.stop();
  }
  async function record() {
    const chat = chats.find(c => c.id === activeId);
    if (!chat || rec || record.asking) return;
    if (chat.blocked) return toast('Messages are blocked in this chat.');
    if (!window.MediaRecorder || !navigator.mediaDevices) return toast('This browser cannot record voice messages.');
    record.asking = true;
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
    catch { return toast('Allow the microphone to record.'); }
    finally { record.asking = false; }
    const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find(t => MediaRecorder.isTypeSupported(t));
    const recorder = new MediaRecorder(stream, { ...(type && { mimeType: type }), audioBitsPerSecond: 24000 });
    const parts = [], started = Date.now();
    rec = { recorder, send: false, chatId: chat.id };
    rec.timer = setInterval(() => {
      const s = (Date.now() - started) / 1000;
      $('recordTime').textContent = length(s);
      if (activeId !== rec.chatId) stopRecording(false); else if (s >= 300) stopRecording(true);
    }, 250);
    recorder.ondataavailable = e => parts.push(e.data);
    recorder.onstop = () => {
      const { send, timer } = rec; clearInterval(timer); rec = null;
      stream.getTracks().forEach(t => t.stop());
      $('recordBar').hidden = true; $('composer').hidden = !activeId;
      const seconds = Math.max(1, Math.round((Date.now() - started) / 1000));
      if (send) sendFile(new Blob(parts, { type: recorder.mimeType.split(';')[0] }), chat, seconds);
    };
    recorder.start();
    $('recordTime').textContent = '0:00'; $('recordBar').hidden = false; $('composer').hidden = true;
  }
  $('micBtn').onclick = record;
  $('recordCancel').onclick = () => stopRecording(false);
  $('recordSend').onclick = () => stopRecording(true);
  $('attachBtn').onclick = () => $('fileInput').click();
  $('fileInput').onchange = e => { sendFile(e.target.files[0]); e.target.value = ''; };
  return { preview, fill, unwrap, parse, sendFile, recording: () => !!rec, clear() { stopRecording(false); urls.forEach(u => URL.revokeObjectURL(u)); urls.clear(); } };
})();
