import { containsRestrictedMessage, messageReviewReasons } from '../../../../shared/message-review';
import { z } from 'zod';
import { currentAccessTokenCondition } from '../token-ledger';
import { BrokerError, uid, userText } from './contracts';
import { decrypt } from './crypto';
import { audit, optionalDate, requireRecord, seconds, type BrokerEnv } from './db';
import { reviewBindings, reviewWriteCondition, type PermissionReview } from './permission-review';
import type { AssistantReadProof } from './memory-access';

export const channelSettingsInput = z.discriminatedUnion('enabled', [
  z.strictObject({ enabled: z.literal(true), maxTurns: z.literal([4, 8, 12]), durationHours: z.literal([1, 8, 24]).nullable() }),
  z.strictObject({ enabled: z.literal(false) }),
]);
export const channelTurnInput = z.strictObject({
  messageId: uid.describe('The incoming message that this turn answers. Retries use this same ID and wording.'),
  text: userText, finish: z.boolean().describe('True for a final message that closes this exchange.'),
});
export const channelContext = z.strictObject({
  canReply: z.boolean(), remainingTurns: z.number().int(), expiresAt: z.iso.datetime(),
  transcript: z.array(z.strictObject({ speaker: z.enum(['you', 'peer']), text: z.string() })),
});
type Settings = z.infer<typeof channelSettingsInput>;

const settingJoins = `
  LEFT JOIN unattended_settings a ON a.connection_id=k.id AND a.owner_id=k.user_a_id AND (a.expires_at IS NULL OR a.expires_at>unixepoch())
  LEFT JOIN unattended_settings b ON b.connection_id=k.id AND b.owner_id=k.user_b_id AND (b.expires_at IS NULL OR b.expires_at>unixepoch())`;

export async function getChannelSettings(env: BrokerEnv, owner: string, connectionId: string) {
  const row = requireRecord(await env.DB.prepare(`SELECT
      CASE ?1 WHEN k.user_a_id THEN a.expires_at ELSE b.expires_at END AS expires_at,
      CASE ?1 WHEN k.user_a_id THEN a.revision ELSE b.revision END AS mine,
      CASE ?1 WHEN k.user_a_id THEN b.revision ELSE a.revision END AS theirs,
      CASE ?1 WHEN k.user_a_id THEN a.max_turns ELSE b.max_turns END AS max_turns
    FROM connections k ${settingJoins}
    WHERE k.id=?2 AND ?1 IN (k.user_a_id,k.user_b_id) AND k.state='active'`)
    .bind(owner, connectionId).first<{ expires_at: number|null; mine: string|null; theirs: string|null; max_turns: number|null }>(), 'Connection');
  return { enabled: !!row.mine, peerEnabled: !!row.theirs, active: !!row.mine && !!row.theirs,
    maxTurns: row.max_turns ?? 4, expiresAt: optionalDate(row.expires_at) };
}

export async function setChannelSettings(env: BrokerEnv, owner: string, authority: string | PermissionReview | undefined, id: string, input: Settings) {
  if (!authority) throw new BrokerError(401, 'authentication_required', 'Sign in to manage unattended messaging.');
  const website = typeof authority === 'string';
  const condition = website
    ? 'EXISTS (SELECT 1 FROM auth_session s WHERE s.id=?3 AND s.user_id=?1 AND s.expires_at>unixepoch())'
    : reviewWriteCondition('?1', '?2', 3);
  const scope = `SELECT k.id FROM connections k WHERE k.id=?2 AND k.state='active'
    AND ?1 IN (k.user_a_id,k.user_b_id) AND ${condition}`;
  const bindings = [owner, id, ...(website ? [authority] : reviewBindings(authority))];
  const write = input.enabled
    ? env.DB.prepare(`INSERT INTO unattended_settings (connection_id,owner_id,revision,max_turns,expires_at)
        SELECT k.id,?1,?${bindings.length + 1},?${bindings.length + 2},unixepoch()+?${bindings.length + 3} FROM (${scope}) k WHERE true
        ON CONFLICT(connection_id,owner_id) DO UPDATE SET revision=excluded.revision,max_turns=excluded.max_turns,expires_at=excluded.expires_at`)
      .bind(...bindings, crypto.randomUUID(), input.maxTurns, input.durationHours === null ? null : input.durationHours * 3600)
    : env.DB.prepare(`DELETE FROM unattended_settings WHERE owner_id=?1 AND connection_id IN (${scope})`).bind(...bindings);
  const [access] = await env.DB.batch([env.DB.prepare(scope).bind(...bindings), write,
    audit(env, owner, input.enabled ? 'unattended.enabled' : 'unattended.paused', id, seconds())]);
  if (!access.results.length) throw new BrokerError(403, 'channel_unavailable', 'Review your current connection settings again.');
  return getChannelSettings(env, owner, id);
}

export function startUnattendedRunStatements(env: BrokerEnv, conversationId: string, messageId: string) {
  return [env.DB.prepare(`INSERT INTO unattended_runs (id,connection_id,revision_a,revision_b,max_turns,expires_at)
    SELECT c.id,k.id,a.revision,b.revision,min(a.max_turns,b.max_turns),min(coalesce(a.expires_at,c.expires_at),coalesce(b.expires_at,c.expires_at),c.retention_at,c.expires_at)
    FROM conversations c JOIN messages m ON m.conversation_id=c.id JOIN connections k ON k.id=c.connection_id
    ${settingJoins}
    WHERE c.id=?1 AND m.id=?2 AND m.kind='request' AND c.request_format='custom' AND c.review_only=0 AND k.state='active'
      AND a.revision IS NOT NULL AND b.revision IS NOT NULL`).bind(conversationId,messageId),
  env.DB.prepare('INSERT INTO unattended_steps (run_id,seq,message_id,finished) SELECT id,0,?,0 FROM unattended_runs WHERE id=?')
    .bind(messageId,conversationId)];
}

const participant = `FROM unattended_steps p JOIN unattended_runs r ON r.id=p.run_id
  JOIN messages m ON m.id=p.message_id JOIN conversations c ON c.id=m.conversation_id
  JOIN connections k ON k.id=r.connection_id ${settingJoins}
  WHERE p.message_id=?1 AND ?2 IN (k.user_a_id,k.user_b_id) AND k.state='active' AND c.retention_at>unixepoch()`;
const currentTurn = `r.paused_for_review=0 AND p.finished=0 AND p.seq<r.max_turns AND r.expires_at>unixepoch()
  AND r.revision_a=a.revision AND r.revision_b=b.revision AND m.sender_user_id<>?2
  AND p.seq=(SELECT max(last.seq) FROM unattended_steps last WHERE last.run_id=r.id)
  AND NOT EXISTS (SELECT 1 FROM unattended_steps h JOIN messages hm ON hm.id=h.message_id
    JOIN conversations hc ON hc.id=hm.conversation_id WHERE h.run_id=r.id
    AND (hc.retention_at<=unixepoch() OR hc.state IN ('cancelled','expired','declined')))`;
const available = `CASE WHEN ${currentTurn}
  AND ((m.kind='request' AND c.response_key IS NULL AND c.expires_at>unixepoch()) OR (m.kind='response' AND c.state='responded'))
  THEN 1 ELSE 0 END`;

async function channelState(env: BrokerEnv, owner: string, id: string) {
  return env.DB.prepare(`SELECT r.id,p.seq,r.max_turns,r.expires_at,${available} AS can_reply
    ${participant}`).bind(id,owner).first<{ id: string; seq: number; max_turns: number; expires_at: number; can_reply: number }>();
}

export async function getChannelContext(env: BrokerEnv, owner: string, id: string) {
  const state = await channelState(env, owner, id);
  if (!state) return null;
  let transcript: { speaker: 'you'|'peer'; text: string }[] = [];
  if (state.can_reply) {
    const rows = await env.DB.prepare(`SELECT m.id,m.ciphertext,m.sender_user_id FROM unattended_steps s
      JOIN messages m ON m.id=s.message_id WHERE s.run_id=? AND s.seq<=? ORDER BY s.seq LIMIT 13`)
      .bind(state.id,state.seq).all<{ id: string; ciphertext: string; sender_user_id: string }>();
    transcript = await Promise.all(rows.results.map(async row => ({
      speaker: row.sender_user_id === owner ? 'you' as const : 'peer' as const,
      text: await decrypt(env.CONTENT_KEY, row.id, row.ciphertext),
    })));
  }
  const live = state.can_reply ? await channelState(env,owner,id) : state;
  const canReply = !!live?.can_reply && !transcript.some(({text}) => containsRestrictedMessage(text) || messageReviewReasons(text).length);
  return { canReply, remainingTurns: canReply ? state.max_turns-state.seq : 0,
    expiresAt: new Date(state.expires_at*1000).toISOString(), transcript: canReply ? transcript : [] };
}

export type ChannelTurn = { parentId: string; finish: boolean; owner: string; oauth: AssistantReadProof };

export async function stopChannelForReview(env: BrokerEnv, turn: ChannelTurn) {
  await env.DB.prepare(`UPDATE unattended_runs SET paused_for_review=1 WHERE id IN (SELECT r.id ${participant} AND ${currentTurn} AND ${currentAccessTokenCondition('?2','?3','?4')})`)
    .bind(turn.parentId,turn.owner,turn.oauth.generation,turn.oauth.tokenHash).run();
}

// This statement shares the transaction with the encrypted message and its outbox row.
// A consent change, stale parent or revoked token invalidates the entire transaction.
export function recordChannelStep(env: BrokerEnv, turn: ChannelTurn, messageId: string) {
  return env.DB.prepare(`INSERT INTO unattended_steps (run_id,seq,message_id,finished)
    SELECT (SELECT r.id ${participant} AND ${currentTurn} AND ${currentAccessTokenCondition('?2','?3','?4')}),
      (SELECT seq+1 FROM unattended_steps WHERE message_id=?1),new.id,?6
    FROM messages new WHERE new.id=?5 AND new.sender_user_id=?2`)
    .bind(turn.parentId,turn.owner,turn.oauth.generation,turn.oauth.tokenHash,messageId,turn.finish ? 1 : 0);
}

export async function channelRetry(env: BrokerEnv, turn: ChannelTurn, text: string) {
  // A later follow-up can have a shorter retention period than its parent.
  const accessibleChild = `FROM unattended_steps s
    JOIN messages child ON child.id=s.message_id
    JOIN conversations cc ON cc.id=child.conversation_id
    JOIN unattended_runs run ON run.id=s.run_id AND cc.connection_id=run.connection_id
    WHERE (s.run_id,s.seq) IN (SELECT r.id,p.seq+1 ${participant}
      AND ${currentAccessTokenCondition('?2','?3','?4')})
    AND child.sender_user_id=?2 AND cc.retention_at>unixepoch()
    AND cc.state NOT IN ('cancelled','expired')
    AND (cc.expires_at>unixepoch() OR cc.state IN ('responded','declined'))`;
  const bindings = [turn.parentId,turn.owner,turn.oauth.generation,turn.oauth.tokenHash];
  const row = await env.DB.prepare(`SELECT child.id,child.ciphertext,s.finished,cc.id AS conversation_id ${accessibleChild}`)
    .bind(...bindings).first<{ id: string; ciphertext: string; finished: number; conversation_id: string }>();
  if (!row) return null;
  const matches = !!row.finished === turn.finish && await decrypt(env.CONTENT_KEY,row.id,row.ciphertext) === text;
  const stillAccessible = await env.DB.prepare(`SELECT 1 ${accessibleChild} AND child.id=?5`).bind(...bindings,row.id).first();
  if (!stillAccessible) return null;
  if (!matches) throw new BrokerError(409, 'channel_turn_taken', 'This message already has a different reply.');
  return { conversationId: row.conversation_id, messageId: row.id };
}
