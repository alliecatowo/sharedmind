import { requireRecord, type BrokerEnv } from './db';
import { BrokerError } from './contracts';
import { currentAccessTokenCondition } from '../token-ledger';

type AccessEnv = Pick<BrokerEnv, 'DB'>;

export type AssistantReadProof = { generation: string; tokenHash: string };
export type MemoryReadAccess =
  | { channel: 'assistant'; oauth?: AssistantReadProof }
  | { channel: 'website'; sessionId?: string };
type AccessScope =
  | { scope: 'owner_assistant' }
  | { scope: 'connection'; connectionId: string }
  | { scope: 'exchange'; connectionId: string; conversationId: string };

export type LiveRead = { sql: string; bindings: Array<string | number> };
type ReadReceipt = {
  id: string;
  scope: AccessScope['scope'];
  channel: MemoryReadAccess['channel'];
  connection_id: string | null;
  conversation_id: string | null;
  returned_at_ms: number;
  handle: string | null;
  display_name: string | null;
};

const historyAgeMs = 30 * 86_400_000;
const nowMs = "CAST(unixepoch('subsec') * 1000 AS INTEGER)";

export function requireMemorySession(sessionId: string | undefined) {
  if (!sessionId) throw new BrokerError(401, 'session_required', 'Sign in on the SharedMind website.');
  return sessionId;
}

// Numbered parameters let the same credential guard a write and its resource in one statement.
export function memoryCredential(access: MemoryReadAccess, owner: '?' | `?${number}`, first?: number) {
  const parameter = (offset: number): '?' | `?${number}` => first === undefined ? '?' : `?${first + offset}`;
  if (access.channel === 'assistant' && access.oauth) {
    return {
      sql: currentAccessTokenCondition(owner, parameter(0), parameter(1)),
      bindings: [access.oauth.generation, access.oauth.tokenHash],
    };
  }
  if (access.channel === 'website' && access.sessionId) {
    return {
      sql: `EXISTS (SELECT 1 FROM auth_session WHERE user_id=${owner} AND id=${parameter(0)} AND expires_at>unixepoch())`,
      bindings: [access.sessionId],
    };
  }
  // Direct broker calls use the authenticated actor supplied by their caller.
  return { sql: '1', bindings: [] };
}

export function currentReader(access: MemoryReadAccess, userId: string) {
  const credential = memoryCredential(access, '?');
  return credential.bindings.length
    ? { sql: `WHERE ${credential.sql}`, bindings: [userId, ...credential.bindings] }
    : { sql: '', bindings: [] };
}

export function checkMemoryReader(env: AccessEnv, userId: string, access: MemoryReadAccess) {
  const reader = currentReader(access, userId);
  return reader.sql ? env.DB.prepare(`SELECT 1 AS allowed ${reader.sql}`).bind(...reader.bindings) : null;
}

// Check the initiating credential in the same database snapshot as the rows returned after decryption.
export async function currentMemoryRows<T>(
  env: AccessEnv, userId: string, access: MemoryReadAccess, statement: D1PreparedStatement,
) {
  const guard = checkMemoryReader(env, userId, access);
  if (!guard) return (await statement.all<T>()).results;
  const [current, authorization] = await env.DB.batch<T>([statement, guard]);
  if (!authorization!.results.length) {
    if (access.channel === 'website') throw new BrokerError(401, 'session_required', 'Sign in on the SharedMind website.');
    throw new BrokerError(404, 'not_found', 'The requested resource was not found.');
  }
  return current!.results;
}

/** Commit the receipt and recheck the exact decrypted revision on the write primary. */
export async function recordMemoryReturn(
  env: AccessEnv,
  userId: string,
  access: MemoryReadAccess,
  scope: AccessScope,
  eligible: LiveRead,
  resource: string,
) {
  const reader = currentReader(access, userId);
  const result = await env.DB.prepare(`
    WITH eligible AS (${eligible.sql})
    INSERT INTO memory_read_receipts (id, memory_id, reader_user_id, scope, channel, connection_id, conversation_id)
    SELECT ?, eligible.memory_id, ?, ?, ?, ?, ? FROM eligible ${reader.sql}
  `).bind(
    ...eligible.bindings, crypto.randomUUID(), userId, scope.scope, access.channel,
    scope.scope === 'owner_assistant' ? null : scope.connectionId,
    scope.scope === 'exchange' ? scope.conversationId : null,
    ...reader.bindings,
  ).run();
  if (!result.success) throw new BrokerError(503, 'service_unavailable', 'SharedMind could not safely return this wording. Try again later.');
  requireRecord(result.meta.changes === 1 ? result : null, resource);
}

const ownedMemory = 'm.id=?1 AND m.owner_user_id=?2 AND m.retention_at>unixepoch()';

export async function getMemoryReadReceipts(env: AccessEnv, userId: string, memoryId: string) {
  const [memory, history] = await env.DB.batch<ReadReceipt>([
    env.DB.prepare(`SELECT m.id FROM memories m WHERE ${ownedMemory}`).bind(memoryId, userId),
    env.DB.prepare(`
      SELECT r.id, r.scope, r.channel, r.connection_id, r.conversation_id, r.returned_at_ms,
        reader.handle, reader.display_name
      FROM memories m JOIN memory_read_receipts r ON r.memory_id=m.id
      LEFT JOIN agents reader ON reader.user_id=r.reader_user_id AND r.scope<>'owner_assistant'
      WHERE ${ownedMemory} AND r.returned_at_ms > ${nowMs}-?3
      ORDER BY r.sequence DESC LIMIT 100
    `).bind(memoryId, userId, historyAgeMs),
  ]);
  requireRecord(memory?.results[0], 'Memory');
  return history!.results.map(row => ({
    id: row.id, scope: row.scope, channel: row.channel, connectionId: row.connection_id,
    conversationId: row.conversation_id, returnedAt: new Date(row.returned_at_ms).toISOString(),
    peer: row.handle && row.display_name ? { handle: row.handle, displayName: row.display_name } : null,
  }));
}

export async function expireMemoryReadReceipts(env: AccessEnv) {
  await env.DB.prepare(`DELETE FROM memory_read_receipts WHERE returned_at_ms <= ${nowMs}-?`).bind(historyAgeMs).run();
}
