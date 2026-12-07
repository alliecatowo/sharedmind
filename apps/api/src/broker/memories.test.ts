import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Env } from '../env';
import { sqliteBinding } from '../sqlite-test-binding';
import { acceptInvitation, createInvitation, deleteBrokerAccount, getProfile, revokeConnection, setProfile, updatePolicy } from './account';
import { BrokerError } from './contracts';
import type { getOutgoingMemoryDisclosure, listOutgoingMemoryDisclosures } from './disclosure-preview';
import { createBrokerRoutes, executeBrokerTool, listBrokerTools } from './index';
import { expireMemoryReadReceipts } from './memory-access';
import { createMemory, deleteMemory, expireMemories, getMemory, listMemories, readMyMemories, readSharedMemories, replaceMemoryShares, updateMemory } from './memories';
import { cancelConversation, maintainBroker, sendRequest, sendSetupTest, submitResponse } from './messaging';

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
  for (const name of ['0001_auth.sql', '0002_broker.sql', '0031_personal_invitation_review.sql', '0003_events.sql', '0004_support.sql',
    '0005_delivery_history.sql', '0006_oauth_token_ledger.sql', '0007_oauth_grant_state.sql', '0008_memory_vault.sql',
    '0009_exchange_memories.sql', '0010_local_reply.sql', '0011_memory_access_history.sql', '0014_outgoing_messages.sql', '0016_unattended_channels.sql', '0018_message_topics.sql', '0019_memory_banks.sql','0022_topic_memory_banks.sql']) {
    db.exec(readFileSync(new URL(`../../migrations/${name}`, import.meta.url), 'utf8'));
  }
  env = {
    DB: sqliteBinding(db), CONTENT_KEY: btoa('t'.repeat(32)), ORIGIN: 'https://sharedmind.example',
    QUEUE: { send: vi.fn() },
  } as unknown as Env;
  for (const user of ['alice', 'bob', 'casey']) {
    db.prepare('INSERT INTO auth_user (id, username) VALUES (?, ?)').run(user, user);
    await setProfile(env, user, { handle: user, displayName: user });
    db.prepare('INSERT INTO auth_session (id,user_id,token_hash,expires_at) VALUES (?,?,?,unixepoch()+3600)')
      .run(user + '-browser', user, user + '-cookie');
  }
  connectionId = await connect('alice', 'bob');
});

afterEach(() => db.close());

function testApp() {
  const app = new Hono<{ Bindings: Env; Variables: { userId: string; sessionId?: string } }>();
  app.use('*', async (c, next) => {
    c.set('userId', c.req.header('X-Test-User') ?? '');
    c.set('sessionId', c.req.header('X-Test-Session'));
    await next();
  });
  return app.route('/api', createBrokerRoutes());
}

function http(app: ReturnType<typeof testApp>, user: string, path: string, method = 'GET', input?: unknown) {
  return app.request('/api' + path, {
    method,
    headers: { 'X-Test-User': user, 'X-Test-Session': user + '-browser', 'Content-Type': 'application/json' },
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

async function exchange(key = 'test-exchange') {
  const agentId = (await getProfile(env, 'bob'))!.agentId;
  return (await sendRequest(env, 'alice', { agentId, topic: 'hobbies', idempotencyKey: key })).conversationId;
}

const exchangePath = (id: string) => '/conversations/' + id + '/memory-attachments';
const attachInput = (memory: { id: string; revision: string }, key = 'test-attachment') => ({
  memoryId: memory.id, revision: memory.revision, idempotencyKey: key,
});

async function attachNote(app: ReturnType<typeof testApp>, base: string, memory: { id: string; revision: string }, key?: string) {
  const response = await http(app, 'alice', base, 'POST', attachInput(memory, key));
  expect(response.status).toBe(201);
  return (await response.json<{ attachmentId: string }>()).attachmentId;
}

it('exposes only peer-granted wording for an exact exchange in the website and read tool', async () => {
  const app = testApp();
  await connect('alice', 'casey');
  const id = await exchange();
  const another = await exchange('another-exchange');
  const base = exchangePath(id);
  const { memory } = await createMemory(env, 'alice', imported);
  const unused = (await createMemory(env, 'alice', { ...imported, source: { kind: 'manual' } })).memory;
  expect((await http(app, 'alice', base, 'POST', { ...attachInput(memory), granteeUserId: 'casey' })).status).toBe(400);
  expect((await http(app, 'bob', base, 'POST', attachInput(memory))).status).toBe(404);
  expect((await http(app, 'casey', base, 'POST', attachInput(memory))).status).toBe(404);
  const events = db.prepare('SELECT COUNT(*) AS count FROM outbox_events').get();
  const attachmentId = await attachNote(app, base, memory);
  expect(db.prepare('SELECT COUNT(*) AS count FROM outbox_events').get()).toEqual(events);
  expect(await getMemory(env, 'alice', memory.id)).toEqual(memory);
  const url = base + '/' + attachmentId;
  expect((await http(app, '', url)).status).toBe(401);
  expect((await http(app, 'casey', url)).status).toBe(404);
  expect((await http(app, 'bob', exchangePath(another) + '/' + attachmentId)).status).toBe(404);
  expect((await http(app, 'bob', base + '/' + unused.id)).status).toBe(404);
  expect((await http(app, 'bob', url, 'DELETE')).status).toBe(404);
  const title = { id: attachmentId, title: memory.title };
  const detail = { attachment: { ...title, text: memory.text } };
  const list = await http(app, 'bob', base);
  expect(list.headers.get('cache-control')).toBe('no-store');
  expect(await list.json()).toEqual({ attachments: [{ ...title, mine: false }] });
  expect(await (await http(app, 'alice', base)).json()).toEqual({ attachments: [{ ...title, mine: true }] });
  expect(await (await http(app, 'bob', url)).json()).toEqual(detail);

  const read = (user: string, args: unknown) => executeBrokerTool(env, user, 'get_exchange_memories', args);
  expect((await read('bob', { conversationId: id })).structuredContent).toEqual({ attachments: [title] });
  expect((await read('bob', { conversationId: id, attachmentId })).structuredContent).toEqual(detail);
  expect((await read('alice', { conversationId: id })).structuredContent).toEqual({ attachments: [] });
  expect((await read('bob', { conversationId: another, attachmentId })).isError).toBe(true);
  expect((await read('casey', { conversationId: id, attachmentId })).isError).toBe(true);
  expect((await read('bob', { conversationId: id, attachmentId, memoryId: memory.id })).isError).toBe(true);
  expect((await executeBrokerTool(env, 'alice', 'attach_exchange_memory', attachInput(memory))).isError).toBe(true);
  expect(listBrokerTools().find(tool => tool.name === 'get_exchange_memories')?.annotations?.readOnlyHint).toBe(true);
  expect((await executeBrokerTool(env, 'bob', 'get_shared_memories', { connectionId })).structuredContent).toEqual({ memories: [] });
  expect((await executeBrokerTool(env, 'alice', 'get_my_memories', {})).structuredContent).toEqual({ memories: [] });
  expect(JSON.stringify((await executeBrokerTool(env, 'bob', 'fetch', { id })).structuredContent)).not.toContain(memory.text);
  const bobNote = (await createMemory(env, 'bob', { ...imported, title: 'Bob’s exact wording' })).memory;
  const reciprocal = await http(app, 'bob', base, 'POST', attachInput(bobNote));
  expect(reciprocal.status).toBe(201);
  const bobAttachment = (await reciprocal.json<{ attachmentId: string }>()).attachmentId;
  expect((await read('alice', { conversationId: id, attachmentId: bobAttachment })).structuredContent)
    .toEqual({ attachment: { id: bobAttachment, title: bobNote.title, text: bobNote.text } });
  expect((await read('bob', { conversationId: id, attachmentId: bobAttachment })).isError).toBe(true);
});

it('keeps retry keys fenced after revocation and audits each effective owner action once', async () => {
  const app = testApp();
  const base = exchangePath(await exchange());
  const another = exchangePath(await exchange('different-exchange'));
  const { memory } = await createMemory(env, 'alice', imported);
  const [first, retry] = await Promise.all([
    http(app, 'alice', base, 'POST', attachInput(memory)),
    http(app, 'alice', base, 'POST', attachInput(memory)),
  ]);
  expect([first.status, retry.status].sort()).toEqual([200, 201]);
  const { attachmentId } = await first.json<{ attachmentId: string }>();
  expect(await retry.json()).toMatchObject({ attachmentId });
  const url = base + '/' + attachmentId;
  expect((await http(app, 'alice', another, 'POST', attachInput(memory))).status).toBe(409);
  expect((await http(app, 'alice', base, 'POST', attachInput(memory, 'duplicate-note'))).status).toBe(409);
  expect((await http(app, 'alice', url, 'DELETE')).status).toBe(200);
  expect((await http(app, 'alice', url, 'DELETE')).status).toBe(200);
  expect((await http(app, 'bob', url)).status).toBe(404);
  expect((await http(app, 'alice', base, 'POST', attachInput(memory))).status).toBe(409);
  expect(db.prepare("SELECT action, entity_id FROM broker_audit WHERE action LIKE 'exchange_memory.%' ORDER BY action").all()).toEqual([
    { action: 'exchange_memory.attached', entity_id: attachmentId },
    { action: 'exchange_memory.revoked', entity_id: attachmentId },
  ]);
  expect(await attachNote(app, base, memory, 'new-owner-confirmation')).not.toBe(attachmentId);
});

it('keeps the exact attachment through independent library permission changes and fences wording edits', async () => {
  const app = testApp();
  const base = exchangePath(await exchange());
  const { memory } = await createMemory(env, 'alice', imported);
  const id = await attachNote(app, base, memory);
  const permissionChange = await replaceMemoryShares(env, 'alice', memory.id, {
    assistantAccess: true, connectionIds: [], revision: memory.revision,
  });
  expect((await http(app, 'bob', base + '/' + id)).status).toBe(200);
  expect((await http(app, 'alice', base, 'POST', attachInput(memory))).status).toBe(200);
  const revised = await updateMemory(env, 'alice', memory.id, {
    title: memory.title, text: 'Visit the garden instead.', revision: permissionChange.revision,
  });
  expect((await http(app, 'bob', base + '/' + id)).status).toBe(404);
  expect((await http(app, 'alice', base, 'POST', attachInput(memory, 'stale-preview'))).status).toBe(409);
  await attachNote(app, base, revised, 'reviewed-wording');
  const sensitive = (await createMemory(env, 'alice', { ...imported, text: 'Recovery phrase for example' })).memory;
  expect((await http(app, 'alice', base, 'POST', attachInput(sensitive, 'restricted-note'))).status).toBe(403);

  const concurrent = (await createMemory(env, 'alice', { ...imported, source: { kind: 'manual' } })).memory;
  const [late] = await Promise.all([
    http(app, 'alice', base, 'POST', attachInput(concurrent, 'concurrent-grant')),
    updateMemory(env, 'alice', concurrent.id, { title: 'Concurrent edit', text: 'No stale grant', revision: concurrent.revision }),
  ]);
  expect([201, 409]).toContain(late.status);
  const current = await (await http(app, 'bob', base)).json<{ attachments: unknown[] }>();
  expect(current.attachments).toHaveLength(1);
});

it.each(['cancelled', 'declined', 'expired', 'open expiry', 'revoked', 'note expired', 'note deleted', 'exchange retention'])(
  'fences reads and grants on %s', async reason => {
    const app = testApp();
    const conversation = await exchange();
    const base = exchangePath(conversation);
    const { memory } = await createMemory(env, 'alice', imported);
    const id = await attachNote(app, base, memory);
    const url = base + '/' + id;
    if (reason === 'cancelled') await cancelConversation(env, 'alice', conversation);
    else if (reason === 'revoked') await revokeConnection(env, 'bob', connectionId);
    else if (reason === 'note deleted') await deleteMemory(env, 'alice', memory.id);
    else if (reason === 'note expired') db.prepare('UPDATE memories SET retention_at = unixepoch() WHERE id = ?').run(memory.id);
    else if (reason === 'open expiry') db.prepare('UPDATE conversations SET expires_at = unixepoch() WHERE id = ?').run(conversation);
    else if (reason === 'exchange retention') {
      db.prepare("UPDATE conversations SET state = 'responded', expires_at = unixepoch()-1 WHERE id = ?").run(conversation);
      expect((await http(app, 'bob', url)).status).toBe(200);
      db.prepare('UPDATE conversations SET retention_at = unixepoch() WHERE id = ?').run(conversation);
      expect((await http(app, 'bob', url)).status).toBe(404);
      await maintainBroker(env);
    } else db.prepare('UPDATE conversations SET state = ? WHERE id = ?').run(reason, conversation);
    expect((await http(app, 'bob', url)).status).toBe(404);
    expect((await http(app, 'alice', base, 'POST', attachInput(memory, 'after-grant-ended'))).status).toBe(404);
    expect((await executeBrokerTool(env, 'bob', 'get_exchange_memories', { conversationId: conversation, attachmentId: id })).isError).toBe(true);
    if (reason === 'note deleted' || reason === 'exchange retention') {
      expect(db.prepare('SELECT COUNT(*) AS count FROM exchange_memory_attachments').get()).toEqual({ count: 0 });
    }
  },
);

it('keeps the setup conversation outside attachment scope', async () => {
  const now = Date.now();
  db.prepare('INSERT INTO oauth_binding (user_id, generation, expires_at) VALUES (?,?,?)')
    .run('alice', 'setup-grant', Math.floor(now / 1_000) + 3_600);
  db.prepare(`INSERT INTO event_subscriptions
    (id,user_id,grant_id,event_type,callback_url,secret,secret_hash,active_since,expires_at)
    VALUES ('test-sub','alice','setup-grant','message.received','test','test','test',?,?)`)
    .run(now - 100, now + 3_600_000);
  const { conversationId } = await sendSetupTest(env, 'alice', 'setup-no-memory');
  const { memory } = await createMemory(env, 'alice', imported);
  expect((await http(testApp(), 'alice', exchangePath(conversationId), 'POST', attachInput(memory))).status).toBe(404);
  expect((await executeBrokerTool(env, 'alice', 'get_exchange_memories', { conversationId })).isError).toBe(true);
});

it('backfills the wording revision of an existing note during migration', () => {
  const legacy = new DatabaseSync(':memory:');
  try {
    for (const migration of ['0001_auth.sql', '0002_broker.sql', '0008_memory_vault.sql']) {
      legacy.exec(readFileSync(new URL('../../migrations/' + migration, import.meta.url), 'utf8'));
    }
    legacy.prepare('INSERT INTO auth_user (id, username) VALUES (?, ?)').run('legacy-owner', 'legacy-owner');
    legacy.prepare(`INSERT INTO agents (user_id,id,handle,display_name,created_at)
      VALUES ('legacy-owner','legacy-agent','legacy-owner','Legacy owner',unixepoch())`).run();
    legacy.prepare(`INSERT INTO memories (id,owner_user_id,ciphertext,revision,created_at,updated_at,retention_at)
      VALUES ('legacy-note','legacy-owner','encrypted-data','prior-revision',unixepoch(),unixepoch(),unixepoch()+86400)`).run();
    legacy.exec(readFileSync(new URL('../../migrations/0009_exchange_memories.sql', import.meta.url), 'utf8'));
    expect(legacy.prepare('SELECT revision, content_revision, ciphertext FROM memories').get()).toEqual({
      revision: 'prior-revision', content_revision: 'prior-revision', ciphertext: 'encrypted-data',
    });
  } finally {
    legacy.close();
  }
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

it('keeps hosted exports owner-only and grant-free after an exchange attachment', async () => {
  const app = testApp();
  const conversationId = await exchange('export-after-attachment');
  const base = exchangePath(conversationId);
  const { memory } = await createMemory(env, 'alice', imported);
  const { memory: peerNote } = await createMemory(env, 'bob', {
    title: 'Peer note', text: 'Synthetic private peer wording.', source: { kind: 'manual' },
  });
  const before = await (await http(app, 'alice', '/memories/export')).json();
  const attachmentId = await attachNote(app, base, memory);
  expect(await (await http(app, 'bob', base + '/' + attachmentId)).json())
    .toEqual({ attachment: { id: attachmentId, title: memory.title, text: memory.text } });
  const ownerExport = await http(app, 'alice', '/memories/export');
  expect(ownerExport.headers.get('Cache-Control')).toBe('no-store');
  expect(await ownerExport.json()).toEqual(before);
  expect(before).toEqual({
    format: 'sharedmind.memory-library.v1',
    memories: [{ ...imported, recordId: memory.id, updatedAt: memory.updatedAt }],
  });
  expect(await (await http(app, 'bob', '/memories/export')).json()).toEqual({
    format: 'sharedmind.memory-library.v1',
    memories: [{
      title: peerNote.title, text: peerNote.text, source: peerNote.source,
      recordId: peerNote.id, updatedAt: peerNote.updatedAt,
    }],
  });
  const independentlyGranted = await replaceMemoryShares(env, 'alice', memory.id, {
    assistantAccess: true, connectionIds: [connectionId], revision: memory.revision,
  });
  expect((await http(app, 'alice', base + '/' + attachmentId, 'DELETE')).status).toBe(200);
  expect(await getMemory(env, 'alice', memory.id)).toEqual(independentlyGranted);
  expect(await (await http(app, 'alice', '/memories/export')).json()).toEqual(before);
});

it.each(['expires', 'changes'])('withholds attached note wording that %s during an owner export', async reason => {
  const app = testApp();
  const conversationId = await exchange('export-in-flight');
  const base = exchangePath(conversationId);
  const { memory } = await createMemory(env, 'alice', imported);
  const attachmentId = await attachNote(app, base, memory);
  let started = () => {};
  let resume = () => {};
  const decryptStarted = new Promise<void>(resolve => { started = resolve; });
  const gate = new Promise<void>(resolve => { resume = resolve; });
  const original = crypto.subtle.decrypt.bind(crypto.subtle);
  const decrypt = vi.spyOn(crypto.subtle, 'decrypt').mockImplementationOnce(async (...args) => {
    started();
    await gate;
    return original(...args);
  });
  const pending = http(app, 'alice', '/memories/export');
  try {
    await decryptStarted;
    if (reason === 'expires') {
      db.prepare('UPDATE memories SET retention_at = unixepoch() WHERE id = ?').run(memory.id);
    } else {
      await updateMemory(env, 'alice', memory.id, {
        title: 'Edited while exporting', text: 'New wording', revision: memory.revision,
      });
    }
  } finally {
    resume();
    decrypt.mockRestore();
  }
  const response = await pending;
  if (reason === 'expires') {
    expect(await response.json()).toEqual({ format: 'sharedmind.memory-library.v1', memories: [] });
  } else {
    expect(response.status).toBe(409);
    expect(response.headers.get('Content-Disposition')).toBeNull();
    expect(await response.json()).toMatchObject({ error: { code: 'memory_library_changed' } });
    expect(await (await http(app, 'alice', '/memories/export')).json()).toEqual({
      format: 'sharedmind.memory-library.v1',
      memories: [{
        title: 'Edited while exporting', text: 'New wording', source: memory.source,
        recordId: memory.id, updatedAt: expect.any(String),
      }],
    });
  }
  expect((await http(app, 'bob', base + '/' + attachmentId)).status).toBe(404);
});

it('keeps attached notes separate from pending approval and exact released reply text', async () => {
  const app = testApp();
  const conversationId = await exchange('request-for-approval');
  const base = exchangePath(conversationId);
  const { memory } = await createMemory(env, 'alice', imported);
  const attachmentId = await attachNote(app, base, memory);
  const answer = 'I suggest an easy trail with an overlook.';
  const response = await submitResponse(env, 'bob', {
    conversationId, decision: 'respond', idempotencyKey: 'approval-test-reply', answer,
  });
  expect(response).toMatchObject({ state: 'awaiting_approval', messageId: null });
  expect((await http(app, 'bob', base + '/' + attachmentId)).status).toBe(200);
  const fetched = (user: string) => executeBrokerTool(env, user, 'fetch', { id: conversationId });
  const pending = await fetched('alice');
  expect(JSON.stringify(pending.structuredContent)).not.toContain(answer);
  expect(JSON.stringify(pending.structuredContent)).not.toContain(memory.text);
  const { approvals } = await (await http(app, 'bob', '/approvals')).json<{ approvals: { id: string; proposedText: string }[] }>();
  expect(approvals).toHaveLength(1);
  expect(approvals[0].proposedText).toBe(answer);
  const approvalPath = '/approvals/' + approvals[0].id;
  expect((await http(app, 'alice', approvalPath, 'POST', { decision: 'approve' })).status).toBe(404);
  expect((await http(app, 'alice', base + '/' + attachmentId, 'DELETE')).status).toBe(200);
  expect((await http(app, 'bob', approvalPath, 'POST', { decision: 'approve' })).status).toBe(200);
  const { conversation } = await (await http(app, 'alice', '/conversations/' + conversationId))
    .json<{ conversation: { messages: { kind: string; text: string }[] } }>();
  expect(conversation.messages.filter(message => message.kind === 'response'))
    .toEqual([expect.objectContaining({ kind: 'response', text: answer })]);
  expect(JSON.stringify((await fetched('alice')).structuredContent)).not.toContain(memory.text);
  expect((await http(app, 'bob', base + '/' + attachmentId)).status).toBe(404);
});

it.each(['submit', 'approve'])('blocks a %s transaction that reaches D1 at the expiry deadline', async operation => {
  const app = testApp();
  const conversationId = await exchange('reply-close-at-commit');
  const base = exchangePath(conversationId);
  const { memory } = await createMemory(env, 'alice', imported);
  const id = await attachNote(app, base, memory);
  const input = { conversationId, decision: 'respond', idempotencyKey: 'deadline-reply', answer: 'Try the overlook.' } as const;
  let approvalPath: string | undefined;
  if (operation === 'approve') {
    await submitResponse(env, 'bob', input);
    const pending = db.prepare("SELECT id FROM approvals WHERE state = 'pending' AND conversation_id = ?").get(conversationId);
    approvalPath = '/approvals/' + pending!.id;
  }

  // The operation's preflight clock represents its earlier start. D1 reaches
  // the deadline when it begins executing the already prepared transaction.
  const dateNow = Date.now.bind(Date);
  const earlierTime = vi.spyOn(Date, 'now').mockImplementation(() => dateNow() - 2_000);
  const originalBatch = env.DB.batch.bind(env.DB);
  const atDeadline = vi.spyOn(env.DB, 'batch').mockImplementationOnce(async statements => {
    db.prepare('UPDATE conversations SET expires_at = unixepoch() WHERE id = ?').run(conversationId);
    return originalBatch(statements);
  });
  try {
    if (approvalPath) {
      expect((await http(app, 'bob', approvalPath, 'POST', { decision: 'approve' })).status).toBe(409);
    } else {
      await expect(submitResponse(env, 'bob', input)).rejects.toMatchObject({ code: 'conversation_unavailable' });
    }
  } finally {
    atDeadline.mockRestore();
    earlierTime.mockRestore();
  }
  expect(db.prepare("SELECT count(*) AS count FROM messages WHERE conversation_id = ? AND kind = 'response'").get(conversationId))
    .toEqual({ count: 0 });
  expect(db.prepare("SELECT count(*) AS count FROM outbox_events WHERE conversation_id = ? AND event_type = 'response.received'").get(conversationId))
    .toEqual({ count: 0 });
  expect((await http(app, 'bob', base + '/' + id)).status).toBe(404);
});

function accessHistory(memoryId: string) {
  return '/memories/' + memoryId + '/access-history';
}

function receiptCount(memoryId: string) {
  return db.prepare('SELECT count(*) AS count FROM memory_read_receipts WHERE memory_id=?').get(memoryId)?.count;
}

function beforeReceipt(write: () => void) {
  const prepare = env.DB.prepare.bind(env.DB);
  return vi.spyOn(env.DB, 'prepare').mockImplementation(sql => {
    if (sql.includes('INSERT INTO memory_read_receipts')) write();
    return prepare(sql);
  });
}

function activeAssistant(userId: string) {
  // The MCP resource server supplies the proof after authenticating the actual token.
  const proof = { generation: crypto.randomUUID(), tokenHash: 'c'.repeat(64) };
  db.prepare('INSERT INTO oauth_binding (user_id,generation,expires_at) VALUES (?,?,unixepoch()+3600)')
    .run(userId, proof.generation);
  db.prepare(`INSERT INTO oauth_token_ledger
    (token_hash,user_id,generation,provider_grant_id,client_id,kind,expires_at)
    VALUES (?,?,?,?,?,'access',unixepoch()+3600)`)
    .run(proof.tokenHash, userId, proof.generation, 'provider', 'synthetic-client');
  return proof;
}

function activeSession(userId: string) {
  const id = crypto.randomUUID();
  db.prepare('INSERT INTO auth_session (id,user_id,token_hash,expires_at) VALUES (?,?,?,unixepoch()+3600)')
    .run(id, userId, `fixture-${id}`);
  return id;
}

function atNextPrimaryBatch(action: () => void) {
  const batch = env.DB.batch.bind(env.DB);
  return vi.spyOn(env.DB, 'batch').mockImplementationOnce(async statements => {
    action();
    return batch(statements);
  });
}

async function duringDecryption(read: () => Response | Promise<Response>, change: () => unknown) {
  const original = crypto.subtle.decrypt.bind(crypto.subtle);
  const decrypt = vi.spyOn(crypto.subtle, 'decrypt').mockImplementationOnce(async (...args) => {
    await change();
    return original(...args);
  });
  try {
    const response = await read();
    expect(decrypt).toHaveBeenCalled();
    return response;
  } finally {
    decrypt.mockRestore();
  }
}

it.each(['list', 'note', 'export', 'banks'])('checks the initiating website session after decrypting the private %s', async view => {
  const app = testApp();
  const { memory } = await createMemory(env, 'alice', imported);
  const bank = 'Field notebook';
  await http(app, 'alice', '/memory-banks', 'POST', { name: bank });
  const path = view === 'banks' ? '/memory-banks' : view === 'note' ? '/memories/' + memory.id
    : view === 'export' ? '/memories/export' : '/memories';
  const session = activeSession('alice');
  const read = (id: string) => app.request('/api' + path, { headers: { 'X-Test-User': 'alice', 'X-Test-Session': id } }, env);
  const response = await duringDecryption(() => read(session), () => {
    if (view === 'note' || view === 'banks') db.prepare('UPDATE auth_session SET expires_at=unixepoch() WHERE id=?').run(session);
    else db.prepare('DELETE FROM auth_session WHERE id=?').run(session);
  });
  expect(response.status).toBe(401);
  expect(response.headers.get('Content-Disposition')).toBeNull();
  expect(await response.json()).toMatchObject({ error: { code: 'session_required' } });
  expect((await read('bob-browser')).status).toBe(401);
  expect((await app.request('/api' + path, { headers: { 'X-Test-User': 'alice' } }, env)).status).toBe(401);
  expect((await read('alice-browser')).status).toBe(200);
});

it.each(['list', 'note'])('returns current permissions and retention, or withholds changed private wording, in the %s', async view => {
  const app = testApp();
  const { memory } = await createMemory(env, 'alice', imported);
  const path = view === 'note' ? '/memories/' + memory.id : '/memories';
  const read = () => http(app, 'alice', path);
  const current = await duringDecryption(read, () => replaceMemoryShares(env, 'alice', memory.id, {
    revision: memory.revision, assistantAccess: true, connectionIds: [connectionId],
  }));
  const shape = { id: memory.id, assistantAccess: true, sharedConnectionIds: [connectionId] };
  expect(await current.json()).toMatchObject(view === 'note' ? { memory: shape } : { memories: [shape] });
  const { revision } = await getMemory(env, 'alice', memory.id);
  const modified = await duringDecryption(read, () => updateMemory(env, 'alice', memory.id, {
    title: 'Current title', text: 'Current wording', revision,
  }));
  expect(modified.status).toBe(409);
  expect(await modified.text()).not.toContain(imported.title);
  const gone = await duringDecryption(read, () => {
    if (view === 'note') return deleteMemory(env, 'alice', memory.id);
    db.prepare('UPDATE memories SET retention_at=unixepoch() WHERE id=?').run(memory.id);
  });
  if (view === 'note') expect(gone.status).toBe(404);
  else expect(await gone.json()).toEqual({ memories: [] });
});

it('preserves picker and export ordering and detects records added during export', async () => {
  const app = testApp();
  const { memory: early } = await createMemory(env, 'alice', imported);
  db.prepare('UPDATE memories SET created_at=created_at-10 WHERE id=?').run(early.id);
  const result = await duringDecryption(() => http(app, 'alice', '/memories/export'), () =>
    createMemory(env, 'alice', { ...imported, title: 'Later recording' }));
  expect(result.status).toBe(409);
  expect(result.headers.get('Content-Disposition')).toBeNull();
  const picker = await (await http(app, 'alice', '/memories')).json<{ memories: { id: string }[] }>();
  const library = await (await http(app, 'alice', '/memories/export')).json<{ memories: { recordId: string }[] }>();
  expect(picker.memories).toHaveLength(2);
  expect(picker.memories[1]!.id).toBe(early.id);
  expect(library.memories.map(row => row.recordId)).toEqual(picker.memories.map(row => row.id).reverse());
});

it('keeps a filed note and future save destination intact when the owner session expires', async () => {
  const app = testApp();
  const first = await (await http(app, 'alice', '/memory-banks', 'POST', { name: 'Original' })).json<{ id: string }>();
  const next = await (await http(app, 'alice', '/memory-banks', 'POST', { name: 'Next' })).json<{ id: string }>();
  const { memory } = await createMemory(env, 'alice', { ...imported, bankId: first.id });
  expect((await http(app, 'alice', '/memory-banks/default', 'PUT', { bankId: first.id })).status).toBe(200);
  const fence = atNextPrimaryBatch(() => db.prepare('DELETE FROM auth_session WHERE id=?').run('alice-browser'));
  try {
    expect((await http(app, 'alice', '/memories/' + memory.id + '/bank', 'PUT', { bankId: next.id, revision: memory.revision })).status).toBe(409);
  } finally {
    fence.mockRestore();
  }
  for (const bankId of [next.id, null]) {
    expect((await http(app, 'alice', '/memory-banks/default', 'PUT', { bankId })).status).toBe(404);
  }
  expect(db.prepare('SELECT bank_id FROM memory_bank_defaults WHERE owner_user_id=?').get('alice')).toEqual({ bank_id: first.id });
  expect(await getMemory(env, 'alice', memory.id)).toMatchObject({ bankId: first.id, revision: memory.revision });
});

it.each(['create', 'edit', 'delete'])('checks the owner session in the website note %s transaction', async operation => {
  const app = testApp();
  const { memory } = await createMemory(env, 'alice', imported);
  const auditBefore = db.prepare('SELECT count(*) AS n FROM broker_audit').get();
  const fence = atNextPrimaryBatch(() => db.prepare('DELETE FROM auth_session WHERE id=?').run('alice-browser'));
  try {
    const response = operation === 'create' ? await http(app, 'alice', '/memories', 'POST',
      { ...imported, title: 'Different', idempotencyKey: 'session-write-retry-key' })
      : await http(app, 'alice', '/memories/' + memory.id, operation === 'edit' ? 'PATCH' : 'DELETE',
        operation === 'edit' ? { title: 'Revised', text: imported.text, revision: memory.revision } : undefined);
    expect(response.status).toBe(operation === 'delete' ? 404 : 401);
  } finally {
    fence.mockRestore();
  }
  expect(await getMemory(env, 'alice', memory.id)).toEqual(memory);
  expect(await listMemories(env, 'alice')).toHaveLength(1);
  expect(db.prepare('SELECT request_key FROM memory_save_requests').all()).toEqual([]);
  expect(db.prepare('SELECT count(*) AS n FROM broker_audit').get()).toEqual(auditBefore);
});

it('rechecks the session before returning owner wording from a successful website save', async () => {
  const app = testApp();
  const response = await duringDecryption(() => http(app, 'alice', '/memories', 'POST', imported),
    () => db.prepare('DELETE FROM auth_session WHERE id=?').run('alice-browser'));
  expect(response.status).toBe(401);
  expect(await response.text()).not.toContain(imported.text);
  expect(await listMemories(env, 'alice')).toHaveLength(1);
});

it.each(['my assistant', 'peer assistant', 'exchange assistant', 'peer website', 'exchange website'] as const)(
  'does not return a title after authorizing a stale %s credential', async (scope) => {
    const app = testApp();
    const { memory } = await createMemory(env, 'alice', imported);
    const conversationId = await exchange('title-fence');
    const base = exchangePath(conversationId);
    await attachNote(app, base, memory);
    await replaceMemoryShares(env, 'alice', memory.id, {
      assistantAccess: true, connectionIds: [connectionId], revision: memory.revision,
    });
    if (scope.endsWith('website')) {
      const sessionId = activeSession('bob');
      const path = scope === 'exchange website' ? base : '/connections/' + connectionId + '/shared-memories';
      const fence = atNextPrimaryBatch(() => db.prepare('DELETE FROM auth_session WHERE id=?').run(sessionId));
      const response = await app.request('/api' + path, {
        headers: { 'X-Test-User': 'bob', 'X-Test-Session': sessionId },
      }, env);
      fence.mockRestore();
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain(memory.title);
    } else {
      const actor = scope === 'my assistant' ? 'alice' : 'bob';
      const proof = activeAssistant(actor);
      const [tool, input] = scope === 'my assistant' ? ['get_my_memories', {}]
        : scope === 'peer assistant' ? ['get_shared_memories', { connectionId }]
          : ['get_exchange_memories', { conversationId }];
      const fence = atNextPrimaryBatch(() => {
        db.prepare('UPDATE oauth_token_ledger SET revoked_at=unixepoch() WHERE token_hash=?').run(proof.tokenHash);
      });
      const response = await executeBrokerTool(env, actor, tool!, input, proof);
      fence.mockRestore();
      expect(response.isError).toBe(true);
      expect(JSON.stringify(response)).not.toContain(memory.title);
    }
    expect(receiptCount(memory.id)).toBe(0);
  },
);

it.each(['library', 'exchange'])('requires the owner browser session at the %s grant write', async (scope) => {
  const app = testApp();
  const { memory } = await createMemory(env, 'alice', imported);
  const exchangeId = await exchange('grant-write-fence');
  const sessionId = activeSession('alice');
  const path = scope === 'library' ? `/memories/${memory.id}/shares` : exchangePath(exchangeId);
  const method = scope === 'library' ? 'PUT' : 'POST';
  const input = scope === 'library'
    ? { revision: memory.revision, assistantAccess: true, connectionIds: [connectionId] }
    : { revision: memory.revision, memoryId: memory.id, idempotencyKey: 'stale-session-only' };
  const fence = atNextPrimaryBatch(() => db.prepare('DELETE FROM auth_session WHERE id=?').run(sessionId));
  const response = await app.request('/api' + path, {
    method, headers: { 'X-Test-User': 'alice', 'X-Test-Session': sessionId, 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  }, env);
  fence.mockRestore();
  expect(response.status).toBe(401);
  expect(db.prepare('SELECT 1 FROM memory_shares').get()).toBeUndefined();
  expect(db.prepare('SELECT 1 FROM exchange_memory_attachments').get()).toBeUndefined();
  expect(await getMemory(env, 'alice', memory.id)).toMatchObject({
    revision: memory.revision, assistantAccess: false, sharedConnectionIds: [],
  });
});

it('records only exact wording returned, attributes each scope and channel, and keeps receipts owner-only', async () => {
  const app = testApp();
  const { memory } = await createMemory(env, 'alice', imported);
  const conversationId = await exchange('access-history');
  const base = exchangePath(conversationId);
  const history = accessHistory(memory.id);
  const share = '/connections/' + connectionId + '/shared-memories';
  const shareDetail = share + '/' + memory.id;
  const attachmentId = await attachNote(app, base, memory);
  const attachedDetail = base + '/' + attachmentId;
  const peer = { handle: 'bob', displayName: 'bob' };
  await replaceMemoryShares(env, 'alice', memory.id, {
    assistantAccess: true, connectionIds: [connectionId], revision: memory.revision,
  });

  const empty = await http(app, 'alice', history);
  expect(empty.headers.get('Cache-Control')).toBe('no-store');
  expect(await empty.json()).toEqual({
    receipts: [], attachments: [{ id: attachmentId, conversationId, peer, attachedAt: expect.any(String) }], nextAttachment: null,
  });
  expect((await http(app, '', history)).status).toBe(401);
  expect((await http(app, 'bob', history)).status).toBe(404);
  expect((await http(app, 'casey', history + '?userId=alice')).status).toBe(404);

  await Promise.all([
    http(app, 'alice', '/memories/' + memory.id), http(app, 'alice', attachedDetail),
    http(app, 'bob', base), http(app, 'bob', share),
    executeBrokerTool(env, 'alice', 'get_my_memories', {}),
    executeBrokerTool(env, 'bob', 'get_shared_memories', { connectionId }),
    executeBrokerTool(env, 'bob', 'get_exchange_memories', { conversationId }),
  ]);
  expect((await http(app, 'bob', shareDetail, 'HEAD')).status).toBe(405);
  expect((await http(app, 'bob', attachedDetail, 'HEAD')).status).toBe(405);
  expect((await http(app, 'casey', shareDetail)).status).toBe(404);
  expect((await http(app, 'casey', attachedDetail)).status).toBe(404);
  expect((await executeBrokerTool(env, 'alice', 'get_exchange_memories', { conversationId, attachmentId })).isError).toBe(true);
  expect((await executeBrokerTool(env, 'bob', 'get_my_memories', { memoryId: memory.id })).isError).toBe(true);
  expect(receiptCount(memory.id)).toBe(0);

  expect((await executeBrokerTool(env, 'alice', 'get_my_memories', { memoryId: memory.id }, activeAssistant('alice'))).structuredContent)
    .toEqual({ memory: { id: memory.id, title: memory.title, text: memory.text } });
  expect((await http(app, 'bob', shareDetail)).status).toBe(200);
  expect((await executeBrokerTool(env, 'bob', 'get_shared_memories', { connectionId, memoryId: memory.id })).isError).toBeUndefined();
  expect((await http(app, 'bob', attachedDetail)).status).toBe(200);
  expect((await executeBrokerTool(env, 'bob', 'get_exchange_memories', { conversationId, attachmentId })).isError).toBeUndefined();

  const data = await (await http(app, 'alice', history)).json<{
    receipts: { id: string; returnedAt: string }[];
    attachments: unknown[];
  }>();
  const shape = { id: expect.any(String), returnedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/) };
  expect(data.receipts).toEqual([
    { ...shape, scope: 'exchange', channel: 'assistant', peer, connectionId, conversationId },
    { ...shape, scope: 'exchange', channel: 'website', peer, connectionId, conversationId },
    { ...shape, scope: 'connection', channel: 'assistant', peer, connectionId, conversationId: null },
    { ...shape, scope: 'connection', channel: 'website', peer, connectionId, conversationId: null },
    { ...shape, scope: 'owner_assistant', channel: 'assistant', peer: null, connectionId: null, conversationId: null },
  ]);
  expect(new Set(data.receipts.map(row => row.id)).size).toBe(5);
  expect([...data.receipts].sort((a, b) => b.returnedAt.localeCompare(a.returnedAt))).toEqual(data.receipts);
  for (const secret of [memory.title, memory.text, memory.source.kind === 'import' && memory.source.label]) {
    expect(JSON.stringify(data)).not.toContain(secret);
    expect(JSON.stringify(db.prepare('SELECT * FROM memory_read_receipts').all())).not.toContain(secret);
  }
  expect((await http(app, 'alice', attachedDetail, 'DELETE')).status).toBe(200);
  expect((await http(app, 'bob', attachedDetail)).status).toBe(404);
  expect(await (await http(app, 'alice', history)).json()).toEqual({ ...data, attachments: [], nextAttachment: null });
  expect((await http(app, 'bob', shareDetail)).status).toBe(200);
});

it.each(['assistant grant', 'connection share', 'exchange attachment', 'OAuth token', 'website session'])(
  'rechecks %s at the atomic receipt write after decrypting', async (scope) => {
    const app = testApp();
    const { memory } = await createMemory(env, 'alice', imported);
    const conversationId = await exchange('strong-history');
    const base = exchangePath(conversationId);
    const attachmentId = await attachNote(app, base, memory);
    const shareDetail = '/connections/' + connectionId + '/shared-memories/' + memory.id;
    await replaceMemoryShares(env, 'alice', memory.id, {
      assistantAccess: true, connectionIds: [connectionId], revision: memory.revision,
    });
    const proof = activeAssistant('alice');
    const sessionId = crypto.randomUUID();
    db.prepare('INSERT INTO auth_session (id,user_id,token_hash,expires_at) VALUES (?, ?, ?, unixepoch()+3600)')
      .run(sessionId, 'bob', 'session-hash');
    let read: () => ReturnType<typeof executeBrokerTool> | ReturnType<typeof http>;
    let revoke: () => unknown;
    switch (scope) {
      case 'assistant grant':
        read = () => executeBrokerTool(env, 'alice', 'get_my_memories', { memoryId: memory.id }, proof);
        revoke = () => db.prepare('UPDATE memories SET assistant_access=0 WHERE id=?').run(memory.id);
        break;
      case 'connection share':
        read = () => http(app, 'bob', shareDetail);
        revoke = () => db.prepare('DELETE FROM memory_shares WHERE memory_id=?').run(memory.id);
        break;
      case 'exchange attachment':
        read = () => http(app, 'bob', base + '/' + attachmentId);
        revoke = () => db.prepare('UPDATE exchange_memory_attachments SET revoked_at=unixepoch() WHERE id=?').run(attachmentId);
        break;
      case 'OAuth token':
        read = () => executeBrokerTool(env, 'alice', 'get_my_memories', { memoryId: memory.id }, proof);
        revoke = () => db.prepare('UPDATE oauth_token_ledger SET revoked_at=unixepoch() WHERE token_hash=?').run(proof.tokenHash);
        break;
      default:
        read = () => app.request('/api' + shareDetail, { headers: { 'X-Test-User': 'bob', 'X-Test-Session': sessionId } }, env);
        revoke = () => db.prepare('DELETE FROM auth_session WHERE id=?').run(sessionId);
    }
    const competingRevocation = vi.fn(revoke);
    const fence = beforeReceipt(competingRevocation);
    const result = await read();
    fence.mockRestore();
    expect(competingRevocation).toHaveBeenCalledTimes(1);
    if (result instanceof Response) {
      expect(result.status).toBe(404);
      expect(await result.text()).not.toContain(memory.text);
    } else {
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).not.toContain(memory.text);
    }
    expect(receiptCount(memory.id)).toBe(0);
  },
);

it('fails closed when receipt storage is unavailable', async () => {
  const { memory } = await createMemory(env, 'alice', imported);
  await replaceMemoryShares(env, 'alice', memory.id, {
    assistantAccess: true, connectionIds: [connectionId], revision: memory.revision,
  });
  db.exec(`CREATE TRIGGER fail_receipt BEFORE INSERT ON memory_read_receipts BEGIN
    SELECT RAISE(ABORT, 'synthetic unavailable receipt storage'); END;`);
  const app = testApp();
  const shared = await http(app, 'bob', '/connections/' + connectionId + '/shared-memories/' + memory.id);
  expect(shared.status).toBe(503);
  expect(await shared.json()).toMatchObject({ error: { code: 'service_unavailable' } });
  const own = await executeBrokerTool(env, 'alice', 'get_my_memories', { memoryId: memory.id });
  expect(own.isError).toBe(true);
  expect(JSON.stringify(own)).not.toContain(memory.text);
  expect(receiptCount(memory.id)).toBe(0);
});

it('keeps a per-note bound under concurrent reads and removes history on age, note, and account deletion', async () => {
  const app = testApp();
  const { memory } = await createMemory(env, 'alice', imported);
  const { memory: separate } = await createMemory(env, 'alice', { ...imported, title: 'Separate note' });
  const url = '/connections/' + connectionId + '/shared-memories/';
  for (const item of [memory, separate]) {
    await replaceMemoryShares(env, 'alice', item.id, {
      assistantAccess: true, connectionIds: [connectionId], revision: item.revision,
    });
  }
  const results = await Promise.all(Array.from({ length: 110 }, () =>
    executeBrokerTool(env, 'alice', 'get_my_memories', { memoryId: memory.id })));
  expect(results.every(result => !result.isError)).toBe(true);
  expect(receiptCount(memory.id)).toBe(100);
  expect(db.prepare('SELECT min(sequence) AS sequence FROM memory_read_receipts').get()?.sequence).toBe(11);

  expect((await http(app, 'bob', url + separate.id)).status).toBe(200);
  expect(receiptCount(separate.id)).toBe(1);
  db.prepare('UPDATE memory_read_receipts SET returned_at_ms=1 WHERE sequence=11').run();
  const history = await (await http(app, 'alice', accessHistory(memory.id))).json<{ receipts: unknown[] }>();
  expect(history.receipts).toHaveLength(99);
  await expireMemoryReadReceipts(env);
  expect(receiptCount(memory.id)).toBe(99);
  expect(receiptCount(separate.id)).toBe(1);
  db.prepare("DELETE FROM auth_user WHERE id='bob'").run();
  expect(receiptCount(separate.id)).toBe(0);
  expect(receiptCount(memory.id)).toBe(99);
  await deleteMemory(env, 'alice', memory.id);
  expect(receiptCount(memory.id)).toBe(0);
  expect((await http(app, 'alice', accessHistory(memory.id))).status).toBe(404);
  expect((await executeBrokerTool(env, 'alice', 'get_my_memories', { memoryId: separate.id })).isError).toBeUndefined();
  expect(receiptCount(separate.id)).toBe(1);
  await deleteBrokerAccount(env, 'alice');
  expect(receiptCount(separate.id)).toBe(0);
});

const outbound = (connection: string, scope: 'connection' | 'exchange') =>
  '/connections/' + connection + '/outgoing-memories/' + scope;

it('previews only each owner’s currently granted wording and never records a peer read', async () => {
  const app = testApp();
  const aliceNote = (await createMemory(env, 'alice', imported)).memory;
  const bobNote = (await createMemory(env, 'bob', { ...imported, title: 'Bob note', text: 'Bob wording.' })).memory;
  const privateNote = (await createMemory(env, 'alice', { ...imported, title: 'Prepared only' })).memory;
  const unrelated = await connect('alice', 'casey');
  const scopedExchange = await exchange('same-note-independent-scopes');
  const stillAttached = await attachNote(app, exchangePath(scopedExchange), aliceNote);
  for (const [actor, note] of [['alice', aliceNote], ['bob', bobNote]] as const) {
    await replaceMemoryShares(env, actor, note.id, {
      assistantAccess: true, connectionIds: actor === 'alice' ? [connectionId, unrelated] : [connectionId], revision: note.revision,
    });
  }

  const path = outbound(connectionId, 'connection');
  expect((await http(app, '', path)).status).toBe(401);
  expect((await http(app, 'casey', path)).status).toBe(404);
  expect((await http(app, 'bob', path + '/' + aliceNote.id)).status).toBe(404);
  expect((await http(app, 'alice', path + '/' + bobNote.id)).status).toBe(404);
  expect((await http(app, 'alice', path + '/' + privateNote.id)).status).toBe(404);
  const [aliceList, bobList] = await Promise.all([
    http(app, 'alice', path + '?owner=bob'), http(app, 'bob', path),
  ]);
  expect(aliceList.headers.get('Cache-Control')).toBe('no-store');
  const pending = await aliceList.json<Awaited<ReturnType<typeof listOutgoingMemoryDisclosures>>>();
  expect(pending).toEqual({ disclosures: [{
    id: aliceNote.id, title: aliceNote.title, conversationId: null, expiresAt: aliceNote.expiresAt,
  }], next: null, checkedAt: expect.any(String) });
  expect(await bobList.json()).toMatchObject({ disclosures: [{ id: bobNote.id, title: bobNote.title }] });
  expect(JSON.stringify(pending)).not.toContain(aliceNote.text);
  expect((await http(app, 'alice', path + '/' + aliceNote.id, 'HEAD')).status).toBe(405);
  const preview = await (await http(app, 'alice', path + '/' + aliceNote.id)).json<Awaited<ReturnType<typeof getOutgoingMemoryDisclosure>>>();
  expect(preview).toEqual({
    disclosure: { ...pending.disclosures[0], text: aliceNote.text }, checkedAt: expect.any(String),
  });
  expect(JSON.stringify(preview)).not.toContain(imported.source.label);
  expect(receiptCount(aliceNote.id)).toBe(0);
  expect(receiptCount(bobNote.id)).toBe(0);
  const read = await executeBrokerTool(env, 'bob', 'get_shared_memories', { connectionId, memoryId: aliceNote.id });
  expect(read.structuredContent).toMatchObject({ memory: { text: preview.disclosure.text } });
  expect(receiptCount(aliceNote.id)).toBe(1);

  const revised = await getMemory(env, 'alice', aliceNote.id);
  expect((await http(app, 'bob', path + '/' + aliceNote.id, 'DELETE')).status).toBe(404);
  expect((await http(app, 'alice', path + '/' + aliceNote.id, 'DELETE')).status).toBe(200);
  expect((await http(app, 'alice', path + '/' + aliceNote.id, 'DELETE')).status).toBe(200);
  expect((await getMemory(env, 'alice', aliceNote.id))).toMatchObject({ sharedConnectionIds: [unrelated], assistantAccess: true });
  expect((await http(app, 'alice', '/memories/' + aliceNote.id + '/shares', 'PUT', {
    revision: revised.revision, connectionIds: [connectionId, unrelated], assistantAccess: true,
  })).status).toBe(409);
  expect((await http(app, 'bob', '/connections/' + connectionId + '/shared-memories/' + aliceNote.id)).status).toBe(404);
  expect((await http(app, 'alice', path + '/' + aliceNote.id)).status).toBe(404);
  expect((await http(app, 'bob', path + '/' + bobNote.id)).status).toBe(200);
  expect(await (await http(app, 'alice', outbound(connectionId, 'exchange') + '/' + stillAttached)).json())
    .toMatchObject({ disclosure: { text: aliceNote.text } });
  expect(receiptCount(aliceNote.id)).toBe(1);
});

it('scopes confirmed outgoing attachments to one conversation and uses the effective access deadline', async () => {
  const app = testApp();
  const conversationId = await exchange('preview-attachment');
  const separateId = await connect('alice', 'casey');
  const separateConversation = (await sendRequest(env, 'alice', {
    agentId: (await getProfile(env, 'casey'))!.agentId, topic: 'hobbies', idempotencyKey: 'other-preview-connection',
  })).conversationId;
  const { memory } = await createMemory(env, 'alice', imported);
  const { memory: bobNote } = await createMemory(env, 'bob', { ...imported, title: 'Bob attached', text: 'Bob’s own attached wording.' });
  await http(app, 'alice', '/memories/' + memory.id);
  const path = outbound(connectionId, 'exchange');
  expect(await (await http(app, 'alice', path)).json()).toMatchObject({ disclosures: [] });

  const attachment = await attachNote(app, exchangePath(conversationId), memory, 'alice-prepared-exchange');
  await attachNote(app, exchangePath(separateConversation), memory, 'separate-exchange-receipt');
  const bobAttached = await (await http(app, 'bob', exchangePath(conversationId), 'POST',
    attachInput(bobNote, 'bob-prepared-attachment'))).json<{ attachmentId: string }>();
  const deadline = Math.floor(Date.now() / 1_000) + 540;
  db.prepare('UPDATE conversations SET expires_at=? WHERE id=?').run(deadline, conversationId);
  const aliceList = await (await http(app, 'alice', path)).json();
  expect(aliceList).toMatchObject({ disclosures: [{
    id: attachment, title: memory.title, conversationId, expiresAt: new Date(deadline * 1_000).toISOString(),
  }] });
  expect(JSON.stringify(aliceList)).not.toContain(memory.text);
  expect(await (await http(app, 'bob', path)).json()).toMatchObject({ disclosures: [{ id: bobAttached.attachmentId }] });
  expect((await http(app, 'alice', path + '/' + bobAttached.attachmentId)).status).toBe(404);
  expect((await http(app, 'alice', outbound(separateId, 'exchange') + '/' + attachment)).status).toBe(404);
  const preview = await (await http(app, 'alice', path + '/' + attachment)).json<Awaited<ReturnType<typeof getOutgoingMemoryDisclosure>>>();
  expect(preview.disclosure.text).toBe(memory.text);
  expect(receiptCount(memory.id)).toBe(0);
  expect((await executeBrokerTool(env, 'bob', 'get_exchange_memories', { conversationId, attachmentId: attachment })).structuredContent)
    .toMatchObject({ attachment: { text: preview.disclosure.text } });
  expect(receiptCount(memory.id)).toBe(1);

  // A released response keeps its attachments until the shorter retention limit.
  db.prepare("UPDATE conversations SET state='responded',expires_at=unixepoch()-1,retention_at=? WHERE id=?")
    .run(deadline + 3600, conversationId);
  db.prepare('UPDATE memories SET retention_at=? WHERE id=?').run(deadline + 2000, memory.id);
  expect(await (await http(app, 'alice', path + '/' + attachment)).json()).toMatchObject({
    disclosure: { expiresAt: new Date((deadline + 2000) * 1_000).toISOString() },
  });
  expect((await http(app, 'alice', exchangePath(conversationId) + '/' + attachment, 'DELETE')).status).toBe(200);
  expect((await http(app, 'alice', path + '/' + attachment)).status).toBe(404);
  expect((await http(app, 'bob', exchangePath(conversationId) + '/' + attachment)).status).toBe(404);
  expect(await (await http(app, 'alice', outbound(separateId, 'exchange'))).json()).toMatchObject({ disclosures: [{ title: memory.title }] });
});

it('excludes expired shares, fences revoked connections, and validates the owner browser session', async () => {
  const app = testApp();
  const { memory } = await createMemory(env, 'alice', imported);
  const conversationId = await exchange('preview-expiry');
  const attachmentId = await attachNote(app, exchangePath(conversationId), memory);
  const share = outbound(connectionId, 'connection');
  const attached = outbound(connectionId, 'exchange');
  await replaceMemoryShares(env, 'alice', memory.id, {
    assistantAccess: false, connectionIds: [connectionId], revision: memory.revision,
  });
  const browserId = crypto.randomUUID();
  db.prepare('INSERT INTO auth_session (id,user_id,token_hash,expires_at) VALUES (?,?,?,unixepoch()+30)')
    .run(browserId, 'alice', 'preview-browser-session');
  const headers = { 'X-Test-User': 'alice', 'X-Test-Session': browserId };
  expect((await app.request('/api' + share + '/' + memory.id, { headers }, env)).status).toBe(200);
  expect((await app.request('/api' + share, { headers: { ...headers, 'X-Test-User': 'bob' } }, env)).status).toBe(404);
  db.prepare('DELETE FROM auth_session WHERE id=?').run(browserId);
  expect((await app.request('/api' + share + '/' + memory.id, { headers }, env)).status).toBe(404);
  expect((await app.request('/api' + share + '/' + memory.id, { headers, method: 'DELETE' }, env)).status).toBe(404);
  db.prepare('UPDATE conversations SET expires_at=unixepoch() WHERE id=?').run(conversationId);
  expect(await (await http(app, 'alice', attached)).json()).toMatchObject({ disclosures: [] });
  expect((await http(app, 'alice', attached + '/' + attachmentId)).status).toBe(404);
  expect((await http(app, 'alice', share + '/' + memory.id)).status).toBe(200);
  db.prepare('UPDATE memories SET retention_at=unixepoch() WHERE id=?').run(memory.id);
  expect(await (await http(app, 'alice', share)).json()).toMatchObject({ disclosures: [] });
  expect((await http(app, 'alice', share + '/' + memory.id)).status).toBe(404);
  await revokeConnection(env, 'bob', connectionId);
  expect((await http(app, 'alice', share)).status).toBe(404);
  expect((await http(app, 'bob', attached)).status).toBe(404);
});

it('keeps keyset pagination stable when a share from an earlier page is revoked', async () => {
  const app = testApp();
  const path = outbound(connectionId, 'connection');
  const notes: string[] = [];
  for (let index = 0; index < 24; index++) {
    const { memory } = await createMemory(env, 'alice', { ...imported, title: 'Preview item ' + index });
    notes.push(memory.id);
    await replaceMemoryShares(env, 'alice', memory.id, { assistantAccess: false, connectionIds: [connectionId], revision: memory.revision });
  }
  const ids = notes.sort();
  const before = await (await http(app, 'alice', path)).json<{ disclosures: { id: string }[]; next: string }>();
  expect(before.disclosures.map(row => row.id)).toEqual(ids.slice(0, 20));
  expect(before.next).toBe(ids[19]);
  expect((await http(app, 'alice', path + '/' + ids[6], 'DELETE')).status).toBe(200);
  const next = await (await http(app, 'alice', path + '?after=' + before.next)).json<{ disclosures: { id: string }[]; next: string | null }>();
  expect(next.disclosures.map(row => row.id)).toEqual(ids.slice(20));
  expect(next.next).toBeNull();
  expect((await http(app, 'alice', path + '?after=not-a-uuid')).status).toBe(400);
});

it('omits a preview whose exact share was revoked during preparation', async () => {
  const app = testApp();
  const { memory } = await createMemory(env, 'alice', imported);
  await replaceMemoryShares(env, 'alice', memory.id, {
    assistantAccess: false, connectionIds: [connectionId], revision: memory.revision,
  });
  const originalBatch = env.DB.batch.bind(env.DB);
  let checks = 0;
  const afterDecryption = vi.spyOn(env.DB, 'batch').mockImplementation(async (statements) => {
    checks++;
    if (checks === 2) db.prepare('DELETE FROM memory_shares WHERE memory_id=? AND connection_id=?').run(memory.id, connectionId);
    return originalBatch(statements);
  });
  const path = outbound(connectionId, 'connection');
  try {
    const result = await http(app, 'alice', path + '/' + memory.id);
    expect(result.status).toBe(404);
    expect(await result.text()).not.toContain(memory.text);
    expect(receiptCount(memory.id)).toBe(0);
  } finally {
    afterDecryption.mockRestore();
  }
});

it('files new and selected old memories while keeping grants and retry receipts independent of filing', async () => {
  const app = testApp();
  const old = (await createMemory(env, 'alice', imported)).memory;
  const create = async (owner: string, name: string, assistantVisible = false) => {
    const response = await http(app, owner, '/memory-banks', 'POST', { name, assistantVisible });
    expect(response.status).toBe(201);
    return (await response.json<{ id: string }>()).id;
  };
  const garden = await create('alice', 'Garden designs', true);
  const privateBank = await create('alice', 'Family surprises');
  const foreign = await create('bob', 'Music');
  expect(JSON.stringify(db.prepare('SELECT * FROM memory_banks').all())).not.toContain('Garden designs');
  expect(await http(app, 'alice', '/memory-banks/default', 'PUT', { bankId: foreign })).toHaveProperty('status', 404);
  await http(app, 'alice', '/memory-banks/default', 'PUT', { bankId: garden });
  expect((await executeBrokerTool(env, 'alice', 'list_memory_banks', {})).structuredContent)
    .toEqual({ banks: [{ id: garden, name: 'Garden designs', assistantVisible: true, isDefault: true, boardLabel: false }] });
  expect((await createMemory(env, 'alice', { ...imported, title: 'New web note' })).memory.bankId).toBe(garden);
  expect((await createMemory(env, 'alice', { ...imported, title: 'Unfiled', bankId: null })).memory.bankId).toBeNull();
  expect((await createMemory(env, 'alice', imported)).memory.bankId).toBeNull();
  const args = { title: 'Plant list', text: 'Save two rows for herbs.', idempotencyKey: 'chosen-capture' };
  const first = await executeBrokerTool(env, 'alice', 'save_memory', args);
  const id = first.structuredContent?.id as string;
  expect(first.structuredContent).toEqual({ id: expect.any(String), deduplicated: false });
  expect(await getMemory(env, 'alice', id)).toMatchObject({ bankId: garden, assistantAccess: false, sharedConnectionIds: [], pinned: false });
  expect((await executeBrokerTool(env, 'alice', 'get_my_memories', { bankId: garden })).structuredContent).toEqual({ memories: [] });
  await http(app, 'alice', '/memory-banks/default', 'PUT', { bankId: privateBank });
  expect((await executeBrokerTool(env, 'alice', 'save_memory', args)).structuredContent).toEqual({ id, deduplicated: true });
  expect((await getMemory(env, 'alice', id)).bankId).toBe(garden);
  expect(await executeBrokerTool(env, 'alice', 'save_memory', { ...args, bankId: null })).toHaveProperty('isError', true);
  for (const bankId of [privateBank, foreign]) {
    expect(await executeBrokerTool(env, 'alice', 'save_memory', { ...args, bankId, idempotencyKey: 'unavailable-bank' })).toHaveProperty('isError', true);
  }
  const shared = await replaceMemoryShares(env, 'alice', old.id, { assistantAccess: true, connectionIds: [connectionId], revision: old.revision });
  const path = '/memories/' + old.id + '/bank';
  expect(await http(app, 'alice', path, 'PUT', { bankId: garden, revision: shared.revision })).toHaveProperty('status', 200);
  expect(await getMemory(env, 'alice', old.id)).toMatchObject({ bankId: garden, assistantAccess: true, sharedConnectionIds: [connectionId] });
  expect(await http(app, 'alice', path, 'PUT', { bankId: null, revision: shared.revision })).toHaveProperty('status', 409);
  expect((await executeBrokerTool(env, 'alice', 'get_my_memories', { bankId: garden })).structuredContent)
    .toEqual({ memories: [{ id: old.id, title: old.title }] });
  expect(await executeBrokerTool(env, 'alice', 'file_memory', { memoryId: id, bankId: garden })).toHaveProperty('isError', true);
  expect((await executeBrokerTool(env, 'alice', 'file_memory', { memoryId: old.id, bankId: null })).structuredContent).toEqual({ id: old.id });
  expect((await executeBrokerTool(env, 'alice', 'file_memory', { memoryId: old.id, bankId: garden })).structuredContent).toEqual({ id: old.id });
  await http(app, 'alice', '/memory-banks/' + garden + '/visibility', 'PUT', { assistantVisible: false });
  expect((await executeBrokerTool(env, 'alice', 'get_my_memories', { bankId: garden })).structuredContent).toEqual({ memories: [] });
  expect(JSON.stringify(await readSharedMemories(env, 'bob', { connectionId }))).not.toContain(garden);
});

it('intersects bulletin pins with live grants and withdraws pins on content edits', async () => {
  const app = testApp();
  const initial = (await createMemory(env, 'alice', imported)).memory;
  const path = '/memories/' + initial.id + '/pin';
  const board = async (user: string, connection = false) =>
    (await executeBrokerTool(env, user, 'get_memory_board', connection ? { connectionId } : {})).structuredContent;
  expect(await http(app, 'bob', path, 'PUT', { pinned: true, revision: initial.revision })).toHaveProperty('status', 409);
  await http(app, 'alice', path, 'PUT', { pinned: true, revision: initial.revision });
  const pinned = await getMemory(env, 'alice', initial.id);
  expect(pinned.pinned).toBe(true);
  expect(await board('alice')).toEqual({ memories: [] });
  expect(await board('bob', true)).toEqual({ memories: [] });
  const titles = { memories: [{ id: initial.id, title: initial.title }] };
  expect(await (await http(app, 'alice', '/memory-board')).json()).toEqual(titles);
  await replaceMemoryShares(env, 'alice', initial.id, { revision: pinned.revision, assistantAccess: true, connectionIds: [connectionId] });
  expect((await executeBrokerTool(env, 'alice', 'pin_memory', { memoryId: initial.id, pinned: false })).structuredContent).toEqual({ id: initial.id, pinned: false });
  expect(await board('alice')).toEqual({ memories: [] });
  expect((await executeBrokerTool(env, 'alice', 'pin_memory', { memoryId: initial.id, pinned: true })).structuredContent).toEqual({ id: initial.id, pinned: true });
  expect(await board('alice')).toEqual(titles);
  expect(await board('bob', true)).toEqual(titles);
  expect(await board('casey', true)).toMatchObject({ error: { code: 'not_found' } });
  const edited = await updateMemory(env, 'alice', initial.id, { revision: (await getMemory(env, 'alice', initial.id)).revision, title: 'New wording', text: imported.text });
  expect(edited).toMatchObject({ pinned: false, sharedConnectionIds: [], assistantAccess: false });
  expect(await board('bob', true)).toEqual({ memories: [] });
  const reshared = await replaceMemoryShares(env, 'alice', edited.id, { revision: edited.revision, assistantAccess: true, connectionIds: [connectionId] });
  await http(app, 'alice', path, 'PUT', { pinned: true, revision: reshared.revision });
  await revokeConnection(env, 'alice', connectionId);
  expect(await board('bob', true)).toMatchObject({ error: { code: 'not_found' } });
  db.prepare('UPDATE memories SET retention_at=1 WHERE id=?').run(edited.id);
  expect(await board('alice')).toEqual({ memories: [] });
});

it('rechecks the assistant token before bank capture and before returning bank names', async () => {
  await http(testApp(), 'alice', '/memory-banks', 'POST', { name: 'Personal projects', assistantVisible: true });
  const proof = activeAssistant('alice');
  const args = { title: 'New note', text: 'Selected excerpt.', idempotencyKey: 'revoked-capture' };
  atNextPrimaryBatch(() => db.prepare('UPDATE oauth_token_ledger SET revoked_at=unixepoch() WHERE token_hash=?').run(proof.tokenHash));
  expect(await executeBrokerTool(env, 'alice', 'save_memory', args, proof)).toHaveProperty('isError', true);
  expect(await listMemories(env, 'alice')).toEqual([]);
  expect(await executeBrokerTool(env, 'alice', 'list_memory_banks', {}, proof)).toHaveProperty('isError', true);
});

it('lets ChatGPT create banks and choose future destinations without revealing private bank labels on a peer board', async () => {
  const app = testApp();
  const name = 'Design notebook';
  await http(app, 'alice', '/memory-banks', 'POST', { name, assistantVisible: false });
  const args = { name, idempotencyKey: 'new-chat-bank' };
  const bankId = (await executeBrokerTool(env, 'alice', 'create_memory_bank', args)).structuredContent?.id;
  expect(bankId).toEqual(expect.any(String));
  expect((await executeBrokerTool(env, 'alice', 'create_memory_bank', args)).structuredContent).toEqual({ id: bankId });
  expect((await executeBrokerTool(env, 'alice', 'set_default_memory_bank', { bankId })).structuredContent).toEqual({ bankId });
  expect((await executeBrokerTool(env, 'bob', 'set_default_memory_bank', { bankId })).isError).toBe(true);
  const { memory } = await createMemory(env, 'alice', imported);
  expect(memory.bankId).toBe(bankId);
  const released = await replaceMemoryShares(env, 'alice', memory.id, { assistantAccess: false, connectionIds: [connectionId], revision: memory.revision });
  await http(app, 'alice', '/memories/' + memory.id + '/pin', 'PUT', { revision: released.revision, pinned: true });
  const board = async () => (await executeBrokerTool(env, 'bob', 'get_memory_board', { connectionId })).structuredContent;
  const title = { id: memory.id, title: memory.title };
  expect(await board()).toEqual({ memories: [title] });
  const path = '/memory-banks/' + bankId + '/board-label';
  expect(await http(app, 'alice', path, 'PUT', { boardLabel: true })).toHaveProperty('status', 200);
  expect(await board()).toEqual({ memories: [{ ...title, bankName: name }] });
  atNextPrimaryBatch(() => db.prepare('UPDATE memory_banks SET board_label=0 WHERE id=?').run(bankId as string));
  expect(await board()).toEqual({ memories: [title] });
  expect(await http(app, 'alice', '/memory-banks/' + bankId + '/visibility', 'PUT', { assistantVisible: false })).toHaveProperty('status', 200);
  expect((await executeBrokerTool(env, 'alice', 'list_memory_banks', {})).structuredContent).toEqual({ banks: [] });
});

it('files explicitly saved exchange wording under the owner’s named topic rule, without granting access or moving retries', async () => {
  const {createMessageTopic} = await import('./topics');
  const {saveOutgoingDraft,getOutgoingDraft,confirmOutgoingDraft} = await import('./outgoing-messages');
  const {createBank,setDefaultBank,setBankVisibility} = await import('./memory-banks');
  const {setTopicFiling,listTopicFiling} = await import('./topic-memory-banks');
  const topic = await createMessageTopic(env,'alice',connectionId,'Museum visit');
  const alice = {channel:'website' as const,sessionId:activeSession('alice')};
  const bob = {channel:'website' as const,sessionId:activeSession('bob')};
  const proof = activeAssistant('alice');
  const chat = (tool:string,args:object) => executeBrokerTool(env,'alice',tool,args,proof);
  const route = async (bankId:string|null) => chat('set_topic_memory_bank',{connectionId,topicId:topic.id,bankId});
  const bank = async (name:string,owner='alice')=>(await createBank(env,owner,{name,assistantVisible:true})).id;
  const selected=await bank('Visits'), general=await bank('Journal'), bobBank=await bank('Bob’s travel','bob');
  await setDefaultBank(env,'alice',general);
  expect(await route(selected)).toMatchObject({structuredContent:{saved:true}});
  expect(await route(bobBank)).toHaveProperty('isError',true);
  expect(await listTopicFiling(env,'bob',connectionId,bob)).toEqual({routes:[]});
  await expect(setTopicFiling(env,'bob',{connectionId,topicId:topic.id,bankId:bobBank},bob)).rejects.toMatchObject({status:404});
  const recipient=(await getProfile(env,'bob'))!.agentId;
  const draft=await saveOutgoingDraft(env,'alice',{agentId:recipient,topicId:topic.id,text:'See you at the museum!',idempotencyKey:'visit-draft'},alice);
  const {conversationId}=await confirmOutgoingDraft(env,'alice',draft.id,(await getOutgoingDraft(env,'alice',draft.id,alice)).revision,alice);
  expect(await listMemories(env,'alice')).toEqual([]);
  expect(await listTopicFiling(env,'bob',connectionId,bob)).toEqual({routes:[]});
  await setTopicFiling(env,'bob',{connectionId,topicId:topic.id,bankId:bobBank},bob);
  const args={conversationId,title:'Meeting point',text:'I chose the west entrance.',idempotencyKey:'visit-save'};
  const saved=await chat('save_memory',args);
  expect(saved).toMatchObject({structuredContent:{deduplicated:false,id:expect.any(String)}});
  const id=saved.structuredContent!.id as string;
  expect(await getMemory(env,'alice',id)).toMatchObject({bankId:selected,assistantAccess:false,sharedConnectionIds:[],pinned:false});
  expect((await createMemory(env,'bob',{...args,source:{kind:'manual'}})).memory.bankId).toBe(bobBank);
  expect(await route(null)).toMatchObject({structuredContent:{saved:true}});
  expect(await chat('save_memory',args)).toMatchObject({structuredContent:{id,deduplicated:true}});
  expect((await getMemory(env,'alice',id)).bankId).toBe(selected);
  const destination=async (key:string, options:object) => {
    const result=await chat('save_memory',{...args,...options,idempotencyKey:key});
    expect(result.isError).toBeUndefined();
    return (await getMemory(env,'alice',result.structuredContent!.id as string)).bankId;
  };
  expect(await destination('visit-default',{})).toBe(general);
  await route(selected);
  expect(await destination('visit-unfiled',{bankId:null})).toBeNull();
  expect(await destination('visit-explicit',{bankId:general})).toBe(general);
  expect(await destination('visit-topic-only',{conversationId:undefined,topicId:topic.id})).toBe(selected);
  await setBankVisibility(env,'alice',selected,false,alice.sessionId);
  expect((await chat('list_topic_memory_banks',{connectionId})).structuredContent).toEqual({routes:[]});
  expect(await destination('visit-hidden',{})).toBe(general);
  expect(await route(selected)).toHaveProperty('isError',true);
  expect((await chat('save_memory',{...args,conversationId:undefined,topicId:topic.id})).structuredContent).toMatchObject({error:{code:'idempotency_conflict'}});
  const count=db.prepare('SELECT count(*) AS n FROM memories').get();
  await revokeConnection(env,'bob',connectionId);
  expect(await chat('save_memory',{...args,idempotencyKey:'visit-revoked'})).toMatchObject({isError:true,structuredContent:{error:{code:'not_found'}}});
  expect(db.prepare('SELECT count(*) AS n FROM memories').get()).toEqual(count);
  expect(await listTopicFiling(env,'bob',connectionId,bob)).toEqual({routes:[]});
});
