import { McpError, type CallToolResult, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { getConnection, updatePolicy } from '../broker/account';
import { BrokerError, uid } from '../broker/contracts';
import { seconds, type BrokerEnv } from '../broker/db';
import { permissionRevision, type PermissionReview } from '../broker/permission-review';
import { listMessageTopics, setMessageTopicPolicy, topicMode } from '../broker/topics';
import { channelSettingsInput, getChannelSettings, setChannelSettings } from '../broker/unattended';
import { appProof, proofInput, type AppSubject } from '../mcp-app/proof';
import { currentAccessTokenCondition } from '../token-ledger';
import { permissionCard } from './card';

const OPEN = 'review_connection_permissions';
const APPLY = 'apply_connection_permission';
const URI = 'ui://sharedmind/connection-permissions-v1.html';
const MIME = 'text/html;profile=mcp-app';
const META = 'sharedmind/permissions';

const changeInput = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('general'), mode: z.enum(['approval', 'deny']) }),
  z.strictObject({ kind: z.literal('topic'), topicId: uid, mode: topicMode }),
  z.strictObject({ kind: z.literal('unattended'), settings: channelSettingsInput }),
]);
const openInput = z.strictObject({ connectionId: uid.describe('An accepted connection ID from list_connections.'),
  change: changeInput.optional().describe('An optional change to preview. Leave out to browse the current controls.') });
const openOutput = z.strictObject({
  connectionId: uid,
  peer: z.strictObject({ displayName: z.string(), handle: z.string() }),
  general: z.enum(['approval','deny']),
  channel: z.strictObject({ enabled: z.boolean(), peerEnabled: z.boolean(), active: z.boolean(), maxTurns: z.number().int(), expiresAt: z.iso.datetime().nullable() }),
  settingsUrl: z.url(),
});
const applyOutput = z.strictObject({ status: z.literal('applied'), connectionId: uid, change: changeInput });
const signedChange = z.strictObject({ connectionId: uid, revision: z.string(), expiresAt: z.number().int(), change: changeInput });
const proofs = appProof('SharedMind MCP connection permission decision v1', signedChange);
const schema = (s: z.ZodType) => z.toJSONSchema(s) as Tool['inputSchema'];

export const permissionAppTools: Tool[] = [
  {
    name: OPEN, title: 'Review connection permissions',
    description: 'Show your current reply permissions with one accepted person or preview a requested change. The card distinguishes general replies, named topics and both people’s opt-ins for unattended conversation. Opening the card changes nothing. The owner reviews and applies a single change inside ChatGPT.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: schema(openInput), outputSchema: schema(openOutput),
    _meta: { ui: { resourceUri: URI, visibility: ['model', 'app'] }, 'openai/outputTemplate': URI, 'openai/widgetAccessible': true },
  },
  {
    name: APPLY, title: 'Apply reviewed connection permission',
    description: 'Apply the exact change displayed on the permission card when the owner confirms it. Requires a current private, connection-specific proof.',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    inputSchema: schema(proofInput), outputSchema: schema(applyOutput),
    _meta: { ui: { resourceUri: URI, visibility: ['app'] }, 'openai/visibility': 'private', 'openai/widgetAccessible': true },
  },
];
export const permissionAppResource = { uri: URI, name: 'sharedmind-connection-permissions', title: 'SharedMind connection permissions', mimeType: MIME };
export function readPermissionAppResource(origin: string) {
  return { contents: [{
    uri: URI, mimeType: MIME, text: permissionCard(OPEN, APPLY, origin),
    _meta: { ui: { domain: origin, prefersBorder: true, csp: { connectDomains: [], resourceDomains: [] } },
      'openai/widgetDomain': origin, 'openai/widgetPrefersBorder': true,
      'openai/widgetCSP': { connect_domains: [], resource_domains: [], redirect_domains: [origin] } },
  }] };
}

async function liveRevision(env: BrokerEnv, subject: AppSubject, connectionId: string) {
  return env.DB.prepare(`SELECT ${permissionRevision('?1','?2')} AS revision FROM connections
    WHERE id=?2 AND state='active' AND ?1 IN (user_a_id,user_b_id) AND ${currentAccessTokenCondition('?1','?3','?4')}`)
    .bind(subject.userId, connectionId, subject.generation, subject.tokenHash).first<string>('revision');
}

const modeText = {
  approval: 'Review each reply before sharing', deny: 'Block assistant disclosures', inherit: 'Use the general rule',
};
async function openPermissions(env: BrokerEnv, subject: AppSubject, input: z.infer<typeof openInput>, canWrite: boolean): Promise<CallToolResult> {
  const { connectionId, change } = input;
  const revision = await liveRevision(env, subject, connectionId);
  if (revision === null) throw new BrokerError(403, 'unavailable', 'This connection is unavailable.');
  const [peer, channel, topics] = await Promise.all([
    getConnection(env, subject.userId, connectionId), getChannelSettings(env, subject.userId, connectionId),
    listMessageTopics(env, subject.userId, connectionId),
  ]);
  let proposed = '';
  if (change?.kind === 'general' && peer.policy.other !== change.mode) {
    proposed = 'General reply rule: ' + modeText[peer.policy.other] + ' → ' + modeText[change.mode] + '. Named topics that use the general rule follow this change.';
  }
  if (change?.kind === 'topic') {
    const topic = topics.find(row => row.id === change.topicId);
    if (!topic) throw new BrokerError(404, 'unavailable', 'Choose a visible topic in this connection.');
    if (topic.policy !== change.mode) proposed = '“' + topic.label + '” reply rule: ' + modeText[topic.policy] + ' → ' + modeText[change.mode]
      + (change.mode === 'inherit' ? ' (' + modeText[peer.policy.other] + ')' : '') + '.';
  }
  if (change?.kind === 'unattended') {
    const settings = change.settings;
    if (settings.enabled) {
      proposed = 'Allow both assistants to exchange general messages without individual review, up to ' + settings.maxTurns +
        ' replies per new run' + (settings.durationHours === null ? ', until you pause.' : ', for the next ' + settings.durationHours + (settings.durationHours === 1 ? ' hour.' : ' hours.'))
        + ' Each reply goes to the other person. Your assistant is instructed to use the shared conversation and general knowledge. It can make mistakes. Both people must opt in. The shorter limits apply. Changing consent ends existing runs.';
    } else if (channel.enabled) proposed = 'Pause your side of unattended conversation now. Current runs end and cannot resume.';
  }
  const expiresAt = Math.min(seconds() + 180, subject.expiresAt ?? Infinity);
  if (await liveRevision(env, subject, connectionId) !== revision || expiresAt <= seconds()) {
    throw new BrokerError(409, 'review_expired', 'Permissions changed. Open them again.');
  }
  const editable = canWrite && Boolean(subject.clientId);
  const proof = editable && proposed && change
    ? await proofs.create(env.CONTENT_KEY, subject, { connectionId, revision, expiresAt, change }) : null;
  const settingsUrl = new URL('/connections/', env.ORIGIN).href;
  const summary = { connectionId, peer: { displayName: peer.displayName, handle: peer.handle }, general: peer.policy.other, channel, settingsUrl };
  const detail = { ...summary, topics, editable, proposed, proposedKind: change?.kind ?? null, proof, expiresAt, same: !!change && !proposed };
  const text = 'Your general reply rule for @' + peer.handle + ' is “' + modeText[peer.policy.other] + '”. Your side of unattended conversation is '
    + (channel.enabled ? 'enabled' : 'paused') + ', and the other person ' + (channel.peerEnabled ? 'has' : 'has not') + ' opted in. '
    + (change ? 'The requested change has not been applied. ' : '') + 'Use the permission card or open ' + settingsUrl;
  return { structuredContent: summary, content: [{ type: 'text', text }], _meta: { [META]: detail } };
}

export async function callPermissionApp(env: BrokerEnv, subject: AppSubject, name: string, args: unknown, canWrite: boolean): Promise<CallToolResult> {
  const fail = (text: string): CallToolResult => ({ isError: true, content: [{ type: 'text', text }] });
  if (name === OPEN) {
    const input = openInput.safeParse(args);
    if (!input.success) return fail('Choose a connection and a supported permission change.');
    try { return await openPermissions(env, subject, input.data, canWrite); }
    catch (error) { return fail(error instanceof BrokerError ? error.message : 'Could not load the current settings. Open connection permissions again.'); }
  }
  if (name !== APPLY) throw new McpError(-32602, 'Unknown tool');
  const input = proofInput.safeParse(args);
  if (!canWrite || !subject.clientId || !input.success) return fail('A current private permission review with write access is required.');
  const proof = await proofs.verify(env.CONTENT_KEY, subject, input.data.proof);
  if (!proof) return fail('Open a fresh permission review for this change.');
  const { connectionId, revision, expiresAt, change } = proof;
  const authority: PermissionReview = { channel: 'app', revision, expiresAt, generation: subject.generation, tokenHash: subject.tokenHash };
  try {
    if (change.kind === 'unattended') {
      await setChannelSettings(env, subject.userId, authority, connectionId, change.settings);
    } else if (change.kind === 'topic') {
      await setMessageTopicPolicy(env, subject.userId, connectionId, change.topicId, change.mode, authority);
    } else {
      const peer = await getConnection(env, subject.userId, connectionId);
      await updatePolicy(env, subject.userId, connectionId, { ...peer.policy, other: change.mode }, authority);
    }
  } catch {
    return fail('Could not confirm this permission change. Reopen the card to see the current setting before trying again.');
  }
  return { structuredContent: { status: 'applied', connectionId, change }, content: [{ type: 'text', text: 'SharedMind applied the reviewed permission change.' }] };
}
