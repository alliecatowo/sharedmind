import { z } from 'zod';
import { date, requireRecord, seconds, type BrokerEnv } from './db';
import { exchangeMemoryExpiresAt, outgoingExchangeMemorySelection } from './exchange-memories';
import { activeMemoryConnection, connectionMemorySelection, readMemoryContent } from './memories';

const pageSize = 20;

export const disclosureScope = z.enum(['connection', 'exchange']);
type Scope = z.infer<typeof disclosureScope>;
type PreviewEnv = Pick<BrokerEnv, 'DB' | 'CONTENT_KEY'>;
type Access = { userId: string; connectionId: string; sessionId?: string };
type Current = {
  id: string; revision: string; conversation_id: string | null; expires_at: number;
};
type EncryptedPreview = Current & { memory_id: string; ciphertext: string };

const scopes = {
  connection: {
    id: 'm.id',
    projection: 'm.id, m.revision, NULL AS conversation_id, m.retention_at AS expires_at',
    select: (columns: string, suffix: string) => connectionMemorySelection('owner', columns, suffix),
  },
  exchange: {
    id: 'g.id',
    projection: `g.id, m.content_revision AS revision, c.id AS conversation_id, ${exchangeMemoryExpiresAt} AS expires_at`,
    select: outgoingExchangeMemorySelection,
  },
};

function previewContext(env: PreviewEnv, scope: Scope, { userId, connectionId, sessionId }: Access) {
  const { id, projection, select } = scopes[scope];
  return {
    id, projection,
    connection: activeMemoryConnection(env, connectionId, userId, sessionId),
    prepare: (columns: string, suffix: string, ...args: Array<string | number | null>) =>
      env.DB.prepare(select(columns, suffix)).bind(connectionId, userId, ...args),
  };
}

function summary(row: Current, title: string) {
  return { id: row.id, title, conversationId: row.conversation_id, expiresAt: date(row.expires_at) };
}

export async function listOutgoingMemoryDisclosures(env: PreviewEnv, access: Access, scope: Scope, after?: string) {
  const { id, projection, connection, prepare } = previewContext(env, scope, access);
  const [before, peer] = await env.DB.batch<EncryptedPreview>([
    prepare(`${projection}, m.id AS memory_id, m.ciphertext`,
      `AND (?3 IS NULL OR ${id} > ?3) ORDER BY ${id} LIMIT ?4`, after ?? null, pageSize + 1),
    connection,
  ]);
  requireRecord(peer?.results[0], 'Active connection');
  const page = before!.results.slice(0, pageSize);
  if (!page.length) return { disclosures: [], next: null, checkedAt: date(seconds()) };
  const titles = await Promise.all(page.map(async row =>
    (await readMemoryContent(env, { id: row.memory_id, ciphertext: row.ciphertext })).title));
  const [afterDecode, livePeer] = await env.DB.batch<Current>([
    prepare(projection, `AND ${id} IN (SELECT value FROM json_each(?3))`, JSON.stringify(page.map(row => row.id))),
    connection,
  ]);
  requireRecord(livePeer?.results[0], 'Active connection');
  const current = new Map(afterDecode?.results.map(row => [row.id, row]));
  return {
    disclosures: page.flatMap((row, index) => {
      const updated = current.get(row.id);
      return updated?.revision === row.revision ? [summary(updated, titles[index]!)] : [];
    }),
    next: before!.results.length > pageSize ? page.at(-1)!.id : null,
    checkedAt: date(seconds()),
  };
}

export async function getOutgoingMemoryDisclosure(env: PreviewEnv, access: Access, scope: Scope, itemId: string) {
  const { id, projection, connection, prepare } = previewContext(env, scope, access);
  const [before, peer] = await env.DB.batch<EncryptedPreview>([
    prepare(`${projection}, m.id AS memory_id, m.ciphertext`, `AND ${id}=?3`, itemId),
    connection,
  ]);
  requireRecord(peer?.results[0], 'Active connection');
  const row = requireRecord(before?.results[0], 'Shared memory');
  const { title, text } = await readMemoryContent(env, { id: row.memory_id, ciphertext: row.ciphertext });
  const [afterDecode, livePeer] = await env.DB.batch<Current>([
    prepare(projection, `AND ${id}=?3`, itemId),
    connection,
  ]);
  requireRecord(livePeer?.results[0], 'Active connection');
  const current = afterDecode?.results[0];
  const retained = requireRecord(current?.revision === row.revision ? current : null, 'Shared memory');
  return { disclosure: { ...summary(retained, title), text }, checkedAt: date(seconds()) };
}
