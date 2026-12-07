import { McpError, type CallToolResult, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { BrokerError, idempotencyKey, uid } from '../broker/contracts';
import { fingerprint } from '../broker/crypto';
import { seconds, type BrokerEnv } from '../broker/db';
import { addProjectEntry, addProjectEntryInput, getProject, projectWriteOutput } from '../broker/projects';
import { projectUrl } from '../broker/project-url';
import { appProof, proofInput, type AppSubject } from '../mcp-app/proof';
import { appMimeType, inlineResource } from '../mcp-app/resource';
import { projectReviewCard } from './card';

const review = 'review_project_update';
const publish = 'publish_reviewed_project_update';
const uri = 'ui://sharedmind/project-update-v1.html';
const metadataKey = 'sharedmind/project-update';
const reviewInput = addProjectEntryInput.extend({ projectId: uid });
const publishInput = proofInput.extend({ text: addProjectEntryInput.shape.text });
const reviewOutput = z.strictObject({ status: z.enum(['ready', 'website']), projectUrl: z.url() });
const signedAction = z.strictObject({
  projectId: uid, kind: addProjectEntryInput.shape.kind, wordingHash: z.string(),
  idempotencyKey, expiresAt: z.number().int(),
});
const proofs = appProof('SharedMind project update v1', signedAction);
const schema = (s: z.ZodType) => z.toJSONSchema(s, { io: 'input' }) as Tool['inputSchema'];

export const projectReviewTools: Tool[] = [
  {
    name: review, title: 'Review a project update',
    description: 'When the person asks to contribute to a specific project as its owner or editor, prepare the proposed entry for their review. Supply the exact wording, kind and project ID. Reuse the key and wording on retry. The person confirms publication in the card. Current and future members, their connected assistants and active project reader key holders can read published entries. In a client without cards, show the project URL and wording for the person to add on the website. Never include private notes, chats, files or other projects by inference.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: schema(reviewInput), outputSchema: schema(reviewOutput),
    _meta: { ui: { resourceUri: uri, visibility: ['model', 'app'] }, 'openai/outputTemplate': uri, 'openai/widgetAccessible': true },
  },
  {
    name: publish, title: 'Publish a reviewed project update',
    description: 'Publish the exact entry shown in the project card after the person chooses Add to project. Requires its private, short-lived review proof.',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    inputSchema: schema(publishInput), outputSchema: schema(projectWriteOutput),
    _meta: { ui: { resourceUri: uri, visibility: ['app'] }, 'openai/visibility': 'private', 'openai/widgetAccessible': true },
  },
];

export const projectResource = { uri, name: 'sharedmind-project-update', title: 'Review a project update', mimeType: appMimeType };
export function readProjectResource(origin: string) {
  return inlineResource(uri, origin, projectReviewCard(publish, origin));
}

function failure(text: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text }] };
}

export async function callProjectApp(env: BrokerEnv, subject: AppSubject, name: string, args: unknown, canWrite: boolean): Promise<CallToolResult> {
  const access = { channel: 'assistant' as const, oauth: subject };
  if (name !== review && name !== publish) throw new McpError(-32602, 'Unknown tool');
  try {
    if (name === review) {
      const request = reviewInput.safeParse(args);
      if (!request.success) return failure('Choose a project, entry type, wording and a valid retry key.');
      const { projectId, kind, text, idempotencyKey } = request.data;
      const project = await getProject(env, subject.userId, projectId, access);
      if (project.role === 'viewer') return failure('Your viewer role allows reading this project. An editor or owner can contribute.');
      const url = projectUrl(env.ORIGIN, projectId);
      const expiresAt = Math.min(seconds() + 300, subject.expiresAt ?? Infinity);
      if (expiresAt <= seconds()) return failure('Reconnect SharedMind to open this review.');
      if (!subject.clientId || !canWrite) {
        return { structuredContent: { status: 'website', projectUrl: url },
          content: [{ type: 'text', text: 'To add this wording yourself, open the project on SharedMind: ' + url }] };
      }
      const wordingHash = await fingerprint(env.CONTENT_KEY, ['project entry wording', text]);
      const proof = await proofs.create(env.CONTENT_KEY, subject, { projectId, kind, wordingHash, idempotencyKey, expiresAt });
      return { structuredContent: { status: 'ready', projectUrl: url },
        content: [{ type: 'text', text: 'Review this entry in the project card. If your client has no card, you can add the wording on the project page: ' + url }],
        _meta: { [metadataKey]: { projectTitle: project.title, ownerHandle: project.owner.handle, kind, text, proof, expiresAt } } };
    }

    if (!canWrite || !subject.clientId) return failure('A current project review card with write access is required.');
    const request = publishInput.safeParse(args);
    if (!request.success) return failure('Open a fresh review card for this project entry.');
    const proof = await proofs.verify(env.CONTENT_KEY, subject, request.data.proof);
    if (!proof || proof.wordingHash !== await fingerprint(env.CONTENT_KEY, ['project entry wording', request.data.text])) {
      return failure('The review expired or the wording changed. Open a fresh project review card.');
    }
    const result = await addProjectEntry(env, subject.userId, proof.projectId, {
      kind: proof.kind, text: request.data.text, idempotencyKey: proof.idempotencyKey,
    }, access);
    return { structuredContent: projectWriteOutput.parse(result), content: [{ type: 'text', text: 'Added the reviewed entry to the project.' }] };
  } catch (error) {
    return failure(error instanceof BrokerError ? error.message : 'SharedMind could not confirm this action. Check the project before trying again.');
  }
}
