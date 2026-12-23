-- Upgrade 2: groups, encrypted photos and videos, calls, notifications.
alter table public.conversations alter column user_a drop not null, alter column user_b drop not null,
  add column is_group boolean not null default false, add column name text check (char_length(name) <= 40);
create table public.members (
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  wrapped_key text, wrap_iv text, wrapped_by uuid,
  primary key (conversation_id, user_id)
);
create index members_user_idx on public.members (user_id);
alter table public.messages add column media_path text;
create table public.signals (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  recipient_id uuid not null references public.profiles(id) on delete cascade,
  ciphertext text not null check (char_length(ciphertext) <= 60000),
  iv text not null check (char_length(iv) <= 32),
  created_at timestamptz not null default now()
);
create index signals_recipient_idx on public.signals (recipient_id, created_at);
create table public.push_subscriptions (
  endpoint text primary key check (char_length(endpoint) < 1000),
  user_id uuid not null references public.profiles(id) on delete cascade,
  p256dh text not null, auth text not null
);
create table public.app_secrets (name text primary key, value text not null); -- server only
alter table public.members enable row level security;
alter table public.signals enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.app_secrets enable row level security;
revoke all on public.members, public.signals, public.push_subscriptions, public.app_secrets from anon, authenticated;
grant select on public.members, public.signals to authenticated;
grant insert (conversation_id, sender_id, recipient_id, ciphertext, iv) on public.signals to authenticated;
grant delete on public.signals to authenticated;
grant insert (media_path) on public.messages to authenticated;

create function public.is_member(chat uuid) returns boolean language sql stable security definer set search_path = '' as
$$ select exists (select 1 from public.members where conversation_id = chat and user_id = auth.uid()) $$;
create function public.shares_chat(other uuid) returns boolean language sql stable security definer set search_path = '' as
$$ select exists (select 1 from public.members a join public.members b using (conversation_id) where a.user_id = auth.uid() and b.user_id = other) $$;
revoke execute on function public.is_member(uuid), public.shares_chat(uuid) from public, anon;
grant execute on function public.is_member(uuid), public.shares_chat(uuid) to authenticated;

drop policy "see self and contacts" on public.profiles;
create policy "see self and contacts" on public.profiles for select to authenticated using (id = (select auth.uid()) or public.shares_chat(id));
drop policy "own conversations" on public.conversations;
create policy "own conversations" on public.conversations for select to authenticated using (public.is_member(id));
drop policy "change timer" on public.conversations;
create policy "change timer" on public.conversations for update to authenticated using (public.is_member(id)) with check (public.is_member(id));
drop policy "read own chats" on public.messages;
create policy "read own chats" on public.messages for select to authenticated using ((expires_at is null or expires_at > now()) and public.is_member(conversation_id));
drop policy "send in own chats" on public.messages;
create policy "send in own chats" on public.messages for insert to authenticated with check (
  sender_id = (select auth.uid()) and public.is_member(conversation_id)
  and (media_path is null or media_path like conversation_id::text || '/%'));
create policy "see members" on public.members for select to authenticated using (public.is_member(conversation_id));

create function public.is_blocked(chat uuid) returns boolean language sql stable security definer set search_path = '' as
$$ select exists (select 1 from public.conversations c join public.blocks b
   on (b.blocker = c.user_a and b.blocked = c.user_b) or (b.blocker = c.user_b and b.blocked = c.user_a) where c.id = chat) $$;
revoke execute on function public.is_blocked(uuid) from public, anon;
grant execute on function public.is_blocked(uuid) to authenticated;

create policy "send signals" on public.signals for insert to authenticated with check (
  sender_id = (select auth.uid()) and public.is_member(conversation_id) and not public.is_blocked(conversation_id)
  and exists (select 1 from public.members m where m.conversation_id = signals.conversation_id and m.user_id = recipient_id));
create policy "read my signals" on public.signals for select to authenticated using (recipient_id = (select auth.uid()) and created_at > now() - interval '60 seconds');
create policy "clear my signals" on public.signals for delete to authenticated using (recipient_id = (select auth.uid()));

create or replace function public.start_chat(other_handle text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); other uuid; chat uuid;
begin
  if me is null then raise exception 'not signed in'; end if;
  select id into other from public.profiles where handle = lower(other_handle);
  if other is null or other = me then raise exception 'user not found'; end if;
  insert into public.conversations (user_a, user_b) values (least(me, other), greatest(me, other)) on conflict (user_a, user_b) do nothing;
  select id into chat from public.conversations where user_a = least(me, other) and user_b = greatest(me, other);
  insert into public.members (conversation_id, user_id) values (chat, me), (chat, other) on conflict do nothing;
  return chat;
end $$;

-- member_keys: [{"user_id","wrapped_key","iv"}] including the creator. Only existing contacts; up to 4 people.
create function public.create_group(chat uuid, group_name text, member_keys jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); m record; n int;
begin
  if me is null then raise exception 'not signed in'; end if;
  select count(distinct e->>'user_id') into n from jsonb_array_elements(member_keys) e;
  if n < 3 or n > 4 or n <> jsonb_array_length(member_keys) or char_length(trim(group_name)) not between 1 and 40 then raise exception 'bad group'; end if;
  if not exists (select 1 from jsonb_array_elements(member_keys) e where (e->>'user_id')::uuid = me) then raise exception 'bad group'; end if;
  insert into public.conversations (id, is_group, name) values (chat, true, trim(group_name));
  for m in select (e->>'user_id')::uuid id, e->>'wrapped_key' k, e->>'iv' iv from jsonb_array_elements(member_keys) e loop
    if m.id <> me and (not public.shares_chat(m.id) or exists (select 1 from public.blocks b where (b.blocker = m.id and b.blocked = me) or (b.blocker = me and b.blocked = m.id)))
      then raise exception 'you can only add your contacts'; end if;
  end loop;
  insert into public.members (conversation_id, user_id, wrapped_key, wrap_iv, wrapped_by)
    select chat, (e->>'user_id')::uuid, e->>'wrapped_key', e->>'iv', me from jsonb_array_elements(member_keys) e;
  return chat;
end $$;
create function public.leave_group(chat uuid) returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from public.members m using public.conversations c where m.conversation_id = chat and c.id = chat and c.is_group and m.user_id = auth.uid();
  delete from public.conversations c where c.id = chat and c.is_group and not exists (select 1 from public.members m where m.conversation_id = chat);
end $$;
create function public.save_push(sub_endpoint text, sub_p256dh text, sub_auth text) returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or sub_endpoint !~ '^https://([a-z0-9-]+\.)*(fcm\.googleapis\.com|push\.services\.mozilla\.com|web\.push\.apple\.com|notify\.windows\.com)/' then raise exception 'unsupported'; end if;
  insert into public.push_subscriptions values (sub_endpoint, auth.uid(), sub_p256dh, sub_auth)
    on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth;
end $$;
create function public.remove_push(sub_endpoint text) returns void language sql security definer set search_path = '' as
$$ delete from public.push_subscriptions where endpoint = sub_endpoint and user_id = auth.uid() $$;
revoke execute on function public.create_group(uuid, text, jsonb), public.leave_group(uuid), public.save_push(text, text, text), public.remove_push(text) from public, anon;
grant execute on function public.create_group(uuid, text, jsonb), public.leave_group(uuid), public.save_push(text, text, text), public.remove_push(text) to authenticated;

-- Encrypted photos and videos.
insert into storage.buckets (id, name, public, file_size_limit) values ('media', 'media', false, 21000000);
create function public.can_upload(path text) returns boolean language sql stable security definer set search_path = '' as
$$ select exists (select 1 from public.members where user_id = auth.uid() and path like conversation_id::text || '/%') $$;
revoke execute on function public.can_upload(text) from public, anon;
grant execute on function public.can_upload(text) to authenticated;
create policy "noxa upload" on storage.objects for insert to authenticated with check (bucket_id = 'media' and public.can_upload(name));
create policy "noxa download" on storage.objects for select to authenticated using (bucket_id = 'media' and exists (select 1 from public.messages m where m.media_path = objects.name));
-- Files whose message has gone (expired or account deleted). The push function removes them.
create function public.orphan_media() returns setof text language sql security definer set search_path = '' as
$$ select o.name from storage.objects o where o.bucket_id = 'media' and o.created_at < now() - interval '15 minutes'
   and not exists (select 1 from public.messages m where m.media_path = o.name and (m.expires_at is null or m.expires_at > now())) limit 50 $$;
revoke execute on function public.orphan_media() from public, anon, authenticated;
grant execute on function public.orphan_media() to service_role;

select cron.schedule('noxa-clean-calls', '*/10 * * * *', $$delete from public.signals where created_at < now() - interval '2 minutes'$$);
