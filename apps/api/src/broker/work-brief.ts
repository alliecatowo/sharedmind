import { z } from 'zod';
import { BrokerError, instant, uid } from './contracts';
import { decrypt } from './crypto';
import { activeRelationship, currentPolicy, date, replyStates, type BrokerEnv } from './db';
import type { AssistantReadProof } from './memory-access';
import { projectScope } from './projects';
import { projectUrl } from './project-url';

const limit = 5;
const count = z.number().int().nonnegative();
const revision = z.number().int().positive();
const contributionKind = z.enum(['brief', 'decision', 'task', 'note']);
const projectRole = z.enum(['owner', 'editor', 'viewer']);
const incomingItem = z.strictObject({
  messageId: uid, conversationId: uid, senderHandle: z.string(), receivedAt: instant,
  status: z.enum(['needs_reply', 'needs_owner_review']), url: z.url(),
  nextTool: z.enum(['get_message', 'review_pending_messages']),
});
const projectItem = z.strictObject({
  projectId: uid, title: z.string(), role: projectRole, revision, updatedAt: instant, url: z.url(),
  reviewedThrough: revision.nullable(), entryChangesSinceReview: count.nullable(),
  latestContribution: z.strictObject({
    entryId: uid, kind: contributionKind, revision, authorHandle: z.string().nullable(), editorHandle: z.string().nullable(),
  }).nullable(),
  nextTool: z.literal('get_project_context'),
});
export const workBriefOutput = z.strictObject({
  incoming: z.strictObject({ total: count, items: z.array(incomingItem).max(limit) }),
  projects: z.strictObject({ total: count, items: z.array(projectItem).max(limit) }),
});

type ProjectRow = {
  id: string; title_ciphertext: string; role: z.infer<typeof projectRole>; revision: number;
  member_id: string | null; updated_at: number; total: number;
  entry_id: string | null; entry_kind: z.infer<typeof contributionKind>; entry_revision: number;
  author_handle: string | null; editor_handle: string | null;
  reviewed_through: number | null; entry_changes_since_review: number | null;
};
type ProjectPreview = Pick<ProjectRow, 'id' | 'revision' | 'member_id' | 'title_ciphertext'>;
type IncomingRow = {
  message_id: string; conversation_id: string; sender_handle: string; created_at: number; total: number;
  state: string;
};

// Limit work on contribution metadata to projects in the preview. Its revision
// identifies the latest surviving entry. Membership changes can be newer.
const projectPage = `SELECT id,title_ciphertext,role,revision,updated_at,member_id,count(*) OVER() AS total
  FROM permitted ORDER BY updated_at DESC,id LIMIT ?`;
const recentProjects = `SELECT p.*,e.id AS entry_id,e.kind AS entry_kind,e.project_revision AS entry_revision,
    author.handle AS author_handle,editor.handle AS editor_handle,r.reviewed_through,
    CASE WHEN r.reviewed_through IS NOT NULL THEN
      (SELECT count(*) FROM project_entry_activity a WHERE a.project_id=p.id AND a.revision>r.reviewed_through)
    END AS entry_changes_since_review
  FROM (${projectPage}) p
  LEFT JOIN project_review_points r ON r.project_id=p.id AND r.user_id=(SELECT user_id FROM actor) AND r.member_id IS p.member_id
  LEFT JOIN project_entries e ON e.id=(SELECT id FROM project_entries
    WHERE project_id=p.id ORDER BY project_revision DESC LIMIT 1)
  LEFT JOIN agents author ON author.user_id=e.author_id LEFT JOIN agents editor ON editor.user_id=e.updated_by
  ORDER BY p.updated_at DESC,p.id`;

const incoming = `SELECT c.id AS conversation_id,c.state,m.id AS message_id,m.created_at,s.handle AS sender_handle,
    count(*) OVER() AS total
  FROM actor JOIN conversations c ON c.recipient_user_id=actor.user_id
  JOIN messages m ON m.conversation_id=c.id AND m.kind='request' AND m.sender_user_id=c.requester_user_id
  JOIN agents s ON s.user_id=c.requester_user_id
  WHERE c.kind='exchange' AND c.expires_at>unixepoch() AND c.retention_at>unixepoch() AND ${activeRelationship}
    AND (c.state IN ${replyStates} OR (c.state='awaiting_approval' AND ${currentPolicy}<>'deny' AND EXISTS (
      SELECT 1 FROM approvals a WHERE a.conversation_id=c.id AND a.owner_user_id=actor.user_id
        AND a.state='pending' AND a.local_reply_grant_id IS NULL)))
  ORDER BY c.updated_at DESC,c.id LIMIT ?`;

export async function getWorkBrief(env: BrokerEnv, user: string, oauth?: AssistantReadProof) {
  const scope = projectScope(env, user, { channel: 'assistant', oauth });
  const previews = await scope.query(projectPage, limit).all<ProjectPreview>();
  const titles = new Map(await Promise.all(previews.results.map(async row =>
    [row.id, { row, title: await decrypt(env.CONTENT_KEY, row.id, row.title_ciphertext) }] as const)));

  // Check the credential, membership and project revision after decryption.
  // The two sets of final metadata and their totals use one database snapshot.
  const [identity, requests, projects] = await env.DB.batch([
    scope.actor('SELECT user_id FROM actor'), scope.actor(incoming, limit), scope.query(recentProjects, limit),
  ]);
  if (!identity!.results.length) throw new BrokerError(401, 'authentication_required', 'Connect your SharedMind profile to read a work brief.');
  const requestRows = requests!.results as IncomingRow[];
  const projectRows = projects!.results as ProjectRow[];
  return {
    incoming: { total: requestRows[0]?.total ?? 0, items: requestRows.map(row => {
      const review = row.state === 'awaiting_approval';
      const url = new URL(review ? '/approvals/' : '/conversation/', env.ORIGIN);
      if (!review) url.searchParams.set('id', row.conversation_id);
      return {
        messageId: row.message_id, conversationId: row.conversation_id, senderHandle: row.sender_handle,
        receivedAt: date(row.created_at), status: review ? 'needs_owner_review' as const : 'needs_reply' as const,
        url: url.href, nextTool: review ? 'review_pending_messages' as const : 'get_message' as const,
      };
    }) },
    projects: { total: projectRows[0]?.total ?? 0, items: projectRows.map(row => {
      const item = titles.get(row.id);
      if (!item || item.row.revision !== row.revision || item.row.member_id !== row.member_id ||
        item.row.title_ciphertext !== row.title_ciphertext) {
        throw new BrokerError(409, 'project_changed', 'Your projects changed while preparing this brief. Read the brief again.');
      }
      return {
        projectId: row.id, title: item.title, role: row.role, revision: row.revision, updatedAt: date(row.updated_at),
        reviewedThrough: row.reviewed_through, entryChangesSinceReview: row.entry_changes_since_review,
        url: projectUrl(env.ORIGIN, row.id), nextTool: 'get_project_context' as const,
        latestContribution: row.entry_id === null ? null : {
          entryId: row.entry_id, kind: row.entry_kind, revision: row.entry_revision,
          authorHandle: row.author_handle, editorHandle: row.editor_handle,
        },
      };
    }) },
  };
}
