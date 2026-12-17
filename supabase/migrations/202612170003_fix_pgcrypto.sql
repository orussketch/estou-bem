-- Estou bem — correção pgcrypto no schema extensions (Supabase)
-- Idempotente: pode ser executada mais do que uma vez.
-- Executar depois de 202612170002_web_push.sql em instalações existentes.
-- No Supabase, pgcrypto vive em `extensions`; sem qualificação, funções com
-- search_path restrito falham com: function digest(text, unknown) does not exist.
create extension if not exists pgcrypto with schema extensions;

-- Redefine as funções de convite/push usando extensions.digest e
-- extensions.gen_random_bytes, preservando comportamento e permissões da 002.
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
