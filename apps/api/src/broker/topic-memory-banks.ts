import { z } from 'zod';
import { currentAccessTokenCondition } from '../token-ledger';
import { BrokerError, uid } from './contracts';
import { readablePredecessor, type BrokerEnv } from './db';
import type { AssistantReadProof } from './memory-access';

export const topicFilingChoice = z.strictObject({ connectionId: uid, topicId: uid, bankId: uid.nullable() });
export const topicFilingRoutes = z.strictObject({ routes: z.array(z.strictObject({ topicId: uid, bankId: uid })) });
type Access = { channel: 'website'; sessionId?: string } | { channel: 'assistant'; oauth?: AssistantReadProof };
function authorization(access: Access, start: number) {
  if (access.channel === 'assistant' && access.oauth)
    return {
      sql: currentAccessTokenCondition('?1', `?${start}`, `?${start + 1}`),
      args: [access.oauth.generation, access.oauth.tokenHash],
    };
  if (access.channel === 'website' && access.sessionId)
    return {
      sql: `EXISTS (SELECT 1 FROM auth_session s WHERE s.user_id=?1 AND s.id=?${start} AND s.expires_at>unixepoch())`,
      args: [access.sessionId],
    };
  throw new BrokerError(401, 'authentication_required', 'Use your current SharedMind authorization.');
}

const accessibleTopic = `FROM message_topics t JOIN connections k ON k.id=t.connection_id
  WHERE k.state='active' AND ?1 IN (k.user_a_id,k.user_b_id) AND (t.creator_id=?1 OR t.shared_at IS NOT NULL)`;

export async function listTopicFiling(env: BrokerEnv, owner: string, connectionId: string, access: Access) {
  const auth = authorization(access, 3);
  const rows = await env.DB.prepare(
    `SELECT r.topic_id AS topicId,r.bank_id AS bankId
    FROM topic_memory_banks r JOIN memory_banks b ON b.id=r.bank_id AND b.owner_user_id=r.owner_user_id
    WHERE r.owner_user_id=?1 AND r.topic_id IN (SELECT t.id ${accessibleTopic} AND k.id=?2)
      AND ${auth.sql} ${access.channel === 'assistant' ? 'AND b.assistant_visible=1' : ''}`,
  )
    .bind(owner, connectionId, ...auth.args)
    .all<{ topicId: string; bankId: string }>();
  return { routes: rows.results };
}

export async function setTopicFiling(
  env: BrokerEnv,
  owner: string,
  choice: z.infer<typeof topicFilingChoice>,
  access: Access,
) {
  const auth = authorization(access, 5);
  const scope = `SELECT t.id ${accessibleTopic} AND t.id=?3 AND k.id=?2 AND ${auth.sql}
    AND (?4 IS NULL OR EXISTS (SELECT 1 FROM memory_banks b WHERE b.owner_user_id=?1 AND b.id=?4
    ${access.channel === 'assistant' ? 'AND b.assistant_visible=1' : ''}))`;
  const args = [owner, choice.connectionId, choice.topicId, choice.bankId, ...auth.args];
  const write =
    choice.bankId === null
      ? env.DB.prepare(`DELETE FROM topic_memory_banks WHERE owner_user_id=?1 AND topic_id IN (${scope})`)
      : env.DB.prepare(`INSERT INTO topic_memory_banks(owner_user_id,topic_id,bank_id)
        SELECT ?1,id,?4 FROM (${scope}) WHERE true
        ON CONFLICT(owner_user_id,topic_id) DO UPDATE SET bank_id=excluded.bank_id`);
  const [allowed] = await env.DB.batch([env.DB.prepare(scope).bind(...args), write.bind(...args)]);
  if (!allowed.results.length) throw new BrokerError(404, 'not_found', 'The topic or destination is unavailable.');
  return { saved: true };
}

export type FilingContext = { conversationId?: string; topicId?: string };

// Only an explicit save supplies a context. Both statements that create the note and
// choose its destination use this live scope within the same D1 transaction.
export function filingTopicQuery(context: FilingContext, parameter: string) {
  if (context.topicId) return `SELECT t.id ${accessibleTopic} AND t.id=${parameter}`;
  return `SELECT p.named_topic_id FROM conversations p JOIN connections k ON k.id=p.connection_id
    WHERE p.id=${parameter} AND ${readablePredecessor} AND k.state='active' AND ?1 IN (p.requester_user_id,p.recipient_user_id)
    AND ((p.requester_user_id=k.user_a_id AND p.recipient_user_id=k.user_b_id)
      OR (p.requester_user_id=k.user_b_id AND p.recipient_user_id=k.user_a_id))`;
}
