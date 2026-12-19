import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { BrokerError, uid } from './contracts';
import { decrypt, fingerprint } from './crypto';
import { requireRecord, seconds, type BrokerEnv } from './db';
import type { MemoryReadAccess } from './memory-access';
import { activityOutput, readProjectChanges } from './project-activity';
import { projectScope } from './projects';

const revision = z.number().int().positive();
const token = z.string().max(120).regex(/^(?:[0-9]{1,16}\.){4}[A-Za-z0-9_-]{43}$/);
export const projectCatchupInput = z.strictObject({
  projectId: uid, cursor: token.optional(),
  throughRevision: revision.optional().describe('Reopen changes through this exact previously shown revision. Use either a revision or a page cursor.'),
});
export const projectReviewedInput = z.strictObject({
  projectId: uid, reviewToken: token,
  throughRevision: revision.optional().describe('The exact throughRevision shown to the person for this page.'),
});
const preview = z.strictObject({
  text: z.string().describe('Current wording, up to 160 Unicode code points.'), version: revision,
  truncated: z.boolean(), authorHandle: z.string().nullable(), editorHandle: z.string().nullable(),
});
const catchupChange = activityOutput.shape.changes.element.extend({ currentEntryPreview: preview.nullable() });
export const projectCatchupOutput = activityOutput.omit({ nextAfterRevision: true }).extend({
  changes: z.array(catchupChange),
  reviewedThrough: revision.nullable(), throughRevision: revision, nextCursor: token.nullable(), reviewToken: token,
});
export const projectReviewedOutput = z.strictObject({ projectId: uid, reviewedThrough: revision });

type Snapshot = { revision: number; activity_start_revision: number; role: string; member_id: string | null; reviewed_through: number | null };
type Range = { baseline: number; after: number; upper: number; expires: number };
const changed = () => new BrokerError(409, 'project_review_changed', 'This review changed or expired. Open your project catch-up again.');

function reviewAccess(env: BrokerEnv, user: string, projectId: string, access: MemoryReadAccess) {
  const scope = projectScope(env, user, access, projectId);
  const state = () => scope.query(`SELECT p.revision,p.activity_start_revision,p.role,p.member_id,r.reviewed_through
    FROM permitted p CROSS JOIN actor LEFT JOIN project_review_points r
    ON r.project_id=p.id AND r.user_id=actor.user_id AND r.member_id IS p.member_id`);
  const credential = access.channel === 'website' ? access.sessionId : access.oauth?.tokenHash;
  return { scope, state, sign: (kind: 'page' | 'mark', owner: Snapshot, body: string) =>
    fingerprint(env.CONTENT_KEY, ['project-review-v1', kind, user, projectId, owner.member_id, owner.role, access.channel, credential, body]) };
}
type ReviewAccess = ReturnType<typeof reviewAccess>;

async function encode(range: Range, kind: 'page' | 'mark', access: ReviewAccess, current: Snapshot) {
  const body = [range.baseline, range.after, range.upper, range.expires].join('.');
  return body + '.' + await access.sign(kind, current, body);
}
async function decode(value: string, kind: 'page' | 'mark', access: ReviewAccess, current: Snapshot): Promise<Range> {
  if (!token.safeParse(value).success) throw changed();
  const split = value.lastIndexOf('.');
  const body = value.slice(0, split);
  const expected = await access.sign(kind, current, body);
  if (!timingSafeEqual(Buffer.from(expected), Buffer.from(value.slice(split + 1)))) throw changed();
  const [baseline, after, upper, expires] = body.split('.').map(Number) as [number, number, number, number];
  if (expires <= seconds() || upper > current.revision) throw changed();
  return { baseline, after, upper, expires };
}

type Source = { id: string; ciphertext: string; version: number; author_handle: string | null; editor_handle: string | null };
async function currentPreviews(env: BrokerEnv, review: ReviewAccess, changes: z.infer<typeof activityOutput>['changes']) {
  const ids = [...new Set(changes.filter(change => change.currentEntryUrl && change.action !== 'withdrawn').map(change => change.entryId))];
  const previews = new Map<string, z.infer<typeof preview>>();
  if (!ids.length) return previews;
  const { results } = await review.scope.query(`SELECT e.id,e.ciphertext,e.version,author.handle AS author_handle,editor.handle AS editor_handle
    FROM permitted p JOIN project_entries e ON e.project_id=p.id
    LEFT JOIN agents author ON author.user_id=e.author_id LEFT JOIN agents editor ON editor.user_id=e.updated_by
    WHERE e.id IN (${ids.map(() => '?').join(',')})`, ...ids).all<Source>();
  await Promise.all(results.map(async row => {
    const text = await decrypt(env.CONTENT_KEY, row.id, row.ciphertext);
    const points = Array.from(text.trim().replace(/\s+/gu, ' '));
    previews.set(row.id, { text: points.slice(0, 160).join(''), version: row.version, truncated: points.length > 160,
      authorHandle: row.author_handle, editorHandle: row.editor_handle });
  }));
  return previews;
}

function checkRequestedRevision(value: number) {
  if (!revision.safeParse(value).success) throw new BrokerError(400, 'invalid_review_revision', 'Supply a positive whole project revision.');
}
function checkAlreadyCovered(requested: number, saved: number | null) {
  if (saved !== null && saved > requested) {
    throw new BrokerError(409, 'project_review_already_covered', `Your place is already saved through revision ${saved}, including revision ${requested}.`);
  }
}

export async function readProjectCatchup(env: BrokerEnv, user: string, projectId: string, access: MemoryReadAccess,
  cursor?: string, throughRevision?: number) {
  const review = reviewAccess(env, user, projectId, access);
  const first = requireRecord(await review.state().first<Snapshot>(), 'Project');
  if (throughRevision !== undefined) {
    checkRequestedRevision(throughRevision);
    if (cursor !== undefined) throw new BrokerError(400, 'invalid_review_range', 'Pass either a page cursor or an ending revision.');
    checkAlreadyCovered(throughRevision, first.reviewed_through);
    if (throughRevision < first.activity_start_revision || throughRevision > first.revision) {
      throw new BrokerError(409, 'project_review_revision_unavailable', 'That revision is outside the recorded history of this project.');
    }
  }
  const baseline = first.reviewed_through ?? 0;
  const range = cursor === undefined
    ? { baseline, after: baseline, upper: throughRevision ?? first.revision, expires: seconds() + 86_400 }
    : await decode(cursor, 'page', review, first);
  const activity = await readProjectChanges(env, user, projectId, range.after, access, range.upper);
  // A partial page can only be marked through its last reported change. On the
  // final page, revision gaps represent project metadata rather than unseen entries.
  const pageThrough = activity.nextAfterRevision ?? range.upper;
  const represented = { ...range, after: pageThrough };
  const [reviewToken, nextCursor, previews] = await Promise.all([
    encode(represented, 'mark', review, first),
    activity.nextAfterRevision === null ? null : encode(represented, 'page', review, first),
    currentPreviews(env, review, activity.changes),
  ]);
  const current = requireRecord(await review.state().first<Snapshot>(), 'Project');
  if (current.member_id !== first.member_id || current.role !== first.role || current.revision !== activity.projectRevision) throw changed();
  if (throughRevision !== undefined) checkAlreadyCovered(throughRevision, current.reviewed_through);
  return { projectId, reviewedThrough: range.baseline || null, projectRevision: range.upper, throughRevision: pageThrough,
    historyStartsAt: activity.historyStartsAt, completeFromRequestedRevision: Math.max(1, range.baseline) >= activity.historyStartsAt,
    changes: activity.changes.map(change => ({ ...change,
      currentEntryPreview: change.action === 'withdrawn' ? null : previews.get(change.entryId) ?? null })),
    nextCursor, reviewToken };
}

export async function markProjectReviewed(env: BrokerEnv, user: string, projectId: string, access: MemoryReadAccess,
  reviewToken: string, throughRevision?: number) {
  const review = reviewAccess(env, user, projectId, access);
  const first = requireRecord(await review.state().first<Snapshot>(), 'Project');
  if (throughRevision !== undefined) checkRequestedRevision(throughRevision);
  const range = await decode(reviewToken, 'mark', review, first);
  if (throughRevision !== undefined) {
    if (range.after !== throughRevision) {
      throw new BrokerError(409, 'project_review_revision_mismatch', 'This review token covers a different revision. Reopen the requested revision before saving.');
    }
    checkAlreadyCovered(throughRevision, first.reviewed_through);
  }
  // Recheck the credential and membership incarnation inside the mutation.
  // Later contributions stay unread, and an older tab cannot rewind the point.
  const [, state] = await env.DB.batch<Snapshot>([
    review.scope.query(`INSERT INTO project_review_points(project_id,user_id,member_id,reviewed_through)
      SELECT p.id,actor.user_id,p.member_id,? FROM permitted p CROSS JOIN actor
      WHERE p.member_id IS ? AND p.role=? AND p.revision>=? AND unixepoch()<?
      ON CONFLICT(project_id,user_id) DO UPDATE SET reviewed_through=excluded.reviewed_through
      WHERE project_review_points.member_id IS excluded.member_id AND project_review_points.reviewed_through<excluded.reviewed_through`,
      range.after, first.member_id, first.role, range.upper, range.expires),
    review.state(),
  ]);
  const current = requireRecord(state!.results[0], 'Project');
  if (current.member_id !== first.member_id || current.role !== first.role || current.reviewed_through === null || current.reviewed_through < range.after) throw changed();
  if (throughRevision !== undefined) checkAlreadyCovered(throughRevision, current.reviewed_through);
  return { projectId, reviewedThrough: current.reviewed_through };
}
