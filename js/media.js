// Encrypted photos and videos.
const NoxaMedia = (() => {
  const LIMIT = 20 * 1024 * 1024;
  const TYPES = /^(image\/(jpeg|png|gif|webp)|video\/(mp4|webm|quicktime))$/;
  const urls = new Map();
  function parse(text) {
    if (text[0] !== '\u0001') return null;
    try { const f = JSON.parse(text.slice(1)); return TYPES.test(f.mime) && /^[0-9a-f-]{36}\/[0-9a-f-]{36}$/.test(f.path) ? f : null; }
    catch { return null; }
  }
  const preview = text => { const f = parse(text); return f ? (f.mime.startsWith('image/') ? '📷 Photo' : '🎬 Video') : text; };

  async function load(box, f) {
    if (!urls.has(f.path)) {
      const data = await api(`/storage/v1/object/authenticated/media/${f.path}`, { file: true });
      urls.set(f.path, URL.createObjectURL(new Blob([await NoxaCrypto.openFile(data, f.key, f.iv)], { type: f.mime })));
    }
    const isImage = f.mime.startsWith('image/');
    const node = document.createElement(isImage ? 'img' : 'video');
    node.src = urls.get(f.path);
    if (isImage) node.alt = 'Photo'; else { node.controls = true; node.playsInline = true; }
    box.replaceChildren(node);
  }
  function fill(box, text, message) {
    const f = parse(text);
    // The file named inside the message must be the one the message is attached to.
    if (!f || f.path !== message.media_path) { box.textContent = text[0] === '\u0001' ? '⚠ This file could not be verified.' : text; return; }
    const button = document.createElement('button');
    button.className = 'text-btn';
    button.textContent = f.mime.startsWith('image/') ? 'Loading photo…' : `▶ Play video (${(f.size / 1048576).toFixed(1)} MB)`;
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
  async function sendFile(file) {
    const chat = chats.find(c => c.id === activeId);
    if (!chat || !file) return;
    try {
      if (chat.blocked) throw new Error('Messages are blocked in this chat.');
      if (!/^(image|video)\//.test(file.type)) throw new Error('Choose a photo or a video.');
      toast('Encrypting and sending…');
      const blob = file.type.startsWith('image/') ? await shrink(file) : file;
      if (!TYPES.test(blob.type)) throw new Error('That file type is not supported.');
      if (blob.size > LIMIT) throw new Error('That file is over 20 MB. Choose a shorter video.');
      const sealed = await NoxaCrypto.sealFile(await blob.arrayBuffer());
      const path = `${chat.id}/${crypto.randomUUID()}`;
      await api(`/storage/v1/object/media/${path}`, { method: 'POST', raw: sealed.data, headers: { 'Content-Type': 'application/octet-stream' } });
      await post(chat, '\u0001' + JSON.stringify({ path, key: sealed.key, iv: sealed.iv, mime: blob.type, size: blob.size }), { media_path: path });
      toast('Sent.'); poll();
    } catch (e) { toast(e.message); }
  }
  $('attachBtn').onclick = () => $('fileInput').click();
  $('fileInput').onchange = e => { sendFile(e.target.files[0]); e.target.value = ''; };
  return { preview, fill, clear() { urls.forEach(u => URL.revokeObjectURL(u)); urls.clear(); } };
})();
