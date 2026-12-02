import { directoryCohortSql, isDirectoryReviewer } from '../directory-review';
import { invitationHash, randomInvitationCode } from './crypto';
import { BrokerError } from './contracts';
import { activeRelationship, currentPolicy, replyStates, type BrokerEnv } from './db';

const grantSeconds = 600;
export const localReplySecret = /^[A-Za-z0-9_-]{43}$/;

const ownerSession = `EXISTS (
  SELECT 1 FROM auth_session s WHERE s.id=g.session_id AND s.user_id=g.owner_user_id AND s.expires_at>unixepoch()
    AND s.user_id NOT IN ${directoryCohortSql}
)`;
const activeExchange = `c.kind='exchange' AND c.expires_at>unixepoch() AND c.retention_at>unixepoch()
  AND ${activeRelationship}
  AND EXISTS (SELECT 1 FROM messages rq WHERE rq.conversation_id=c.id AND rq.kind='request')`;
const currentExchange = `${activeExchange} AND ${currentPolicy}<>'deny'`;

export const localReplyGrantActive = `g.conversation_id=c.id AND g.owner_user_id=c.recipient_user_id
  AND g.connection_id=c.connection_id AND c.kind='exchange' AND g.expires_at>unixepoch()
  AND g.access_hash IS NOT NULL AND ${ownerSession}`;
export const localApprovalActive = `(
  a.local_reply_grant_id IS NULL OR EXISTS (
    SELECT 1 FROM local_reply_grants g WHERE g.id=a.local_reply_grant_id AND ${localReplyGrantActive}
  )
)`;

const staleGrant = `g.expires_at<=unixepoch() OR NOT ${ownerSession}`;

export async function expireLocalReplyGrants(env: Pick<BrokerEnv, 'DB'>, owner?: { userId: string; conversationId: string }) {
  const base = `DELETE FROM local_reply_grants AS g WHERE (${staleGrant})`;
  const query = owner
    ? env.DB.prepare(base + ' AND g.owner_user_id=? AND g.conversation_id=?').bind(owner.userId, owner.conversationId)
    : env.DB.prepare(base);
  await query.run();
}

export function localReplyStatus(env: BrokerEnv, userId: string, conversationId: string) {
  return env.DB.prepare(`
    SELECT p.handle, p.display_name, c.state, ${currentPolicy}<>'deny' AS allowed,
      EXISTS (SELECT 1 FROM approvals a WHERE a.conversation_id=c.id AND a.state='pending'
        AND a.local_reply_grant_id IS NOT NULL) AS pending_local
    FROM conversations c JOIN agents p ON p.user_id=c.requester_user_id
    WHERE c.id=? AND c.recipient_user_id=? AND c.recipient_user_id NOT IN ${directoryCohortSql}
      AND ${activeExchange}
      AND (c.state IN ${replyStates} OR c.state='awaiting_approval')
  `).bind(conversationId, userId).first<{
    handle: string; display_name: string; state: string; allowed: number; pending_local: number;
  }>();
}

export async function localReplyAction(env: BrokerEnv, userId: string, conversationId: string) {
  const status = await localReplyStatus(env, userId, conversationId);
  if (status?.pending_local) return 'manage' as const;
  return status?.allowed && status.state !== 'awaiting_approval' ? 'start' as const : null;
}

export async function issueLocalReplyCode(
  env: BrokerEnv,
  owner: { userId: string; sessionId: string },
  conversationId: string,
  challenge: string,
  state: string,
) {
  if (isDirectoryReviewer(owner.userId)) {
    throw new BrokerError(403, 'local_reply_unavailable', 'Local Vault access is unavailable for directory demo accounts.');
  }
  await expireLocalReplyGrants(env, { userId: owner.userId, conversationId });
  const code = randomInvitationCode();
  const granted = await env.DB.prepare(`
    INSERT INTO local_reply_grants (id, conversation_id, owner_user_id, connection_id, session_id, challenge, request_state, code_hash, expires_at)
    SELECT ?1, c.id, c.recipient_user_id, c.connection_id, s.id, ?2, ?3, ?4,
      min(c.expires_at,c.retention_at,s.expires_at,unixepoch()+?5)
    FROM conversations c JOIN auth_session s ON s.id=?6 AND s.user_id=c.recipient_user_id
    WHERE c.id=?7 AND c.recipient_user_id=?8 AND s.expires_at>unixepoch()
      AND s.user_id NOT IN ${directoryCohortSql}
      AND c.state IN ${replyStates} AND c.response_key IS NULL AND ${currentExchange}
    ON CONFLICT(conversation_id) DO UPDATE SET
      id=excluded.id, session_id=excluded.session_id, challenge=excluded.challenge,
      request_state=excluded.request_state, code_hash=excluded.code_hash,
      access_hash=NULL, expires_at=excluded.expires_at
    RETURNING expires_at
  `).bind(
    crypto.randomUUID(), challenge, state, await invitationHash(code), grantSeconds,
    owner.sessionId, conversationId, owner.userId,
  ).first<{ expires_at: number }>();
  if (!granted) throw new BrokerError(409, 'exchange_unavailable', 'This exchange is no longer accepting a local proposal.');
  return { code, expiresAt: granted.expires_at };
}

export async function exchangeLocalReplyCode(env: BrokerEnv, code: string, verifier: string, state: string) {
  const accessToken = randomInvitationCode();
  const [codeHash, challenge, accessHash] = await Promise.all([
    invitationHash(code), invitationHash(verifier), invitationHash(accessToken),
  ]);
  const grant = await env.DB.prepare(`
    UPDATE local_reply_grants AS g SET code_hash=NULL, access_hash=?1
    WHERE g.code_hash=?2 AND g.challenge=?3 AND g.request_state=?4 AND g.expires_at>unixepoch()
      AND ${ownerSession} AND EXISTS (
        SELECT 1 FROM conversations c WHERE c.id=g.conversation_id AND c.recipient_user_id=g.owner_user_id
          AND c.connection_id=g.connection_id AND c.state IN ${replyStates} AND ${currentExchange}
      )
    RETURNING conversation_id, expires_at
  `).bind(accessHash, codeHash, challenge, state).first<{ conversation_id: string; expires_at: number }>();
  if (!grant) throw new BrokerError(401, 'invalid_local_grant', 'The local authorization code is invalid or has expired.');
  return { accessToken, conversationId: grant.conversation_id, expiresAt: grant.expires_at };
}

export type LocalReplyGrant = {
  id: string;
  accessHash: string;
  conversation_id: string;
  connection_id: string;
  owner_user_id: string;
};

export async function readLocalReplyGrant(env: BrokerEnv, accessHash: string): Promise<LocalReplyGrant> {
  const grant = await env.DB.prepare(`
    SELECT g.id, g.conversation_id, g.connection_id, g.owner_user_id
    FROM local_reply_grants g JOIN conversations c ON c.id=g.conversation_id
    WHERE g.access_hash=? AND ${localReplyGrantActive} AND ${currentExchange}
      AND (c.state IN ${replyStates} OR (
        c.state='awaiting_approval' AND EXISTS (
          SELECT 1 FROM approvals a WHERE a.conversation_id=c.id AND a.state='pending' AND a.local_reply_grant_id=g.id
        )
      ))
  `).bind(accessHash).first<Omit<LocalReplyGrant, 'accessHash'>>();
  if (!grant) throw new BrokerError(401, 'invalid_local_grant', 'This local authorization is no longer active for the exchange.');
  return { ...grant, accessHash };
}

export async function revokeLocalReplyGrant(env: BrokerEnv, userId: string, conversationId: string) {
  await env.DB.prepare('DELETE FROM local_reply_grants WHERE conversation_id=? AND owner_user_id=?')
    .bind(conversationId, userId).run();
}
