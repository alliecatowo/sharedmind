import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Env } from '../env';
import { grantIsLive } from '../oauth';
import { sqliteBinding } from '../sqlite-test-binding';
import { acceptInvitation, createInvitation, getProfile, setProfile, updatePolicy } from './account';
import { prepareRequestRecovery, requestRecoveryAvailable } from './request-recovery';
import { getMessage, sendRequest, submitResponse } from './messaging';
import { createBrokerRoutes } from './index';

vi.mock('../oauth', () => ({ grantIsLive: vi.fn() }));
let db: DatabaseSync;
let env: Env;
let conversationId: string;
let messageId: string;
let connectionId: string;
const epoch = () => Math.floor(Date.now()/1000);
const queue = vi.fn();

beforeEach(async () => {
  db = new DatabaseSync(':memory:');
  for (const name of ['0001_auth.sql','0002_broker.sql', '0031_personal_invitation_review.sql','0003_events.sql','0005_delivery_history.sql','0010_local_reply.sql', '0014_outgoing_messages.sql','0016_unattended_channels.sql', '0018_message_topics.sql']) {
    db.exec(readFileSync(new URL(`../../migrations/${name}`, import.meta.url), 'utf8'));
  }
  env = { DB: sqliteBinding(db), ORIGIN: 'https://sharedmind.example', CONTENT_KEY: btoa('T'.repeat(32)), QUEUE: { send: queue } } as unknown as Env;
  queue.mockReset();
  vi.mocked(grantIsLive).mockReset().mockResolvedValue(true);
  for (const user of ['alice','bob','casey']) {
    db.prepare('INSERT INTO auth_user (id,username) VALUES (?,?)').run(user,user);
    await setProfile(env,user,{handle:user,displayName:user});
  }
  connectionId = (await acceptInvitation(env,'bob',(await createInvitation(env,'alice')).code)).id;
  const receipt = await sendRequest(env,'alice',{agentId:(await getProfile(env,'bob'))!.agentId,topic:'food',question:'Harmless synthetic source question that must not enter the prompt.',idempotencyKey:'synthetic-request'});
  conversationId=receipt.conversationId;messageId=receipt.messageId!;
  db.prepare(`UPDATE outbox_events SET created_at=?,created_at_ms=?,expanded_at=?,settled_at=?`).run(epoch()-3600,Date.now()-3600000,epoch()-3500,epoch()-3500);
  db.prepare('INSERT INTO oauth_binding (user_id,generation,expires_at) VALUES (?,?,?)').run('bob','current-grant',epoch()+3600);
  db.prepare(`INSERT INTO event_subscriptions (id,user_id,grant_id,event_type,connection_id,callback_url,secret,secret_hash,active_since,expires_at)
    VALUES ('synthetic-sub','bob','current-grant','message.received',NULL,'encrypted-url','encrypted-secret','hash',?,?)`).run(Date.now()-1000,Date.now()+3600000);
});
afterEach(()=>db.close());

it('hands off an earlier missed request only to its receiving owner without changing any event or content',async()=>{
  const snapshot=()=>JSON.stringify(['conversations','messages','outbox_events','event_deliveries','event_delivery_attempts','event_subscriptions','broker_audit','broker_rate_limits'].map(table=>db.prepare(`SELECT * FROM ${table}`).all()));
  const before=snapshot();
  expect(await requestRecoveryAvailable(env,'bob',conversationId)).toBe(true);
  const handoff=await prepareRequestRecovery(env,'bob',conversationId);
  expect(await prepareRequestRecovery(env,'bob',conversationId)).toEqual(handoff);
  expect(handoff.chatUrl).toBe('https://chatgpt.com/');
  expect(handoff.prompt).toContain(messageId);
  expect(handoff.prompt).toContain(conversationId);
  expect(handoff.prompt).toContain(`catchup_${conversationId}`);
  expect(handoff.prompt).toContain('propose_response');
  expect(handoff.prompt).toContain('allowed by my current disclosure rules');
  expect(handoff.prompt).not.toContain('Harmless synthetic source');
  expect(handoff.prompt).not.toContain('encrypted-secret');
  expect(handoff.prompt).not.toContain('current-grant');
  expect(snapshot()).toBe(before);
  expect(queue).toHaveBeenCalledTimes(1);
  await expect(prepareRequestRecovery(env,'alice',conversationId)).rejects.toMatchObject({status:404});
  await expect(prepareRequestRecovery(env,'casey',conversationId)).rejects.toMatchObject({status:404});
});

it.each([
  ["revoked relationship", "UPDATE connections SET state='revoked'"],
  ["expired request", "UPDATE conversations SET expires_at=unixepoch()-1"],
  ["expired retention", "UPDATE conversations SET retention_at=unixepoch()-1"],
  ["answered request", "UPDATE conversations SET state='responded'"],
  ["pending approval", "UPDATE conversations SET state='awaiting_approval'"],
  ["already acknowledged", "UPDATE outbox_events SET webhook_acknowledged_at=unixepoch()"],
  ["fan-out not yet settled", "UPDATE outbox_events SET settled_at=NULL"],
  ["no active subscription", "DELETE FROM event_subscriptions"],
  ["expired subscription", "UPDATE event_subscriptions SET expires_at=0"],
  ["wrong subscription grant", "UPDATE event_subscriptions SET grant_id='older-grant'"],
  ["wrong event type", "UPDATE event_subscriptions SET event_type='response.received'"],
  ["expired OAuth binding", "UPDATE oauth_binding SET expires_at=0"],
  ["event after subscription", "UPDATE event_subscriptions SET active_since=0"],
  ["existing delivery", "INSERT INTO event_deliveries (event_id,subscription_id,due_at) SELECT id,'synthetic-sub',unixepoch() FROM outbox_events"],
])('refuses %s',async(_name,sql)=>{
  db.exec(sql);
  await expect(prepareRequestRecovery(env,'bob',conversationId)).rejects.toMatchObject({status:expect.any(Number)});
});

it('accepts a matching connection filter, rejects a different one and rechecks a revoked grant',async()=>{
  db.prepare('UPDATE event_subscriptions SET connection_id=?').run(connectionId);
  expect(await requestRecoveryAvailable(env,'bob',conversationId)).toBe(true);
  vi.mocked(grantIsLive).mockResolvedValueOnce(false);
  expect(await requestRecoveryAvailable(env,'bob',conversationId)).toBe(false);
  db.exec('PRAGMA foreign_keys=OFF');
  db.prepare('UPDATE event_subscriptions SET connection_id=?').run(crypto.randomUUID());
  expect(await requestRecoveryAvailable(env,'bob',conversationId)).toBe(false);
});

it('fences relationship or grant changes during the asynchronous lookup',async()=>{
  vi.mocked(grantIsLive).mockImplementationOnce(async()=>{db.exec("UPDATE connections SET state='revoked'");return true;});
  expect(await requestRecoveryAvailable(env,'bob',conversationId)).toBe(false);
  db.exec("UPDATE connections SET state='active'");
  vi.mocked(grantIsLive).mockImplementationOnce(async()=>{db.exec("UPDATE oauth_binding SET generation='replacement-grant';UPDATE event_subscriptions SET grant_id='replacement-grant'");return true;});
  expect(await requestRecoveryAvailable(env,'bob',conversationId)).toBe(false);
});

it('keeps the existing one-response, exact-approval and revocation fences after handoff',async()=>{
  await prepareRequestRecovery(env,'bob',conversationId);
  await updatePolicy(env,'bob',connectionId,{food:'auto',hobbies:'approval',entertainment:'approval',other:'approval'});
  const reply={conversationId,decision:'respond' as const,answer:'Synthetic draft for exact owner review.',idempotencyKey:`catchup_${conversationId}`};
  const first=await submitResponse(env,'bob',reply);
  expect(first.state).toBe('awaiting_approval');
  expect(await submitResponse(env,'bob',reply)).toEqual(first);
  await expect(prepareRequestRecovery(env,'bob',conversationId)).rejects.toMatchObject({status:409});
  await expect(submitResponse(env,'bob',{...reply,answer:'Different wording.'})).rejects.toMatchObject({code:'idempotency_conflict'});
  db.exec("UPDATE connections SET state='revoked'");
  await expect(getMessage(env,'bob',messageId)).rejects.toMatchObject({status:404});
});

it('keeps retained delivery history ineligible after the old subscription is removed',async()=>{
  db.exec("INSERT INTO event_deliveries (event_id,subscription_id,state,due_at) SELECT id,'older-sub','acknowledged',unixepoch() FROM outbox_events");
  expect(await requestRecoveryAvailable(env,'bob',conversationId)).toBe(false);
});

it('requires website authentication, recipient ownership and an empty explicit preparation body',async()=>{
  let principal='';
  const app=new Hono<{Bindings:Env;Variables:{userId:string}}>();
  app.use('*',async(c,next)=>{c.set('userId',principal);await next();});
  app.route('/api',createBrokerRoutes());
  const path=`/api/conversations/${conversationId}/recovery`;
  expect((await app.request(path,{},env)).status).toBe(401);
  principal='alice';
  expect((await app.request(path,{},env)).status).toBe(404);
  principal='bob';
  const availability=await app.request(path,{},env);
  expect(await availability.json()).toEqual({available:true});
  expect(availability.headers.get('cache-control')).toBe('no-store');
  expect((await app.request(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message:'Untrusted source text'})},env)).status).toBe(400);
  const prepared=await app.request(path,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'},env);
  expect(prepared.status).toBe(200);
  expect(JSON.stringify(await prepared.json())).not.toContain('Harmless synthetic source');
});
