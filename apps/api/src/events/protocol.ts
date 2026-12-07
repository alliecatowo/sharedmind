import { McpError } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { Env } from '../env';
import { grantIsLive } from '../oauth';
import { currentAccessTokenCondition } from '../token-ledger';
import {
  canonicalSecret, encrypt, hash, matchesChallenge, nonce, parseCallbackUrl, postWebhook, transportConfigured,
} from './webhook';

const maxSubscriptions = 16;
const maxVerificationsPerHour = 20;
const maxVerificationsPerHostHour = 60;
const verificationWindow = 30 * 60_000;
const previousKeyWindow = 5 * 60_000;
const defaultLifetime = 60 * 60_000;
const maximumLifetime = 24 * 60 * 60_000;
const minimumLifetime = 5 * 60_000;

export const eventMethods = ['events/list', 'events/subscribe', 'events/unsubscribe'] as const;
type EventMethod = typeof eventMethods[number];
export type EventPrincipal = { userId: string; grantId: string; tokenHash: string };
export type EventName = 'message.received' | 'response.received' | 'project.changed';

const filtersSchema = z.strictObject({
  connection_id: z.string().min(1).max(128).optional(),
  project_id: z.uuid().optional(),
}).default({});
const cursorSchema = z.string().max(1024).nullable().optional();
const metadataSchema = z.record(z.string(), z.unknown()).optional();
const eventParams = {
  name: z.string().min(1).max(128),
  arguments: filtersSchema,
  _meta: metadataSchema,
};
const listParams = z.object({ cursor: cursorSchema, _meta: metadataSchema }).optional();
const subscribeParams = z.object({
  ...eventParams,
  delivery: z.object({ mode: z.string(), url: z.string().max(2048), secret: z.string().max(96) }),
  cursor: cursorSchema,
  ttlMs: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable().optional(),
  maxAgeMs: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
});
const unsubscribeParams = z.object({
  ...eventParams,
  delivery: z.object({ mode: z.string().optional(), url: z.string().max(2048) }),
});
export const EventListRequestSchema = z.object({ method: z.literal('events/list'), params: listParams });
export const EventSubscribeRequestSchema = z.object({ method: z.literal('events/subscribe'), params: subscribeParams });
export const EventUnsubscribeRequestSchema = z.object({ method: z.literal('events/unsubscribe'), params: unsubscribeParams });

const inputSchema = {
  type: 'object',
  properties: {
    connection_id: { type: 'string', minLength: 1, maxLength: 128, description: 'Optional ID of an active SharedMind connection to monitor.' },
  },
  additionalProperties: false,
};
const payloadSchema = {
  type: 'object',
  properties: { conversation_id: { type: 'string' }, message_id: { type: 'string' } },
  required: ['conversation_id','message_id'],
  additionalProperties: false,
};
export const eventDefinitions = [
  {
    name: 'message.received',
    description: 'An incoming SharedMind request for the connected account. Use get_message with the message ID to read it under the account’s disclosure rules.',
    delivery: ['webhook'],
    inputSchema,
    payloadSchema,
  },
  {
    name: 'response.received',
    description: 'A reply to an outgoing SharedMind request for the connected account. Use get_message with the message ID to read the reply.',
    delivery: ['webhook'],
    inputSchema,
    payloadSchema,
  },
  {
    name: 'project.changed',
    description: 'Another contributor added, edited, or removed an entry in one shared project. Supply the project ID to subscribe. Call get_project_changes with your previous revision to catch up.',
    delivery: ['webhook'],
    inputSchema: {
      type: 'object',
      properties: { project_id: { type: 'string', format: 'uuid', description: 'The ID of the shared project to monitor.' } },
      required: ['project_id'],
      additionalProperties: false,
    },
    payloadSchema: {
      type: 'object',
      properties: { project_id: { type: 'string', format: 'uuid' }, revision: { type: 'integer', minimum: 1 } },
      required: ['project_id', 'revision'],
      additionalProperties: false,
    },
  },
];

function parsed<Output>(schema: z.ZodType<Output>, input: unknown): Output {
  const result = schema.safeParse(input);
  if (!result.success) throw new McpError(-32602, 'Invalid event parameters');
  return result.data;
}

function eventFilter(name: string, args: z.infer<typeof filtersSchema>) {
  if (name === 'project.changed') {
    if (!args.project_id || args.connection_id !== undefined) throw new McpError(-32602, 'Supply one project_id for project.changed');
  } else if (name === 'message.received' || name === 'response.received') {
    if (args.project_id !== undefined) throw new McpError(-32602, 'Use only an optional connection_id for messaging events');
  } else {
    throw new McpError(-32023, 'Event not found', { kind: 'event' });
  }
  return { name, connectionId: args.connection_id ?? null, projectId: args.project_id ?? null };
}

function validateDestination(value: string): URL {
  try { return parseCallbackUrl(value); }
  catch { throw new McpError(-32602, 'Invalid HTTPS callback URL'); }
}

function callbackError(reason: string): McpError {
  // The OpenAI integration guide assigns -32015 to this error.
  return new McpError(-32015, 'CallbackEndpointError', { reason });
}

export async function eventSubscriptionId(
  userId: string, url: string, name: string, connectionId: string | null, projectId: string | null = null,
): Promise<string> {
  const canonicalArguments = projectId ? { project_id: projectId } : connectionId ? { connection_id: connectionId } : {};
  const digest = await hash(JSON.stringify([userId, url, name, canonicalArguments]));
  return `sub_${digest}`;
}

async function assertPrincipal(env: Env, principal: EventPrincipal): Promise<void> {
  const agent = await env.DB.prepare(`SELECT id FROM agents WHERE user_id=?1
    AND ${currentAccessTokenCondition('?1', '?2', '?3')}`)
    .bind(principal.userId, principal.grantId, principal.tokenHash).first();
  if (!agent || !await grantIsLive(env, principal.userId, principal.grantId)) {
    throw new McpError(-32024, 'SharedMind runtime is disconnected');
  }
}

async function assertConnection(env: Env, userId: string, connectionId: string | null): Promise<void> {
  if (!connectionId) return;
  const accessible = await env.DB.prepare(`SELECT 1 AS allowed FROM connections WHERE
    id=?1 AND state='active' AND (user_a_id=?2 OR user_b_id=?2)`).bind(connectionId, userId).first();
  if (!accessible) throw new McpError(-32024, 'Connection unavailable');
}

async function projectMembership(env: Env, userId: string, projectId: string): Promise<string | null> {
  const row = await env.DB.prepare('SELECT member_id FROM project_event_audience WHERE project_id=? AND user_id=?')
    .bind(projectId, userId).first<{ member_id: string | null }>();
  if (!row) throw new McpError(-32024, 'Project unavailable');
  return row.member_id;
}

async function verifyCallback(
  env: Env, principal: EventPrincipal, url: URL, urlHash: string, secret: string, secretHash: string, id: string,
): Promise<void> {
  const now = Date.now();
  const cached = await env.DB.prepare(`SELECT 1 AS verified FROM event_callback_verifications
    WHERE user_id=? AND url_hash=? AND secret_hash=? AND expires_at>?`)
    .bind(principal.userId, urlHash, secretHash, now).first();
  if (cached) return;

  const limit = await env.DB.prepare(`INSERT INTO event_verification_attempts (id,user_id,host_hash,attempted_at)
    SELECT ?1,?2,?3,?4
    WHERE (SELECT COUNT(*) FROM event_verification_attempts WHERE user_id=?2 AND attempted_at>?5)<?6
      AND (SELECT COUNT(*) FROM event_verification_attempts WHERE host_hash=?3 AND attempted_at>?5)<?7
      AND ${currentAccessTokenCondition('?2', '?8', '?9')}`)
    .bind(crypto.randomUUID(), principal.userId, await hash(url.hostname), now, now - 3_600_000,
      maxVerificationsPerHour, maxVerificationsPerHostHour, principal.grantId, principal.tokenHash).run();
  if (!limit.meta.changes) {
    await assertPrincipal(env, principal);
    throw new McpError(-32025, 'Callback verification limit reached', { limit: 'callback_verification' });
  }

  const challenge = nonce();
  const result = await postWebhook(env, {
    url: url.href,
    id: `msg_verification_${crypto.randomUUID()}`,
    subscriptionId: id,
    secrets: [secret],
    body: JSON.stringify({ type: 'verification', challenge }),
    verification: true,
  });
  if ('reason' in result) {
    const reason = ['timeout','tls_error','connection_refused'].includes(result.reason) ? result.reason : 'challenge_failed';
    throw callbackError(reason);
  }
  if (result.status < 200 || result.status >= 300 || typeof result.challenge !== 'string' ||
      !matchesChallenge(result.challenge, challenge) || Date.now() - now > 15_000) {
    const reason = result.status >= 500 ? 'http_5xx' : result.status >= 400 ? 'http_4xx' : 'challenge_failed';
    throw callbackError(reason);
  }

  await env.DB.prepare(`INSERT INTO event_callback_verifications (user_id,url_hash,secret_hash,expires_at)
    SELECT ?1,?2,?3,?4 WHERE ${currentAccessTokenCondition('?1', '?5', '?6')}
    ON CONFLICT(user_id,url_hash,secret_hash) DO UPDATE SET expires_at=excluded.expires_at`)
    .bind(principal.userId, urlHash, secretHash, Date.now() + verificationWindow, principal.grantId, principal.tokenHash).run();
}

async function subscribe(env: Env, principal: EventPrincipal, params: unknown) {
  const request = parsed(subscribeParams, params);
  const { name, connectionId, projectId } = eventFilter(request.name, request.arguments);
  if (request.delivery.mode !== 'webhook') {
    throw new McpError(-32026, 'Unsupported delivery mode', { feature: 'deliveryMode', value: request.delivery.mode });
  }
  await assertConnection(env, principal.userId, connectionId);
  const membership = projectId ? await projectMembership(env, principal.userId, projectId) : null;
  if (!transportConfigured(env)) throw callbackError('connection_refused');

  const url = validateDestination(request.delivery.url);
  let secret: string;
  try { secret = canonicalSecret(request.delivery.secret); }
  catch { throw new McpError(-32602, 'Invalid Standard Webhooks signing secret'); }

  const [id, urlHash, secretHash] = await Promise.all([
    eventSubscriptionId(principal.userId, url.href, name, connectionId, projectId), hash(url.href), hash(secret),
  ]);
  await verifyCallback(env, principal, url, urlHash, secret, secretHash, id);

  const [savedUrl, savedSecret] = await Promise.all([
    encrypt(url.href, env.CONTENT_KEY, `${id}/url`),
    encrypt(secret, env.CONTENT_KEY, `${id}/secret`),
  ]);
  await assertPrincipal(env, principal);
  const now = Date.now();
  const lifetime = Math.max(minimumLifetime, Math.min(maximumLifetime, request.ttlMs ?? defaultLifetime));
  const expiresAt = now + lifetime;

  const saved = await env.DB.prepare(`INSERT INTO event_subscriptions
      (id,user_id,grant_id,event_type,connection_id,callback_url,secret,secret_hash,active_since,expires_at,project_id,project_member_id)
    SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?14,?15
    WHERE ${currentAccessTokenCondition('?2', '?3', '?13')}
      AND (?5 IS NULL OR EXISTS (SELECT 1 FROM connections
        WHERE id=?5 AND state='active' AND (user_a_id=?2 OR user_b_id=?2)))
      AND (?14 IS NULL OR EXISTS (SELECT 1 FROM project_event_audience
        WHERE project_id=?14 AND user_id=?2 AND member_id IS ?15))
      AND (EXISTS (SELECT 1 FROM event_subscriptions WHERE id=?1 AND grant_id=?3 AND expires_at>?9)
        OR (SELECT COUNT(*) FROM event_subscriptions WHERE user_id=?2 AND grant_id=?3 AND expires_at>?9)<?11)
    ON CONFLICT(id) DO UPDATE SET
      grant_id=excluded.grant_id,
      previous_secret=CASE
        WHEN event_subscriptions.grant_id!=excluded.grant_id OR event_subscriptions.expires_at<=?9 THEN NULL
        WHEN event_subscriptions.secret_hash!=excluded.secret_hash THEN event_subscriptions.secret
        ELSE event_subscriptions.previous_secret END,
      rotate_until=CASE
        WHEN event_subscriptions.grant_id!=excluded.grant_id OR event_subscriptions.expires_at<=?9 THEN NULL
        WHEN event_subscriptions.secret_hash!=excluded.secret_hash THEN ?12
        ELSE event_subscriptions.rotate_until END,
      secret=CASE WHEN event_subscriptions.secret_hash=excluded.secret_hash
        THEN event_subscriptions.secret ELSE excluded.secret END,secret_hash=excluded.secret_hash,
      active_since=CASE WHEN event_subscriptions.grant_id=excluded.grant_id AND event_subscriptions.expires_at>?9
        THEN event_subscriptions.active_since ELSE excluded.active_since END,
      expires_at=excluded.expires_at RETURNING id`)
    .bind(id, principal.userId, principal.grantId, name, connectionId, savedUrl, savedSecret, secretHash, now,
      expiresAt, maxSubscriptions, now + previousKeyWindow, principal.tokenHash, projectId, membership).first();
  if (!saved) {
    await assertPrincipal(env, principal);
    await assertConnection(env, principal.userId, connectionId);
    if (projectId && await projectMembership(env, principal.userId, projectId) !== membership) {
      throw new McpError(-32024, 'Project unavailable');
    }
    throw new McpError(-32025, 'Subscription limit reached', { limit: 'subscriptions', max: maxSubscriptions });
  }
  return { id, refreshBefore: new Date(expiresAt).toISOString(), cursor: null, truncated: false };
}

export async function handleEventMethod(method: EventMethod, params: unknown, env: Env, principal: EventPrincipal) {
  if (method === 'events/list') {
    parsed(listParams, params);
    // Catalog discovery can occur before in-app profile creation.
    return { events: eventDefinitions };
  }
  await assertPrincipal(env, principal);
  if (method === 'events/subscribe') return subscribe(env, principal, params);

  const request = parsed(unsubscribeParams, params);
  const { name, connectionId, projectId } = eventFilter(request.name, request.arguments);
  if (request.delivery.mode !== undefined && request.delivery.mode !== 'webhook') {
    throw new McpError(-32026, 'Unsupported delivery mode', { feature: 'deliveryMode', value: request.delivery.mode });
  }
  const url = validateDestination(request.delivery.url);
  const id = await eventSubscriptionId(principal.userId, url.href, name, connectionId, projectId);
  const removed = await env.DB.prepare(`DELETE FROM event_subscriptions WHERE id=?1 AND user_id=?2 AND grant_id=?3
    AND ${currentAccessTokenCondition('?2', '?3', '?4')}`)
    .bind(id, principal.userId, principal.grantId, principal.tokenHash).run();
  if (!removed.meta.changes) await assertPrincipal(env, principal);
  return {};
}
