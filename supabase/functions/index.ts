// Sends "new message / incoming call" alerts, hands out call relay details, and removes old files.
import { createClient } from 'jsr:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

async function vapid() {
  const read = async () => (await db.from('app_secrets').select('value').eq('name', 'vapid').maybeSingle()).data?.value;
  let v = await read();
  if (!v) { await db.from('app_secrets').insert({ name: 'vapid', value: JSON.stringify(webpush.generateVAPIDKeys()) }); v = await read(); }
  return JSON.parse(v!);
}

// The call relay key: from Edge Function secrets, or the server-only table.
async function turn() {
  const id = Deno.env.get('TURN_KEY_ID'), token = Deno.env.get('TURN_KEY_TOKEN');
  if (id && token) return { id, token };
  const v = (await db.from('app_secrets').select('value').eq('name', 'turn').maybeSingle()).data?.value;
  return v ? JSON.parse(v) : null;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const { data: { user } } = await db.auth.getUser((req.headers.get('authorization') ?? '').replace('Bearer ', ''));
  if (!user) return reply(401, { error: 'Please sign in.' });
  const b = await req.json().catch(() => ({}));

  if (b.action === 'key') return reply(200, { publicKey: (await vapid()).publicKey });

  if (b.action === 'ice') {
    const key = await turn();
    const iceServers: unknown[] = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
    if (key) {
      const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${key.id}/credentials/generate-ice-servers`, {
        method: 'POST', headers: { Authorization: `Bearer ${key.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ ttl: 7200 }) });
      if (r.ok) iceServers.push(...[(await r.json()).iceServers].flat());
    }
    return reply(200, { iceServers, relay: iceServers.length > 1 });
  }

  if (b.action === 'notify') {
    const { data: members } = await db.from('members').select('user_id').eq('conversation_id', String(b.conversation_id));
    if (!members?.some((m) => m.user_id === user.id)) return reply(403, { error: 'Not allowed' });
    const { data: blocks } = await db.from('blocks').select('blocker').eq('blocked', user.id);
    const others = members.map((m) => m.user_id).filter((id) => id !== user.id && !blocks?.some((x) => x.blocker === id));
    const { data: subs } = await db.from('push_subscriptions').select('*').in('user_id', others);
    if (subs?.length) {
      const k = await vapid();
      webpush.setVapidDetails('mailto:admin@noxa.invalid', k.publicKey, k.privateKey);
      const call = b.kind === 'call';
      // No names or message text: Google/Apple only learn that something arrived.
      const payload = JSON.stringify({ body: call ? 'Incoming call. Open NOXA now.' : 'New message', tag: call ? 'call' : 'message' });
      await Promise.all(subs.map((s) => webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: call ? 45 : 86400, urgency: 'high' })
        .catch(async (e) => { if (e.statusCode === 404 || e.statusCode === 410) await db.from('push_subscriptions').delete().eq('endpoint', s.endpoint); })));
    }
    const { data: old } = await db.rpc('orphan_media');
    if (old?.length) await db.storage.from('media').remove(old);
    return reply(200, { ok: true });
  }
  return reply(400, { error: 'Bad request' });
});
