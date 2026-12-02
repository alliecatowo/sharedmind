import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Env } from '../env';
import { sqliteBinding } from '../sqlite-test-binding';
import { acceptInvitation, createInvitation, deleteBrokerAccount, revokeConnection, setProfile, updatePolicy } from './account';
import { BrokerError } from './contracts';
import { createBrokerRoutes, executeBrokerTool, listBrokerTools } from './index';
import { createMemory, expireMemories, getMemory, listMemories, readMyMemories, readSharedMemories, replaceMemoryShares, updateMemory } from './memories';

vi.mock('../oauth', () => ({ grantIsLive: vi.fn() }));

let db: DatabaseSync;
let env: Env;
let connectionId: string;
const imported = {
  title: 'Hiking notes', text: 'Try the creek trail next weekend.',
  source: { kind: 'import', label: 'Private source export.json', reference: 'record-151-f8', capturedAt: '2025-08-20T15:12:34Z' },
} as const;

async function connect(issuer: string, receiver: string) {
  return (await acceptInvitation(env, receiver, (await createInvitation(env, issuer)).code)).id;
}

beforeEach(async () => {
  db = new DatabaseSync(':memory:');
  for (const name of ['0001_auth.sql', '0002_broker.sql', '0003_events.sql', '0004_support.sql',
    '0005_delivery_history.sql', '0006_oauth_token_ledger.sql', '0007_oauth_grant_state.sql', '0008_memory_vault.sql']) {
    db.exec(readFileSync(new URL(`../../migrations/${name}`, import.meta.url), 'utf8'));
  }
  env = { DB: sqliteBinding(db), CONTENT_KEY: btoa('t'.repeat(32)), ORIGIN: 'https://sharedmind.example' } as Env;
  for (const user of ['alice', 'bob', 'casey']) {
    db.prepare('INSERT INTO auth_user (id, username) VALUES (?, ?)').run(user, user);
    await setProfile(env, user, { handle: user, displayName: user });
  }
  connectionId = await connect('alice', 'bob');
});

afterEach(() => db.close());

function testApp() {
  const app = new Hono<{ Bindings: Env; Variables: { userId: string } }>();
  app.use('*', async (c, next) => {
    c.set('userId', c.req.header('X-Test-User') ?? '');
    await next();
  });
  return app.route('/api', createBrokerRoutes());
}

function http(app: ReturnType<typeof testApp>, user: string, path: string, method = 'GET', input?: unknown) {
  return app.request('/api' + path, {
    method,
    headers: { 'X-Test-User': user, 'Content-Type': 'application/json' },
    ...(input === undefined ? {} : { body: JSON.stringify(input) }),
  }, env);
}

it('uses only the authenticated website actor and encrypts all note fields and provenance', async () => {
  const app = testApp();
  expect((await http(app, '', '/memories')).status).toBe(401);
  expect((await http(app, 'alice', '/memories', 'POST', { ...imported, ownerUserId: 'bob' })).status).toBe(400);
  const created = await http(app, 'alice', '/memories', 'POST', { ...imported, idempotencyKey: 'import-0001' });
  expect(created.status).toBe(201);
  expect(created.headers.get('Cache-Control')).toBe('no-store');
  const { memory } = await created.json<{ memory: Awaited<ReturnType<typeof getMemory>> }>();
  expect(memory).toMatchObject({ ...imported, sharedConnectionIds: [], assistantAccess: false });
  const list = await http(app, 'alice', '/memories');
  const { text, ...summary } = memory;
  expect(await list.json()).toEqual({ memories: [summary] });
  expect((await http(app, 'bob', `/memories/${memory.id}`)).status).toBe(404);
  expect((await http(app, 'bob', `/memories/${memory.id}`, 'PATCH', {
    title: memory.title, text, revision: memory.revision,
  })).status).toBe(404);
  expect((await http(app, 'bob', `/memories/${memory.id}/shares`, 'PUT', {
    connectionIds: [connectionId], assistantAccess: true, revision: memory.revision,
  })).status).toBe(404);
  expect((await http(app, 'bob', `/memories/${memory.id}`, 'DELETE')).status).toBe(404);
  const dataInStorage = JSON.stringify([
    db.prepare('SELECT * FROM memories').all(), db.prepare('SELECT * FROM memory_save_requests').all(),
    db.prepare('SELECT * FROM broker_audit').all(),
  ]);
  for (const field of [imported.title, imported.text, imported.source.label, imported.source.reference, imported.source.capturedAt]) {
    expect(dataInStorage).not.toContain(field);
  }
  expect(await http(app, 'alice', `/memories/${memory.id}/shares`, 'PUT', {
    connectionIds: [], revision: memory.revision,
  })).toHaveProperty('status', 400);
  expect(await http(app, 'alice', `/memories/${memory.id}`, 'DELETE')).toHaveProperty('status', 200);
  expect(await listMemories(env, 'alice')).toEqual([]);
});

it('isolates explicit peer and assistant grants and keeps all memory out of generic search', async () => {
  const app = testApp();
  const { memory } = await createMemory(env, 'alice', imported);
  const privateMemory = await createMemory(env, 'alice', { title: 'Only mine', text: 'Private text', source: { kind: 'manual' } });
  await updatePolicy(env, 'alice', connectionId, { food: 'auto', hobbies: 'auto', entertainment: 'auto', other: 'approval' });
  expect(await readSharedMemories(env, 'bob', { connectionId })).toEqual({ memories: [] });
  expect(await readMyMemories(env, 'alice', {})).toEqual({ memories: [] });
  const shared = await replaceMemoryShares(env, 'alice', memory.id, { connectionIds: [connectionId], assistantAccess: false, revision: memory.revision });
  expect(await readMyMemories(env, 'alice', {})).toEqual({ memories: [] });
  const path = `/connections/${connectionId}/shared-memories`;
  expect(await (await http(app, 'bob', path)).json()).toEqual({ memories: [{ id: memory.id, title: memory.title }] });
  expect(await (await http(app, 'bob', `${path}/${memory.id}`)).json()).toEqual({
    memory: { id: memory.id, title: memory.title, text: memory.text },
  });
  expect((await http(app, 'casey', path)).status).toBe(404);
  expect((await http(app, 'bob', `${path}/${privateMemory.memory.id}`)).status).toBe(404);
  expect(await (await http(app, 'alice', path)).json()).toEqual({ memories: [] });
  expect((await executeBrokerTool(env, 'bob', 'get_shared_memories', { connectionId, memoryId: memory.id })).structuredContent)
    .toEqual({ memory: { id: memory.id, title: memory.title, text: memory.text } });
  expect((await executeBrokerTool(env, 'bob', 'get_shared_memories', { connectionId, ownerUserId: 'alice' })).isError).toBe(true);
  expect((await executeBrokerTool(env, '', 'get_my_memories', {})).isError).toBe(true);
  expect((await executeBrokerTool(env, 'alice', 'search', { query: 'Hiking' })).structuredContent).toEqual({ results: [] });
  expect((await executeBrokerTool(env, 'alice', 'fetch', { id: memory.id })).isError).toBe(true);
  expect(listBrokerTools().filter(tool => /get_(my|shared)_memories/.test(tool.name)).map(tool => tool.annotations?.readOnlyHint))
    .toEqual([true, true]);
  await replaceMemoryShares(env, 'alice', memory.id, { connectionIds: [], assistantAccess: true, revision: shared.revision });
  expect(await readSharedMemories(env, 'bob', { connectionId })).toEqual({ memories: [] });
  expect(await readMyMemories(env, 'bob', {})).toEqual({ memories: [] });
  expect((await executeBrokerTool(env, 'alice', 'get_my_memories', {})).structuredContent)
    .toEqual({ memories: [{ id: memory.id, title: memory.title }] });
  expect((await executeBrokerTool(env, 'alice', 'get_my_memories', { memoryId: memory.id })).structuredContent)
    .toEqual({ memory: { id: memory.id, title: memory.title, text: memory.text } });
  expect((await executeBrokerTool(env, 'alice', 'get_my_memories', { memoryId: privateMemory.memory.id })).isError).toBe(true);
});

it('rejects mixed active and foreign connection IDs atomically and blocks recognizably sensitive grants', async () => {
  const otherConnectionId = await connect('bob', 'casey');
  const { memory } = await createMemory(env, 'alice', imported);
  await expect(replaceMemoryShares(env, 'alice', memory.id, {
    connectionIds: [connectionId, otherConnectionId], assistantAccess: true, revision: memory.revision,
  })).rejects.toMatchObject({ code: 'connection_unavailable' });
  expect(await getMemory(env, 'alice', memory.id)).toEqual(memory);
  const sensitive = (await createMemory(env, 'alice', { ...imported, text: 'Recovery phrase for example' })).memory;
  await expect(replaceMemoryShares(env, 'alice', sensitive.id, {
    connectionIds: [], assistantAccess: true, revision: sensitive.revision,
  })).rejects.toMatchObject({ code: 'restricted_content' });
  await expect(replaceMemoryShares(env, 'alice', sensitive.id, {
    connectionIds: [connectionId], assistantAccess: false, revision: sensitive.revision,
  })).rejects.toMatchObject({ code: 'restricted_content' });
  expect(await readSharedMemories(env, 'bob', { connectionId })).toEqual({ memories: [] });
});

it('fences stale permission writes and withdraws active grants when content changes', async () => {
  const { memory } = await createMemory(env, 'alice', imported);
  const shared = await replaceMemoryShares(env, 'alice', memory.id, {
    connectionIds: [connectionId], assistantAccess: true, revision: memory.revision,
  });
  expect(await updateMemory(env, 'alice', memory.id, { title: shared.title, text: shared.text, revision: shared.revision })).toEqual(shared);
  const edited = await updateMemory(env, 'alice', memory.id, { title: 'Revised note', text: 'New text', revision: shared.revision });
  expect(edited).toMatchObject({ source: imported.source, sharedConnectionIds: [], assistantAccess: false });
  await expect(replaceMemoryShares(env, 'alice', memory.id, {
    connectionIds: [connectionId], assistantAccess: true, revision: shared.revision,
  })).rejects.toMatchObject({ code: 'memory_changed' });
  await expect(readSharedMemories(env, 'bob', { connectionId, memoryId: memory.id })).rejects.toMatchObject({ status: 404 });
  await expect(readMyMemories(env, 'alice', { memoryId: memory.id })).rejects.toMatchObject({ status: 404 });
  const concurrent = await Promise.allSettled([
    replaceMemoryShares(env, 'alice', memory.id, { connectionIds: [connectionId], assistantAccess: true, revision: edited.revision }),
    updateMemory(env, 'alice', memory.id, { title: edited.title, text: 'Concurrent edit', revision: edited.revision }),
  ]);
  expect(concurrent.filter(result => result.status === 'fulfilled')).toHaveLength(1);
  const rejected = concurrent.find(result => result.status === 'rejected');
  expect(rejected?.reason).toMatchObject({ code: 'memory_changed' });
  const actual = await getMemory(env, 'alice', memory.id);
  if (actual.text === 'Concurrent edit') expect(actual).toMatchObject({ sharedConnectionIds: [], assistantAccess: false });
  else expect(actual).toMatchObject({ text: 'New text', sharedConnectionIds: [connectionId], assistantAccess: true });
});

it('removes revoked shares, leaves an independent assistant grant, and does not restore old sharing on reconnect', async () => {
  const { memory } = await createMemory(env, 'alice', imported);
  await replaceMemoryShares(env, 'alice', memory.id, { connectionIds: [connectionId], assistantAccess: true, revision: memory.revision });
  await revokeConnection(env, 'bob', connectionId);
  await expect(readSharedMemories(env, 'bob', { connectionId })).rejects.toMatchObject({ status: 404 });
  await expect(readSharedMemories(env, 'bob', { connectionId, memoryId: memory.id })).rejects.toMatchObject({ status: 404 });
  expect(db.prepare('SELECT COUNT(*) AS count FROM memory_shares').get()).toEqual({ count: 0 });
  expect((await getMemory(env, 'alice', memory.id)).sharedConnectionIds).toEqual([]);
  expect(await readMyMemories(env, 'alice', {})).toEqual({ memories: [{ id: memory.id, title: memory.title }] });
  const newId = await connect('alice', 'bob');
  expect(newId).not.toBe(connectionId);
  expect(await readSharedMemories(env, 'bob', { connectionId: newId })).toEqual({ memories: [] });
});

it('deduplicates imports transactionally per owner, keeps provenance, and rejects conflicting retry keys', async () => {
  const input = { ...imported, idempotencyKey: 'upload-item-01' };
  const [first, second] = await Promise.all([createMemory(env, 'alice', input), createMemory(env, 'alice', input)]);
  expect(first.memory).toEqual(second.memory);
  expect([first.deduplicated, second.deduplicated].sort()).toEqual([false, true]);
  const duplicate = await createMemory(env, 'alice', { ...input, title: ' Hiking notes ', idempotencyKey: 'upload-item-02' });
  expect(duplicate).toEqual({ ...first, deduplicated: true });
  await expect(createMemory(env, 'alice', { ...input, text: 'Alternate text', idempotencyKey: 'upload-item-02' }))
    .rejects.toMatchObject({ code: 'idempotency_conflict' });
  const edited = await updateMemory(env, 'alice', first.memory.id, { title: 'Reviewed', text: 'Keep this text', revision: first.memory.revision });
  expect(await createMemory(env, 'alice', imported)).toEqual({ memory: edited, deduplicated: true });
  expect((await createMemory(env, 'bob', input)).memory.id).not.toBe(first.memory.id);
  const manual = { title: 'Manual', text: 'Repeated submission', source: { kind: 'manual' }, idempotencyKey: 'manual-test-1' } as const;
  const a = await createMemory(env, 'alice', manual);
  const b = await createMemory(env, 'alice', manual);
  expect(b).toEqual({ memory: a.memory, deduplicated: true });
  const c = await createMemory(env, 'alice', { ...manual, idempotencyKey: 'manual-test-2' });
  expect(c.memory.id).not.toBe(a.memory.id);
  expect(db.prepare("SELECT COUNT(*) AS count FROM broker_audit WHERE actor_user_id = 'alice' AND action = 'memory.created'").get())
    .toEqual({ count: 3 });
});

it('keeps every retained note reachable at the account limit and accepts valid retries while full', async () => {
  const importInput = { ...imported, idempotencyKey: 'first-save' };
  const original = await createMemory(env, 'alice', importInput);
  const manual = { title: 'Note', text: 'Example content', source: { kind: 'manual' } } as const;
  for (let index = 0; index < 199; index += 1) await createMemory(env, 'alice', manual);
  await expect(createMemory(env, 'alice', manual)).rejects.toMatchObject({ code: 'memory_limit' });
  expect(await createMemory(env, 'alice', importInput)).toEqual({ memory: original.memory, deduplicated: true });
  expect(await createMemory(env, 'alice', { ...importInput, idempotencyKey: 'same-import' }))
    .toEqual({ memory: original.memory, deduplicated: true });
  const reached = await listMemories(env, 'alice');
  expect(new Set(reached.map(row => row.id)).size).toBe(200);
  expect((await createMemory(env, 'bob', manual)).deduplicated).toBe(false);
});

it('hides expired memory before cleanup and cascades retention, deletion, and account removal', async () => {
  db.prepare('UPDATE agents SET retention_days = 90 WHERE user_id = ?').run('alice');
  const { memory } = await createMemory(env, 'alice', { ...imported, idempotencyKey: 'expired-retry' });
  await replaceMemoryShares(env, 'alice', memory.id, { connectionIds: [connectionId], assistantAccess: true, revision: memory.revision });
  db.prepare('UPDATE memories SET created_at = unixepoch() - 2 * 86400 WHERE id = ?').run(memory.id);
  await setProfile(env, 'alice', { handle: 'alice', displayName: 'Alice', retentionDays: 1 });
  await setProfile(env, 'alice', { handle: 'alice', displayName: 'Alice', retentionDays: 90 });
  expect(await listMemories(env, 'alice')).toEqual([]);
  await expect(getMemory(env, 'alice', memory.id)).rejects.toMatchObject({ status: 404 });
  expect(await readMyMemories(env, 'alice', {})).toEqual({ memories: [] });
  expect(await readSharedMemories(env, 'bob', { connectionId })).toEqual({ memories: [] });
  await expireMemories(env);
  for (const name of ['memories', 'memory_shares', 'memory_save_requests']) {
    expect(db.prepare(`SELECT COUNT(*) AS count FROM ${name}`).get()).toEqual({ count: 0 });
  }
  const recreated = (await createMemory(env, 'alice', { ...imported, idempotencyKey: 'expired-retry' })).memory;
  expect(recreated.id).not.toBe(memory.id);
  await replaceMemoryShares(env, 'alice', recreated.id, {
    connectionIds: [connectionId], assistantAccess: true, revision: recreated.revision,
  });
  await deleteBrokerAccount(env, 'alice');
  for (const name of ['memories', 'memory_shares', 'memory_save_requests']) {
    expect(db.prepare(`SELECT COUNT(*) AS count FROM ${name}`).get()).toEqual({ count: 0 });
  }
  await expect(readSharedMemories(env, 'bob', { connectionId })).rejects.toBeInstanceOf(BrokerError);
});

it('downloads only live, owner-authored records with provenance and no grants', async () => {
  const app = testApp();
  await createMemory(env, 'bob', { ...imported, title: 'Other library', text: 'other-owner' });
  const { memory } = await createMemory(env, 'alice', imported);
  await replaceMemoryShares(env, 'alice', memory.id, { revision: memory.revision, connectionIds: [connectionId], assistantAccess: true });
  const { memory: expired } = await createMemory(env, 'alice', { ...imported, title: 'Expired note' });
  db.prepare('UPDATE memories SET retention_at = 1 WHERE id = ?').run(expired.id);
  expect((await http(app, '', '/memories/export')).status).toBe(401);
  const result = await http(app, 'alice', '/memories/export');
  expect(result.status).toBe(200);
  expect(result.headers.get('Cache-Control')).toBe('no-store');
  expect(result.headers.get('Content-Disposition')).toContain('attachment');
  expect(await result.json()).toEqual({ format: 'sharedmind.memory-library.v1', memories: [
    { ...imported, recordId: memory.id, updatedAt: expect.any(String) },
  ] });
});
