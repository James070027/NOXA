// Creates an account from a username only: no phone number, no real email.
import { createClient } from 'jsr:@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const text = (v: unknown, max: number) => typeof v === 'string' && v.length > 0 && v.length <= max;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return reply(405, { error: 'Not allowed' });
  let b: Record<string, string>;
  try { b = await req.json(); } catch { return reply(400, { error: 'Bad request' }); }
  if (!/^[a-z0-9_]{3,24}$/.test(b.handle ?? '') || !text(b.display_name, 40) || !/^[A-Za-z0-9+/=]{44}$/.test(b.auth_secret ?? '') ||
      !text(b.public_key, 199) || !text(b.wrapped_key, 999) || !text(b.iv, 32)) return reply(400, { error: 'Bad request' });

  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
  const hourAgo = new Date(Date.now() - 3600_000).toISOString();
  const { count } = await db.from('signup_log').select('*', { count: 'exact', head: true }).gt('at', hourAgo);
  if ((count ?? 0) >= 30) return reply(429, { error: 'Too many new accounts right now. Try again in an hour.' });
  await db.from('signup_log').insert({});

  const { data, error } = await db.auth.admin.createUser({ email: `${b.handle}@noxa.invalid`, password: b.auth_secret, email_confirm: true });
  if (error) return reply(409, { error: /already/i.test(error.message) ? 'That username is taken.' : 'Could not create the account.' });
  const id = data.user.id;
  const p = await db.from('profiles').insert({ id, handle: b.handle, display_name: b.display_name, public_key: b.public_key });
  const k = p.error ? p : await db.from('key_backups').insert({ user_id: id, wrapped_key: b.wrapped_key, iv: b.iv });
  if (p.error || k.error) { await db.auth.admin.deleteUser(id); return reply(500, { error: 'Could not create the account.' }); }
  return reply(200, { ok: true });
});
