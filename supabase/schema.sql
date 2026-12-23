-- NOXA database. Messages are stored only as ciphertext, encrypted on the sender's device.
create extension if not exists pg_cron;

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  handle text not null unique check (handle ~ '^[a-z0-9_]{3,24}$'),
  display_name text not null check (char_length(display_name) between 1 and 40),
  public_key text not null check (char_length(public_key) < 200),
  created_at timestamptz not null default now()
);
-- Private key, locked with a key made from the password. The server never gets that key.
create table public.key_backups (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  wrapped_key text not null check (char_length(wrapped_key) < 1000),
  iv text not null
);
create table public.conversations (
  id uuid primary key default gen_random_uuid(),
  user_a uuid not null references public.profiles(id) on delete cascade,
  user_b uuid not null references public.profiles(id) on delete cascade,
  timer_seconds int not null default 0 check (timer_seconds in (0, 3600, 86400, 604800)),
  created_at timestamptz not null default now(),
  unique (user_a, user_b),
  check (user_a < user_b)
);
create table public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  ciphertext text not null check (char_length(ciphertext) <= 24000),
  iv text not null check (char_length(iv) <= 32),
  created_at timestamptz not null default now(),
  expires_at timestamptz
);
create index messages_conversation_created_idx on public.messages (conversation_id, created_at);
create index conversations_user_b_idx on public.conversations (user_b);
create table public.blocks (
  blocker uuid not null references public.profiles(id) on delete cascade,
  blocked uuid not null references public.profiles(id) on delete cascade,
  primary key (blocker, blocked)
);
-- Used only by the sign-up function to slow down mass account creation.
create table public.signup_log (at timestamptz not null default now());

alter table public.profiles enable row level security;
alter table public.key_backups enable row level security;
alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.blocks enable row level security;
alter table public.signup_log enable row level security;

-- Start from nothing, then allow only what the app needs.
revoke all on public.profiles, public.key_backups, public.conversations, public.messages, public.blocks, public.signup_log from anon, authenticated;
grant select on public.profiles, public.key_backups, public.conversations, public.messages, public.blocks to authenticated;
grant insert (conversation_id, sender_id, ciphertext, iv) on public.messages to authenticated;
grant delete on public.messages, public.blocks to authenticated;
grant insert on public.blocks to authenticated;
grant update (timer_seconds) on public.conversations to authenticated;

create policy "see self and contacts" on public.profiles for select to authenticated using (
  id = (select auth.uid()) or exists (select 1 from public.conversations c
    where (c.user_a = (select auth.uid()) and c.user_b = profiles.id) or (c.user_b = (select auth.uid()) and c.user_a = profiles.id)));
create policy "own key backup" on public.key_backups for select to authenticated using (user_id = (select auth.uid()));
create policy "own conversations" on public.conversations for select to authenticated using ((select auth.uid()) in (user_a, user_b));
create policy "change timer" on public.conversations for update to authenticated
  using ((select auth.uid()) in (user_a, user_b)) with check ((select auth.uid()) in (user_a, user_b));
create policy "read own chats" on public.messages for select to authenticated using (
  (expires_at is null or expires_at > now()) and exists (select 1 from public.conversations c
    where c.id = conversation_id and (select auth.uid()) in (c.user_a, c.user_b)));
create policy "send in own chats" on public.messages for insert to authenticated with check (
  sender_id = (select auth.uid()) and exists (select 1 from public.conversations c
    where c.id = conversation_id and (select auth.uid()) in (c.user_a, c.user_b)));
create policy "delete own messages" on public.messages for delete to authenticated using (sender_id = (select auth.uid()));
create policy "see own blocks" on public.blocks for select to authenticated using (blocker = (select auth.uid()));
create policy "add own blocks" on public.blocks for insert to authenticated with check (blocker = (select auth.uid()));
create policy "remove own blocks" on public.blocks for delete to authenticated using (blocker = (select auth.uid()));

-- The server, not the app, sets the expiry time and enforces blocking.
create or replace function public.prepare_message() returns trigger
language plpgsql security definer set search_path = '' as $$
declare c public.conversations;
begin
  select * into c from public.conversations where id = new.conversation_id;
  if exists (select 1 from public.blocks b where (b.blocker = c.user_a and b.blocked = c.user_b) or (b.blocker = c.user_b and b.blocked = c.user_a)) then
    raise exception 'blocked';
  end if;
  new.created_at := now();
  new.expires_at := case when c.timer_seconds > 0 then now() + make_interval(secs => c.timer_seconds) end;
  return new;
end $$;
revoke execute on function public.prepare_message() from public, anon, authenticated;
create trigger prepare_message before insert on public.messages for each row execute function public.prepare_message();

-- Find someone by exact username and open a one-to-one chat with them.
create or replace function public.start_chat(other_handle text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); other uuid; chat uuid;
begin
  if me is null then raise exception 'not signed in'; end if;
  select id into other from public.profiles where handle = lower(other_handle);
  if other is null or other = me then raise exception 'user not found'; end if;
  insert into public.conversations (user_a, user_b) values (least(me, other), greatest(me, other)) on conflict (user_a, user_b) do nothing;
  select id into chat from public.conversations where user_a = least(me, other) and user_b = greatest(me, other);
  return chat;
end $$;
revoke execute on function public.start_chat(text) from public, anon;
grant execute on function public.start_chat(text) to authenticated;

create or replace function public.delete_account() returns void
language sql security definer set search_path = '' as $$ delete from auth.users where id = auth.uid(); $$;
revoke execute on function public.delete_account() from public, anon;
grant execute on function public.delete_account() to authenticated;

-- Erase expired messages every 5 minutes.
select cron.schedule('noxa-expire', '*/5 * * * *', $$delete from public.messages where expires_at < now()$$);
