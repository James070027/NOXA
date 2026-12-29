// Owner dashboard. The server only returns numbers, and only to the owner account.
// The sign-in is kept in memory, so closing the page signs you out.
let token = null;
function toast(text) { const t = $('toast'); t.textContent = text; t.classList.add('show'); clearTimeout(toast.timer); toast.timer = setTimeout(() => t.classList.remove('show'), 3500); }
async function call(path, body) {
  const cfg = window.NOXA_CONFIG;
  const res = await fetch(cfg.supabaseUrl + path, { method: 'POST', headers: { apikey: cfg.supabaseKey, 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(res.status === 401 ? 'Please reload and sign in again.' : data?.msg || data?.message || 'Something went wrong.');
  return data;
}
async function load() {
  const s = await call('/rest/v1/rpc/admin_stats', {});
  $('loginForm').hidden = true;
  $('claimForm').hidden = !!s;
  $('stats').hidden = !s;
  if (s) for (const [key, value] of Object.entries(s)) $(key).textContent = value;
  if (s) await reports();
}
async function reports() {
  const list = await call('/rest/v1/rpc/admin_reports', {}) || [];
  const node = (tag, text) => { const n = document.createElement(tag); n.textContent = text; return n; };
  $('reports').replaceChildren(node('h3', list.length ? 'Reported channels' : 'No reported channels'), ...list.map(c => {
    const box = node('div', ''), remove = node('button', 'Remove channel');
    box.className = 'report';
    remove.className = 'primary';
    remove.onclick = async () => {
      if (!confirm(`Remove "${c.name}" and all its posts for good?`)) return;
      try { await call('/rest/v1/rpc/admin_remove_channel', { ch: c.id }); await reports(); } catch (err) { toast(err.message); }
    };
    box.append(node('b', `${c.name} · @${c.owner} · ${c.reports} report(s)`), node('p', c.about), ...(c.posts || []).map(p => node('p', `“${p}”`)), remove);
    return box;
  }));
  const people = await call('/rest/v1/rpc/admin_user_reports', {}) || [];
  $('reports').append(node('h3', people.length ? 'Reported people' : 'No reported people'), ...people.map(p => {
    const box = node('div', '');
    box.className = 'report';
    const act = (label, remove, question) => {
      const b = node('button', label); b.className = 'primary';
      b.onclick = async () => {
        if (!confirm(question)) return;
        try { await call('/rest/v1/rpc/admin_handle_report', { target: p.id, remove }); await reports(); } catch (err) { toast(err.message); }
      };
      return b;
    };
    box.append(node('b', `${p.name} · @${p.handle} · ${p.reports} report(s)`), ...p.reasons.map(r => node('p', `“${r}”`)),
      act('Dismiss reports', false, `Dismiss the reports about @${p.handle}?`), act('Delete this account', true, `Delete @${p.handle} and all their chats for good, and block their phone from making a new account? This cannot be undone.`));
    return box;
  }));
}
$('loginForm').onsubmit = async e => {
  e.preventDefault();
  $('loginBtn').disabled = true;
  try {
    const handle = $('handle').value.trim().toLowerCase();
    const { authSecret } = await NoxaCrypto.fromPassword(handle, $('password').value);
    token = (await call('/auth/v1/token?grant_type=password', { email: `${handle}@noxa.invalid`, password: authSecret })).access_token;
    $('password').value = '';
    await load();
  } catch (err) { toast(/invalid login/i.test(err.message) ? 'Wrong username or password.' : err.message); }
  finally { $('loginBtn').disabled = false; }
};
$('claimForm').onsubmit = async e => {
  e.preventDefault();
  try { if (await call('/rest/v1/rpc/claim_admin', { code: $('code').value })) await load(); else toast('That code is not right, or an owner already exists.'); }
  catch (err) { toast(err.message); }
};
$('refreshBtn').onclick = () => load().catch(err => toast(err.message));
