import { z } from 'zod';
import { assertShareable, BrokerError, idempotencyKey, uid } from './contracts';
import { activeRelationship, audit, date, openStates, requireRecord, seconds, type BrokerEnv } from './db';
import { getMemory, readMemoryContent } from './memories';
import { type AssistantReadProof, type MemoryReadAccess, checkMemoryReader, recordMemoryReturn } from './memory-access';

const liveLimit = 10;
const retryLimit = 200;
const visibleSummary = z.strictObject({ id: uid, title: z.string().max(100) });

export const exchangeAttachmentInput = z.strictObject({
  memoryId: uid, revision: uid, idempotencyKey,
});
export const exchangeMemoriesInput = z.strictObject({ conversationId: uid, attachmentId: uid.optional() });
export const exchangeMemoriesOutput = z.strictObject({
  attachments: z.array(visibleSummary).max(liveLimit).optional(),
  attachment: visibleSummary.extend({ text: z.string().max(4_000) }).optional(),
});

const liveExchange = `c.kind = 'exchange' AND c.retention_at > unixepoch() AND ${activeRelationship}
  AND (c.state = 'responded' OR (c.state IN ${openStates} AND c.expires_at > unixepoch()))
  AND EXISTS (SELECT 1 FROM messages request WHERE request.conversation_id = c.id AND request.kind = 'request')`;
const participant = '?2 IN (c.requester_user_id, c.recipient_user_id)';
const currentMemory = 'g.revoked_at IS NULL AND m.content_revision = g.content_revision AND m.retention_at > unixepoch()';
const attachmentJoin = `FROM exchange_memory_attachments g
  JOIN conversations c ON c.id = g.conversation_id
  JOIN memories m ON m.id = g.memory_id AND m.owner_user_id = g.owner_user_id`;

export const exchangeMemoryExpiresAt = `min(m.retention_at, c.retention_at,
  CASE WHEN c.state='responded' THEN c.retention_at ELSE c.expires_at END)`;

export function outgoingExchangeMemorySelection(columns: string, suffix = '') {
  return `SELECT ${columns} ${attachmentJoin}
    WHERE c.connection_id = ?1 AND g.owner_user_id = ?2 AND ${participant}
      AND ${liveExchange} AND ${currentMemory} ${suffix}`;
}

type ExchangeEnv = Pick<BrokerEnv, 'DB' | 'CONTENT_KEY'>;
type AttachmentRow = {
  id: string; owner_user_id: string; memory_id: string; ciphertext: string; content_revision: string; connection_id: string;
};
type RetryRow = { id: string; conversation_id: string; memory_id: string; request_revision: string; active: number };
type AttachInput = z.output<typeof exchangeAttachmentInput>;

function exchangeScope(env: ExchangeEnv, conversationId: string, userId: string) {
  return env.DB.prepare(`
    SELECT c.id FROM conversations c WHERE c.id = ?1 AND ${participant} AND ${liveExchange}
  `).bind(conversationId, userId);
}

function attachmentSelection(columns: string, suffix = '') {
  return `
    SELECT ${columns} ${attachmentJoin}
    WHERE c.id = ?1 AND ${participant} AND ${liveExchange} AND ${currentMemory}
      AND g.owner_user_id IN (c.requester_user_id, c.recipient_user_id)
      AND (?3 = 0 OR g.owner_user_id <> ?2) ${suffix}
  `;
}

function loadWording(env: ExchangeEnv, row: AttachmentRow) {
  return readMemoryContent(env, { id: row.memory_id, ciphertext: row.ciphertext });
}

const details = 'g.id, g.owner_user_id, g.memory_id, m.ciphertext, m.content_revision, c.connection_id';

async function listAttachments(env: ExchangeEnv, userId: string, conversationId: string, access: MemoryReadAccess) {
  const query = (columns: string, suffix = '') =>
    env.DB.prepare(attachmentSelection(columns, suffix)).bind(conversationId, userId, Number(access.channel === 'assistant'));
  const { results } = await query(details, 'ORDER BY g.created_at, g.id').all<AttachmentRow>();
  const rows = await Promise.all(results.map(async row => ({
    id: row.id, title: (await loadWording(env, row)).title, mine: row.owner_user_id === userId,
    contentRevision: row.content_revision,
  })));
  const guard = checkMemoryReader(env, userId, access);
  const [current, scope, reader] = await env.DB.batch<{ id: string; content_revision: string }>([
    query('g.id, m.content_revision'), exchangeScope(env, conversationId, userId),
    ...(guard ? [guard] : []),
  ]);
  requireRecord(scope?.results[0], 'Exchange');
  if (guard) requireRecord(reader?.results[0], 'Exchange');
  const revisions = new Map(current?.results.map(row => [row.id, row.content_revision]));
  return rows.filter(row => revisions.get(row.id) === row.contentRevision)
    .map(({ id, title, mine }) => ({ id, title, mine }));
}

export function listWebsiteExchangeAttachments(env: ExchangeEnv, userId: string, conversationId: string, sessionId?: string) {
  return listAttachments(env, userId, conversationId, { channel: 'website', sessionId });
}

export async function readExchangeAttachment(
  env: ExchangeEnv, userId: string, conversationId: string, attachmentId: string,
  access: MemoryReadAccess = { channel: 'website' },
) {
  const peerOnly = Number(access.channel === 'assistant');
  const row = requireRecord(
    await env.DB.prepare(attachmentSelection(details, 'AND g.id = ?4'))
      .bind(conversationId, userId, peerOnly, attachmentId).first<AttachmentRow>(),
    'Exchange attachment',
  );
  const { title, text } = await loadWording(env, row);
  const bindings = [conversationId, userId, peerOnly, attachmentId, row.content_revision];
  const suffix = 'AND g.id = ?4 AND m.content_revision = ?5';
  if (row.owner_user_id !== userId) {
    await recordMemoryReturn(env, userId, access, { scope: 'exchange', connectionId: row.connection_id, conversationId }, {
      sql: attachmentSelection('m.id AS memory_id', suffix), bindings,
    }, 'Exchange attachment');
  } else {
    const guard = checkMemoryReader(env, userId, access);
    const [current, reader] = await env.DB.batch([
      env.DB.prepare(attachmentSelection('g.id', suffix)).bind(...bindings), ...(guard ? [guard] : []),
    ]);
    requireRecord(current?.results[0], 'Exchange attachment');
    if (guard) requireRecord(reader?.results[0], 'Exchange attachment');
  }
  return { id: row.id, title, text };
}

export async function readExchangeMemories(
  env: ExchangeEnv, userId: string, { conversationId, attachmentId }: z.output<typeof exchangeMemoriesInput>, oauth?: AssistantReadProof,
) {
  if (attachmentId) return { attachment: await readExchangeAttachment(env, userId, conversationId, attachmentId, { channel: 'assistant', oauth }) };
  const rows = await listAttachments(env, userId, conversationId, { channel: 'assistant', oauth });
  return { attachments: rows.map(({ id, title }) => ({ id, title })) };
}

export async function listMemoryExchangeAccess(env: ExchangeEnv, userId: string, memoryId: string, after?: string) {
  const limit = 50;
  const { results } = await env.DB.prepare(`
    SELECT g.id, c.id AS conversation_id, g.created_at, peer.handle, peer.display_name ${attachmentJoin}
    JOIN agents peer ON peer.user_id = CASE WHEN c.requester_user_id = ?1 THEN c.recipient_user_id ELSE c.requester_user_id END
    WHERE g.owner_user_id=?1 AND g.memory_id=?2 AND ?1 IN (c.requester_user_id,c.recipient_user_id)
      AND ${liveExchange} AND ${currentMemory} AND (?3 IS NULL OR g.id>?3)
    ORDER BY g.id LIMIT ?4
  `).bind(userId, memoryId, after ?? null, limit + 1).all<{
    id: string; conversation_id: string; created_at: number; handle: string; display_name: string;
  }>();
  const attachments = results.slice(0, limit).map(row => ({
    id: row.id, conversationId: row.conversation_id, attachedAt: date(row.created_at),
    peer: { handle: row.handle, displayName: row.display_name },
  }));
  return { attachments, nextAttachment: results.length > limit ? attachments.at(-1)!.id : null };
}

function retryLookup(env: ExchangeEnv, userId: string, key: string) {
  return env.DB.prepare(`
    SELECT g.id, g.conversation_id, g.memory_id, g.request_revision,
      (${currentMemory} AND ${liveExchange}
        AND g.owner_user_id IN (c.requester_user_id, c.recipient_user_id)) AS active
    ${attachmentJoin} WHERE g.owner_user_id = ?1 AND g.request_key = ?2
  `).bind(userId, key);
}

function retryResult(row: RetryRow, conversationId: string, input: AttachInput, created = false) {
  if (row.conversation_id !== conversationId || row.memory_id !== input.memoryId || row.request_revision !== input.revision) {
    throw new BrokerError(409, 'idempotency_conflict', 'This retry key belongs to another attachment request.');
  }
  if (row.active !== 1) {
    throw new BrokerError(409, 'attachment_unavailable', 'This attachment ended. Review the current wording before sharing again.');
  }
  return { attachmentId: row.id, deduplicated: !created };
}

function assertReviewedRevision(revision: string, input: AttachInput) {
  if (revision !== input.revision) {
    throw new BrokerError(409, 'memory_changed', 'This memory changed. Reopen the preview and review the current wording.');
  }
}

export async function attachExchangeMemory(env: BrokerEnv, userId: string, conversationId: string, input: AttachInput, sessionId?: string) {
  const lookup = retryLookup(env, userId, input.idempotencyKey);
  const previous = await lookup.first<RetryRow>();
  if (previous) return retryResult(previous, conversationId, input);

  const scope = exchangeScope(env, conversationId, userId);
  requireRecord(await scope.first(), 'Exchange');
  const memory = await getMemory(env, userId, input.memoryId);
  assertReviewedRevision(memory.revision, input);
  assertShareable(memory.title + '\n' + memory.text);
  const id = crypto.randomUUID();
  const [insert, , retry, exchange] = await env.DB.batch<RetryRow>([
    env.DB.prepare(`
      INSERT INTO exchange_memory_attachments
        (id, conversation_id, owner_user_id, memory_id, content_revision, request_revision, request_key, created_at)
      SELECT ?3, c.id, m.owner_user_id, m.id, m.content_revision, m.revision, ?6, unixepoch()
      FROM conversations c JOIN memories m ON m.id = ?4 AND m.owner_user_id = ?2
      WHERE c.id = ?1 AND ${participant} AND ${liveExchange} AND m.revision = ?5 AND m.retention_at > unixepoch()
        AND (?9 IS NULL OR EXISTS (SELECT 1 FROM auth_session a WHERE a.id=?9 AND a.user_id=?2 AND a.expires_at>unixepoch()))
        AND (SELECT count(*) FROM exchange_memory_attachments existing
          JOIN memories current ON current.id = existing.memory_id AND current.content_revision = existing.content_revision
          WHERE existing.conversation_id = c.id AND existing.owner_user_id = ?2 AND existing.revoked_at IS NULL
            AND current.retention_at > unixepoch()) < ?7
        AND (SELECT count(*) FROM exchange_memory_attachments
          WHERE conversation_id = c.id AND owner_user_id = ?2) < ?8
      ON CONFLICT DO NOTHING
    `).bind(conversationId, userId, id, input.memoryId, input.revision, input.idempotencyKey, liveLimit, retryLimit, sessionId ?? null),
    audit(env, userId, 'exchange_memory.attached', id, seconds()),
    lookup,
    scope,
  ]);
  const saved = retry?.results[0];
  if (saved) return retryResult(saved, conversationId, input, !!insert?.meta.changes);
  const reader = checkMemoryReader(env, userId, { channel: 'website', sessionId });
  if (reader && !await reader.first()) throw new BrokerError(401, 'session_required', 'Sign in on the SharedMind website.');
  requireRecord(exchange?.results[0], 'Exchange');
  assertReviewedRevision((await getMemory(env, userId, input.memoryId)).revision, input);
  throw new BrokerError(409, 'attachment_conflict', 'This note is already attached or the exchange reached its attachment limit.');
}

export async function revokeExchangeMemory(env: BrokerEnv, userId: string, conversationId: string, attachmentId: string, sessionId?: string) {
  const ownership = `g.id = ?1 AND g.conversation_id = ?2 AND g.owner_user_id = ?3
    AND (?4 IS NULL OR EXISTS (SELECT 1 FROM auth_session a WHERE a.id=?4 AND a.user_id=?3 AND a.expires_at>unixepoch()))
    AND EXISTS (SELECT 1 FROM conversations c WHERE c.id = g.conversation_id
      AND c.kind = 'exchange' AND ?3 IN (c.requester_user_id, c.recipient_user_id))`;
  const [, , found] = await env.DB.batch([
    env.DB.prepare(`
      UPDATE exchange_memory_attachments AS g SET revoked_at = unixepoch()
      WHERE ${ownership} AND g.revoked_at IS NULL
    `).bind(attachmentId, conversationId, userId, sessionId ?? null),
    audit(env, userId, 'exchange_memory.revoked', attachmentId, seconds()),
    env.DB.prepare(`
      SELECT g.id FROM exchange_memory_attachments g WHERE ${ownership}
    `).bind(attachmentId, conversationId, userId, sessionId ?? null),
  ]);
  requireRecord(found?.results[0], 'Exchange attachment');
}
