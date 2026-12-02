import { Webhook } from 'standardwebhooks';
import type { Env } from '../env';

const textEncoder = new TextEncoder();
const maxEventBytes = 256 * 1024;

export function parseCallbackUrl(value: string): URL {
  if (value.length > 2048 || /[\s\p{Cc}\\#]/u.test(value) || !/^https:\/\/[^/]/i.test(value) || /^https:\/\/[^/?]*@/i.test(value)) {
    throw new Error('Invalid callback URL');
  }
  const url = new URL(value);
  const hostname = url.hostname.replace(/\.$/, '');
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(hostname) ||
      /(?:^|\.)(?:localhost|local|internal|invalid|test|example|onion|alt|home|lan|corp)$/i.test(hostname)) {
    throw new Error('Invalid callback URL');
  }
  url.hostname = hostname;
  if (!url.search) url.search = '';
  return url;
}

export function canonicalSecret(secret: string): string {
  if (!/^whsec_[A-Za-z0-9+/]{32,88}={0,2}$/.test(secret)) throw new Error('Invalid signing secret');
  const encoded = secret.slice(6);
  const binary = atob(encoded);
  const canonical = btoa(binary);
  if (binary.length < 24 || binary.length > 64 || [canonical, canonical.replace(/=+$/, '')].every((value) => value !== encoded)) {
    throw new Error('Invalid signing secret');
  }
  return `whsec_${canonical}`;
}

export async function hash(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function nonce(): string {
  return crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '');
}

export function matchesChallenge(actual: string, expected: string): boolean {
  // Generated challenges are fixed-length ASCII and length carries no secret information.
  if (actual.length !== expected.length) return false;
  let difference = 0;
  for (let index = 0; index < expected.length; index++) {
    difference |= actual.charCodeAt(index) ^ expected.charCodeAt(index);
  }
  return difference === 0;
}

async function contentKey(secret: string): Promise<CryptoKey> {
  const bytes = Uint8Array.from(atob(secret), (value) => value.charCodeAt(0));
  if (bytes.length !== 32) throw new Error('Invalid encryption key');
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt','decrypt']);
}

export async function encrypt(value: string, secret: string, label: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: textEncoder.encode(label) },
    await contentKey(secret),
    textEncoder.encode(value),
  );
  return `${btoa(String.fromCharCode(...iv))}.${btoa(String.fromCharCode(...new Uint8Array(encoded)))}`;
}

export async function decrypt(value: string, secret: string, label: string): Promise<string> {
  const [iv, encoded] = value.split('.');
  const bytes = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: Uint8Array.from(atob(iv), (byte) => byte.charCodeAt(0)),
      additionalData: textEncoder.encode(label),
    },
    await contentKey(secret),
    Uint8Array.from(atob(encoded), (byte) => byte.charCodeAt(0)),
  );
  return new TextDecoder().decode(bytes);
}

type TransportEnv = Pick<Env, 'CALLBACK_TRANSPORT' | 'CALLBACK_TRANSPORT_TOKEN'>;
export type CallbackReason = 'blocked_destination' | 'connection_refused' | 'timeout' | 'tls_error' |
  'challenge_failed' | 'transport_unavailable';
export type CallbackResult = { status: number; challenge?: string } | { reason: CallbackReason };

export function transportConfigured(env: TransportEnv): boolean {
  return !!env.CALLBACK_TRANSPORT && !!env.CALLBACK_TRANSPORT_TOKEN &&
    /^[A-Za-z0-9_-]{43,128}$/.test(env.CALLBACK_TRANSPORT_TOKEN);
}

export async function postWebhook(
  env: TransportEnv,
  options: {
    url: string;
    id: string;
    subscriptionId: string;
    secrets: string[];
    body: string;
    verification: boolean;
  },
): Promise<CallbackResult> {
  if (!transportConfigured(env)) return { reason: 'transport_unavailable' };
  if (textEncoder.encode(options.body).length > maxEventBytes) return { status: 413 };
  const signedAt = new Date();
  const signature = options.secrets.map((secret) => new Webhook(secret).sign(options.id, signedAt, options.body)).join(' ');
  const request = new Request('https://callback-transport.internal/api/deliver', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${env.CALLBACK_TRANSPORT_TOKEN}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      url: options.url,
      body: options.body,
      webhookId: options.id,
      timestamp: String(Math.floor(signedAt.getTime() / 1000)),
      signature,
      subscriptionId: options.subscriptionId,
      verification: options.verification,
    }),
    redirect: 'manual',
    signal: AbortSignal.timeout(12_000),
  });

  try {
    const response = await env.CALLBACK_TRANSPORT!.getByName('callback-delivery').fetch(request);
    if (!response.ok) return { reason: 'transport_unavailable' };
    const result = await response.json() as CallbackResult;
    if ('status' in result && Number.isInteger(result.status) && result.status >= 100 && result.status <= 599) return result;
    if ('reason' in result && ['blocked_destination','connection_refused','timeout','tls_error','challenge_failed'].includes(result.reason)) return result;
    return { reason: 'transport_unavailable' };
  } catch {
    return { reason: request.signal.aborted ? 'timeout' : 'transport_unavailable' };
  }
}
