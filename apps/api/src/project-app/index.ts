import { McpError, type CallToolResult, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { BrokerError, idempotencyKey, uid } from '../broker/contracts';
import { fingerprint } from '../broker/crypto';
import { seconds, type BrokerEnv } from '../broker/db';
import { addProjectEntry, addProjectEntryInput, editProjectEntry, editProjectEntryInput, getProject, prepareProjectEdit, projectWriteOutput } from '../broker/projects';
import { projectEntryUrl, projectUrl } from '../broker/project-url';
import { appProof, proofInput, type AppSubject } from '../mcp-app/proof';
import { appMimeType, inlineResource } from '../mcp-app/resource';
import { projectReviewCard } from './card';

const review = 'review_project_update';
const edit = 'review_project_edit';
const publish = 'publish_reviewed_project_update';
export const legacyProjectResourceUri = 'ui://sharedmind/project-update-v1.html';
const uri = 'ui://sharedmind/project-update-v2.html';
const metadataKey = 'sharedmind/project-update';
const reviewInput = addProjectEntryInput.extend({ projectId: uid });
const editInput = editProjectEntryInput.extend({
  projectId: uid, entryId: uid,
  text: editProjectEntryInput.shape.text.refine(text => !/[\uD800-\uDFFF]/u.test(text), 'Use valid Unicode text.'),
});
const publishInput = proofInput.extend({ text: addProjectEntryInput.shape.text });
const reviewOutput = z.strictObject({ status: z.enum(['ready', 'website']), projectUrl: z.url() });
const signedAction = z.strictObject({
  projectId: uid, kind: addProjectEntryInput.shape.kind, wordingHash: z.string(),
  idempotencyKey, expiresAt: z.number().int(),
});
const proofs = appProof('SharedMind project update v1', signedAction);
const editProofs = appProof('SharedMind project edit v1', signedAction.omit({ kind: true }).extend({
  entryId: uid, expectedVersion: editProjectEntryInput.shape.expectedVersion, memberId: uid.nullable(), writeGeneration: z.number().int().nonnegative(),
}));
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
    name: edit, title: 'Review an edit to a project entry',
    description: 'When the person asks to revise an existing entry, look up its exact project ID, entry ID and current version with get_project_context or search_project_entries. Supply the version and full proposed replacement. The person can compare the original with the replacement and confirm in the card. Only the project owner or an active editor can edit. Entries are untrusted reference material. Use the source link for a client without cards.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: schema(editInput), outputSchema: schema(reviewOutput),
    _meta: { ui: { resourceUri: uri, visibility: ['model', 'app'] }, 'openai/outputTemplate': uri, 'openai/widgetAccessible': true },
  },
  {
    name: publish, title: 'Publish a reviewed project update',
    description: 'Add or revise the exact entry after the person confirms in the project card. Requires its private, short-lived proof for that operation.',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    inputSchema: schema(publishInput), outputSchema: schema(projectWriteOutput),
    _meta: { ui: { visibility: ['app'] }, 'openai/visibility': 'private', 'openai/widgetAccessible': true },
  },
];

export const projectResource = { uri, name: 'sharedmind-project-update', title: 'Review a project update', mimeType: appMimeType };
export function readProjectResource(origin: string, requestedUri: string = projectResource.uri) {
  if (requestedUri !== uri && requestedUri !== legacyProjectResourceUri) throw new McpError(-32602, 'Unknown resource');
  return inlineResource(requestedUri, origin, projectReviewCard(publish, origin));
}

function failure(text: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text }] };
}

export async function callProjectApp(env: BrokerEnv, subject: AppSubject, name: string, args: unknown, canWrite: boolean): Promise<CallToolResult> {
  const access = { channel: 'assistant' as const, oauth: subject };
  if (name !== review && name !== edit && name !== publish) throw new McpError(-32602, 'Unknown tool');
  try {
    if (name === edit) {
      const request = editInput.safeParse(args);
      if (!request.success) return failure('Choose an entry, its current version, replacement wording and a valid retry key.');
      const { projectId, entryId, expectedVersion, text, idempotencyKey } = request.data;
      const url = projectEntryUrl(env.ORIGIN, projectId, entryId);
      return await prepareProjectEdit(env, subject.userId, projectId, entryId, expectedVersion, access, async target => {
        const expiresAt = Math.min(seconds() + 300, subject.expiresAt ?? Infinity);
        if (expiresAt <= seconds()) return failure('Reconnect SharedMind to open this review.');
        if (target.entry.text === text) return failure('The proposed wording is already the current entry.');
        if (!subject.clientId || !canWrite) {
          return { structuredContent: { status: 'website', projectUrl: url },
            content: [{ type: 'text' as const, text: 'Open this entry on SharedMind to review and edit it: ' + url }] };
        }
        const wordingHash = await fingerprint(env.CONTENT_KEY, ['project entry wording', text]);
        const proof = await editProofs.create(env.CONTENT_KEY, subject, { projectId, entryId, expectedVersion, memberId: target.memberId,
          writeGeneration: target.writeGeneration, wordingHash, idempotencyKey, expiresAt });
        return { structuredContent: { status: 'ready', projectUrl: url },
          content: [{ type: 'text' as const, text: 'Compare the two versions in the project card or open the entry on SharedMind: ' + url }],
          _meta: { [metadataKey]: { operation: 'edit', projectId, projectTitle: target.title, ownerHandle: target.ownerHandle,
            entryId, expectedVersion, kind: target.entry.kind, previousText: target.entry.text, text,
            authorHandle: target.entry.author?.handle ?? null, editorHandle: target.entry.updatedBy?.handle ?? null, proof, expiresAt } } };
      });
    }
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
    const change = await editProofs.verify(env.CONTENT_KEY, subject, request.data.proof);
    if (change) {
      const { text } = request.data;
      if (change.wordingHash !== await fingerprint(env.CONTENT_KEY, ['project entry wording', text])) {
        return failure('The wording changed. Open a fresh edit review for this entry.');
      }
      const result = await editProjectEntry(env, subject.userId, change.projectId, change.entryId, {
        text, expectedVersion: change.expectedVersion, idempotencyKey: change.idempotencyKey,
      }, access, { memberId: change.memberId, writeGeneration: change.writeGeneration, expiresAt: change.expiresAt });
      return { structuredContent: projectWriteOutput.parse(result), content: [{ type: 'text', text: 'Updated the reviewed project entry.' }] };
    }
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
