import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { Hono } from 'hono';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getSession } from '../auth';
import type { Env } from '../env';
import { sqliteBinding } from '../sqlite-test-binding';
import { reviewerRoutes } from '../reviewer';
import { acceptInvitation, createInvitation, getProfile, revokeConnection, setProfile, updatePolicy } from './account';
import { createBrokerRoutes } from './index';
import { createLocalReplyRoutes } from './local-reply';
import { expireLocalReplyGrants, issueLocalReplyCode } from './local-reply-grants';
import { encrypt } from './crypto';
import { decideApproval, getConversation, listApprovals, listInbox, submitResponse } from './messaging';

vi.mock('../oauth', () => ({ grantIsLive: vi.fn() }));

type TestEnv = { Bindings: Env; Variables: { userId: string; sessionId?: string } };
const randomSecret = () => randomBytes(32).toString('base64url');
const sha256 = (value: string) => createHash('sha256').update(value);
const migrations = new URL('../../migrations/', import.meta.url);
const wording = 'Use waterproof paper for the Tideway field notebook.';
const question = 'Which paper should the Tideway field notebook use?';
const topic = 'hobbies';
let db: DatabaseSync;
let env: Env;
let app: Hono<TestEnv>;
let users: Record<string, { cookie: string; sessionId: string }>;
let connectionId: string;
let bobAgentId: string;

beforeEach(async () => {
  db = new DatabaseSync(':memory:');
  for (const name of readdirSync(migrations).sort()) {
    if (name.endsWith('.sql')) db.exec(readFileSync(new URL(name, migrations), 'utf8'));
  }
  env = { ORIGIN: 'https://sharedmind.example', DB: sqliteBinding(db), QUEUE: { send: vi.fn() }, CONTENT_KEY: btoa('T'.repeat(32)) } as unknown as Env;
  users = {};
  for (const user of ['alice', 'bob', 'casey']) {
    db.prepare('INSERT INTO auth_user (id, username) VALUES (?, ?)').run(user, user);
    await setProfile(env, user, { handle: user, displayName: user });
    const secret = randomSecret();
    const sessionId = crypto.randomUUID();
    db.prepare('INSERT INTO auth_session (id,user_id,token_hash,expires_at) VALUES (?,?,?,unixepoch()+3600)')
      .run(sessionId, user, sha256(secret).digest('hex'));
    users[user] = { cookie: '__Host-sharedmind=' + secret, sessionId };
  }
  bobAgentId = (await getProfile(env, 'bob'))!.agentId;
  connectionId = (await acceptInvitation(env, 'bob', (await createInvitation(env, 'alice')).code)).id;

  app = new Hono<TestEnv>();
  app.route('/local-reply', createLocalReplyRoutes());
  app.route('/reviewer', reviewerRoutes);
  app.use('/api/*', async (c, next) => {
    const session = await getSession(c);
    if (!session) return c.json({ error: 'unauthorized' }, 401);
    if (c.req.method === 'POST' && c.req.header('Origin') !== c.env.ORIGIN) {
      return c.json({ error: 'origin_mismatch' }, 403);
    }
    c.set('userId', session.id);
    c.set('sessionId', session.sessionId);
    return next();
  });
  app.route('/api', createBrokerRoutes());
});

afterEach(() => db.close());

function http(path: string, options?: RequestInit) {
  return app.request(env.ORIGIN + path, options, env);
}

function userJson(user: string, data: unknown) {
  return {
    method: 'POST',
    headers: { Cookie: users[user]!.cookie, Origin: env.ORIGIN, 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  };
}

async function incoming(key = 'local-reply-test-question') {
  const response = await http('/api/conversations', userJson('alice', {
    agentId: bobAgentId, topic, question, idempotencyKey: key,
  }));
  expect(response.status).toBe(202);
  return (await response.json() as { receipt: { conversationId: string } }).receipt.conversationId;
}

function browserForm(user: string, values: Record<string, string>, origin = env.ORIGIN) {
  return {
    method: 'POST',
    headers: { Cookie: users[user]!.cookie, Origin: origin },
    body: new URLSearchParams(values),
  };
}

function pairing(conversationId: string) {
  const verifier = randomSecret();
  const state = randomSecret();
  const challenge = sha256(verifier).digest('base64url');
  const form = { decision: 'authorize', subject: 'bob', exchange: conversationId, state, challenge };
  const query = '/local-reply?' + new URLSearchParams({ exchange: conversationId, state, challenge });
  return { verifier, state, form, query };
}

async function issue(form: Record<string, string>) {
  const authorized = await http('/local-reply', browserForm('bob', form));
  expect(authorized.status).toBe(200);
  expect(authorized.headers.get('Cache-Control')).toBe('no-store');
  return (await authorized.text()).match(/<pre id="local-reply-code">([\w-]{43})<\/pre>/)?.[1] ?? '';
}

function redeem(code: string, verifier: string, state: string) {
  return http('/local-reply/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, verifier, state }),
  });
}

async function grant(conversationId: string) {
  const { verifier, state, form } = pairing(conversationId);
  const exchanged = await redeem(await issue(form), verifier, state);
  expect(exchanged.status).toBe(200);
  return (await exchanged.json() as { accessToken: string }).accessToken;
}

function propose(token: string, data: Record<string, unknown> = {}, text = wording) {
  return http('/local-reply/propose', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ wording: text, idempotencyKey: 'local-reply-test-wording', ...data }),
  });
}

function exchange(token: string) {
  return http('/local-reply/exchange', { headers: { Authorization: 'Bearer ' + token } });
}

function responseCount() {
  return db.prepare("SELECT count(*) AS count FROM outbox_events WHERE event_type='response.received'").get()?.count;
}

it('requires the selected recipient, same-origin consent, and single-use state-bound S256 proof', async () => {
  const id = await incoming();
  const next = await incoming('other-local-test-question');
  const { verifier, state, form, query } = pairing(id);
  const signedOut = await http(query);
  expect(signedOut.status).toBe(303);
  expect(new URL(signedOut.headers.get('Location')!, env.ORIGIN).searchParams.get('next')).toBe(query);
  expect((await http(query, { headers: { Cookie: users.alice!.cookie } })).status).toBe(404);
  expect((await http(query, { headers: { Cookie: users.casey!.cookie } })).status).toBe(404);
  const page = await http(query, { headers: { Cookie: users.bob!.cookie } });
  expect(await page.text()).toContain('alice (@alice)');
  expect((await http('/local-reply', browserForm('bob', form, 'https://example.net'))).status).toBe(403);
  expect((await http('/local-reply', browserForm('casey', form))).status).toBe(403);
  expect((await http('/local-reply', browserForm('alice', { ...form, subject: 'alice' }))).status).toBe(409);
  expect((await exchange(randomSecret())).status).toBe(401);
  expect((await propose(randomSecret())).status).toBe(401);

  // A native installation or runtime grant is independent of this pairing.
  db.prepare("INSERT INTO oauth_binding (user_id,generation,expires_at) VALUES ('bob','native',unixepoch()+1800)").run();
  const code = await issue(form);
  expect((await redeem(code, randomSecret(), state)).status).toBe(401);
  expect((await redeem(code, verifier, randomSecret())).status).toBe(401);
  const response = await redeem(code, verifier, state);
  expect(response.status).toBe(200);
  const { accessToken, expiresAt } = await response.json() as { accessToken: string; expiresAt: number };
  expect(expiresAt - Math.floor(Date.now() / 1000)).toBeLessThanOrEqual(600);
  expect((await redeem(code, verifier, state)).status).toBe(401);
  const row = JSON.stringify(db.prepare('SELECT * FROM local_reply_grants').all());
  expect(row).not.toContain(code);
  expect(row).not.toContain(accessToken);
  expect(row).not.toContain(verifier);
  expect(db.prepare("SELECT generation FROM oauth_binding WHERE user_id='bob'").get()?.generation).toBe('native');
  const selected = await exchange(accessToken);
  expect(await selected.json()).toMatchObject({ conversationId: id, connectionId, question, peer: { handle: 'alice' } });
  expect((await propose(accessToken, { conversationId: next })).status).toBe(400);
  expect((await propose(accessToken, { answer: 'Spoof' })).status).toBe(400);
  expect((await getConversation(env, 'alice', next)).messages).toHaveLength(1);
});

it('blocks reviewer Vault grants and old codes across enable, disable and password rotation', async () => {
  const reviewerId = 'directory-review-synthetic-alpha';
  const password = randomSecret();
  Object.assign(env, {
    ENVIRONMENT: 'production', DIRECTORY_REVIEW_ENABLED: '1',
    DIRECTORY_REVIEW_PASSWORD_A: password, DIRECTORY_REVIEW_PASSWORD_B: randomSecret(),
    AUTH_LIMITER: { limit: async () => ({ success: true }) },
  });
  const authenticated = await http('/reviewer', {
    method: 'POST', headers: { Origin: env.ORIGIN },
    body: new URLSearchParams({ username: 'directory-review-alder', credential: password }),
  });
  expect(authenticated.status).toBe(303);
  const header = authenticated.headers.get('Set-Cookie')!.split(';')[0];
  const request = (await listInbox(env, reviewerId)).find(item => item.conversation.topic === 'food')!;
  const id = request.conversation.id;
  const sessionId = db.prepare('SELECT id FROM auth_session WHERE user_id=?').get(reviewerId)!.id as string;
  const { verifier, state, form, query } = pairing(id);
  const detail = await http('/api/conversations/' + id, { headers: { Cookie: header } });
  expect(await detail.json()).toMatchObject({ localReply: null });
  expect((await http(query, { headers: { Cookie: header } })).status).toBe(404);
  const issuance = await http('/local-reply', {
    method: 'POST', headers: { Origin: env.ORIGIN, Cookie: header },
    body: new URLSearchParams({ ...form, subject: reviewerId }),
  });
  expect(issuance.status).toBe(403);
  expect(await issuance.json()).toMatchObject({ error: { code: 'local_reply_unavailable' } });
  await expect(issueLocalReplyCode(env, { userId: reviewerId, sessionId }, id, form.challenge, state))
    .rejects.toMatchObject({ code: 'local_reply_unavailable' });

  // Verify stale records left by an earlier build cannot be redeemed or used,
  // even while the browser session and exchange timestamps are still live.
  const legacyCode = randomSecret();
  const legacyBearer = randomSecret();
  const hash = (value: string) => sha256(value).digest('base64url');
  const legacyId = crypto.randomUUID();
  db.prepare(`INSERT INTO local_reply_grants
    (id,conversation_id,owner_user_id,connection_id,session_id,challenge,request_state,code_hash,expires_at)
    VALUES (?,?,?,?,?,?,?,?,unixepoch()+600)`)
    .run(legacyId, id, reviewerId, request.conversation.connectionId, sessionId, form.challenge, state, hash(legacyCode));
  for (const [enabled, secret] of [['1', password], ['0', password], ['1', randomSecret()]] as const) {
    env.DIRECTORY_REVIEW_ENABLED = enabled;
    env.DIRECTORY_REVIEW_PASSWORD_A = secret;
    db.prepare('UPDATE local_reply_grants SET code_hash=?, access_hash=NULL WHERE id=?').run(hash(legacyCode), legacyId);
    expect((await redeem(legacyCode, verifier, state)).status).toBe(401);
    db.prepare('UPDATE local_reply_grants SET code_hash=NULL, access_hash=? WHERE id=?').run(hash(legacyBearer), legacyId);
    expect((await exchange(legacyBearer)).status).toBe(401);
    expect((await propose(legacyBearer)).status).toBe(401);
  }
  expect((await getConversation(env, reviewerId, id)).messages).toHaveLength(1);
  const oldDraftId = crypto.randomUUID();
  db.prepare(`INSERT INTO approvals (id,conversation_id,owner_user_id,proposed_ciphertext,state,created_at,local_reply_grant_id)
    VALUES (?,?,?,?,'pending',unixepoch(),?)`)
    .run(oldDraftId, id, reviewerId, await encrypt(env.CONTENT_KEY, oldDraftId, 'A stale synthetic local draft.'), legacyId);
  db.prepare("UPDATE conversations SET state='awaiting_approval', response_operation_id=? WHERE id=?")
    .run(oldDraftId, id);
  expect(await listApprovals(env, reviewerId)).toEqual([]);
  await expect(decideApproval(env, reviewerId, oldDraftId, 'approve', sessionId)).rejects.toMatchObject({ status: 404 });
  await expireLocalReplyGrants(env);
  expect(db.prepare('SELECT 1 FROM local_reply_grants WHERE id=?').get(legacyId)).toBeUndefined();
  expect(await getConversation(env, reviewerId, id)).toMatchObject({ state: 'awaiting_response' });

  const ordinary = await incoming('normal-vault-after-demo-rotation');
  const normalToken = await grant(ordinary);
  expect((await exchange(normalToken)).status).toBe(200);
  expect((await propose(normalToken)).status).toBe(202);
});

it('copies the selected exchange link or a terminal command that passes shell-sensitive labels literally', async () => {
  const id = await incoming();
  const path = '/local-reply?exchange=' + id;
  expect((await http(path, { headers: { Cookie: users.alice!.cookie } })).status).toBe(404);
  const response = await http(path, { headers: { Cookie: users.bob!.cookie } });
  expect(response.status).toBe(200);
  const page = await response.text();
  expect(page).toContain('a Vault file and a reviewed bank on this computer');
  expect(page).toContain('Reply to a SharedMind exchange');
  expect(page).toContain('send the draft to SharedMind over HTTPS. SharedMind encrypts it for storage.');
  expect(page).not.toContain('local-reply-code');
  const url = env.ORIGIN + '/conversation/?id=' + id;
  const extract = (id: string) => page.match(new RegExp(`<pre id="${id}">([^<]+)</pre>`))?.[1]
    ?.replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&amp;', '&') ?? '';
  const cli = extract('vault-command');
  expect(extract('vault-exchange-link')).toBe(url);
  const bank = '-Fieldwork `echo changed` $(echo changed) "test"';
  const account = 'Personal \\ name $SHELL';
  const stdout = execFileSync('/bin/sh', ['-c', 'pnpm() { printf "%s\\n" "$@"; }\n' + cli], {
    input: bank + '\n' + account + '\n', encoding: 'utf8',
  });
  expect(stdout.split('Vault account label [personal]: ')[1]?.trimEnd().split('\n')).toEqual([
    'vault', 'reply', '--account=' + account, '--exchange=' + url, '--', bank,
  ]);
  const clicks = new Map<string, () => Promise<void>>();
  const buttons = ['vault-exchange-link', 'vault-command'].map(copyTarget => ({
    dataset: { copyTarget }, hidden: true, nextElementSibling: { textContent: '' },
    addEventListener: (_: string, handler: () => Promise<void>) => { clicks.set(copyTarget, handler); },
  }));
  const writeText = vi.fn(async () => {});
  runInNewContext(page.match(/<script>([\s\S]+)<\/script>/)?.[1] ?? '', {
    document: { getElementById: (id: string) => ({ textContent: extract(id) }), querySelectorAll: () => buttons },
    navigator: { clipboard: { writeText } },
  });
  expect(buttons.every(button => !button.hidden)).toBe(true);
  expect(writeText).not.toHaveBeenCalled();
  await clicks.get('vault-exchange-link')!();
  await clicks.get('vault-command')!();
  expect(writeText.mock.calls).toEqual([[url], [cli]]);
  expect(buttons[0]?.nextElementSibling.textContent).toContain('Copied.');
});

it('shows setup only for replyable inbound exchanges and manages only their local pending drafts', async () => {
  const nativeId = await incoming('native-draft-visibility');
  const localId = await incoming('local-draft-visibility');
  const bob = { headers: { Cookie: users.bob!.cookie } };
  const status = async (id: string) => (await http('/api/conversations/' + id, bob)).json<{ localReply: string | null }>();
  expect((await status(nativeId)).localReply).toBe('start');
  await submitResponse(env, 'bob', {
    conversationId: nativeId, decision: 'respond', answer: 'Native draft wording.', idempotencyKey: 'native-draft-confirmed',
  });
  expect((await status(nativeId)).localReply).toBeNull();
  const native = await http('/local-reply?exchange=' + nativeId, bob);
  expect(native.status).toBe(200);
  const existingDraft = await native.text();
  expect(existingDraft).toContain('This exchange already has a draft');
  expect(existingDraft).not.toContain('Copy exchange link');
  expect(existingDraft).not.toContain('Revoke local access');
  expect((await propose(await grant(localId))).status).toBe(202);
  expect((await status(localId)).localReply).toBe('manage');
  const local = await (await http('/local-reply?exchange=' + localId, bob)).text();
  expect(local).toContain('Your local Vault draft is awaiting approval.');
  expect(local).toContain('Revoke local access and discard its pending reply');
  expect(local).not.toContain('Copy exchange link');
});

it('creates one encrypted draft and releases the exact words only via owner approval', async () => {
  const id = await incoming();
  const token = await grant(id);
  expect((await propose(token, {}, ' ' + wording)).status).toBe(400);
  const duplicates = await Promise.all([propose(token), propose(token)]);
  expect(duplicates.map(r => r.status)).toEqual([202, 202]);
  expect(await duplicates[0]!.json()).toEqual(await duplicates[1]!.json());
  expect((await propose(token, { idempotencyKey: 'second-reply-key' }, 'Different wording.')).status).toBe(409);
  expect((await getConversation(env, 'alice', id)).messages).toHaveLength(1);
  expect(responseCount()).toBe(0);
  expect(await listApprovals(env, 'alice')).toEqual([]);
  expect(JSON.stringify(db.prepare('SELECT * FROM approvals').all())).not.toContain(wording);
  const [draft] = await listApprovals(env, 'bob');
  expect(draft?.proposedText).toBe(wording);
  const approvalPath = '/api/approvals/' + draft!.id;
  expect((await http(approvalPath, userJson('alice', { decision: 'approve' }))).status).toBe(404);
  expect((await http(approvalPath, userJson('bob', { decision: 'approve' }))).status).toBe(200);
  expect((await getConversation(env, 'alice', id)).messages.at(-1)).toMatchObject({ text: wording, kind: 'response' });
  expect(responseCount()).toBe(1);
  expect((await exchange(token)).status).toBe(401);
  expect((await propose(token)).status).toBe(401);
});

it('uses the hosted denial path without releasing the proposed wording', async () => {
  const id = await incoming();
  expect((await propose(await grant(id))).status).toBe(202);
  const [draft] = await listApprovals(env, 'bob');
  expect(await decideApproval(env, 'bob', draft!.id, 'deny')).toMatchObject({ state: 'declined' });
  const detail = await getConversation(env, 'alice', id);
  expect(detail.messages.at(-1)?.text).toBe('I can’t answer that request.');
  expect(JSON.stringify(detail)).not.toContain(wording);
});

it('blocks release if the grant expires after review starts and before the release transaction', async () => {
  const id = await incoming();
  expect((await propose(await grant(id))).status).toBe(202);
  const [draft] = await listApprovals(env, 'bob');
  expect(Date.parse(draft!.expiresAt) - Date.now()).toBeLessThanOrEqual(600_000);
  const batch = env.DB.batch.bind(env.DB);
  vi.spyOn(env.DB, 'batch').mockImplementationOnce(async (statements) => {
    db.prepare('UPDATE local_reply_grants SET expires_at=unixepoch()-1').run();
    return batch(statements);
  });
  await expect(decideApproval(env, 'bob', draft!.id, 'approve')).rejects.toMatchObject({ status: 409 });
  expect(responseCount()).toBe(0);
  expect((await getConversation(env, 'alice', id)).messages).toHaveLength(1);
});

it('blocks release when a different browser session was revoked during approval preparation', async () => {
  const id = await incoming();
  expect((await propose(await grant(id))).status).toBe(202);
  const [draft] = await listApprovals(env, 'bob');
  const secret = randomSecret();
  const decidingSession = crypto.randomUUID();
  db.prepare('INSERT INTO auth_session (id,user_id,token_hash,expires_at) VALUES (?, ?, ?, unixepoch()+3600)')
    .run(decidingSession, 'bob', sha256(secret).digest('hex'));
  const batch = env.DB.batch.bind(env.DB);
  const fence = vi.spyOn(env.DB, 'batch').mockImplementationOnce(async (statements) => {
    db.prepare('DELETE FROM auth_session WHERE id=?').run(decidingSession);
    return batch(statements);
  });
  const request = userJson('bob', { decision: 'approve' });
  const response = await http('/api/approvals/' + draft!.id, {
    ...request, headers: { ...request.headers, Cookie: '__Host-sharedmind=' + secret },
  });
  fence.mockRestore();
  expect(response.status).toBe(401);
  expect(responseCount()).toBe(0);
  expect((await getConversation(env, 'alice', id)).messages).toHaveLength(1);
  expect(await listApprovals(env, 'bob')).toMatchObject([{ id: draft!.id }]);
  expect((await http('/api/approvals/' + draft!.id, request)).status).toBe(200);
  expect(responseCount()).toBe(1);
});

it.each(['browser revocation', 'grant expiry', 'owner sign-out', 'connection revocation', 'conversation expiry', 'policy denial'])(
  'rechecks hosted authorization and release gates after upload: %s',
  async (action) => {
    const id = await incoming();
    const token = await grant(id);
    expect((await propose(token)).status).toBe(202);
    const [draft] = await listApprovals(env, 'bob');
    switch (action) {
      case 'browser revocation':
        expect((await http('/local-reply', browserForm('bob', { decision: 'revoke', subject: 'bob', exchange: id }))).status).toBe(200);
        break;
      case 'grant expiry':
        db.prepare('UPDATE local_reply_grants SET expires_at=unixepoch()-1').run();
        break;
      case 'owner sign-out':
        db.prepare('DELETE FROM auth_session WHERE id=?').run(users.bob!.sessionId);
        break;
      case 'connection revocation':
        await revokeConnection(env, 'alice', connectionId);
        break;
      case 'conversation expiry':
        db.prepare('UPDATE conversations SET expires_at=unixepoch()-1 WHERE id=?').run(id);
        break;
      case 'policy denial':
        await updatePolicy(env, 'bob', connectionId, { food: 'approval', hobbies: 'deny', entertainment: 'approval', other: 'deny' });
        break;
    }
    expect((await exchange(token)).status).toBe(401);
    await expect(decideApproval(env, 'bob', draft!.id, 'approve')).rejects.toMatchObject({ status: expect.any(Number) });
    expect(responseCount()).toBe(0);
    expect(JSON.stringify(await getConversation(env, 'alice', id))).not.toContain(wording);
    if (action === 'browser revocation' || action === 'grant expiry' || action === 'owner sign-out') {
      expect(await listApprovals(env, 'bob')).toEqual([]);
      const replacement = await submitResponse(env, 'bob', {
        conversationId: id, idempotencyKey: 'native-replacement-key', decision: 'respond', answer: 'Use a pencil too.',
      });
      expect(replacement.state).toBe('awaiting_approval');
      expect(db.prepare('SELECT id FROM approvals WHERE id=?').get(draft!.id)).toBeUndefined();
    }
  },
);

it('lets a native and local response contend for one draft without overwriting it', async () => {
  const id = await incoming();
  const token = await grant(id);
  const conditional = db.prepare('SELECT count(*) AS count FROM approvals WHERE conversation_id=?');
  const results = await Promise.allSettled([
    propose(token),
    submitResponse(env, 'bob', {
      conversationId: id, idempotencyKey: 'native-during-local', decision: 'respond',
      answer: 'Native path wording.',
    }),
  ]);
  const [local, native] = results;
  const localWon = local?.status === 'fulfilled' && local.value.status === 202;
  expect(localWon).toBe(native?.status === 'rejected');
  expect(conditional.get(id)?.count).toBe(1);
  const [approval] = await listApprovals(env, 'bob');
  expect(approval?.proposedText).toBe(localWon ? wording : 'Native path wording.');
  await decideApproval(env, 'bob', approval!.id, 'approve');
  expect(responseCount()).toBe(1);
  expect((await getConversation(env, 'alice', id)).messages.at(-1)?.text).toBe(approval?.proposedText);
});

it.each(['terminal', 'viewer', 'mobile viewer'])('runs the actual Vault %s through an authorized two-owner exchange', {
  skip: process.env.SHAREDMIND_LOCAL_REPLY_E2E !== '1',
  timeout: 60_000,
}, async (surface) => {
  const server = createServer(async (request, response) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const result = await http(request.url!, {
        method: request.method,
        headers: request.headers as Record<string, string>,
        body: chunks.length ? Buffer.concat(chunks) : undefined,
      });
      response.writeHead(result.status, Object.fromEntries(result.headers));
      response.end(Buffer.from(await result.arrayBuffer()));
    } catch {
      response.writeHead(500).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (typeof address !== 'object' || !address) throw new Error('Expected a loopback socket.');
    env.ORIGIN = 'http://127.0.0.1:' + address.port;
    const id = await incoming();
    const vault = new URL('../../../vault/', import.meta.url);
    const child = spawn(
      surface === 'terminal' ? 'uv' : 'node',
      surface === 'terminal'
        ? ['run', '--locked', '--project', fileURLToPath(vault), 'python', fileURLToPath(new URL('tests/loopback_local_reply.py', vault))]
        : [fileURLToPath(new URL('tests/reply_viewer_loopback.mjs', vault))],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    const logs: Buffer[] = [];
    child.stdout.on('data', (data: Buffer) => logs.push(data));
    child.stderr.on('data', (data: Buffer) => logs.push(data));
    child.stdin.end(JSON.stringify({
      origin: env.ORIGIN, conversationId: id, alice: users.alice!.cookie, bob: users.bob!.cookie, wording, mobile: surface === 'mobile viewer',
    }));
    try {
      const exit = await new Promise<number | null>((resolve, reject) => {
        child.once('error', reject);
        child.once('close', resolve);
      });
      expect(exit, Buffer.concat(logs).toString()).toBe(0);
    } finally {
      child.kill();
    }
    expect((await getConversation(env, 'alice', id)).messages.at(-1)).toMatchObject({ kind: 'response', text: wording });
    expect(responseCount()).toBe(1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
