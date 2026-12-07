import { McpError, type CallToolResult, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { BrokerError, instant, uid } from '../broker/contracts';
import { seconds, type BrokerEnv } from '../broker/db';
import { checkProjectInviteOwner, createProjectInviteInput, issueProjectInviteLink } from '../broker/project-invite-links';
import { projectUrl } from '../broker/project-url';
import { appProof, proofInput, type AppSubject } from '../mcp-app/proof';

const input = createProjectInviteInput.extend({ projectId: uid });
const confirmed = input.extend(proofInput.shape);
const proofs = appProof('SharedMind project invitation v1', input.extend({ expiresAt: z.number().int().positive() }));
const reviewOutput = input.pick({ projectId: true, entryId: true, role: true, days: true }).extend({ status: z.literal('ready') });
const output = z.strictObject({
  status: z.literal('issued'), projectId: uid, entryId: uid.optional(), role: createProjectInviteInput.shape.role, expiresAt: instant,
});

const privateMeta = { ui: { visibility: ['app'] }, 'openai/visibility': 'private', 'openai/widgetAccessible': true };
const prepareTool: Tool = {
  name: 'prepare_project_invite_link',
  title: 'Review the project invitation',
  description: 'Prepare a private confirmation for the exact project, role and expiry selected in the owner’s workspace.',
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: z.toJSONSchema(input, { io: 'input' }) as Tool['inputSchema'],
  outputSchema: z.toJSONSchema(reviewOutput) as Tool['inputSchema'],
  _meta: privateMeta,
};
const createTool: Tool = {
  name: 'create_project_invite_link',
  title: 'Create a project invitation link',
  description: 'Create the single-use link for the role and duration selected by the project owner in their workspace. The owner can copy and share the link privately.',
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  inputSchema: z.toJSONSchema(confirmed, { io: 'input' }) as Tool['inputSchema'],
  outputSchema: z.toJSONSchema(output) as Tool['inputSchema'],
  _meta: privateMeta,
};
export const projectInviteTools = [prepareTool, createTool];

function failure(text: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text }] };
}

export async function callProjectInviteLink(env: BrokerEnv, subject: AppSubject, name: string, args: unknown, canWrite: boolean): Promise<CallToolResult> {
  if (name !== prepareTool.name && name !== createTool.name) throw new McpError(-32602, 'Unknown project invitation tool.');
  if (!canWrite || !subject.clientId) return failure('Open the project workspace with write access to create an invitation link.');
  if (name === prepareTool.name) {
    const request = input.safeParse(args);
    if (!request.success) return failure('Select the project, a viewer or editor role, and a duration of one or seven days.');
    const { projectId, entryId, role, days } = request.data;
    const expiresAt = Math.min(seconds() + 300, subject.expiresAt ?? Infinity);
    try {
      const proof = await proofs.create(env.CONTENT_KEY, subject, { ...request.data, expiresAt });
      await checkProjectInviteOwner(env, subject.userId, projectId, { channel: 'assistant', oauth: subject, expiresAt }, entryId);
      return { structuredContent: { status: 'ready', projectId, ...(entryId && { entryId }), role, days },
        content: [{ type: 'text', text: 'Your project invitation selection is ready.' }],
        _meta: { 'sharedmind/project-invite-review': { proof } } };
    } catch (error) {
      return failure(error instanceof BrokerError ? error.message : 'Could not prepare this invitation. Reopen the project workspace.');
    }
  }
  const request = confirmed.safeParse(args);
  if (!request.success) return failure('Use a fresh invitation selection from the project workspace.');
  const { projectId, entryId, role, days, idempotencyKey, proof } = request.data;
  try {
    const intent = await proofs.verify(env.CONTENT_KEY, subject, proof);
    if (!intent || intent.projectId !== projectId || intent.entryId !== entryId || intent.role !== role || intent.days !== days || intent.idempotencyKey !== idempotencyKey) {
      return failure('The invitation selection changed or expired. Open a fresh invitation in the project workspace.');
    }
    const link = await issueProjectInviteLink(env, subject.userId, projectId, { role, days, idempotencyKey, entryId },
      { channel: 'assistant', oauth: subject, expiresAt: intent.expiresAt });
    const details = { projectId, ...(entryId && { entryId }), role: link.role, expiresAt: link.expiresAt };
    const url = new URL('/projects/', env.ORIGIN);
    url.hash = 'invite=' + link.token;
    return { structuredContent: output.parse({ status: 'issued', ...details }),
      content: [{ type: 'text', text: 'Your single-use invitation link is ready to copy in the project workspace.' }],
      _meta: { 'sharedmind/project-invite': { ...details, url: url.href } } };
  } catch (error) {
    if (error instanceof BrokerError && error.code !== 'invite_link_unavailable') return failure(error.message);
    return failure('Check unused links under People → Invite by link before creating another. ' + projectUrl(env.ORIGIN, projectId) + '#project-people-head');
  }
}
