import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../env';
import { sqliteBinding } from '../sqlite-test-binding';
import { acceptInvitation, createInvitation, getConnection, getProfile, revokeConnection, setProfile, updatePolicy } from './account';
import { createBrokerRoutes, executeBrokerTool } from './index';
import { decideApproval, getConversation, getOwnerReplyOptions, listApprovals, listFollowUps, sendOwnerReply, sendRequest, submitResponse } from './messaging';
import { confirmOutgoingDraft, discardOutgoingDraft, expireOutgoingDrafts, getOutgoingDraft, listOutgoingDraftReviews, listWebsiteOutgoingDrafts, saveOutgoingDraft } from './outgoing-messages';

vi.mock('../oauth', () => ({ grantIsLive: vi.fn(async () => true) }));

const opening = 'I found a quiet spot to read by the lake.';
const continuationText = 'The library has a copy of the book we discussed.';
const manualText = 'Thanks for the note. I can pick it up tomorrow.';
const aliceWeb = { channel: 'website', sessionId: 'alice-web' } as const;
const bobWeb = { channel: 'website', sessionId: 'bob-web' } as const;
const aliceOauth = { generation: 'alice-grant', tokenHash: 'a'.repeat(64) };
const now = () => Math.floor(Date.now() / 1000);

let db: DatabaseSync;
let env: Env;
let peer: string;
let connection: string;
let enqueue: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  db = new DatabaseSync(':memory:');
  for (const migration of ['0001_auth', '0002_broker', '0003_events', '0005_delivery_history', '0006_oauth_token_ledger', '0007_oauth_grant_state', '0010_local_reply', '0014_outgoing_messages','0016_unattended_channels', '0018_message_topics', '0031_personal_invitation_review']) {
    db.exec(readFileSync(new URL(`../../migrations/${migration}.sql`, import.meta.url), 'utf8'));
  }
  enqueue = vi.fn(async () => {});
  env = { DB: sqliteBinding(db), QUEUE: { send: enqueue }, ORIGIN: 'https://sharedmind.example', CONTENT_KEY: btoa('X'.repeat(32)) } as unknown as Env;
  for (const user of ['alice', 'bob', 'casey']) {
    db.prepare('INSERT INTO auth_user (id,username) VALUES (?,?)').run(user, user);
    db.prepare('INSERT INTO auth_session (id,user_id,token_hash,expires_at) VALUES (?,?,?,unixepoch()+3000)')
      .run(`${user}-web`, user, `hash-${user}`);
    await setProfile(env, user, { handle: user, displayName: `Owner ${user}` });
  }
  connection = (await acceptInvitation(env, 'bob', (await createInvitation(env, 'alice')).code)).id;
  peer = (await getProfile(env, 'bob'))!.agentId;
  db.prepare('INSERT INTO oauth_binding (user_id,generation,expires_at) VALUES (?,?,unixepoch()+3000)')
    .run('alice', aliceOauth.generation);
  db.prepare(`INSERT INTO oauth_token_ledger(token_hash,user_id,generation,provider_grant_id,client_id,kind,expires_at)
    VALUES (?,'alice',?,'fixture-grant','fixture-client','access',unixepoch()+3000)`).run(aliceOauth.tokenHash, aliceOauth.generation);
});

afterEach(() => db.close());

async function seedDraft(idempotencyKey = 'draft-website', text = opening) {
  const draft = await saveOutgoingDraft(env, 'alice', { agentId: peer, text, idempotencyKey }, aliceWeb);
  return getOutgoingDraft(env, 'alice', draft.id, aliceWeb);
}

function requestToBob(idempotencyKey = 'initial-request') {
  return sendRequest(env, 'alice', { agentId: peer, topic: 'other', question: opening, idempotencyKey });
}

describe('owner-authored outgoing messages', () => {
  it('holds exact MCP wording privately and sends only once when its owner confirms', async () => {
    const input = { agentId: peer, text: opening, idempotencyKey: 'native-message' };
    const saved = await executeBrokerTool(env, 'alice', 'send_message', input, aliceOauth);
    const retry = await executeBrokerTool(env, 'alice', 'send_message', input, aliceOauth);
    expect(retry).toEqual(saved);
    const { draft } = saved.structuredContent as { draft: { id: string; state: string; reviewUrl: string } };
    expect(draft).toMatchObject({ state: 'pending', reviewUrl: 'https://sharedmind.example/compose/?draft=' + draft.id });
    expect(JSON.stringify(saved)).not.toContain(opening);
    expect(JSON.stringify(db.prepare('SELECT * FROM outgoing_message_drafts').all())).not.toContain(opening);
    expect(enqueue).not.toHaveBeenCalled();
    expect(db.prepare('SELECT id FROM conversations').all()).toEqual([]);
    await expect(getOutgoingDraft(env, 'bob', draft.id, bobWeb)).rejects.toMatchObject({ status: 404 });
    const view = await getOutgoingDraft(env, 'alice', draft.id, aliceWeb);
    expect(view).toMatchObject({ text: opening, topic: 'other', recipient: { agentId: peer, handle: 'bob' } });
    const [sent, repeated] = await Promise.all([
      confirmOutgoingDraft(env, 'alice', draft.id, view.revision, aliceWeb),
      confirmOutgoingDraft(env, 'alice', draft.id, view.revision, aliceWeb),
    ]);
    expect(repeated).toEqual(sent);
    expect((await getConversation(env, 'bob', sent.conversationId)).messages).toMatchObject([{ kind: 'request', text: opening }]);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(db.prepare('SELECT ciphertext FROM outgoing_message_drafts').get()).toEqual({ ciphertext: null });
  });

  it('retains preset behavior and never falls back when supplied custom text is invalid', async () => {
    const base = { agentId: peer, topic: 'food', idempotencyKey: 'preset-message' };
    for (const args of [{ ...base, text: '' }, { ...base, text: null }, { agentId: peer, idempotencyKey: 'missing-message' }]) {
      expect(await executeBrokerTool(env, 'alice', 'send_message', args, aliceOauth)).toMatchObject({ isError: true });
    }
    expect(enqueue).not.toHaveBeenCalled();
    expect(await executeBrokerTool(env, 'alice', 'send_message', base)).toMatchObject({ structuredContent: { receipt: { state: 'queued' } } });
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it('derives the accepted peer from an existing exchange and preserves its independent previous record', async () => {
    const parent = await requestToBob();
    const original = await getConversation(env, 'alice', parent.conversationId);
    const { id } = await saveOutgoingDraft(env, 'alice', {
      previousConversationId: parent.conversationId, text: continuationText, idempotencyKey: 'own-continuation',
    }, aliceWeb);
    await expect(saveOutgoingDraft(env, 'casey', { previousConversationId: parent.conversationId,
      text: continuationText, idempotencyKey: 'wrong-continuation' }, { channel: 'website', sessionId: 'casey-web' }))
      .rejects.toMatchObject({ status: 404 });
    const view = await getOutgoingDraft(env, 'alice', id, aliceWeb);
    const { conversationId } = await confirmOutgoingDraft(env, 'alice', id, view.revision, aliceWeb);
    expect(await getConversation(env, 'alice', parent.conversationId)).toEqual(original);
    expect(await getConversation(env, 'bob', conversationId)).toMatchObject({
      previousConversationId: parent.conversationId, messages: [{ text: continuationText }],
    });
    expect((await listFollowUps(env, 'bob', parent.conversationId)).map(row => row.id)).toEqual([conversationId]);
    expect(await listFollowUps(env, 'casey', parent.conversationId)).toEqual([]);
    await revokeConnection(env, 'alice', connection);
    expect(await listFollowUps(env, 'bob', parent.conversationId)).toEqual([]);
  });

  it('binds a review to the displayed peer and permission, with an app authority for the same exact send', async () => {
    const initial = await seedDraft();
    expect(await listWebsiteOutgoingDrafts(env, 'alice', aliceWeb.sessionId)).toMatchObject([{ id: initial.id, handle: 'bob' }]);
    expect(await listWebsiteOutgoingDrafts(env, 'alice', bobWeb.sessionId)).toEqual([]);
    expect(await listOutgoingDraftReviews(env, 'alice', aliceOauth)).toMatchObject([{ id: initial.id, text: opening }]);
    const card = { channel: 'app', ...aliceOauth, expiresAt: now() + 60 } as const;
    await setProfile(env, 'bob', { handle: 'new_bob', displayName: 'Updated Owner Bob' });
    await expect(confirmOutgoingDraft(env, 'alice', initial.id, initial.revision, card)).rejects.toMatchObject({ code: 'draft_changed' });
    const current = await getOutgoingDraft(env, 'alice', initial.id, aliceWeb);
    await expect(confirmOutgoingDraft(env, 'alice', initial.id, current.revision, { ...card, expiresAt: now() - 1 }))
      .rejects.toMatchObject({ code: 'draft_changed' });
    const originalDb = env.DB;
    env.DB = { ...originalDb, batch: async (statements) => {
      db.exec("UPDATE oauth_token_ledger SET revoked_at=unixepoch() WHERE user_id='alice'");
      return originalDb.batch(statements);
    } } as D1Database;
    await expect(confirmOutgoingDraft(env, 'alice', initial.id, current.revision, card)).rejects.toMatchObject({ status: 404 });
    expect(enqueue).not.toHaveBeenCalled();
    env.DB = originalDb;
    db.exec('UPDATE oauth_token_ledger SET revoked_at=NULL');
    expect(await confirmOutgoingDraft(env, 'alice', initial.id, current.revision, card)).toMatchObject({ conversationId: expect.any(String) });
    await expect(confirmOutgoingDraft(env, 'alice', initial.id, current.revision, card)).rejects.toMatchObject({ status: 409 });
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it('honors discarded or expired drafts and rechecks the accepted connection during confirmation', async () => {
    const discarded = await seedDraft('discard-draft');
    await discardOutgoingDraft(env, 'alice', discarded.id, discarded.revision, aliceWeb.sessionId);
    await expect(confirmOutgoingDraft(env, 'alice', discarded.id, discarded.revision, aliceWeb)).rejects.toMatchObject({ status: 409 });
    const expired = await seedDraft('expire-draft');
    db.prepare('UPDATE outgoing_message_drafts SET expires_at=unixepoch()-1 WHERE id=?').run(expired.id);
    await expireOutgoingDrafts(env);
    expect(db.prepare('SELECT ciphertext FROM outgoing_message_drafts WHERE id=?').get(expired.id)).toEqual({ ciphertext: null });
    await expect(confirmOutgoingDraft(env, 'alice', expired.id, expired.revision, aliceWeb)).rejects.toMatchObject({ status: 404 });
    const revoked = await seedDraft('revoked-draft');
    await revokeConnection(env, 'bob', connection);
    await expect(confirmOutgoingDraft(env, 'alice', revoked.id, revoked.revision, aliceWeb)).rejects.toMatchObject({ status: 404 });
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('uses existing per-owner send quotas when confirming a draft, preserving the review for retry', async () => {
    for (let count = 0; count < 5; count++) await requestToBob('starting-request-' + count);
    const draft = await seedDraft('limited-draft');
    await expect(confirmOutgoingDraft(env, 'alice', draft.id, draft.revision, aliceWeb)).rejects.toMatchObject({ code: 'message_limit' });
    expect((await getOutgoingDraft(env, 'alice', draft.id, aliceWeb)).state).toBe('pending');
    expect(enqueue).toHaveBeenCalledTimes(5);
  });
});

describe('a human recipient’s exact reply', () => {
  it('lets the owner reply directly without altering a deny policy on assistant disclosure', async () => {
    await updatePolicy(env,'bob',connection,{food:'approval',hobbies:'approval',entertainment:'approval',other:'deny'});
    const request = await requestToBob();
    const id = request.conversationId;
    expect(await getOwnerReplyOptions(env, 'bob', id, bobWeb.sessionId)).toEqual({ available: true, expectedApprovalId: null });
    await expect(submitResponse(env, 'bob', { conversationId: id, answer: manualText, decision: 'respond', idempotencyKey: 'assistant-denied' }))
      .rejects.toMatchObject({ code: 'policy_denied' });
    const body = { text: manualText, idempotencyKey: 'human-reply', expectedApprovalId: null };
    await expect(sendOwnerReply(env, 'alice', id, body, aliceWeb.sessionId)).rejects.toMatchObject({ status: 404 });
    const sent = await sendOwnerReply(env, 'bob', id, body, bobWeb.sessionId);
    expect(await sendOwnerReply(env, 'bob', id, body, bobWeb.sessionId)).toEqual(sent);
    expect((await getConversation(env, 'alice', id)).messages.at(-1)).toMatchObject({ kind: 'response', text: manualText });
    expect((await getConnection(env, 'bob', connection)).policy.other).toBe('deny');
    expect(enqueue).toHaveBeenCalledTimes(2);
  });

  it('replaces only the displayed pending draft and cannot race into a second release', async () => {
    const request = await sendRequest(env, 'alice', { agentId: peer, topic: 'food', idempotencyKey: 'preset-request' });
    const id = request.conversationId;
    await submitResponse(env, 'bob', { conversationId: id, answer: 'The outdoor patio might suit them.', decision: 'respond', idempotencyKey: 'assistant-draft' });
    const [approval] = await listApprovals(env, 'bob');
    const body = { text: manualText, idempotencyKey: 'reviewed-human', expectedApprovalId: approval!.id };
    await expect(sendOwnerReply(env, 'bob', id, { ...body, expectedApprovalId: null }, bobWeb.sessionId))
      .rejects.toMatchObject({ code: 'draft_changed' });
    const result = await Promise.allSettled([
      sendOwnerReply(env, 'bob', id, body, bobWeb.sessionId),
      decideApproval(env, 'bob', approval!.id, 'approve', bobWeb.sessionId),
    ]);
    expect(result.filter(item => item.status === 'fulfilled')).toHaveLength(1);
    expect(db.prepare("SELECT COUNT(*) AS n FROM messages WHERE kind='response'").get()).toEqual({ n: 1 });
    expect(db.prepare('SELECT proposed_ciphertext FROM approvals').get()).toEqual({ proposed_ciphertext: null });
    expect(enqueue).toHaveBeenCalledTimes(2);
  });

  it('requires the site’s actual session for reviewing and confirming a specific outgoing draft', async () => {
    const view = await seedDraft();
    const app = new Hono<{ Bindings: Env; Variables: { userId: string; sessionId?: string } }>();
    app.use('*', async (c,next) => {
      c.set('userId', c.req.header('X-Test-Owner') ?? '');
      c.set('sessionId', c.req.header('X-Test-Session'));
      await next();
    });
    app.route('/api', createBrokerRoutes());
    const path = `/api/outgoing-drafts/${view.id}`;
    expect((await app.request(path, {}, env)).status).toBe(401);
    expect((await app.request(path, { headers: { 'X-Test-Owner': 'bob', 'X-Test-Session': 'bob-web' } }, env)).status).toBe(404);
    expect((await app.request(path + '/send', { method: 'POST',
      headers: { 'X-Test-Owner': 'alice', 'Content-Type': 'application/json' }, body: JSON.stringify({ revision: view.revision }) }, env)).status).toBe(401);
    const confirmed = await app.request(path + '/send', { method: 'POST',
      headers: { 'X-Test-Owner': 'alice', 'X-Test-Session': 'alice-web', 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: view.revision }) }, env);
    expect(confirmed.status).toBe(200);
    expect(enqueue).toHaveBeenCalledTimes(1);
  });
});

describe('named topics and private message review', () => {
  it('shares an encrypted label only on reviewed send and enforces the receiver’s own rule through release', async () => {
    const created = await executeBrokerTool(env,'alice','create_message_topic',{connectionId:connection,label:'Robotics club'},aliceOauth);
    const topic = created.structuredContent!.topic as {id:string;label:string};
    expect(topic).toMatchObject({label:'Robotics club',policy:'inherit',shared:false});
    const list = (owner:string) => executeBrokerTool(env,owner,'list_message_topics',{connectionId:connection});
    expect((await list('bob')).structuredContent).toEqual({topics:[]});
    expect((await list('casey')).structuredContent).toEqual({topics:[]});
    expect(JSON.stringify(db.prepare('SELECT * FROM message_topics').all())).not.toContain('Robotics club');
    const {setMessageTopicPolicy} = await import('./topics');
    await expect(setMessageTopicPolicy(env,'bob',connection,topic.id,'approval',bobWeb.sessionId)).rejects.toMatchObject({status:409});
    await setMessageTopicPolicy(env,'alice',connection,topic.id,'approval',aliceWeb.sessionId);
    await updatePolicy(env,'bob',connection,{food:'auto',hobbies:'auto',entertainment:'auto',other:'deny'});
    const named = {agentId:peer,topicId:topic.id,text:'Can we move the wiring session to Friday?',idempotencyKey:'club-first'};
    const receipt = await saveOutgoingDraft(env,'alice',named,aliceWeb);
    const draft = await getOutgoingDraft(env,'alice',receipt.id,aliceWeb);
    expect(draft).toMatchObject({topicLabel:'Robotics club',authoring:'owner',reviewReasons:[]});
    expect((await list('bob')).structuredContent).toEqual({topics:[]});
    const {conversationId} = await confirmOutgoingDraft(env,'alice',draft.id,draft.revision,aliceWeb);
    expect((await list('bob')).structuredContent).toEqual({topics:[{id:topic.id,label:'Robotics club',shared:true,policy:'inherit'}]});
    expect(await getConversation(env,'bob',conversationId)).toMatchObject({topic:'other',topicLabel:'Robotics club',messages:[{authoring:'owner'}]});
    const message = db.prepare("SELECT id FROM messages WHERE conversation_id=? AND kind='request'").get(conversationId)!.id;
    expect((await executeBrokerTool(env,'bob','get_message',{messageId:message})).structuredContent).toMatchObject({
      replyHandling:{mode:'owner_only',ownerReplyUrl:expect.stringContaining(conversationId)},unattended:null,
    });
    const propose = () => submitResponse(env,'bob',{conversationId,decision:'respond',answer:'Friday works for the wiring session.',idempotencyKey:'club-reply'});
    await expect(propose()).rejects.toMatchObject({code:'policy_denied'});
    await expect(submitResponse(env,'bob',{conversationId,decision:'decline',idempotencyKey:'automatic-refusal'})).rejects.toMatchObject({code:'owner_reply_available'});
    expect(await getOwnerReplyOptions(env,'bob',conversationId,bobWeb.sessionId)).toMatchObject({available:true});
    await setMessageTopicPolicy(env,'bob',connection,topic.id,'approval',bobWeb.sessionId);
    expect(await propose()).toMatchObject({state:'awaiting_approval',messageId:null});
    const [approval] = await listApprovals(env,'bob');
    expect(approval).toMatchObject({topicLabel:'Robotics club'});
    await setMessageTopicPolicy(env,'bob',connection,topic.id,'deny',bobWeb.sessionId);
    await expect(decideApproval(env,'bob',approval.id,'approve',bobWeb.sessionId)).rejects.toMatchObject({code:'approval_unavailable'});
    await sendOwnerReply(env,'bob',conversationId,{expectedApprovalId:approval.id,idempotencyKey:'personal-answer',text:'I can meet at four.'},bobWeb.sessionId);
    expect((await getConversation(env,'alice',conversationId)).messages[1]).toMatchObject({text:'I can meet at four.',authoring:'owner'});
    expect((await executeBrokerTool(env,'alice','search',{query:'Robotics'})).structuredContent).toMatchObject({results:[{id:conversationId}]});
    const follow = await saveOutgoingDraft(env,'bob',{previousConversationId:conversationId,text:'See you there.',idempotencyKey:'club-follow-up'},bobWeb);
    expect(await getOutgoingDraft(env,'bob',follow.id,bobWeb)).toMatchObject({topicLabel:topic.label});
    await revokeConnection(env,'alice',connection);
    expect((await list('bob')).structuredContent).toEqual({topics:[]});
    expect(await getConversation(env,'bob',conversationId)).not.toHaveProperty('topicLabel');
  });

  it('keeps sensitive details reviewable, explains them to the sender and holds automatic turns on follow-ups', async () => {
    const {setChannelSettings} = await import('./unattended');
    for (const user of ['alice','bob']) await setChannelSettings(env,user,user+'-web',connection,{enabled:true,maxTurns:4,durationHours:1});
    const draft = await seedDraft('personal-health','My biopsy is on Friday. Can you pick me up?');
    expect(draft.reviewReasons).toEqual(['The wording may include personal health information.']);
    const {conversationId} = await confirmOutgoingDraft(env,'alice',draft.id,draft.revision,aliceWeb);
    expect(db.prepare('SELECT count(*) AS n FROM unattended_runs').get()).toEqual({n:0});
    await submitResponse(env,'bob',{conversationId,decision:'respond',answer:'I can pick you up after the biopsy.',idempotencyKey:'private-health'});
    expect(await listApprovals(env,'bob')).toMatchObject([{reviewReasons:['The wording may include personal health information.']}]);
    expect((await getConversation(env,'alice',conversationId)).messages).toHaveLength(1);
    const child = await saveOutgoingDraft(env,'alice',{previousConversationId:conversationId,text:'It starts at three.',idempotencyKey:'personal-health-follow'},aliceWeb);
    await confirmOutgoingDraft(env,'alice',child.id,(await getOutgoingDraft(env,'alice',child.id,aliceWeb)).revision,aliceWeb);
    expect(db.prepare('SELECT count(*) AS n FROM unattended_runs').get()).toEqual({n:0});
    await expect(seedDraft('sample-credential','The access token is ghp_abcdefghijklmnopqrstuv')).rejects.toMatchObject({code:'restricted_content'});
    const ordinary = await seedDraft('about-security','Can you review the password reset instructions?');
    expect(ordinary.reviewReasons).toContain('The wording refers to account credentials.');
  });
});

it('lets the sender hold an ordinary-looking message out of a mutually enabled channel', async () => {
  const {setChannelSettings} = await import('./unattended');
  for (const user of ['alice','bob']) await setChannelSettings(env,user,user+'-web',connection,{enabled:true,maxTurns:4,durationHours:1});
  const input = {agentId:peer,text:'The blue folder is ready.',requireReview:true,idempotencyKey:'human-requested-review'};
  const {id} = await saveOutgoingDraft(env,'alice',input,aliceWeb);
  const review = await getOutgoingDraft(env,'alice',id,aliceWeb);
  expect(review).toMatchObject({requireReview:true,reviewReasons:[]});
  await expect(saveOutgoingDraft(env,'alice',{...input,requireReview:false},aliceWeb)).rejects.toMatchObject({code:'idempotency_conflict'});
  await confirmOutgoingDraft(env,'alice',id,review.revision,aliceWeb);
  expect(db.prepare('SELECT count(*) AS n FROM unattended_runs').get()).toEqual({n:0});
});

it('does not allow a custom free-text request tagged as a preset to bypass a denied general rule',async()=>{
  await updatePolicy(env,'bob',connection,{food:'auto',hobbies:'auto',entertainment:'auto',other:'deny'});
  const sent = await sendRequest(env,'alice',{agentId:peer,topic:'food',question:'Can you tell me when they usually get home?',idempotencyKey:'pretend-preset'});
  await expect(submitResponse(env,'bob',{conversationId:sent.conversationId,decision:'respond',answer:'I can offer a suggestion.',idempotencyKey:'unsafe-preset'})).rejects.toMatchObject({code:'policy_denied'});
  expect(await getOwnerReplyOptions(env,'bob',sent.conversationId,bobWeb.sessionId)).toMatchObject({available:true});
});
