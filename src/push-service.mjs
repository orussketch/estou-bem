// Serviço Web Push do servidor: chaves VAPID auto-geradas e envio para
// subscrições guardadas no Supabase. Só deve correr em funções do servidor
// (Netlify), com a service_role; nunca no browser.
import { generateVapidKeys, sendWebPush } from './web-push.mjs';

export function createSupabaseAdmin(env, fetchImpl = fetch) {
  return async function sb(path, options = {}) {
    const res = await fetchImpl(`${env.SUPABASE_URL.replace(/\/$/, '')}${path}`, {
      ...options,
      headers: {
        apikey: env.SUPABASE_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
        'Content-Type': 'application/json',
        ...(options.headers || {})
      }
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (!res.ok) {
      const error = new Error(`Supabase ${res.status}: ${JSON.stringify(data).slice(0, 300)}`);
      error.status = res.status;
      throw error;
    }
    return data;
  };
}

export function vapidSubject(env) {
  if (env.VAPID_SUBJECT) return env.VAPID_SUBJECT;
  if (env.ALERT_FROM_EMAIL) return `mailto:${env.ALERT_FROM_EMAIL}`;
  if (env.APP_URL && env.APP_URL.startsWith('https://')) return env.APP_URL;
  return 'https://estou-bem.netlify.app';
}

// Obtém o par VAPID guardado ou gera e guarda um novo na primeira utilização.
// Em corrida entre duas primeiras chamadas, o insert ignora duplicados e
// relê sempre o valor que ficou guardado, para todos usarem a mesma chave.
export async function getOrCreateVapidKeys(sb) {
  const existing = await sb('/rest/v1/server_secrets?key=eq.vapid&select=value');
  if (existing.length && existing[0].value?.publicKey && existing[0].value?.privateKey) {
    return existing[0].value;
  }
  const generated = { ...generateVapidKeys(), createdAt: new Date().toISOString() };
  await sb('/rest/v1/server_secrets?on_conflict=key', {
    method: 'POST',
    headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
    body: JSON.stringify({ key: 'vapid', value: generated })
  });
  const stored = await sb('/rest/v1/server_secrets?key=eq.vapid&select=value');
  if (!stored.length) throw new Error('Não foi possível guardar as chaves VAPID.');
  return stored[0].value;
}

// Subscrições de uma conta (userId) e/ou de um contacto antigo (contactId,
// fluxo anterior à conta da pessoa de confiança). Sem duplicar endpoints:
// a mesma subscrição pode ter sido transferida para a conta ao ativar.
export async function listSubscriptions(sb, { userId = null, contactId = null } = {}) {
  const queries = [];
  if (userId) queries.push(`user_id=eq.${userId}`);
  if (contactId) queries.push(`contact_id=eq.${contactId}`);
  if (!queries.length) return [];
  const seen = new Set();
  const subscriptions = [];
  for (const filter of queries) {
    const rows = await sb(`/rest/v1/push_subscriptions?${filter}&select=id,endpoint,p256dh,auth&order=updated_at.desc`);
    for (const row of rows || []) {
      if (seen.has(row.endpoint)) continue;
      seen.add(row.endpoint);
      subscriptions.push(row);
    }
  }
  return subscriptions;
}

// Envia para todas as subscrições dadas. Apaga as expiradas (404/410) e
// regista last_success_at nas que aceitarem. Nunca inclui endpoints no detalhe.
export async function sendPushToSubscriptions(sb, subscriptions, payload, {
  env, fetchImpl = fetch, urgency = 'normal'
} = {}) {
  const result = { attempted: subscriptions.length, sent: 0, removed: 0, failed: 0 };
  if (!subscriptions.length) return result;
  const vapidKeys = await getOrCreateVapidKeys(sb);
  const subject = vapidSubject(env);
  for (const sub of subscriptions) {
    try {
      const outcome = await sendWebPush(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        payload, { vapidKeys, subject, urgency, fetchImpl });
      if (outcome.ok) {
        result.sent += 1;
        await sb(`/rest/v1/push_subscriptions?id=eq.${sub.id}`, {
          method: 'PATCH',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({ last_success_at: new Date().toISOString() })
        }).catch(() => {});
      } else if (outcome.gone) {
        result.removed += 1;
        await sb(`/rest/v1/push_subscriptions?id=eq.${sub.id}`, { method: 'DELETE' }).catch(() => {});
      } else {
        result.failed += 1;
      }
    } catch {
      result.failed += 1;
    }
  }
  return result;
}
