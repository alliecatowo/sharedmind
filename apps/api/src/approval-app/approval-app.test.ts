import { readFileSync } from 'node:fs';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { seconds } from '../broker/db';
import { acceptInvitation, createInvitation, getProfile, revokeConnection, setProfile, updatePolicy } from '../broker/account';
import { getConversation, listApprovals, sendRequest, submitResponse } from '../broker/messaging';
import { saveOutgoingDraft } from '../broker/outgoing-messages';
import { sqliteBinding } from '../sqlite-test-binding';
import { resourceServer } from '../mcp';
import { workspaceApp } from '../project-workspace';
import { projectResource } from '../project-app';
import { personalReplyResource } from '../personal-reply-app';
import { memoryAppResource } from '../memory-app';
import { permissionAppResource } from '../permission-app';
import type { Env } from '../env';
import { approvalAppResource, approvalAppTools, callApprovalApp, readApprovalAppResource } from '.';

vi.mock('../oauth', () => ({ grantIsLive: vi.fn(), scopes: ['sharedmind:read', 'sharedmind:write'] }));
vi.mock('@cloudflare/workers-oauth-provider', () => ({
  OAuthResourceServer: class {
    constructor(private readonly options: {
      handler: { fetch: (request: Request, env: Env, context: unknown) => Promise<Response> };
    }) {}
    fetch(request: Request, env: Env) {
      return this.options.handler.fetch(request, env, {
        props: { userId: statement.userId, generation: statement.generation, tokenHash: statement.tokenHash },
        auth: { clientId: statement.clientId, scope: ['sharedmind:read', 'sharedmind:write'] },
      });
    }
  },
}));

const statement = {
  userId: 'owner', generation: 'synthetic-generation', clientId: 'synthetic-client', tokenHash: 'a'.repeat(64),
};
const question = 'What is the cover title of the fictional hobby notebook?';
const answer = 'Aster Notebook <em>verbatim</em>';
const reviewKey = 'sharedmind/review';
let db: DatabaseSync;
let env: Env;
let connectionId: string;
let exchangeId: string;
const open = (overrides = {}, canWrite = true) =>
  callApprovalApp(env, { ...statement, ...overrides }, 'review_pending_messages', {}, canWrite);
const send = (proof: string, overrides = {}) =>
  callApprovalApp(env, { ...statement, ...overrides }, 'approve_private_message', { proof }, true);

beforeEach(async () => {
  db = new DatabaseSync(':memory:');
  for (const migration of ['0001_auth.sql', '0002_broker.sql', '0031_personal_invitation_review.sql', '0003_events.sql', '0006_oauth_token_ledger.sql', '0007_oauth_grant_state.sql', '0010_local_reply.sql', '0014_outgoing_messages.sql','0016_unattended_channels.sql', '0018_message_topics.sql']) {
    db.exec(readFileSync(new URL(`../../migrations/${migration}`, import.meta.url), 'utf8'));
  }
  env = { DB: sqliteBinding(db), ORIGIN: 'https://sharedmind.example', QUEUE: { send: vi.fn() },
    CONTENT_KEY: btoa('K'.repeat(32)) } as unknown as Env;
  for (const user of ['owner', 'partner']) {
    db.prepare('INSERT INTO auth_user (id, username) VALUES (?, ?)').run(user, user);
    await setProfile(env, user, { handle: user, displayName: user === 'partner' ? 'Actual Partner' : 'Owner' });
  }
  const invitation = await createInvitation(env, 'partner');
  connectionId = (await acceptInvitation(env, 'owner', invitation.code)).id;
  db.prepare('INSERT INTO oauth_binding (user_id,generation,expires_at) VALUES (?,?,?)')
    .run(statement.userId, statement.generation, seconds() + 3600);
  db.prepare(`INSERT INTO oauth_token_ledger (token_hash,user_id,generation,provider_grant_id,client_id,kind,expires_at)
    VALUES (?,?,?,?,?,'access',?)`).run(statement.tokenHash, statement.userId, statement.generation,
    'test-grant', statement.clientId, seconds() + 900);
  exchangeId = (await sendRequest(env, 'partner', {
    agentId: (await getProfile(env, 'owner'))!.agentId, topic: 'hobbies', question, idempotencyKey: 'fixture-incoming',
  })).conversationId;
  await submitResponse(env, 'owner', {
    conversationId: exchangeId, decision: 'respond', idempotencyKey: 'fixture-draft', answer,
  });
});

afterEach(() => db.close());

function resultItems(result: Awaited<ReturnType<typeof open>>) {
  return (result._meta?.[reviewKey] as { items?: Array<{ id: string; kind: 'reply' | 'outgoing'; proof: string; expiresAt: number }> } | undefined)?.items ?? [];
}

async function rpc(method: string, params?: object) {
  const response = await resourceServer(env).fetch(new Request(env.ORIGIN + '/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  }), env, {} as ExecutionContext);
  expect(response.status).toBe(200);
  const envelope = await response.json() as Record<string, unknown>;
  expect(envelope.error).toBeUndefined();
  return envelope.result;
}

describe('MCP approval card', () => {
  it('describes a standard sandbox resource and app-only send action', () => {
    const [review, release] = approvalAppTools;
    expect(review._meta?.ui).toEqual({ resourceUri: approvalAppResource.uri, visibility: ['model', 'app'] });
    expect(release._meta?.ui).toEqual({ visibility: ['app'] });
    const { contents: [resource] } = readApprovalAppResource(approvalAppResource.uri, env.ORIGIN);
    expect(resource.mimeType).toBe('text/html;profile=mcp-app');
    expect(resource.text).toContain('Keep private');
    expect(resource.text).not.toContain(answer);
    expect(resource._meta.ui).toMatchObject({ domain: env.ORIGIN, csp: { connectDomains: [], resourceDomains: [] } });
    expect(resource._meta['openai/widgetCSP'].redirect_domains).toEqual([env.ORIGIN]);
    expect(() => readApprovalAppResource('ui://different/resource.html', env.ORIGIN)).toThrow();
  });


  it('keeps private writes callable by their card without declaring that they open another card', async () => {
    const { tools } = await rpc('tools/list') as { tools: Tool[] };
    const actions = [
      { name: 'approve_private_message', opener: 'review_pending_messages', resource: approvalAppResource },
      { name: 'apply_connection_permission', opener: 'review_connection_permissions', resource: permissionAppResource },
      { name: 'send_personal_reply', opener: 'write_personal_reply', resource: personalReplyResource },
      { name: 'apply_memory_access', opener: 'review_memory_access', resource: memoryAppResource },
      { name: 'publish_reviewed_project_update', opener: 'review_project_update', resource: projectResource },
      { name: 'create_project_invite_link', opener: 'open_project_workspace', resource: workspaceApp.resource },
    ];
    const privateWrites = tools.filter(tool =>
      tool.annotations?.readOnlyHint === false && tool._meta?.['openai/visibility'] === 'private');
    expect(privateWrites.map(tool => tool.name).sort()).toEqual(actions.map(action => action.name).sort());
    for (const { name, opener, resource } of actions) {
      const action = privateWrites.find(tool => tool.name === name)!;
      expect(action._meta?.ui).toEqual({ visibility: ['app'] });
      expect(action._meta?.['openai/widgetAccessible']).toBe(true);
      expect(action._meta).not.toHaveProperty('openai/outputTemplate');
      const opens = tools.find(tool => tool.name === opener)!;
      expect(opens._meta?.ui).toMatchObject({ resourceUri: resource.uri, visibility: expect.arrayContaining(['app', 'model']) });
      expect(opens._meta?.['openai/outputTemplate']).toBe(resource.uri);
      // A raw MCP caller has write scope in this fixture, but never received the card-private confirmation proof.
      expect(await rpc('tools/call', { name, arguments: {} })).toMatchObject({ isError: true });
    }
    const save = tools.find(tool => tool.name === 'save_memory')!;
    const prepareInvite = tools.find(tool => tool.name === 'prepare_project_invite_link')!;
    expect(prepareInvite._meta?.ui).toEqual({ visibility: ['app'] });
    expect(prepareInvite._meta?.['openai/visibility']).toBe('private');
    expect(prepareInvite.annotations?.readOnlyHint).toBe(true);
    expect(save._meta?.ui).toMatchObject({ resourceUri: memoryAppResource.uri, visibility: expect.arrayContaining(['app', 'model']) });
    expect(save._meta?.['openai/outputTemplate']).toBe(memoryAppResource.uri);
  });

  it('registers the resource and correctly envelopes MCP JSON-RPC results', async () => {
    const init = await rpc('initialize', { protocolVersion: '2025-11-25', clientInfo: {
      name: 'synthetic-app-host', version: '1.0.0',
    }, capabilities: {} });
    expect(init).toMatchObject({ capabilities: { resources: {}, tools: {} } });
    expect(await rpc('resources/list')).toEqual({ resources: [workspaceApp.resource, approvalAppResource, permissionAppResource, personalReplyResource, memoryAppResource, projectResource] });
    expect(approvalAppResource.uri).toBe('ui://sharedmind/review-pending-messages-v2.html');
    for (const uri of [approvalAppResource.uri, 'ui://sharedmind/review-pending-messages-v1.html']) {
      expect(await rpc('resources/read', { uri })).toMatchObject({
        contents: [{ uri, mimeType: 'text/html;profile=mcp-app', text: expect.stringContaining(env.ORIGIN + '/approvals/') }],
      });
    }
    expect(await rpc('tools/list')).toMatchObject({ tools: expect.arrayContaining([
      expect.objectContaining({ name: 'review_pending_messages', annotations: expect.objectContaining({ readOnlyHint: true, destructiveHint: false }) }),
      expect.objectContaining({ name: 'approve_private_message', annotations: expect.objectContaining({ readOnlyHint: false, destructiveHint: true }) }),
    ]) });
    const openResult = await rpc('tools/call', { name: 'review_pending_messages', arguments: {} });
    expect(openResult).toMatchObject({ _meta: { [reviewKey]: { items: [{ text: answer }] } } });
  });

  it('returns exact review data only in widget metadata and gives missing write permission a link', async () => {
    const result = await open();
    expect(result._meta).toMatchObject({
      [reviewKey]: { items: [{
        kind: 'reply', text: answer, peer: { handle: 'partner', displayName: 'Actual Partner' },
        proof: expect.any(String),
      }] },
    });
    expect(result.structuredContent).toEqual({ status: 'ready', reviewUrl: env.ORIGIN + '/approvals/',
      outgoingReviewUrl: env.ORIGIN + '/compose/' });
    expect(JSON.stringify(result.content)).not.toContain(answer);
    expect(JSON.stringify(result.structuredContent)).not.toContain('partner');
    expect(JSON.stringify(result.structuredContent)).not.toContain(resultItems(result)[0].proof);
    expect((await open({}, false))._meta).toBeUndefined();
    expect((await open({ clientId: '' }))._meta).toBeUndefined();
    expect((await open({ userId: 'partner' }))._meta).toBeUndefined();
    expect(await listApprovals(env, 'partner')).toEqual([]);
    expect((await getConversation(env, 'partner', exchangeId)).messages.map(m => m.kind)).toEqual(['request']);
  });

  it('atomically releases one exact reply and never repeats the visible effect', async () => {
    const proof = resultItems(await open())[0].proof;
    const [one, two] = await Promise.all([send(proof), send(proof)]);
    expect([one, two].filter(response => response.isError !== true)).toHaveLength(1);
    expect([one, two].filter(response => response.isError !== true)[0].structuredContent).toEqual({ status: 'sent' });
    expect((await getConversation(env, 'partner', exchangeId)).messages.map(m => m.text)).toEqual([question, answer]);
    expect(db.prepare("SELECT COUNT(*) AS count FROM outbox_events WHERE event_type='response.received'").get()?.count).toBe(1);
    expect(await send(proof)).toMatchObject({ isError: true });
  });

  it('can review an outgoing draft and confirms only the selected item', async () => {
    const text = 'Fictional exact outgoing question?';
    const draft = await saveOutgoingDraft(env, 'owner', {
      text, topic: 'hobbies', agentId: (await getProfile(env, 'partner'))!.agentId, idempotencyKey: 'fixture-outbound',
    }, { channel: 'assistant', oauth: statement });
    const result = await open();
    expect(JSON.stringify(result.content)).not.toContain(text);
    expect(result._meta).toMatchObject({ [reviewKey]: { items: [
      { kind: 'reply' },
      { kind: 'outgoing', id: draft.id, text, peer: { handle: 'partner', displayName: 'Actual Partner' } },
    ] } });
    const outgoing = resultItems(result).find(item => item.kind === 'outgoing')!;
    expect(db.prepare("SELECT COUNT(*) AS count FROM messages WHERE kind='request'").get()?.count).toBe(1);
    const results = await Promise.all([send(outgoing.proof), send(outgoing.proof)]);
    expect(results.filter(result => result.isError !== true)).toMatchObject([{ structuredContent: { status: 'sent' } }]);
    expect(await send(outgoing.proof)).toMatchObject({ isError: true });
    expect(db.prepare("SELECT COUNT(*) AS count FROM messages WHERE kind='request'").get()?.count).toBe(2);
    expect((await getConversation(env, 'partner', exchangeId)).messages.map(message => message.kind)).toEqual(['request']);
    expect((await listApprovals(env, 'owner'))[0].proposedText).toBe(answer);
  });

  it('rejects a missing or expired proof and a changed user, grant, client or access token', async () => {
    const proof = resultItems(await open())[0].proof;
    expect(await send('')).toMatchObject({ isError: true });
    for (const changed of [
      { userId: 'partner' }, { generation: 'obsolete' }, { clientId: 'other-client' }, { tokenHash: 'b'.repeat(64) },
    ]) expect(await send(proof, changed)).toMatchObject({ isError: true });
    const expired = await open({ expiresAt: seconds() - 1 });
    expect(resultItems(expired)).toHaveLength(0);
    expect((await listApprovals(env, 'owner'))[0].proposedText).toBe(answer);
  });

  it('requires an unchanged audience, current policy, and live OAuth at the final write', async () => {
    const oldPeer = resultItems(await open())[0].proof;
    await setProfile(env, 'partner', { handle: 'new-handle', displayName: 'Actual Partner' });
    expect(await send(oldPeer)).toMatchObject({ isError: true });
    const newPeer = resultItems(await open())[0].proof;
    await updatePolicy(env, 'owner', connectionId, {
      food: 'approval', hobbies: 'deny', entertainment: 'approval', other: 'deny',
    });
    expect(await send(newPeer)).toMatchObject({ isError: true });
    expect(resultItems(await open())).toHaveLength(0);
    await updatePolicy(env, 'owner', connectionId, {
      food: 'approval', hobbies: 'approval', entertainment: 'approval', other: 'approval',
    });
    const otherwiseLive = resultItems(await open())[0].proof;
    db.prepare('UPDATE oauth_token_ledger SET revoked_at=unixepoch() WHERE token_hash=?').run(statement.tokenHash);
    expect(await send(otherwiseLive)).toMatchObject({ isError: true });
    expect(resultItems(await open())).toHaveLength(0);
    await revokeConnection(env, 'owner', connectionId);
    expect(await send(otherwiseLive)).toMatchObject({ isError: true });
    expect(db.prepare("SELECT COUNT(*) AS count FROM messages WHERE kind='response'").get()?.count).toBe(0);
  });
});
