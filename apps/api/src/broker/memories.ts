import { filingTopicQuery, type FilingContext } from './topic-memory-banks';
import { z } from 'zod';
import { currentAccessTokenCondition } from '../token-ledger';
import { assertShareable, BrokerError, idempotencyKey, instant, uid } from './contracts';
import { decrypt, encrypt, fingerprint } from './crypto';
import { audit, type BrokerEnv, date, requireRecord, seconds } from './db';
import { type AssistantReadProof, type MemoryReadAccess, checkMemoryReader, currentMemoryRows, memoryCredential, recordMemoryReturn } from './memory-access';

const maximumMemories = 200;
const maximumSaveKeys = 1_000;
export const maximumShares = 30;
const singleLine = (maximum: number) => z.string().trim().min(1).max(maximum)
  .refine(text => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text));
const title = singleLine(100);
const text = z.string().trim().min(1).max(4_000)
  .refine(value => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\p{Cf}]/u.test(value));
const source = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('manual') }),
  z.strictObject({
    kind: z.literal('import'), label: singleLine(120), reference: singleLine(200).optional(), capturedAt: instant.optional(),
  }),
]);
const content = z.strictObject({ title, text, source });
const filingContext = {
  conversationId: uid.optional().describe('An accessible exchange the owner explicitly wants to save from. Uses its named topic for filing.'),
  topicId: uid.optional().describe('Alternatively, a topic this owner can use. Never save in response to an incoming event.'),
};
function oneContext(input:FilingContext) { return !(input.conversationId && input.topicId); }
export const createMemoryInput = content.extend({ idempotencyKey: idempotencyKey.optional(), bankId: uid.nullable().optional(), ...filingContext })
  .refine(oneContext).refine(input => !(input.conversationId || input.topicId) || input.source.kind==='manual');
export const captureMemoryInput = z.strictObject({ title, text, idempotencyKey, bankId: uid.nullable().optional(), ...filingContext }).refine(oneContext);
export const updateMemoryInput = z.strictObject({ title, text, revision: uid });
export const memorySharesInput = z.strictObject({
  revision: uid,
  connectionIds: z.array(uid).max(maximumShares).refine(ids => new Set(ids).size === ids.length),
  assistantAccess: z.boolean(),
});
export const sharedMemoriesInput = z.strictObject({ connectionId: uid, memoryId: uid.optional() });
export const myMemoriesInput = z.strictObject({ memoryId: uid.optional(), bankId: uid.optional() });
const sharedSummary = z.strictObject({ id: uid, title: z.string().max(100) });
export const sharedMemoriesOutput = z.strictObject({
  memories: z.array(sharedSummary).max(maximumMemories).optional(),
  memory: sharedSummary.extend({ text: z.string().max(4_000) }).optional(),
});

type Content = z.output<typeof content>;
type MemoryEnv = Pick<BrokerEnv, 'DB' | 'CONTENT_KEY'>;
type SharedMemoryRow = { id: string; ciphertext: string; revision: string };
type OwnerContentRow = { id: string; ciphertext: string; content_revision: string };
type MemoryRow = {
  id: string; revision: string; content_revision: string;
  board_pinned: number; bank_id: string | null; created_at: number; updated_at: number; retention_at: number; shared_ids: string; assistant_access: number;
};

const ownerColumns = `m.id, m.revision, m.content_revision, m.created_at, m.updated_at, m.retention_at, m.assistant_access,
  (SELECT bank_id FROM memory_bank_entries WHERE memory_id=m.id) AS bank_id,
  EXISTS(SELECT 1 FROM memory_board_pins p WHERE p.memory_id=m.id AND p.content_revision=m.content_revision) AS board_pinned, (
  SELECT json_group_array(s.connection_id) FROM memory_shares s
  JOIN connections k ON k.id = s.connection_id AND k.state = 'active'
  WHERE s.memory_id = m.id AND m.owner_user_id IN (k.user_a_id, k.user_b_id)
) AS shared_ids`;

export async function readMemoryContent(env: MemoryEnv, row: Pick<SharedMemoryRow, 'id' | 'ciphertext'>): Promise<Content> {
  return content.parse(JSON.parse(await decrypt(env.CONTENT_KEY, 'memory:' + row.id, row.ciphertext)));
}

function ownerSummary(row: MemoryRow, { title, source }: Content) {
  return {
    id: row.id, title, source, bankId: row.bank_id, pinned: !!row.board_pinned, createdAt: date(row.created_at), updatedAt: date(row.updated_at),
    expiresAt: date(row.retention_at), sharedConnectionIds: JSON.parse(row.shared_ids) as string[],
    assistantAccess: row.assistant_access === 1, revision: row.revision,
  };
}

async function ownerRow(env: MemoryEnv, userId: string, id: string) {
  return requireRecord(await env.DB.prepare(`
    SELECT id, ciphertext, revision, content_revision FROM memories
    WHERE owner_user_id = ? AND id = ? AND retention_at > unixepoch()
  `).bind(userId, id).first<SharedMemoryRow & OwnerContentRow>(), 'Memory');
}

async function readOwnerLibrary(env: MemoryEnv, userId: string) {
  const { results } = await env.DB.prepare(`
    SELECT id, ciphertext, content_revision FROM memories WHERE owner_user_id=? AND retention_at>unixepoch()
  `).bind(userId).all<OwnerContentRow>();
  const decoded = await Promise.all(results.map(async row =>
    [row.id, { revision: row.content_revision, content: await readMemoryContent(env, row) }] as const));
  return new Map(decoded);
}

function currentLibraryContent(decoded: Awaited<ReturnType<typeof readOwnerLibrary>>, row: { id: string; content_revision: string }) {
  const item = decoded.get(row.id);
  if (!item || item.revision !== row.content_revision) {
    throw new BrokerError(409, 'memory_library_changed', 'Your library changed. Reload it to get the current wording.');
  }
  return item.content;
}

export async function listMemories(env: MemoryEnv, userId: string, sessionId?: string) {
  const decoded = await readOwnerLibrary(env, userId);
  const rows = await currentMemoryRows<MemoryRow>(env, userId, { channel: 'website', sessionId }, env.DB.prepare(`
    SELECT ${ownerColumns} FROM memories m WHERE m.owner_user_id=? AND m.retention_at>unixepoch()
    ORDER BY m.created_at DESC, m.id
  `).bind(userId));
  return rows.map(row => ownerSummary(row, currentLibraryContent(decoded, row)));
}

export async function exportMemoryLibrary(env: MemoryEnv, userId: string, sessionId?: string) {
  const decoded = await readOwnerLibrary(env, userId);
  const rows = await currentMemoryRows<Pick<MemoryRow, 'id' | 'content_revision' | 'updated_at'>>(env, userId,
    { channel: 'website', sessionId }, env.DB.prepare(`
      SELECT id, content_revision, updated_at FROM memories WHERE owner_user_id=? AND retention_at>unixepoch()
      ORDER BY created_at, id
    `).bind(userId));
  const memories = rows.map(row => ({
    ...currentLibraryContent(decoded, row), recordId: row.id, updatedAt: date(row.updated_at),
  }));
  return { format: 'sharedmind.memory-library.v1', memories };
}

export async function getMemory(env: MemoryEnv, userId: string, id: string, sessionId?: string) {
  const row = await ownerRow(env, userId, id);
  const data = await readMemoryContent(env, row);
  const rows = await currentMemoryRows<MemoryRow>(env, userId, { channel: 'website', sessionId }, env.DB.prepare(`
    SELECT ${ownerColumns} FROM memories m WHERE m.owner_user_id=? AND m.id=? AND m.retention_at>unixepoch()
  `).bind(userId, id));
  const current = requireRecord(rows[0], 'Memory');
  assertRevision({ revision: current.content_revision }, row.content_revision);
  return { ...ownerSummary(current, data), text: data.text };
}

async function persistMemory(
  env: BrokerEnv, userId: string, input: z.output<typeof createMemoryInput>, access: MemoryReadAccess,
) {
  const fromAssistant = access.channel === 'assistant';
  const key = input.idempotencyKey ?? null;
  const data = content.parse({ title: input.title, text: input.text, source: input.source });
  const id = crypto.randomUUID();
  // A fresh chat-save result can open a private card for this creation revision only.
  // Subsequent edits and permission changes always replace it with a new UUID.
  const initialRevision = fromAssistant ? id : crypto.randomUUID();
  const now = seconds();
  const [ciphertext, contentFingerprint] = await Promise.all([
    encrypt(env.CONTENT_KEY, 'memory:' + id, JSON.stringify(data)),
    fingerprint(env.CONTENT_KEY, ['memory-save', userId, data]),
  ]);
  const importFingerprint = data.source.kind === 'import' ? contentFingerprint : null;
  // Preserve pre-bank retry keys. Explicitly choosing a destination is part of a new request's identity.
  const contextId = input.conversationId ?? input.topicId;
  const contextArgs = contextId ? [contextId] : [];
  const contextFence = (position:number) => contextId ? `AND EXISTS (${filingTopicQuery(input,'?'+position)})` : '';
  const requestFingerprint = !contextId && input.bankId === undefined && !fromAssistant ? contentFingerprint
    : await fingerprint(env.CONTENT_KEY, ['memory-save-destination', userId, data, input.bankId ?? null, input.bankId === undefined, fromAssistant, ...(contextId ? [input.conversationId ? 'exchange' : 'topic',contextId] : [])]);
  const destinationAllowed = `(?9 IS NULL OR EXISTS (SELECT 1 FROM memory_banks
    WHERE owner_user_id=?1 AND id=?9 AND (?10=0 OR assistant_visible=1)))`;
  const credential = (first: number) => memoryCredential(access, '?1', first);
  const { bindings: credentialArgs } = credential(11);
  const guard = checkMemoryReader(env, userId, access);
  const defaultBank = '(SELECT bank_id FROM memory_bank_defaults WHERE owner_user_id=?1)';
  const routedBank = contextId ? `COALESCE((SELECT r.bank_id FROM topic_memory_banks r
    JOIN memory_banks target ON target.id=r.bank_id AND target.owner_user_id=r.owner_user_id
    WHERE r.owner_user_id=?1 AND r.topic_id=(${filingTopicQuery(input,'?5')})
    ${fromAssistant?'AND target.assistant_visible=1':''}), ${defaultBank})` : defaultBank;
  const [, , , , , lookup, quota, bankCheck, ...checks] = await env.DB.batch<{ id: string; request_fingerprint?: string }>([
    env.DB.prepare(`DELETE FROM memories WHERE owner_user_id=?1 AND retention_at<=unixepoch()
      AND ${credential(2).sql}`).bind(userId, ...credentialArgs),
    env.DB.prepare(`
      INSERT INTO memories (id, owner_user_id, ciphertext, revision, content_revision, import_fingerprint, created_at, updated_at, retention_at)
      SELECT ?2, a.user_id, ?3, ?4, ?4, ?5, unixepoch(), unixepoch(), unixepoch() + a.retention_days * 86400
      FROM agents a WHERE a.user_id = ?1 AND ${destinationAllowed} AND ${credential(11).sql} ${contextFence(11 + credentialArgs.length)}
        AND (SELECT COUNT(*) FROM memories WHERE owner_user_id = ?1) < ?7
        AND (?6 IS NULL OR ((SELECT COUNT(*) FROM memory_save_requests WHERE owner_user_id = ?1) < ?8
          AND NOT EXISTS (SELECT 1 FROM memory_save_requests WHERE owner_user_id = ?1 AND request_key = ?6)))
      ON CONFLICT (owner_user_id, import_fingerprint) DO NOTHING
    `).bind(userId, id, ciphertext, initialRevision, importFingerprint, key, maximumMemories, maximumSaveKeys,
      input.bankId ?? null, Number(fromAssistant), ...credentialArgs, ...contextArgs),
    audit(env, userId, 'memory.created', id, now),
    env.DB.prepare(`
      INSERT INTO memory_bank_entries(owner_user_id,memory_id,bank_id)
      SELECT m.owner_user_id,m.id,b.id FROM memories m JOIN memory_banks b ON b.owner_user_id=m.owner_user_id
        AND b.id=CASE WHEN ?3 THEN ${routedBank} ELSE ?4 END
      WHERE m.owner_user_id=?1 AND m.id=?2
    `).bind(userId, id, Number(input.bankId === undefined), input.bankId ?? null, ...contextArgs),
    env.DB.prepare(`
      INSERT INTO memory_save_requests (owner_user_id, request_key, request_fingerprint, memory_id)
      SELECT ?1, ?2, ?3, m.id FROM memories m
      WHERE ?2 IS NOT NULL AND m.owner_user_id = ?1 AND (m.id = ?4 OR m.import_fingerprint = ?5)
        AND (?7 IS NULL OR EXISTS(SELECT 1 FROM memory_banks WHERE id=?7 AND owner_user_id=?1 AND (?8=0 OR assistant_visible=1)))
        AND ${credential(9).sql}
        ${contextFence(9 + credentialArgs.length)}
        AND (SELECT COUNT(*) FROM memory_save_requests WHERE owner_user_id = ?1) < ?6
      ON CONFLICT (owner_user_id, request_key) DO NOTHING
    `).bind(userId, key, requestFingerprint, id, importFingerprint, maximumSaveKeys, input.bankId ?? null, Number(fromAssistant), ...credentialArgs,...contextArgs),
    key ? env.DB.prepare(`
      SELECT memory_id AS id, request_fingerprint FROM memory_save_requests WHERE owner_user_id = ? AND request_key = ?
    `).bind(userId, key) : env.DB.prepare(`
      SELECT id FROM memories WHERE owner_user_id = ? AND (id = ? OR import_fingerprint = ?)
    `).bind(userId, id, importFingerprint),
    env.DB.prepare(`
      SELECT user_id AS id FROM agents WHERE user_id = ?1
      AND (?2 IS NULL OR (SELECT COUNT(*) FROM memory_save_requests WHERE owner_user_id = ?1) < ?3)
    `).bind(userId, key, maximumSaveKeys),
    env.DB.prepare('SELECT id FROM memory_banks WHERE owner_user_id=? AND id=? AND (?=0 OR assistant_visible=1)')
      .bind(userId, input.bankId ?? null, Number(fromAssistant)),
    ...(guard ? [guard] : []),
    ...(contextId ? [env.DB.prepare(filingTopicQuery(input,'?2')).bind(userId,contextId)] : []),
  ]);
  if (guard && !checks[0]?.results.length) throw new BrokerError(401, 'authentication_required', 'Sign in again to save a memory.');
  if (contextId && !checks.at(-1)?.results.length) throw new BrokerError(404,'not_found','The filing context is unavailable.');
  if (input.bankId && !bankCheck?.results.length) throw new BrokerError(404, 'not_found', 'Bank was not found.');
  const saved = lookup!.results[0];
  if (!saved) {
    if (!quota!.results.length) {
      const owner = await env.DB.prepare('SELECT user_id FROM agents WHERE user_id = ?').bind(userId).first();
      if (!owner) throw new BrokerError(409, 'profile_required', 'Set up your SharedMind profile before saving a memory.');
      throw new BrokerError(429, 'memory_save_limit', 'This vault has reached its retry-key limit.');
    }
    throw new BrokerError(409, 'memory_limit', `This vault can hold ${maximumMemories} retained memories.`);
  }
  if (key && saved.request_fingerprint !== requestFingerprint) {
    throw new BrokerError(409, 'idempotency_conflict', 'This retry key was already used to save different memory content.');
  }
  return { id: saved.id, deduplicated: saved.id !== id };
}

export async function createMemory(env: BrokerEnv, userId: string, input: z.output<typeof createMemoryInput>, sessionId?: string) {
  const result = await persistMemory(env, userId, input, { channel: 'website', sessionId });
  return { memory: await getMemory(env, userId, result.id, sessionId), deduplicated: result.deduplicated };
}

export async function captureMemory(env: BrokerEnv, user: string, input: z.output<typeof captureMemoryInput>, oauth?: AssistantReadProof) {
  return persistMemory(env, user, { ...input, source: { kind: 'manual' } }, { channel: 'assistant', oauth });
}

function assertRevision(row: { revision: string }, revision: string) {
  if (row.revision !== revision) {
    throw new BrokerError(409, 'memory_changed', 'This memory changed. Reload it and review the current version.');
  }
}

export async function updateMemory(env: BrokerEnv, userId: string, id: string, input: z.output<typeof updateMemoryInput>, sessionId?: string) {
  const row = await ownerRow(env, userId, id);
  assertRevision(row, input.revision);
  const previous = await readMemoryContent(env, row);
  if (previous.title === input.title && previous.text === input.text) {
    const current = await getMemory(env, userId, id, sessionId);
    assertRevision(current, input.revision);
    return current;
  }
  const ciphertext = await encrypt(env.CONTENT_KEY, 'memory:' + id, JSON.stringify({ ...previous, title: input.title, text: input.text }));
  const revision = crypto.randomUUID();
  const guard = memoryCredential({ channel: 'website', sessionId }, '?4', 6);
  const [write] = await env.DB.batch([
    env.DB.prepare(`
      UPDATE memories SET ciphertext = ?1, revision = ?2, content_revision = ?2, updated_at = unixepoch(), assistant_access = 0
      WHERE id = ?3 AND owner_user_id = ?4 AND revision = ?5 AND retention_at > unixepoch() AND ${guard.sql}
    `).bind(ciphertext, revision, id, userId, input.revision, ...guard.bindings),
    audit(env, userId, 'memory.updated', id, seconds()),
    env.DB.prepare(`
      DELETE FROM memory_shares WHERE memory_id IN (SELECT id FROM memories WHERE id = ? AND owner_user_id = ? AND revision = ?)
    `).bind(id, userId, revision),
  ]);
  if (!write?.meta.changes) assertRevision(await ownerRow(env, userId, id), input.revision);
  return getMemory(env, userId, id, sessionId);
}

export async function replaceMemoryShares(env: BrokerEnv, userId: string, id: string, input: z.output<typeof memorySharesInput>, sessionId?: string) {
  const row = await ownerRow(env, userId, id);
  assertRevision(row, input.revision);
  if (input.connectionIds.length || input.assistantAccess) {
    const { title, text } = await readMemoryContent(env, row);
    assertShareable(title + '\n' + text);
  }
  const revision = crypto.randomUUID();
  const connectionIds = JSON.stringify(input.connectionIds);
  const [write] = await env.DB.batch([
    env.DB.prepare(`
      UPDATE memories SET revision = ?3, assistant_access = ?7
      WHERE id = ?1 AND owner_user_id = ?2 AND revision = ?4 AND retention_at > unixepoch()
      AND (?8 IS NULL OR EXISTS (SELECT 1 FROM auth_session a WHERE a.id=?8 AND a.user_id=?2 AND a.expires_at>unixepoch()))
      AND (SELECT COUNT(*) FROM connections k JOIN json_each(?5) chosen ON k.id = chosen.value
        WHERE k.state = 'active' AND ?2 IN (k.user_a_id, k.user_b_id)) = ?6
    `).bind(id, userId, revision, input.revision, connectionIds, input.connectionIds.length, input.assistantAccess ? 1 : 0, sessionId ?? null),
    audit(env, userId, 'memory.shares_updated', id, seconds()),
    env.DB.prepare(`
      DELETE FROM memory_shares WHERE memory_id IN (SELECT id FROM memories WHERE id = ? AND owner_user_id = ? AND revision = ?)
    `).bind(id, userId, revision),
    env.DB.prepare(`
      INSERT INTO memory_shares (memory_id, connection_id)
      SELECT m.id, chosen.value FROM memories m, json_each(?4) chosen
      WHERE m.id = ?1 AND m.owner_user_id = ?2 AND m.revision = ?3
    `).bind(id, userId, revision, connectionIds),
  ]);
  if (!write?.meta.changes) {
    const reader = checkMemoryReader(env, userId, { channel: 'website', sessionId });
    if (reader && !await reader.first()) throw new BrokerError(401, 'session_required', 'Sign in on the SharedMind website.');
    assertRevision(await ownerRow(env, userId, id), input.revision);
    throw new BrokerError(409, 'connection_unavailable', 'Choose only active connections belonging to your account.');
  }
  return getMemory(env, userId, id, sessionId);
}

export async function deleteMemory(env: BrokerEnv, userId: string, id: string, sessionId?: string) {
  const guard = memoryCredential({ channel: 'website', sessionId }, '?1', 3);
  const [write] = await env.DB.batch([
    env.DB.prepare(`DELETE FROM memories WHERE owner_user_id=?1 AND id=?2 AND retention_at>unixepoch() AND ${guard.sql}`)
      .bind(userId, id, ...guard.bindings),
    audit(env, userId, 'memory.deleted', id, seconds()),
  ]);
  requireRecord(write?.meta.changes ? write : null, 'Memory');
}

const activeConnection = "k.id = ?1 AND k.state = 'active' AND ?2 IN (k.user_a_id, k.user_b_id)";
const activeConnectionSession = `${activeConnection}
  AND (?3 IS NULL OR EXISTS (SELECT 1 FROM auth_session a WHERE a.id=?3 AND a.user_id=?2 AND a.expires_at>unixepoch()))`;

export function connectionMemorySelection(side: 'owner' | 'peer', columns: string, suffix = '') {
  const owner = side === 'owner' ? '?2' : 'CASE WHEN k.user_a_id = ?2 THEN k.user_b_id ELSE k.user_a_id END';
  return `SELECT ${columns} FROM connections k JOIN memory_shares s ON s.connection_id = k.id
    JOIN memories m ON m.id = s.memory_id AND m.owner_user_id = ${owner}
    WHERE ${activeConnection} AND m.retention_at > unixepoch() ${suffix}`;
}

export function activeMemoryConnection(env: MemoryEnv, connectionId: string, userId: string, sessionId?: string) {
  return env.DB.prepare(`SELECT k.id FROM connections k WHERE ${activeConnectionSession}`).bind(connectionId, userId, sessionId ?? null);
}

export async function revokeConnectionMemory(env: BrokerEnv, userId: string, connectionId: string, memoryId: string, sessionId?: string) {
  const targetNote = `SELECT m.id FROM memories m JOIN connections k ON ${activeConnectionSession}
    WHERE m.owner_user_id = ?2 AND m.id = ?4 AND m.retention_at > unixepoch()`;
  const [, , , target] = await env.DB.batch([
    env.DB.prepare(`DELETE FROM memory_shares WHERE connection_id = ?1 AND memory_id IN (${targetNote})`)
      .bind(connectionId, userId, sessionId ?? null, memoryId),
    env.DB.prepare('UPDATE memories SET revision=?1 WHERE id=?2 AND owner_user_id=?3 AND changes()>0')
      .bind(crypto.randomUUID(), memoryId, userId),
    audit(env, userId, 'memory.shares_updated', memoryId, seconds()),
    env.DB.prepare(targetNote).bind(connectionId, userId, sessionId ?? null, memoryId),
  ]);
  requireRecord(target?.results[0], 'Shared memory');
}

async function readGrantedMemories(
  env: MemoryEnv,
  memoryId: string | undefined,
  selection: (columns: string, suffix?: string) => string,
  bindings: string[],
  reader: { userId: string; access: MemoryReadAccess; connectionId?: string },
  connection?: D1PreparedStatement,
) {
  const statement = (columns: string, suffix?: string, ...values: string[]) =>
    env.DB.prepare(selection(columns, suffix)).bind(...bindings, ...values);
  if (memoryId) {
    const row = requireRecord(
      await statement('m.id, m.ciphertext, m.revision', 'AND m.id = ?', memoryId).first<SharedMemoryRow>(),
      'Shared memory',
    );
    const { title, text } = await readMemoryContent(env, row);
    const scope = reader.connectionId
      ? { scope: 'connection', connectionId: reader.connectionId } as const
      : { scope: 'owner_assistant' } as const;
    await recordMemoryReturn(env, reader.userId, reader.access, scope, {
      sql: selection('m.id AS memory_id', 'AND m.id = ? AND m.revision = ?'),
      bindings: [...bindings, memoryId, row.revision],
    }, 'Shared memory');
    return { memory: { id: row.id, title, text } };
  }
  if (connection) requireRecord(await connection.first(), 'Connection');
  const { results } = await statement(
    'm.id, m.ciphertext, m.revision', 'ORDER BY m.created_at DESC, m.id',
  ).all<SharedMemoryRow>();
  const summaries = await Promise.all(results.map(async row => ({ id: row.id, revision: row.revision, title: (await readMemoryContent(env, row)).title })));
  const guard = checkMemoryReader(env, reader.userId, reader.access);
  const [current, ...checks] = await env.DB.batch<{ id: string; revision: string }>([
    statement('m.id, m.revision'), ...(connection ? [connection] : []), ...(guard ? [guard] : []),
  ]);
  if (connection) requireRecord(checks.shift()?.results[0], 'Connection');
  if (guard) requireRecord(checks[0]?.results[0], 'Shared memory');
  const revisions = new Map(current?.results.map(row => [row.id, row.revision]));
  return { memories: summaries.filter(row => revisions.get(row.id) === row.revision).map(({ id, title }) => ({ id, title })) };
}

export async function readSharedMemories(
  env: MemoryEnv, userId: string, input: z.output<typeof sharedMemoriesInput>,
  access: MemoryReadAccess = { channel: 'assistant' },
) {
  const { connectionId, memoryId } = input;
  const connection = activeMemoryConnection(env, connectionId, userId);
  return readGrantedMemories(env, memoryId,
    (columns, suffix) => connectionMemorySelection('peer', columns, suffix), [connectionId, userId],
    { userId, access, connectionId }, connection);
}

export async function readMyMemories(
  env: MemoryEnv, userId: string, input: z.output<typeof myMemoriesInput>, oauth?: AssistantReadProof,
) {
  const bankFilter = input.bankId ? `AND EXISTS(SELECT 1 FROM memory_bank_entries e JOIN memory_banks b ON b.id=e.bank_id
    WHERE e.memory_id=m.id AND b.owner_user_id=m.owner_user_id AND b.assistant_visible=1 AND b.id=?)` : '';
  return readGrantedMemories(env, input.memoryId, (columns, suffix = '') => `
    SELECT ${columns} FROM memories m
    WHERE m.owner_user_id = ? AND m.assistant_access = 1 AND m.retention_at > unixepoch() ${bankFilter} ${suffix}
  `, input.bankId ? [userId, input.bankId] : [userId], { userId, access: { channel: 'assistant', oauth } });
}

export async function expireMemories(env: Pick<MemoryEnv, 'DB'>) {
  await env.DB.prepare('DELETE FROM memories WHERE retention_at <= unixepoch()').run();
}

export const boardInput = z.strictObject({ connectionId: uid.optional() });
export const boardPinInput = z.strictObject({ pinned: z.boolean(), revision: uid });

export const chatPinInput = z.strictObject({ memoryId: uid, pinned: z.boolean() });

export async function pinMemory(
  env: BrokerEnv, user: string, id: string, input: z.output<typeof boardPinInput>,
  access: MemoryReadAccess = { channel: 'website' },
) {
  const oauth = access.channel === 'assistant' ? access.oauth : undefined;
  const session = access.channel === 'website' ? access.sessionId : undefined;
  const revision = crypto.randomUUID();
  const statement = input.pinned
    ? `INSERT INTO memory_board_pins(memory_id,content_revision,pinned_at)
      SELECT id,content_revision,unixepoch() FROM memories WHERE id=? AND revision=? AND owner_user_id=?
      ON CONFLICT(memory_id) DO NOTHING`
    : 'DELETE FROM memory_board_pins WHERE memory_id IN (SELECT id FROM memories WHERE id=? AND revision=? AND owner_user_id=?)';
  const [updated] = await env.DB.batch([
    env.DB.prepare(`UPDATE memories SET revision=?1 WHERE id=?2 AND revision=?3 AND owner_user_id=?4 AND retention_at>unixepoch()
      AND (?5=0 OR assistant_access=1)
      AND (?6 IS NULL OR EXISTS(SELECT 1 FROM auth_session WHERE user_id=?4 AND id=?6 AND expires_at>unixepoch()))
      ${oauth ? 'AND ' + currentAccessTokenCondition('?4', '?7', '?8') : ''}`)
      .bind(revision, id, input.revision, user, Number(access.channel === 'assistant'), session ?? null, ...(oauth ? [oauth.generation, oauth.tokenHash] : [])),
    env.DB.prepare(statement).bind(id,revision,user),
  ]);
  if (!updated?.meta.changes) throw new BrokerError(409, 'memory_changed', 'Reload this memory before changing its board pin.');
}

export async function pinChatMemory(env: BrokerEnv, user: string, input: z.output<typeof chatPinInput>, oauth?: AssistantReadProof) {
  const note = requireRecord(await env.DB.prepare(`SELECT revision FROM memories WHERE owner_user_id=? AND id=?
    AND assistant_access=1 AND retention_at>unixepoch()`).bind(user, input.memoryId).first<{ revision: string }>(), 'Memory');
  await pinMemory(env, user, input.memoryId, { revision: note.revision, pinned: input.pinned }, { channel: 'assistant', oauth });
  return { id: input.memoryId, pinned: input.pinned };
}

export const boardOutput = z.strictObject({ memories: z.array(sharedSummary.extend({ bankName: z.string().max(80).optional() })) });

/** Recheck both the note grant and the bank-name grant after decrypting board titles. */
export async function readBoard(
  env: BrokerEnv, user: string, input: z.output<typeof boardInput>, access: MemoryReadAccess,
) {
  const connectionId = input.connectionId;
  const columns = 'm.id, m.revision, m.content_revision, m.ciphertext';
  const assistant = access.channel === 'assistant';
  const eligible = connectionId
    ? connectionMemorySelection('peer', columns)
    : `SELECT ${columns} FROM memories m WHERE m.owner_user_id=? AND m.retention_at>unixepoch() ${assistant ? 'AND m.assistant_access=1' : ''}`;
  const labelCondition = connectionId ? ' AND b.board_label=1' : assistant ? ' AND b.assistant_visible=1' : '';
  const selection = (fields: string) => env.DB.prepare(`WITH eligible AS (${eligible})
    SELECT ${fields} FROM eligible m JOIN memory_board_pins p ON p.memory_id=m.id AND p.content_revision=m.content_revision
    LEFT JOIN memory_bank_entries e ON e.memory_id=m.id LEFT JOIN memory_banks b ON b.id=e.bank_id ${labelCondition}
    ORDER BY p.pinned_at DESC, m.id`).bind(...(connectionId ? [connectionId,user] : [user]));
  type BoardRow = SharedMemoryRow & { bank_id: string | null; encrypted_name: string | null };
  const { results } = await selection('m.*, b.id AS bank_id, b.encrypted_name').all<BoardRow>();
  const rows = await Promise.all(results.map(async row => {
    const [content, bankName] = await Promise.all([
      readMemoryContent(env, row),
      row.bank_id && row.encrypted_name ? decrypt(env.CONTENT_KEY, 'bank:' + row.bank_id, row.encrypted_name) : undefined,
    ]);
    return { row, title: content.title, bankName };
  }));
  const connection = connectionId ? activeMemoryConnection(env, connectionId, user) : null;
  const reader = checkMemoryReader(env, user, access);
  const [current, ...checks] = await env.DB.batch<BoardRow>([
    selection('m.id, m.revision, b.id AS bank_id'), ...(connection ? [connection] : []), ...(reader ? [reader] : []),
  ]);
  if (connection) requireRecord(checks.shift()?.results[0], 'Connection');
  if (reader) requireRecord(checks[0]?.results[0], 'Board');
  const grants = new Map(current?.results.map(row => [row.id,row]));
  const memories = rows.flatMap(({ row, title, bankName }) => {
    const grant = grants.get(row.id);
    if (grant?.revision !== row.revision) return [];
    return [{ id: row.id, title, ...(bankName && grant.bank_id === row.bank_id ? { bankName } : {}) }];
  });
  return { memories };
}
