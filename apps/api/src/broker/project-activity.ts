import { z } from 'zod';
import { BrokerError, instant, uid } from './contracts';
import { date, requireRecord, type BrokerEnv } from './db';
import type { MemoryReadAccess } from './memory-access';
import { projectReadScope, type ProjectReader } from './projects';
import { projectEntryUrl } from './project-url';

const revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const activityInput = z.strictObject({ projectId: uid, afterRevision: revision });
const action = z.enum(['added', 'edited', 'withdrawn']);
const kind = z.enum(['brief', 'decision', 'task', 'note']);
export const activityOutput = z.strictObject({
  projectId: uid, projectRevision: revision, historyStartsAt: revision, completeFromRequestedRevision: z.boolean(),
  nextAfterRevision: revision.nullable(), changes: z.array(z.strictObject({
    revision, entryId: uid, entryVersion: revision, kind, action, actorHandle: z.string().nullable(),
    changedAt: instant, currentEntryUrl: z.url().nullable(),
  })),
});
type Row = {
  revision: number; entry_id: string; entry_version: number; action: z.infer<typeof action>; kind: z.infer<typeof kind>;
  handle: string | null; changed_at: number; available: number;
};
export async function readProjectChanges(env: BrokerEnv, user: string, id: string, after: number, access: MemoryReadAccess | ProjectReader, through?: number) {
  const scope = projectReadScope(env, user, id, access);
  const [identity, result] = await env.DB.batch([
    scope.query('SELECT revision,activity_start_revision FROM permitted'),
    scope.query(`SELECT a.revision,a.entry_id,a.entry_version,a.action,a.kind,g.handle,a.changed_at,e.id IS NOT NULL AS available
      FROM permitted p JOIN project_entry_activity a ON a.project_id=p.id
      LEFT JOIN agents g ON g.user_id=a.actor_id LEFT JOIN project_entries e ON e.id=a.entry_id AND e.project_id=p.id
      WHERE a.revision>? ${through === undefined ? '' : 'AND a.revision<=?'} ORDER BY a.revision LIMIT 26`, after, ...(through === undefined ? [] : [through])),
  ]);
  const current = requireRecord(identity!.results[0] as { revision: number; activity_start_revision: number } | undefined, 'Project');
  if (after > current.revision) throw new BrokerError(409, 'project_changed', 'That revision is ahead of this project. Read its current handoff.');
  const rows = result!.results as Row[];
  const changes = rows.slice(0, 25).map(row => ({
    revision: row.revision, entryId: row.entry_id, entryVersion: row.entry_version, kind: row.kind, action: row.action,
    actorHandle: row.handle, changedAt: date(row.changed_at),
    currentEntryUrl: row.available ? projectEntryUrl(env.ORIGIN, id, row.entry_id) : null,
  }));
  return { projectId: id, projectRevision: current.revision, historyStartsAt: current.activity_start_revision,
    completeFromRequestedRevision: Math.max(1, after) >= current.activity_start_revision,
    nextAfterRevision: rows.length > changes.length ? changes[changes.length - 1]!.revision : null, changes };
}
