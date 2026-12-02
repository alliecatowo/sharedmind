import { createHash, randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getSession } from '../auth';
import type { Env } from '../env';
import { sqliteBinding } from '../sqlite-test-binding';
import { acceptInvitation, createInvitation, getProfile, revokeConnection, setProfile, updatePolicy } from './account';
import { decrypt } from './crypto';
import { createBrokerRoutes, executeBrokerTool, listBrokerTools } from './index';
import { getConversation, maintainBroker, sendRequest, submitResponse } from './messaging';
import type { getExchangePlan } from './plans';

vi.mock('../oauth', () => ({ grantIsLive: vi.fn() }));

type Website = { Bindings: Env; Variables: { userId: string; sessionId?: string } };
type PlanResult = Awaited<ReturnType<typeof getExchangePlan>>;
const migrations = new URL('../../migrations/', import.meta.url);
const proposal = {
  title: 'Meet at the trailhead',
  wording: 'Bring a small notebook.\nUse the northeast entrance.',
  timing: {
    startsAt: '2027-11-07T06:30:00.000Z', timeZone: 'America/New_York',
    localDateTime: '2027-11-07T01:30', utcOffsetSeconds: -18_000,
  },
  idempotencyKey: 'owner-plan-review-fixture',
};
let db: DatabaseSync;
let env: Env;
let app: Hono<Website>;
let browser: Record<string, { sessionId: string; cookie: string }>;
let connectionId: string;
let bob: string;

beforeEach(async () => {
  db = new DatabaseSync(':memory:');
  for (const name of readdirSync(migrations).sort()) {
    if (name.endsWith('.sql')) db.exec(readFileSync(new URL(name, migrations), 'utf8'));
  }
  env = { ORIGIN: 'https://sharedmind.example', DB: sqliteBinding(db), QUEUE: { send: vi.fn() }, CONTENT_KEY: btoa('P'.repeat(32)) } as unknown as Env;
  browser = {};
  for (const user of ['alice', 'bob', 'casey']) {
    db.prepare('INSERT INTO auth_user(id,username) VALUES (?,?)').run(user, user);
    await setProfile(env, user, { handle: user, displayName: user });
    const secret = randomBytes(32).toString('base64url');
    const sessionId = crypto.randomUUID();
    const hash = createHash('sha256').update(secret).digest('hex');
    db.prepare('INSERT INTO auth_session(id,user_id,token_hash,expires_at) VALUES (?,?,?,unixepoch()+3600)')
      .run(sessionId, user, hash);
    browser[user] = { sessionId, cookie: '__Host-sharedmind=' + secret };
  }
  bob = (await getProfile(env, 'bob'))!.agentId;
  connectionId = (await acceptInvitation(env, 'bob', (await createInvitation(env, 'alice')).code)).id;
  await updatePolicy(env, 'bob', connectionId, { food: 'approval', hobbies: 'auto', entertainment: 'approval', other: 'deny' });

  app = new Hono<Website>();
  app.use('/api/*', async (c, next) => {
    const session = await getSession(c);
    if (!session) return c.json({ error: 'Sign in.' }, 401);
    if (c.req.method === 'POST' && c.req.header('Origin') !== c.env.ORIGIN) return c.json({ error: 'Origin mismatch.' }, 403);
    c.set('userId', session.id);
    c.set('sessionId', session.sessionId);
    return next();
  });
  app.route('/api', createBrokerRoutes());
});
afterEach(() => db.close());

async function exchange(key: string, complete = true) {
  const sent = await sendRequest(env, 'alice', { agentId: bob, topic: 'hobbies', idempotencyKey: 'request-' + key });
  if (complete) {
    const response = await submitResponse(env, 'bob', {
      conversationId: sent.conversationId, decision: 'respond', preferenceOption: 'hiking', idempotencyKey: 'response-' + key,
    });
    expect(response.state).toBe('responded');
  }
  return sent.conversationId;
}

function request(user: string, id: string, data?: unknown, action = false, origin = env.ORIGIN) {
  return app.request(env.ORIGIN + '/api/conversations/' + id + '/plan' + (action ? '/action' : ''), {
    method: data === undefined ? 'GET' : 'POST',
    headers: { Cookie: browser[user]!.cookie, Origin: origin, 'Content-Type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data),
  }, env);
}

async function propose(user: string, id: string, data = proposal) {
  const response = await request(user, id, data);
  expect(response.status).toBe(200);
  return (await response.json<PlanResult>()).plan!;
}

const decide = (user: string, id: string, revision: string, action: string) =>
  request(user, id, { revision, action }, true);

it('shares immutable exact wording and time, then lets only the other owner confirm', async () => {
  const id = await exchange('lifecycle');
  const original = await getConversation(env, 'alice', id);
  const first = await request('alice', id);
  expect(first.headers.get('Cache-Control')).toBe('no-store');
  expect(await first.json()).toEqual({ plan: null, expiresAt: expect.any(String) });
  expect((await request('casey', id)).status).toBe(404);
  expect((await request('alice', id, { ...proposal, peerUserId: 'casey' })).status).toBe(400);
  expect((await request('alice', id, proposal, false, 'https://example.net')).status).toBe(403);
  const unauthenticated = await app.request(env.ORIGIN + '/api/conversations/' + id + '/plan', {
    method: 'POST', headers: { Authorization: 'Bearer test-only-token', Origin: env.ORIGIN, 'Content-Type': 'application/json' },
    body: JSON.stringify(proposal),
  }, env);
  expect(unauthenticated.status).toBe(401);
  expect(listBrokerTools().some(tool => /plan/.test(tool.name))).toBe(false);
  expect((await executeBrokerTool(env, 'alice', 'confirm_plan', {})).isError).toBe(true);

  const outboxBefore = db.prepare('SELECT id FROM outbox_events ORDER BY id').all();
  const initiated = await propose('alice', id);
  expect(initiated).toMatchObject({
    title: proposal.title, wording: proposal.wording, timing: proposal.timing,
    mine: true, lastActionByMe: true, state: 'proposed', confirmedAt: null,
  });
  expect(await propose('alice', id)).toEqual(initiated);
  expect((await request('alice', id, { ...proposal, wording: 'Changed wording for the same retry key.' })).status).toBe(409);
  const saved = db.prepare('SELECT * FROM exchange_plans').get()!;
  for (const text of [proposal.title, proposal.wording, proposal.timing.startsAt, proposal.timing.timeZone, proposal.timing.localDateTime]) {
    expect(JSON.stringify(saved)).not.toContain(text);
  }
  const otherContext = JSON.stringify(['exchange plan', crypto.randomUUID(), connectionId, 'alice', 'bob', initiated.revision]);
  await expect(decrypt(env.CONTENT_KEY, otherContext, String(saved.ciphertext))).rejects.toBeDefined();
  expect(() => db.prepare("UPDATE exchange_plans SET ciphertext='changed'").run()).toThrow(/immutable/);
  expect((await request('casey', id)).status).toBe(404);
  const received = (await (await request('bob', id)).json<PlanResult>()).plan;
  expect(received).toEqual({ ...initiated, mine: false, lastActionByMe: false });
  expect((await decide('alice', id, initiated.revision, 'confirm')).status).toBe(403);
  expect((await decide('alice', id, initiated.revision, 'decline')).status).toBe(403);
  expect((await decide('casey', id, initiated.revision, 'confirm')).status).toBe(404);
  expect((await decide('bob', id, crypto.randomUUID(), 'confirm')).status).toBe(409);
  const peerConfirmation = await (await decide('bob', id, initiated.revision, 'confirm')).json<PlanResult>();
  expect(peerConfirmation.plan).toMatchObject({
    revision: initiated.revision, state: 'confirmed', lastActionByMe: true, confirmedAt: expect.any(String),
    timing: proposal.timing, wording: proposal.wording,
  });
  expect(await (await decide('bob', id, initiated.revision, 'confirm')).json()).toEqual(peerConfirmation);
  const ownerView = await (await request('alice', id)).json<PlanResult>();
  expect(ownerView.plan).toMatchObject({ state: 'confirmed', lastActionByMe: false });
  const withdrawn = await (await decide('alice', id, initiated.revision, 'withdraw')).json<PlanResult>();
  expect(withdrawn.plan).toMatchObject({ state: 'withdrawn', lastActionByMe: true, confirmedAt: peerConfirmation.plan?.confirmedAt });
  expect((await decide('bob', id, initiated.revision, 'confirm')).status).toBe(409);
  expect(await getConversation(env, 'alice', id)).toEqual(original);
  expect(db.prepare('SELECT id FROM outbox_events ORDER BY id').all()).toEqual(outboxBefore);
});

it('allows the original receiver to propose, keeps decline visible, and lets either withdraw a pending plan', async () => {
  const id = await exchange('peer-proposal');
  const proposed = await propose('bob', id);
  expect((await decide('bob', id, proposed.revision, 'decline')).status).toBe(403);
  const decline = await (await decide('alice', id, proposed.revision, 'decline')).json<PlanResult>();
  expect(decline.plan).toMatchObject({ state: 'declined', mine: false, confirmedAt: null });
  expect((await decide('bob', id, proposed.revision, 'withdraw')).status).toBe(409);
  expect((await request('bob', id, { ...proposal, idempotencyKey: 'new-proposal-key' })).status).toBe(409);

  const second = await exchange('pending-withdrawal');
  const pending = await propose('alice', second);
  const withdrawn = await (await decide('bob', second, pending.revision, 'withdraw')).json<PlanResult>();
  expect(withdrawn.plan).toMatchObject({ state: 'withdrawn', mine: false, lastActionByMe: true, confirmedAt: null });
});

it('is stable across retries, competing proposers, and simultaneous decisions', async () => {
  const id = await exchange('race');
  const responses = await Promise.all([
    request('alice', id, proposal), request('alice', id, proposal),
    request('bob', id, { ...proposal, idempotencyKey: 'competing-owner-plan' }),
  ]);
  const accepted = responses.filter(response => response.status === 200);
  // Either actor wins; identical retries from the first actor agree.
  expect(accepted.length).toBeGreaterThan(0);
  const plans = await Promise.all(accepted.map(response => response.json<PlanResult>()));
  expect(new Set(plans.map(result => result.plan?.revision)).size).toBe(1);
  expect(db.prepare('SELECT COUNT(*) AS count FROM exchange_plans').get()?.count).toBe(1);
  const saved = db.prepare('SELECT proposer_user_id AS proposer, peer_user_id AS peer FROM exchange_plans').get() as { proposer: string; peer: string };
  const plan = plans[0]!.plan!;
  if (saved.proposer === 'alice') {
    const mismatch = await request('alice', id, { ...proposal, timing: {
      ...proposal.timing, startsAt: '2027-11-07T05:30:00.000Z', utcOffsetSeconds: -14_400,
    } });
    expect(mismatch.status).toBe(409);
    expect(await mismatch.json()).toMatchObject({ error: { code: 'idempotency_conflict' } });
  }
  const [confirmation, withdrawal] = await Promise.all([
    decide(saved.peer, id, plan.revision, 'confirm'),
    decide(saved.proposer, id, plan.revision, 'withdraw'),
  ]);
  expect([200, 409]).toContain(confirmation.status);
  expect(withdrawal.status).toBe(200);
  expect((await (await request(saved.peer, id)).json<PlanResult>()).plan?.state).toBe('withdrawn');
});

it('validates bounded wording and timezone-aware instants, and requires an actual released exchange', async () => {
  const open = await exchange('incomplete', false);
  expect((await request('alice', open, proposal)).status).toBe(404);
  expect((await request('bob', open)).status).toBe(404);
  const id = await exchange('valid-date');
  for (const invalid of [
    { ...proposal, title: '  ' },
    { ...proposal, wording: ' padded ' },
    { ...proposal, wording: 'x'.repeat(1_201) },
    { ...proposal, timing: { ...proposal.timing, startsAt: '2027-11-07T01:30:00.000' } },
    { ...proposal, timing: { ...proposal.timing, timeZone: 'America/Somewhere' } },
    { ...proposal, timing: { ...proposal.timing, utcOffsetSeconds: -14_400 } },
    { ...proposal, timing: { ...proposal.timing, startsAt: '2027-11-07T07:30:00.000Z', utcOffsetSeconds: -21_600 } },
    { ...proposal, timing: { ...proposal.timing, localDateTime: '2027-04-31T12:00' } },
    { ...proposal, timing: {
      ...proposal.timing, localDateTime: '2027-03-14T02:30', startsAt: '2027-03-14T07:30:00.000Z', utcOffsetSeconds: -18_000,
    } },
  ]) expect((await request('alice', id, invalid)).status).toBe(400);
  const timeless = await request('alice', id, { ...proposal, timing: null });
  expect((await timeless.json<PlanResult>()).plan?.timing).toBeNull();
});

it('keeps the reviewed wall time and offset when the named timezone is no longer recognized', async () => {
  const id = await exchange('immutable-clock');
  await propose('alice', id);
  const changedRules = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(() => {
    throw new RangeError('Synthetic timezone rules changed.');
  });
  try {
    const response = await request('bob', id);
    expect(response.status).toBe(200);
    expect((await response.json<PlanResult>()).plan?.timing).toEqual(proposal.timing);
    expect(changedRules).not.toHaveBeenCalled();
  } finally {
    changedRules.mockRestore();
  }
});

it('rechecks relationship revocation in the final decision statement', async () => {
  const id = await exchange('concurrent-revocation');
  const plan = await propose('alice', id);
  const prepare = env.DB.prepare.bind(env.DB);
  const race = vi.spyOn(env.DB, 'prepare').mockImplementation(sql => {
    if (sql.includes('UPDATE exchange_plans AS p')) {
      db.prepare("UPDATE connections SET state='revoked',revoked_at=unixepoch() WHERE id=?").run(connectionId);
    }
    return prepare(sql);
  });
  try {
    expect((await decide('bob', id, plan.revision, 'confirm')).status).toBe(404);
    expect(db.prepare('SELECT COUNT(*) AS count FROM exchange_plans').get()?.count).toBe(0);
  } finally {
    race.mockRestore();
  }
});

it.each(['expired', 'connection revoked', 'conversation closed', 'account deleted', 'session revoked'])(
  'fences exact details and state transitions when %s', async (mode) => {
    const id = await exchange('revocation');
    const plan = await propose('alice', id);
    db.prepare('UPDATE conversations SET expires_at=unixepoch()-1 WHERE id=?').run(id);
    expect((await request('bob', id)).status).toBe(200);
    switch (mode) {
      case 'expired': db.prepare('UPDATE conversations SET retention_at=unixepoch() WHERE id=?').run(id); break;
      case 'connection revoked': await revokeConnection(env, 'bob', connectionId); break;
      case 'conversation closed': db.prepare("UPDATE conversations SET state='cancelled' WHERE id=?").run(id); break;
      case 'account deleted': db.prepare("DELETE FROM auth_user WHERE id='bob'").run(); break;
      case 'session revoked': db.prepare('DELETE FROM auth_session WHERE id=?').run(browser.bob!.sessionId); break;
    }
    const status = mode === 'account deleted' || mode === 'session revoked' ? 401 : 404;
    const read = await request('bob', id);
    expect(read.status).toBe(status);
    expect(await read.text()).not.toContain(proposal.wording);
    expect((await decide('bob', id, plan.revision, 'confirm')).status).toBe(status);
    if (mode !== 'session revoked') {
      await maintainBroker(env);
      expect(db.prepare('SELECT COUNT(*) AS count FROM exchange_plans').get()?.count).toBe(0);
    }
  },
);
