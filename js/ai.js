// NOXA AI: a separate chat. Nothing from your private chats is ever read or sent here.
const CFG = window.NOXA_CONFIG, $ = id => document.getElementById(id);
const get = k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const set = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
let session = get('noxa-session'), busy = false;
if (!session) location.replace('app.html');
const historyKey = `noxa-ai-${session?.userId}`;
let history = get(historyKey) || [];

function bubble(role, text) {
  const row = document.createElement('div'); row.className = `msg ${role === 'user' ? 'out' : 'in'}`;
  const stack = document.createElement('div'); stack.className = 'stack';
  const b = document.createElement('div'); b.className = 'bubble'; b.textContent = text;
  stack.append(b); row.append(stack); $('thread').append(row);
  $('thread').scrollTop = $('thread').scrollHeight;
  return b;
}
function draw() {
  $('thread').replaceChildren();
  if (!history.length) bubble('assistant', 'Hello! Ask me a question, or ask me to translate or write something.');
  history.forEach(m => bubble(m.role, m.content));
}
async function token() {
  session = get('noxa-session');
  if (Date.now() > session.expires - 60000) {
    const res = await fetch(`${CFG.supabaseUrl}/auth/v1/token?grant_type=refresh_token`, { method: 'POST', headers: { apikey: CFG.supabaseKey, 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: session.refresh }) });
    if (!res.ok) throw new Error('Please open your chats and sign in again.');
    const d = await res.json();
    session = { access: d.access_token, refresh: d.refresh_token, expires: Date.now() + d.expires_in * 1000, userId: d.user.id };
    set('noxa-session', session);
  }
  return session.access;
}
$('form').onsubmit = async e => {
  e.preventDefault();
  const text = $('input').value.trim();
  if (!text || busy) return;
  busy = true; $('input').value = '';
  history.push({ role: 'user', content: text }); bubble('user', text);
  const waiting = bubble('assistant', 'Thinking…');
  try {
    const res = await fetch(CFG.aiUrl, { method: 'POST', headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: history.slice(-10) }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'NOXA AI could not answer. Try again.');
    waiting.textContent = data.answer;
    history.push({ role: 'assistant', content: data.answer });
    history = history.slice(-40); set(historyKey, history);
  } catch (err) {
    history.pop(); $('input').value = text;
    waiting.textContent = err instanceof TypeError ? 'No connection. Check your internet.' : err.message;
  } finally { busy = false; }
};
$('input').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('form').requestSubmit(); } });
$('clear').onclick = () => { history = []; set(historyKey, history); draw(); };
draw();
