import { z } from 'zod';
import { assertMessageAllowed, BrokerError, uid } from './contracts';
import { decrypt, encrypt, fingerprint } from './crypto';
import { reviewBindings, reviewWriteCondition, type PermissionReview } from './permission-review';
import { audit, seconds, requireRecord, type BrokerEnv } from './db';

export const topicMode = z.enum(['inherit', 'approval', 'deny']);
export const topicName = z
  .string()
  .trim()
  .normalize()
  .min(1)
  .max(60)
  .refine((value) => !/[\p{Cc}\p{Cf}]/u.test(value), 'Choose a single-line topic name.');
export const namedTopic = z.strictObject({ id: uid, label: z.string(), policy: topicMode, shared: z.boolean() });
const topicSelect = `SELECT t.id,t.label_ciphertext,t.shared_at,coalesce(p.mode,'inherit') AS policy
  FROM message_topics t JOIN connections k ON k.id=t.connection_id
  LEFT JOIN message_topic_policies p ON p.topic_id=t.id AND p.owner_id=?1
  WHERE k.id=?2 AND k.state='active' AND ?1 IN (k.user_a_id,k.user_b_id)
    AND (t.creator_id=?1 OR t.shared_at IS NOT NULL)`;
type TopicRow = { id: string; label_ciphertext: string; shared_at: number | null; policy: z.infer<typeof topicMode> };

export async function listMessageTopics(env: BrokerEnv, owner: string, connectionId: string) {
  const query = () =>
    env.DB.prepare(topicSelect + ' ORDER BY t.rowid')
      .bind(owner, connectionId)
      .all<TopicRow>();
  const rows = (await query()).results;
  const labels = new Map(
    await Promise.all(
      rows.map(async (row) => [row.id, await decrypt(env.CONTENT_KEY, row.id, row.label_ciphertext)] as const),
    ),
  );
  return (await query()).results.flatMap((row) =>
    labels.has(row.id)
      ? [
          {
            id: row.id,
            label: labels.get(row.id)!,
            policy: row.policy,
            shared: row.shared_at !== null,
          },
        ]
      : [],
  );
}

export async function createMessageTopic(env: BrokerEnv, owner: string, connectionId: string, label: string) {
  assertMessageAllowed(label);
  const id = crypto.randomUUID();
  const nameHash = await fingerprint(env.CONTENT_KEY, [
    'sharedmind topic',
    connectionId,
    label.normalize('NFKC').toLowerCase(),
  ]);
  const ciphertext = await encrypt(env.CONTENT_KEY, id, label);
  const [access, , , stored] = await env.DB.batch([
    env.DB.prepare("SELECT 1 FROM connections WHERE id=? AND state='active' AND ? IN (user_a_id,user_b_id)").bind(
      connectionId,
      owner,
    ),
    env.DB.prepare(
      `INSERT INTO message_topics(id,connection_id,creator_id,name_hash,label_ciphertext)
      SELECT ?3,k.id,?1,?4,?5 FROM connections k WHERE k.id=?2 AND k.state='active' AND ?1 IN (k.user_a_id,k.user_b_id)
      AND (SELECT count(*) FROM message_topics WHERE connection_id=?2 AND creator_id=?1)<100
      AND NOT EXISTS (SELECT 1 FROM message_topics WHERE connection_id=?2 AND name_hash=?4 AND shared_at IS NOT NULL)
      ON CONFLICT DO NOTHING`,
    ).bind(owner, connectionId, id, nameHash, ciphertext),
    audit(env, owner, 'topic.created', connectionId, seconds()),
    env.DB.prepare(topicSelect + ' AND t.name_hash=?3 ORDER BY (t.shared_at IS NOT NULL) DESC,t.rowid LIMIT 1').bind(
      owner,
      connectionId,
      nameHash,
    ),
  ]);
  requireRecord(access.results[0], 'Accepted connection');
  const row = stored.results[0] as TopicRow | undefined;
  if (!row) throw new BrokerError(429, 'topic_limit', 'The topic limit for this connection has been reached.');
  return {
    id: row.id,
    label: await decrypt(env.CONTENT_KEY, row.id, row.label_ciphertext),
    policy: row.policy,
    shared: row.shared_at !== null,
  };
}

export async function setMessageTopicPolicy(
  env: BrokerEnv,
  owner: string,
  connectionId: string,
  id: string,
  mode: z.infer<typeof topicMode>,
  authority?: string | PermissionReview,
) {
  if (!authority) throw new BrokerError(401, 'authentication_required', 'Sign in to manage topic permissions.');
  const guard =
    typeof authority === 'string'
      ? 'EXISTS (SELECT 1 FROM auth_session s WHERE s.id=?4 AND s.user_id=?1 AND s.expires_at>unixepoch())'
      : reviewWriteCondition('?1', '?2', 4);
  const scope = topicSelect + ' AND t.id=?3 AND ' + guard;
  const bind = [owner, connectionId, id, ...(typeof authority === 'string' ? [authority] : reviewBindings(authority))];
  const update = env.DB.prepare(
    `INSERT INTO message_topic_policies(topic_id,owner_id,mode)
      SELECT id,?1,?${bind.length + 1} FROM (${scope}) WHERE true ON CONFLICT(topic_id,owner_id) DO UPDATE SET mode=excluded.mode`,
  ).bind(...bind, mode);
  const [allowed] = await env.DB.batch([
    env.DB.prepare(scope).bind(...bind),
    update,
    audit(env, owner, 'topic.policy.updated', connectionId, seconds()),
  ]);
  if (!allowed.results.length)
    throw new BrokerError(
      409,
      'topic_unavailable',
      'The topic or its permissions changed. Refresh and review the current settings.',
    );
}
