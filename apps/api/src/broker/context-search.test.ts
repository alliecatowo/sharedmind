import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Env } from '../env';
import { sqliteBinding } from '../sqlite-test-binding';
import { deleteBrokerAccount, setProfile } from './account';
import { contextSearchOutput, searchMyMemories, searchProjectEntries } from './context-search';
import { createMemory, replaceMemoryShares, updateMemory } from './memories';
import { addProjectEntry, createProject, editProjectEntry, getProjectHandoff, leaveProject } from './projects';
import { rankDocuments, type SearchDocument } from './search-ranking';

vi.mock('../oauth', () => ({ grantIsLive: vi.fn() }));

let db: DatabaseSync;
let env: Env;
const web = { channel: 'website' as const, sessionId: 'alice-session' };
const oauth = { channel: 'assistant' as const, oauth: { generation: 'active', tokenHash: 'b'.repeat(64) } };

beforeEach(async () => {
  db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  const migrations = new URL('../../migrations/', import.meta.url);
  for (const name of readdirSync(migrations).sort()) {
    if (name.endsWith('.sql')) db.exec(readFileSync(new URL(name, migrations), 'utf8'));
  }
  env = {
    DB: sqliteBinding(db),
    ORIGIN: 'https://sharedmind.example',
    CONTENT_KEY: btoa('k'.repeat(32)),
    QUEUE: { send: vi.fn() },
  } as unknown as Env;
  for (const user of ['alice', 'bob']) {
    db.prepare('INSERT INTO auth_user(id,username) VALUES (?,?)').run(user, user);
    await setProfile(env, user, { handle: user, displayName: user });
    db.prepare(
      'INSERT INTO auth_session(id,user_id,token_hash,expires_at) VALUES (?,?,?,unixepoch()+3600)',
    ).run(user + '-session', user, user);
  }
  db.prepare(
    "INSERT INTO oauth_binding(user_id,generation,expires_at) VALUES ('alice','active',unixepoch()+3600)",
  ).run();
  db.prepare(
    "INSERT INTO oauth_token_ledger VALUES (?,'alice','active','g','c','access',unixepoch()+3600,NULL)",
  ).run(oauth.oauth.tokenHash);
});
afterEach(() => db.close());

function installEncoder(beforeResponse?: () => void) {
  const fetch = vi.fn(async (request: Request) => {
    const { text } = (await request.json()) as { text: string[] };
    beforeResponse?.();
    const data = text.map((wording) => {
      const vector = Array<number>(384).fill(0);
      const index = /garage|park my car/.test(wording) ? 0 : /cello|musical/.test(wording) ? 1 : 2;
      vector[index] = 1;
      return vector;
    });
    return Response.json({ data });
  });
  const requests: string[][] = [];
  env.SEARCH_EMBEDDINGS = {
    getByName: () => ({
      fetch: async (request: Request) => {
        requests.push(((await request.clone().json()) as { text: string[] }).text);
        return fetch(request);
      },
    }),
  } as unknown as DurableObjectNamespace;
  return { requests, fetch };
}

async function memory(user: string, title: string, text: string, enabled: boolean) {
  const { memory } = await createMemory(env, user, {
    title,
    text,
    source: { kind: 'import', label: 'private importer label' },
  });
  return enabled
    ? replaceMemoryShares(
        env,
        user,
        memory.id,
        { revision: memory.revision, connectionIds: [], assistantAccess: true },
        user + '-session',
      )
    : memory;
}

it('ranks a semantic paraphrase from the selected project, reuses the encrypted vectors and invalidates edited entries', async () => {
  const search = installEncoder();
  const { project } = await createProject(
    env,
    'alice',
    { title: 'Production notes', idempotencyKey: 'create-search-test' },
    web,
  );
  const garage = await addProjectEntry(
    env,
    'alice',
    project.id,
    {
      kind: 'decision',
      text: 'Leave the vehicle in the underground garage.',
      idempotencyKey: 'add-search-garage',
    },
    web,
  );
  await addProjectEntry(
    env,
    'alice',
    project.id,
    { kind: 'note', text: 'A cello quartet performs this weekend.', idempotencyKey: 'add-search-cello' },
    web,
  );
  const { project: other } = await createProject(
    env,
    'alice',
    { title: 'Elsewhere', idempotencyKey: 'create-other-project' },
    web,
  );
  await addProjectEntry(
    env,
    'alice',
    other.id,
    { kind: 'note', text: 'unrelated hidden project', idempotencyKey: 'other-project-entry' },
    web,
  );
  await memory('alice', 'Hidden personal note', 'unrelated private memory', true);
  const run = () =>
    searchProjectEntries(env, 'alice', project.id, { query: 'Where should I park my car?' }, oauth);
  const first = contextSearchOutput.parse(await run());
  expect(first).toMatchObject({
    method: 'hybrid',
    searchedCount: 2,
    semanticCount: 2,
    projectRevision: 3,
    results: [
      {
        id: garage.entryId,
        authorHandle: 'alice',
        editorHandle: 'alice',
        kind: 'decision',
        version: 1,
        url: env.ORIGIN + '/projects/?id=' + project.id + '#entry-' + garage.entryId,
      },
    ],
  });
  expect(search.requests[0]).toHaveLength(3);
  expect(JSON.stringify(search.requests)).not.toMatch(/unrelated|private importer/);
  expect(
    db.prepare('SELECT search_vector AS v FROM project_entries WHERE id=?').get(garage.entryId)?.v,
  ).toMatch(/^bge-[\w-]+:v1\./);
  await run();
  expect(search.requests[1]).toHaveLength(1);
  await editProjectEntry(
    env,
    'alice',
    project.id,
    garage.entryId,
    { expectedVersion: 1, text: 'The cello has arrived.', idempotencyKey: 'edit-search-garage' },
    web,
  );
  expect(
    db.prepare('SELECT search_vector AS v FROM project_entries WHERE id=?').get(garage.entryId)?.v,
  ).toBeNull();
  expect((await run()).results).toHaveLength(0);
  expect(search.requests[2]).toHaveLength(2);
  await expect(
    searchProjectEntries(
      env,
      'bob',
      project.id,
      { query: 'garage' },
      { channel: 'website', sessionId: 'bob-session' },
    ),
  ).rejects.toMatchObject({ status: 404 });
  expect(search.requests).toHaveLength(3);
});

it('credits the editor of the current wording and invalidates prior snapshots when contributor identity changes', async () => {
  const { project } = await createProject(env, 'alice', { title: 'Planning', idempotencyKey: 'project-credits' }, web);
  const bob = { channel: 'website' as const, sessionId: 'bob-session' };
  db.prepare("INSERT INTO project_members(id,project_id,user_id,role,state) VALUES (?,?,'bob','editor','active')")
    .run(crypto.randomUUID(), project.id);
  const entry = await addProjectEntry(env, 'alice', project.id,
    { kind: 'decision', text: 'Use the west garage.', idempotencyKey: 'original-decision' }, web);
  await editProjectEntry(env, 'bob', project.id, entry.entryId,
    { text: 'Use the east garage.', expectedVersion: 1, idempotencyKey: 'revised-decision' }, bob);
  await leaveProject(env, 'bob', project.id, bob);
  const search = () => searchProjectEntries(env, 'alice', project.id, { query: 'garage' }, oauth);
  const before = await search();
  expect(before.results).toMatchObject([{ authorHandle: 'alice', editorHandle: 'bob', version: 2, text: 'Use the east garage.' }]);

  // A contributor's profile may outlive their membership. Retention changes do
  // not change public attribution. A name change during inference does.
  await setProfile(env, 'bob', { handle: 'bob', displayName: 'bob', retentionDays: 7 });
  expect((await search()).projectRevision).toBe(before.projectRevision);
  installEncoder(() => db.prepare("UPDATE agents SET handle='robin' WHERE user_id='bob'").run());
  await expect(search()).rejects.toMatchObject({ code: 'search_changed' });
  installEncoder();
  const renamed = await search();
  expect(renamed.projectRevision).toBeGreaterThan(before.projectRevision);
  expect(renamed.results).toMatchObject([{ authorHandle: 'alice', editorHandle: 'robin', version: 2 }]);
  const cursor = { atRevision: renamed.projectRevision, beforeRevision: renamed.projectRevision };
  await deleteBrokerAccount(env, 'bob');
  await expect(getProjectHandoff(env, 'alice', project.id, web, cursor)).rejects.toMatchObject({ code: 'project_changed' });
  const erased = await search();
  expect(erased.results).toMatchObject([{ authorHandle: 'alice', editorHandle: null, version: 2 }]);
  expect(erased.projectRevision).toBeGreaterThan(renamed.projectRevision);
});

it('returns only enabled, unexpired owner notes, records only returned excerpts, and clears cached wording on revoke', async () => {
  const search = installEncoder();
  const first = await memory('alice', 'Parking notes', 'Leave the vehicle in the garage.', true);
  await memory('alice', 'Music', 'The cello is tuned.', true);
  await memory('alice', 'Private', 'disabled memory marker', false);
  const expired = await memory('alice', 'Old note', 'expired memory marker', true);
  db.prepare('UPDATE memories SET retention_at=unixepoch()-1 WHERE id=?').run(expired.id);
  await memory('bob', 'Other owner', 'other memory marker', true);
  const run = () => searchMyMemories(env, 'alice', { query: 'Where should I park my car?' }, oauth);
  const result = contextSearchOutput.parse(await run());
  expect(result).toMatchObject({
    searchedCount: 2,
    method: 'hybrid',
    results: [
      {
        id: first.id,
        title: first.title,
        text: first.text,
        version: first.revision,
        url: env.ORIGIN + '/memories/#memory-' + first.id,
      },
    ],
  });
  expect(JSON.stringify(search.requests)).not.toMatch(/memory marker|importer label/);
  expect(db.prepare('SELECT memory_id,scope FROM memory_read_receipts').all()).toEqual([
    { memory_id: first.id, scope: 'owner_assistant' },
  ]);
  const disabled = await replaceMemoryShares(
    env,
    'alice',
    first.id,
    { revision: first.revision, connectionIds: [], assistantAccess: false },
    web.sessionId,
  );
  expect(db.prepare('SELECT search_vector AS v FROM memories WHERE id=?').get(first.id)?.v).toBeNull();
  expect((await run()).results).toHaveLength(0);
  await updateMemory(env, 'alice', first.id, {
    text: 'Updated wording',
    title: first.title,
    revision: disabled.revision,
  });
  expect((await run()).searchedCount).toBe(1);
  await expect(
    searchMyMemories(env, 'alice', { query: 'garage' }, { channel: 'assistant' }),
  ).rejects.toMatchObject({ status: 401 });
});

it('withholds an in-flight response when an OAuth grant or an individual memory is revoked', async () => {
  const note = await memory('alice', 'Parking', 'garage', true);
  const run = () => searchMyMemories(env, 'alice', { query: 'garage' }, oauth);
  installEncoder(() => db.prepare('UPDATE memories SET assistant_access=0 WHERE id=?').run(note.id));
  await expect(run()).rejects.toMatchObject({ status: 409 });
  expect(db.prepare('SELECT count(*) n FROM memory_read_receipts').get()?.n).toBe(0);
  const { project } = await createProject(
    env,
    'alice',
    { title: 'Production notes', idempotencyKey: 'project-inflight' },
    web,
  );
  await addProjectEntry(
    env,
    'alice',
    project.id,
    { kind: 'decision', text: 'garage', idempotencyKey: 'entry-inflight' },
    web,
  );
  installEncoder(() => db.prepare('UPDATE oauth_token_ledger SET revoked_at=unixepoch()').run());
  await expect(
    searchProjectEntries(env, 'alice', project.id, { query: 'garage' }, oauth),
  ).rejects.toMatchObject({ status: 404 });
  expect(db.prepare('SELECT search_vector FROM project_entries').get()?.search_vector).toBeNull();
});

it('finds late decisions in 8,000-character entries, falls back on model errors, and limits inference per account', async () => {
  const search = installEncoder();
  const tail = 'Leave the vehicle in the underground garage.';
  const long: SearchDocument = {
    id: crypto.randomUUID(),
    title: 'Working canvas',
    url: env.ORIGIN,
    kind: 'note',
    version: 1,
    cacheVersion: '1',
    cached: null,
    authorHandle: 'alice',
    text: '室'.repeat(8000 - tail.length) + tail,
  };
  const run = (query: string) => rankDocuments(env, 'alice', query, 2, [long], async () => {});
  const reply = await run('Where should I park my car?');
  expect(reply.response).toMatchObject({
    method: 'hybrid',
    results: [{ id: long.id, text: expect.stringContaining(tail) }],
  });
  expect(search.requests[0]).toHaveLength(9);
  expect(reply.response.partialSemanticCount).toBe(1);
  let current = reply;
  while (current.response.partialSemanticCount) {
    long.cached = current.updates[0]!.ciphertext;
    current = await run('Where should I park my car?');
  }
  const indexedCharacters = search.requests.flatMap((words) => words.slice(1)).join('').length;
  expect(indexedCharacters).toBe(long.text.length);
  const calls = search.requests.length;
  search.fetch.mockRejectedValueOnce(new Error('offline'));
  expect((await run('garage')).response).toMatchObject({
    method: 'keyword',
    semanticFallback: 'unavailable',
    semanticCount: 0,
    results: [{ id: long.id }],
  });
  env.SEARCH_LIMITER = { limit: vi.fn(async () => ({ success: false })) };
  expect((await run('garage')).response).toMatchObject({ method: 'keyword', semanticFallback: 'rate_limited' });
  expect(search.requests).toHaveLength(calls + 1);
});

it('applies the account search budget before fetching source content or contacting the encoder', async () => {
  const search = installEncoder();
  const limit = vi.fn(async () => ({ success: false }));
  env.SEARCH_QUERY_LIMITER = { limit };
  const read = vi.spyOn(env.DB, 'prepare');
  await expect(searchMyMemories(env, 'alice', { query: 'garage' }, oauth)).rejects.toMatchObject({ status: 429 });
  await expect(searchProjectEntries(env, 'alice', crypto.randomUUID(), { query: 'garage' }, web)).rejects.toMatchObject({ status: 429 });
  expect(limit).toHaveBeenCalledWith({ key: 'alice' });
  expect(read).not.toHaveBeenCalled();
  expect(search.fetch).not.toHaveBeenCalled();
});

it('keeps wording results on a deadline and performs a fresh authorized search only when requested again', async () => {
  const note = await memory('alice', 'Parking', 'Leave your vehicle in the garage.', true);
  const run = () => searchMyMemories(env, 'alice', { query: 'garage' }, oauth);
  const search = installEncoder();
  const controller = new AbortController();
  const deadline = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(controller.signal);
  try {
    search.fetch.mockImplementationOnce(async () => {
      controller.abort();
      throw new Error('Provider error containing private wording');
    });
    const first = contextSearchOutput.parse(await run());
    expect(first).toMatchObject({ method: 'keyword', semanticFallback: 'timed_out', results: [{ id: note.id }] });
    expect(JSON.stringify(first)).not.toContain('Provider error');
    expect(search.fetch).toHaveBeenCalledTimes(1);
    const second = contextSearchOutput.parse(await run());
    expect(second).toMatchObject({ method: 'hybrid', results: [{ id: note.id }] });
    expect(second.semanticFallback).toBeUndefined();
    expect(search.fetch).toHaveBeenCalledTimes(2);
    db.prepare('UPDATE oauth_token_ledger SET revoked_at=unixepoch()').run();
    await expect(run()).rejects.toMatchObject({ status: 404 });
    expect(search.fetch).toHaveBeenCalledTimes(2);
  } finally {
    deadline.mockRestore();
  }
});

it.each([
  [503, 'temporarily_unavailable'], [502, 'temporarily_unavailable'], [504, 'temporarily_unavailable'],
  [429, 'rate_limited'], [400, 'unavailable'],
] as const)('reports HTTP %i fallback using a public reason', async (status, reason) => {
  const note = await memory('alice', 'Music', 'A cello quartet plays at noon.', true);
  const search = installEncoder();
  search.fetch.mockResolvedValueOnce(new Response('service diagnostic', { status }));
  const result = contextSearchOutput.parse(await searchMyMemories(env, 'alice', { query: 'cello' }, oauth));
  expect(result).toMatchObject({ method: 'keyword', semanticFallback: reason, results: [{ id: note.id }] });
  expect(JSON.stringify(result)).not.toContain('service diagnostic');
  expect(search.fetch).toHaveBeenCalledTimes(1);
});

it('omits retry feedback when there is no inference to run', async () => {
  const run = () => searchMyMemories(env, 'alice', { query: 'garage' }, oauth);
  const search = installEncoder();
  expect(await run()).not.toHaveProperty('semanticFallback');
  expect(search.fetch).not.toHaveBeenCalled();
  await memory('alice', 'Parking', 'garage', true);
  delete env.SEARCH_EMBEDDINGS;
  expect(await run()).not.toHaveProperty('semanticFallback');
});
