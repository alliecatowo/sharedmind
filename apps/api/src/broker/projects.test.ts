import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Env } from '../env';
import { sqliteBinding } from '../sqlite-test-binding';
import { acceptInvitation, createInvitation, setProfile } from './account';
import { createBrokerRoutes } from './index';
import {
  addProjectEntry, createProject, editProjectEntry, getProjectHandoff, inviteProjectMember, listProjects,
  projectCanvasOutput, projectHandoffOutput, readProject, respondToProjectInvitation, setProjectMemberRole,
} from './projects';

vi.mock('../oauth', () => ({ grantIsLive: vi.fn() }));

type Web = { Bindings: Env; Variables: { userId: string; sessionId?: string } };
const web = (name: string) => ({ channel: 'website' as const, sessionId: name + '-session' });
const migrations = new URL('../../migrations/', import.meta.url);
let db: DatabaseSync;
let env: Env;
let app: Hono<Web>;
let id: string;
let connectionId: string;
const create = { title: 'Airport transfer', idempotencyKey: 'create-project-test' };
const add = { kind: 'brief' as const, text: 'Meet at the south exit.', idempotencyKey: 'brief-project-test' };
beforeEach(async () => {
  db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  for (const name of readdirSync(migrations).sort()) {
    if (name.endsWith('.sql')) db.exec(readFileSync(new URL(name, migrations), 'utf8'));
  }
  env = { ORIGIN: 'https://sharedmind.example', DB: sqliteBinding(db), CONTENT_KEY: btoa('P'.repeat(32)), QUEUE: { send: vi.fn() } } as unknown as Env;
  for (const name of ['alice', 'bob', 'casey']) {
    db.prepare('INSERT INTO auth_user(id,username) VALUES (?,?)').run(name, name);
    await setProfile(env, name, { handle: name, displayName: name });
    db.prepare('INSERT INTO auth_session(id,user_id,token_hash,expires_at) VALUES (?,?,?,unixepoch()+3600)')
      .run(name + '-session', name, name);
  }
  connectionId = (await acceptInvitation(env, 'bob', (await createInvitation(env, 'alice')).code)).id;
  id = (await createProject(env, 'alice', create, web('alice'))).project.id;
  app = new Hono<Web>();
  app.use('*', async (c, next) => {
    const user = c.req.header('test-user')!;
    c.set('userId', user);
    c.set('sessionId', user + '-session');
    return next();
  });
  app.route('/api', createBrokerRoutes());
});
afterEach(() => { vi.restoreAllMocks(); db.close(); });

const req = (user: string, method: string, path = '', body?: unknown) =>
  app.request('/api/projects' + path, {
    method, headers: { 'test-user': user, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  }, env);
const path = () => '/' + id;
const offer = (role: 'viewer' | 'editor', key = 'project-invite') =>
  inviteProjectMember(env, 'alice', id, { connectionId, role, idempotencyKey: key }, web('alice'));
async function join(role: 'viewer' | 'editor') {
  await offer(role);
  const { invitations } = await listProjects(env, 'bob', web('bob'));
  await respondToProjectInvitation(env, 'bob', id, invitations[0]!.id, 'accept', web('bob'));
  return invitations[0]!.id;
}

it('creates once, protects encrypted project data, attributes edits and validates route inputs', async () => {
  expect((await createProject(env, 'alice', create, web('alice'))).project.id).toBe(id);
  expect((await req('alice', 'POST', '', { ...create, title: 'other' })).status).toBe(409);
  expect((await req('alice', 'POST', path() + '/entries', { ...add, memoryId: crypto.randomUUID() })).status).toBe(400);
  expect((await req('casey', 'GET', path())).status).toBe(404);
  const first = await addProjectEntry(env, 'alice', id, add, web('alice'));
  expect(first.version).toBe(1);
  expect(first.revision).toBe(2);
  expect(await addProjectEntry(env, 'alice', id, add, web('alice'))).toEqual(first);
  expect((await req('alice', 'POST', path() + '/entries', { ...add, text: 'different' })).status).toBe(409);
  expect(Object.values(db.prepare('SELECT * FROM shared_projects').get()!)).not.toContain(create.title);
  expect(Object.values(db.prepare('SELECT * FROM project_entries').get()!)).not.toContain(add.text);
  const membership = await join('viewer');
  expect((await req('bob', 'POST', path() + '/entries', add)).status).toBe(403);
  await setProjectMemberRole(env, 'alice', id, membership, 'editor', web('alice'));
  const edit = { expectedVersion: 1, text: 'West exit.', idempotencyKey: 'revised-brief' };
  const result = await editProjectEntry(env, 'bob', id, first.entryId, edit, web('bob'));
  expect(result.version).toBe(2);
  expect(await editProjectEntry(env, 'bob', id, first.entryId, edit, web('bob'))).toEqual(result);
  expect((await req('bob', 'PATCH', path() + '/entries/' + first.entryId, { ...edit, idempotencyKey: 'different-update' })).status).toBe(409);
  const canvas = projectCanvasOutput.parse(await (await req('alice', 'GET', path())).json());
  expect(canvas.entries[0]).toMatchObject({ text: edit.text, author: { handle: 'alice' }, updatedBy: { handle: 'bob' }, version: 2 });
  const withdrawal = { expectedVersion: 2, idempotencyKey: 'withdraw-entry' };
  const entryPath = path() + '/entries/' + first.entryId;
  expect((await req('bob', 'DELETE', entryPath, withdrawal)).status).toBe(409);
  expect((await req('alice', 'DELETE', entryPath, withdrawal)).status).toBe(200);
  expect((await req('alice', 'DELETE', entryPath, withdrawal)).status).toBe(200);
  expect(await addProjectEntry(env, 'alice', id, add, web('alice'))).toEqual(first);
  expect((await getProjectHandoff(env, 'bob', id, web('bob'))).entries).toEqual([]);
});

it('separates invitation previews from authorized content and does not revive removed or declined invitations on retry', async () => {
  await addProjectEntry(env, 'alice', id, add, web('alice'));
  await offer('viewer');
  const bob = await listProjects(env, 'bob', web('bob'));
  expect(bob.projects).toEqual([]);
  expect(bob.invitations[0]).toMatchObject({ projectId: id, title: create.title, owner: { handle: 'alice' } });
  expect(JSON.stringify(bob)).not.toContain(add.text);
  expect((await req('bob', 'GET', path() + '/handoff')).status).toBe(404);
  const route = path() + '/members/' + bob.invitations[0]!.id;
  expect((await req('casey', 'POST', route + '/respond', { decision: 'accept' })).status).toBe(404);
  expect((await req('bob', 'POST', route + '/respond', { decision: 'decline' })).status).toBe(200);
  await offer('viewer');
  expect((await listProjects(env, 'bob', web('bob'))).invitations).toEqual([]);
  await offer('editor', 'invite-again');
  const again = (await listProjects(env, 'bob', web('bob'))).invitations[0]!;
  expect(again.id).not.toBe(bob.invitations[0]!.id);
  expect((await req('bob', 'POST', route + '/respond', { decision: 'accept' })).status).toBe(404);
  const next = path() + '/members/' + again.id;
  expect((await req('bob', 'POST', next + '/respond', { decision: 'accept' })).status).toBe(200);
  expect((await req('bob', 'PATCH', next, { role: 'viewer' })).status).toBe(404);
  expect((await req('bob', 'DELETE', next)).status).toBe(404);
  expect((await req('bob', 'POST', path() + '/leave')).status).toBe(200);
  expect((await req('bob', 'GET', path())).status).toBe(404);
});

it('invalidates a pending detail read on connection revocation and requires a fresh invitation after reconnect', async () => {
  await join('editor');
  await addProjectEntry(env, 'alice', id, add, web('alice'));
  const original = env.DB.batch.bind(env.DB);
  vi.spyOn(env.DB, 'batch').mockImplementationOnce(async statements => {
    const result = await original(statements);
    db.prepare("UPDATE connections SET state='revoked' WHERE id=?").run(connectionId);
    return result as never;
  });
  await expect(readProject(env, 'bob', id, web('bob'))).rejects.toMatchObject({ status: 404 });
  const fresh = (await acceptInvitation(env, 'bob', (await createInvitation(env, 'alice')).code)).id;
  expect(fresh).not.toBe(connectionId);
  expect(await listProjects(env, 'bob', web('bob'))).toEqual({ projects: [], invitations: [] });
  expect((await req('bob', 'POST', path() + '/entries', add)).status).toBe(404);
});

it('uses current session and token proofs inside writes and released reads', async () => {
  const member = await join('editor');
  const oauth = { generation: 'current', tokenHash: 'b'.repeat(64) };
  db.prepare("INSERT INTO oauth_binding(user_id,generation,expires_at) VALUES ('bob','current',unixepoch()+100)").run();
  db.prepare("INSERT INTO oauth_token_ledger VALUES (?,'bob','current','grant','client','access',unixepoch()+100,NULL)").run(oauth.tokenHash);
  const access = { channel: 'assistant' as const, oauth };
  const written = await addProjectEntry(env, 'bob', id, add, access);
  const returned = await getProjectHandoff(env, 'bob', id, access);
  expect(returned.entries[0]).toMatchObject({ id: written.entryId, authoringChannel: 'assistant', updatedVia: 'assistant' });
  const original = env.DB.batch.bind(env.DB);
  vi.spyOn(env.DB, 'batch').mockImplementationOnce(async statements => {
    db.prepare("UPDATE project_members SET role='viewer' WHERE id=?").run(member);
    return original(statements) as never;
  });
  await expect(editProjectEntry(env, 'bob', id, written.entryId, { text: 'No longer allowed', expectedVersion: 1, idempotencyKey: 'late-edit' }, access))
    .rejects.toMatchObject({ status: 403 });
  vi.spyOn(env.DB, 'batch').mockImplementationOnce(async statements => {
    const result = await original(statements);
    db.prepare('UPDATE oauth_token_ledger SET revoked_at=unixepoch()').run();
    return result as never;
  });
  await expect(getProjectHandoff(env, 'bob', id, access)).rejects.toMatchObject({ status: 404 });
  await expect(addProjectEntry(env, 'bob', id, add, access)).rejects.toMatchObject({ status: 404 });
  db.prepare("DELETE FROM auth_session WHERE user_id='alice'").run();
  expect((await req('alice', 'GET', path())).status).toBe(404);
  expect((await req('alice', 'POST', path() + '/entries', add)).status).toBe(404);
});

it('paginates the handoff at an exact revision and removes content on owner deletion', async () => {
  for (let n = 0; n < 13; n++) {
    await addProjectEntry(env, 'alice', id, { ...add, idempotencyKey: 'many-entries-' + n, text: String(n) }, web('alice'));
  }
  const first = projectHandoffOutput.parse(await (await req('alice', 'GET', path() + '/handoff')).json());
  expect(first.entries).toHaveLength(12);
  expect(first.omittedCount).toBe(1);
  const page = path() + '/handoff?beforeRevision=' + first.nextCursor!.beforeRevision + '&atRevision=' + first.revision;
  const next = projectHandoffOutput.parse(await (await req('alice', 'GET', page)).json());
  expect((await req('alice', 'GET', path() + '/handoff?beforeRevision=2')).status).toBe(400);
  expect(next.entries.map(e => e.text)).toEqual(['0']);
  expect(next.nextCursor).toBeNull();
  const [a, b] = await Promise.allSettled(['second', 'third'].map(text =>
    editProjectEntry(env, 'alice', id, first.entries[0]!.id, { expectedVersion: 1, text, idempotencyKey: 'concurrent-' + text }, web('alice'))));
  expect([a.status, b.status].sort()).toEqual(['fulfilled', 'rejected']);
  expect((await req('alice', 'GET', page)).status).toBe(409);
  expect((await req('alice', 'DELETE', path(), { expectedRevision: first.revision })).status).toBe(409);
  const canvas = await readProject(env, 'alice', id, web('alice'));
  expect((await req('alice', 'DELETE', path(), { expectedRevision: canvas.project.revision })).status).toBe(200);
  expect((await req('alice', 'GET', path())).status).toBe(404);
  expect((await req('alice', 'POST', '', create)).status).toBe(404);
  expect(db.prepare('SELECT COUNT(*) AS n FROM project_entries').get()!.n).toBe(0);
  expect(db.prepare('SELECT COUNT(*) AS n FROM project_operations').get()!.n).toBe(0);
  expect(db.prepare('SELECT title_ciphertext FROM shared_projects').get()!.title_ciphertext).toBeNull();
});

it('issues isolated read-only credentials, fences membership and rejects cross-project use', async () => {
  const { projectMcp } = await import('../project-readers');
  await join('viewer');
  await addProjectEntry(env,'alice',id,add,web('alice'));
  const readers = path()+'/readers';
  const issue = (user:string) => req(user,'POST',readers,{client:'codex',days:1});
  expect((await issue('casey')).status).toBe(409);
  const issued = await issue('bob');
  expect(issued.status).toBe(201);
  const {secret,id:readerId} = await issued.json() as {secret:string;id:string};
  const owner = await req('alice','GET',readers);
  const listed = await owner.text();
  expect(listed).toContain(readerId);
  expect(listed).not.toContain(secret);
  expect((await issue('bob')).status).toBe(409);
  const stored = db.prepare('SELECT token_hash FROM project_readers WHERE id=?').get(readerId);
  expect(stored?.token_hash).toHaveLength(64);
  expect(stored?.token_hash).not.toBe(secret);
  async function rpc(bearer:string, method:string, params:object) {
    return projectMcp(new Request(env.ORIGIN+'/project-mcp',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream',Authorization:'Bearer '+bearer},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})}),env);
  }
  const tools = await (await rpc(secret,'tools/list',{})).json() as {result:{tools:{name:string}[]}};
  expect(tools.result.tools.map(t=>t.name)).toEqual(['get_project_context']);
  const read = {name:'get_project_context',arguments:{}};
  const result = await (await rpc(secret,'tools/call',read)).json() as {result:{structuredContent:{projectId:string;role:string;entries:{text:string}[]}}};
  expect(result.result.structuredContent).toMatchObject({projectId:id,role:'viewer',entries:[{text:add.text}]});
  expect(await (await req('alice','GET',readers)).json()).toMatchObject({readers:[{id:readerId,lastReadRevision:expect.any(Number),lastReadAt:expect.any(String)}]});
  expect(await (await rpc(secret,'tools/call',{name:'get_my_memories',arguments:{}})).text()).toContain('Unknown project reader tool');
  const other = await createProject(env,'alice',{title:'Another private space',idempotencyKey:'other-project-space'},web('alice'));
  expect(await (await rpc(secret,'tools/call',{name:'get_project_context',arguments:{projectId:other.project.id}})).text()).toContain('Supply only the cursor');
  expect((await req('casey','DELETE',readers+'/'+readerId)).status).toBe(404);
  expect((await req('alice','DELETE',readers+'/'+readerId)).status).toBe(200);
  expect((await rpc(secret,'tools/list',{})).status).toBe(401);
  const renewed = await (await issue('bob')).json() as {secret:string};
  db.prepare("UPDATE connections SET state='revoked' WHERE id=?").run(connectionId);
  expect((await rpc(renewed.secret,'tools/call',read)).status).toBe(401);
});

it('publishes only an exact reviewed private excerpt with live source and destination access', async () => {
  const { createMemory, getMemory, replaceMemoryShares, updateMemory, deleteMemory } = await import('./memories');
  const original = 'Private opening sentence.\n  Exact shared line.\nPrivate closing detail.';
  const { memory } = await createMemory(env, 'alice', {
    title: 'Private title', text: original, source: { kind: 'import', label: 'Private source label' },
  });
  // A connection grant on the note cannot authorize that reader to publish it.
  const released = await replaceMemoryShares(env, 'alice', memory.id, {
    revision: memory.revision, connectionIds: [connectionId], assistantAccess: false,
  }, web('alice').sessionId);
  const member = await join('editor');
  const route = path() + '/from-memory';
  const input = { memoryId: memory.id, memoryRevision: released.revision, kind: 'note',
    text: '  Exact shared line.\n', idempotencyKey: 'copy-reviewed-words' };
  expect((await req('bob', 'POST', route, input)).status).toBe(409);
  expect((await req('casey', 'POST', route, input)).status).toBe(404);
  expect((await req('alice', 'POST', route, { ...input, text: 'invented words' })).status).toBe(409);
  expect((await req('alice', 'POST', route, { ...input, memoryRevision: memory.revision })).status).toBe(409);
  expect((await readProject(env, 'alice', id, web('alice'))).entries).toHaveLength(0);
  const response = await req('alice', 'POST', route, input);
  expect(response.status).toBe(201);
  const receipt = await response.json();
  expect(await (await req('alice', 'POST', route, input)).json()).toEqual(receipt);
  expect(await getMemory(env, 'alice', memory.id)).toEqual(released);
  const handoff = await getProjectHandoff(env, 'bob', id, web('bob'));
  expect(handoff.entries.map(e => e.text)).toEqual([input.text]);
  for (const secret of [memory.id, released.revision, memory.title, 'Private closing detail', 'Private source label']) {
    expect(JSON.stringify(handoff)).not.toContain(secret);
  }

  const changed = await updateMemory(env, 'alice', memory.id, { title: 'Private title', text: 'Updated private wording.', revision: released.revision });
  expect((await req('alice', 'POST', route, { ...input, idempotencyKey: 'new-copy-after-edit' })).status).toBe(409);
  const originalBatch = env.DB.batch.bind(env.DB);
  vi.spyOn(env.DB, 'batch').mockImplementationOnce(async statements => {
    db.prepare('UPDATE memories SET revision=? WHERE id=?').run(crypto.randomUUID(), memory.id);
    return originalBatch(statements) as never;
  });
  expect((await req('alice', 'POST', route, {
    ...input, text: changed.text, memoryRevision: changed.revision, idempotencyKey: 'change-during-copy',
  })).status).toBe(409);
  await deleteMemory(env, 'alice', memory.id);
  expect(await (await req('alice', 'POST', route, input)).json()).toEqual(receipt);
  expect((await getProjectHandoff(env, 'bob', id, web('bob'))).entries.map(e => e.text)).toEqual([input.text]);

  const personal = await createMemory(env, 'bob', { title: 'Own note', text: 'Own words', source: { kind: 'manual' } });
  await setProjectMemberRole(env, 'alice', id, member, 'viewer', web('alice'));
  expect((await req('bob', 'POST', route, { ...input, memoryId: personal.memory.id, memoryRevision: personal.memory.revision,
    text: personal.memory.text, idempotencyKey: 'viewer-publish-own' })).status).toBe(403);
});
