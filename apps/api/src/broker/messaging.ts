import { messageReviewReasons } from '../../../../shared/message-review';
import { z } from 'zod';
import { enqueueEvent, getEventStatus } from '../events/delivery';
import { currentAccessTokenCondition } from '../token-ledger';
import {
  approvedQuestions, assertMessageAllowed, BrokerError, declineAnswer, preferenceChoices, setupAnswer, setupQuestion,
  type approval, type approvalDecision, type detail, type humanRequestInput, type message, type receipt, type requestInput,
  type ownerReplyInput, type responseInput, type summary, type topic,
} from './contracts';
import { channelRetry, getChannelContext, recordChannelStep, stopChannelForReview, startUnattendedRunStatements, type ChannelTurn, type channelTurnInput } from './unattended';
import type { AssistantReadProof } from './memory-access';
import { decrypt, encrypt, fingerprint } from './crypto';
import { activeRelationship, audit, currentPolicy, date, openStates, readablePredecessor, replyStates, requireRecord, seconds, type BrokerEnv } from './db';
import type { AppReviewAuthority, DraftReview } from './app-review';
import { expireLocalReplyGrants, localApprovalActive, localReplyGrantActive, readLocalReplyGrant, type LocalReplyGrant } from './local-reply-grants';

type Topic = z.infer<typeof topic>;
type Summary = z.infer<typeof summary>;
type Receipt = z.infer<typeof receipt>;
type Message = z.infer<typeof message>;
type Approval = z.infer<typeof approval>;
type State = Summary['state'];
type PolicyMode = 'auto' | 'approval' | 'deny';
type ResponseInput = z.infer<typeof responseInput>;
type RequestInput = z.infer<typeof requestInput> | z.infer<typeof humanRequestInput>;
export type OutgoingDraftAuthority = { channel: 'website'; sessionId: string }
  | { channel: 'app'; generation: string; tokenHash: string; expiresAt: number };
type OutgoingDraftRelease = {
  id: string;
  storedRevision: string;
  topicId: string | null;
  requireReview: boolean;
  authoring: 'owner' | 'assistant_draft' | null;
  previousConversationId: string | null;
  peerHandle: string;
  peerName: string;
  authority: OutgoingDraftAuthority;
};

const canReadContent = `(
  ${activeRelationship} AND (c.expires_at > ?1 OR c.state IN ('responded', 'declined'))
  AND c.state NOT IN ('cancelled', 'expired')
)`;
const conversationSelect = `
  SELECT c.*, a.id AS peer_agent_id, a.handle AS peer_handle, a.display_name AS peer_display_name,
    ${currentPolicy} AS policy_mode
  FROM conversations c
  JOIN agents a ON a.user_id = CASE WHEN c.requester_user_id = ?2 THEN c.recipient_user_id ELSE c.requester_user_id END
  WHERE ?2 IN (c.requester_user_id, c.recipient_user_id) AND c.retention_at > ?1
`;

type ConversationRow = {
  id: string;
  connection_id: string | null;
  requester_user_id: string;
  recipient_user_id: string;
  kind: 'exchange' | 'setup';
  setup_grant_id: string | null;
  request_format: Summary['requestFormat'];
  topic: Topic;
  named_topic_id?: string | null;
  state: State;
  request_key: string;
  request_fingerprint: string;
  response_key: string | null;
  response_fingerprint: string | null;
  response_operation_id: string | null;
  previous_conversation_id?: string | null;
  expires_at: number;
  created_at: number;
  updated_at: number;
  peer_agent_id: string;
  peer_handle: string;
  peer_display_name: string;
  policy_mode: PolicyMode;
};

type MessageRow = {
  id: string;
  conversation_id: string;
  kind: Message['kind'];
  authoring?: Message['authoring'];
  sender_user_id: string;
  ciphertext: string;
  created_at: number;
};

function stateAt(row: Pick<ConversationRow, 'state' | 'expires_at'>, now: number): State {
  const terminal = ['responded', 'declined', 'cancelled', 'expired'];
  return row.expires_at <= now && !terminal.includes(row.state) ? 'expired' : row.state;
}

function presentConversation(row: ConversationRow, userId: string, now: number): Summary {
  return {
    id: row.id,
    connectionId: row.connection_id,
    topic: row.topic,
    state: stateAt(row, now),
    requestFormat: row.request_format,
    ...(row.previous_conversation_id ? { previousConversationId: row.previous_conversation_id } : {}),
    direction: row.kind === 'setup' ? 'setup' : row.requester_user_id === userId ? 'outgoing' : 'incoming',
    peer: { agentId: row.peer_agent_id, handle: row.peer_handle, displayName: row.peer_display_name },
    createdAt: date(row.created_at),
    updatedAt: date(row.updated_at),
    expiresAt: date(row.expires_at),
  };
}

function getConversationRow(env: BrokerEnv, userId: string, id: string, now = seconds()) {
  return env.DB.prepare(`${conversationSelect} AND c.id = ?3`).bind(now, userId, id).first<ConversationRow>();
}

async function presentMessage(env: BrokerEnv, row: MessageRow): Promise<Message> {
  return {
    id: row.id,
    kind: row.kind,
    ...(row.authoring ? {authoring: row.authoring} : {}),
    text: await decrypt(env.CONTENT_KEY, row.id, row.ciphertext),
    senderUserId: row.sender_user_id,
    createdAt: date(row.created_at),
  };
}

async function withTopicLabels(env: BrokerEnv, owner: string, rows: ConversationRow[], now: number) {
  const named = rows.filter(row => row.named_topic_id);
  const labels = new Map<string,string>();
  for (let start=0; start<named.length; start+=90) {
    const ids = named.slice(start,start+90).map(row => row.id);
    const query = env.DB.prepare(`SELECT c.id,t.id AS topic_id,t.label_ciphertext FROM conversations c
      JOIN message_topics t ON t.id=c.named_topic_id AND t.connection_id=c.connection_id
      WHERE c.retention_at>?1 AND ?2 IN (c.requester_user_id,c.recipient_user_id) AND ${canReadContent}
      AND c.id IN (${ids.map((_,i)=>'?'+(i+3)).join(',')})`).bind(now,owner,...ids);
    const topics = await query.all<{id:string;topic_id:string;label_ciphertext:string}>();
    await Promise.all(topics.results.map(async topic => labels.set(topic.id,await decrypt(env.CONTENT_KEY,topic.topic_id,topic.label_ciphertext))));
  }
  const readable = await filterReadableConversationIds(env,owner,[...labels.keys()]);
  return rows.map(row => ({...presentConversation(row,owner,now), ...(readable.has(row.id) ? {topicLabel:labels.get(row.id)} : {})}));
}

export async function listConversations(env: BrokerEnv, userId: string) {
  const now = seconds();
  const rows = await env.DB.prepare(`${conversationSelect} ORDER BY c.created_at DESC, c.id LIMIT 100`)
    .bind(now, userId).all<ConversationRow>();
  return withTopicLabels(env,userId,rows.results,now);
}

export async function listFollowUps(env: BrokerEnv, userId: string, id: string) {
  const now = seconds();
  const parent = await env.DB.prepare(`${conversationSelect} AND c.id=?3 AND c.kind='exchange' AND ${canReadContent}`)
    .bind(now, userId, id).first<ConversationRow>();
  if (!parent) return [];
  const children = await env.DB.prepare(`${conversationSelect} AND c.previous_conversation_id=?3 AND c.connection_id=?4
    AND ${canReadContent} ORDER BY c.created_at DESC,c.id LIMIT 20`)
    .bind(now, userId, id, parent.connection_id).all<ConversationRow>();
  return withTopicLabels(env,userId,children.results,now);
}

/** Metadata disclosure uses the same current content-access boundary as reads. */
export async function filterReadableConversationIds(env: BrokerEnv, userId: string, ids: string[]) {
  const bounded = [...new Set(ids)].slice(0, 100);
  if (!bounded.length) return new Set<string>();
  const chunks = [bounded.slice(0, 98), bounded.slice(98)].filter(chunk => chunk.length);
  const rows = await Promise.all(chunks.map(chunk => {
    const placeholders = chunk.map((_, index) => `?${index + 3}`).join(',');
    return env.DB.prepare(`
      SELECT c.id FROM conversations c
      WHERE c.id IN (${placeholders}) AND c.retention_at > ?1
        AND ?2 IN (c.requester_user_id, c.recipient_user_id) AND ${canReadContent}
        AND EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id)
    `).bind(seconds(), userId, ...chunk).all<{ id: string }>();
  }));
  return new Set(rows.flatMap(result => result.results.map(row => row.id)));
}

export async function getConversation(env: BrokerEnv, userId: string, conversationId: string): Promise<z.infer<typeof detail>> {
  const now = seconds();
  const row = requireRecord(await getConversationRow(env, userId, conversationId, now), 'Conversation');
  const rows = await env.DB.prepare(`
    SELECT m.* FROM messages m JOIN conversations c ON c.id = m.conversation_id
    WHERE c.id = ?3 AND c.retention_at > ?1 AND ?2 IN (c.requester_user_id, c.recipient_user_id) AND ${canReadContent}
    ORDER BY CASE WHEN m.kind = 'request' THEN 0 ELSE 1 END
  `).bind(now, userId, conversationId).all<MessageRow>();
  const messages = await Promise.all(rows.results.map((message) => presentMessage(env, message)));
  const [summary] = await withTopicLabels(env,userId,[row],now);
  const authorized = !messages.length || await env.DB.prepare(`
    SELECT 1 FROM conversations c WHERE c.id = ?3 AND c.retention_at > ?1
      AND ?2 IN (c.requester_user_id, c.recipient_user_id) AND ${canReadContent}
  `).bind(seconds(), userId, conversationId).first();
  return { ...summary, messages: authorized ? messages : [] };
}

export async function getMessage(env: BrokerEnv, userId: string, messageId: string) {
  const now = seconds();
  const row = requireRecord(await env.DB.prepare(`
    SELECT m.* FROM messages m JOIN conversations c ON c.id = m.conversation_id
    WHERE m.id = ?3 AND c.retention_at > ?1 AND ?2 IN (c.requester_user_id, c.recipient_user_id) AND ${canReadContent}
  `).bind(now, userId, messageId).first<MessageRow>(), 'Message');
  const message = await presentMessage(env, row);
  const unattended = await getChannelContext(env,userId,messageId);
  const conversation = requireRecord(await env.DB.prepare(`
    ${conversationSelect} AND c.id = ?3 AND ${canReadContent}
  `).bind(seconds(), userId, row.conversation_id).first<ConversationRow>(), 'Message');
  const [summary] = await withTopicLabels(env,userId,[conversation],now);
  if (conversation.named_topic_id && !summary.topicLabel) throw new BrokerError(404,'not_found','Message was not found.');
  const incoming = conversation.kind === 'exchange' && conversation.recipient_user_id === userId && message.kind === 'request';
  const ownerReplyUrl = new URL('/conversation/',env.ORIGIN);
  ownerReplyUrl.searchParams.set('id',conversation.id);
  const mode = conversation.policy_mode === 'deny' ? 'owner_only' : conversation.request_format === 'standard' && conversation.policy_mode === 'auto' ? 'structured' : 'review';
  return { message, conversation: summary, kind: conversation.kind, unattended,
    ...(incoming ? {replyHandling:{ mode: mode as 'owner_only'|'review'|'structured', ownerReplyUrl:ownerReplyUrl.href }} : {}) };
}

export async function listInbox(env: BrokerEnv, userId: string) {
  const now = seconds();
  const rows = await env.DB.prepare(`
    SELECT m.id AS message_id, m.kind AS message_kind, c.*, a.id AS peer_agent_id,
      a.handle AS peer_handle, a.display_name AS peer_display_name
    FROM messages m
    JOIN conversations c ON c.id = m.conversation_id
    JOIN agents a ON a.user_id = m.sender_user_id
    WHERE c.retention_at > ?1 AND ${activeRelationship} AND (
      (m.kind = 'request' AND c.recipient_user_id = ?2 AND c.expires_at > ?1 AND c.state IN ${replyStates}) OR
      (m.kind = 'response' AND c.requester_user_id = ?2 AND c.kind = 'exchange' AND c.state IN ('responded', 'declined'))
    )
    ORDER BY CASE WHEN m.kind = 'request' THEN 0 ELSE 1 END, m.created_at DESC, m.id LIMIT 50
  `).bind(now, userId).all<ConversationRow & { message_id: string; message_kind: Message['kind'] }>();
  const summaries = await withTopicLabels(env,userId,rows.results,now);
  return rows.results.map((row,index) => ({
    messageId: row.message_id, kind: row.message_kind, conversation: summaries[index],
  }));
}

async function receiptFor(env: BrokerEnv, id: string, kind: Message['kind']): Promise<Receipt> {
  const row = requireRecord(await env.DB.prepare(`
    SELECT c.id, c.state, c.expires_at, m.id AS message_id FROM conversations c
    LEFT JOIN messages m ON m.conversation_id = c.id AND m.kind = ? WHERE c.id = ?
  `).bind(kind, id).first<Pick<ConversationRow, 'id' | 'state' | 'expires_at'> & { message_id: string | null }>(), 'Conversation');
  return { conversationId: row.id, messageId: row.message_id, state: stateAt(row, seconds()), expiresAt: date(row.expires_at) };
}

async function requestRetry(env: BrokerEnv, userId: string, key: string, contentHash: string) {
  const row = await env.DB.prepare(`
    SELECT c.id, c.request_fingerprint,
      c.retention_at > ?3 AND ${activeRelationship} AS allowed
    FROM conversations c WHERE c.requester_user_id = ?1 AND c.request_key = ?2
  `).bind(userId, key, seconds()).first<{ id: string; request_fingerprint: string; allowed: 0 | 1 }>();
  if (!row) return null;
  if (row.request_fingerprint !== contentHash) throw new BrokerError(409, 'idempotency_conflict', 'The idempotency key belongs to a different request.');
  if (!row.allowed) throw new BrokerError(409, 'conversation_unavailable', 'This exchange is no longer available.');
  return receiptFor(env, row.id, 'request');
}

function outbox(env: BrokerEnv, id: string, event: 'message.received' | 'response.received', recipient: 'requester_user_id' | 'recipient_user_id', messageId: string, now: number) {
  return env.DB.prepare(`
    INSERT INTO outbox_events (id, event_type, recipient_user_id, conversation_id, message_id, created_at)
    SELECT ?1, ?2, c.${recipient}, c.id, m.id, ?4
    FROM messages m JOIN conversations c ON c.id = m.conversation_id
    WHERE m.id = ?3 AND c.kind = 'exchange'
  `).bind(id, event, messageId, now);
}

async function dispatch(env: BrokerEnv, id: string) {
  try {
    await enqueueEvent(env, id);
  } catch {
    // The committed event remains in D1 for scheduled recovery.
  }
}

function outgoingDraftGuard(draft: OutgoingDraftRelease) {
  const authority = draft.authority;
  const owner = authority.channel === 'website'
    ? 'EXISTS (SELECT 1 FROM auth_session s WHERE s.id=?15 AND s.user_id=?2 AND s.expires_at>unixepoch())'
    : `${currentAccessTokenCondition('?2', '?15', '?16')} AND ?17>unixepoch()`;
  return {
    condition: `AND receiver.handle=?13 COLLATE BINARY AND receiver.display_name=?14
      AND EXISTS (SELECT 1 FROM outgoing_message_drafts d
        WHERE d.id=?10 AND d.revision=?11 AND d.owner_user_id=?2 AND d.peer_user_id=?3
          AND d.connection_id=k.id AND d.previous_conversation_id IS ?12 AND d.state='pending'
          AND d.topic=?6 AND ?5='custom' AND d.expires_at>unixepoch()
          AND NOT EXISTS (SELECT 1 FROM message_topics chosen JOIN message_topics published
            ON published.connection_id=chosen.connection_id AND published.name_hash=chosen.name_hash
            WHERE chosen.id=d.named_topic_id AND published.id<>chosen.id AND published.shared_at IS NOT NULL))
      AND (?12 IS NULL OR EXISTS (SELECT 1 FROM conversations p WHERE p.id=?12 AND p.connection_id=k.id
        AND ${readablePredecessor} AND ((p.requester_user_id=?2 AND p.recipient_user_id=?3)
          OR (p.requester_user_id=?3 AND p.recipient_user_id=?2))))
      AND ${owner}`,
    values: [draft.id, draft.storedRevision, draft.previousConversationId, draft.peerHandle, draft.peerName,
      ...(authority.channel === 'website' ? [authority.sessionId] : [authority.generation, authority.tokenHash, authority.expiresAt])],
  };
}

type RequestAuthority =
  | { kind: 'draft'; draft: OutgoingDraftRelease }
  | { kind: 'turn'; turn: ChannelTurn }
  | { kind: 'website'; sessionId?: string };

export async function sendRequest(env: BrokerEnv, userId: string, input: RequestInput, authority?: RequestAuthority) {
  const draft = authority?.kind === 'draft' ? authority.draft : undefined;
  const turn = authority?.kind === 'turn' ? authority.turn : undefined;
  const browser = authority?.kind === 'website' ? authority : undefined;
  if (browser && !browser.sessionId) throw new BrokerError(401, 'authentication_required', 'Sign in to send a message.');
  const requestFormat = 'question' in input ? 'custom' : 'standard';
  const question = 'question' in input ? input.question : approvedQuestions[input.topic];
  assertMessageAllowed(question);
  const reviewReasons = messageReviewReasons(question);
  if (browser && reviewReasons.length) throw new BrokerError(409,'review_required',reviewReasons.join(' ')+' Prepare a private message draft to review before sending.');
  const requestHash = await fingerprint(env.CONTENT_KEY, ['exchange', input.agentId, input.topic, requestFormat, question,
    ...(draft ? [draft.previousConversationId] : [])]);
  const retry = await requestRetry(env, userId, input.idempotencyKey, requestHash);
  if (retry) {
    if (draft?.authority.channel === 'app') throw new BrokerError(409, 'draft_unavailable', 'This confirmation has already been used.');
    return retry;
  }

  const now = seconds();
  const id = crypto.randomUUID();
  const messageId = crypto.randomUUID();
  const eventId = crypto.randomUUID();
  const ciphertext = await encrypt(env.CONTENT_KEY, messageId, question);
  const target = await env.DB.prepare(`
    SELECT k.id AS connection_id, peer.user_id AS peer_user_id
    FROM agents peer JOIN connections k
      ON ((k.user_a_id = ?1 AND k.user_b_id = peer.user_id) OR (k.user_b_id = ?1 AND k.user_a_id = peer.user_id))
    WHERE peer.id = ?2 AND k.state = 'active'
  `).bind(userId, input.agentId).first<{ connection_id: string; peer_user_id: string }>();
  if (!target) throw new BrokerError(404, 'connection_unavailable', 'An active connection is required to contact this agent.');
  const guard = draft ? outgoingDraftGuard(draft) : browser ? {
    condition: 'AND EXISTS (SELECT 1 FROM auth_session s WHERE s.id=?10 AND s.user_id=?2 AND s.expires_at>unixepoch())',
    values: [browser.sessionId!],
  } : null;
  const result = await env.DB.batch([
    env.DB.prepare(`
      INSERT INTO conversations (
        id, connection_id, requester_user_id, recipient_user_id, kind, request_format, topic, state,
        request_key, request_fingerprint, created_at, updated_at, expires_at, retention_at${draft ? ',previous_conversation_id' : ''}
      )
      SELECT ?1, k.id, sender.user_id, receiver.user_id, 'exchange', ?5, ?6, 'queued',
        ?7, ?8, ?9, ?9, ?9 + 86400, ?9 + min(sender.retention_days, receiver.retention_days) * 86400${draft ? ',?12' : ''}
      FROM connections k JOIN agents sender ON sender.user_id = ?2 JOIN agents receiver ON receiver.user_id = ?3
      WHERE k.id = ?4 AND k.state = 'active' AND (
          (k.user_a_id = sender.user_id AND k.user_b_id = receiver.user_id) OR
          (k.user_b_id = sender.user_id AND k.user_a_id = receiver.user_id))
        AND (SELECT count(*) FROM conversations WHERE requester_user_id = ?2 AND kind = 'exchange' AND created_at > ?9 - 3600) < 6
        AND (SELECT count(*) FROM conversations WHERE requester_user_id = ?2 AND kind = 'exchange' AND created_at > ?9 - 86400) < 30
        AND (SELECT count(*) FROM conversations WHERE recipient_user_id = ?3 AND kind = 'exchange' AND created_at > ?9 - 3600) < 10
        AND (SELECT count(*) FROM conversations WHERE recipient_user_id = ?3 AND kind = 'exchange' AND created_at > ?9 - 86400) < 40
        AND (SELECT count(*) FROM conversations WHERE created_at > ?9 - 86400 AND (
          (requester_user_id = ?2 AND recipient_user_id = ?3) OR (requester_user_id = ?3 AND recipient_user_id = ?2))) < 10
        AND (SELECT count(*) FROM conversations WHERE requester_user_id = ?2 AND kind = 'exchange'
          AND expires_at > ?9 AND state IN ${openStates}) < 5
        ${guard?.condition ?? ''}
      ON CONFLICT(requester_user_id, request_key) DO NOTHING
    `).bind(id, userId, target.peer_user_id, target.connection_id, requestFormat, input.topic, input.idempotencyKey,
      requestHash, now, ...(guard?.values ?? [])),
    env.DB.prepare(`
      INSERT INTO messages (id, conversation_id, sender_user_id, kind, ciphertext, created_at)
      SELECT ?1, id, requester_user_id, 'request', ?2, ?3 FROM conversations WHERE id = ?4
    `).bind(messageId, ciphertext, now, id),
    ...(reviewReasons.length || draft?.topicId || draft?.requireReview || draft?.previousConversationId ? [
      env.DB.prepare(`UPDATE conversations SET review_only=1 WHERE id=?1 AND (?2 OR EXISTS (
        SELECT 1 FROM conversations p WHERE p.id=?3 AND p.review_only=1))`).bind(id,reviewReasons.length || draft?.topicId || draft?.requireReview ? 1 : 0,draft?.previousConversationId ?? null),
    ] : []),
    ...(draft?.topicId ? [
      env.DB.prepare('UPDATE conversations SET named_topic_id=? WHERE id=?').bind(draft.topicId,id),
      env.DB.prepare('UPDATE message_topics SET shared_at=unixepoch() WHERE id=? AND shared_at IS NULL AND EXISTS (SELECT 1 FROM conversations WHERE id=?)').bind(draft.topicId,id),
      audit(env,target.peer_user_id,'topic.received',target.connection_id,now),
    ] : []),
    env.DB.prepare('UPDATE messages SET authoring=? WHERE id=?').bind(draft?.authoring ?? (draft ? 'reviewed' : browser ? 'owner' : 'automatic'),messageId),
    outbox(env, eventId, 'message.received', 'recipient_user_id', messageId, now),
    audit(env, userId, 'message.sent', id, now),
    ...(turn ? [recordChannelStep(env,turn,messageId),
      env.DB.prepare('UPDATE conversations SET previous_conversation_id=(SELECT conversation_id FROM messages WHERE id=?) WHERE id=?').bind(turn.parentId,id)]
      : requestFormat === 'custom' && !draft?.topicId && !draft?.requireReview && !reviewReasons.length ? startUnattendedRunStatements(env,id,messageId) : []),
    ...(draft ? [env.DB.prepare(`UPDATE outgoing_message_drafts SET state='sent',ciphertext=NULL,sent_conversation_id=?2
      WHERE id=?1 AND owner_user_id=?3 AND state='pending' AND EXISTS (SELECT 1 FROM conversations WHERE id=?2)`)
      .bind(draft.id, id, userId)] : []),
  ]);
  if (!result[0]?.meta.changes) {
    const duplicate = await requestRetry(env, userId, input.idempotencyKey, requestHash);
    if (duplicate) {
      if (draft?.authority.channel === 'app') throw new BrokerError(409, 'draft_unavailable', 'This confirmation has already been used.');
      return duplicate;
    }
    if (draft?.topicId && await env.DB.prepare(`SELECT 1 FROM message_topics chosen JOIN message_topics published
      ON published.connection_id=chosen.connection_id AND published.name_hash=chosen.name_hash
      WHERE chosen.id=? AND published.id<>chosen.id AND published.shared_at IS NOT NULL`).bind(draft.topicId).first())
      throw new BrokerError(409,'topic_changed','A topic with this name is already shared. Choose the shared topic in a new draft.');
    if (browser && !await env.DB.prepare('SELECT 1 FROM auth_session WHERE id=? AND user_id=? AND expires_at>unixepoch()')
      .bind(browser.sessionId!,userId).first()) throw new BrokerError(401, 'authentication_required', 'Sign in to send a message.');
    const stillActive = await env.DB.prepare('SELECT 1 FROM connections WHERE id = ? AND state = \'active\'')
      .bind(target.connection_id).first();
    if (!stillActive) throw new BrokerError(409, 'connection_revoked', 'This connection has been revoked.');
    throw new BrokerError(429, 'message_limit', 'A sending or receiving message limit was reached. Try again later.');
  }
  await dispatch(env, eventId);
  return receiptFor(env, id, 'request');
}

export async function sendSetupTest(env: BrokerEnv, userId: string, key: string) {
  const requestHash = await fingerprint(env.CONTENT_KEY, ['setup']);
  const retry = await requestRetry(env, userId, key, requestHash);
  if (retry) return retry;
  const { setupSubscriptionActive } = await getEventStatus(env, userId);
  if (!setupSubscriptionActive) throw new BrokerError(409, 'subscription_required', 'Subscribe to account-wide incoming message events in ChatGPT first.');
  const now = seconds();
  const id = crypto.randomUUID();
  const messageId = crypto.randomUUID();
  const eventId = crypto.randomUUID();
  const ciphertext = await encrypt(env.CONTENT_KEY, messageId, setupQuestion);
  const result = await env.DB.batch([
    env.DB.prepare(`
      INSERT INTO conversations (
        id, requester_user_id, recipient_user_id, kind, request_format, setup_grant_id, topic, state,
        request_key, request_fingerprint, created_at, updated_at, expires_at, retention_at
      )
      SELECT ?1, a.user_id, a.user_id, 'setup', 'standard', b.generation, 'other', 'queued',
        ?3, ?4, ?5, ?5, ?5 + 900, ?5 + a.retention_days * 86400
      FROM agents a JOIN oauth_binding b ON a.user_id = b.user_id WHERE a.user_id = ?2 AND b.expires_at > ?5
        AND (SELECT count(*) FROM conversations WHERE requester_user_id = ?2 AND kind = 'setup'
          AND created_at > ?5 - 3600) < 3
        AND NOT EXISTS (SELECT 1 FROM conversations WHERE requester_user_id = ?2 AND kind = 'setup'
          AND setup_grant_id = b.generation AND expires_at > ?5 AND state IN ${openStates})
      ON CONFLICT(requester_user_id, request_key) DO NOTHING
    `).bind(id, userId, key, requestHash, now),
    env.DB.prepare(`
      INSERT INTO messages (id, conversation_id, sender_user_id, kind, ciphertext, created_at)
      SELECT ?1, id, requester_user_id, 'request', ?2, ?3 FROM conversations WHERE id = ?4
    `).bind(messageId, ciphertext, now, id),
    env.DB.prepare(`
      INSERT INTO outbox_events (id, event_type, recipient_user_id, conversation_id, message_id, created_at)
      SELECT ?1, 'message.received', sender_user_id, conversation_id, id, ?3 FROM messages WHERE id = ?2
    `).bind(eventId, messageId, now),
    audit(env, userId, 'setup_test.sent', id, now),
  ]);
  if (!result[0]?.meta.changes) {
    const duplicate = await requestRetry(env, userId, key, requestHash);
    if (duplicate) return duplicate;
    throw new BrokerError(409, 'setup_test_unavailable', 'Reconnect ChatGPT or wait for your current setup test to finish.');
  }
  await dispatch(env, eventId);
  return receiptFor(env, id, 'request');
}

async function responseTarget(env: BrokerEnv, userId: string, id: string) {
  return requireRecord(await env.DB.prepare(`
    ${conversationSelect} AND c.id = ?3 AND c.recipient_user_id = ?2 AND ${canReadContent}
  `).bind(seconds(), userId, id).first<ConversationRow>(), 'Conversation');
}

async function responseRetry(env: BrokerEnv, row: ConversationRow, input: ResponseInput, contentHash: string) {
  if (!row.response_key) return null;
  if (row.response_key !== input.idempotencyKey) {
    throw new BrokerError(409, 'response_already_submitted', 'A response has already been submitted for this exchange.');
  }
  if (row.response_fingerprint !== contentHash) {
    throw new BrokerError(409, 'idempotency_conflict', 'The idempotency key belongs to a different response.');
  }
  return receiptFor(env, row.id, 'response');
}

function responseContent(row: ConversationRow, input: ResponseInput): { text: string; nextState: State; policy: PolicyMode | null } {
  const hasProposedContent = Boolean(input.answer || input.preferenceOption);
  if (input.decision !== 'respond' && hasProposedContent) {
    throw new BrokerError(400, 'invalid_response', 'Omit both answer and preference option when declining or confirming setup.');
  }
  if (row.kind === 'setup') {
    if (input.decision !== 'confirm_setup') throw new BrokerError(400, 'invalid_response', 'Use the setup confirmation decision for this test.');
    return { text: setupAnswer, nextState: 'responded', policy: null };
  }
  if (input.decision === 'confirm_setup') throw new BrokerError(400, 'invalid_response', 'Only a setup test accepts confirmation.');
  if (input.decision === 'decline' && row.request_format === 'custom') {
    throw new BrokerError(409,'owner_reply_available','Leave this personal message open. Its recipient can write a reply in the exchange.');
  }
  if (input.decision === 'decline') return { text: declineAnswer, nextState: 'declined', policy: null };
  if (!hasProposedContent || (input.answer && input.preferenceOption)) {
    throw new BrokerError(400, 'invalid_response', 'Choose one preference option or provide one proposed answer.');
  }
  if (row.policy_mode === 'deny') throw new BrokerError(403, 'policy_denied', 'This owner turned off assistant disclosures for this topic. The owner can still write a reply.');
  if (input.preferenceOption) {
    const choices: readonly string[] = row.topic === 'other' ? [] : preferenceChoices[row.topic];
    if (!choices.includes(input.preferenceOption)) throw new BrokerError(400, 'invalid_preference', 'Choose an option matching the request topic.');
    return {
      text: `One suggestion based on established preferences is ${input.preferenceOption}.`,
      nextState: row.policy_mode === 'auto' && row.request_format === 'standard' ? 'responded' : 'awaiting_approval',
      policy: row.policy_mode,
    };
  }
  if (!input.answer) throw new BrokerError(400, 'invalid_response', 'Provide the proposed reply for the owner to approve.');
  assertMessageAllowed(input.answer);
  return { text: input.answer, nextState: 'awaiting_approval', policy: row.policy_mode };
}

export function submitResponse(env: BrokerEnv, userId: string, input: ResponseInput, localGrant?: LocalReplyGrant) {
  return writeResponse(env, userId, input, localGrant);
}

type ReplyPeer = { agentId: string; handle: string; displayName: string };
type PersonalAuthority = AppReviewAuthority & { peer: ReplyPeer };
type OwnerReply = { authority: string | PersonalAuthority; expectedApprovalId: string | null };

export async function getOwnerReplyOptions(env: BrokerEnv, userId: string, id: string, authority?: string | AppReviewAuthority) {
  if (!authority) throw new BrokerError(401, 'session_required', 'Sign in to write a personal reply.');
  const web = typeof authority === 'string';
  const permitted = web ? 'EXISTS (SELECT 1 FROM auth_session s WHERE s.id=?3 AND s.user_id=?2 AND s.expires_at>unixepoch())'
    : `c.request_format='custom' AND ${currentAccessTokenCondition('?2','?3','?4')} AND unixepoch()<?5`;
  const row = await env.DB.prepare(`SELECT a.id AS approval_id FROM conversations c
    LEFT JOIN approvals a ON a.id=c.response_operation_id AND a.owner_user_id=?2 AND a.state='pending'
    WHERE c.id=?1 AND c.recipient_user_id=?2 AND c.kind='exchange' AND ${activeRelationship}
      AND c.expires_at>unixepoch() AND c.retention_at>unixepoch()
      AND ((c.state IN ${replyStates} AND c.response_key IS NULL)
        OR (c.state='awaiting_approval' AND a.id IS NOT NULL))
      AND ${permitted}`)
    .bind(id, userId, ...(web ? [authority] : [authority.generation,authority.tokenHash,authority.expiresAt])).first<{ approval_id: string | null }>();
  return { available: !!row, expectedApprovalId: row?.approval_id ?? null };
}

export function sendOwnerReply(env: BrokerEnv, userId: string, id: string, input: z.output<typeof ownerReplyInput>, authority?: string | PersonalAuthority) {
  if (!authority) throw new BrokerError(401, 'session_required', 'Sign in to write a personal reply.');
  assertMessageAllowed(input.text);
  return writeResponse(env, userId, { conversationId: id, decision: 'respond', answer: input.text,
    idempotencyKey: input.idempotencyKey }, undefined, { authority, expectedApprovalId: input.expectedApprovalId });
}

async function writeResponse(env: BrokerEnv, userId: string, input: ResponseInput, localGrant?: LocalReplyGrant, ownerReply?: OwnerReply, turn?: ChannelTurn) {
  if (localGrant && (
    localGrant.owner_user_id !== userId || localGrant.conversation_id !== input.conversationId
    || input.decision !== 'respond' || !input.answer || input.preferenceOption
  )) {
    throw new BrokerError(403, 'invalid_local_response', 'Local authorization permits one proposed reply for this exchange.');
  }
  await expireLocalReplyGrants(env, { userId, conversationId: input.conversationId });
  if (localGrant) await readLocalReplyGrant(env, localGrant.accessHash);
  const row = await responseTarget(env, userId, input.conversationId);
  if (ownerReply && row.kind !== 'exchange') throw new BrokerError(404, 'not_found', 'Incoming message was not found.');
  const contentHash = await fingerprint(env.CONTENT_KEY, [
    input.conversationId, input.decision, input.preferenceOption ?? null, input.answer ?? null,
    ...(ownerReply ? ['owner-reply', ownerReply.expectedApprovalId] : []),
  ]);
  const replacing = ownerReply && row.state === 'awaiting_approval';
  if (!replacing || row.response_key === input.idempotencyKey) {
    const retry = await responseRetry(env, row, input, contentHash);
    if (retry) return retry;
  }
  if (ownerReply && (replacing ? row.response_operation_id : null) !== ownerReply.expectedApprovalId) {
    throw new BrokerError(409, 'draft_changed', 'The pending reply changed. Review your message again.');
  }
  const { text, nextState, policy } = ownerReply || turn
    ? { text: input.answer!, nextState: 'responded' as const, policy: null }
    : responseContent(row, input);
  const operationId = crypto.randomUUID();
  const eventId = crypto.randomUUID();
  const ciphertext = await encrypt(env.CONTENT_KEY, operationId, text);
  const now = seconds();
  const localFence = localGrant ? `AND EXISTS (
    SELECT 1 FROM local_reply_grants g WHERE g.id=?9 AND g.access_hash=?10 AND ${localReplyGrantActive}
  )` : '';
  const openReply = `c.state IN ${replyStates} AND c.response_key IS NULL`;
  const app = ownerReply && typeof ownerReply.authority !== 'string' ? ownerReply.authority : null;
  const ownerFence = app
    ? `c.request_format='custom' AND ${currentAccessTokenCondition('?7','?9','?11')} AND unixepoch() < ?12
      AND EXISTS (SELECT 1 FROM agents peer WHERE peer.user_id=c.requester_user_id AND peer.id=?13 AND peer.handle=?14 AND peer.display_name=?15)`
    : 'EXISTS (SELECT 1 FROM auth_session s WHERE s.id=?9 AND s.user_id=?7 AND s.expires_at>unixepoch())';
  const stateFence = ownerReply ? `((?10 IS NULL AND ${openReply}) OR (
      ?10 IS NOT NULL AND c.state='awaiting_approval' AND c.response_operation_id=?10
      AND EXISTS (SELECT 1 FROM approvals a WHERE a.id=?10 AND a.conversation_id=c.id AND a.owner_user_id=?7 AND a.state='pending')
    )) AND c.kind='exchange'
    AND ${ownerFence}` : openReply;
  const update = env.DB.prepare(`
    UPDATE conversations AS c SET state = ?1, response_operation_id = ?2, response_key = ?3,
      response_fingerprint = ?4, updated_at = ?5
    WHERE c.id = ?6 AND c.recipient_user_id = ?7
      AND c.expires_at > unixepoch() AND c.retention_at > unixepoch()
      AND ${stateFence} AND ${activeRelationship}
      AND (?8 IS NULL OR ${currentPolicy} = ?8)
      AND (c.kind <> 'setup' OR EXISTS (SELECT 1 FROM oauth_binding b
        WHERE b.user_id = ?7 AND b.generation = c.setup_grant_id AND b.expires_at > unixepoch()))
      ${localFence}
  `).bind(
    nextState, operationId, input.idempotencyKey, contentHash, now, row.id, userId, policy,
    ...(localGrant ? [localGrant.id, localGrant.accessHash] : []),
    ...(ownerReply && typeof ownerReply.authority === 'string' ? [ownerReply.authority,ownerReply.expectedApprovalId] : []),
    ...(app ? [app.generation,ownerReply!.expectedApprovalId,app.tokenHash,app.expiresAt,app.peer.agentId,app.peer.handle,app.peer.displayName] : []),
  );
  const effect = nextState === 'awaiting_approval'
    ? env.DB.prepare(`
      INSERT INTO approvals (id, conversation_id, owner_user_id, proposed_ciphertext, state, created_at, local_reply_grant_id)
      SELECT ?1, id, recipient_user_id, ?2, 'pending', ?3, ?5 FROM conversations WHERE id = ?4 AND response_operation_id = ?1
    `).bind(operationId, ciphertext, now, row.id, localGrant?.id ?? null)
    : env.DB.prepare(`
      INSERT INTO messages (id, conversation_id, sender_user_id, kind, ciphertext, created_at)
      SELECT ?1, id, recipient_user_id, 'response', ?2, ?3 FROM conversations WHERE id = ?4 AND response_operation_id = ?1
    `).bind(operationId, ciphertext, now, row.id);
  const action = row.kind === 'setup' ? 'setup_test.confirmed' : nextState === 'awaiting_approval' ? 'approval.requested' : `response.${nextState}`;
  const statements = [update, effect, audit(env, userId, action, row.id, now)];
  if (ownerReply?.expectedApprovalId) statements.push(env.DB.prepare(`UPDATE approvals
    SET state='cancelled',proposed_ciphertext=NULL,decided_at=?2
    WHERE id=?1 AND state='pending' AND EXISTS (SELECT 1 FROM conversations c
      WHERE c.id=approvals.conversation_id AND c.response_operation_id=?3)`)
    .bind(ownerReply.expectedApprovalId, now, operationId));
  const needsEvent = nextState !== 'awaiting_approval' && row.kind === 'exchange';
  if (needsEvent) statements.push(env.DB.prepare('UPDATE messages SET authoring=? WHERE id=?').bind(ownerReply ? 'owner' : 'automatic',operationId));
  if (needsEvent) statements.push(outbox(env, eventId, 'response.received', 'requester_user_id', operationId, now));
  if (turn) statements.push(recordChannelStep(env,turn,operationId));
  const [write] = await env.DB.batch(statements);
  if (!write?.meta.changes) {
    if (localGrant) await readLocalReplyGrant(env, localGrant.accessHash);
    const refreshed = await responseTarget(env, userId, row.id);
    if (ownerReply && refreshed.state === 'awaiting_approval' && refreshed.response_key !== input.idempotencyKey) {
      throw new BrokerError(409, 'draft_changed', 'The pending reply changed or your session ended. Review your message again.');
    }
    const duplicate = await responseRetry(env, refreshed, input, contentHash);
    if (duplicate) return duplicate;
    if (refreshed.policy_mode !== row.policy_mode) throw new BrokerError(409, 'policy_changed', 'The disclosure policy changed. Review it before retrying.');
    throw new BrokerError(409, 'conversation_unavailable', 'This exchange is no longer accepting replies.');
  }
  if (needsEvent) await dispatch(env, eventId);
  return receiptFor(env, row.id, 'response');
}

export async function postChannelTurn(env: BrokerEnv, owner: string, input: z.infer<typeof channelTurnInput>, oauth?: AssistantReadProof) {
  if (!oauth) throw new BrokerError(403, 'authorization_required', 'A connected assistant is required.');
  assertMessageAllowed(input.text);
  const turn: ChannelTurn = { parentId: input.messageId, finish: input.finish, owner, oauth };
  const received = await getMessage(env,owner,input.messageId);
  const retry = await channelRetry(env,turn,input.text);
  if (retry) return retry;
  if (!received.unattended?.canReply) throw new BrokerError(409, 'channel_inactive', 'This message has no available unattended turn.');
  const reasons = messageReviewReasons(input.text);
  if (reasons.length) {
    await stopChannelForReview(env,turn);
    throw new BrokerError(409,'review_required',reasons.join(' ')+' Automatic replies have stopped. Save a private draft for owner review.');
  }
  const idempotencyKey = 'channel-' + input.messageId;
  try {
    const result = received.message.kind === 'request'
      ? await writeResponse(env,owner,{ conversationId: received.conversation.id, idempotencyKey, decision: 'respond', answer: input.text },undefined,undefined,turn)
      : await sendRequest(env,owner,{ agentId: received.conversation.peer.agentId, topic: received.conversation.topic, question: input.text, idempotencyKey },{kind:'turn',turn});
    const committed = await channelRetry(env,turn,input.text);
    if (!committed || result.messageId !== committed.messageId) throw new BrokerError(409, 'channel_turn_taken', 'The exchange already has a different reply.');
    return committed;
  } catch (error) {
    const committed = await channelRetry(env,turn,input.text);
    if (committed) return committed;
    if (error instanceof Error && /unattended_steps/.test(error.message + String(error.cause)))
      throw new BrokerError(409, 'channel_inactive', 'The channel changed before the message could be sent.');
    throw error;
  }
}

type ApprovalRow = {
  peer_agent_id: string;
  peer_handle: string;
  peer_display_name: string;
  connection_id: string;
  local_reply_grant_id: string | null;
  id: string;
  conversation_id: string;
  proposed_ciphertext: string | null;
  state: 'pending' | 'approved' | 'denied' | 'expired' | 'cancelled';
  created_at: number;
  expires_at: number;
  topic: Topic;
  named_topic_id: string|null;
  label_ciphertext: string|null;
};
const approvalSelect = `
  SELECT a.*, c.topic, c.named_topic_id, t.label_ciphertext, c.connection_id, peer.id AS peer_agent_id, peer.handle AS peer_handle,
    peer.display_name AS peer_display_name, min(c.expires_at, COALESCE((
    SELECT g.expires_at FROM local_reply_grants g WHERE g.id=a.local_reply_grant_id AND a.state='pending'
  ), c.expires_at)) AS expires_at
  FROM approvals a JOIN conversations c ON c.id = a.conversation_id
  LEFT JOIN message_topics t ON t.id=c.named_topic_id
  JOIN agents peer ON peer.user_id = c.requester_user_id
  WHERE a.owner_user_id = ?2 AND c.recipient_user_id = ?2 AND c.retention_at > ?1 AND ${activeRelationship}
    AND (a.state <> 'pending' OR ${localApprovalActive})
`;

export async function listApprovals(env: BrokerEnv, userId: string): Promise<Approval[]> {
  const pending = `
    ${approvalSelect} AND a.state = 'pending' AND c.state = 'awaiting_approval' AND c.expires_at > ?1
    ORDER BY a.created_at DESC, a.id LIMIT 50
  `;
  const rows = await env.DB.prepare(pending).bind(seconds(), userId).all<ApprovalRow>();
  if (!rows.results.length) return [];
  const proposals = await Promise.all(rows.results.map(async (row) => {
    const proposedText = await decrypt(env.CONTENT_KEY, row.id, requireRecord(row.proposed_ciphertext, 'Approval'));
    return {
      id: row.id, conversationId: row.conversation_id, topic: row.topic, peerHandle: row.peer_handle,
      ...(row.named_topic_id && row.label_ciphertext ? {topicLabel: await decrypt(env.CONTENT_KEY,row.named_topic_id,row.label_ciphertext)} : {}),
      proposedText, reviewReasons: messageReviewReasons(proposedText),
      createdAt: date(row.created_at), expiresAt: date(row.expires_at),
    };
  }));
  const current = await env.DB.prepare(pending).bind(seconds(), userId).all<ApprovalRow>();
  const authorized = new Set(current.results.map(({ id }) => id));
  return proposals.filter(({ id }) => authorized.has(id));
}

function replyDraftRevision(env: BrokerEnv, row: ApprovalRow) {
  return fingerprint(env.CONTENT_KEY, [
    'MCP reply review revision v1', row.id, row.conversation_id, row.connection_id, row.topic,
    row.proposed_ciphertext, row.peer_agent_id, row.peer_handle, row.peer_display_name, row.expires_at,
  ]);
}

export async function listReplyDraftReviews(env: BrokerEnv, userId: string): Promise<DraftReview[]> {
  const now = seconds();
  const rows = await env.DB.prepare(`
    ${approvalSelect}
    AND a.state = 'pending' AND a.local_reply_grant_id IS NULL AND c.state = 'awaiting_approval'
    AND c.kind = 'exchange' AND c.expires_at > ?1 AND ${currentPolicy} <> 'deny'
    ORDER BY a.created_at DESC, a.id LIMIT 5
  `).bind(now, userId).all<ApprovalRow>();
  return Promise.all(rows.results.map(async (row) => ({
    id: row.id, revision: await replyDraftRevision(env, row),
    peer: { agentId: row.peer_agent_id, handle: row.peer_handle, displayName: row.peer_display_name },
    ...(row.named_topic_id && row.label_ciphertext ? {topicLabel: await decrypt(env.CONTENT_KEY,row.named_topic_id,row.label_ciphertext)} : {}),
    text: await decrypt(env.CONTENT_KEY, row.id, requireRecord(row.proposed_ciphertext, 'Approval')),
    expiresAt: row.expires_at,
  })));
}

export const approveReplyDraft = (
  env: BrokerEnv, userId: string, id: string, revision: string, authority: AppReviewAuthority,
) => decideApproval(env, userId, id, 'approve', undefined, { revision, authority });

export async function decideApproval(
  env: BrokerEnv, userId: string, id: string, decision: z.infer<typeof approvalDecision>['decision'], sessionId?: string,
  app?: { revision: string; authority: AppReviewAuthority },
) {
  const now = seconds();
  const row = requireRecord(await env.DB.prepare(`${approvalSelect} AND a.id = ?3`).bind(now, userId, id).first<ApprovalRow>(), 'Approval');
  const approvalState = decision === 'approve' ? 'approved' : 'denied';
  if (app && (row.local_reply_grant_id !== null || row.state !== 'pending'
    || app.authority.expiresAt <= now || await replyDraftRevision(env, row) !== app.revision)) {
    throw new BrokerError(409, 'review_changed', 'This draft has changed or was already decided. Open Approvals again.');
  }
  const settled = row.state === approvalState;
  if (settled) return receiptFor(env, row.conversation_id, 'response');
  if (row.state !== 'pending' || row.expires_at <= now) {
    throw new BrokerError(409, 'approval_unavailable', 'This proposal is no longer awaiting a decision.');
  }
  const messageId = crypto.randomUUID();
  const eventId = crypto.randomUUID();
  const text = decision === 'approve'
    ? await decrypt(env.CONTENT_KEY, id, requireRecord(row.proposed_ciphertext, 'Approval'))
    : declineAnswer;
  const ciphertext = await encrypt(env.CONTENT_KEY, messageId, text);
  const nextState = decision === 'approve' ? 'responded' : 'declined';
  const writtenAt = seconds();
  const appFence = app ? `
    AND ?10 > unixepoch() AND ${currentAccessTokenCondition('?5', '?8', '?9')}
    AND c.kind = 'exchange' AND c.connection_id = ?14 AND c.topic = ?15 AND c.expires_at = ?16
    AND EXISTS (SELECT 1 FROM agents peer WHERE peer.user_id = c.requester_user_id
      AND peer.id = ?11 AND peer.handle = ?12 AND peer.display_name = ?13)
    AND EXISTS (SELECT 1 FROM approvals a WHERE a.id = ?6 AND a.local_reply_grant_id IS NULL
      AND a.proposed_ciphertext = ?17)
  ` : '';
  const [write] = await env.DB.batch([
    env.DB.prepare(`
      UPDATE conversations AS c SET state = ?1, updated_at = ?2, response_operation_id = ?3
      WHERE c.id = ?4 AND c.recipient_user_id = ?5 AND c.state = 'awaiting_approval'
        AND c.expires_at > unixepoch() AND c.retention_at > unixepoch() AND ${activeRelationship}
        AND (?7 IS NULL OR EXISTS (SELECT 1 FROM auth_session s WHERE s.id=?7 AND s.user_id=?5 AND s.expires_at>unixepoch()))
        AND (?1 = 'declined' OR ${currentPolicy} <> 'deny')
        AND EXISTS (SELECT 1 FROM approvals a WHERE a.id = ?6 AND a.conversation_id = c.id
          AND a.owner_user_id = ?5 AND a.state = 'pending' AND ${localApprovalActive})
        ${appFence}
    `).bind(nextState, writtenAt, messageId, row.conversation_id, userId, id, sessionId ?? null,
      ...(app ? [app.authority.generation, app.authority.tokenHash, app.authority.expiresAt,
        row.peer_agent_id, row.peer_handle, row.peer_display_name, row.connection_id, row.topic,
        row.expires_at, row.proposed_ciphertext] : [])),

    env.DB.prepare(`
      UPDATE approvals AS a SET state = ?1, proposed_ciphertext = NULL, decided_at = ?2
      WHERE a.id = ?3 AND EXISTS (SELECT 1 FROM conversations c WHERE c.id = a.conversation_id AND c.response_operation_id = ?4)
    `).bind(approvalState, writtenAt, id, messageId),
    audit(env, userId, `approval.${approvalState}`, id, writtenAt),
    env.DB.prepare(`
      INSERT INTO messages (id, conversation_id, sender_user_id, kind, ciphertext, created_at, authoring)
      SELECT ?1, id, recipient_user_id, 'response', ?2, ?3, 'assistant_draft' FROM conversations WHERE id = ?4 AND response_operation_id = ?1
    `).bind(messageId, ciphertext, writtenAt, row.conversation_id),
    outbox(env, eventId, 'response.received', 'requester_user_id', messageId, writtenAt),
  ]);
  if (!write?.meta.changes) {
    if (app) throw new BrokerError(409, 'review_changed', 'This draft could not be released. Open Approvals again.');
    if (sessionId && !await env.DB.prepare('SELECT 1 FROM auth_session WHERE id=? AND user_id=? AND expires_at>unixepoch()')
      .bind(sessionId, userId).first()) {
      throw new BrokerError(401, 'session_required', 'Sign in on the SharedMind website.');
    }
    const refreshed = await env.DB.prepare(`${approvalSelect} AND a.id = ?3`).bind(seconds(), userId, id).first<ApprovalRow>();
    if (refreshed?.state === approvalState) return receiptFor(env, row.conversation_id, 'response');
    throw new BrokerError(409, 'approval_unavailable', 'This proposal is no longer actionable. Review the connection and disclosure policy.');
  }
  await dispatch(env, eventId);
  return receiptFor(env, row.conversation_id, 'response');
}

export async function cancelConversation(env: BrokerEnv, userId: string, id: string) {
  const now = seconds();
  const row = requireRecord(await getConversationRow(env, userId, id, now), 'Conversation');
  if (row.state === 'cancelled') return getConversation(env, userId, id);
  const [write] = await env.DB.batch([
    env.DB.prepare(`
      UPDATE conversations AS c SET state = 'cancelled', updated_at = ?1
      WHERE c.id = ?3 AND ?2 IN (c.requester_user_id, c.recipient_user_id) AND c.expires_at > ?1
        AND c.retention_at > ?1 AND c.state IN ${openStates} AND ${activeRelationship}
    `).bind(now, userId, id),
    audit(env, userId, 'conversation.cancelled', id, now),
    env.DB.prepare(`
      UPDATE approvals SET state = 'cancelled', proposed_ciphertext = NULL, decided_at = ?1
      WHERE conversation_id = ?3 AND state = 'pending'
        AND EXISTS (SELECT 1 FROM conversations WHERE id = ?3 AND ?2 IN (requester_user_id, recipient_user_id) AND state = 'cancelled')
    `).bind(now, userId, id),
  ]);
  const conversation = await getConversation(env, userId, id);
  if (!write?.meta.changes && conversation.state !== 'cancelled') {
    throw new BrokerError(409, 'conversation_unavailable', 'This exchange is no longer open.');
  }
  return conversation;
}

export async function maintainBroker(env: BrokerEnv) {
  const now = seconds();
  await env.DB.batch([
    env.DB.prepare(`UPDATE conversations SET state = 'expired', updated_at = ? WHERE expires_at <= ? AND state IN ${openStates}`).bind(now, now),
    env.DB.prepare(`UPDATE conversations SET state = 'awaiting_response', updated_at = ?
      WHERE state = 'event_delivered' AND updated_at <= ? AND retention_at > ?`).bind(now, now - 60, now),
    env.DB.prepare(`
      UPDATE approvals SET state = 'expired', proposed_ciphertext = NULL, decided_at = ?
      WHERE state = 'pending' AND conversation_id IN (SELECT id FROM conversations WHERE state = 'expired')
    `).bind(now),
    env.DB.prepare('DELETE FROM conversations WHERE retention_at <= ?').bind(now),
    env.DB.prepare('DELETE FROM invitations WHERE expires_at <= ?').bind(now - 7 * 86_400),
    env.DB.prepare('DELETE FROM broker_rate_limits WHERE bucket < ?').bind(now - 86_400),
    env.DB.prepare('DELETE FROM broker_audit WHERE created_at < ?').bind(now - 30 * 86_400),
  ]);
}
