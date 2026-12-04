import { messageReviewReasons } from '../../../../shared/message-review';
import type { z } from 'zod';
import { currentAccessTokenCondition } from '../token-ledger';
import { assertMessageAllowed, BrokerError, type outgoingDraftInput } from './contracts';
import { decrypt, encrypt, fingerprint } from './crypto';
import { date, readablePredecessor, requireRecord, seconds, type BrokerEnv } from './db';
import type { AssistantReadProof } from './memory-access';
import { sendRequest, type OutgoingDraftAuthority } from './messaging';

type Input = z.output<typeof outgoingDraftInput>;
type DraftAccess = { channel: 'website'; sessionId?: string } | { channel: 'assistant'; oauth?: AssistantReadProof };
type Target = { peer_user_id: string; peer_agent_id: string; connection_id: string; prior_topic_id: string|null };
type DraftRow = {
  id: string;
  peer_agent_id: string;
  peer_handle: string;
  peer_name: string;
  named_topic_id: string | null;
  label_ciphertext: string | null;
  review_requested: number;
  prior_review_only: number|null;
  authoring: 'owner'|'assistant_draft'|null;
  previous_conversation_id: string | null;
  topic: NonNullable<Input['topic']>;
  revision: string;
  ciphertext: string | null;
  state: 'pending' | 'sent' | 'discarded';
  sent_conversation_id: string | null;
  expires_at: number;
};

const draftLifetime = 30 * 60;
const activeDraftLimit = 20;
const maximumDraftsPerHour = 30;
const matchPrevious = `p.connection_id=k.id AND ${readablePredecessor}
  AND ((p.requester_user_id=?1 AND p.recipient_user_id=peer.user_id)
    OR (p.recipient_user_id=?1 AND p.requester_user_id=peer.user_id))`;
const recipientScope = `FROM connections k
  JOIN agents peer ON peer.user_id=CASE WHEN k.user_a_id=?1 THEN k.user_b_id ELSE k.user_a_id END
  LEFT JOIN conversations p ON p.id=?3
  WHERE ?1 IN (k.user_a_id,k.user_b_id) AND k.state='active'
    AND (?2 IS NULL OR peer.id=?2) AND (?3 IS NULL OR (${matchPrevious}))`;

function creationGuard(access: DraftAccess) {
  if (access.channel === 'assistant' && access.oauth) {
    return { sql: currentAccessTokenCondition('?1', '?11', '?12'), values: [access.oauth.generation, access.oauth.tokenHash] };
  }
  if (access.channel === 'website' && access.sessionId) {
    return { sql: 'EXISTS (SELECT 1 FROM auth_session s WHERE s.id=?11 AND s.user_id=?1 AND s.expires_at>unixepoch())', values: [access.sessionId] };
  }
  throw new BrokerError(401, 'authentication_required', 'Use your connected SharedMind account.');
}

function reviewUrl(env: BrokerEnv, id: string) {
  const url = new URL('/compose/', env.ORIGIN);
  url.searchParams.set('draft', id);
  return url.href;
}

function draftReceipt(env: BrokerEnv, row: Pick<DraftRow, 'id' | 'state' | 'expires_at'>) {
  return { id: row.id, state: row.state, expiresAt: date(row.expires_at), reviewUrl: reviewUrl(env, row.id) };
}

function availableDraft(env: BrokerEnv, userId: string, id: string, channel: 'website' | 'assistant', proof: string[]) {
  const guard = channel === 'website'
    ? 'EXISTS (SELECT 1 FROM auth_session s WHERE s.id=?3 AND s.user_id=?1 AND s.expires_at>unixepoch())'
    : currentAccessTokenCondition('?1', '?3', '?4');
  return env.DB.prepare(`SELECT d.*, peer.id AS peer_agent_id, peer.handle AS peer_handle,
      peer.display_name AS peer_name, t.label_ciphertext, p.review_only AS prior_review_only FROM outgoing_message_drafts d
    LEFT JOIN message_topics t ON t.id=d.named_topic_id
    JOIN connections k ON k.id=d.connection_id AND k.state='active'
    JOIN agents peer ON peer.user_id=d.peer_user_id
    LEFT JOIN conversations p ON p.id=d.previous_conversation_id
    WHERE d.owner_user_id=?1 AND d.id=?2 AND d.expires_at>unixepoch()
      AND ((k.user_a_id=?1 AND k.user_b_id=peer.user_id) OR (k.user_b_id=?1 AND k.user_a_id=peer.user_id))
      AND (d.previous_conversation_id IS NULL OR (${matchPrevious})) AND ${guard}`)
    .bind(userId, id, ...proof).first<DraftRow>();
}

function requireWebsiteSession(sessionId?: string) {
  if (!sessionId) throw new BrokerError(401, 'session_required', 'Sign in on the SharedMind website.');
  return sessionId;
}

function reviewRevision(env: BrokerEnv, row: DraftRow) {
  return fingerprint(env.CONTENT_KEY, ['outgoing-review', row.id, row.revision, row.peer_agent_id, row.peer_handle, row.peer_name]);
}

async function checkRevision(env: BrokerEnv, row: DraftRow, revision: string) {
  if (revision !== await reviewRevision(env, row)) throw new BrokerError(409, 'draft_changed', 'Review the current message before continuing.');
}

export async function saveOutgoingDraft(env: BrokerEnv, userId: string, input: Input, access: DraftAccess) {
  const guard = creationGuard(access);
  const peer = input.agentId ?? null;
  const previous = input.previousConversationId ?? null;
  if (input.topicId && input.topic && input.topic !== 'other') throw new BrokerError(400,'invalid_topic','Choose one topic.');
  const topic = input.topic ?? 'other';
  assertMessageAllowed(input.text);
  const target = requireRecord(await env.DB.prepare(`SELECT peer.user_id AS peer_user_id,
    peer.id AS peer_agent_id, k.id AS connection_id, p.named_topic_id AS prior_topic_id ${recipientScope}`).bind(userId, peer, previous).first<Target>(), 'Accepted recipient');
  if (target.prior_topic_id && ((input.topicId && input.topicId !== target.prior_topic_id) || topic !== 'other'))
    throw new BrokerError(400,'topic_mismatch','Follow-ups keep the original named topic. Start a new message to choose another.');
  const topicId = target.prior_topic_id ?? input.topicId;
  if (topicId) requireRecord(await env.DB.prepare(`SELECT id FROM message_topics WHERE id=? AND connection_id=?
    AND (creator_id=? OR shared_at IS NOT NULL)`).bind(topicId,target.connection_id,userId).first(),'Topic');
  const id = crypto.randomUUID();
  const revision = await fingerprint(env.CONTENT_KEY, ['outgoing-draft', target.connection_id, target.peer_agent_id, previous, topic, input.text, ...(topicId ? [topicId] : []), ...(input.requireReview ? ['review-only'] : [])]);
  const ciphertext = await encrypt(env.CONTENT_KEY, id, input.text);
  const [saved, current, authorized] = await env.DB.batch<Pick<DraftRow, 'id' | 'state' | 'expires_at' | 'revision'>>([
    env.DB.prepare(`INSERT INTO outgoing_message_drafts
      (id,owner_user_id,peer_user_id,connection_id,previous_conversation_id,topic,source_key,revision,ciphertext,state,created_at,expires_at,named_topic_id,authoring,review_requested)
      SELECT ?4,?1,peer.user_id,k.id,?3,?5,?6,?7,?8,'pending',unixepoch(),unixepoch()+?9,?13,?14,?15
      ${recipientScope} AND k.id=?10 AND ${guard.sql}
        AND (?13 IS NULL OR EXISTS (SELECT 1 FROM message_topics t WHERE t.id=?13 AND t.connection_id=k.id AND (t.creator_id=?1 OR t.shared_at IS NOT NULL)))
        AND (SELECT count(*) FROM outgoing_message_drafts d
          WHERE d.owner_user_id=?1 AND d.state='pending' AND d.expires_at>unixepoch())<${activeDraftLimit}
        AND (SELECT count(*) FROM outgoing_message_drafts d
          WHERE d.owner_user_id=?1 AND d.created_at>unixepoch()-3600)<${maximumDraftsPerHour}
      ON CONFLICT(owner_user_id, source_key) DO NOTHING`).bind(
      userId, target.peer_agent_id, previous, id, topic, input.idempotencyKey, revision, ciphertext, draftLifetime,
      target.connection_id, ...guard.values, ...(guard.values.length===1 ? [null] : []), topicId ?? null, access.channel === 'website' ? 'owner' : 'assistant_draft', input.requireReview ? 1 : 0,
    ),
    env.DB.prepare(`SELECT id,state,expires_at,revision FROM outgoing_message_drafts
      WHERE owner_user_id=? AND source_key=?`).bind(userId, input.idempotencyKey),
    access.channel === 'website'
      ? env.DB.prepare('SELECT 1 AS allowed FROM auth_session s WHERE s.user_id=? AND s.id=? AND s.expires_at>unixepoch()')
        .bind(userId, ...guard.values)
      : env.DB.prepare(`SELECT 1 AS allowed WHERE ${currentAccessTokenCondition('?1', '?2', '?3')}`).bind(userId, ...guard.values),
  ]);
  if (!authorized?.results[0]) throw new BrokerError(401, 'authentication_required', 'Use your current SharedMind authorization.');
  const row = current?.results[0];
  if (!row) {
    const stillActive = await env.DB.prepare(`SELECT 1 ${recipientScope} AND k.id=?4`)
      .bind(userId, target.peer_agent_id, previous, target.connection_id).first();
    if (!stillActive) throw new BrokerError(409, 'draft_unavailable', 'That recipient or prior exchange is no longer available.');
    throw new BrokerError(429, 'draft_limit', 'Pending draft limit reached. Send or discard a draft, or try again later.');
  }
  if (!saved?.meta.changes && row.revision !== revision) {
    throw new BrokerError(409, 'idempotency_conflict', 'The idempotency key belongs to a different message draft.');
  }
  if (row.expires_at <= seconds()) throw new BrokerError(409, 'draft_expired', 'This message draft has expired. Prepare a new draft.');
  return draftReceipt(env, row);
}

async function readDraft(env: BrokerEnv, userId: string, id: string, access: DraftAccess) {
  const proof = access.channel === 'website'
    ? [requireWebsiteSession(access.sessionId)]
    : access.oauth ? [access.oauth.generation, access.oauth.tokenHash] : [];
  if (!proof.length) throw new BrokerError(401, 'authentication_required', 'Use your current SharedMind authorization.');
  const row = requireRecord(await availableDraft(env, userId, id, access.channel, proof), 'Outgoing message draft');
  const text = row.ciphertext ? await decrypt(env.CONTENT_KEY, id, row.ciphertext) : null;
  const current = requireRecord(await availableDraft(env, userId, id, access.channel, proof), 'Outgoing message draft');
  if (current.state !== row.state || current.revision !== row.revision || current.peer_handle !== row.peer_handle
    || current.peer_name !== row.peer_name) {
    throw new BrokerError(409, 'draft_changed', 'Refresh to review the current message.');
  }
  return { row: current, text };
}

export async function getOutgoingDraft(env: BrokerEnv, userId: string, id: string, access: DraftAccess) {
  const { row, text } = await readDraft(env, userId, id, access);
  const topicLabel = row.named_topic_id && row.label_ciphertext ? await decrypt(env.CONTENT_KEY,row.named_topic_id,row.label_ciphertext) : undefined;
  return { ...draftReceipt(env, row), previousConversationId: row.previous_conversation_id,
    recipient: { agentId: row.peer_agent_id, handle: row.peer_handle, displayName: row.peer_name },
    topic: row.topic, ...(topicLabel ? {topicLabel} : {}),
    requireReview:!!(row.review_requested || row.prior_review_only), authoring: row.authoring, reviewReasons: text ? messageReviewReasons([topicLabel,text].filter(Boolean).join(' ')) : [], text, revision: await reviewRevision(env, row), conversationId: row.sent_conversation_id };
}

export async function confirmOutgoingDraft(env: BrokerEnv, userId: string, id: string, revision: string, authority: OutgoingDraftAuthority) {
  if (authority.channel === 'app' && authority.expiresAt <= seconds()) {
    throw new BrokerError(409, 'draft_changed', 'Review the current message before continuing.');
  }
  const view: DraftAccess = authority.channel === 'website' ? authority : { channel: 'assistant', oauth: authority };
  const { row, text } = await readDraft(env, userId, id, view);
  await checkRevision(env, row, revision);
  if (row.sent_conversation_id && authority.channel === 'website') return { conversationId: row.sent_conversation_id };
  if (row.state !== 'pending' || !text) throw new BrokerError(409, 'draft_unavailable', 'This message draft is no longer pending.');
  try {
    const receipt = await sendRequest(env, userId, {
      agentId: row.peer_agent_id, question: text, topic: row.topic,
      idempotencyKey: await fingerprint(env.CONTENT_KEY, ['outgoing-draft-release', id]),
    }, { kind: 'draft', draft: { id, storedRevision: row.revision, previousConversationId: row.previous_conversation_id,
      peerHandle: row.peer_handle, peerName: row.peer_name, topicId: row.named_topic_id, requireReview:!!row.review_requested, authoring: row.authoring, authority } });
    return { conversationId: receipt.conversationId };
  } catch (cause) {
    if (cause instanceof BrokerError && cause.code === 'message_limit') {
      const current = await readDraft(env, userId, id, view);
      await checkRevision(env, current.row, revision);
      if (current.row.sent_conversation_id && authority.channel === 'website') return { conversationId: current.row.sent_conversation_id };
      if (current.row.state !== 'pending' || (authority.channel === 'app' && authority.expiresAt <= seconds())) {
        throw new BrokerError(409, 'draft_unavailable', 'This message draft is no longer pending.');
      }
    }
    throw cause;
  }
}

export async function discardOutgoingDraft(env: BrokerEnv, userId: string, id: string, revision: string, sessionId?: string) {
  const session = requireWebsiteSession(sessionId);
  const { row } = await readDraft(env, userId, id, { channel: 'website', sessionId: session });
  await checkRevision(env, row, revision);
  if (row.state === 'discarded') return;
  const removed = await env.DB.prepare(`UPDATE outgoing_message_drafts SET state='discarded',ciphertext=NULL
    WHERE id=?1 AND owner_user_id=?2 AND revision=?3 AND state='pending' AND expires_at>unixepoch()
    AND EXISTS (SELECT 1 FROM auth_session s WHERE s.id=?4 AND s.user_id=?2 AND s.expires_at>unixepoch())`)
    .bind(id, userId, row.revision, session).run();
  if (!removed.meta.changes) throw new BrokerError(409, 'draft_unavailable', 'This message draft is no longer pending.');
}

export async function listOutgoingDraftReviews(env: BrokerEnv, userId: string, oauth: AssistantReadProof) {
  const { results } = await env.DB.prepare(`SELECT d.id FROM outgoing_message_drafts d
    WHERE d.owner_user_id=?1 AND d.state='pending' AND d.expires_at>unixepoch()
      AND ${currentAccessTokenCondition('?1', '?2', '?3')}
    ORDER BY d.created_at DESC,d.id LIMIT 5`).bind(userId, oauth.generation, oauth.tokenHash).all<{ id: string }>();
  const drafts = await Promise.all(results.map(async ({ id }) => {
    try {
      return await getOutgoingDraft(env, userId, id, { channel: 'assistant', oauth });
    } catch (cause) {
      if (cause instanceof BrokerError && (cause.status === 404 || cause.status === 409)) return null;
      throw cause;
    }
  }));
  return drafts.filter((draft): draft is NonNullable<typeof draft> => draft?.state === 'pending');
}

export async function listWebsiteOutgoingDrafts(env: BrokerEnv, userId: string, sessionId?: string) {
  const proof = [requireWebsiteSession(sessionId)];
  const { results } = await env.DB.prepare(`SELECT d.id FROM outgoing_message_drafts d
    WHERE d.owner_user_id=? AND d.state='pending' AND d.expires_at>unixepoch()
    ORDER BY d.created_at DESC,d.id LIMIT ${activeDraftLimit}`).bind(userId).all<{ id: string }>();
  const drafts = await Promise.all(results.map(({ id }) => availableDraft(env, userId, id, 'website', proof)));
  return drafts.flatMap(row => row?.state === 'pending' ? [{
    id: row.id, handle: row.peer_handle, displayName: row.peer_name, expiresAt: date(row.expires_at),
  }] : []);
}

export async function expireOutgoingDrafts(env: BrokerEnv) {
  await env.DB.batch([
    env.DB.prepare(`UPDATE outgoing_message_drafts SET state='discarded',ciphertext=NULL
      WHERE state='pending' AND expires_at<=unixepoch()`),
    env.DB.prepare('DELETE FROM outgoing_message_drafts WHERE created_at<=unixepoch()-3600'),
  ]);
}
