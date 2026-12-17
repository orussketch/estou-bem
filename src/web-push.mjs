// Web Push sem dependências externas (Node >= 20, apenas node:crypto).
// - VAPID (RFC 8292): JWT ES256 assinado com a chave privada do servidor.
// - Encriptação da mensagem (RFC 8291): aes128gcm (RFC 8188) com ECDH P-256 + HKDF-SHA256.
// A chave privada VAPID nunca deve sair do servidor nem ser registada em logs.
import crypto from 'node:crypto';

export const b64url = buf => Buffer.from(buf).toString('base64url');
export const fromB64url = str => Buffer.from(String(str), 'base64url');

const MAX_PAYLOAD_BYTES = 3993; // limite de um único registo aes128gcm com rs=4096

export function generateVapidKeys() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pubJwk = publicKey.export({ format: 'jwk' });
  const privJwk = privateKey.export({ format: 'jwk' });
  const rawPublic = Buffer.concat([Buffer.from([0x04]), fromB64url(pubJwk.x), fromB64url(pubJwk.y)]);
  return { publicKey: b64url(rawPublic), privateKey: privJwk.d };
}

function vapidPrivateKeyObject(keys) {
  const raw = fromB64url(keys.publicKey);
  if (raw.length !== 65 || raw[0] !== 0x04) throw new Error('Chave pública VAPID inválida.');
  return crypto.createPrivateKey({
    format: 'jwk',
    key: {
      kty: 'EC', crv: 'P-256',
      x: b64url(raw.subarray(1, 33)),
      y: b64url(raw.subarray(33, 65)),
      d: keys.privateKey
    }
  });
}

export function vapidAuthorization(endpoint, keys, subject, now = new Date()) {
  const aud = new URL(endpoint).origin;
  const header = b64url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const payload = b64url(JSON.stringify({
    aud,
    exp: Math.floor(now.getTime() / 1000) + 12 * 60 * 60,
    sub: subject
  }));
  const signingInput = `${header}.${payload}`;
  const signature = crypto.sign('sha256', Buffer.from(signingInput), {
    key: vapidPrivateKeyObject(keys),
    dsaEncoding: 'ieee-p1363'
  });
  return `vapid t=${signingInput}.${b64url(signature)}, k=${keys.publicKey}`;
}

// subscription: { endpoint, keys: { p256dh, auth } } (formato do browser)
// options.salt / options.senderPrivateKey existem apenas para testes com vetores RFC.
export function encryptPayload(subscription, plaintext, options = {}) {
  const receiverPublic = fromB64url(subscription.keys.p256dh);
  const authSecret = fromB64url(subscription.keys.auth);
  if (receiverPublic.length !== 65 || receiverPublic[0] !== 0x04) throw new Error('p256dh inválido.');
  if (authSecret.length < 16) throw new Error('auth inválido.');
  const data = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(String(plaintext), 'utf8');
  if (data.length > MAX_PAYLOAD_BYTES) throw new Error('Mensagem push demasiado grande.');

  const ecdh = crypto.createECDH('prime256v1');
  if (options.senderPrivateKey) ecdh.setPrivateKey(fromB64url(options.senderPrivateKey));
  else ecdh.generateKeys();
  const senderPublic = ecdh.getPublicKey(); // ponto não comprimido, 65 bytes
  const sharedSecret = ecdh.computeSecret(receiverPublic);
  const salt = options.salt ? Buffer.from(options.salt) : crypto.randomBytes(16);

  const keyInfo = Buffer.concat([
    Buffer.from('WebPush: info\0', 'utf8'), receiverPublic, senderPublic
  ]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', sharedSecret, authSecret, keyInfo, 32));
  const cek = Buffer.from(crypto.hkdfSync(
    'sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16));
  const nonce = Buffer.from(crypto.hkdfSync(
    'sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12));

  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const ciphertext = Buffer.concat([
    cipher.update(Buffer.concat([data, Buffer.from([0x02])])), // delimitador do último registo
    cipher.final(),
    cipher.getAuthTag()
  ]);

  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16); // record size
  header.writeUInt8(senderPublic.length, 20);
  return Buffer.concat([header, senderPublic, ciphertext]);
}

export function validateSubscription(input) {
  if (!input || typeof input !== 'object') return null;
  const endpoint = String(input.endpoint || '');
  const p256dh = String(input.keys?.p256dh || '');
  const auth = String(input.keys?.auth || '');
  if (endpoint.length < 12 || endpoint.length > 2048) return null;
  let url;
  try { url = new URL(endpoint); } catch { return null; }
  if (url.protocol !== 'https:') return null;
  // Evita SSRF para endereços locais/privados óbvios; endpoints reais são de
  // serviços push públicos (FCM, Mozilla, Apple, Microsoft).
  const host = url.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return null;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')) return null;
  const pub = fromB64url(p256dh);
  const authBuf = fromB64url(auth);
  if (pub.length !== 65 || pub[0] !== 0x04) return null;
  if (authBuf.length < 16 || authBuf.length > 64) return null;
  return { endpoint, keys: { p256dh, auth } };
}

// Envia uma notificação. Devolve { ok, status, gone } sem lançar por respostas HTTP;
// 404/410 significa subscrição expirada e deve ser apagada pelo chamador.
export async function sendWebPush(subscription, payload, {
  vapidKeys, subject, ttlSeconds = 12 * 60 * 60, urgency = 'normal', fetchImpl = fetch
} = {}) {
  const body = encryptPayload(subscription,
    typeof payload === 'string' ? payload : JSON.stringify(payload));
  const res = await fetchImpl(subscription.endpoint, {
    method: 'POST',
    headers: {
      Authorization: vapidAuthorization(subscription.endpoint, vapidKeys, subject),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(ttlSeconds),
      Urgency: urgency
    },
    body
  });
  return { ok: res.status >= 200 && res.status < 300, status: res.status, gone: res.status === 404 || res.status === 410 };
}
