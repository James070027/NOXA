-- Upgrade 3: owner dashboard (counts only).
create table public.admins (user_id uuid primary key references public.profiles(id) on delete cascade);
alter table public.admins enable row level security;
revoke all on public.admins from anon, authenticated;
create function public.claim_admin(code text) returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not exists (select 1 from public.app_secrets where name = 'admin_code' and value = upper(trim(code))) then return false; end if;
  insert into public.admins values (auth.uid()) on conflict do nothing;
  delete from public.app_secrets where name = 'admin_code';
  return true;
end $$;
create function public.admin_stats() returns json language plpgsql stable security definer set search_path = '' as $$
declare today timestamptz := date_trunc('day', now() at time zone 'Africa/Kampala') at time zone 'Africa/Kampala';
begin
  if not exists (select 1 from public.admins where user_id = auth.uid()) then return null; end if;
  return json_build_object(
    'users', (select count(*) from public.profiles),
    'today', (select count(*) from public.profiles where created_at >= today),
    'week', (select count(*) from public.profiles where created_at >= today - interval '6 days'),
    'groups', (select count(*) from public.conversations where is_group),
    'messages', (select count(*) from public.messages where expires_at is null or expires_at > now()));
end $$;
revoke execute on function public.claim_admin(text), public.admin_stats() from public, anon;
grant execute on function public.claim_admin(text), public.admin_stats() to authenticated;
-- On a new project, make your own owner code:
-- insert into public.app_secrets values ('admin_code', upper(encode(extensions.gen_random_bytes(8),'hex'))) returning value;
