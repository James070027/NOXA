// Phone and computer notifications. Alerts never contain names or message text.
const NoxaPush = (() => {
  const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const current = async () => supported() ? (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription() : null;
  const fn = body => api('/functions/v1/push', { method: 'POST', body });
  const save = sub => { const j = sub.toJSON(); return api('/rest/v1/rpc/save_push', { method: 'POST', body: { sub_endpoint: j.endpoint, sub_p256dh: j.keys.p256dh, sub_auth: j.keys.auth } }); };
  function show(on) { $('pushBtn').textContent = on ? 'Turn off' : 'Turn on'; }
  async function sync() {
    try { const sub = await current(); show(!!sub); if (sub) await save(sub); } catch {}
  }
  async function enable() {
    if (!supported()) return toast('On iPhone, first use Share → Add to Home Screen, then open NOXA from there.');
    if (await Notification.requestPermission() !== 'granted') return toast('Notifications are blocked in your browser settings.');
    const { publicKey } = await fn({ action: 'key' });
    const bytes = Uint8Array.from(atob(publicKey.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
    await navigator.serviceWorker.register('sw.js');
    const reg = await navigator.serviceWorker.ready;
    await save(await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes }));
    show(true); toast('Notifications are on.');
  }
  async function disable() {
    const sub = await current(); show(false);
    if (!sub) return;
    await api('/rest/v1/rpc/remove_push', { method: 'POST', body: { sub_endpoint: sub.endpoint } }).catch(() => {});
    await sub.unsubscribe();
  }
  $('pushBtn').onclick = async () => { try { await (await current() ? disable() : enable()); } catch (e) { toast(e.message); } };
  return { sync, disable, notify: (id, kind) => { fn({ action: 'notify', conversation_id: id, kind }).catch(() => {}); } };
})();
