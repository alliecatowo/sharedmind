import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { callPermissionApp } from '.';
import { acceptInvitation, createInvitation, getConnection, revokeConnection, setProfile, updatePolicy } from '../broker/account';
import { createMessageTopic, listMessageTopics } from '../broker/topics';
import { getChannelSettings, setChannelSettings } from '../broker/unattended';
import { seconds, type BrokerEnv } from '../broker/db';
import { sqliteBinding } from '../sqlite-test-binding';
import type { AppSubject } from '../mcp-app/proof';

vi.mock('../oauth', () => ({ grantIsLive: vi.fn() }));

let db: DatabaseSync;
let env: BrokerEnv;
let connectionId: string;
const me = { userId:'owner', clientId:'test-client', generation:'grant-generation', tokenHash:'a'.repeat(64) };
const change = { kind:'general',mode:'deny' };
const enable = { kind:'unattended',settings:{ enabled:true,maxTurns:8,durationHours:1 } };

beforeEach(async () => {
  db = new DatabaseSync(':memory:');
  const dir = new URL('../../migrations/',import.meta.url);
  for (const file of readdirSync(dir).filter(f=>f.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(file,dir),'utf8'));
  env = { DB:sqliteBinding(db),ORIGIN:'https://sharedmind.example',CONTENT_KEY:btoa('X'.repeat(32)) } as BrokerEnv;
  for (const user of ['owner','juniper','outsider']) {
    db.prepare('INSERT INTO auth_user (id,username) VALUES (?,?)').run(user,user);
    await setProfile(env,user,{handle:user,displayName:user});
  }
  connectionId = (await acceptInvitation(env,'owner',(await createInvitation(env,'juniper')).code)).id;
  db.prepare('INSERT INTO oauth_binding (user_id,generation,expires_at) VALUES (?,?,?)').run(me.userId,me.generation,seconds()+600);
  db.prepare("INSERT INTO oauth_token_ledger (token_hash,user_id,generation,provider_grant_id,client_id,kind,expires_at) VALUES (?,?,?,'grant',?,'access',?)")
    .run(me.tokenHash,me.userId,me.generation,me.clientId,seconds()+600);
  db.prepare("INSERT INTO auth_session (id,user_id,token_hash,expires_at) VALUES ('web-owner','owner','web-owner-token',unixepoch()+600)").run();
});
afterEach(()=>db.close());

function open(change?: unknown, write=true, subject: AppSubject=me) {
  return callPermissionApp(env,subject,'review_connection_permissions',{connectionId,change},write);
}
async function proof(change: unknown) {
  const result = await open(change);
  const detail = result._meta?.['sharedmind/permissions'] as { proof: string };
  expect(typeof detail?.proof).toBe('string');
  return detail.proof;
}
function apply(proof: string, subject: AppSubject=me, write=true) {
  return callPermissionApp(env,subject,'apply_connection_permission',{proof},write);
}

it('keeps proofs from read-only, unrelated and revoked principals', async ()=>{
  const view = await open(change,false);
  expect(view._meta?.['sharedmind/permissions']).toMatchObject({editable:false,proof:null});
  expect(await open(change,true,{...me,userId:'outsider'})).toMatchObject({isError:true});
  expect(await open(change,true,{...me,expiresAt:seconds()-1})).toMatchObject({isError:true});
  const token = await proof(change);
  for (const different of [{userId:'juniper'}, {clientId:'different-client'},{tokenHash:'b'.repeat(64)},{generation:'different'}]) {
    expect(await apply(token,{...me,...different})).toMatchObject({isError:true});
  }
  expect(await apply(token,me,false)).toMatchObject({isError:true});
  expect(await apply('invalid')).toMatchObject({isError:true});
  db.prepare('UPDATE oauth_token_ledger SET revoked_at=unixepoch()').run();
  expect(await apply(token)).toMatchObject({isError:true});
  expect(await open(change)).toMatchObject({isError:true});
  expect((await getConnection(env,'owner',connectionId)).policy.other).toBe('approval');
});

it('rejects stale proof even if the web changed the rule back to the displayed value', async ()=>{
  const token = await proof(change);
  const {policy} = await getConnection(env,'owner',connectionId);
  await updatePolicy(env,'owner',connectionId,{...policy,other:'deny'});
  await updatePolicy(env,'owner',connectionId,policy);
  expect(await apply(token)).toMatchObject({isError:true});
  expect((await getConnection(env,'owner',connectionId)).policy.other).toBe('approval');
});

it('records bounded opt-in once, independently of the other owner, and can pause in chat', async ()=>{
  const token = await proof(enable);
  const results = await Promise.all([apply(token),apply(token)]);
  expect(results.filter(r=>r.structuredContent?.status==='applied')).toHaveLength(1);
  expect(await getChannelSettings(env,'owner',connectionId)).toMatchObject({enabled:true,maxTurns:8,peerEnabled:false,active:false});
  const pause = {kind:'unattended',settings:{enabled:false}};
  expect(await apply(await proof(pause))).toMatchObject({structuredContent:{status:'applied'}});
  expect(await getChannelSettings(env,'owner',connectionId)).toMatchObject({enabled:false,peerEnabled:false});
  expect(await apply(token)).toMatchObject({isError:true});
  const old = await proof(enable);
  await setChannelSettings(env,'owner','web-owner',connectionId,{enabled:true,maxTurns:4,durationHours:24});
  expect(await apply(old)).toMatchObject({isError:true});
  await revokeConnection(env,'juniper',connectionId);
  expect(await open(enable)).toMatchObject({isError:true});
});

it('changes only the chosen visible topic and does not reveal a private label to the peer', async ()=>{
  const named = await createMessageTopic(env,'owner',connectionId,'Community picnic');
  const mode = {kind:'topic',topicId:named.id,mode:'deny'};
  const result = await open(mode);
  expect(JSON.stringify(result.structuredContent)).not.toContain(named.label);
  expect(result._meta?.['sharedmind/permissions']).toMatchObject({proposed:expect.stringContaining(named.label),topics:[{id:named.id,shared:false,policy:'inherit'}]});
  expect(await apply(await proof(mode))).toMatchObject({structuredContent:{status:'applied'}});
  expect(await listMessageTopics(env,'owner',connectionId)).toMatchObject([{id:named.id,policy:'deny'}]);
  expect(await listMessageTopics(env,'juniper',connectionId)).toEqual([]);
  expect((await getConnection(env,'owner',connectionId)).policy.other).toBe('approval');
  expect(await open({...mode,topicId:crypto.randomUUID()})).toMatchObject({isError:true});
});

it('a personal reply under a blocked disclosure rule needs exact, current audience and wording',async()=>{
  const { callPersonalReplyApp } = await import('../personal-reply-app');
  const { getProfile } = await import('../broker/account');
  const { getConversation, sendRequest } = await import('../broker/messaging');
  const owner = (await getProfile(env,'owner'))!;
  const incoming = await sendRequest(env,'juniper',{agentId:owner.agentId,topic:'other',question:'What would you like to say?',idempotencyKey:'fixture-typed-message'});
  const connection = await getConnection(env,'owner',connectionId);
  await updatePolicy(env,'owner',connectionId,{...connection.policy,other:'deny'});
  const arg = {conversationId:incoming.conversationId};
  const open=()=>callPersonalReplyApp(env,me,'write_personal_reply',arg,true);
  const decide=(action:string,proof:string,text:string,subject:AppSubject=me)=>
    callPersonalReplyApp(env,subject,'send_personal_reply',{action,proof,text},true);
  const view=await open();
  expect(JSON.stringify(view.structuredContent)).not.toContain('What would you like');
  const meta='sharedmind/personal-reply';
  const compose=(view._meta![meta] as {proof:string}).proof;
  const typed='I want to talk about the medication myself.';
  expect(await decide('send',compose,typed)).toMatchObject({isError:true});
  const draft=await decide('review',compose,typed);
  const checked=draft._meta![meta] as {proof:string;reasons:string[]};
  expect(checked.reasons.join(' ')).toMatch(/health/i);
  expect(JSON.stringify(draft.structuredContent)).not.toContain(typed);
  expect(await decide('send',checked.proof,typed,{...me,clientId:'different-client'})).toMatchObject({isError:true});
  expect(await decide('send',checked.proof,'different wording')).toMatchObject({isError:true});
  await setProfile(env,'juniper',{handle:'new-handle',displayName:'Renamed fixture'});
  expect(await decide('send',checked.proof,typed)).toMatchObject({isError:true});
  const fresh=(await open())._meta![meta] as {proof:string};
  const ready=(await decide('review',fresh.proof,typed))._meta![meta] as {proof:string};
  db.prepare('UPDATE oauth_token_ledger SET revoked_at=unixepoch()').run();
  expect(await decide('send',ready.proof,typed)).toMatchObject({isError:true});
  expect((await getConversation(env,'juniper',incoming.conversationId)).messages).toHaveLength(1);
});
