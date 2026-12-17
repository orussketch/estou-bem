-- Estou bem — esquema inicial (Supabase/Postgres)
create extension if not exists pgcrypto with schema extensions;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default '',
  email text,
  timezone text not null default 'Europe/Lisbon',
  deadline_time time not null default '11:00',
  reminder_minutes int not null default 60 check (reminder_minutes between 0 and 720),
  grace_minutes int not null default 60 check (grace_minutes between 0 and 720),
  paused_until date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.checkins (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  local_date date not null,
  checked_at timestamptz not null default now(),
  unique(user_id, local_date)
);

create table if not exists public.contacts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  email text not null check (position('@' in email) > 1),
  priority int not null check (priority in (1,2)),
  consent_status text not null default 'pending'
    check (consent_status in ('pending','accepted','declined','revoked')),
  consent_token_hash text,
  invited_at timestamptz not null default now(),
  consented_at timestamptz,
  unique(user_id, priority),
  unique(user_id, email)
);

create table if not exists public.alert_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  contact_id uuid references public.contacts(id) on delete set null,
  local_date date not null,
  stage text not null check (stage in ('reminder','grace','contact1','contact2')),
  status text not null default 'pending' check (status in ('pending','sent','skipped','failed','dry_run')),
  detail text,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  unique(user_id, local_date, stage)
);

alter table public.profiles enable row level security;
alter table public.checkins enable row level security;
alter table public.contacts enable row level security;
alter table public.alert_events enable row level security;

drop policy if exists "own profile" on public.profiles;
create policy "own profile" on public.profiles
  for all using (auth.uid() = id) with check (auth.uid() = id);

drop policy if exists "own checkins" on public.checkins;
create policy "own checkins" on public.checkins
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "own contacts" on public.contacts;
create policy "own contacts" on public.contacts
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "read own alert events" on public.alert_events;
create policy "read own alert events" on public.alert_events
  for select using (auth.uid() = user_id);
-- Escrita em alert_events fica reservada à service_role (função do servidor).

create or replace function public.respond_contact_invite(invite_token text, accepted boolean)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  token_hash text := encode(extensions.digest(invite_token, 'sha256'), 'hex');
  changed int;
begin
  update public.contacts
     set consent_status = case when accepted then 'accepted' else 'declined' end,
         consented_at = case when accepted then now() else null end,
         consent_token_hash = null
   where consent_token_hash = token_hash
     and consent_status = 'pending';
  get diagnostics changed = row_count;
  return changed = 1;
end;
$$;

revoke all on function public.respond_contact_invite(text, boolean) from public;
grant execute on function public.respond_contact_invite(text, boolean) to anon, authenticated;

-- Mantém o email do perfil sincronizado para lembretes (sem expor a outros utilizadores).
create or replace function public.sync_profile_email()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.profiles set email = new.email where id = new.id;
  return new;
end; $$;
drop trigger if exists on_auth_user_email_sync on auth.users;
create trigger on_auth_user_email_sync
  after insert or update of email on auth.users
  for each row execute function public.sync_profile_email();
