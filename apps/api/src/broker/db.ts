import type { Env } from '../env';
import { BrokerError } from './contracts';

export type BrokerEnv = Pick<Env, 'DB' | 'QUEUE' | 'CONTENT_KEY' | 'ORIGIN' | 'SEARCH_EMBEDDINGS' | 'SEARCH_LIMITER' | 'SEARCH_QUERY_LIMITER'>;

export const seconds = () => Math.floor(Date.now() / 1_000);
export const date = (value: number) => new Date(value * 1_000).toISOString();
export const optionalDate = (value: number | null) => value === null ? null : date(value);
export const openStates = "('queued', 'event_delivered', 'awaiting_response', 'awaiting_approval', 'failed')";
export const replyStates = "('queued', 'event_delivered', 'awaiting_response', 'failed')";
export const activeRelationship = `(
  c.kind = 'setup' OR EXISTS (
    SELECT 1 FROM connections k WHERE k.id = c.connection_id AND k.state = 'active'
      AND ((k.user_a_id = c.requester_user_id AND k.user_b_id = c.recipient_user_id)
        OR (k.user_b_id = c.requester_user_id AND k.user_a_id = c.recipient_user_id))
  )
)`;
export const currentPolicy = `COALESCE((SELECT NULLIF(p.mode,'inherit') FROM message_topic_policies p
  WHERE p.topic_id=c.named_topic_id AND p.owner_id=c.recipient_user_id), (
  SELECT CASE WHEN c.request_format='custom' AND p.other='deny' THEN 'deny'
    ELSE CASE c.topic WHEN 'food' THEN p.food WHEN 'hobbies' THEN p.hobbies
      WHEN 'entertainment' THEN p.entertainment ELSE p.other END END
  FROM connection_policies p WHERE p.connection_id = c.connection_id AND p.owner_user_id = c.recipient_user_id
), CASE WHEN c.request_format='custom' OR c.topic='other' THEN 'deny' ELSE 'approval' END)`;

// The caller matches the predecessor to the current accepted pair and connection.
export const readablePredecessor = `p.kind='exchange' AND p.retention_at>unixepoch()
  AND p.state NOT IN ('cancelled','expired') AND (p.expires_at>unixepoch() OR p.state IN ('responded','declined'))`;

export function requireRecord<T>(row: T | null | undefined, resource: string): T {
  if (row === null || row === undefined) throw new BrokerError(404, 'not_found', `${resource} was not found.`);
  return row;
}

export function audit(env: BrokerEnv, userId: string, action: string, entityId: string, now: number, onlyAfterChanges = true) {
  const condition = onlyAfterChanges ? ' WHERE changes() > 0' : '';
  return env.DB.prepare(`INSERT INTO broker_audit (id, actor_user_id, action, entity_id, created_at) SELECT ?, ?, ?, ?, ?${condition}`)
    .bind(crypto.randomUUID(), userId, action, entityId, now);
}
