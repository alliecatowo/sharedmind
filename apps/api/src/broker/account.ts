import { directoryCohortSql, directoryReviewHandleOwner } from '../directory-review';
import { drizzle } from 'drizzle-orm/d1';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { getEventStatus } from '../events/delivery';
import {
  BrokerError, defaultPolicy, type policy, type profileInput, type connection, type profile, type invitationSecret,
  type invitation, type invitationAccept, type status,
} from './contracts';
import { reviewBindings, reviewWriteCondition, type PermissionReview } from './permission-review';
import { agents, type conversationStates } from './schema';
import { fingerprint, invitationHash, randomInvitationCode } from './crypto';
import { audit, date, openStates, optionalDate, requireRecord, seconds, type BrokerEnv } from './db';

type Profile = z.infer<typeof profile>;
type Policy = z.infer<typeof policy>;
type Connection = z.infer<typeof connection>;
type Invitation = z.infer<typeof invitation>;

const publicProfile = {
  userId: agents.userId,
  agentId: agents.id,
  handle: agents.handle,
  displayName: agents.displayName,
  retentionDays: agents.retentionDays,
};

export async function getProfile(env: BrokerEnv, userId: string): Promise<Profile | null> {
  const [row] = await drizzle(env.DB).select(publicProfile).from(agents).where(eq(agents.userId, userId)).limit(1);
  return row ?? null;
}

export async function setProfile(env: BrokerEnv, userId: string, input: z.infer<typeof profileInput>) {
  const reservedOwner = directoryReviewHandleOwner(input.handle);
  if (reservedOwner && reservedOwner !== userId && (await getProfile(env, userId))?.handle !== input.handle) {
    throw new BrokerError(409, 'handle_unavailable', 'Choose another handle.');
  }
  const now = seconds();
  const update = env.DB.prepare(`
    INSERT INTO agents (user_id, id, handle, display_name, retention_days, created_at)
    VALUES (?, ?, ?, ?, COALESCE(?, 30), ?)
    ON CONFLICT(user_id) DO UPDATE SET
      handle = excluded.handle, display_name = excluded.display_name,
      retention_days = COALESCE(?, agents.retention_days)
  `).bind(userId, crypto.randomUUID(), input.handle, input.displayName, input.retentionDays ?? null, now, input.retentionDays ?? null);
  const retention = env.DB.prepare(`
    UPDATE conversations
    SET retention_at = min(retention_at, created_at + (SELECT retention_days * 86400 FROM agents WHERE user_id = ?))
    WHERE requester_user_id = ? OR recipient_user_id = ?
  `).bind(userId, userId, userId);
  try {
    await env.DB.batch([update, retention]);
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed: agents\.handle/i.test(error.message)) {
      throw new BrokerError(409, 'handle_unavailable', 'Choose another handle.');
    }
    throw error;
  }
  return requireRecord(await getProfile(env, userId), 'Profile');
}

export async function getAgentStatus(env: BrokerEnv, userId: string): Promise<z.infer<typeof status>> {
  const now = seconds();
  const [account, events] = await Promise.all([
    env.DB.prepare(`
      SELECT
        EXISTS(SELECT 1 FROM agents WHERE user_id = ?) as profile_ready,
        EXISTS(SELECT 1 FROM oauth_binding WHERE user_id = ? AND expires_at > unixepoch()) as oauth_authorized,
        (SELECT max(m.created_at) FROM messages m
          JOIN conversations c ON c.id = m.conversation_id
          WHERE m.sender_user_id = ? AND m.kind = 'response' AND c.state = 'responded' AND c.retention_at > ?) AS last_response,
        (SELECT CASE WHEN c.expires_at <= ? AND c.state IN ${openStates} THEN 'expired' ELSE c.state END
          FROM conversations c JOIN oauth_binding b ON b.user_id = c.requester_user_id AND b.generation = c.setup_grant_id
          WHERE c.requester_user_id = ? AND c.kind = 'setup' AND c.retention_at > ? AND b.expires_at > unixepoch()
          ORDER BY c.created_at DESC, c.rowid DESC LIMIT 1) AS setup_state,
        EXISTS(SELECT 1 FROM conversations c
          JOIN oauth_binding b ON b.user_id = c.requester_user_id AND b.generation = c.setup_grant_id
          JOIN outbox_events o ON o.conversation_id = c.id AND o.event_type = 'message.received'
          WHERE c.requester_user_id = ? AND c.kind = 'setup' AND c.state = 'responded' AND c.retention_at > ?
            AND b.expires_at > unixepoch() AND o.webhook_acknowledged_at IS NOT NULL) AS setup_verified
    `).bind(userId, userId, userId, now, now, userId, now, userId, now)
      .first<{ profile_ready: number; oauth_authorized: number; last_response: number | null; setup_state: typeof conversationStates[number] | null; setup_verified: number }>(),
    getEventStatus(env, userId),
  ]);
  const timestamps = [events.lastMessageWebhookAcknowledgedAt, events.lastResponseWebhookAcknowledgedAt]
    .filter((value): value is string => value !== null).sort();
  const profileReady = Boolean(account?.profile_ready);
  const oauthAuthorized = Boolean(account?.oauth_authorized);
  return {
    profileReady,
    oauthAuthorized,
    receivingSubscriptionActive: events.messageSubscriptionActive,
    setupSubscriptionActive: events.setupSubscriptionActive,
    responseSubscriptionActive: events.responseSubscriptionActive,
    lastEventDeliveryAt: timestamps.at(-1) ?? null,
    lastAgentResponseAt: optionalDate(account?.last_response ?? null),
    agentReady: profileReady && oauthAuthorized && events.setupSubscriptionActive && Boolean(account?.setup_verified),
    setupTestState: account?.setup_state ?? null,
  };
}

type ConnectionRow = {
  id: string;
  state: 'active' | 'revoked';
  agent_id: string;
  handle: string;
  display_name: string;
  created_at: number;
  revoked_at: number | null;
  food: Policy['food'] | null;
  hobbies: Policy['hobbies'] | null;
  entertainment: Policy['entertainment'] | null;
  other: Policy['other'] | null;
};

const connectionSelect = `
  SELECT k.id, k.state, a.id AS agent_id, a.handle, a.display_name, k.created_at, k.revoked_at,
    p.food, p.hobbies, p.entertainment, p.other
  FROM connections k
  JOIN agents a ON a.user_id = CASE WHEN k.user_a_id = ?1 THEN k.user_b_id ELSE k.user_a_id END
  LEFT JOIN connection_policies p ON p.owner_user_id = ?1 AND p.connection_id = k.id
  WHERE ?1 IN (k.user_a_id, k.user_b_id)
`;

function connectionOutput(row: ConnectionRow): Connection {
  return {
    id: row.id,
    state: row.state,
    agentId: row.agent_id,
    handle: row.handle,
    displayName: row.display_name,
    createdAt: date(row.created_at),
    revokedAt: optionalDate(row.revoked_at),
    policy: {
      food: row.food ?? defaultPolicy.food,
      hobbies: row.hobbies ?? defaultPolicy.hobbies,
      entertainment: row.entertainment ?? defaultPolicy.entertainment,
      other: row.other ?? defaultPolicy.other,
    },
  };
}

export async function getConnection(env: BrokerEnv, userId: string, id: string) {
  const row = await env.DB.prepare(`${connectionSelect} AND k.id = ?2`).bind(userId, id).first<ConnectionRow>();
  return connectionOutput(requireRecord(row, 'Connection'));
}

export async function listConnections(env: BrokerEnv, userId: string) {
  const rows = await env.DB.prepare(`${connectionSelect} ORDER BY k.state, k.created_at DESC, k.id LIMIT 100`)
    .bind(userId).all<ConnectionRow>();
  return rows.results.map(connectionOutput);
}

export async function updatePolicy(env: BrokerEnv, userId: string, id: string, value: Policy, review?: PermissionReview) {
  const now = seconds();
  const change = env.DB.prepare(`
    INSERT INTO connection_policies (connection_id, owner_user_id, food, hobbies, entertainment, other, updated_at)
    SELECT id, ?2, ?3, ?4, ?5, ?6, ?7 FROM connections
    WHERE id = ?1 AND state = 'active' AND ?2 IN (user_a_id, user_b_id)
      ${review ? 'AND ' + reviewWriteCondition('?2', '?1', 8) : ''}
    ON CONFLICT (connection_id, owner_user_id) DO UPDATE SET
      food = excluded.food, hobbies = excluded.hobbies, entertainment = excluded.entertainment,
      other = excluded.other, updated_at = excluded.updated_at
  `).bind(id, userId, value.food, value.hobbies, value.entertainment, value.other, now, ...(review ? reviewBindings(review) : []));
  const [write] = await env.DB.batch([change, audit(env, userId, 'policy.updated', id, now)]);
  if (review && !write.meta.changes) throw new BrokerError(409, 'review_expired', 'Review the current settings again.');
  const row = await getConnection(env, userId, id);
  if (!write.meta.changes || row.state !== 'active') {
    throw new BrokerError(409, 'connection_revoked', 'This connection has been revoked.');
  }
  return row;
}

export async function revokeConnection(env: BrokerEnv, userId: string, id: string) {
  const now = seconds();
  await env.DB.batch([
    env.DB.prepare(`
      UPDATE connections SET state = 'revoked', revoked_at = ?
      WHERE id = ? AND ? IN (user_a_id, user_b_id) AND state = 'active'
    `).bind(now, id, userId),
    audit(env, userId, 'connection.revoked', id, now),
    env.DB.prepare(`
      UPDATE conversations SET state = 'cancelled', updated_at = ?1
      WHERE connection_id = ?2 AND ?3 IN (requester_user_id, recipient_user_id) AND state IN ${openStates}
    `).bind(now, id, userId),
    env.DB.prepare(`
      UPDATE approvals SET state = 'cancelled', proposed_ciphertext = NULL, decided_at = ?
      WHERE state = 'pending' AND conversation_id IN (
        SELECT id FROM conversations WHERE connection_id = ? AND ? IN (requester_user_id, recipient_user_id))
    `).bind(now, id, userId),
  ]);
  return getConnection(env, userId, id);
}

type InvitationRow = {
  id: string; created_at: number; expires_at: number; accepted_by_user_id: string | null; revoked_at: number | null;
};
const invitationColumns = 'id, created_at, expires_at, accepted_by_user_id, revoked_at';
const invitationUnavailable = () => new BrokerError(404, 'invitation_unavailable', 'This invitation is invalid, expired, or no longer available.');
function invitationOutput(row: InvitationRow, now: number): Invitation {
  const state = row.revoked_at != null ? 'revoked' : row.accepted_by_user_id ? 'accepted' : row.expires_at <= now ? 'expired' : 'pending';
  return { id: row.id, createdAt: date(row.created_at), expiresAt: date(row.expires_at), state };
}

export async function listInvitations(env: BrokerEnv, userId: string) {
  const now = seconds();
  const rows = await env.DB.prepare(`
    SELECT ${invitationColumns}
    FROM invitations WHERE issuer_user_id = ? ORDER BY created_at DESC, id LIMIT 50
  `).bind(userId).all<InvitationRow>();
  return rows.results.map((row) => invitationOutput(row, now));
}

export async function createInvitation(env: BrokerEnv, userId: string, idempotencyKey?: string): Promise<z.infer<typeof invitationSecret>> {
  const now = seconds();
  // Before 0.9.2 a keyed invitation derived its bearer from the retry key alone.
  // Honor surviving legacy rows. New rows derive the bearer from a fresh issuance
  // ID so cleanup followed by a retry can never reactivate a prior bearer.
  const legacyCode = idempotencyKey ? await fingerprint(env.CONTENT_KEY, ['invitation', userId, idempotencyKey]) : null;
  const requestHash = legacyCode ? await invitationHash(legacyCode) : null;
  const codeForId = (id: string) => fingerprint(env.CONTENT_KEY, ['personal-invitation-v2', userId, id]);
  const existing = async () => {
    if (!requestHash || !legacyCode) return null;
    const row = await env.DB.prepare(`
      SELECT ${invitationColumns}, request_hash FROM invitations WHERE issuer_user_id=?1
      AND (request_hash=?2 OR (request_hash IS NULL AND code_hash=?2))
    `).bind(userId, requestHash).first<InvitationRow & { request_hash: string | null }>();
    return row && { ...invitationOutput(row, seconds()), code: row.request_hash ? await codeForId(row.id) : legacyCode };
  };
  const previous = await existing();
  if (previous) return previous;
  const id = crypto.randomUUID();
  const code = requestHash ? await codeForId(id) : randomInvitationCode();
  const codeHash = await invitationHash(code);
  const expiresAt = now + 3 * 86_400;
  const insert = env.DB.prepare(`
    INSERT INTO invitations (id, issuer_user_id, code_hash, created_at, expires_at, request_hash)
    SELECT ?1, user_id, ?3, ?4, ?5, ?6 FROM agents
    WHERE user_id = ?2
      AND (SELECT count(*) FROM invitations WHERE issuer_user_id = ?2 AND created_at > ?4 - 86400) < 5
      AND (SELECT count(*) FROM invitations WHERE issuer_user_id = ?2
        AND accepted_by_user_id IS NULL AND expires_at > ?4) < 5
    ON CONFLICT DO NOTHING
  `).bind(id, userId, codeHash, now, expiresAt, requestHash);
  const [result] = await env.DB.batch([insert, audit(env, userId, 'invitation.created', id, now)]);
  if (!result.meta.changes) {
    const duplicate = await existing();
    if (duplicate) return duplicate;
    requireRecord(await getProfile(env, userId), 'Profile');
    throw new BrokerError(429, 'invitation_limit', 'You’ve reached the invitation limit. Try again later.');
  }
  return { id, code, createdAt: date(now), expiresAt: date(expiresAt), state: 'pending' } as const;
}

async function registerAcceptAttempt(env: BrokerEnv, userId: string, now: number) {
  const bucket = Math.floor(now / 3_600) * 3_600;
  const result = await env.DB.prepare(`
    INSERT INTO broker_rate_limits (user_id, action, bucket, attempts) VALUES (?, 'invitation.accept', ?, 1)
    ON CONFLICT(user_id, action, bucket) DO UPDATE SET attempts = attempts + 1
      WHERE attempts < 20 RETURNING attempts
  `).bind(userId, bucket).first();
  if (!result) throw new BrokerError(429, 'invitation_attempt_limit', 'Too many invitation attempts. Try again later.');
}

type InvitationReview = Omit<z.infer<typeof invitationAccept>, 'code'> & { sessionId: string };
const liveInvitationSession = 'EXISTS (SELECT 1 FROM auth_session WHERE user_id=?1 AND id=?3 AND expires_at>unixepoch())';
const sameCohort = `(invitations.issuer_user_id IN ${directoryCohortSql}) = (?1 IN ${directoryCohortSql})`;
const pendingInvitation = `invitations.issuer_user_id<>?1 AND invitations.expires_at>unixepoch()
  AND invitations.revoked_at IS NULL AND invitations.accepted_by_user_id IS NULL
  AND (EXISTS (SELECT 1 FROM connections WHERE state='active'
    AND user_a_id=min(?1,invitations.issuer_user_id) AND user_b_id=max(?1,invitations.issuer_user_id))
    OR ((SELECT count(*) FROM connections WHERE state='active' AND ?1 IN (user_a_id,user_b_id))<30
    AND (SELECT count(*) FROM connections WHERE state='active' AND invitations.issuer_user_id IN (user_a_id,user_b_id))<30))`;

export async function previewInvitation(env: BrokerEnv, userId: string, code: string, sessionId: string) {
  const hash = await invitationHash(code);
  const row = await env.DB.prepare(`
    SELECT a.id AS agentId, a.handle, a.display_name AS displayName, invitations.expires_at
    FROM invitations JOIN agents a ON a.user_id=invitations.issuer_user_id
    WHERE code_hash=?2 AND ${liveInvitationSession} AND ${sameCohort}
    AND EXISTS (SELECT 1 FROM agents WHERE user_id=?1)
    AND ((${pendingInvitation}) OR (accepted_by_user_id=?1 AND EXISTS (
      SELECT 1 FROM connections WHERE id=invitations.connection_id AND state='active')))
  `).bind(userId, hash, sessionId).first<{ agentId: string; handle: string; displayName: string; expires_at: number }>();
  if (!row) throw invitationUnavailable();
  return { inviter: { agentId: row.agentId, handle: row.handle, displayName: row.displayName }, expiresAt: date(row.expires_at) };
}

export async function revokeInvitation(env: BrokerEnv, userId: string, id: string, sessionId: string) {
  // Also expire the link so a rollback to the previous server honors revocation.
  const write = await env.DB.prepare(`UPDATE invitations SET revoked_at=coalesce(revoked_at,unixepoch()),expires_at=min(expires_at,unixepoch())
      WHERE issuer_user_id=?1 AND id=?2 AND accepted_by_user_id IS NULL
      AND (revoked_at IS NOT NULL OR expires_at>unixepoch()) AND ${liveInvitationSession}`).bind(userId,id,sessionId).run();
  if (!write.meta.changes) throw invitationUnavailable();
}

export async function acceptInvitation(env: BrokerEnv, userId: string, code: string, review?: InvitationReview) {
  if (review?.expectedUserId && review.expectedUserId !== userId)
    throw new BrokerError(409, 'invitation_account_changed', 'Your signed-in account changed. Review the invitation again.');
  const now = seconds();
  requireRecord(await getProfile(env, userId), 'Profile');
  await registerAcceptAttempt(env, userId, now);
  const codeHash = await invitationHash(code);
  const identity = review?.expectedInviter;
  const reviewed = `(?3 IS NULL OR ${liveInvitationSession}) AND (?4 IS NULL OR EXISTS (
    SELECT 1 FROM agents a WHERE a.user_id=invitations.issuer_user_id
    AND a.id=?4 AND a.handle=?5 COLLATE BINARY AND a.display_name=?6))`;
  const reviewedArgs = [userId, codeHash, review?.sessionId ?? null, identity?.agentId ?? null, identity?.handle ?? null, identity?.displayName ?? null];
  const id = crypto.randomUUID();
  const accepted = await env.DB.batch([
    env.DB.prepare(`
      UPDATE invitations SET accepted_by_user_id = ?1
      WHERE code_hash=?2 AND ${sameCohort} AND ${pendingInvitation} AND ${reviewed}
    `).bind(...reviewedArgs),
    env.DB.prepare(`
      INSERT OR IGNORE INTO connections (id, user_a_id, user_b_id, state, created_at)
      SELECT ?1, min(issuer_user_id, ?2), max(issuer_user_id, ?2), 'active', ?3 FROM invitations
      WHERE code_hash = ?4 AND accepted_by_user_id = ?2 AND connection_id IS NULL
        AND (issuer_user_id IN ${directoryCohortSql}) = (?2 IN ${directoryCohortSql})
    `).bind(id, userId, now, codeHash),
    // Seed both directions only for the connection that this acceptance just created.
    // A repeated invitation must preserve each owner's existing disclosure choices.
    env.DB.prepare(`
      INSERT INTO connection_policies(connection_id,owner_user_id,food,hobbies,entertainment,other,updated_at)
      SELECT c.id, a.user_id, 'approval', 'approval', 'approval', 'approval', ?2
      FROM connections c JOIN agents a ON a.user_id IN (c.user_a_id,c.user_b_id)
      WHERE c.id=?1
    `).bind(id, now),
    env.DB.prepare(`
      UPDATE invitations AS i SET connection_id = (
        SELECT id FROM connections WHERE state = 'active'
          AND user_a_id = min(i.issuer_user_id, ?1) AND user_b_id = max(i.issuer_user_id, ?1)
      ) WHERE code_hash = ?2 AND accepted_by_user_id = ?1 AND connection_id IS NULL
    `).bind(userId, codeHash),
    env.DB.prepare(`
      INSERT INTO broker_audit (id, actor_user_id, action, entity_id, created_at)
      SELECT ?, ?, 'invitation.accepted', id, ? FROM invitations WHERE code_hash = ? AND changes() > 0
    `).bind(crypto.randomUUID(), userId, now, codeHash),
  ]);
  if (!accepted[0]?.success) throw new BrokerError(503, 'retry', 'Please retry accepting this invitation.');
  const linked = await env.DB.prepare(`${connectionSelect} AND k.state='active' AND k.id IN (
    SELECT connection_id FROM invitations WHERE code_hash=?2 AND accepted_by_user_id=?1
    AND ${sameCohort} AND ${reviewed}
  )`).bind(...reviewedArgs).first<ConnectionRow>();
  if (!linked) throw invitationUnavailable();
  return connectionOutput(linked);
}

export async function deleteBrokerAccount(env: BrokerEnv, userId: string) {
  await env.DB.prepare('DELETE FROM agents WHERE user_id = ?').bind(userId).run();
}
