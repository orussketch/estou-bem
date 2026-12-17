-- Estou bem — pessoas de confiança com conta própria (sem links de convite)
-- Idempotente: pode ser executada mais do que uma vez.
-- Executar depois de 202612170003_fix_pgcrypto.sql.
--
-- Fluxo novo:
--   1. O dono adiciona nome + email + ordem; o pedido fica 'pending'.
--   2. A pessoa cria conta / entra com esse email (link de email normal).
--   3. Na conta dela vê "Pedidos para seres pessoa de confiança" e aceita
--      ou recusa. Aceitar liga contacts.contact_user_id à conta dela.
--   4. As notificações são ativadas na conta dela, sem tokens temporários.
-- Contactos aceites pelo fluxo antigo são preservados (incluindo as
-- subscrições push ligadas ao contacto, usadas como fallback na escalada).

-- Conta da pessoa de confiança, quando já existe/aceitou.
alter table public.contacts
  add column if not exists contact_user_id uuid
  references auth.users(id) on delete set null;

create index if not exists contacts_contact_user_idx
  on public.contacts(contact_user_id) where contact_user_id is not null;
create index if not exists contacts_email_lower_idx
  on public.contacts(lower(trim(email)));
create index if not exists contacts_pending_email_lower_idx
  on public.contacts(lower(trim(email))) where consent_status = 'pending';

-- Pedidos antigos por link deixam de ter tokens: passam a pedidos por conta.
update public.contacts
   set consent_token_hash = null,
       push_token_hash = null,
       push_token_expires_at = null
 where consent_status = 'pending'
   and (consent_token_hash is not null
        or push_token_hash is not null
        or push_token_expires_at is not null);

-- Backfill: liga contactos cujo email já tem conta (pendentes e aceites).
update public.contacts c
   set contact_user_id = u.id
  from auth.users u
 where c.contact_user_id is null
   and c.user_id <> u.id
   and lower(trim(c.email)) = lower(trim(u.email));

-- O fluxo anónimo por link/token deixa de existir.
drop function if exists public.respond_contact_invite(text, boolean);
drop function if exists public.save_contact_push_subscription(text, text, text, text, text);

-- Proteção: pela API normal (role authenticated) o dono só cria pedidos
-- pendentes e edita nome/email/ordem. Aceitar/recusar/ligar conta só pode
-- acontecer nas RPCs abaixo (security definer) ou no servidor (service_role).
create or replace function public.guard_contact_consent()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user <> 'authenticated' then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.consent_status := 'pending';
    new.contact_user_id := null;
    new.consented_at := null;
    new.consent_token_hash := null;
    new.push_token_hash := null;
    new.push_token_expires_at := null;
    return new;
  end if;
  -- UPDATE pelo dono: consentimento e ligação à conta não são editáveis.
  new.consent_status := old.consent_status;
  new.contact_user_id := old.contact_user_id;
  new.consented_at := old.consented_at;
  new.consent_token_hash := old.consent_token_hash;
  new.push_token_hash := old.push_token_hash;
  new.push_token_expires_at := old.push_token_expires_at;
  -- Mudar o email é um pedido novo para outra pessoa: volta a pendente.
  if lower(trim(new.email)) <> lower(trim(old.email)) then
    new.consent_status := 'pending';
    new.contact_user_id := null;
    new.consented_at := null;
    new.invited_at := now();
  end if;
  return new;
end;
$$;
drop trigger if exists guard_contact_consent on public.contacts;
create trigger guard_contact_consent
  before insert or update on public.contacts
  for each row execute function public.guard_contact_consent();

-- Email normalizado da conta atual (null se não houver sessão/email).
create or replace function public.current_user_email()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select lower(trim(email)) from auth.users where id = auth.uid();
$$;
revoke all on function public.current_user_email() from public, anon, authenticated;

-- Reclama pedidos dirigidos ao email da conta atual: liga contact_user_id
-- para o dono ver "à espera que aceite" em vez de "à espera que crie conta".
-- Não aceita nada por si só; o consentimento continua a ser explícito.
create or replace function public.claim_trust_requests()
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  my_email text := public.current_user_email();
  changed int;
begin
  if uid is null or my_email is null or my_email = '' then
    return 0;
  end if;
  -- Garante perfil (para subscrições push e nome) sem expor dados.
  insert into public.profiles (id, email)
  values (uid, my_email)
  on conflict (id) do update set email = excluded.email
    where public.profiles.email is distinct from excluded.email;
  update public.contacts
     set contact_user_id = uid
   where contact_user_id is null
     and user_id <> uid
     and consent_status in ('pending', 'accepted')
     and lower(trim(email)) = my_email;
  get diagnostics changed = row_count;
  return changed;
end;
$$;
revoke all on function public.claim_trust_requests() from public, anon;
grant execute on function public.claim_trust_requests() to authenticated;

-- Pedidos para a conta atual: pendentes (aceitar/recusar) e aceites
-- (para poder deixar de ser pessoa de confiança). Nunca devolve emails:
-- só o nome de quem pede (display_name ou parte antes do @).
create or replace function public.list_trust_requests()
returns table (
  id uuid,
  requester_name text,
  consent_status text,
  requested_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  my_email text := public.current_user_email();
begin
  if uid is null or my_email is null or my_email = '' then
    return;
  end if;
  perform public.claim_trust_requests();
  return query
    select c.id,
           coalesce(
             nullif(trim(p.display_name), ''),
             nullif(split_part(coalesce(p.email, u.email, ''), '@', 1), ''),
             'Alguém'
           ) as requester_name,
           c.consent_status,
           c.invited_at as requested_at
      from public.contacts c
      left join public.profiles p on p.id = c.user_id
      left join auth.users u on u.id = c.user_id
     where c.user_id <> uid
       and c.consent_status in ('pending', 'accepted')
       and (c.contact_user_id = uid or lower(trim(c.email)) = my_email)
     order by case c.consent_status when 'pending' then 0 else 1 end,
              c.invited_at asc;
end;
$$;
revoke all on function public.list_trust_requests() from public, anon;
grant execute on function public.list_trust_requests() to authenticated;

-- Aceitar/recusar um pedido dirigido à conta atual.
create or replace function public.respond_trust_request(request_id uuid, accepted boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  my_email text := public.current_user_email();
  contact_row public.contacts%rowtype;
begin
  if uid is null or my_email is null or my_email = '' then
    return jsonb_build_object('ok', false, 'accepted', null);
  end if;
  perform public.claim_trust_requests();
  update public.contacts
     set consent_status = case when accepted then 'accepted' else 'declined' end,
         consented_at = case when accepted then now() else null end,
         contact_user_id = uid,
         consent_token_hash = null,
         push_token_hash = null,
         push_token_expires_at = null
   where id = request_id
     and consent_status = 'pending'
     and user_id <> uid
     and (contact_user_id = uid or lower(trim(email)) = my_email)
  returning * into contact_row;
  if contact_row.id is null then
    return jsonb_build_object('ok', false, 'accepted', null);
  end if;
  return jsonb_build_object('ok', true, 'accepted', accepted);
end;
$$;
revoke all on function public.respond_trust_request(uuid, boolean) from public, anon;
grant execute on function public.respond_trust_request(uuid, boolean) to authenticated;

-- Deixar de ser pessoa de confiança (ou retirar um pedido pendente).
-- Marca 'revoked' e mantém contact_user_id para o pedido não reaparecer;
-- se o dono quiser voltar a pedir, remove e adiciona de novo.
create or replace function public.remove_trust_request(request_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  my_email text := public.current_user_email();
  contact_row public.contacts%rowtype;
begin
  if uid is null or my_email is null or my_email = '' then
    return jsonb_build_object('ok', false);
  end if;
  perform public.claim_trust_requests();
  update public.contacts
     set consent_status = 'revoked',
         consented_at = null,
         contact_user_id = uid,
         consent_token_hash = null,
         push_token_hash = null,
         push_token_expires_at = null
   where id = request_id
     and consent_status in ('pending', 'accepted')
     and user_id <> uid
     and (contact_user_id = uid or lower(trim(email)) = my_email)
  returning * into contact_row;
  if contact_row.id is null then
    return jsonb_build_object('ok', false);
  end if;
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.remove_trust_request(uuid) from public, anon;
grant execute on function public.remove_trust_request(uuid) to authenticated;
