import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Env } from '../env';
import { sqliteBinding } from '../sqlite-test-binding';
import { acceptInvitation, createInvitation, getProfile, setProfile } from './account';
import { getConversation, postChannelTurn, sendRequest, submitResponse } from './messaging';
import { setChannelSettings } from './unattended';
import { getUnattendedSummary } from './unattended-summary';
import { createBrokerRoutes } from './index';

vi.mock('../oauth',()=>({grantIsLive:vi.fn()}));

let db: DatabaseSync;
let env: Env;
let connectionId: string;
let initial: { conversationId: string; messageId: string | null };
const proof = { alice: { generation: 'synthetic-alice-grant', tokenHash: 'a'.repeat(64) }, bob: { generation: 'synthetic-bob-grant', tokenHash: 'b'.repeat(64) } };
beforeEach(async()=>{
  db=new DatabaseSync(':memory:');
  for (const name of ['0001_auth.sql','0002_broker.sql', '0031_personal_invitation_review.sql','0003_events.sql','0005_delivery_history.sql','0006_oauth_token_ledger.sql', '0007_oauth_grant_state.sql','0010_local_reply.sql','0014_outgoing_messages.sql','0016_unattended_channels.sql', '0018_message_topics.sql']) db.exec(readFileSync(new URL(`../../migrations/${name}`,import.meta.url),'utf8'));
  env={DB:sqliteBinding(db),QUEUE:{send:async()=>{}},CONTENT_KEY:btoa('T'.repeat(32)),ORIGIN:'https://sharedmind.example'} as unknown as Env;
  for (const owner of ['alice','bob','casey']) {
    db.prepare('INSERT INTO auth_user(id,username) VALUES (?,?)').run(owner,owner);
    await setProfile(env,owner,{handle:owner,displayName:owner});
  }
  connectionId=(await acceptInvitation(env,'bob',(await createInvitation(env,'alice')).code)).id;
  for (const owner of ['alice','bob'] as const) {
    db.prepare('INSERT INTO auth_session(id,token_hash,user_id,expires_at) VALUES (?,?,?,unixepoch()+3600)').run(owner+'-session',owner+'-cookie',owner);
    db.prepare('INSERT INTO oauth_binding(user_id,generation,expires_at) VALUES (?,?,unixepoch()+3600)').run(owner,proof[owner].generation);
    db.prepare("INSERT INTO oauth_token_ledger(token_hash,user_id,generation,provider_grant_id,client_id,kind,expires_at) VALUES (?,?,?,'synthetic-provider','synthetic-client','access',unixepoch()+3600)").run(proof[owner].tokenHash,owner,proof[owner].generation);
    await setChannelSettings(env,owner,owner+'-session',connectionId,{enabled:true,maxTurns:4,durationHours:1});
  }
  initial=await sendRequest(env,'alice',{agentId:(await getProfile(env,'bob'))!.agentId,question:'Discuss a fictional moon name.',topic:'other',idempotencyKey:'synthetic-initial'});
});
afterEach(()=>db.close());

it('shows bounded active metadata to the exact pair, without text, actor identifiers or writes',async()=>{
  const before=JSON.stringify(['conversations','messages','outbox_events','unattended_runs','unattended_steps','broker_audit'].map(table=>db.prepare(`SELECT * FROM ${table}`).all()));
  const summary=await getUnattendedSummary(env,'bob',initial.conversationId);
  expect(summary).toMatchObject({status:'active',completedTurns:0,maxTurns:4,remainingTurns:4});
  expect(Object.keys(summary!).sort()).toEqual(['completedTurns','expiresAt','maxTurns','remainingTurns','status']);
  expect(await getUnattendedSummary(env,'alice',initial.conversationId)).toEqual(summary);
  expect(await getUnattendedSummary(env,'casey',initial.conversationId)).toBeNull();
  expect(JSON.stringify(summary)).not.toMatch(/alice|bob|fictional|synthetic/i);
  expect(JSON.stringify(['conversations','messages','outbox_events','unattended_runs','unattended_steps','broker_audit'].map(table=>db.prepare(`SELECT * FROM ${table}`).all()))).toBe(before);
});

it('marks a final message.received statement finished while leaving its awaiting-response receipt intact',async()=>{
  const reply=await postChannelTurn(env,'bob',{messageId:initial.messageId!,text:'Lumen is a fictional name.',finish:false},proof.bob);
  const terminal=await postChannelTurn(env,'alice',{messageId:reply.messageId,text:'Lumen it is. That completes the fictional discussion.',finish:true},proof.alice);
  db.prepare("UPDATE conversations SET state='awaiting_response' WHERE id=?").run(terminal.conversationId);
  expect(await getUnattendedSummary(env,'bob',terminal.conversationId)).toMatchObject({status:'finished',completedTurns:2,maxTurns:4,remainingTurns:0});
  expect((await getConversation(env,'bob',terminal.conversationId)).state).toBe('awaiting_response');
  expect(await getUnattendedSummary(env,'alice',initial.conversationId)).toMatchObject({status:'finished',completedTurns:2});
  expect(db.prepare("SELECT event_type FROM outbox_events WHERE conversation_id=?").get(terminal.conversationId)?.event_type).toBe('message.received');
});

it('reports pause for changed consent and expiry, and does not revive an older run',async()=>{
  await setChannelSettings(env,'alice','alice-session',connectionId,{enabled:false});
  expect(await getUnattendedSummary(env,'bob',initial.conversationId)).toMatchObject({status:'paused',remainingTurns:0});
  await setChannelSettings(env,'alice','alice-session',connectionId,{enabled:true,maxTurns:4,durationHours:1});
  expect(await getUnattendedSummary(env,'bob',initial.conversationId)).toMatchObject({status:'paused'});
  db.prepare('UPDATE unattended_runs SET expires_at=unixepoch()-1').run();
  expect(await getUnattendedSummary(env,'bob',initial.conversationId)).toMatchObject({status:'paused'});
});

it('finishes at the bounded turn limit without requiring a final flag',async()=>{
  let messageId=initial.messageId!;
  for (const owner of ['bob','alice','bob','alice'] as const) {
    messageId=(await postChannelTurn(env,owner,{messageId,text:'An ordinary fictional turn.',finish:false},proof[owner])).messageId;
  }
  expect(await getUnattendedSummary(env,'bob',initial.conversationId)).toMatchObject({status:'finished',completedTurns:4,maxTurns:4,remainingTurns:0});
});

it('stops automatic status while an owner-reviewed response is pending',async()=>{
  await submitResponse(env,'bob',{conversationId:initial.conversationId,decision:'respond',answer:'Synthetic owner-reviewed draft.',idempotencyKey:'synthetic-private-draft'});
  expect(await getUnattendedSummary(env,'alice',initial.conversationId)).toMatchObject({status:'paused',remainingTurns:0});
});

it('includes only the read-only summary in the participant website detail response',async()=>{
  let owner='bob';
  const app=new Hono<{Bindings:Env;Variables:{userId:string}}>();
  app.use('*',async(c,next)=>{c.set('userId',owner);await next();});
  app.route('/api',createBrokerRoutes());
  const response=await app.request(`/api/conversations/${initial.conversationId}`,{},env);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({unattended:{status:'active',completedTurns:0,maxTurns:4}});
  owner='casey';
  expect((await app.request(`/api/conversations/${initial.conversationId}`,{},env)).status).toBe(404);
});

it.each(["UPDATE connections SET state='revoked'","UPDATE conversations SET retention_at=unixepoch()-1","UPDATE conversations SET expires_at=unixepoch()-1","UPDATE conversations SET state='cancelled'"])("withholds inaccessible metadata: %s",async sql=>{
  db.exec(sql);
  expect(await getUnattendedSummary(env,'bob',initial.conversationId)).toBeNull();
});

it('stops a live mutual run before releasing a sensitive proposed turn and leaves the private review route open',async()=>{
  const text = 'Their home address is 151 Fiction Road.';
  await expect(postChannelTurn(env,'bob',{messageId:initial.messageId!,text,finish:false},proof.bob)).rejects.toMatchObject({code:'review_required'});
  await expect(postChannelTurn(env,'bob',{messageId:initial.messageId!,text:'A different wording.',finish:false},proof.bob)).rejects.toMatchObject({code:'channel_inactive'});
  expect(await getUnattendedSummary(env,'bob',initial.conversationId)).toMatchObject({status:'paused',remainingTurns:0});
  expect((await getConversation(env,'alice',initial.conversationId)).messages).toHaveLength(1);
  expect(await submitResponse(env,'bob',{conversationId:initial.conversationId,decision:'respond',answer:text,idempotencyKey:'private-location'})).toMatchObject({state:'awaiting_approval',messageId:null});
});
