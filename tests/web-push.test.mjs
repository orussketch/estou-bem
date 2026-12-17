import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  generateVapidKeys, vapidAuthorization, encryptPayload,
  validateSubscription, sendWebPush, b64url, fromB64url
} from '../src/web-push.mjs';

// Vetor oficial RFC 8291, secção 5 e apêndice A.
const RFC = {
  plaintext: 'When I grow up, I want to be a watermelon',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  ciphertext: '8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ'
};

test('encriptação aes128gcm reproduz o vetor RFC 8291', () => {
  const body = encryptPayload(
    { endpoint: 'https://push.example.net/push/x', keys: { p256dh: RFC.uaPublic, auth: RFC.auth } },
    RFC.plaintext,
    { salt: fromB64url(RFC.salt), senderPrivateKey: RFC.asPrivate }
  );
  assert.equal(body.length, 144);
  assert.deepEqual(body.subarray(0, 16), fromB64url(RFC.salt));
  assert.equal(body.readUInt32BE(16), 4096);
  assert.equal(body[20], 65);
  assert.deepEqual(body.subarray(21, 86), fromB64url(RFC.asPublic));
  assert.deepEqual(body.subarray(86), fromB64url(RFC.ciphertext));
});

test('chaves VAPID geradas têm o formato esperado e assinam JWT verificável', () => {
  const keys = generateVapidKeys();
  assert.equal(fromB64url(keys.publicKey).length, 65);
  assert.equal(fromB64url(keys.publicKey)[0], 0x04);
  assert.equal(fromB64url(keys.privateKey).length, 32);

  const auth = vapidAuthorization('https://fcm.googleapis.com/fcm/send/abc', keys,
    'mailto:alertas@example.pt', new Date('2026-12-17T12:00:00Z'));
  const match = auth.match(/^vapid t=([\w-]+\.[\w-]+\.[\w-]+), k=([\w-]+)$/);
  assert.ok(match);
  assert.equal(match[2], keys.publicKey);
  const [header, payload, signature] = match[1].split('.');
  assert.deepEqual(JSON.parse(fromB64url(header)), { typ: 'JWT', alg: 'ES256' });
  const claims = JSON.parse(fromB64url(payload));
  assert.equal(claims.aud, 'https://fcm.googleapis.com');
  assert.equal(claims.sub, 'mailto:alertas@example.pt');
  assert.ok(claims.exp > Math.floor(Date.parse('2026-12-17T12:00:00Z') / 1000));

  const raw = fromB64url(keys.publicKey);
  const publicKey = crypto.createPublicKey({
    format: 'jwk',
    key: { kty: 'EC', crv: 'P-256', x: b64url(raw.subarray(1, 33)), y: b64url(raw.subarray(33, 65)) }
  });
  assert.ok(crypto.verify('sha256', Buffer.from(`${header}.${payload}`),
    { key: publicKey, dsaEncoding: 'ieee-p1363' }, fromB64url(signature)));
});

test('validação de subscrição rejeita endpoints e chaves inválidos', () => {
  const keys = generateVapidKeys();
  const valid = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/xyz',
    keys: { p256dh: keys.publicKey, auth: b64url(crypto.randomBytes(16)) }
  };
  assert.deepEqual(validateSubscription(valid), valid);
  assert.equal(validateSubscription({ ...valid, endpoint: 'http://fcm.googleapis.com/x' }), null);
  assert.equal(validateSubscription({ ...valid, endpoint: 'https://localhost/x' }), null);
  assert.equal(validateSubscription({ ...valid, endpoint: 'https://127.0.0.1/x' }), null);
  assert.equal(validateSubscription({ ...valid, keys: { p256dh: 'AAAA', auth: valid.keys.auth } }), null);
  assert.equal(validateSubscription({ ...valid, keys: { p256dh: valid.keys.p256dh, auth: 'AAAA' } }), null);
  assert.equal(validateSubscription(null), null);
});

test('sendWebPush envia corpo encriptado e assinala subscrições expiradas', async () => {
  const vapidKeys = generateVapidKeys();
  const receiver = generateVapidKeys();
  const subscription = {
    endpoint: 'https://push.example.net/push/abc',
    keys: { p256dh: receiver.publicKey, auth: b64url(crypto.randomBytes(16)) }
  };
  let seen;
  const fetchImpl = async (url, options) => { seen = { url, options }; return { status: 410 }; };
  const result = await sendWebPush(subscription, { title: 'Olá' }, {
    vapidKeys, subject: 'https://estou-bem.netlify.app', urgency: 'high', fetchImpl
  });
  assert.deepEqual(result, { ok: false, status: 410, gone: true });
  assert.equal(seen.url, subscription.endpoint);
  assert.equal(seen.options.headers['Content-Encoding'], 'aes128gcm');
  assert.equal(seen.options.headers.Urgency, 'high');
  assert.match(seen.options.headers.Authorization, /^vapid t=/);
  assert.ok(Buffer.isBuffer(seen.options.body));
  assert.ok(!seen.options.body.includes(Buffer.from('Olá')));
});

test('payload demasiado grande é rejeitado', () => {
  const receiver = generateVapidKeys();
  assert.throws(() => encryptPayload(
    { endpoint: 'https://push.example.net/x', keys: { p256dh: receiver.publicKey, auth: b64url(crypto.randomBytes(16)) } },
    'x'.repeat(4000)
  ), /demasiado grande/);
});
