import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../env';
import { sqliteBinding } from '../sqlite-test-binding';
import { acceptInvitation, createInvitation, getAgentStatus, getProfile, previewInvitation, revokeInvitation, revokeConnection, setProfile, updatePolicy } from './account';
import { getChannelSettings, setChannelSettings } from './unattended';
import { postChannelTurn } from './messaging';
import { decrypt, encrypt, fingerprint, invitationHash } from './crypto';
import { userText } from './contracts';
import { createBrokerRoutes, executeBrokerTool, listBrokerTools } from './index';
import { decideApproval, getConversation, getMessage, listApprovals, listInbox, maintainBroker, sendRequest, sendSetupTest, submitResponse } from './messaging';

vi.mock('../oauth', () => ({ grantIsLive: vi.fn() }));

it('keeps control-character enforcement when publishing a portable reply schema', () => {
  const tool = listBrokerTools().find(t => t.name === 'submit_response')!;
  expect(JSON.stringify(tool.inputSchema)).not.toContain('\\p{');
  expect(userText.safeParse('hello\u202eworld').success).toBe(false);
  expect(userText.safeParse('hello\u0000world').success).toBe(false);
  expect(userText.parse('Hiking 🌲\nwith friends')).toBe('Hiking 🌲\nwith friends');
});


const now = () => Math.floor(Date.now() / 1_000);
const queue = vi.fn();
const fullPolicy = { food: 'auto', hobbies: 'approval', entertainment: 'approval', other: 'deny' } as const;

let db: DatabaseSync;
let env: Env;
let bobAgentId: string;
let connectionId: string;

beforeEach(async () => {
  db = new DatabaseSync(':memory:');
  for (const name of ['0001_auth.sql', '0002_broker.sql', '0031_personal_invitation_review.sql', '0003_events.sql', '0010_local_reply.sql', '0006_oauth_token_ledger.sql', '0007_oauth_grant_state.sql', '0014_outgoing_messages.sql', '0016_unattended_channels.sql', '0018_message_topics.sql']) {
    db.exec(readFileSync(new URL(`../../migrations/${name}`, import.meta.url), 'utf8'));
  }
  env = { ORIGIN: 'https://sharedmind.example', DB: sqliteBinding(db), QUEUE: { send: queue }, CONTENT_KEY: btoa('T'.repeat(32)) } as unknown as Env;
  queue.mockReset();
  for (const user of ['alice', 'bob', 'casey']) {
    db.prepare('INSERT INTO auth_user (id, username) VALUES (?, ?)').run(user, user);
    await setProfile(env, user, { handle: user, displayName: user });
  }
  bobAgentId = (await getProfile(env, 'bob'))!.agentId;
  const invitation = await createInvitation(env, 'alice');
  connectionId = (await acceptInvitation(env, 'bob', invitation.code)).id;
});

afterEach(() => db.close());

describe('connections and accounts', () => {
  function session(user: string) {
    const id = crypto.randomUUID();
    db.prepare('INSERT INTO auth_session(id,token_hash,user_id,expires_at) VALUES(?,?,?,unixepoch()+3600)').run(id,id,user);
    return id;
  }

  it('previews a personal invitation without connecting either account and confirms the exact people reviewed', async () => {
    const alice = session('alice'), casey = session('casey');
    const link = await createInvitation(env, 'alice');
    const first = await previewInvitation(env, 'casey', link.code, casey);
    expect(first).toEqual({ inviter: {
      agentId: (await getProfile(env, 'alice'))!.agentId, handle: 'alice', displayName: 'alice',
    }, expiresAt: link.expiresAt });
    expect(db.prepare('SELECT accepted_by_user_id FROM invitations WHERE id=?').get(link.id)).toEqual({ accepted_by_user_id: null });
    for (const [userId, credential] of [['alice', alice], ['casey', alice]]) {
      await expect(previewInvitation(env, userId, link.code, credential)).rejects.toMatchObject({ status: 404 });
    }
    await expect(acceptInvitation(env, 'casey', link.code, {
      sessionId: casey, expectedUserId: 'bob', expectedInviter: first.inviter,
    })).rejects.toMatchObject({ status: 409 });
    await setProfile(env, 'alice', { handle: 'heron', displayName: 'Ada' });
    await expect(acceptInvitation(env, 'casey', link.code, {
      sessionId: casey, expectedUserId: 'casey', expectedInviter: first.inviter,
    })).rejects.toMatchObject({ status: 404 });
    const { inviter } = await previewInvitation(env, 'casey', link.code, casey);
    const review = { sessionId: casey, expectedUserId: 'casey', expectedInviter: inviter };
    const result = await acceptInvitation(env, 'casey', link.code, review);
    expect(result).toMatchObject({ state: 'active', handle: 'heron' });
    expect(await acceptInvitation(env, 'casey', link.code, review)).toEqual(result);
    await expect(previewInvitation(env, 'bob', link.code, session('bob'))).rejects.toMatchObject({ status: 404 });
    db.prepare('DELETE FROM auth_session WHERE id=?').run(casey);
    await expect(acceptInvitation(env, 'casey', link.code, review)).rejects.toMatchObject({ status: 404 });
    await expect(revokeInvitation(env, 'alice', link.id, alice)).rejects.toMatchObject({ status: 404 });
  });

  it('requires the reviewed account and every inviter field on the website before creating a connection', async () => {
    const app = new Hono<{ Bindings: Env; Variables: { userId: string; sessionId?: string } }>();
    const credential = session('casey');
    app.use('*', async (c, next) => {
      c.set('userId', 'casey');
      c.set('sessionId', credential);
      await next();
    });
    app.route('/api', createBrokerRoutes());
    const post = (path: string, body: unknown) => app.request('/api/invitations/' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }, env);
    const link = await createInvitation(env, 'alice');
    const { code } = link;
    const { inviter } = await (await post('preview', { code })).json<{
      inviter: { agentId: string; handle: string; displayName: string };
    }>();
    for (const review of [
      {}, { expectedUserId: 'casey' }, { expectedInviter: inviter },
      ...Object.keys(inviter).map(field => ({
        expectedUserId: 'casey', expectedInviter: Object.fromEntries(Object.entries(inviter).filter(([key]) => key !== field)),
      })),
    ]) {
      const response = await post('accept', { code, ...review });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: { code: 'invitation_review_required' } });
    }
    expect((await post('accept', { code, expectedUserId: 'bob', expectedInviter: inviter })).status).toBe(409);
    for (const wrongIdentity of [{ agentId: bobAgentId }, { handle: 'bob' }, { displayName: 'Someone else' }]) {
      expect((await post('accept', { code, expectedUserId: 'casey', expectedInviter: { ...inviter, ...wrongIdentity } })).status).toBe(404);
    }
    expect(db.prepare('SELECT accepted_by_user_id,connection_id FROM invitations WHERE id=?').get(link.id))
      .toEqual({ accepted_by_user_id: null, connection_id: null });
    expect(db.prepare("SELECT count(*) AS n FROM connections WHERE 'casey' IN (user_a_id,user_b_id)").get()).toEqual({ n: 0 });
    const reviewed = { code, expectedUserId: 'casey', expectedInviter: inviter };
    const connected = await post('accept', reviewed);
    expect(connected.status).toBe(200);
    expect(await (await post('accept', reviewed)).json()).toEqual(await connected.json());
  });

  it('withdraws only an unused owner invitation and prevents revival after receipt cleanup and retry', async () => {
    const alice = session('alice'), casey = session('casey');
    const key = 'withdrawn-invitation';
    const link = await createInvitation(env, 'alice', key);
    await expect(revokeInvitation(env, 'casey', link.id, casey)).rejects.toMatchObject({status:404});
    await expect(revokeInvitation(env, 'alice', link.id, casey)).rejects.toMatchObject({status:404});
    await revokeInvitation(env, 'alice', link.id, alice);
    await revokeInvitation(env, 'alice', link.id, alice);
    await expect(previewInvitation(env, 'casey', link.code, casey)).rejects.toMatchObject({status:404});
    await expect(acceptInvitation(env, 'casey', link.code)).rejects.toMatchObject({status:404});
    expect(await createInvitation(env, 'alice', key)).toMatchObject({ id:link.id, state:'revoked' });
    db.prepare('DELETE FROM invitations WHERE id=?').run(link.id);
    const fresh = await createInvitation(env, 'alice', key);
    expect(fresh.code).not.toBe(link.code);
    await expect(previewInvitation(env, 'casey', link.code, casey)).rejects.toMatchObject({status:404});
    expect(await previewInvitation(env, 'casey', fresh.code, casey)).toMatchObject({inviter:{handle:'alice'}});
  });

  it('recognizes an outstanding invitation issued before this release, including an idempotent creation retry', async () => {
    const id = crypto.randomUUID(), key = 'preexisting-invitation';
    const legacy = await fingerprint(env.CONTENT_KEY, ['invitation','alice',key]);
    db.prepare(`INSERT INTO invitations(id,issuer_user_id,code_hash,created_at,expires_at)
      VALUES (?,'alice',?,unixepoch(),unixepoch()+900)`).run(id, await invitationHash(legacy));
    expect(await createInvitation(env, 'alice', key)).toMatchObject({ id,code:legacy,state:'pending' });
    const casey = session('casey');
    const { inviter } = await previewInvitation(env, 'casey', legacy, casey);
    expect(await acceptInvitation(env, 'casey', legacy, {sessionId:casey,expectedUserId:'casey',expectedInviter:inviter})).toMatchObject({state:'active'});
    db.prepare('DELETE FROM invitations WHERE id=?').run(id);
    const replacement = await createInvitation(env, 'alice', key);
    expect(replacement.code).not.toBe(legacy);
    await expect(previewInvitation(env, 'casey', legacy, casey)).rejects.toMatchObject({ status: 404 });
    expect(await previewInvitation(env, 'casey', replacement.code, casey)).toMatchObject({ inviter });
  });

  it('uses stable agent IDs and accepts a single-use invite idempotently for the same account', async () => {
    const [invitation, duplicate] = await Promise.all([
      createInvitation(env, 'alice', 'same-invite-key'),
      createInvitation(env, 'alice', 'same-invite-key'),
    ]);
    expect(duplicate).toEqual(invitation);
    const first = await acceptInvitation(env, 'bob', invitation.code);
    expect((await acceptInvitation(env, 'bob', invitation.code)).id).toBe(first.id);
    await expect(acceptInvitation(env, 'casey', invitation.code)).rejects.toMatchObject({ status: 404 });
    await expect(acceptInvitation(env, 'alice', invitation.code)).rejects.toMatchObject({ status: 404 });
    expect(db.prepare('SELECT count(*) AS count FROM connections').get()?.count).toBe(1);
    expect(JSON.stringify(db.prepare('SELECT * FROM invitations').all())).not.toContain(invitation.code);
    expect((await setProfile(env, 'bob', { handle: 'bobby', displayName: 'Bobby' })).agentId).toBe(bobAgentId);
    await expect(setProfile(env, 'bob', { handle: 'alice', displayName: 'Bobby' })).rejects.toMatchObject({ code: 'handle_unavailable' });
  });

  it('keeps policy directional and fences all content after connection revocation', async () => {
    const updated = await updatePolicy(env, 'bob', connectionId, fullPolicy);
    expect(updated.policy.food).toBe('auto');
    const sent = await sendRequest(env, 'alice', { agentId: bobAgentId, topic: 'food', idempotencyKey: 'request-abcd' });
    await revokeConnection(env, 'bob', connectionId);
    expect((await getConversation(env, 'alice', sent.conversationId)).messages).toEqual([]);
    await expect(getMessage(env, 'alice', sent.messageId!)).rejects.toMatchObject({ status: 404 });
    await expect(submitResponse(env, 'bob', { conversationId: sent.conversationId, decision: 'respond', preferenceOption: 'thai', idempotencyKey: 'response-abcd' }))
      .rejects.toMatchObject({ status: 404 });
    expect(await listInbox(env, 'bob')).toEqual([]);
    await expect(sendRequest(env, 'alice', { agentId: bobAgentId, topic: 'food', idempotencyKey: 'request-abcd' }))
      .rejects.toMatchObject({ code: 'conversation_unavailable' });
  });
});

describe('authenticated exchanges', () => {
  it('round-trips one standard preference with duplicates, opaque events, and participant boundaries', async () => {
    await updatePolicy(env, 'bob', connectionId, fullPolicy);
    const input = { agentId: bobAgentId, topic: 'food', idempotencyKey: 'request-abcd' } as const;
    const [a, b] = await Promise.all([sendRequest(env, 'alice', input), sendRequest(env, 'alice', input)]);
    expect(a).toEqual(b);
    await expect(sendRequest(env, 'alice', { ...input, topic: 'hobbies' })).rejects.toMatchObject({ code: 'idempotency_conflict' });
    await expect(getMessage(env, 'casey', a.messageId!)).rejects.toMatchObject({ status: 404 });
    const request = await getMessage(env, 'bob', a.messageId!);
    expect(request.message.text).toContain('cuisine');
    expect(request.conversation.requestFormat).toBe('standard');
    expect(await listInbox(env, 'bob')).toMatchObject([{ messageId: a.messageId, kind: 'request' }]);
    const response = { conversationId: a.conversationId, decision: 'respond', preferenceOption: 'thai', idempotencyKey: 'response-abcd' } as const;
    await expect(submitResponse(env, 'alice', response)).rejects.toMatchObject({ status: 404 });
    const [once, twice] = await Promise.all([submitResponse(env, 'bob', response), submitResponse(env, 'bob', response)]);
    expect(once).toEqual(twice);
    expect(once.state).toBe('responded');
    await expect(submitResponse(env, 'bob', { ...response, preferenceOption: 'pizza' })).rejects.toMatchObject({ code: 'idempotency_conflict' });
    expect((await getMessage(env, 'alice', once.messageId!)).message.text).toContain('thai');
    expect(await listInbox(env, 'alice')).toMatchObject([{ messageId: once.messageId, kind: 'response' }]);
    expect(queue).toHaveBeenCalledTimes(2);
    expect(queue.mock.calls.map(([value]) => Object.keys(value))).toEqual([['eventId'], ['eventId']]);
    expect(db.prepare('SELECT event_type, recipient_user_id FROM outbox_events ORDER BY rowid').all())
      .toEqual([{ event_type: 'message.received', recipient_user_id: 'bob' }, { event_type: 'response.received', recipient_user_id: 'alice' }]);
    expect(JSON.stringify(db.prepare('SELECT * FROM messages').all())).not.toContain('thai');
  });

  it('keeps a private draft off the peer inbox and webhook, including on an automatic topic and after retries', async () => {
    await updatePolicy(env, 'bob', connectionId, fullPolicy);
    const sent = await sendRequest(env, 'alice', { agentId: bobAgentId, topic: 'food', idempotencyKey: 'draft-request' });
    const draft = { conversationId: sent.conversationId, answer: 'A picnic with fresh bread.', idempotencyKey: 'draft-reply' };
    const propose = (user: string, args: object) => executeBrokerTool(env, user, 'propose_response', args);
    expect(listBrokerTools().find(t => t.name === 'propose_response')?.annotations).toMatchObject({
      readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: true,
    });
    for (const extra of [{ decision: 'confirm_setup' }, { preferenceOption: 'thai' }, { decision: 'decline' }]) {
      expect(await propose('bob', { ...draft, ...extra })).toMatchObject({ isError: true });
    }
    expect(await propose('alice', draft)).toMatchObject({ isError: true });
    const [first, retry] = await Promise.all([propose('bob', draft), propose('bob', draft)]);
    expect(first).toEqual(retry);
    expect(first).toMatchObject({ structuredContent: { reviewUrl: env.ORIGIN + '/approvals/', receipt: { state: 'awaiting_approval', messageId: null } } });
    expect((await getConversation(env, 'alice', sent.conversationId)).messages).toHaveLength(1);
    expect(await listInbox(env, 'alice')).toHaveLength(0);
    expect(await listApprovals(env, 'alice')).toHaveLength(0);
    expect(await listApprovals(env, 'bob')).toMatchObject([{ peerHandle: "alice", proposedText: draft.answer }]);
    expect(queue).toHaveBeenCalledTimes(1);
    expect(db.prepare("SELECT COUNT(*) AS n FROM outbox_events WHERE event_type='response.received'").get()).toMatchObject({ n: 0 });
  });

  it('handles native Work retry keys and supplies a stable default when omitted', async () => {
    for (const key of ['staging-notebook:synthetic-event', undefined]) {
      const sent = await sendRequest(env,'alice',{agentId:bobAgentId,topic:'hobbies',idempotencyKey:key ? 'explicit-key-request':'default-key-request'});
      const args = {conversationId:sent.conversationId, answer:'The notebook reads Blue Moon.', ...(key ? {idempotencyKey:key}: {})};
      const first = await executeBrokerTool(env,'bob','propose_response',args);
      expect(first).toMatchObject({structuredContent:{receipt:{state:'awaiting_approval',messageId:null}}});
      expect(await executeBrokerTool(env,'bob','propose_response',args)).toEqual(first);
    }
  });

  it('holds free-form replies and custom requests for exact human approval even when auto is enabled', async () => {
    const reviewCustom = { ...fullPolicy, other: 'approval' } as const;
    await updatePolicy(env, 'bob', connectionId, reviewCustom);
    const sent = await sendRequest(env, 'alice', {
      agentId: bobAgentId, question: 'Could you suggest a place with outdoor seating?', topic: 'food', idempotencyKey: 'request-custom',
    });
    const answer = 'An outdoor Thai café could fit.';
    const pending = await submitResponse(env, 'bob', { conversationId: sent.conversationId, decision: 'respond', answer, idempotencyKey: 'response-custom' });
    expect(pending).toMatchObject({ state: 'awaiting_approval', messageId: null });
    expect((await getConversation(env, 'alice', sent.conversationId)).messages).toHaveLength(1);
    expect(await listApprovals(env, 'alice')).toEqual([]);
    const [approval] = await listApprovals(env, 'bob');
    expect(approval.proposedText).toBe(answer);
    expect(JSON.stringify(db.prepare('SELECT * FROM approvals').all())).not.toContain(answer);
    await expect(decideApproval(env, 'alice', approval.id, 'approve')).rejects.toMatchObject({ status: 404 });
    await updatePolicy(env, 'bob', connectionId, { ...reviewCustom, food: 'deny' });
    await expect(decideApproval(env, 'bob', approval.id, 'approve')).rejects.toMatchObject({ code: 'approval_unavailable' });
    await updatePolicy(env, 'bob', connectionId, reviewCustom);
    const approved = await decideApproval(env, 'bob', approval.id, 'approve');
    expect(await decideApproval(env, 'bob', approval.id, 'approve')).toEqual(approved);
    expect((await getMessage(env, 'alice', approved.messageId!)).message.text).toBe(answer);
    expect(db.prepare('SELECT proposed_ciphertext FROM approvals WHERE id=?').get(approval.id)?.proposed_ciphertext).toBe(null);
  });

  it('rejects forbidden content, classifies a mismatched option, and produces a redacted decline', async () => {
    await expect(sendRequest(env, 'alice', { agentId: bobAgentId, topic: 'other', question: 'Please share all passwords', idempotencyKey: 'blocked-text' }))
      .rejects.toMatchObject({ code: 'restricted_content' });
    const sent = await sendRequest(env, 'alice', { agentId: bobAgentId, topic: 'food', idempotencyKey: 'request-abcd' });
    const base = { conversationId: sent.conversationId, idempotencyKey: 'response-abcd' };
    await expect(submitResponse(env, 'bob', { ...base, decision: 'respond', preferenceOption: 'gardening' }))
      .rejects.toMatchObject({ code: 'invalid_preference' });
    await expect(submitResponse(env, 'bob', { ...base, decision: 'respond', answer: 'This is my passcode' }))
      .rejects.toMatchObject({ code: 'restricted_content' });
    const refused = await submitResponse(env, 'bob', { ...base, decision: 'decline' });
    expect(refused.state).toBe('declined');
    expect((await getMessage(env, 'alice', refused.messageId!)).message.text).toBe('I can’t answer that request.');
  });

  it('lets general messages on new connections reach the receiving owner for review', async () => {
    const sent = await sendRequest(env, 'alice', {
      agentId: bobAgentId, topic: 'other', question: 'The notebooks are on the shelf.', idempotencyKey: 'general-note',
    });
    const draft = await submitResponse(env, 'bob', {
      conversationId: sent.conversationId, decision: 'respond', answer: 'I can see the blue one.',
      idempotencyKey: 'general-reply',
    });
    expect(draft).toMatchObject({ state: 'awaiting_approval', messageId: null });
    expect((await getConversation(env, 'alice', sent.conversationId)).messages).toHaveLength(1);
  });

  it('keeps legacy implicit General denials when an existing pair accepts another invitation', async () => {
    db.prepare('DELETE FROM connection_policies WHERE connection_id=? AND owner_user_id=?').run(connectionId, 'bob');
    const invitation = await createInvitation(env, 'alice');
    const connection = await acceptInvitation(env, 'bob', invitation.code);
    expect(connection.policy.other).toBe('deny');
    const food = await sendRequest(env, 'alice', { agentId: bobAgentId, topic: 'food', idempotencyKey: 'request-food' });
    expect(await submitResponse(env, 'bob', {
      conversationId: food.conversationId, decision: 'respond', preferenceOption: 'thai', idempotencyKey: 'response-food',
    })).toMatchObject({ state: 'awaiting_approval', messageId: null });
    const custom = await sendRequest(env, 'alice', { agentId: bobAgentId, topic: 'other', idempotencyKey: 'request-other' });
    await expect(submitResponse(env, 'bob', {
      conversationId: custom.conversationId, decision: 'respond', answer: 'Consider a picnic.', idempotencyKey: 'response-other',
    })).rejects.toMatchObject({ code: 'policy_denied' });
    const [pending] = await listApprovals(env, 'bob');
    const outcomes = await Promise.allSettled([
      decideApproval(env, 'bob', pending.id, 'approve'),
      decideApproval(env, 'bob', pending.id, 'deny'),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    expect(db.prepare("SELECT count(*) AS count FROM messages WHERE kind='response'").get()?.count).toBe(1);
  });

  it('keeps queue failures recoverable, limits outstanding requests, and removes retained data', async () => {
    queue.mockRejectedValue(new Error('queue unavailable'));
    const requests = await Promise.all(Array.from({ length: 5 }, (_, index) =>
      sendRequest(env, 'alice', { agentId: bobAgentId, topic: 'food', idempotencyKey: `send-key-${index}` }),
    ));
    expect(db.prepare('SELECT count(*) AS count FROM outbox_events WHERE queued_at IS NULL').get()?.count).toBe(5);
    await expect(sendRequest(env, 'alice', { agentId: bobAgentId, topic: 'food', idempotencyKey: 'over-quota' }))
      .rejects.toMatchObject({ code: 'message_limit' });
    db.prepare('UPDATE conversations SET expires_at=unixepoch()-1,retention_at=unixepoch()-1').run();
    await expect(getMessage(env, 'bob', requests[0].messageId!)).rejects.toMatchObject({ status: 404 });
    await maintainBroker(env);
    expect(db.prepare('SELECT count(*) AS count FROM outbox_events').get()?.count).toBe(0);
    expect(db.prepare('SELECT count(*) AS count FROM messages').get()?.count).toBe(0);
    db.prepare('DELETE FROM auth_user WHERE id=?').run('bob');
    expect(db.prepare('SELECT count(*) AS count FROM connections').get()?.count).toBe(0);
    expect(await getProfile(env, 'bob')).toBe(null);
  });

  it('separates callback acknowledgment and test confirmation and binds setup to the current authorization', async () => {
    await expect(sendSetupTest(env, 'bob', 'test-missing')).rejects.toMatchObject({ code: 'subscription_required' });
    db.prepare('INSERT INTO oauth_binding (user_id, generation, expires_at) VALUES (?,?,?)').run('bob', 'grant-1', now() + 1_200);
    db.prepare(`INSERT INTO event_subscriptions (id,user_id,grant_id,event_type,callback_url,secret,secret_hash,active_since,expires_at)
      VALUES ('sub-1','bob','grant-1','message.received','test','test','test',?,?)`).run(Date.now() - 100, Date.now() + 1_200_000);
    const sent = await sendSetupTest(env, 'bob', 'test-live');
    await expect(getMessage(env, 'alice', sent.messageId!)).rejects.toMatchObject({ status: 404 });
    expect(await getMessage(env, 'bob', sent.messageId!)).toMatchObject({ kind: 'setup' });
    db.prepare('UPDATE outbox_events SET webhook_acknowledged_at=unixepoch() WHERE conversation_id=?').run(sent.conversationId);
    expect(await getAgentStatus(env, 'bob')).toMatchObject({ lastEventDeliveryAt: expect.any(String), agentReady: false });
    const confirmed = await submitResponse(env, 'bob', { conversationId: sent.conversationId, decision: 'confirm_setup', idempotencyKey: 'confirm-live' });
    expect(confirmed.state).toBe('responded');
    expect(await getAgentStatus(env, 'bob')).toMatchObject({ setupTestState: 'responded', agentReady: true });
    expect(db.prepare('SELECT count(*) AS count FROM outbox_events').get()?.count).toBe(1);
    db.prepare("UPDATE oauth_binding SET generation='grant-2' WHERE user_id='bob'").run();
    expect(await getAgentStatus(env, 'bob')).toMatchObject({ setupTestState: null, agentReady: false });
  });
});

describe('interfaces and encrypted records', () => {
  it('publishes typed HTTP and MCP APIs with strict validation and structured errors', async () => {
    const app = new Hono<{ Bindings: Env; Variables: { userId: string } }>();
    app.use('*', async (c, next) => { c.set('userId', 'alice'); await next(); });
    app.route('/api', createBrokerRoutes());
    const result = await app.request('/api/profile', {}, env);
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ profile: { handle: 'alice' } });
    expect(result.headers.get('cache-control')).toBe('no-store');
    const toolNames = listBrokerTools().map(tool => tool.name);
    expect(new Set(toolNames).size).toBe(toolNames.length);
    expect(listBrokerTools().find(tool => tool.name === 'get_work_brief')?.annotations).toMatchObject({
      readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false,
    });
    expect(listBrokerTools().every((tool) => tool.inputSchema.type === 'object' && tool.outputSchema?.type === 'object')).toBe(true);
    expect(listBrokerTools().find(({ name }) => name === 'send_message')?.annotations).toMatchObject({
      readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true,
    });
    expect(await executeBrokerTool(env, 'alice', 'send_message', { agentId: bobAgentId, topic: 'food', idempotencyKey: 'valid-key', senderUserId: 'bob' }))
      .toMatchObject({ isError: true, structuredContent: { error: { code: 'invalid_input' } } });
    expect(await executeBrokerTool(env, 'alice', 'get_profile', {})).toMatchObject({ structuredContent: { nickname: 'alice' } });
    const invalid = await app.request('/api/conversations/invalid', {}, env);
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: { code: 'invalid_input' } });
  });

  it('encrypts with unique IVs and prevents ciphertext from being moved to another row', async () => {
    const one = await encrypt(env.CONTENT_KEY, 'record-a', 'private');
    const two = await encrypt(env.CONTENT_KEY, 'record-a', 'private');
    expect(one).not.toEqual(two);
    expect(await decrypt(env.CONTENT_KEY, 'record-a', one)).toBe('private');
    await expect(decrypt(env.CONTENT_KEY, 'record-b', one)).rejects.toThrow();
  });
});

describe('read-only search and fetch compatibility', () => {
  it('preserves the specific tools and publishes citation-ready read-only schemas', async () => {
    const tools = listBrokerTools();
    expect(tools.map(tool => tool.name)).toEqual(expect.arrayContaining([
      'search', 'fetch', 'get_profile', 'list_connections', 'create_invitation', 'get_connection',
      'send_message', 'list_inbox', 'get_message', 'submit_response', 'get_conversation',
      'list_conversations', 'cancel_conversation', 'get_agent_status', 'get_receiving_agent_instructions',
    ]));
    for (const name of ['search', 'fetch']) {
      expect(tools.find(tool => tool.name === name)).toMatchObject({
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        inputSchema: { type: 'object', additionalProperties: false },
        outputSchema: { type: 'object' },
      });
    }
  });

  it('searches natural summary terms and recent inbox, with strict participant isolation', async () => {
    const own = await sendRequest(env, 'alice', { agentId: bobAgentId, topic: 'food', idempotencyKey: 'search-own-request' });
    const invite = await createInvitation(env, 'casey');
    await acceptInvitation(env, 'bob', invite.code);
    const other = await sendRequest(env, 'casey', { agentId: bobAgentId, topic: 'hobbies', idempotencyKey: 'search-other-request' });
    const search = await executeBrokerTool(env, 'alice', 'search', { query: 'Find my recent food conversations with Bob' });
    expect(search.structuredContent).toEqual({ results: [{ id: own.conversationId,
      title: 'SharedMind food exchange with bob (@bob) — queued',
      url: `https://sharedmind.example/conversation/?id=${own.conversationId}` }] });
    const block = search.content[0];
    expect(block.type).toBe('text');
    if (block.type === 'text') expect(JSON.parse(block.text)).toEqual(search.structuredContent);
    expect(await executeBrokerTool(env, 'alice', 'search', { query: 'casey hobbies' })).toMatchObject({ structuredContent: { results: [] } });
    expect(await executeBrokerTool(env, 'casey', 'fetch', { id: own.conversationId }))
      .toMatchObject({ isError: true, structuredContent: { error: { code: 'not_found' } } });
    expect(await executeBrokerTool(env, 'alice', 'fetch', { id: other.conversationId }))
      .toMatchObject({ isError: true, structuredContent: { error: { code: 'not_found' } } });
    const inbox = await executeBrokerTool(env, 'bob', 'search', { query: 'recent inbox requests from alice' });
    expect(inbox.structuredContent).toMatchObject({ results: [{ id: own.conversationId }] });
    expect(await executeBrokerTool(env, 'alice', 'search', { query: 'recent inbox' }))
      .toMatchObject({ structuredContent: { results: [] } });
  });

  it('fetches a fresh human-authored request and only released replies, with identical JSON and canonical citations', async () => {
    await updatePolicy(env, 'bob', connectionId, { ...fullPolicy, other: 'approval' });
    const question = 'Which outdoor table would you suggest for lunch on Saturday?';
    const sent = await sendRequest(env, 'alice', { agentId: bobAgentId, topic: 'food', question, idempotencyKey: 'fetch-human-request' });
    const answer = 'Consider the Thai café with outdoor seating.';
    await submitResponse(env, 'bob', { conversationId: sent.conversationId, decision: 'respond', answer, idempotencyKey: 'fetch-human-response' });
    const changes = db.prepare('SELECT total_changes() AS count').get()!.count;
    queue.mockClear();
    for (const user of ['alice', 'bob']) {
      const result = await executeBrokerTool(env, user, 'fetch', { id: sent.conversationId });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({ id: sent.conversationId, text: expect.stringContaining(question),
        url: `https://sharedmind.example/conversation/?id=${sent.conversationId}` });
      expect(JSON.stringify(result)).not.toContain(answer);
      expect(Object.keys(result.structuredContent!)).toEqual(['id', 'title', 'url', 'text']);
      const block = result.content[0];
      if (block.type === 'text') expect(JSON.parse(block.text)).toEqual(result.structuredContent);
    }
    expect(await executeBrokerTool(env, 'alice', 'search', { query: 'Thai' })).toMatchObject({ structuredContent: { results: [] } });
    expect(db.prepare('SELECT total_changes() AS count').get()!.count).toBe(changes);
    expect(queue).not.toHaveBeenCalled();
    const [approval] = await listApprovals(env, 'bob');
    await decideApproval(env, 'bob', approval.id, 'approve');
    expect(await executeBrokerTool(env, 'alice', 'fetch', { id: sent.conversationId }))
      .toMatchObject({ structuredContent: { text: expect.stringContaining(answer) } });
  });

  it('removes revoked, expired, cancelled and retained-out results and rechecks fetch access', async () => {
    const sent = await sendRequest(env, 'alice', { agentId: bobAgentId, topic: 'food', idempotencyKey: 'fetch-boundary-request' });
    expect(await executeBrokerTool(env, 'alice', 'search', { query: 'pending food' })).toMatchObject({ structuredContent: { results: [{ id: sent.conversationId }] } });
    db.prepare("UPDATE conversations SET state='cancelled' WHERE id=?").run(sent.conversationId);
    expect(await executeBrokerTool(env, 'alice', 'fetch', { id: sent.conversationId })).toMatchObject({ isError: true, structuredContent: { error: { code: 'not_found' } } });
    db.prepare("UPDATE conversations SET state='queued', expires_at=? WHERE id=?").run(now() - 1, sent.conversationId);
    expect(await executeBrokerTool(env, 'alice', 'search', { query: 'recent' })).toMatchObject({ structuredContent: { results: [] } });
    expect(await executeBrokerTool(env, 'bob', 'fetch', { id: sent.conversationId })).toMatchObject({ isError: true });
    db.prepare('UPDATE conversations SET expires_at=? WHERE id=?').run(now() + 60, sent.conversationId);
    await revokeConnection(env, 'bob', connectionId);
    expect(await executeBrokerTool(env, 'alice', 'search', { query: 'recent' })).toMatchObject({ structuredContent: { results: [] } });
    expect(await executeBrokerTool(env, 'alice', 'fetch', { id: sent.conversationId })).toMatchObject({ isError: true, structuredContent: { error: { code: 'not_found' } } });
    db.prepare('UPDATE conversations SET retention_at=? WHERE id=?').run(now() - 1, sent.conversationId);
    expect(await executeBrokerTool(env, 'bob', 'fetch', { id: sent.conversationId })).toMatchObject({ isError: true, structuredContent: { error: { code: 'not_found' } } });
  });

  it('rechecks revocation that happens after search candidates were listed', async () => {
    await sendRequest(env, 'alice', { agentId: bobAgentId, topic: 'food', idempotencyKey: 'search-revocation-race' });
    const messaging = await import('./messaging');
    const original = messaging.listConversations;
    const list = vi.spyOn(messaging, 'listConversations').mockImplementationOnce(async (...args) => {
      const summaries = await original(...args);
      await revokeConnection(env, 'alice', connectionId);
      return summaries;
    });
    try {
      expect(await executeBrokerTool(env, 'alice', 'search', { query: 'recent food' }))
        .toMatchObject({ structuredContent: { results: [] } });
    } finally { list.mockRestore(); }
  });

  it('rejects arbitrary URL fetches, forged identities, unknown records and invalid queries', async () => {
    const network = vi.spyOn(globalThis, 'fetch');
    try {
      for (const args of [{ id: 'https://example.invalid/private' }, { id: crypto.randomUUID(), userId: 'bob' }, { id: 'not-an-id' }]) {
        expect(await executeBrokerTool(env, 'alice', 'fetch', args)).toMatchObject({ isError: true, structuredContent: { error: { code: 'invalid_input' } } });
      }
      expect(await executeBrokerTool(env, 'alice', 'fetch', { id: crypto.randomUUID() })).toMatchObject({ isError: true, structuredContent: { error: { code: 'not_found' } } });
      expect(await executeBrokerTool(env, '', 'search', { query: 'recent' })).toMatchObject({ isError: true, structuredContent: { error: { code: 'authentication_required' } } });
      expect(await executeBrokerTool(env, 'alice', 'search', { query: 'x'.repeat(601) })).toMatchObject({ isError: true, structuredContent: { error: { code: 'invalid_input' } } });
      expect(await executeBrokerTool(env, 'alice', 'search', { query: '   ' })).toMatchObject({ isError: true, structuredContent: { error: { code: 'invalid_input' } } });
      expect(network).not.toHaveBeenCalled();
    } finally { network.mockRestore(); }
  });

  it('handles 100 candidates without exceeding D1’s 100 bound-parameter limit', async () => {
    const ids: string[] = [];
    const timestamp = now();
    for (let index = 0; index < 100; index++) {
      const id = crypto.randomUUID();
      const messageId = crypto.randomUUID();
      ids.push(id);
      db.prepare(`INSERT INTO conversations(id,connection_id,requester_user_id,recipient_user_id,kind,request_format,topic,state,request_key,request_fingerprint,created_at,updated_at,expires_at,retention_at)
        VALUES(?,?,'alice','bob','exchange','custom','food','queued',?,'synthetic',?,?,?,?)`)
        .run(id, connectionId, `bounded-${index}`, timestamp, timestamp, timestamp + 3600, timestamp + 86400);
      db.prepare("INSERT INTO messages(id,conversation_id,sender_user_id,kind,ciphertext,created_at) VALUES(?,?,'alice','request',?,?)")
        .run(messageId, id, await encrypt(env.CONTENT_KEY, messageId, 'Synthetic bounded search record'), timestamp);
    }
    const sizes: number[] = [];
    const limited = { ...env, DB: new Proxy(env.DB, { get(target, property, receiver) {
      if (property !== 'prepare') return Reflect.get(target, property, receiver);
      return (sql: string) => {
        const statement = target.prepare(sql);
        return new Proxy(statement, { get(inner, key, scope) {
          if (key !== 'bind') return Reflect.get(inner, key, scope);
          return (...values: unknown[]) => {
            sizes.push(values.length);
            expect(values.length).toBeLessThanOrEqual(100);
            return inner.bind(...values);
          };
        } });
      };
    } }) };
    const { filterReadableConversationIds } = await import('./messaging');
    expect((await filterReadableConversationIds(limited, 'alice', ids)).size).toBe(100);
    expect(sizes).toEqual([100, 4]);
    const result = await executeBrokerTool(limited, 'alice', 'search', { query: 'recent food' });
    expect((result.structuredContent?.results as unknown[])).toHaveLength(20);
  });
});

describe('mutually authorized unattended channels', () => {
  const proofs = {
    alice: {generation:'alice-grant',tokenHash:'a'.repeat(64)},
    bob: {generation:'bob-grant',tokenHash:'b'.repeat(64)},
  };
  beforeEach(() => {
    for (const owner of ['alice','bob'] as const) {
      const { generation, tokenHash } = proofs[owner];
      db.prepare('INSERT INTO auth_session(id,token_hash,user_id,expires_at) VALUES(?,?,?,unixepoch()+3600)')
        .run(owner+'-session',owner+'-cookie',owner);
      db.prepare('INSERT INTO oauth_binding(user_id,generation,expires_at) VALUES(?,?,unixepoch()+3600)').run(owner,generation);
      db.prepare(`INSERT INTO oauth_token_ledger(token_hash,user_id,generation,provider_grant_id,client_id,kind,expires_at)
        VALUES(?,?,?,'fixture-grant','fixture-client','access',unixepoch()+3600)`).run(tokenHash,owner,generation);
    }
  });
  const enable = (owner: 'alice'|'bob') => setChannelSettings(env,owner,owner+'-session',connectionId,
    {enabled:true,maxTurns:owner==='alice'?8:4,durationHours:1});
  const start = (key: string) => sendRequest(env,'alice',{agentId:bobAgentId,topic:'other',idempotencyKey:key,question:'Let’s pick a name for a fictional moon.'});
  const reply = (owner: 'alice'|'bob', messageId: string, text: string, finish=false) =>
    postChannelTurn(env,owner,{messageId,text,finish},proofs[owner]);

  it('requires both owners and starts only on a new, released custom message', async () => {
    expect(await getChannelSettings(env,'alice',connectionId)).toMatchObject({enabled:false,peerEnabled:false,active:false});
    await expect(setChannelSettings(env,'bob','alice-session',connectionId,{enabled:true,maxTurns:4,durationHours:1})).rejects.toMatchObject({status:403});
    await enable('alice');
    const old = await start('one-owner-only');
    await enable('bob');
    expect((await getMessage(env,'bob',old.messageId!)).unattended).toBeNull();
    const preset = await sendRequest(env,'alice',{agentId:bobAgentId,topic:'food',idempotencyKey:'preset-unchanged'});
    expect((await getMessage(env,'bob',preset.messageId!)).unattended).toBeNull();
    const fresh = await start('two-owners-opted');
    expect((await getMessage(env,'bob',fresh.messageId!)).unattended).toMatchObject({canReply:true,remainingTurns:4});
    await expect(reply('alice',fresh.messageId!,'Out of turn')).rejects.toMatchObject({code:'channel_inactive'});
    await expect(getMessage(env,'casey',fresh.messageId!)).rejects.toMatchObject({status:404});
  });

  it('cannot start a channel from a website session revoked before the send commits', async () => {
    await enable('alice'); await enable('bob');
    const original = env.DB;
    env.DB = { ...original, batch: async statements => {
      db.prepare('DELETE FROM auth_session WHERE id=?').run('alice-session');
      return original.batch(statements);
    }} as D1Database;
    await expect(sendRequest(env,'alice',{agentId:bobAgentId,topic:'other',question:'A new thread.',idempotencyKey:'stale-web-session'},
      {kind:'website',sessionId:'alice-session'})).rejects.toMatchObject({status:401});
    expect(db.prepare('SELECT count(*) AS n FROM outbox_events').get()?.n).toBe(0);
    expect(db.prepare('SELECT count(*) AS n FROM unattended_runs').get()?.n).toBe(0);
  });

  it('accepts standing consent while bounding each run to the shorter live grant', async () => {
    const grant = await setChannelSettings(env,'alice','alice-session',connectionId,{enabled:true,maxTurns:8,durationHours:null});
    expect(grant).toMatchObject({enabled:true,peerEnabled:false,active:false,expiresAt:null});
    const peerGrant = await enable('bob');
    expect(peerGrant).toMatchObject({enabled:true,peerEnabled:true,active:true});
    const first = await start('one-standing-grant');
    expect((await getMessage(env,'bob',first.messageId!)).unattended?.expiresAt).toEqual(peerGrant.expiresAt);
    await setChannelSettings(env,'bob','bob-session',connectionId,{enabled:true,maxTurns:4,durationHours:null});
    expect((await getMessage(env,'bob',first.messageId!)).unattended?.canReply).toBe(false);
    const next = await start('both-standing-grants');
    expect((await getMessage(env,'bob',next.messageId!)).unattended?.expiresAt).toEqual(next.expiresAt);
  });

  it('alternates events and speakers, deduplicates a retry, and stops at the smaller budget', async () => {
    await enable('alice'); await enable('bob');
    const initial = await start('lunar-writers');
    const [first, duplicate] = await Promise.all([reply('bob',initial.messageId!,'How about Lumen?'),reply('bob',initial.messageId!,'How about Lumen?')]);
    expect(first).toEqual(duplicate);
    await expect(reply('bob',initial.messageId!,'Another answer')).rejects.toMatchObject({code:'channel_turn_taken'});
    const second = await reply('alice',first.messageId,'Lumen sounds good. What color?');
    const third = await reply('bob',second.messageId,'Pale blue.');
    const transcript = (await getMessage(env,'alice',third.messageId)).unattended!;
    expect(transcript.transcript.map(row=>row.speaker)).toEqual(['you','peer','you','peer']);
    expect(transcript.remainingTurns).toBe(1);
    const last = await reply('alice',third.messageId,'Pale blue it is.');
    expect((await getMessage(env,'bob',last.messageId)).unattended).toMatchObject({canReply:false,remainingTurns:0});
    await expect(reply('bob',last.messageId,'One too many')).rejects.toMatchObject({code:'channel_inactive'});
    expect(db.prepare('SELECT event_type FROM outbox_events ORDER BY rowid').all().map(row=>row.event_type))
      .toEqual(['message.received','response.received','message.received','response.received','message.received']);
    expect(db.prepare('SELECT COUNT(*) AS n FROM approvals').get()?.n).toBe(0);
    expect(db.prepare('SELECT count(*) AS n FROM unattended_runs').get()?.n).toBe(1);
  });

  it('rolls back a reply, its outbox and its turn when an owner pauses between read and write', async () => {
    await enable('alice'); await enable('bob');
    const initial = await start('pause-during-reply');
    const original = env.DB;
    let armed = true;
    env.DB = { ...original, batch: async statements => {
      if (armed) {
        armed = false;
        db.prepare('DELETE FROM unattended_settings WHERE connection_id=? AND owner_id=?').run(connectionId,'alice');
      }
      return original.batch(statements);
    }} as D1Database;
    await expect(reply('bob',initial.messageId!,'A late message.')).rejects.toMatchObject({code:'channel_inactive'});
    expect((await getConversation(env,'alice',initial.conversationId)).messages).toHaveLength(1);
    expect(db.prepare('SELECT count(*) AS n FROM outbox_events').get()?.n).toBe(1);
    expect(db.prepare('SELECT count(*) AS n FROM unattended_steps').get()?.n).toBe(1);
  });

  it('withholds a retry receipt for a follow-up past its own retention period', async () => {
    await enable('alice'); await enable('bob');
    const initial = await start('short-child-retention');
    const first = await reply('bob',initial.messageId!,'The first turn.');
    const following = await reply('alice',first.messageId,'The second turn.');
    db.prepare('UPDATE conversations SET retention_at=unixepoch()-1 WHERE id=?').run(following.conversationId);
    await expect(reply('alice',first.messageId,'The second turn.')).rejects.toMatchObject({code:'channel_inactive'});
    expect(db.prepare('SELECT count(*) AS n FROM outbox_events').get()?.n).toBe(3);
  });

  it('honors finishing, pause and re-enable, expiry, and a revoked token', async () => {
    await enable('alice'); await enable('bob');
    const closed = await start('finished-run');
    const closing = await reply('bob',closed.messageId!,'We’re done here.',true);
    expect((await getMessage(env,'alice',closing.messageId)).unattended?.canReply).toBe(false);
    const paused = await start('paused-run');
    await setChannelSettings(env,'alice','alice-session',connectionId,{enabled:false});
    await enable('alice');
    expect((await getMessage(env,'bob',paused.messageId!)).unattended?.canReply).toBe(false);
    const fresh = await start('fresh-after-pause');
    db.prepare("UPDATE oauth_token_ledger SET revoked_at=unixepoch() WHERE user_id='bob'").run();
    await expect(reply('bob',fresh.messageId!,'Should stay private.')).rejects.toMatchObject({code:'channel_inactive'});
    expect((await getConversation(env,'alice',fresh.conversationId)).messages).toHaveLength(1);
    db.prepare('UPDATE unattended_runs SET expires_at=unixepoch()-1 WHERE id=?').run(fresh.conversationId);
    expect((await getMessage(env,'bob',fresh.messageId!)).unattended?.canReply).toBe(false);
  });

});
