import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { Webhook } from 'standardwebhooks';
import { Hono } from 'hono';
import { createBrokerRoutes } from '../broker';
import { addProjectEntry } from '../broker/projects';
import { getProjectSubscriptionStatus, projectSubscriptionStatusOutput } from './project-changes';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../env';
import { consumeEventQueue, disconnectEvents, enqueueEvent, getEventDiagnostics, getEventStatus, recoverEvents } from './delivery';
import { handleEventMethod } from './protocol';

const liveGrant = vi.hoisted(() => vi.fn());
vi.mock('../oauth', () => ({ grantIsLive: liveGrant }));

const key = 'whsec_' + btoa('s'.repeat(32));
const replacement = 'whsec_' + btoa('r'.repeat(32));
const destination = 'https://callbacks.example.org/receiver';
const users = ['alice','bob','casey'];
const principal = (userId: string) => ({ userId, grantId: `${userId}-grant`, tokenHash: userId.padEnd(64, '0') });
const requests: Array<{
  url: string; body: string; webhookId: string; timestamp: string; signature: string;
  subscriptionId: string; verification: boolean;
}> = [];
let deliveryStatus = 204;
let verifyChallenge = true;
let afterChallenge: (() => void) | undefined;
let beforeSubscriptionWrite: (() => void) | undefined;
let db: DatabaseSync;
let env: Env;
const send = vi.fn();
const sendBatch = vi.fn();

function databaseBinding(sqlite: DatabaseSync): D1Database {
  function prepared(query: string, values: SQLInputValue[] = []) {
    const statement = sqlite.prepare(query);
    return {
      bind: (...parameters: SQLInputValue[]) => prepared(query, parameters),
      first: async () => {
        if (query.trim().startsWith('INSERT INTO event_subscriptions')) beforeSubscriptionWrite?.();
        return statement.get(...values) ?? null;
      },
      all: async () => ({ results: statement.all(...values) }),
      run: async () => ({ meta: statement.run(...values) }),
    };
  }
  return {
    prepare: prepared,
    batch: async (preparedStatements: Array<ReturnType<typeof prepared>>) => {
      sqlite.exec('BEGIN');
      try {
        const results = await Promise.all(preparedStatements.map((statement) => statement.all()));
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  } as unknown as D1Database;
}

function runtimeTransport() {
  return {
    getByName: () => ({
      fetch: async (request: Request) => {
        const body = await request.json() as typeof requests[number];
        requests.push(body);
        expect(request.headers.get('authorization')).toBe(`Bearer ${env.CALLBACK_TRANSPORT_TOKEN}`);
        expect(request.redirect).toBe('manual');
        if (body.verification) {
          new Webhook(requests.length > 1 && body.signature === signature(body, replacement) ? replacement : key)
            .verify(body.body, {
              'webhook-signature': body.signature,
              'webhook-id': body.webhookId,
              'webhook-timestamp': body.timestamp,
            });
          afterChallenge?.();
          return Response.json({ status: 200, challenge: verifyChallenge ? JSON.parse(body.body).challenge : 'invalid' });
        }
        return Response.json({ status: deliveryStatus });
      },
    }),
  } as unknown as DurableObjectNamespace;
}

function signature(request: typeof requests[number], secret: string) {
  return new Webhook(secret).sign(request.webhookId, new Date(Number(request.timestamp) * 1000), request.body);
}

async function subscribe(user: string, options: {
  type?: string; url?: string; filter?: string; secret?: string; ttlMs?: number | null;
} = {}) {
  const result = await handleEventMethod('events/subscribe', {
    name: options.type ?? 'message.received',
    arguments: options.filter ? { connection_id: options.filter } : {},
    delivery: { mode: 'webhook', url: options.url ?? destination, secret: options.secret ?? key },
    cursor: null,
    ttlMs: options.ttlMs,
  }, env, principal(user));
  if (!('id' in result)) throw new Error('Expected a subscription result');
  return result;
}

function unsubscribe(user: string) {
  return handleEventMethod('events/unsubscribe', {
    name: 'message.received', arguments: {},
    delivery: { mode: 'webhook', url: destination },
  }, env, principal(user));
}

function makeEvent(eventId: string, options: { type?: 'response' | 'request'; setup?: boolean; target?: string; age?: number } = {}) {
  const type = options.type ?? 'request';
  const requester = options.setup ? 'bob' : 'alice';
  const receiver = 'bob';
  const conversation = `conversation-${eventId}`;
  const message = `message-${eventId}`;
  const now = Math.floor(Date.now() / 1000);
  db.prepare(`INSERT INTO conversations (id,connection_id,requester_user_id,recipient_user_id,kind,request_format,
    topic,state,request_key,request_fingerprint,created_at,updated_at,expires_at,retention_at,setup_grant_id)
    VALUES (?,?,?,?,?,'standard','other',?,?,'fingerprint',?,?,?,?,?)`)
    .run(conversation, options.setup ? null : 'connection-1', requester, receiver, options.setup ? 'setup' : 'exchange',
      type === 'request' ? 'queued' : 'responded', eventId, now, now, now + 900, now + 86400, options.setup ? principal('bob').grantId : null);
  db.prepare('INSERT INTO messages(id,conversation_id,sender_user_id,kind,ciphertext,created_at) VALUES (?,?,?,?,?,?)')
    .run(message, conversation, type === 'request' ? requester : receiver, type, 'encrypted-only', now);
  db.prepare(`INSERT INTO outbox_events (id,event_type,recipient_user_id,conversation_id,message_id,created_at,created_at_ms)
    VALUES (?,?,?,?,?,?,?)`)
    .run(eventId, type === 'request' ? 'message.received' : 'response.received',
      options.target ?? (type === 'request' ? receiver : requester), conversation, message, now, Date.now() - (options.age ?? 0));
}

async function consume(eventId: string) {
  const ack = vi.fn();
  const retry = vi.fn();
  await consumeEventQueue({ messages: [{ body: { eventId }, ack, retry }] } as unknown as MessageBatch<{eventId: string}>, env);
  return { ack, retry };
}

beforeEach(() => {
  db = new DatabaseSync(':memory:');
  const migrations = new URL('../../migrations/', import.meta.url);
  for (const name of readdirSync(migrations).filter(name => name.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(name, migrations), 'utf8'));
  }
  requests.length = 0;
  send.mockReset();
  sendBatch.mockReset();
  liveGrant.mockReset().mockResolvedValue(true);
  verifyChallenge = true;
  afterChallenge = beforeSubscriptionWrite = undefined;
  deliveryStatus = 204;
  for (const user of users) {
    db.prepare('INSERT INTO auth_user (id,username) VALUES (?,?)').run(user,user);
    db.prepare('INSERT INTO agents (user_id,id,handle,display_name,created_at) VALUES (?,?,?,?,unixepoch())').run(user,`agent-${user}`,user,user);
    db.prepare('INSERT INTO oauth_binding (user_id,generation,expires_at) VALUES (?,?,unixepoch()+600)').run(user, principal(user).grantId);
    db.prepare(`INSERT INTO oauth_token_ledger
      (token_hash,user_id,generation,provider_grant_id,client_id,kind,expires_at)
      VALUES (?,?,?,'provider-fixture','client-fixture','access',unixepoch()+600)`)
      .run(principal(user).tokenHash, user, principal(user).grantId);
  }
  db.exec("INSERT INTO connections (id,user_a_id,user_b_id,state,created_at) VALUES ('connection-1','alice','bob','active',unixepoch())");
  env = {
    DB: databaseBinding(db), CONTENT_KEY: btoa('c'.repeat(32)), QUEUE: { send, sendBatch }, CALLBACK_TRANSPORT: runtimeTransport(),
    CALLBACK_TRANSPORT_TOKEN: '68d4'.repeat(16),
  } as unknown as Env;
});
afterEach(() => db.close());

describe('project event subscriptions', () => {
  const project = '963bf0ce-a302-461d-a615-6a0fadf94497';
  const another = '7ade10d4-c96d-457d-9dc5-f0eb0a16e812';
  const args = { project_id: project };
  const delivery = { mode: 'webhook', url: destination, secret: key };
  const request = async (user: string, filters: unknown = args, name = 'project.changed') => {
    const result = await handleEventMethod('events/subscribe', { name, arguments: filters, delivery }, env, principal(user));
    if (!('id' in result)) throw new Error('Expected a subscription result');
    return result;
  };
  const cancel = (user: string, filters: unknown = args) => handleEventMethod('events/unsubscribe',
    { name: 'project.changed', arguments: filters, delivery: { url: destination } }, env, principal(user));
  const join = (id: string, connection: string | null = null, state = 'active') =>
    db.prepare(`INSERT INTO project_members(id, project_id, user_id, connection_id, role, state)
      VALUES (?, ?, 'bob', ?, 'viewer', ?)`).run(id, project, connection, state);
  beforeEach(() => {
    for (const id of [project, another]) db.prepare(`INSERT INTO shared_projects
      (id,owner_id,create_key,create_fingerprint,title_ciphertext) VALUES (?,'alice',?,'test','fixture')`).run(id,id);
  });

  function websiteSession(user: string) {
    db.prepare('INSERT OR IGNORE INTO auth_session(id,token_hash,user_id,expires_at) VALUES (?,?,?,unixepoch()+600)')
      .run(user + '-session', user + '-session-hash', user);
    return { channel: 'website' as const, sessionId: user + '-session' };
  }
  function publish(operation = 'project-event-review') {
    return addProjectEntry(env, 'alice', project, {
      kind: 'decision', text: 'Private working copy for the drafts folder.', idempotencyKey: operation,
    }, websiteSession('alice'));
  }
  const eventRow = () => db.prepare(`SELECT id,project_revision,created_at_ms FROM outbox_events WHERE event_type='project.changed'`)
    .get() as { id: string; project_revision: number; created_at_ms: number };
  function websiteStatus(user: string, sessionId: string | undefined, projectId = project) {
    const site = new Hono<{ Bindings: Env; Variables: { userId: string; sessionId?: string } }>();
    site.use('*', async (c, next) => { c.set('userId', user); c.set('sessionId', sessionId); await next(); });
    site.route('/api', createBrokerRoutes());
    return site.request('/api/projects/' + projectId + '/change-subscription', {}, env);
  }

  it('publishes one signed ID-only callback for a committed revision even when the writer and queue repeat', async () => {
    join('member');
    const subscription = await request('bob');
    await request('alice');
    await request('alice', { project_id: another });
    const receipt = await publish();
    expect(await publish()).toEqual(receipt);
    const event = eventRow();
    expect(event.project_revision).toBe(receipt.revision);
    expect(sendBatch.mock.calls).toEqual([[[{ body: {eventId: event.id} }]]]);
    await Promise.all([consume(event.id), consume(event.id)]);
    await consume(event.id);
    const delivered = requests.filter(item => !item.verification);
    expect(delivered).toHaveLength(1);
    const notice = delivered[0]!;
    expect(notice.subscriptionId).toBe(subscription.id);
    expect(notice.webhookId).toBe(event.id);
    expect(new Webhook(key).verify(notice.body, {
      'webhook-signature':notice.signature, 'webhook-id':notice.webhookId, 'webhook-timestamp':notice.timestamp,
    })).toEqual({
      eventId:event.id, name:'project.changed', timestamp:new Date(event.created_at_ms).toISOString(),
      data:{ project_id:project, revision:receipt.revision }, cursor:null,
    });
    expect(db.prepare('SELECT state,attempts FROM event_deliveries').all()).toEqual([{state:'acknowledged', attempts:1}]);
    expect((await getEventStatus(env, 'bob')).lastMessageWebhookAcknowledgedAt).toBeNull();
  });

  it('recovers a failed initial queue publish, retries a transient receiver error with the original event, and expires old rows', async () => {
    join('member');
    await request('bob');
    sendBatch.mockRejectedValueOnce(new Error('queue unavailable'));
    const receipt = await publish();
    const event = eventRow();
    expect(event.project_revision).toBe(receipt.revision);
    expect(db.prepare('SELECT queued_at FROM outbox_events').get()!.queued_at).toBeNull();
    db.exec('UPDATE outbox_events SET next_enqueue_at=0');
    await recoverEvents(env);
    expect(sendBatch).toHaveBeenLastCalledWith([{body:{eventId:event.id}}]);
    expect(db.prepare('SELECT queued_at FROM outbox_events').get()!.queued_at).toBeTruthy();
    deliveryStatus = 503;
    expect((await consume(event.id)).retry).toHaveBeenCalledTimes(1);
    db.exec('UPDATE event_deliveries SET due_at=unixepoch()');
    deliveryStatus = 204;
    expect((await consume(event.id)).ack).toHaveBeenCalledTimes(1);
    const notices = requests.filter(item => !item.verification);
    expect(notices).toHaveLength(2);
    expect(notices.map(item => item.webhookId)).toEqual([event.id,event.id]);
    expect(notices[0]!.body).toBe(notices[1]!.body);
    expect(db.prepare('SELECT state,attempts FROM event_deliveries').get()).toEqual({state:'acknowledged', attempts:2});
    db.exec('UPDATE outbox_events SET created_at=unixepoch()-86401');
    await recoverEvents(env);
    expect(db.prepare('SELECT id FROM outbox_events').all()).toEqual([]);
    expect(db.prepare('SELECT id FROM event_delivery_attempts').all()).toEqual([]);
  });

  it.each(['remove', 'rejoin and refollow', 'unsubscribe', 'retire grant', 'replace grant'])(
    'rechecks authorization after the initial delivery query when the subscription changes (%s)', async change => {
      join('member','connection-1');
      await request('bob');
      await publish();
      const event = eventRow();
      liveGrant.mockImplementationOnce(async () => {
        if (change === 'remove') db.exec("UPDATE connections SET state='revoked' WHERE id='connection-1'");
        if (change === 'rejoin and refollow') {
          db.exec("DELETE FROM project_members WHERE id='member'");
          join('replacement');
          await request('bob');
        }
        if (change === 'unsubscribe') await cancel('bob');
        if (change === 'retire grant') db.exec(`INSERT INTO oauth_grant_state
          VALUES ('state','bob','provider','bob-grant',NULL,'rev',unixepoch()+600)`);
        if (change === 'replace grant') db.exec("UPDATE oauth_binding SET generation='new' WHERE user_id='bob'");
        return true;
      });
      expect((await consume(event.id)).ack).toHaveBeenCalledTimes(1);
      await consume(event.id);
      expect(requests.filter(item => !item.verification)).toEqual([]);
      if (change === 'rejoin and refollow') {
        await publish('post-rejoin-notice');
        const fresh = eventRow();
        expect(fresh.id).not.toBe(event.id);
        await consume(fresh.id);
        expect(requests.filter(item => !item.verification).map(item => item.webhookId)).toEqual([fresh.id]);
      }
    },
  );

  it('reports only the requesting session owner’s follow on that project and rechecks the grant and session after the provider query', async () => {
    join('member');
    const alice = websiteSession('alice'), bob = websiteSession('bob'), casey = websiteSession('casey');
    await request('bob');
    const status = (user: string, sessionId: string, projectId = project) => websiteStatus(user,sessionId,projectId);
    expect(await (await status('bob', bob.sessionId)).json()).toEqual({active:true, checkedAt:expect.any(String), latestDelivery:null});
    expect(await (await status('alice', alice.sessionId)).json()).toEqual({active:false, checkedAt:expect.any(String), latestDelivery:null});
    expect(await (await status('alice', alice.sessionId, another)).json()).toMatchObject({active:false});
    expect((await status('casey', casey.sessionId)).status).toBe(404);
    expect((await status('bob', alice.sessionId)).status).toBe(404);
    expect((await websiteStatus('bob', undefined)).status).toBe(401);
    liveGrant.mockResolvedValueOnce(false);
    expect(await (await status('bob', bob.sessionId)).json()).toMatchObject({active:false});
    liveGrant.mockImplementationOnce(async () => {
      db.exec("INSERT INTO oauth_grant_state VALUES ('state','bob','provider','bob-grant',NULL,'rev',unixepoch()+600)");
      return true;
    });
    expect(await (await status('bob', bob.sessionId)).json()).toMatchObject({active:false});
    db.exec("DELETE FROM oauth_grant_state");
    liveGrant.mockImplementationOnce(async () => {
      db.exec("DELETE FROM auth_session WHERE id='bob-session'");
      return true;
    });
    expect((await status('bob', bob.sessionId)).status).toBe(404);
    websiteSession('bob');
    liveGrant.mockImplementationOnce(async () => {
      db.exec("DELETE FROM project_members WHERE id='member'");
      return true;
    });
    expect((await status('bob', bob.sessionId)).status).toBe(404);
  });

  it('combines only the caller’s currently followed endpoints on the newest revision', async () => {
    join('bob-member');
    db.prepare("INSERT INTO project_members(id,project_id,user_id,role,state) VALUES ('casey-member',?,'casey','viewer','active')").run(project);
    const primary = await request('bob');
    const otherEndpoint = await handleEventMethod('events/subscribe', {name:'project.changed',arguments:args,
      delivery:{ ...delivery, url:'https://callbacks.example.org/secondary' }},env,principal('bob'));
    if (!('id' in otherEndpoint)) throw new Error('Expected second subscription');
    await request('casey');
    const bobSession = websiteSession('bob'), caseySession = websiteSession('casey');
    const status = (user: string, session: typeof bobSession) => getProjectSubscriptionStatus(env,user,project,session);
    const eventFor = (subscription: string) => db.prepare(`SELECT id,created_at_ms FROM outbox_events
      WHERE project_subscription_id=? ORDER BY project_revision DESC LIMIT 1`).get(subscription) as {id:string; created_at_ms:number};
    const first = await publish('receipt-first-revision');
    const firstEvent = eventFor(primary.id);
    const occurredAt = new Date(firstEvent.created_at_ms).toISOString();
    const expected = {revision:first.revision, occurredAt, acknowledgedAt:null};
    expect((await status('bob',bobSession)).latestDelivery).toEqual({...expected,state:'pending'});

    deliveryStatus = 410;
    await consume(firstEvent.id);
    expect((await status('bob',bobSession)).latestDelivery).toEqual({...expected,state:'pending'});
    deliveryStatus = 503;
    const retriedEvent = eventFor(otherEndpoint.id);
    await consume(retriedEvent.id);
    expect((await status('bob',bobSession)).latestDelivery).toEqual({...expected,state:'pending'});
    db.prepare('UPDATE event_deliveries SET due_at=unixepoch() WHERE event_id=?').run(retriedEvent.id);
    deliveryStatus = 202;
    await consume(retriedEvent.id);
    const ack = await status('bob',bobSession);
    expect(projectSubscriptionStatusOutput.parse(ack)).toEqual({
      active:true, checkedAt:expect.any(String),
      latestDelivery:{...expected, state:'acknowledged', acknowledgedAt:expect.any(String)},
    });
    expect((await status('casey',caseySession)).latestDelivery).toEqual({...expected,state:'pending'});
    db.prepare('DELETE FROM event_subscriptions WHERE id=?').run(otherEndpoint.id);
    expect((await status('bob',bobSession)).latestDelivery).toEqual({...expected,state:'missed'});

    const next = await publish('receipt-next-revision');
    expect((await status('bob',bobSession)).latestDelivery).toMatchObject({revision:next.revision,state:'pending',acknowledgedAt:null});
    db.prepare("INSERT INTO project_members(id,project_id,user_id,role,state) VALUES ('other-member',?,'bob','viewer','active')").run(another);
    await request('bob', {project_id:another});
    expect((await getProjectSubscriptionStatus(env,'bob',another,bobSession)).latestDelivery).toBeNull();
  });

  it('classifies exhausted and aged deliveries before cleanup and only returns notices from the last 24 hours', async () => {
    join('member'); await request('bob');
    db.exec('UPDATE event_subscriptions SET active_since=(unixepoch()-172800)*1000');
    const {revision} = await publish();
    const event = eventRow();
    const session = websiteSession('bob');
    const receipt = async () => (await getProjectSubscriptionStatus(env,'bob',project,session)).latestDelivery;
    deliveryStatus = 503;
    await consume(event.id);
    db.exec('UPDATE event_deliveries SET attempts=5,lease_until=unixepoch()+30');
    expect(await receipt()).toMatchObject({revision,state:'pending'});
    db.exec('UPDATE event_deliveries SET lease_until=0');
    expect(await receipt()).toMatchObject({revision,state:'missed'});
    db.exec('UPDATE event_deliveries SET attempts=1,due_at=unixepoch()+1800');
    expect(await receipt()).toMatchObject({revision,state:'missed'});
    db.exec('UPDATE event_deliveries SET due_at=unixepoch()');
    db.exec('UPDATE outbox_events SET created_at=unixepoch()-901,created_at_ms=(unixepoch()-901)*1000');
    expect(await receipt()).toMatchObject({revision,state:'missed'});
    db.exec('UPDATE outbox_events SET created_at=unixepoch()-86401,created_at_ms=(unixepoch()-86401)*1000');
    expect(await receipt()).toBeNull();
  });

  it('fences assistant tokens and replacement memberships across the provider check, including after an acknowledged callback', async () => {
    join('member'); await request('bob');
    const {revision} = await publish();
    await consume(eventRow().id);
    const current = principal('bob');
    const status = () => getProjectSubscriptionStatus(env,'bob',project,{
      channel:'assistant', oauth:{generation:current.grantId, tokenHash:current.tokenHash},
    });
    expect((await status()).latestDelivery).toMatchObject({revision,state:'acknowledged'});
    liveGrant.mockImplementationOnce(async () => {
      db.prepare('UPDATE oauth_token_ledger SET revoked_at=unixepoch() WHERE token_hash=?').run(current.tokenHash);
      return true;
    });
    await expect(status()).rejects.toMatchObject({code:'not_found'});
    const session = websiteSession('bob');
    liveGrant.mockImplementationOnce(async () => {
      db.exec("DELETE FROM project_members WHERE id='member'");
      join('replacement');
      db.prepare('UPDATE oauth_token_ledger SET revoked_at=NULL WHERE token_hash=?').run(current.tokenHash);
      await request('bob');
      await publish('new-membership-event');
      return true;
    });
    expect(await getProjectSubscriptionStatus(env,'bob',project,session)).toMatchObject({active:false, latestDelivery:null});
    expect((await status()).latestDelivery).toMatchObject({state:'pending'});
    liveGrant.mockImplementationOnce(async () => {
      db.exec("INSERT INTO oauth_grant_state VALUES ('state','bob','provider','bob-grant',NULL,'rev',unixepoch()+600)");
      return true;
    });
    expect(await getProjectSubscriptionStatus(env,'bob',project,session)).toMatchObject({active:false,latestDelivery:null});
    db.exec("UPDATE auth_session SET expires_at=unixepoch() WHERE id='bob-session'");
    await expect(getProjectSubscriptionStatus(env,'bob',project,session)).rejects.toMatchObject({code:'not_found'});
  });

  it('keys each subscription to exactly one project and the current membership, preserving legacy IDs', async () => {
    join('member');
    const owner = await request('alice');
    const guest = await request('bob');
    expect(await request('bob')).toMatchObject({ id: guest.id });
    expect((await request('alice', { project_id: another })).id).not.toBe(owner.id);
    expect(db.prepare(`SELECT user_id,connection_id,project_member_id FROM event_subscriptions
      WHERE project_id=? ORDER BY user_id`).all(project)).toEqual([
      { user_id: 'alice', connection_id: null, project_member_id: null },
      { user_id: 'bob', connection_id: null, project_member_id: 'member' },
    ]);
    for (const name of ['message.received', 'response.received']) {
      for (const filter of [{}, { connection_id: 'connection-1' }]) {
        const digest = createHash('sha256').update(JSON.stringify(['alice', destination, name, filter])).digest('hex');
        expect(await request('alice', filter, name)).toMatchObject({ id: 'sub_' + digest });
      }
    }
    expect(requests).toHaveLength(2);
  });

  it('rejects account-wide project events, mixed filters, invalid IDs and unauthorized users before verifying callbacks', async () => {
    for (const filters of [{}, { project_id: 'invalid' }, { project_id: project, connection_id: 'connection-1' },
      { connection_id: 'connection-1' }, { project_id: project, other: true }]) {
      await expect(request('alice', filters)).rejects.toMatchObject({ code: -32602 });
      await expect(cancel('alice', filters)).rejects.toMatchObject({ code: -32602 });
    }
    await expect(handleEventMethod('events/subscribe', { name: 'project.changed', delivery }, env, principal('alice')))
      .rejects.toMatchObject({ code: -32602 });
    for (const name of ['message.received', 'response.received']) {
      await expect(request('alice', args, name)).rejects.toMatchObject({ code: -32602 });
    }
    await expect(request('anonymous')).rejects.toMatchObject({ code: -32024 });
    await expect(request('casey')).rejects.toMatchObject({ code: -32024 });
    join('invited', 'connection-1', 'invited');
    await expect(request('bob')).rejects.toMatchObject({ code: -32024 });
    expect(requests).toHaveLength(0);
  });

  it('checks the relationship during callback verification and permits cancellation after access loss', async () => {
    join('linked', 'connection-1');
    afterChallenge = () => { db.exec("UPDATE connections SET state='revoked' WHERE id='connection-1'"); };
    await expect(request('bob')).rejects.toMatchObject({ code: -32024 });
    expect(db.prepare('SELECT id FROM event_subscriptions').get()).toBeUndefined();
    await expect(cancel('bob')).resolves.toEqual({});
    await expect(request('bob')).rejects.toMatchObject({ code: -32024 });
  });

  it('keeps a cached verification or refresh from attaching to a replacement membership at commit', async () => {
    join('original');
    await request('bob');
    beforeSubscriptionWrite = () => {
      db.exec("DELETE FROM project_members WHERE id='original'");
      join('replacement');
    };
    await expect(request('bob')).rejects.toMatchObject({ code: -32024 });
    expect(requests).toHaveLength(1);
    expect(db.prepare('SELECT id FROM event_subscriptions').get()).toBeUndefined();
    beforeSubscriptionWrite = undefined;
    await request('bob');
    expect(db.prepare('SELECT project_member_id FROM event_subscriptions').get()).toMatchObject({ project_member_id: 'replacement' });
    await cancel('bob');
    expect(db.prepare('SELECT id FROM event_subscriptions').get()).toBeUndefined();
  });
});

describe('MCP Events', () => {
  it('blocks subscription writes when the exact access token is revoked but its grant remains active', async () => {
    const revokeAccess = () => db.prepare('UPDATE oauth_token_ledger SET revoked_at=unixepoch() WHERE token_hash=?')
      .run(principal('bob').tokenHash);
    afterChallenge = revokeAccess;
    await expect(subscribe('bob')).rejects.toThrow('runtime is disconnected');
    expect(db.prepare('SELECT 1 FROM event_callback_verifications').get()).toBeUndefined();
    expect(db.prepare('SELECT 1 FROM event_subscriptions').get()).toBeUndefined();

    db.prepare('UPDATE oauth_token_ledger SET revoked_at=NULL WHERE token_hash=?').run(principal('bob').tokenHash);
    afterChallenge = undefined;
    beforeSubscriptionWrite = revokeAccess;
    await expect(subscribe('bob')).rejects.toThrow('runtime is disconnected');
    expect(db.prepare('SELECT 1 FROM oauth_binding WHERE user_id=?').get('bob')).toBeDefined();
    expect(db.prepare('SELECT 1 FROM event_subscriptions').get()).toBeUndefined();
  });

  it('advertises both account events and a project event with a mandatory project filter', async () => {
    const result = await handleEventMethod('events/list', undefined, env, principal('bob'));
    expect(result).toMatchObject({ events: [
      { name: 'message.received', delivery: ['webhook'], payloadSchema: { required: ['conversation_id','message_id'] } },
      { name: 'response.received', delivery: ['webhook'] },
      { name: 'project.changed', delivery: ['webhook'], inputSchema: { required: ['project_id'], additionalProperties: false },
        payloadSchema: { required: ['project_id','revision'], additionalProperties: false } },
    ] });
  });

  it('verifies signed callbacks once per principal and URL, protects keys, and renews the same subscription', async () => {
    const first = await subscribe('bob', { ttlMs: null });
    const second = await subscribe('bob', { ttlMs: 1, url: 'https://callbacks.example.org.:443/receiver?' });
    expect(second).toMatchObject({ id: first.id, cursor: null, truncated: false });
    expect(Date.parse(second.refreshBefore ?? '') - Date.now()).toBeGreaterThan(299_000);
    expect(requests).toHaveLength(1);
    expect(JSON.parse(requests[0].body)).toMatchObject({ type: 'verification' });
    expect(requests[0].subscriptionId).toBe(first.id);
    const stored = db.prepare('SELECT secret,callback_url FROM event_subscriptions').get();
    expect(stored?.secret).not.toContain(key);
    expect(stored?.callback_url).not.toContain(destination);
    await subscribe('bob', { filter: 'connection-1' });
    const other = await subscribe('alice');
    expect(other.id).not.toBe(first.id);
    expect(requests).toHaveLength(2);
  });

  it('rejects incorrect challenges, unauthorized filters, unsafe destinations, and revoked grants', async () => {
    await expect(subscribe('casey', { filter: 'connection-1' })).rejects.toMatchObject({ code: -32024 });
    await expect(subscribe('bob', { url: 'https://127.0.0.1/' })).rejects.toMatchObject({ code: -32602 });
    await expect(subscribe('bob', { secret: 'whsec_abcd' })).rejects.toMatchObject({ code: -32602 });
    expect(requests).toHaveLength(0);
    verifyChallenge = false;
    await expect(subscribe('bob')).rejects.toMatchObject({ code: -32015, data: { reason: 'challenge_failed' } });
    expect(db.prepare('SELECT COUNT(*) AS count FROM event_subscriptions').get()?.count).toBe(0);
    liveGrant.mockResolvedValue(false);
    await expect(subscribe('bob')).rejects.toMatchObject({ code: -32024 });
    expect(requests).toHaveLength(1);
  });

  it('unsubscribes idempotently within the connected account and expires subscriptions', async () => {
    await subscribe('bob');
    await subscribe('alice');
    await expect(unsubscribe('bob')).resolves.toEqual({});
    await expect(unsubscribe('bob')).resolves.toEqual({});
    expect((await getEventStatus(env, 'alice')).messageSubscriptionActive).toBe(true);
    expect((await getEventStatus(env, 'bob')).messageSubscriptionActive).toBe(false);
    db.exec('UPDATE event_subscriptions SET expires_at=0');
    await recoverEvents(env);
    expect(db.prepare('SELECT COUNT(*) AS count FROM event_subscriptions').get()?.count).toBe(0);
  });

  it('rotates the signing secret and includes both signatures during the overlap', async () => {
    const first = await subscribe('bob');
    const rotated = await subscribe('bob', { secret: replacement });
    expect(rotated.id).toBe(first.id);
    expect(requests.filter((item) => item.verification)).toHaveLength(2);
    makeEvent('evt_rotate');
    await consume('evt_rotate');
    const dispatched = requests.at(-1)!;
    expect(dispatched.signature).toBe(`${signature(dispatched, replacement)} ${signature(dispatched, key)}`);
  });
});

describe('outbox', () => {
  it('does not fan out to other accounts and acknowledges a request exactly once when its queue message repeats', async () => {
    await subscribe('alice');
    await subscribe('bob', { filter: 'connection-1' });
    makeEvent('evt_request');
    const [first, second] = await Promise.all([consume('evt_request'), consume('evt_request')]);
    expect(first.ack.mock.calls.length + second.ack.mock.calls.length).toBeGreaterThan(0);
    const deliveries = requests.filter((request) => !request.verification);
    expect(deliveries).toHaveLength(1);
    const dispatched = deliveries[0];
    expect(dispatched.webhookId).toBe('evt_request');
    expect(dispatched.signature).toBe(signature(dispatched, key));
    expect(JSON.parse(dispatched.body)).toEqual({
      eventId: 'evt_request', name: 'message.received', timestamp: expect.any(String), cursor: null,
      data: { conversation_id: 'conversation-evt_request', message_id: 'message-evt_request' },
    });
    expect(db.prepare("SELECT state FROM conversations WHERE id='conversation-evt_request'").get()?.state).toBe('event_delivered');
    expect((await getEventStatus(env, 'bob')).lastMessageWebhookAcknowledgedAt).toBeTruthy();
  });

  it('recovers the transactional outbox after queue publication fails', async () => {
    await subscribe('bob');
    makeEvent('evt_cron');
    send.mockRejectedValueOnce(new Error('temporary unavailable'));
    await enqueueEvent(env, 'evt_cron');
    expect(db.prepare('SELECT queued_at FROM outbox_events').get()?.queued_at).toBeNull();
    db.exec('UPDATE outbox_events SET next_enqueue_at=0');
    await recoverEvents(env);
    expect(send).toHaveBeenLastCalledWith({ eventId: 'evt_cron' });
    expect(db.prepare('SELECT queued_at FROM outbox_events').get()?.queued_at).toBeTruthy();
    await consume('evt_cron');
    expect(db.prepare('SELECT settled_at FROM outbox_events').get()?.settled_at).toBeTruthy();
  });

  it('retries transient failures with the same event ID and records each attempt', async () => {
    await subscribe('alice', { type: 'response.received' });
    makeEvent('evt_retry', { type: 'response' });
    deliveryStatus = 503;
    const first = await consume('evt_retry');
    expect(first.retry).toHaveBeenCalledWith({ delaySeconds: expect.any(Number) });
    db.exec('UPDATE event_deliveries SET due_at=unixepoch()');
    deliveryStatus = 202;
    const second = await consume('evt_retry');
    expect(second.ack).toHaveBeenCalledOnce();
    const deliveries = requests.filter((request) => !request.verification);
    expect(deliveries).toHaveLength(2);
    expect(deliveries[0].body).toBe(deliveries[1].body);
    expect(deliveries[0].webhookId).toBe(deliveries[1].webhookId);
    const statuses = db.prepare('SELECT http_status FROM event_delivery_attempts ORDER BY rowid').all();
    expect(statuses).toEqual([{ http_status: 503 }, { http_status: 202 }]);
    expect((await getEventStatus(env, 'alice')).lastResponseWebhookAcknowledgedAt).toBeTruthy();
  });

  it.each([302,410,413])('does not retry a terminal response %s', async (status) => {
    await subscribe('bob');
    makeEvent('evt_terminal');
    deliveryStatus = status;
    const result = await consume('evt_terminal');
    expect(result.ack).toHaveBeenCalledOnce();
    expect(result.retry).not.toHaveBeenCalled();
    expect(db.prepare('SELECT state FROM event_deliveries').get()?.state).toBe('failed');
  });

  it('stops on connection revocation even when a callback is already queued for retry', async () => {
    await subscribe('bob');
    makeEvent('evt_revoked');
    deliveryStatus = 503;
    await consume('evt_revoked');
    db.exec("UPDATE event_deliveries SET due_at=unixepoch(); UPDATE connections SET state='revoked'");
    await consume('evt_revoked');
    expect(requests.filter((request) => !request.verification)).toHaveLength(1);
    expect(db.prepare('SELECT state FROM event_deliveries').get()?.state).toBe('cancelled');
  });

  it('prevents cross-account delivery and does not replay an event created before subscription', async () => {
    await subscribe('casey');
    await subscribe('bob');
    makeEvent('evt_wrong_receiver', { target: 'casey' });
    makeEvent('evt_old', { age: 10_000 });
    await consume('evt_wrong_receiver');
    await consume('evt_old');
    expect(requests.filter((request) => !request.verification)).toHaveLength(0);
  });

  it('admits an owner-only setup event and deletes runtime credentials on disconnect', async () => {
    await subscribe('bob');
    makeEvent('evt_setup', { setup: true });
    await consume('evt_setup');
    expect(requests.filter((request) => !request.verification)).toHaveLength(1);
    expect((await getEventStatus(env, 'bob')).setupSubscriptionActive).toBe(true);
    db.exec("DELETE FROM oauth_binding WHERE user_id='bob'");
    await disconnectEvents(env, 'bob');
    expect(db.prepare('SELECT COUNT(*) AS count FROM event_subscriptions').get()?.count).toBe(0);
  });

  it('retains safe delivery history after unsubscribe and removes it when message retention ends', async () => {
    await subscribe('bob');
    makeEvent('evt_history');
    deliveryStatus = 410;
    await consume('evt_history');
    await unsubscribe('bob');
    const stored = await getEventDiagnostics(env, 'bob');
    expect(stored).toMatchObject({
      subscriptions: [],
      deliveries: [{ eventId: 'evt_history', state: 'failed', lastAttemptAt: expect.any(String), acknowledgedAt: null, agentResponseAt: null }],
    });
    expect((await getEventDiagnostics(env, 'alice')).deliveries).toEqual([]);
    expect(JSON.stringify(stored)).not.toContain(destination);
    db.exec("DELETE FROM conversations WHERE id='conversation-evt_history'");
    expect(db.prepare('SELECT COUNT(*) AS count FROM event_delivery_attempts').get()?.count).toBe(0);
    expect((await getEventDiagnostics(env, 'bob')).deliveries).toEqual([]);
  });

  it('stops after the fifth transient failure and keeps inbox state independent', async () => {
    await subscribe('bob');
    makeEvent('evt_exhausted');
    deliveryStatus = 503;
    for (let attempt = 1; attempt <= 5; attempt++) {
      const result = await consume('evt_exhausted');
      if (attempt < 5) expect(result.retry).toHaveBeenCalledTimes(1);
      else expect(result.ack).toHaveBeenCalledTimes(1);
      db.exec('UPDATE event_deliveries SET due_at=unixepoch()');
    }
    await consume('evt_exhausted');
    expect(requests.filter((request) => !request.verification)).toHaveLength(5);
    expect(db.prepare('SELECT state FROM event_deliveries').get()?.state).toBe('failed');
    expect(db.prepare('SELECT state FROM conversations').get()?.state).toBe('queued');
  });

  it('cancels a delivery when the OAuth grant was revoked at the provider', async () => {
    await subscribe('bob');
    makeEvent('evt_provider_revoke');
    liveGrant.mockResolvedValue(false);
    await consume('evt_provider_revoke');
    expect(requests.filter((request) => !request.verification)).toHaveLength(0);
    expect(db.prepare('SELECT state FROM event_deliveries').get()?.state).toBe('cancelled');
  });
});
