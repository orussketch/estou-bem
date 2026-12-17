-- Estou bem — alertas Web Push (notificações no telemóvel)
-- Idempotente: pode ser executada mais do que uma vez sem duplicar objetos.
-- Executar depois de 202612170001_estou_bem.sql.
create extension if not exists pgcrypto with schema extensions;

-- Token temporário para a pessoa de confiança ativar notificações logo após
-- aceitar o convite. Guardamos só o hash e uma expiração curta; o token é
-- consumido (apagado) quando a subscrição é guardada.
alter table public.contacts add column if not exists push_token_hash text;
alter table public.contacts add column if not exists push_token_expires_at timestamptz;

-- Segredos do servidor (ex.: par de chaves VAPID gerado automaticamente).
-- Sem políticas RLS: só a service_role (funções Netlify) acede.
create table if not exists public.server_secrets (
  key text primary key check (char_length(key) between 1 and 80),
  value jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Subscrições push de um utilizador (lembretes) ou de um contacto aceite.
create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles(id) on delete cascade,
  contact_id uuid references public.contacts(id) on delete cascade,
  endpoint text not null unique
    check (char_length(endpoint) between 12 and 2048 and endpoint like 'https://%'),
  p256dh text not null check (char_length(p256dh) between 80 and 120),
  auth text not null check (char_length(auth) between 16 and 100),
  user_agent text check (user_agent is null or char_length(user_agent) <= 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_success_at timestamptz,
  check ((user_id is null) <> (contact_id is null))
);
create index if not exists push_subscriptions_user_idx
  on public.push_subscriptions(user_id) where user_id is not null;
create index if not exists push_subscriptions_contact_idx
  on public.push_subscriptions(contact_id) where contact_id is not null;

alter table public.server_secrets enable row level security;
alter table public.push_subscriptions enable row level security;
-- Sem políticas para anon/authenticated: acesso direto negado.
-- A service_role ignora RLS, mas precisa de privilégios de tabela explícitos.
revoke all on public.server_secrets from public, anon, authenticated;
revoke all on public.push_subscriptions from public, anon, authenticated;
grant select, insert, update, delete on public.server_secrets to service_role;
grant select, insert, update, delete on public.push_subscriptions to service_role;

-- Resposta ao convite passa a devolver JSON. Ao aceitar, gera um token push
-- de curta duração (30 minutos) para ativar notificações neste telemóvel;
-- o token de convite original continua a ser apagado e não é reutilizável.
drop function if exists public.respond_contact_invite(text, boolean);
create or replace function public.respond_contact_invite(invite_token text, accepted boolean)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  token_hash text := encode(extensions.digest(invite_token, 'sha256'), 'hex');
  push_token text;
  contact_row public.contacts%rowtype;
begin
  if accepted then
    push_token := encode(extensions.gen_random_bytes(32), 'hex');
  end if;
  update public.contacts
     set consent_status = case when accepted then 'accepted' else 'declined' end,
         consented_at = case when accepted then now() else null end,
         consent_token_hash = null,
         push_token_hash = case when accepted
           then encode(extensions.digest(push_token, 'sha256'), 'hex') else null end,
         push_token_expires_at = case when accepted
           then now() + interval '30 minutes' else null end
   where consent_token_hash = token_hash
     and consent_status = 'pending'
  returning * into contact_row;
  if contact_row.id is null then
    return jsonb_build_object('ok', false, 'accepted', null);
  end if;
  if accepted then
    return jsonb_build_object(
      'ok', true, 'accepted', true,
      'push_token', push_token,
      'push_token_expires_at', contact_row.push_token_expires_at);
  end if;
  return jsonb_build_object('ok', true, 'accepted', false);
end;
$$;
revoke all on function public.respond_contact_invite(text, boolean) from public;
grant execute on function public.respond_contact_invite(text, boolean) to anon, authenticated;

-- Guarda a subscrição do contacto e consome o token atomicamente.
-- Só a service_role pode executar (a função Netlify valida o formato antes).
create or replace function public.save_contact_push_subscription(
  push_token text, sub_endpoint text, sub_p256dh text, sub_auth text, sub_user_agent text
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  token_hash text := encode(extensions.digest(push_token, 'sha256'), 'hex');
  target_contact uuid;
begin
  update public.contacts
     set push_token_hash = null, push_token_expires_at = null
   where push_token_hash = token_hash
     and consent_status = 'accepted'
     and push_token_expires_at > now()
  returning id into target_contact;
  if target_contact is null then
    return false;
  end if;
  insert into public.push_subscriptions (contact_id, endpoint, p256dh, auth, user_agent)
  values (target_contact, sub_endpoint, sub_p256dh, sub_auth, sub_user_agent)
  on conflict (endpoint) do update
     set user_id = null,
         contact_id = excluded.contact_id,
         p256dh = excluded.p256dh,
         auth = excluded.auth,
         user_agent = excluded.user_agent,
         updated_at = now();
  return true;
end;
$$;
revoke all on function public.save_contact_push_subscription(text, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.save_contact_push_subscription(text, text, text, text, text)
  to service_role;
