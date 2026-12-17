// Endpoint Web Push (Netlify Function): /.netlify/functions/push
// - GET  ?action=public-key        -> chave pública VAPID (gerada no servidor)
// - POST {action:'subscribe-user', subscription}    + JWT Supabase válido
// - POST {action:'subscribe-contact', pushToken, subscription}
//        token temporário emitido ao aceitar o convite; consumido ao guardar
// - POST {action:'test'}           + JWT; só envia para o próprio utilizador
// - POST {action:'unsubscribe-user', endpoint}      + JWT
// A chave privada VAPID nunca sai do servidor.
import { validateSubscription } from '../../src/web-push.mjs';
import {
  createSupabaseAdmin, getOrCreateVapidKeys,
  listSubscriptions, sendPushToSubscriptions
} from '../../src/push-service.mjs';

const env = process.env;
const configured = Boolean(env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);
const MAX_SUBSCRIPTIONS = 5;

const json = (body, status = 200) => Response.json(body, {
  status, headers: { 'Cache-Control': 'no-store' }
});

async function requireUser(req) {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return null;
  const res = await fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}/auth/v1/user`, {
    headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${token}` }
  });
  if (!res.ok) return null;
  const user = await res.json().catch(() => null);
  return user?.id ? user : null;
}

async function pruneSubscriptions(sb, ownerFilter) {
  const rows = await sb(
    `/rest/v1/push_subscriptions?${ownerFilter}&select=id&order=updated_at.desc`);
  for (const extra of rows.slice(MAX_SUBSCRIPTIONS)) {
    await sb(`/rest/v1/push_subscriptions?id=eq.${extra.id}`, { method: 'DELETE' });
  }
}

export default async (req) => {
  if (!configured) return json({ ok: false, error: 'Servidor ainda não configurado.' }, 503);
  const sb = createSupabaseAdmin(env);
  const url = new URL(req.url);

  try {
    if (req.method === 'GET' && url.searchParams.get('action') === 'public-key') {
      const keys = await getOrCreateVapidKeys(sb);
      return json({ ok: true, publicKey: keys.publicKey });
    }
    if (req.method !== 'POST') return json({ ok: false, error: 'Método não permitido.' }, 405);

    const text = await req.text();
    if (text.length > 8192) return json({ ok: false, error: 'Pedido demasiado grande.' }, 413);
    let body;
    try { body = JSON.parse(text); } catch { return json({ ok: false, error: 'JSON inválido.' }, 400); }

    if (body.action === 'subscribe-contact') {
      const subscription = validateSubscription(body.subscription);
      const pushToken = String(body.pushToken || '');
      if (!subscription || !/^[0-9a-f]{64}$/.test(pushToken)) {
        return json({ ok: false, error: 'Subscrição ou token inválidos.' }, 400);
      }
      const saved = await sb('/rest/v1/rpc/save_contact_push_subscription', {
        method: 'POST',
        body: JSON.stringify({
          push_token: pushToken,
          sub_endpoint: subscription.endpoint,
          sub_p256dh: subscription.keys.p256dh,
          sub_auth: subscription.keys.auth,
          sub_user_agent: null // mínimo de dados: não guardamos user-agent
        })
      });
      if (saved !== true) {
        return json({ ok: false, error: 'Token expirado ou já usado. Pede um novo convite.' }, 403);
      }
      return json({ ok: true });
    }

    // Restantes ações exigem utilizador autenticado.
    const user = await requireUser(req);
    if (!user) return json({ ok: false, error: 'Sessão inválida. Entra outra vez.' }, 401);

    if (body.action === 'subscribe-user') {
      const subscription = validateSubscription(body.subscription);
      if (!subscription) return json({ ok: false, error: 'Subscrição inválida.' }, 400);
      // Garante perfil (FK) mesmo se a app ainda não o tiver criado.
      await sb('/rest/v1/profiles?on_conflict=id', {
        method: 'POST',
        headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
        body: JSON.stringify({ id: user.id, email: user.email || null })
      });
      await sb('/rest/v1/push_subscriptions?on_conflict=endpoint', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          user_id: user.id, contact_id: null,
          endpoint: subscription.endpoint,
          p256dh: subscription.keys.p256dh,
          auth: subscription.keys.auth,
          user_agent: null,
          updated_at: new Date().toISOString()
        })
      });
      await pruneSubscriptions(sb, `user_id=eq.${user.id}`);
      return json({ ok: true });
    }

    if (body.action === 'unsubscribe-user') {
      const endpoint = String(body.endpoint || '');
      if (!endpoint) return json({ ok: false, error: 'Endpoint em falta.' }, 400);
      await sb(`/rest/v1/push_subscriptions?user_id=eq.${user.id}&endpoint=eq.${encodeURIComponent(endpoint)}`,
        { method: 'DELETE' });
      return json({ ok: true });
    }

    if (body.action === 'test') {
      const subscriptions = await listSubscriptions(sb, { userId: user.id });
      if (!subscriptions.length) {
        return json({ ok: false, error: 'Ainda não ativaste notificações neste telemóvel.' }, 404);
      }
      const result = await sendPushToSubscriptions(sb, subscriptions.slice(0, MAX_SUBSCRIPTIONS), {
        title: 'Estou bem — notificação de teste',
        body: 'Funciona. É assim que vais receber os lembretes.',
        url: '/', tag: 'estou-bem-teste'
      }, { env, urgency: 'high' });
      if (!result.sent) return json({ ok: false, error: 'Não foi possível enviar o teste.', result }, 502);
      return json({ ok: true, result });
    }

    return json({ ok: false, error: 'Ação desconhecida.' }, 400);
  } catch (error) {
    console.error('Falha no endpoint push:', error.message);
    return json({ ok: false, error: 'Erro no servidor. Tenta outra vez.' }, 500);
  }
};
