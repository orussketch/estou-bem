import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { getOrCreateVapidKeys, sendPushToSubscriptions, vapidSubject } from '../src/push-service.mjs';
import { generateVapidKeys, b64url } from '../src/web-push.mjs';

test('chaves VAPID são geradas uma vez e reutilizadas', async () => {
  let stored = null;
  const sb = async (path, options = {}) => {
    if (options.method === 'POST') { stored ??= JSON.parse(options.body).value; return null; }
    return stored ? [{ value: stored }] : [];
  };
  const first = await getOrCreateVapidKeys(sb);
  const second = await getOrCreateVapidKeys(sb);
  assert.deepEqual(first, second);
  assert.ok(first.publicKey && first.privateKey);
});

test('em corrida de primeira utilização ganha a chave já guardada', async () => {
  const winner = { ...generateVapidKeys(), createdAt: '2026-12-17T00:00:00Z' };
  let reads = 0;
  const sb = async (path, options = {}) => {
    if (options.method === 'POST') return null; // ignore-duplicates: outro processo ganhou
    reads += 1;
    return reads === 1 ? [] : [{ value: winner }];
  };
  assert.deepEqual(await getOrCreateVapidKeys(sb), winner);
});

test('envio remove subscrições expiradas e conta sucessos', async () => {
  const vapid = generateVapidKeys();
  const deleted = [];
  const sb = async (path, options = {}) => {
    if (path.includes('server_secrets')) return [{ value: vapid }];
    if (options.method === 'DELETE') { deleted.push(path); return null; }
    return null;
  };
  const receiver = generateVapidKeys();
  const makeSub = id => ({
    id, endpoint: `https://push.example.net/${id}`,
    p256dh: receiver.publicKey, auth: b64url(crypto.randomBytes(16))
  });
  const statuses = { 'https://push.example.net/a': 201, 'https://push.example.net/b': 410, 'https://push.example.net/c': 500 };
  const fetchImpl = async url => ({ status: statuses[url] });
  const result = await sendPushToSubscriptions(
    sb, [makeSub('a'), makeSub('b'), makeSub('c')],
    { title: 'Teste', body: 'Olá' }, { env: {}, fetchImpl, urgency: 'high' });
  assert.deepEqual(result, { attempted: 3, sent: 1, removed: 1, failed: 1 });
  assert.equal(deleted.length, 1);
  assert.match(deleted[0], /id=eq\.b/);
});

test('subject VAPID prefere variável própria, depois email, depois URL', () => {
  assert.equal(vapidSubject({ VAPID_SUBJECT: 'mailto:x@y.pt', ALERT_FROM_EMAIL: 'a@b.pt' }), 'mailto:x@y.pt');
  assert.equal(vapidSubject({ ALERT_FROM_EMAIL: 'a@b.pt' }), 'mailto:a@b.pt');
  assert.equal(vapidSubject({ APP_URL: 'https://exemplo.pt' }), 'https://exemplo.pt');
});
