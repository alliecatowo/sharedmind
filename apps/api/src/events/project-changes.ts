import type { Env } from '../env';
import { grantIsLive } from '../oauth';
import { requireRecord } from '../broker/db';
import { projectScope } from '../broker/projects';
import type { MemoryReadAccess } from '../broker/memory-access';

export async function getProjectSubscriptionStatus(env: Env, user: string, projectId: string, access: MemoryReadAccess) {
  const scope = projectScope(env, user, access, projectId);
  const snapshot = () => scope.query(`SELECT unixepoch() AS checked_at, (
      SELECT b.generation FROM event_subscriptions s
      JOIN oauth_binding b ON b.user_id=s.user_id AND b.generation=s.grant_id
      WHERE s.project_id=p.id AND s.project_member_id IS p.member_id AND s.user_id=actor.user_id
        AND s.event_type='project.changed' AND b.expires_at>unixepoch()
        AND s.expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)
        AND NOT EXISTS (SELECT 1 FROM oauth_grant_state g WHERE g.user_id=s.user_id AND g.generation=s.grant_id
          AND (g.ciphertext IS NULL OR g.expires_at<=unixepoch())) LIMIT 1
    ) AS grant_id FROM permitted p CROSS JOIN actor`).first<{ checked_at: number; grant_id: string | null }>();
  const first = requireRecord(await snapshot(), 'Project');
  if (!first.grant_id) return { active: false, checkedAt: new Date(first.checked_at * 1000).toISOString() };
  const live = await grantIsLive(env, user, first.grant_id);
  // Membership, session, expiry and the selected grant may change during the provider read.
  const current = requireRecord(await snapshot(), 'Project');
  return { active: live && current.grant_id === first.grant_id, checkedAt: new Date(current.checked_at * 1000).toISOString() };
}
