const encoder = new TextEncoder();
const decoder = new TextDecoder();
const salt = encoder.encode('SharedMind v1 managed content key');

export function base64Url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function decodeBase64Url(value: string) {
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (character) => character.charCodeAt(0));
}

async function deriveKey(secret: string, purpose: string, algorithm: AesDerivedKeyParams | HmacImportParams, usages: KeyUsage[]) {
  const bytes = Uint8Array.from(atob(secret), (character) => character.charCodeAt(0));
  if (bytes.byteLength !== 32) throw new Error('The broker content key must be 32 bytes.');
  const key = await crypto.subtle.importKey('raw', bytes, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: encoder.encode(purpose) },
    key,
    algorithm,
    false,
    usages,
  );
}

export function randomInvitationCode() {
  return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

export async function invitationHash(code: string) {
  return base64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(code))));
}

export async function fingerprint(secret: string, payload: readonly unknown[]) {
  const key = await deriveKey(secret, 'broker idempotency', { name: 'HMAC', hash: 'SHA-256', length: 256 }, ['sign']);
  return base64Url(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(JSON.stringify(payload)))));
}

export async function encrypt(secret: string, recordId: string, content: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(secret, 'broker messages and approvals', { name: 'AES-GCM', length: 256 }, ['encrypt']);
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(recordId) }, key, encoder.encode(content));
  return `v1.${base64Url(iv)}.${base64Url(new Uint8Array(data))}`;
}

export async function decrypt(secret: string, recordId: string, ciphertext: string) {
  const [version, iv, data] = ciphertext.split('.');
  if (version !== 'v1' || !iv || !data) throw new Error('Content is invalid.');
  const key = await deriveKey(secret, 'broker messages and approvals', { name: 'AES-GCM', length: 256 }, ['decrypt']);
  return decoder.decode(await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: decodeBase64Url(iv), additionalData: encoder.encode(recordId) },
    key,
    decodeBase64Url(data),
  ));
}
