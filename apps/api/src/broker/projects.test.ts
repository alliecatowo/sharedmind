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
  prepareProjectEdit, projectCanvasOutput, projectHandoffOutput, readProject, respondToProjectInvitation, setProjectMemberRole,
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
  const myInvite = path() + '/my-invitation';
  expect(await (await req('bob', 'GET', myInvite)).json()).toEqual({ invitation: bob.invitations[0] });
  expect(await (await req('casey', 'GET', myInvite)).json()).toEqual({ invitation: null });
  expect(await (await req('bob', 'GET', '/' + crypto.randomUUID() + '/my-invitation')).json()).toEqual({ invitation: null });
  const route = path() + '/members/' + bob.invitations[0]!.id;
  expect((await req('casey', 'POST', route + '/respond', { decision: 'accept' })).status).toBe(404);
  expect((await req('bob', 'POST', route + '/respond', { decision: 'decline' })).status).toBe(200);
  expect(await (await req('bob', 'GET', myInvite)).json()).toEqual({ invitation: null });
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

it('rechecks the reviewed source and credential before releasing a comparison or committing an edit', async () => {
  const first = await addProjectEntry(env, 'alice', id, add, web('alice'));
  const member = await join('editor');
  const oauth = { generation: 'current', tokenHash: 'b'.repeat(64) };
  db.prepare("INSERT INTO oauth_binding(user_id,generation,expires_at) VALUES ('bob','current',unixepoch()+300)").run();
  db.prepare("INSERT INTO oauth_token_ledger VALUES (?,'bob','current','grant','client','access',unixepoch()+300,NULL)").run(oauth.tokenHash);
  const access = { channel: 'assistant' as const, oauth };
  const next = { expectedVersion: 1, text: 'Use the east exit.', idempotencyKey: 'compare-before-change' };
  await expect(prepareProjectEdit(env, 'bob', id, first.entryId, 1, access, async ({ entry }) => {
    await editProjectEntry(env, 'alice', id, first.entryId, next, web('alice'));
    return entry.text;
  })).rejects.toMatchObject({ status: 409 });
  const current = { ...next, expectedVersion: 2, text: 'Use the updated exit.', idempotencyKey: 'commit-reviewed-change' };
  const now = Math.floor(Date.now() / 1000);
  await expect(editProjectEntry(env, 'bob', id, first.entryId, current, access, {
    memberId: member, writeGeneration: 1, expiresAt: now - 1,
  })).rejects.toMatchObject({ status: 404 });
  const fresh = { memberId: member, writeGeneration: 1, expiresAt: now + 120 };
  const applied = await editProjectEntry(env, 'bob', id, first.entryId, current, access, fresh);
  expect(applied.version).toBe(3);
  await setProjectMemberRole(env, 'alice', id, member, 'viewer', web('alice'));
  await setProjectMemberRole(env, 'alice', id, member, 'editor', web('alice'));
  await expect(editProjectEntry(env, 'bob', id, first.entryId, current, access, fresh)).rejects.toMatchObject({ status: 404 });
  await expect(prepareProjectEdit(env, 'bob', id, first.entryId, 3, access, async ({ entry }) => {
    db.prepare('UPDATE oauth_token_ledger SET revoked_at=unixepoch() WHERE token_hash=?').run(oauth.tokenHash);
    return entry.text;
  })).rejects.toMatchObject({ status: 404 });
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
  for (const entry of [...first.entries, ...next.entries]) {
    expect(entry.url).toBe(env.ORIGIN + '/projects/?id=' + id + '#entry-' + entry.id);
  }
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
  const entry = await addProjectEntry(env,'alice',id,add,web('alice'));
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
  expect(tools.result.tools.map(t=>t.name)).toEqual(['get_project_context', 'search_project_entries', 'get_project_changes']);
  const catchUp = {name:'get_project_changes',arguments:{afterRevision:1}};
  expect(await (await rpc(secret,'tools/call',catchUp)).text()).toContain('historyStartsAt');
  expect(await (await rpc(secret,'tools/call',{...catchUp,arguments:{afterRevision:1,projectId:id}})).text()).toContain('Supply the previous revision');
  const read = {name:'get_project_context',arguments:{}};
  const result = await (await rpc(secret,'tools/call',read)).json() as {result:{structuredContent:{projectId:string;role:string;entries:{text:string}[]}}};
  const originalUrl = env.ORIGIN + '/projects/?id=' + id + '#entry-' + entry.entryId;
  expect(result.result.structuredContent).toMatchObject({ projectId: id, role: 'viewer', entries: [{ text: add.text, url: originalUrl }] });
  for (let n = 0; n < 12; n++) {
    await addProjectEntry(env, 'alice', id, { ...add, text: 'Archive record ' + n, idempotencyKey: 'reader-page-' + n }, web('alice'));
  }
  const current = await (await rpc(secret, 'tools/call', read)).json() as { result: { structuredContent: unknown } };
  const page = projectHandoffOutput.parse(current.result.structuredContent);
  expect(page.entries).toHaveLength(12);
  expect(page.nextCursor).not.toBeNull();
  for (const item of page.entries) expect(item.url).toBe(env.ORIGIN + '/projects/?id=' + id + '#entry-' + item.id);
  const older = await (await rpc(secret, 'tools/call', { ...read, arguments: { cursor: page.nextCursor } })).json();
  expect(older).toMatchObject({ result: { structuredContent: { entries: [{ id: entry.entryId, url: originalUrl }], nextCursor: null } } });
  expect(await (await req('alice','GET',readers)).json()).toMatchObject({readers:[{id:readerId,lastReadRevision:expect.any(Number),lastReadAt:expect.any(String)}]});
  expect(await (await rpc(secret,'tools/call',{name:'get_my_memories',arguments:{}})).text()).toContain('Unknown project reader tool');
  const search = {name:'search_project_entries',arguments:{query:'south exit'}};
  const found = await (await rpc(secret,'tools/call',search)).json();
  expect(found).toMatchObject({result:{structuredContent:{results:[{text:add.text,authorHandle:'alice',url:originalUrl}],method:'keyword'}}});
  expect(await (await rpc(secret,'tools/call',{name:'search_my_memories',arguments:{query:'private'}})).text()).toContain('Unknown project reader tool');
  expect(await (await rpc(secret,'tools/call',{...search,arguments:{query:'search',projectId:id}})).text()).toContain('Supply a search query');
  expect(await (await rpc(secret,'tools/call',{...search,arguments:{query:'search',limit:10}})).text()).toContain('Omit limit for the default of 5 results, or choose an integer from 1 to 8.');
  const other = await createProject(env,'alice',{title:'Another private space',idempotencyKey:'other-project-space'},web('alice'));
  expect(await (await rpc(secret,'tools/call',{name:'get_project_context',arguments:{projectId:other.project.id}})).text()).toContain('Supply only the cursor');
  expect((await req('casey','DELETE',readers+'/'+readerId)).status).toBe(404);
  expect((await req('alice','DELETE',readers+'/'+readerId)).status).toBe(200);
  expect((await rpc(secret,'tools/list',{})).status).toBe(401);
  const renewed = await (await issue('bob')).json() as {secret:string};
  db.prepare("UPDATE connections SET state='revoked' WHERE id=?").run(connectionId);
  expect((await rpc(renewed.secret,'tools/call',read)).status).toBe(401);
});

it('compares live reader revisions within the requesting member’s visibility', async () => {
  await join('viewer');
  const endpoint = path() + '/readers';
  const now = await req('alice', 'GET', endpoint);
  const empty = await now.json() as { projectRevision: number };
  expect(empty).toMatchObject({ projectId: id, visibility: 'all', checkedAt: expect.any(String), readers: [] });
  const first = await (await req('alice','POST',endpoint,{client:'codex',days:1})).json() as {id:string};
  const second = await (await req('bob','POST',endpoint,{client:'other',days:1})).json() as {id:string};
  const status = async (user: string) => (await req(user, 'GET', endpoint)).json();
  expect(await status('bob')).toMatchObject({ visibility: 'sponsored', readers: [{id:second.id,status:'unread',lastReadAt:null}] });
  db.prepare('UPDATE project_readers SET last_read_at=unixepoch(),last_read_revision=? WHERE id=?').run(empty.projectRevision, first.id);
  expect(await status('alice')).toMatchObject({ readers: expect.arrayContaining([{id:first.id,client:'codex',sponsorHandle:'alice',
    status:'current',expiresAt:expect.any(String),lastReadAt:expect.any(String),lastReadRevision:empty.projectRevision}]) });
  const change = await addProjectEntry(env, 'alice', id, add, web('alice'));
  expect(await status('alice')).toMatchObject({ projectRevision: change.revision, readers: expect.arrayContaining([
    expect.objectContaining({id:first.id,status:'behind'}), expect.objectContaining({id:second.id,status:'unread'})]) });
  db.prepare('UPDATE project_readers SET expires_at=unixepoch()-1 WHERE id=?').run(first.id);
  expect(await status('alice')).toMatchObject({readers:[expect.objectContaining({id:second.id})]});
  expect((await req('casey','GET',endpoint)).status).toBe(404);
  db.prepare("DELETE FROM auth_session WHERE user_id='alice'").run();
  expect((await req('alice','GET',endpoint)).status).toBe(404);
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

type IssuedLink = { id: string; token: string; role: 'viewer' | 'editor'; expiresAt: string };
async function issueLink(role: IssuedLink['role'] = 'viewer', key = crypto.randomUUID(), entryId?: string) {
  const response = await req('alice', 'POST', path() + '/invite-links', {
    role,
    days: 1,
    idempotencyKey: key,
    entryId,
  });
  expect(response.status).toBe(201);
  return response.json<IssuedLink>();
}

function useLink(user: string, action: 'preview' | 'accept', token: string, expectedUserId?: string) {
  return app.request(
    '/api/project-invitations/' + action,
    {
      method: 'POST',
      headers: { 'test-user': user, 'content-type': 'application/json' },
      body: JSON.stringify({ token, expectedUserId }),
    },
    env,
  );
}

it('returns the selected entry only on acceptance and opens its current authorized wording', async () => {
  const target = await addProjectEntry(env, 'alice', id, add, web('alice'));
  const other = await addProjectEntry(env, 'alice', id, { ...add, text: 'Other wording.', idempotencyKey: 'other-entry' }, web('alice'));
  const key = crypto.randomUUID();
  const link = await issueLink('viewer', key, target.entryId);
  const before = await useLink('casey', 'preview', link.token);
  expect(Object.keys(await before.clone().json()).sort()).toEqual(['expiresAt', 'owner', 'projectId', 'role', 'title']);
  expect((await req('casey', 'GET', path())).status).toBe(404);
  expect((await req('alice', 'POST', path() + '/invite-links', { role: 'viewer', days: 1, entryId: other.entryId, idempotencyKey: key })).status).toBe(409);
  expect(db.prepare('SELECT entry_id FROM project_invite_links').all()).toEqual([{ entry_id: target.entryId }]);
  const updated = 'Use the east exit.';
  await editProjectEntry(env, 'alice', id, target.entryId,
    { expectedVersion: 1, text: updated, idempotencyKey: 'change-directions' }, web('alice'));
  expect(await (await useLink('casey', 'accept', link.token, 'casey')).json()).toEqual({ projectId: id, entryId: target.entryId });
  const canvas = await readProject(env, 'casey', id, web('casey'));
  expect(canvas.project.role).toBe('viewer');
  expect(canvas.entries.find(entry => entry.id === target.entryId)).toMatchObject({ text: updated, version: 2 });
  const denied = await useLink('bob', 'accept', link.token);
  expect(denied.status).toBe(404);
  expect(await denied.text()).not.toContain(target.entryId);
});

it('keeps member access and the original anchor when the selected entry is subsequently withdrawn', async () => {
  const target = await addProjectEntry(env, 'alice', id, add, web('alice'));
  const link = await issueLink('viewer', crypto.randomUUID(), target.entryId);
  const before = await (await useLink('casey', 'preview', link.token)).json();
  expect((await req('alice', 'DELETE', path() + '/entries/' + target.entryId,
    { expectedVersion: 1, idempotencyKey: 'withdraw-before-join' })).status).toBe(200);
  expect(await (await useLink('casey', 'preview', link.token)).json()).toEqual(before);
  const results = await Promise.all(['casey', 'bob'].map(user => useLink(user, 'accept', link.token)));
  expect(results.map(result => result.status).sort()).toEqual([200, 404]);
  expect(await results.find(result => result.ok)!.json()).toEqual({ projectId: id, entryId: target.entryId });
  const guest = results[0]!.ok ? 'casey' : 'bob';
  const canvas = await readProject(env, guest, id, web(guest));
  expect(canvas.project.role).toBe('viewer');
  expect(canvas.entries).toEqual([]);
});

it('issues no link if the destination is missing, belongs to a different project, or disappears at issuance', async () => {
  const foreignProject = (await createProject(env, 'bob', create, web('bob'))).project;
  const foreignEntry = await addProjectEntry(env, 'bob', foreignProject.id, add, web('bob'));
  const target = await addProjectEntry(env, 'alice', id, add, web('alice'));
  const issue = (user: string, entryId: string) => req(user, 'POST', path() + '/invite-links',
    { role: 'editor', days: 1, entryId, idempotencyKey: 'only-valid-destination' });
  const missing = await issue('alice', crypto.randomUUID());
  expect(missing.status).toBe(404);
  const missingError = await missing.json();
  for (const response of [await issue('alice', foreignEntry.entryId), await issue('casey', target.entryId)]) {
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(missingError);
  }
  const batch = env.DB.batch.bind(env.DB);
  vi.spyOn(env.DB, 'batch').mockImplementationOnce(async statements => {
    db.prepare('DELETE FROM project_entries WHERE id=?').run(target.entryId);
    return batch(statements) as never;
  });
  const withdrawn = await issue('alice', target.entryId);
  expect(withdrawn.status).toBe(404);
  expect(await withdrawn.json()).toEqual(missingError);
  expect(db.prepare('SELECT count(*) AS n FROM project_invite_links').get()?.n).toBe(0);
});

it('shows only the selected owner excerpt and rechecks its version and credential after decryption', async () => {
  const { getProjectInviteDestination } = await import('./project-invite-links');
  const words = 'Meet   here.\n' + '🌱'.repeat(150) + 'private tail';
  const target = await addProjectEntry(env, 'alice', id, { ...add, text: words }, web('alice'));
  const excerpt = (user: string) => getProjectInviteDestination(env, user, id, target.entryId, web(user));
  expect(await excerpt('alice')).toEqual({ id: target.entryId, kind: 'brief', excerpt: 'Meet here. ' + '🌱'.repeat(109) });
  await join('editor');
  await expect(excerpt('bob')).rejects.toMatchObject({ status: 404 });
  const foreign = (await createProject(env, 'alice', { ...create, idempotencyKey: 'other-editable-project' }, web('alice'))).project;
  await expect(getProjectInviteDestination(env, 'alice', foreign.id, target.entryId, web('alice'))).rejects.toMatchObject({ status: 404 });
  const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
  vi.spyOn(crypto.subtle, 'decrypt').mockImplementationOnce(async (...args) => {
    const plain = await decrypt(...args);
    await editProjectEntry(env, 'alice', id, target.entryId,
      { expectedVersion: 1, text: 'A different destination description.', idempotencyKey: 'refresh-excerpt' }, web('alice'));
    return plain;
  });
  await expect(excerpt('alice')).rejects.toMatchObject({ status: 404 });
  expect((await excerpt('alice')).excerpt).toBe('A different destination description.');
  vi.spyOn(crypto.subtle, 'decrypt').mockImplementationOnce(async (...args) => {
    const plain = await decrypt(...args);
    db.prepare('DELETE FROM auth_session WHERE id=?').run(web('alice').sessionId);
    return plain;
  });
  await expect(excerpt('alice')).rejects.toMatchObject({ status: 404 });
});

it('binds native invitation issuance to the selected project, authenticated owner, and exact role and expiry', async () => {
  const { callProjectInviteLink } = await import('../project-workspace/invitations');
  const { invitationHash } = await import('./crypto');
  const subject = { userId: 'alice', clientId: 'app', generation: 'current', tokenHash: 'd'.repeat(64) };
  db.prepare("INSERT INTO oauth_binding(user_id,generation,expires_at) VALUES ('alice','current',unixepoch()+7200)").run();
  db.prepare("INSERT INTO oauth_token_ledger VALUES (?,'alice','current','testgrant','app','access',unixepoch()+7200,NULL)").run(subject.tokenHash);
  const choice = { projectId: id, role: 'editor' as const, days: 1, idempotencyKey: 'reviewed-invitation' };
  const prepare = (args: object = choice, actor = subject, canWrite = true) => callProjectInviteLink(env, actor, 'prepare_project_invite_link', args, canWrite);
  const create = (args: object, actor = subject, canWrite = true) => callProjectInviteLink(env, actor, 'create_project_invite_link', args, canWrite);
  expect((await prepare(choice, subject, false)).isError).toBe(true);
  const ready = await prepare();
  expect(ready.structuredContent).toEqual({ status: 'ready', projectId: id, role: 'editor', days: 1 });
  const { proof } = ready._meta!['sharedmind/project-invite-review'] as { proof: string };
  expect(JSON.stringify([ready.structuredContent, ready.content])).not.toContain(proof);
  expect(db.prepare('SELECT count(*) AS n FROM project_invite_links').get()?.n).toBe(0);
  for (const changed of [{ role: 'viewer' }, { days: 7 }, { projectId: crypto.randomUUID() }, { idempotencyKey: 'changed-key' }]) {
    expect((await create({ ...choice, ...changed, proof })).isError).toBe(true);
  }
  const confirmed = { ...choice, proof };
  expect((await create(choice)).isError).toBe(true);
  expect((await create(confirmed, subject, false)).isError).toBe(true);
  expect((await create(confirmed, { ...subject, userId: 'bob' })).isError).toBe(true);
  expect((await create(confirmed, { ...subject, clientId: 'other' })).isError).toBe(true);
  expect((await create(confirmed, { ...subject, tokenHash: 'c'.repeat(64) })).isError).toBe(true);
  const responses = await Promise.all([create(confirmed), create(confirmed)]);
  const issued = responses.find(response => !response.isError)!;
  const repeated = responses.find(response => response.isError)!;
  const details = issued._meta!['sharedmind/project-invite'] as { projectId: string; role: string; url: string; expiresAt: string };
  expect(issued.structuredContent).toEqual({ status: 'issued', projectId: id, role: 'editor', expiresAt: details.expiresAt });
  expect(details).toEqual({ projectId: id, role: 'editor', url: expect.stringContaining(env.ORIGIN + '/projects/#invite=smpi_'), expiresAt: expect.any(String) });
  expect(Math.abs(Date.parse(details.expiresAt) - Date.now() - 86_400_000)).toBeLessThan(3000);
  const token = new URL(details.url).hash.slice('#invite='.length);
  expect(JSON.stringify([issued.structuredContent, issued.content, repeated])).not.toContain(token);
  expect(repeated._meta).toBeUndefined();
  expect(repeated.content).toMatchObject([{ text: expect.stringContaining('#project-people-head') }]);
  expect(db.prepare('SELECT token_hash FROM project_invite_links').all()).toEqual([{ token_hash: await invitationHash(token) }]);
  const otherSession = { ...subject, userId: 'bob', tokenHash: 'e'.repeat(64) };
  db.prepare("INSERT INTO oauth_binding(user_id,generation,expires_at) VALUES ('bob','current',unixepoch()+7200)").run();
  db.prepare("INSERT INTO oauth_token_ledger VALUES (?,'bob','current','othergrant','app','access',unixepoch()+7200,NULL)").run(otherSession.tokenHash);
  const member = await join('viewer');
  expect((await prepare(choice, otherSession)).isError).toBe(true);
  await setProjectMemberRole(env, 'alice', id, member, 'editor', web('alice'));
  expect((await prepare(choice, otherSession)).isError).toBe(true);
  const before = db.prepare('SELECT * FROM connections').all();
  expect((await useLink('casey', 'accept', token, 'alice')).status).toBe(409);
  expect((await useLink('casey', 'preview', token)).status).toBe(200);
  expect((await useLink('casey', 'accept', token, 'casey')).status).toBe(200);
  expect(db.prepare("SELECT project_id,role,connection_id FROM project_members WHERE user_id='casey'").all()).toEqual([
    { project_id: id, role: 'editor', connection_id: null },
  ]);
  expect(db.prepare('SELECT * FROM connections').all()).toEqual(before);
  expect((await useLink('casey', 'accept', token, 'casey')).status).toBe(404);

  const next = { ...choice, idempotencyKey: 'second-intent' };
  const nextProof = ((await prepare(next))._meta!['sharedmind/project-invite-review'] as { proof: string }).proof;
  const batch = env.DB.batch.bind(env.DB);
  vi.spyOn(env.DB, 'batch').mockImplementationOnce(async statements => {
    db.prepare(`INSERT INTO oauth_grant_state(id,user_id,provider_grant_id,generation,ciphertext,revision,expires_at)
      VALUES ('grant:alice:testgrant','alice','testgrant','current',NULL,'retired',unixepoch()+3600)`).run();
    return batch(statements) as never;
  });
  expect((await create({ ...next, proof: nextProof })).isError).toBe(true);
  expect((await prepare(next)).isError).toBe(true);
  expect(db.prepare('SELECT count(*) AS n FROM project_invite_links').get()?.n).toBe(1);
});

it('allows only the owner to issue and revoke project invitations and never lists bearer tokens', async () => {
  const links = path() + '/invite-links';
  const key = crypto.randomUUID();
  const link = await issueLink('editor', key);
  expect(link.token).toMatch(/^smpi_[A-Za-z0-9_-]{43}$/);
  expect(Object.values(db.prepare('SELECT * FROM project_invite_links').get()!)).not.toContain(link.token);
  const expectedExpiry = Date.now() + 86_400_000;
  expect(Math.abs(Date.parse(link.expiresAt) - expectedExpiry)).toBeLessThan(3000);
  const list = await req('alice', 'GET', links);
  expect(await list.json()).toEqual({ links: [{ id: link.id, role: link.role, expiresAt: link.expiresAt }] });
  expect((await req('alice', 'POST', links, { role: 'editor', days: 1, idempotencyKey: key })).status).toBe(
    409,
  );
  await join('editor');
  expect((await req('bob', 'GET', links)).status).toBe(404);
  expect((await req('bob', 'DELETE', links + '/' + link.id)).status).toBe(404);
  expect((await req('bob', 'POST', links, { role: 'viewer', days: 1, idempotencyKey: key })).status).toBe(
    404,
  );
  const invalid = {
    error: { code: 'invitation_unavailable', message: 'This project invitation is unavailable.' },
  };
  for (const user of ['alice', 'bob'])
    expect(await (await useLink(user, 'preview', link.token)).json()).toEqual(invalid);
  for (const action of ['preview', 'accept'] as const)
    expect((await useLink('', action, link.token)).status).toBe(401);
  const preview = await useLink('casey', 'preview', link.token);
  expect(Object.keys(await preview.clone().json()).sort()).toEqual([
    'expiresAt',
    'owner',
    'projectId',
    'role',
    'title',
  ]);
  expect(await preview.json()).toMatchObject({
    projectId: id,
    title: create.title,
    role: 'editor',
    owner: { handle: 'alice' },
  });
  expect((await req('casey', 'GET', path())).status).toBe(404);
  expect((await req('alice', 'DELETE', links + '/' + link.id)).status).toBe(200);
  for (const action of ['preview', 'accept'] as const)
    expect(await (await useLink('casey', action, link.token)).json()).toEqual(invalid);
  const expired = await issueLink();
  db.prepare('UPDATE project_invite_links SET expires_at=unixepoch() WHERE id=?').run(expired.id);
  expect(await (await useLink('casey', 'accept', expired.token)).json()).toEqual(invalid);
  expect(await (await req('alice', 'GET', links)).json()).toEqual({ links: [] });
});

it('grants exactly one disconnected person project-only access with independent role and reader lifecycle', async () => {
  const other = await createProject(
    env,
    'alice',
    { title: 'Other project', idempotencyKey: 'other-space' },
    web('alice'),
  );
  const entry = await addProjectEntry(env, 'alice', id, add, web('alice'));
  const link = await issueLink();
  const beforeConnections = db.prepare('SELECT * FROM connections').all();
  expect((await useLink('casey', 'preview', link.token)).status).toBe(200);
  expect(await (await useLink('casey', 'accept', link.token)).json()).toEqual({ projectId: id });
  expect(db.prepare('SELECT * FROM connections').all()).toEqual(beforeConnections);
  expect(
    db.prepare('SELECT connection_id FROM project_members WHERE project_id=? AND user_id=?').get(id, 'casey')!
      .connection_id,
  ).toBeNull();
  expect((await useLink('casey', 'accept', link.token)).status).toBe(404);
  expect((await useLink('bob', 'preview', link.token)).status).toBe(404);
  expect((await req('casey', 'GET', '/' + other.project.id)).status).toBe(404);
  const shared = await readProject(env, 'casey', id, web('casey'));
  expect(shared.project.role).toBe('viewer');
  expect(shared.entries[0]!.id).toBe(entry.entryId);
  const memberId = shared.members[0]!.id;
  expect((await req('casey', 'POST', path() + '/entries', add)).status).toBe(403);
  await setProjectMemberRole(env, 'alice', id, memberId, 'editor', web('alice'));
  expect((await req('casey', 'POST', path() + '/entries', add)).status).toBe(201);

  const readers = path() + '/readers';
  const reader = await (
    await req('casey', 'POST', readers, { client: 'other', days: 1 })
  ).json<{ id: string }>();
  const read = () => getProjectHandoff(env, 'casey', id, { channel: 'project-reader', readerId: reader.id });
  expect((await read()).projectId).toBe(id);
  const connected = await acceptInvitation(env, 'casey', (await createInvitation(env, 'alice')).code);
  expect(
    (
      await req('alice', 'POST', path() + '/members', {
        connectionId: connected.id,
        role: 'editor',
        idempotencyKey: 'already-in-project',
      })
    ).status,
  ).toBe(409);
  db.prepare("UPDATE connections SET state='revoked' WHERE id=?").run(connected.id);
  expect((await read()).projectId).toBe(id);
  expect((await req('alice', 'DELETE', path() + '/members/' + memberId)).status).toBe(200);
  expect((await req('casey', 'GET', path())).status).toBe(404);
  await expect(read()).rejects.toMatchObject({ status: 404 });
  expect(db.prepare('SELECT 1 FROM project_readers WHERE id=?').get(reader.id)).toBeUndefined();

  const renewal = await issueLink();
  await useLink('casey', 'accept', renewal.token);
  expect((await req('casey', 'POST', path() + '/leave')).status).toBe(200);
  expect((await req('casey', 'GET', path())).status).toBe(404);
});

it('serializes competing redemptions and fences revocation at the write', async () => {
  const link = await issueLink();
  const results = await Promise.all(['casey', 'bob'].map((user) => useLink(user, 'accept', link.token)));
  expect(results.map((r) => r.status).sort()).toEqual([200, 404]);
  expect(db.prepare('SELECT COUNT(*) AS n FROM project_members WHERE project_id=?').get(id)!.n).toBe(1);
  const remaining = results[0]!.status === 200 ? 'bob' : 'casey';
  const second = await issueLink();
  const batch = env.DB.batch.bind(env.DB);
  vi.spyOn(env.DB, 'batch').mockImplementationOnce(async (statements) => {
    db.prepare('UPDATE project_invite_links SET closed_at=unixepoch() WHERE id=?').run(second.id);
    return batch(statements) as never;
  });
  expect((await useLink(remaining, 'accept', second.token)).status).toBe(404);
  expect(db.prepare('SELECT COUNT(*) AS n FROM project_members WHERE project_id=?').get(id)!.n).toBe(1);

  const pending = await issueLink();
  db.prepare("DELETE FROM agents WHERE user_id='alice'").run();
  expect((await useLink(remaining, 'preview', pending.token)).status).toBe(404);
  expect(db.prepare('SELECT COUNT(*) AS n FROM project_invite_links').get()!.n).toBe(0);
});

it('isolates real people, public directory reviewers, staging reviewers and staging probes in both directions', async () => {
  const cohorts = [
    ['alice', 'casey'],
    ['directory-review-synthetic-alpha', 'directory-review-synthetic-beta'],
    ['reviewer-alpha', 'reviewer-beta'],
    ['probe-alpha', 'probe-beta'],
  ];
  for (const [index, user] of cohorts.slice(1).flat().entries()) {
    db.prepare('INSERT INTO auth_user(id,username) VALUES (?,?)').run(user, user);
    await setProfile(env, user, { handle: 'synthetic' + index, displayName: 'Demo ' + index });
    db.prepare(
      'INSERT INTO auth_session(id,user_id,token_hash,expires_at) VALUES (?,?,?,unixepoch()+3600)',
    ).run(web(user).sessionId, user, user);
  }
  for (const [sponsor, partner] of cohorts) {
    const project = await createProject(
      env,
      sponsor!,
      { title: 'Isolated', idempotencyKey: 'cohort-project' },
      web(sponsor!),
    );
    const issued = await req(sponsor!, 'POST', '/' + project.project.id + '/invite-links', {
      role: 'viewer',
      days: 7,
      idempotencyKey: 'cohort-link',
    });
    const { token } = await issued.json<IssuedLink>();
    for (const [other, guest] of cohorts) {
      if (other === sponsor) continue;
      expect((await useLink(guest!, 'preview', token)).status).toBe(404);
      expect((await useLink(guest!, 'accept', token)).status).toBe(404);
    }
    expect((await useLink(partner!, 'accept', token)).status).toBe(200);
  }
});

it('redeems an outstanding 0.11 link after migration using the original project-only response', async () => {
  const { invitationHash, randomInvitationCode } = await import('./crypto');
  const legacy = new DatabaseSync(':memory:');
  try {
    legacy.exec('PRAGMA foreign_keys=ON');
    for (const file of readdirSync(migrations).sort().filter(name => name.endsWith('.sql') && name < '0033')) {
      legacy.exec(readFileSync(new URL(file, migrations), 'utf8'));
    }
    const migratedEnv = { ...env, DB: sqliteBinding(legacy) };
    for (const user of ['alice', 'casey']) {
      legacy.prepare('INSERT INTO auth_user(id,username) VALUES (?,?)').run(user, user);
      await setProfile(migratedEnv, user, { handle: user, displayName: user });
      legacy.prepare('INSERT INTO auth_session(id,user_id,token_hash,expires_at) VALUES (?,?,?,unixepoch()+3600)')
        .run(web(user).sessionId, user, user);
    }
    const { project } = await createProject(migratedEnv, 'alice', create, web('alice'));
    const token = 'smpi_' + randomInvitationCode();
    legacy.prepare(`INSERT INTO project_invite_links(id,project_id,request_key,token_hash,role,expires_at)
      VALUES(?,?,?,?,'editor',unixepoch()+3600)`).run(crypto.randomUUID(), project.id, 'old-key', await invitationHash(token));
    legacy.exec(readFileSync(new URL('0033_project_invite_destination.sql', migrations), 'utf8'));
    expect(legacy.prepare('SELECT entry_id FROM project_invite_links').get()?.entry_id).toBeNull();
    const result = await app.request('/api/project-invitations/accept', {
      method: 'POST', headers: { 'test-user': 'casey', 'content-type': 'application/json' }, body: JSON.stringify({ token }),
    }, migratedEnv);
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ projectId: project.id });
    expect((await readProject(migratedEnv, 'casey', project.id, web('casey'))).project.role).toBe('editor');
  } finally { legacy.close(); }
});

it('migrates a connected membership and reader without changing the project revision or breaking revocation', () => {
  const legacy = new DatabaseSync(':memory:');
  try {
    legacy.exec('PRAGMA foreign_keys=ON');
    for (const file of readdirSync(migrations)
      .sort()
      .filter((name) => name.endsWith('.sql') && name < '0025')) {
      legacy.exec(readFileSync(new URL(file, migrations), 'utf8'));
    }
    legacy.exec(`
      INSERT INTO auth_user(id,username) VALUES ('a','aaa'),('b','bbb');
      INSERT INTO agents(user_id,id,handle,display_name,created_at)
        VALUES('a','agent-a','aaa','A',1),('b','agent-b','bbb','B',1);
      INSERT INTO connections(id,user_a_id,user_b_id,state,created_at) VALUES('c','a','b','active',1);
      INSERT INTO shared_projects(id,owner_id,create_key,create_fingerprint,title_ciphertext) VALUES('p','a','key','fp','title');
      INSERT INTO project_members VALUES('m','p','b','c','editor','active');
      INSERT INTO project_readers(id,project_id,sponsor_user_id,token_hash,client,expires_at) VALUES('r','p','b','hash','other',9999999999);
    `);
    const member = legacy.prepare('SELECT * FROM project_members').get();
    const revision = legacy.prepare('SELECT revision FROM shared_projects').get();
    legacy.exec(readFileSync(new URL('0025_project_invitation_links.sql', migrations), 'utf8'));
    expect(legacy.prepare('SELECT * FROM project_members').get()).toEqual(member);
    expect(legacy.prepare('SELECT revision FROM shared_projects').get()).toEqual(revision);
    expect(legacy.prepare('SELECT id FROM project_readers').get()!.id).toBe('r');
    expect(legacy.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    legacy.exec("UPDATE connections SET state='revoked' WHERE id='c'");
    expect(legacy.prepare('SELECT * FROM project_members').get()).toBeUndefined();
    expect(legacy.prepare('SELECT * FROM project_readers').get()).toBeUndefined();
  } finally {
    legacy.close();
  }
});

it('requires a website session inside the link routes even when another channel supplies a valid actor ID', async () => {
  const { projectInviteLinkRoutes } = await import('./project-invite-links');
  const { BrokerError } = await import('./contracts');
  const direct = new Hono<Web>();
  direct.use('*', async (c, next) => {
    c.set('userId', c.req.header('test-user')!);
    return next();
  });
  direct.onError((error, c) => {
    if (error instanceof BrokerError) return c.json({ code: error.code }, error.status);
    throw error;
  });
  direct.route('/', projectInviteLinkRoutes);
  const link = await issueLink();
  const cases = [
    [
      'alice',
      '/projects/' + id + '/invite-links',
      { role: 'viewer', days: 1, idempotencyKey: 'no-session-key' },
    ],
    ['casey', '/project-invitations/preview', { token: link.token }],
    ['casey', '/project-invitations/accept', { token: link.token }],
  ] as const;
  for (const [actor, url, body] of cases) {
    const result = await direct.request(
      url,
      {
        method: 'POST',
        headers: { 'test-user': actor, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
      env,
    );
    expect(result.status).toBe(401);
    expect(await result.json()).toEqual({ code: 'session_required' });
  }
  expect((await useLink('casey', 'preview', link.token)).status).toBe(200);
  expect(db.prepare('SELECT count(*) AS n FROM project_invite_links').get()!.n).toBe(1);
  expect(db.prepare('SELECT count(*) AS n FROM project_members').get()!.n).toBe(0);
});

it('paginates long project documents without skipping, splitting or repeating any entry', async () => {
  const ids = [];
  for (let n = 0; n < 4; n++) {
    const body = { ...add, text: String(n).repeat(8_000), idempotencyKey: 'long-brief-' + n };
    const response = await req('alice', 'POST', path() + '/entries', body);
    expect(response.status).toBe(201);
    ids.push((await response.json() as { entryId: string }).entryId);
  }
  expect((await req('alice', 'POST', path() + '/entries', { ...add, text: 'a'.repeat(8_001) })).status).toBe(400);
  const first = await getProjectHandoff(env, 'alice', id, web('alice'));
  expect(first.entries).toHaveLength(2);
  expect(first.omittedCount).toBe(2);
  const second = await getProjectHandoff(env, 'alice', id, web('alice'), first.nextCursor!);
  expect(second.nextCursor).toBeNull();
  expect([...first.entries, ...second.entries].map(e => e.id)).toEqual(ids.reverse());
});

it('returns attributed entry changes, protects withdrawn wording and erases history on project deletion', async () => {
  await join('editor');
  const added = await addProjectEntry(env, 'bob', id, add, web('bob'));
  await editProjectEntry(env, 'alice', id, added.entryId,
    { text: 'Updated private test wording.', expectedVersion: 1, idempotencyKey: 'test-history-edit' }, web('alice'));
  const changes = path() + '/changes?afterRevision=' + (added.revision - 1);
  const before = await (await req('bob','GET',changes)).json() as { changes: { action:string; actorHandle:string; currentEntryUrl:string|null }[] };
  expect(before.changes.map(c => [c.action, c.actorHandle])).toEqual([['added','bob'], ['edited','alice']]);
  expect(before.changes[0]?.currentEntryUrl).toContain('#entry-' + added.entryId);
  expect((await req('casey','GET',changes)).status).toBe(404);
  const withdrawn = await req('alice','DELETE',path() + '/entries/' + added.entryId,
    { expectedVersion: 2, idempotencyKey: 'test-history-delete' });
  const current = await withdrawn.json() as { revision:number };
  const after = await (await req('bob','GET',changes)).json() as typeof before;
  expect(after.changes.map(c => c.currentEntryUrl)).toEqual([null,null,null]);
  expect(after.changes.at(-1)).toMatchObject({ action:'withdrawn', actorHandle:'alice' });
  expect(JSON.stringify(after)).not.toContain('test wording');
  expect((await req('alice','DELETE',path(), { expectedRevision: current.revision })).status).toBe(200);
  expect(db.prepare('SELECT count(*) AS n FROM project_entry_activity').get()?.n).toBe(0);
});
