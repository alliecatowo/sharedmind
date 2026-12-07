import { createHash, timingSafeEqual } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';

const timeoutMs = 8_000;
const maxEventBytes = 256 * 1024;
const maxRequestBytes = maxEventBytes * 2 + 4096;
const maxChallengeBytes = 4096;
const tokenPattern = /^[A-Za-z0-9_-]{43,128}$/;
const projectIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const webhookIdPattern = /^[A-Za-z0-9_:-]{1,128}$/;
const signaturePattern = /^v1,[A-Za-z0-9+/]{43}=(?: v1,[A-Za-z0-9+/]{43}=)?$/;

const nonPublic = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) nonPublic.addSubnet(network, prefix, 'ipv4');

const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
for (const [network, prefix] of [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20],
] as const) nonPublic.addSubnet(network, prefix, 'ipv6');

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !nonPublic.check(address, 'ipv4');
  return family === 6 && !address.includes('%') && globalV6.check(address, 'ipv6') && !nonPublic.check(address, 'ipv6');
}

export function parseDestination(value: string): URL {
  if (value.length > 2048 || /[\s\p{Cc}\\#]/u.test(value) || !/^https:\/\/[^/]/i.test(value) || /^https:\/\/[^/?]*@/i.test(value)) {
    throw new Error('invalid destination');
  }
  const url = new URL(value);
  const hostname = url.hostname.replace(/\.$/, '');
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(hostname) ||
      /(?:^|\.)(?:localhost|local|internal|invalid|test|example|onion|alt|home|lan|corp)$/i.test(hostname) ||
      isIP(hostname)) {
    throw new Error('invalid destination');
  }
  url.hostname = hostname;
  if (!url.search) url.search = '';
  return url;
}

export interface DeliveryInput {
  url: string;
  body: string;
  webhookId: string;
  timestamp: string;
  signature: string;
  subscriptionId: string;
  verification: boolean;
}
type DeliveryReason = 'blocked_destination' | 'connection_refused' | 'timeout' | 'tls_error' | 'challenge_failed';
export type DeliveryResult = { status: number; challenge?: string } | { reason: DeliveryReason };

function errorCode(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error) return String(error.code);
  return '';
}

async function resolveAddresses(hostname: string, signal: AbortSignal): Promise<string[]> {
  signal.throwIfAborted();
  const resolver = new Resolver({ timeout: 2_000, tries: 2 });
  const abort = () => resolver.cancel();
  signal.addEventListener('abort', abort, { once: true });
  const name = `${hostname}.`;
  const answers = await Promise.allSettled([resolver.resolve4(name), resolver.resolve6(name)]);
  signal.removeEventListener('abort', abort);
  return answers.flatMap((answer) => {
    if (answer.status === 'fulfilled') return answer.value;
    if (['ENODATA', 'ENOTFOUND'].includes(errorCode(answer.reason))) return [];
    throw answer.reason;
  });
}

type Dial = (address: string, url: URL, input: DeliveryInput, signal: AbortSignal) => Promise<DeliveryResult>;

function dialPinned(address: string, url: URL, input: DeliveryInput, signal: AbortSignal): Promise<DeliveryResult> {
  return new Promise((resolve, reject) => {
    const callback = httpsRequest({
      hostname: address,
      port: 443,
      servername: url.hostname,
      rejectUnauthorized: true,
      minVersion: 'TLSv1.2',
      path: url.pathname + url.search,
      method: 'POST',
      agent: false,
      signal,
      maxHeaderSize: 16_384,
      headers: {
        Host: url.host,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(input.body, 'utf8'),
        'webhook-id': input.webhookId,
        'webhook-timestamp': input.timestamp,
        'webhook-signature': input.signature,
        'X-MCP-Subscription-Id': input.subscriptionId,
      },
    }, (response) => {
      const status = response.statusCode ?? 502;
      if (!input.verification || status < 200 || status >= 300) {
        resolve({ status });
        response.destroy();
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      response.on('error', reject);
      response.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > maxChallengeBytes) {
          resolve({ reason: 'challenge_failed' });
          response.destroy();
        } else {
          chunks.push(chunk);
        }
      });
      response.on('end', () => {
        try {
          const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (value && typeof value === 'object' && 'challenge' in value &&
              typeof value.challenge === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value.challenge)) {
            resolve({ status, challenge: value.challenge });
            return;
          }
        } catch {
          // Malformed or oversized callback responses do not leave the gateway.
        }
        resolve({ reason: 'challenge_failed' });
      });
    });
    callback.on('error', reject);
    callback.end(input.body, 'utf8');
  });
}

export async function deliverPinned(
  input: DeliveryInput,
  resolveHost = resolveAddresses,
  dial: Dial = dialPinned,
  callerSignal?: AbortSignal,
): Promise<DeliveryResult> {
  let url: URL;
  try { url = parseDestination(input.url); }
  catch { return { reason: 'blocked_destination' }; }
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout;
  try {
    const addresses = await resolveHost(url.hostname, signal);
    if (!addresses.length) return { reason: 'connection_refused' };
    if (addresses.some((address) => !isPublicAddress(address))) return { reason: 'blocked_destination' };
    // These errors occur before HTTP bytes can be transmitted. Other errors
    // go through the durable retry path using the same webhook ID.
    for (const address of addresses) {
      try { return await dial(address, url, input, signal); }
      catch (error) {
        if (!['ECONNREFUSED','ENETUNREACH','EHOSTUNREACH','EAFNOSUPPORT'].includes(errorCode(error))) throw error;
        signal.throwIfAborted();
      }
    }
    return { reason: 'connection_refused' };
  } catch (error) {
    const code = errorCode(error);
    if (signal.aborted || ['ETIMEOUT', 'ETIMEDOUT', 'ESOCKETTIMEDOUT'].includes(code)) return { reason: 'timeout' };
    if (/(?:TLS|CERT|SSL|SELF_SIGNED|UNABLE_TO_VERIFY)/.test(code)) return { reason: 'tls_error' };
    return { reason: 'connection_refused' };
  }
}

async function readInput(request: Request): Promise<unknown> {
  if (!request.body || Number(request.headers.get('content-length')) > maxRequestBytes) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxRequestBytes) {
      void reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { return null; }
}

function validInput(value: unknown): value is DeliveryInput {
  if (!value || typeof value !== 'object') return false;
  const input = value as Partial<DeliveryInput>;
  return typeof input.url === 'string' && typeof input.body === 'string' &&
    Buffer.byteLength(input.body, 'utf8') <= maxEventBytes &&
    typeof input.webhookId === 'string' && webhookIdPattern.test(input.webhookId) &&
    typeof input.timestamp === 'string' && /^\d{10}$/.test(input.timestamp) &&
    Math.abs(Date.now() / 1000 - Number(input.timestamp)) <= 60 &&
    typeof input.signature === 'string' && signaturePattern.test(input.signature) &&
    typeof input.subscriptionId === 'string' && webhookIdPattern.test(input.subscriptionId) &&
    typeof input.verification === 'boolean' && validEnvelope(input.body, input.webhookId, input.verification);
}

function validEnvelope(encoded: string, webhookId: string, verification: boolean): boolean {
  try {
    const body = JSON.parse(encoded);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
    if (verification) {
      return Object.keys(body).length === 2 && body.type === 'verification' &&
        typeof body.challenge === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(body.challenge);
    }
    if (Object.keys(body).length !== 5 || body.eventId !== webhookId || body.cursor !== null ||
        typeof body.timestamp !== 'string' || !Number.isFinite(Date.parse(body.timestamp)) ||
        !body.data || typeof body.data !== 'object' || Array.isArray(body.data) || Object.keys(body.data).length !== 2) {
      return false;
    }
    if (body.name === 'project.changed') {
      return typeof body.data.project_id === 'string' && projectIdPattern.test(body.data.project_id) &&
        Number.isSafeInteger(body.data.revision) && body.data.revision > 0;
    }
    return ['message.received', 'response.received'].includes(body.name) &&
      typeof body.data.conversation_id === 'string' && webhookIdPattern.test(body.data.conversation_id) &&
      typeof body.data.message_id === 'string' && webhookIdPattern.test(body.data.message_id);
  } catch {
    return false;
  }
}

function authenticated(request: Request, token: string | undefined): boolean {
  if (!token || !tokenPattern.test(token)) return false;
  const provided = request.headers.get('authorization');
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return !!provided && timingSafeEqual(digest(provided), digest(`Bearer ${token}`));
}

export async function handleDelivery(request: Request, token: string | undefined, deliver = deliverPinned): Promise<Response> {
  const headers = { 'cache-control': 'no-store' };
  if (request.method !== 'POST' || new URL(request.url).pathname !== '/api/deliver') {
    return new Response(null, { status: 404, headers });
  }
  if (!authenticated(request, token)) return new Response(null, { status: 401, headers });
  const input = await readInput(request).catch(() => null);
  if (!validInput(input)) return new Response(null, { status: 400, headers });
  return Response.json(await deliver(input, undefined, undefined, request.signal), { headers });
}
