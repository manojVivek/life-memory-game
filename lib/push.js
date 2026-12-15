// Web Push without dependencies: VAPID keys and signing (RFC 8292) and message encryption
// (RFC 8291, aes128gcm). The browser's push service (Apple's for iPhones) relays each message
// but cannot read it: only the subscribed device holds the key.
import { createCipheriv, createECDH, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign } from 'node:crypto';

const b64 = value => Buffer.from(value).toString('base64url');
const fromB64 = value => Buffer.from(String(value), 'base64url');
const fail = message => { throw Object.assign(new Error(message), { status: 400 }); };

// Subscriptions come from the client, so only real push services are ever contacted.
const HOSTS = [/^([\w-]+\.)*push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^([\w-]+\.)*push\.services\.mozilla\.com$/, /^([\w-]+\.)*notify\.windows\.com$/];

export function createVapidKeys() {
  const jwk = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' });
  return { jwk, publicKey: b64(Buffer.concat([Buffer.from([4]), fromB64(jwk.x), fromB64(jwk.y)])) };
}

export function checkSubscription(input) {
  let url; try { url = new URL(input?.endpoint); } catch { fail('Invalid notification subscription'); }
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.href.length > 2000 || !HOSTS.some(h => h.test(url.hostname))) fail('Unknown notification service');
  const p256dh = fromB64(input.keys?.p256dh), auth = fromB64(input.keys?.auth);
  if (p256dh.length !== 65 || p256dh[0] !== 4 || auth.length !== 16) fail('Invalid notification keys');
  return { endpoint: url.href, p256dh: b64(p256dh), auth: b64(auth) };
}

export function encrypt(text, { p256dh, auth }, { salt = randomBytes(16), privateKey } = {}) {
  const ecdh = createECDH('prime256v1');
  if (privateKey) ecdh.setPrivateKey(privateKey); else ecdh.generateKeys();
  const device = fromB64(p256dh), own = ecdh.getPublicKey();
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), device, own]);
  const secret = Buffer.from(hkdfSync('sha256', ecdh.computeSecret(device), fromB64(auth), info, 32));
  const key = Buffer.from(hkdfSync('sha256', secret, salt, 'Content-Encoding: aes128gcm\0', 16));
  const nonce = Buffer.from(hkdfSync('sha256', secret, salt, 'Content-Encoding: nonce\0', 12));
  const cipher = createCipheriv('aes-128-gcm', key, nonce);
  // One record: the text, then the 0x02 "last record" delimiter.
  const sealed = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  return Buffer.concat([salt, Buffer.from([0, 0, 16, 0, own.length]), own, sealed]);
}

export function vapidHeader(endpoint, { jwk, publicKey }, now = Date.now()) {
  // `sub` is meant for an operator contact. It stays generic so nothing personal is sent.
  const claims = { aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: 'https://example.com' };
  const unsigned = `${b64(JSON.stringify({ typ: 'JWT', alg: 'ES256' }))}.${b64(JSON.stringify(claims))}`;
  const signature = sign('sha256', Buffer.from(unsigned), { key: createPrivateKey({ key: jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' });
  return `vapid t=${unsigned}.${b64(signature)}, k=${publicKey}`;
}

// Returns {ok, gone, status, error}; `gone` means the device dropped the subscription for good.
export async function sendPush(subscription, message, keys, { fetch = globalThis.fetch, ttl = 3600 } = {}) {
  try {
    const response = await fetch(subscription.endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { Authorization: vapidHeader(subscription.endpoint, keys), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: String(ttl), Urgency: 'high' },
      body: encrypt(JSON.stringify(message), subscription),
    });
    if (response.ok) return { ok: true, gone: false, status: response.status, error: '' };
    const detail = (await response.text().catch(() => '')).slice(0, 200);
    return { ok: false, gone: response.status === 404 || response.status === 410, status: response.status, error: `The notification service answered ${response.status}${detail ? `: ${detail}` : ''}` };
  } catch { return { ok: false, gone: false, status: 0, error: 'The notification service could not be reached.' }; }
}
