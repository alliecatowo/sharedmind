import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Env } from '../env';
import { sqliteBinding } from '../sqlite-test-binding';
import { setProfile } from './account';
import { getWorkBrief } from './work-brief';
import { BrokerError } from './contracts';
import { projectRoutes } from './project-routes';
import { markProjectReviewed, projectCatchupOutput, projectReviewedOutput, readProjectCatchup } from './project-review';
import { addProjectEntry, createProject, deleteProject, editProjectEntry, removeProjectEntry, removeProjectMember, setProjectMemberRole } from './projects';

vi.mock('../oauth', () => ({ grantIsLive: vi.fn() }));

const migrations = new URL('../../migrations/', import.meta.url);
const web = (user: string) => ({ channel: 'website' as const, sessionId: user + '-session' });
const oauth = { channel: 'assistant' as const, oauth: { generation: 'current', tokenHash: 'a'.repeat(64) } };
let db: DatabaseSync;
let env: Env;
let project: string;
let member: string;
const catchup = (user: string, cursor?: string, throughRevision?: number) => readProjectCatchup(env, user, project, web(user), cursor, throughRevision);
const mark = (user: string, token: string, throughRevision?: number) => markProjectReviewed(env, user, project, web(user), token, throughRevision);
const add = (text: string) => addProjectEntry(env, 'owner', project, { kind: 'decision', text, idempotencyKey: crypto.randomUUID() }, web('owner'));
function join() {
  member = crypto.randomUUID();
  db.prepare("INSERT INTO project_members(id,project_id,user_id,role,state) VALUES(?,?,'guest','viewer','active')").run(member, project);
}
beforeEach(async () => {
  db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  for (const name of readdirSync(migrations).sort().filter(name => name.endsWith('.sql'))) db.exec(readFileSync(new URL(name, migrations), 'utf8'));
  env = { DB: sqliteBinding(db), CONTENT_KEY: btoa('C'.repeat(32)), ORIGIN: 'https://sharedmind.example', QUEUE: { send: vi.fn() } } as unknown as Env;
  for (const u of ['owner', 'guest', 'other']) {
    db.prepare('INSERT INTO auth_user(id,username) VALUES(?,?)').run(u,u);
    await setProfile(env,u,{handle:u,displayName:u});
    db.prepare('INSERT INTO auth_session(id,user_id,token_hash,expires_at) VALUES(?,?,?,unixepoch()+3600)').run(web(u).sessionId,u,u);
  }
  db.prepare("INSERT INTO oauth_binding(user_id,generation,expires_at) VALUES('guest','current',unixepoch()+3600)").run();
  db.prepare("INSERT INTO oauth_token_ledger VALUES(?,'guest','current','provider-grant','app','access',unixepoch()+3600,NULL)").run(oauth.oauth.tokenHash);
  project = (await createProject(env,'owner',{title:'Shared studio',idempotencyKey:crypto.randomUUID()},web('owner'))).project.id;
  join();
});
afterEach(() => { vi.restoreAllMocks(); db.close(); });

it('persists only an explicit private review and resumes it across authorized clients', async () => {
  const entry = await add('Use the east entrance.');
  const page = projectCatchupOutput.parse(await catchup('guest'));
  expect(page).toMatchObject({ reviewedThrough:null, throughRevision:entry.revision, nextCursor:null, completeFromRequestedRevision:true });
  expect(page.changes).toMatchObject([{action:'added',actorHandle:'owner',currentEntryUrl:expect.stringContaining(entry.entryId)}]);
  expect(db.prepare('SELECT * FROM project_review_points').all()).toEqual([]);
  await expect(markProjectReviewed(env,'guest',project,oauth,page.reviewToken)).rejects.toMatchObject({status:409});
  await expect(mark('owner',page.reviewToken)).rejects.toMatchObject({status:409});
  await expect(catchup('other')).rejects.toMatchObject({status:404});
  expect(projectReviewedOutput.parse(await mark('guest',page.reviewToken))).toEqual({projectId:project,reviewedThrough:entry.revision});
  const resumed = await readProjectCatchup(env,'guest',project,oauth);
  expect(resumed).toMatchObject({reviewedThrough:entry.revision, changes:[], projectRevision:entry.revision});
  expect((await catchup('owner')).reviewedThrough).toBeNull();
  await add('Bring the notes.');
  const next = await readProjectCatchup(env,'guest',project,oauth);
  expect(next.changes).toHaveLength(1);
  expect(await markProjectReviewed(env,'guest',project,oauth,next.reviewToken)).toMatchObject({reviewedThrough:next.throughRevision});
  expect(await mark('guest',page.reviewToken)).toMatchObject({reviewedThrough:next.throughRevision});
  expect((await catchup('guest')).changes).toEqual([]);
  expect(db.prepare('SELECT count(*) AS n FROM project_entry_activity').get()?.n).toBe(2);
});

it('pins the original starting point and upper bound across pages, later edits and competing marks', async () => {
  await mark('guest',(await catchup('guest')).reviewToken);
  const baseline = (await catchup('guest')).reviewedThrough;
  for (let i = 0; i < 27; i++) await add('Decision ' + i);
  const last = await add('Initial decision at the cutoff.');
  const first = await catchup('guest');
  expect(first.changes).toHaveLength(25);
  expect(first.throughRevision).toBe(first.changes[24]!.revision);
  expect(first.nextCursor).not.toBeNull();
  await expect(catchup('guest',first.reviewToken)).rejects.toMatchObject({status:409});
  await expect(mark('guest',first.nextCursor!)).rejects.toMatchObject({status:409});
  await expect(catchup('guest',first.nextCursor!.replace(/^\d+/, '999'))).rejects.toMatchObject({status:409});
  const other = (await createProject(env,'guest',{title:'Other',idempotencyKey:crypto.randomUUID()},web('guest'))).project;
  await expect(readProjectCatchup(env,'guest',other.id,web('guest'),first.nextCursor!)).rejects.toMatchObject({status:409});
  const late = await editProjectEntry(env, 'owner', project, last.entryId, {
    expectedVersion: 1, text: 'Current wording after the cutoff.', idempotencyKey: crypto.randomUUID(),
  }, web('owner'));
  expect(await mark('guest',first.reviewToken)).toMatchObject({reviewedThrough:first.throughRevision});
  const live = await catchup('guest');
  expect(live.changes).toHaveLength(4);
  await mark('guest',live.reviewToken);
  const second = await catchup('guest',first.nextCursor!);
  expect(second).toMatchObject({reviewedThrough:baseline,projectRevision:first.projectRevision,throughRevision:first.projectRevision,nextCursor:null});
  expect(second.changes).toHaveLength(3);
  expect(second.changes.at(-1)).toMatchObject({
    entryId: last.entryId, action: 'added', entryVersion: 1,
    currentEntryPreview: { text: 'Current wording after the cutoff.', version: 2, truncated: false },
  });
  expect(second.changes.every(e=>e.revision>first.throughRevision && e.revision<late.revision)).toBe(true);
  const results = await Promise.all([mark('guest',first.reviewToken),mark('guest',second.reviewToken)]);
  expect(results.map(r=>r.reviewedThrough)).toEqual([late.revision,late.revision]);
});

it('recovers exactly the shown fifth revision even after a sixth revision and refuses the wrong mark token', async () => {
  await add('Decision three.');
  await add('Decision four.');
  const baseline = await catchup('guest');
  expect(baseline.throughRevision).toBe(4);
  await mark('guest', baseline.reviewToken, 4);
  const decision = await add('Original wording of decision five.');
  const shown = await catchup('guest');
  expect(shown.throughRevision).toBe(5);
  await editProjectEntry(env, 'owner', project, decision.entryId, {
    expectedVersion: 1, text: 'Revision six replaces that wording.', idempotencyKey: crypto.randomUUID(),
  }, web('owner'));
  const latest = await catchup('guest');
  expect(latest.throughRevision).toBe(6);
  await expect(mark('guest', latest.reviewToken, 5)).rejects.toMatchObject({ status: 409, code: 'project_review_revision_mismatch' });
  const recovered = await catchup('guest', undefined, 5);
  expect(recovered).toMatchObject({ reviewedThrough: 4, projectRevision: 5, throughRevision: 5, nextCursor: null });
  expect(recovered.changes).toMatchObject([{
    revision: 5, entryVersion: 1, action: 'added', currentEntryPreview: { version: 2, text: 'Revision six replaces that wording.' },
  }]);
  expect(JSON.stringify(recovered)).not.toContain('Original wording');
  expect(await mark('guest', recovered.reviewToken, 5)).toEqual({ projectId: project, reviewedThrough: 5 });
  const pending = await catchup('guest');
  expect(pending.changes.map(row => row.revision)).toEqual([6]);
  expect((await catchup('guest', undefined, 5)).changes).toEqual([]);
  await mark('guest', pending.reviewToken, 6);
  await expect(catchup('guest', undefined, 5)).rejects.toMatchObject({ status: 409, code: 'project_review_already_covered' });
  await expect(mark('guest', recovered.reviewToken, 5)).rejects.toMatchObject({ status: 409, code: 'project_review_already_covered' });
});

it('rejects invalid, future, and pre-history bounds and signs the exact range across multiple pages', async () => {
  db.prepare('UPDATE shared_projects SET activity_start_revision=revision WHERE id=?').run(project);
  for (const bound of [0, -1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    await expect(catchup('guest', undefined, bound)).rejects.toMatchObject({ status: 400 });
  }
  for (const unavailable of [1, 3]) {
    await expect(catchup('guest', undefined, unavailable)).rejects.toMatchObject({ status: 409, code: 'project_review_revision_unavailable' });
  }
  for (let i = 0; i < 29; i++) await add('Decision ' + i);
  const withdrawn = await add('Only briefly shared.');
  const cutoff = withdrawn.revision;
  await removeProjectEntry(env, 'owner', project, withdrawn.entryId, { expectedVersion: 1, idempotencyKey: crypto.randomUUID() }, web('owner'));
  const first = await catchup('guest', undefined, cutoff);
  expect(first.projectRevision).toBe(cutoff);
  expect(first.throughRevision).toBeLessThan(cutoff);
  expect(first.changes).toHaveLength(25);
  expect(first.completeFromRequestedRevision).toBe(false);
  await expect(catchup('guest', first.nextCursor!, cutoff)).rejects.toMatchObject({ status: 400, code: 'invalid_review_range' });
  await expect(mark('guest', first.reviewToken, cutoff)).rejects.toMatchObject({ status: 409, code: 'project_review_revision_mismatch' });
  const last = await catchup('guest', first.nextCursor!);
  expect(last.throughRevision).toBe(cutoff);
  expect(last.nextCursor).toBeNull();
  expect(last.changes.at(-1)).toMatchObject({ entryId: withdrawn.entryId, action: 'added', currentEntryPreview: null, currentEntryUrl: null });
  expect(await mark('guest', last.reviewToken, cutoff)).toEqual({ projectId: project, reviewedThrough: cutoff });
  expect((await catchup('guest')).changes.map(row=>row.action)).toEqual(['withdrawn']);
});

it('keeps separate edit events, redacts removed source links and explains incomplete older history', async () => {
  db.prepare('UPDATE shared_projects SET activity_start_revision=revision WHERE id=?').run(project);
  const entry = await add('Original wording.');
  await setProjectMemberRole(env,'owner',project,member,'editor',web('owner'));
  await editProjectEntry(env,'guest',project,entry.entryId,{expectedVersion:1,text:'Changed wording.',idempotencyKey:crypto.randomUUID()},web('guest'));
  await editProjectEntry(env,'owner',project,entry.entryId,{expectedVersion:2,text:'Final wording.',idempotencyKey:crypto.randomUUID()},web('owner'));
  const available = await catchup('owner');
  expect(available.completeFromRequestedRevision).toBe(false);
  expect(available.changes.map(c=>[c.action,c.actorHandle,c.entryVersion])).toEqual([['added','owner',1],['edited','guest',2],['edited','owner',3]]);
  expect(available.changes.every(c=>c.currentEntryUrl?.endsWith('#entry-'+entry.entryId))).toBe(true);
  await removeProjectEntry(env,'owner',project,entry.entryId,{expectedVersion:3,idempotencyKey:crypto.randomUUID()},web('owner'));
  db.prepare("DELETE FROM agents WHERE user_id='guest'").run();
  const removed = await catchup('owner');
  expect(removed.changes).toHaveLength(4);
  expect(removed.changes.every(c=>c.currentEntryUrl===null && c.currentEntryPreview===null)).toBe(true);
  expect(removed.changes[1]!.actorHandle).toBeNull();
  expect(removed.changes.at(-1)?.action).toBe('withdrawn');
  for(const wording of ['Original wording.', 'Changed wording.', 'Final wording.']) expect(JSON.stringify(removed)).not.toContain(wording);
  expect(await mark('owner',available.reviewToken)).toMatchObject({reviewedThrough:available.projectRevision});
  expect((await catchup('owner')).changes.map(c=>c.action)).toEqual(['withdrawn']);
});

it('previews only the latest wording of each surviving changed source once, counting Unicode code points', async () => {
  await add('Unrelated material before the saved place.');
  await setProjectMemberRole(env, 'owner', project, member, 'editor', web('owner'));
  await mark('guest', (await catchup('guest')).reviewToken);
  const target = await add('Previous wording is private history.');
  const newText = 'At   noon\n' + '🎨'.repeat(155) + 'END';
  await editProjectEntry(env, 'guest', project, target.entryId, {
    expectedVersion: 1, text: newText, idempotencyKey: crypto.randomUUID(),
  }, web('guest'));
  const originalDecrypt = crypto.subtle.decrypt.bind(crypto.subtle);
  const decrypt = vi.spyOn(crypto.subtle, 'decrypt');
  const result = await catchup('guest');
  expect(result.changes).toHaveLength(2);
  expect(decrypt).toHaveBeenCalledTimes(1);
  for (const change of result.changes) {
    expect(change.currentEntryPreview).toEqual({
      version: 2, text: 'At noon ' + '🎨'.repeat(152), truncated: true, authorHandle: 'owner', editorHandle: 'guest',
    });
  }
  expect(JSON.stringify(result)).not.toContain('Previous wording');
  expect(JSON.stringify(result)).not.toContain('Unrelated material');
  decrypt.mockImplementationOnce(async (...args) => {
    const plaintext = await originalDecrypt(...args);
    await removeProjectEntry(env, 'owner', project, target.entryId, { expectedVersion: 2, idempotencyKey: crypto.randomUUID() }, web('owner'));
    return plaintext;
  });
  await expect(catchup('guest')).rejects.toMatchObject({ status: 409 });
  const redacted = await catchup('guest');
  expect(redacted.changes).toHaveLength(3);
  expect(redacted.changes.every(change => !change.currentEntryPreview && !change.currentEntryUrl)).toBe(true);
});

it('retires a removed membership and invalidates stale tokens even when the same account immediately rejoins', async () => {
  await add('Project decision.');
  const page=await catchup('guest');
  await mark('guest',page.reviewToken);
  await setProjectMemberRole(env,'owner',project,member,'editor',web('owner'));
  expect((await catchup('guest')).reviewedThrough).toBe(page.throughRevision);
  await expect(mark('guest',page.reviewToken)).rejects.toMatchObject({status:409});
  const prior=await catchup('guest');
  const batch=env.DB.batch.bind(env.DB);
  vi.spyOn(env.DB,'batch').mockImplementationOnce(async statements=>{
    db.prepare('DELETE FROM project_members WHERE id=?').run(member);
    join();
    return batch(statements) as never;
  });
  await expect(mark('guest',prior.reviewToken)).rejects.toMatchObject({status:409});
  expect((await catchup('guest')).reviewedThrough).toBeNull();
  await expect(mark('guest',page.reviewToken)).rejects.toMatchObject({status:409});
  await removeProjectMember(env,'owner',project,member,web('owner'));
  await expect(catchup('guest')).rejects.toMatchObject({status:404});
  await mark('owner',(await catchup('owner')).reviewToken);
  const last=await catchup('owner');
  await deleteProject(env,'owner',project,last.projectRevision,web('owner'));
  expect(db.prepare('SELECT * FROM project_review_points').all()).toEqual([]);
  await expect(mark('owner',last.reviewToken)).rejects.toMatchObject({status:404});
});

it('rechecks access after signing and at commit, including tombstoned OAuth grants', async () => {
  await add('Visible until access is withdrawn.');
  const sign = crypto.subtle.sign.bind(crypto.subtle);
  vi.spyOn(crypto.subtle,'sign').mockImplementationOnce(async (...args)=>{
    const result=await sign(...args);
    db.prepare('UPDATE auth_session SET expires_at=unixepoch() WHERE id=?').run(web('guest').sessionId);
    return result;
  });
  await expect(catchup('guest')).rejects.toMatchObject({status:404});
  const page = await readProjectCatchup(env,'guest',project,oauth);
  const batch=env.DB.batch.bind(env.DB);
  vi.spyOn(env.DB,'batch').mockImplementationOnce(async statements=>{
    db.prepare("INSERT INTO oauth_grant_state VALUES('grant:guest:provider-grant','guest','provider-grant','current',NULL,'retired',unixepoch()+3600)").run();
    return batch(statements) as never;
  });
  await expect(markProjectReviewed(env,'guest',project,oauth,page.reviewToken)).rejects.toMatchObject({status:404});
  await expect(readProjectCatchup(env,'guest',project,oauth)).rejects.toMatchObject({status:404});
  expect(db.prepare('SELECT * FROM project_review_points').all()).toEqual([]);
});

it('removes the private work brief when its provider grant is revoked during title decryption', async () => {
  const earlier = await catchup('guest');
  await mark('guest', earlier.reviewToken);
  await add('New item for a returning collaborator.');
  const brief = await getWorkBrief(env, 'guest', oauth.oauth);
  expect(brief.projects.items[0]).toMatchObject({ reviewedThrough: earlier.throughRevision, entryChangesSinceReview: 1 });
  const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
  vi.spyOn(crypto.subtle, 'decrypt').mockImplementationOnce(async (...args) => {
    const plaintext = await decrypt(...args);
    db.prepare("INSERT INTO oauth_grant_state VALUES('grant:guest:provider-grant','guest','provider-grant','current',NULL,'retired',unixepoch()+3600)").run();
    return plaintext;
  });
  await expect(getWorkBrief(env, 'guest', oauth.oauth)).rejects.toMatchObject({ status: 401 });
  expect((await catchup('guest')).reviewedThrough).toBe(earlier.throughRevision);
});

it('exposes only the authenticated web endpoints with bounded signed inputs and no caching', async () => {
  const app=new Hono<{Bindings:Env;Variables:{userId:string;sessionId?:string}}>();
  app.use('*',async(c,next)=>{c.set('userId','guest');c.set('sessionId',web('guest').sessionId);return next();});
  app.onError((e,c)=>e instanceof BrokerError ? c.json({code:e.code},e.status) : c.json({error:'unexpected'},500));
  app.route('/api',projectRoutes);
  const base='/api/projects/'+project;
  const response=await app.request(base+'/catchup',{},env);
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  const page=projectCatchupOutput.parse(await response.json());
  expect((await app.request(base+'/catchup?kind=decision',{},env)).status).toBe(400);
  expect((await app.request(base+'/catchup?cursor=1',{},env)).status).toBe(400);
  const post=(body:object)=>app.request(base+'/reviewed',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)},env);
  expect((await post({throughRevision:page.projectRevision})).status).toBe(400);
  const exact=await app.request(base+'/catchup?throughRevision='+page.throughRevision,{},env);
  expect(exact.status).toBe(200);
  expect(projectCatchupOutput.parse(await exact.json()).projectRevision).toBe(page.throughRevision);
  expect((await app.request(base+'/catchup?throughRevision=1.5',{},env)).status).toBe(400);
  expect((await post({reviewToken:page.reviewToken,throughRevision:page.throughRevision+1})).status).toBe(409);
  const marked=await post({reviewToken:page.reviewToken,throughRevision:page.throughRevision});
  expect(marked.status).toBe(200);expect(marked.headers.get('cache-control')).toBe('no-store');
  expect(projectReviewedOutput.parse(await marked.json())).toEqual({projectId:project,reviewedThrough:page.throughRevision});
});
