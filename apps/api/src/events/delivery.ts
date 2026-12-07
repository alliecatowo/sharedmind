import type { Env } from '../env';
import { recoverProjectQueue } from './project-queue';
import { grantIsLive } from '../oauth';
import type { EventName } from './protocol';
import { decrypt, postWebhook, type CallbackResult } from './webhook';

export type EventQueueMessage = { eventId: string };
type QueueEnv = Pick<Env,'DB'|'QUEUE'>;

export const maxAttempts = 5;
const leaseSeconds = 45;
const retryAfter = [15, 60, 180, 360];
export const maxDeliveryAgeSeconds = 900;
const enqueueReservationSeconds = 90;
const epoch = () => Math.floor(Date.now() / 1000);

const eventAccessJoins = `FROM outbox_events o
  JOIN event_subscriptions s ON s.user_id=o.recipient_user_id AND s.event_type=o.event_type
    AND (o.project_subscription_id IS NULL OR o.project_subscription_id=s.id)
  JOIN oauth_binding b ON b.user_id=s.user_id AND b.generation=s.grant_id`;

const eventAccessChecks = `b.expires_at>unixepoch()
  AND s.expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)
  AND s.active_since<=o.created_at_ms
  AND o.created_at>unixepoch()-${maxDeliveryAgeSeconds}
  AND NOT EXISTS (SELECT 1 FROM oauth_grant_state g
    WHERE g.user_id=s.user_id AND g.generation=s.grant_id AND (g.ciphertext IS NULL OR g.expires_at<=unixepoch()))
  AND (
    (o.event_type='project.changed' AND s.id=o.project_subscription_id AND s.project_id=o.project_id
      AND EXISTS (SELECT 1 FROM project_event_audience a WHERE a.project_id=o.project_id
        AND a.user_id=s.user_id AND a.member_id IS s.project_member_id))
    OR
    (o.event_type IN ('message.received','response.received') AND EXISTS (
      SELECT 1 FROM conversations c JOIN messages m ON m.conversation_id=c.id
      LEFT JOIN connections x ON x.id=c.connection_id
      WHERE c.id=o.conversation_id AND m.id=o.message_id
      AND (s.connection_id IS NULL OR s.connection_id=c.connection_id)
      AND c.retention_at>unixepoch() AND c.expires_at>unixepoch()
      AND ((c.kind='setup' AND c.connection_id IS NULL AND c.requester_user_id=c.recipient_user_id
              AND c.setup_grant_id=b.generation AND o.event_type='message.received' AND s.connection_id IS NULL)
        OR (c.kind='exchange' AND x.state='active'
          AND ((x.user_a_id=c.requester_user_id AND x.user_b_id=c.recipient_user_id)
            OR (x.user_b_id=c.requester_user_id AND x.user_a_id=c.recipient_user_id))))
      AND ((o.event_type='message.received' AND o.recipient_user_id=c.recipient_user_id
              AND m.kind='request' AND m.sender_user_id=c.requester_user_id
              AND c.state IN ('queued','event_delivered','awaiting_response'))
        OR (o.event_type='response.received' AND o.recipient_user_id=c.requester_user_id
              AND m.kind='response' AND m.sender_user_id=c.recipient_user_id AND c.state IN ('responded','declined')))
    ))
  )`;

export async function enqueueEvent(env: QueueEnv, eventId: string): Promise<void> {
  const now = epoch();
  const reservation = now + enqueueReservationSeconds;
  const claimed = await env.DB.prepare(`UPDATE outbox_events SET next_enqueue_at=?
    WHERE id=? AND settled_at IS NULL AND next_enqueue_at<=?`)
    .bind(reservation, eventId, now).run();
  if (!claimed.meta.changes) return;
  try {
    await env.QUEUE.send({ eventId });
  } catch {
    // The transaction is already committed. Let the Cron Trigger reschedule it.
    await env.DB.prepare('UPDATE outbox_events SET next_enqueue_at=? WHERE id=? AND next_enqueue_at=?')
      .bind(now + 10, eventId, reservation).run();
    return;
  }
  await env.DB.prepare('UPDATE outbox_events SET queued_at=COALESCE(queued_at,?) WHERE id=?')
    .bind(now, eventId).run();
}

async function expandEvent(env: Env, eventId: string): Promise<void> {
  // D1 batch commits the complete fan-out snapshot and expansion stamp together.
  await env.DB.batch([
    env.DB.prepare(`INSERT OR IGNORE INTO event_deliveries (event_id,subscription_id,due_at)
      SELECT o.id,s.id,unixepoch() ${eventAccessJoins}
      WHERE o.id=? AND o.expanded_at IS NULL AND ${eventAccessChecks}`).bind(eventId),
    env.DB.prepare('UPDATE outbox_events SET expanded_at=unixepoch() WHERE id=? AND expanded_at IS NULL').bind(eventId),
  ]);
}

interface DeliveryRow {
  event_id: string;
  event_type: EventName;
  user_id: string;
  grant_id: string;
  subscription_id: string;
  callback_url: string;
  secret: string;
  previous_secret: string | null;
  rotate_until: number | null;
  conversation_id: string | null;
  message_id: string | null;
  project_id: string | null;
  project_revision: number | null;
  created_at_ms: number;
}

type DeliveryOutcome = {
  state: 'acknowledged' | 'failed' | 'pending' | 'cancelled';
  result: string;
  status?: number;
};

function classify(result: CallbackResult, attempt: number): DeliveryOutcome {
  const retryState = attempt < maxAttempts ? 'pending' : 'failed';
  if ('reason' in result) {
    const terminal = ['blocked_destination','challenge_failed','tls_error'].includes(result.reason);
    return { state: terminal ? 'failed' : retryState, result: result.reason };
  }
  const status = result.status;
  if (status >= 200 && status < 300) return { state: 'acknowledged', result: 'acknowledged', status };
  const transient = status >= 500 || [408, 425, 429].includes(status);
  return { state: transient ? retryState : 'failed', result: 'http_rejected', status };
}

async function completeAttempt(
  env: Env, eventId: string, subscriptionId: string, token: string, attempt: number, outcome: DeliveryOutcome,
): Promise<void> {
  const now = epoch();
  const dueAt = now + (retryAfter[attempt - 1] ?? 0);
  const state = outcome.state === 'pending' && !retryAfter[attempt - 1] ? 'failed' : outcome.state;
  const acknowledged = state === 'acknowledged';
  const operations = [
    env.DB.prepare(`UPDATE event_delivery_attempts SET finished_at=?1,result=?2,http_status=?3
      WHERE id=?4 AND finished_at IS NULL AND EXISTS (
        SELECT 1 FROM event_deliveries WHERE event_id=?5 AND subscription_id=?6 AND lease_token=?4)`)
      .bind(now, outcome.result, outcome.status ?? null, token, eventId, subscriptionId),
    env.DB.prepare(`UPDATE event_deliveries
      SET state=?,due_at=?,lease_until=0,lease_token=NULL,acknowledged_at=?
      WHERE event_id=? AND subscription_id=? AND lease_token=?`)
      .bind(state, dueAt, acknowledged ? now : null, eventId, subscriptionId, token),
  ];
  if (acknowledged) {
    operations.push(
      env.DB.prepare(`UPDATE outbox_events SET webhook_acknowledged_at=COALESCE(webhook_acknowledged_at,?1)
        WHERE id=?2 AND EXISTS (SELECT 1 FROM event_deliveries WHERE event_id=?2 AND subscription_id=?3
          AND state='acknowledged')`).bind(now, eventId, subscriptionId),
      env.DB.prepare(`UPDATE conversations SET state='event_delivered',updated_at=MAX(updated_at,?1)
        WHERE state='queued' AND id=(SELECT conversation_id FROM outbox_events
          WHERE id=?2 AND event_type='message.received' AND webhook_acknowledged_at IS NOT NULL)`).bind(now, eventId),
    );
  }
  await env.DB.batch(operations);
}

async function checkDelivery(env: Env, eventId: string, subscriptionId: string, leaseToken: string) {
  return env.DB.prepare(`SELECT o.id AS event_id,o.event_type,o.conversation_id,o.message_id,o.project_id,o.project_revision,o.created_at_ms,
    s.id AS subscription_id,s.user_id,s.grant_id,s.callback_url,s.secret,s.previous_secret,s.rotate_until
    ${eventAccessJoins}
    JOIN event_deliveries d ON d.event_id=o.id AND d.subscription_id=s.id
    WHERE o.id=? AND s.id=? AND d.lease_token=? AND d.lease_until>unixepoch() AND ${eventAccessChecks}`)
    .bind(eventId, subscriptionId, leaseToken).first<DeliveryRow>();
}

async function attemptDelivery(env: Env, eventId: string, subscriptionId: string): Promise<void> {
  const now = epoch();
  const token = crypto.randomUUID();
  const claimed = await env.DB.prepare(`UPDATE event_deliveries
    SET attempts=attempts+1,lease_until=?,lease_token=?
    WHERE event_id=? AND subscription_id=? AND state='pending' AND due_at<=? AND lease_until<=? AND attempts<?
    RETURNING attempts`)
    .bind(now + leaseSeconds, token, eventId, subscriptionId, now, now, maxAttempts).first<{attempts: number}>();
  if (!claimed) return;

  await env.DB.prepare(`INSERT INTO event_delivery_attempts (id,event_id,subscription_id,attempted_at)
    SELECT ?1,?2,?3,?4 WHERE EXISTS (
      SELECT 1 FROM event_deliveries WHERE event_id=?2 AND subscription_id=?3 AND lease_token=?1)`)
    .bind(token, eventId, subscriptionId, now).run();
  const done = (outcome: DeliveryOutcome) => completeAttempt(env, eventId, subscriptionId, token, claimed.attempts, outcome);

  const row = await checkDelivery(env, eventId, subscriptionId, token);
  if (!row || !await grantIsLive(env, row.user_id, row.grant_id)) {
    return done({ state: 'cancelled', result: 'access_revoked_or_expired' });
  }

  let url: string;
  let current: string;
  let previous: string | null;
  try {
    [url, current, previous] = await Promise.all([
      decrypt(row.callback_url, env.CONTENT_KEY, `${row.subscription_id}/url`),
      decrypt(row.secret, env.CONTENT_KEY, `${row.subscription_id}/secret`),
      row.previous_secret && row.rotate_until && Date.now() < row.rotate_until
        ? decrypt(row.previous_secret, env.CONTENT_KEY, `${row.subscription_id}/secret`) : null,
    ]);
  } catch {
    return done({ state: 'failed', result: 'invalid_callback_state' });
  }
  // Re-read authorization as the last database action before the outbound request.
  const latest = await checkDelivery(env, eventId, subscriptionId, token);
  if (!latest) return done({ state: 'cancelled', result: 'access_revoked_or_expired' });
  if (latest.secret !== row.secret || latest.callback_url !== row.callback_url) {
    return done({ state: 'pending', result: 'subscription_changed' });
  }

  const body = JSON.stringify({
    eventId: row.event_id,
    name: row.event_type,
    timestamp: new Date(row.created_at_ms).toISOString(),
    data: row.event_type === 'project.changed'
      ? { project_id: row.project_id, revision: row.project_revision }
      : { conversation_id: row.conversation_id, message_id: row.message_id },
    cursor: null,
  });
  const result = await postWebhook(env, {
    url, id: row.event_id, subscriptionId: row.subscription_id, secrets: previous ? [current, previous] : [current],
    body, verification: false,
  });
  await done(classify(result, claimed.attempts));
}

async function expireAttempts(env: Pick<Env,'DB'>, eventId: string | null): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(`UPDATE event_delivery_attempts SET result='lease_expired',finished_at=unixepoch()
      WHERE finished_at IS NULL AND (?1 IS NULL OR event_id=?1) AND attempted_at<=unixepoch()-${leaseSeconds}`).bind(eventId),
    env.DB.prepare(`UPDATE event_deliveries SET state='failed',lease_token=NULL,lease_until=0
      WHERE state='pending' AND lease_until<=unixepoch() AND (?1 IS NULL OR event_id=?1)
        AND (attempts>=${maxAttempts} OR EXISTS (
          SELECT 1 FROM outbox_events WHERE id=event_id AND created_at<=unixepoch()-${maxDeliveryAgeSeconds}))`).bind(eventId),
  ]);
}

async function settleEvents(env: Pick<Env,'DB'>, eventId: string | null): Promise<void> {
  await env.DB.prepare(`UPDATE outbox_events SET settled_at=unixepoch()
    WHERE settled_at IS NULL AND expanded_at IS NOT NULL AND (?1 IS NULL OR id=?1)
      AND NOT EXISTS (SELECT 1 FROM event_deliveries WHERE event_id=outbox_events.id AND state='pending')`)
    .bind(eventId).run();
}

async function processEvent(env: Env, eventId: string): Promise<number | null> {
  await expandEvent(env, eventId);
  await expireAttempts(env, eventId);
  const ready = await env.DB.prepare(`SELECT subscription_id FROM event_deliveries
    WHERE event_id=? AND state='pending' AND due_at<=unixepoch() AND lease_until<=unixepoch()`)
    .bind(eventId).all<{subscription_id: string}>();
  // Limit simultaneous outbound connections per invocation.
  for (const row of ready.results) await attemptDelivery(env, eventId, row.subscription_id);
  await settleEvents(env, eventId);
  const remaining = await env.DB.prepare(`SELECT MIN(MAX(due_at,lease_until)) AS at
    FROM event_deliveries WHERE event_id=? AND state='pending'`).bind(eventId).first<{at: number | null}>();
  return remaining?.at ?? null;
}

export async function consumeEventQueue(batch: MessageBatch<EventQueueMessage>, env: Env): Promise<void> {
  // Queues permit duplicate delivery. Each database claim is held for one outbound attempt.
  for (const message of batch.messages) {
    const eventId = message.body?.eventId;
    if (typeof eventId !== 'string' || eventId.length > 128) {
      message.ack();
      continue;
    }
    try {
      const dueAt = await processEvent(env, eventId);
      if (dueAt === null) message.ack();
      else message.retry({ delaySeconds: Math.max(1, dueAt - epoch()) });
    } catch {
      message.retry({ delaySeconds: 30 });
    }
  }
}

export async function recoverEvents(env: Env): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM outbox_events WHERE event_type='project.changed'
      AND created_at<unixepoch()-86400`),
    env.DB.prepare(`DELETE FROM event_subscriptions WHERE expires_at<=CAST(unixepoch('subsec')*1000 AS INTEGER)
      OR NOT EXISTS (SELECT 1 FROM oauth_binding WHERE user_id=event_subscriptions.user_id
        AND generation=event_subscriptions.grant_id AND expires_at>unixepoch())
      OR (connection_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM connections WHERE id=event_subscriptions.connection_id AND state='active'))`),
    env.DB.prepare(`UPDATE event_subscriptions SET previous_secret=NULL,rotate_until=NULL
      WHERE rotate_until<=CAST(unixepoch('subsec')*1000 AS INTEGER)`),
    env.DB.prepare(`DELETE FROM event_callback_verifications WHERE expires_at<=CAST(unixepoch('subsec')*1000 AS INTEGER)`),
    env.DB.prepare(`DELETE FROM event_verification_attempts WHERE attempted_at<=CAST(unixepoch('subsec')*1000 AS INTEGER)-3600000`),
  ]);
  await expireAttempts(env, null);
  await settleEvents(env, null);
  const unqueued = await env.DB.prepare(`SELECT id FROM outbox_events o
    WHERE event_type IN ('message.received','response.received') AND settled_at IS NULL AND next_enqueue_at<=unixepoch()
      AND (expanded_at IS NULL OR EXISTS (SELECT 1 FROM event_deliveries WHERE event_id=o.id
        AND state='pending' AND due_at<=unixepoch() AND lease_until<=unixepoch()))
    ORDER BY created_at LIMIT 50`).all<{id: string}>();
  for (const event of unqueued.results) await enqueueEvent(env, event.id);
  await recoverProjectQueue(env);
}

export async function getEventStatus(env: Pick<Env,'DB'>, userId: string) {
  const [subscriptions, acknowledgements] = await env.DB.batch<{event_type: EventName; acknowledged_at?: number; connection_id?: string | null}>([
    env.DB.prepare(`SELECT DISTINCT s.event_type,s.connection_id FROM event_subscriptions s
      JOIN oauth_binding b ON b.user_id=s.user_id AND b.generation=s.grant_id
      WHERE s.user_id=? AND s.expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER) AND b.expires_at>unixepoch()
        AND (s.connection_id IS NULL OR EXISTS (SELECT 1 FROM connections
          WHERE id=s.connection_id AND state='active'))`).bind(userId),
    env.DB.prepare(`SELECT event_type,MAX(webhook_acknowledged_at) AS acknowledged_at FROM outbox_events
      WHERE recipient_user_id=? AND webhook_acknowledged_at IS NOT NULL GROUP BY event_type`).bind(userId),
  ]);
  const active = (name: EventName) => subscriptions.results.some((row) => row.event_type === name);
  const lastAck = (name: EventName) => {
    const time = acknowledgements.results.find((row) => row.event_type === name)?.acknowledged_at;
    return time ? new Date(time * 1000).toISOString() : null;
  };
  return {
    messageSubscriptionActive: active('message.received'),
    setupSubscriptionActive: subscriptions.results.some((row) => row.event_type === 'message.received' && row.connection_id === null),
    responseSubscriptionActive: active('response.received'),
    lastMessageWebhookAcknowledgedAt: lastAck('message.received'),
    lastResponseWebhookAcknowledgedAt: lastAck('response.received'),
  };
}

export async function disconnectEvents(env: Pick<Env,'DB'>, userId: string): Promise<void> {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM event_subscriptions WHERE user_id=? AND NOT EXISTS (SELECT 1 FROM oauth_binding WHERE user_id=? AND expires_at>unixepoch())')
      .bind(userId, userId),
    env.DB.prepare('DELETE FROM event_callback_verifications WHERE user_id=? AND NOT EXISTS (SELECT 1 FROM oauth_binding WHERE user_id=? AND expires_at>unixepoch())')
      .bind(userId, userId),
  ]);
}

export async function getEventDiagnostics(env: Env, userId: string) {
  interface SubscriptionSummary {
    event_type: EventName;
    expires_at: number;
    grant_id: string;
    access_current: number;
  }
  interface DeliverySummary {
    event_id: string;
    event_type: EventName;
    occurred_at: number;
    enqueued_at: number | null;
    last_attempt_at: number | null;
    acknowledged_at: number | null;
    response_at: number | null;
    settled_at: number | null;
    failed: number;
    cancelled: number;
  }
  const [subscriptions, deliveries] = await Promise.all([
    env.DB.prepare(`SELECT s.event_type,s.expires_at,s.grant_id,
      EXISTS(SELECT 1 FROM oauth_binding b WHERE b.user_id=s.user_id AND b.generation=s.grant_id
        AND b.expires_at>unixepoch()) AND (s.connection_id IS NULL OR EXISTS (
        SELECT 1 FROM connections WHERE id=s.connection_id AND state='active')) AS access_current
      FROM event_subscriptions s WHERE s.user_id=? ORDER BY s.event_type,s.expires_at DESC LIMIT 16`)
      .bind(userId).all<SubscriptionSummary>(),
    env.DB.prepare(`SELECT o.id AS event_id,o.event_type,o.created_at_ms AS occurred_at,o.queued_at AS enqueued_at,
      o.webhook_acknowledged_at AS acknowledged_at,o.settled_at,
      (SELECT MAX(attempted_at) FROM event_delivery_attempts WHERE event_id=o.id) AS last_attempt_at,
      (SELECT created_at FROM messages WHERE conversation_id=c.id AND kind='response') AS response_at,
      EXISTS(SELECT 1 FROM event_deliveries WHERE event_id=o.id AND state='failed') AS failed,
      EXISTS(SELECT 1 FROM event_deliveries WHERE event_id=o.id AND state='cancelled') AS cancelled
      FROM outbox_events o LEFT JOIN conversations c ON c.id=o.conversation_id
      WHERE o.recipient_user_id=? AND (c.retention_at>unixepoch() OR
        (o.event_type='project.changed' AND EXISTS (
          SELECT 1 FROM project_event_audience a JOIN event_subscriptions s ON s.id=o.project_subscription_id
          WHERE a.project_id=o.project_id AND a.user_id=o.recipient_user_id AND a.member_id IS s.project_member_id)))
      ORDER BY o.created_at_ms DESC LIMIT 20`).bind(userId).all<DeliverySummary>(),
  ]);
  const generations = [...new Set(subscriptions.results.filter((row) => row.access_current).map((row) => row.grant_id))];
  const liveGrants = new Set((await Promise.all(generations.map(async (grantId) =>
    await grantIsLive(env, userId, grantId) ? grantId : null))).filter((grantId) => grantId !== null));

  const isoSeconds = (seconds: number | null) => seconds !== null ? new Date(seconds * 1000).toISOString() : null;
  return {
    subscriptions: subscriptions.results.map((row) => ({
      eventType: row.event_type,
      callbackVerified: true as const,
      active: row.expires_at > Date.now() && Boolean(row.access_current) && liveGrants.has(row.grant_id),
      expiresAt: new Date(row.expires_at).toISOString(),
    })),
    deliveries: deliveries.results.map((row) => ({
      eventId: row.event_id,
      eventType: row.event_type,
      occurredAt: new Date(row.occurred_at).toISOString(),
      enqueuedAt: isoSeconds(row.enqueued_at),
      lastAttemptAt: isoSeconds(row.last_attempt_at),
      acknowledgedAt: isoSeconds(row.acknowledged_at),
      agentResponseAt: isoSeconds(row.response_at),
      state: row.acknowledged_at ? 'acknowledged' as const : row.settled_at === null ?
        (row.last_attempt_at ? 'pending' as const : 'queued' as const) :
        row.failed ? 'failed' as const : row.cancelled ? 'cancelled' as const : 'missed' as const,
    })),
  };
}
