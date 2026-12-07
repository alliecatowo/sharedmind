import { z } from 'zod';
import { grantIsLive } from '../oauth';
import { instant } from '../broker/contracts';
import { date, requireRecord, type BrokerEnv } from '../broker/db';
import { projectScope } from '../broker/projects';
import type { MemoryReadAccess } from '../broker/memory-access';
import { maxAttempts, maxDeliveryAgeSeconds } from './delivery';

export const projectSubscriptionStatusOutput = z.strictObject({
  active: z.boolean(),
  checkedAt: instant,
  latestDelivery: z.strictObject({
    revision: z.number().int().positive(),
    state: z.enum(['pending', 'acknowledged', 'missed']),
    occurredAt: instant,
    acknowledgedAt: instant.nullable(),
  }).nullable(),
});
type Status = z.infer<typeof projectSubscriptionStatusOutput>;
type Snapshot = { checked_at: number; member_id: string | null; grant_id: string | null };
type ReceiptRow = Snapshot & { revision: number | null; occurred_ms: number; acknowledged_at: number | null; pending: number };

const nowMs = "CAST(unixepoch('subsec')*1000 AS INTEGER)";
const subscriptions = `, subscriptions AS (
  SELECT s.id,s.grant_id,s.active_since,s.project_id,s.user_id FROM permitted p CROSS JOIN actor
  JOIN event_subscriptions s ON s.project_id=p.id AND s.user_id=actor.user_id AND s.project_member_id IS p.member_id
  JOIN oauth_binding b ON b.user_id=s.user_id AND b.generation=s.grant_id
  WHERE s.event_type='project.changed' AND b.expires_at>unixepoch() AND s.expires_at>${nowMs}
    AND NOT EXISTS (SELECT 1 FROM oauth_grant_state g WHERE g.user_id=s.user_id AND g.generation=s.grant_id
      AND (g.ciphertext IS NULL OR g.expires_at<=unixepoch()))
)`;
const identity = 'unixepoch() AS checked_at,p.member_id,(SELECT grant_id FROM subscriptions LIMIT 1) AS grant_id';

// Each of at most 16 active endpoints contributes one indexed lookup. Combine
// only those endpoints that received the most recent project revision.
const latestReceipt = `, endpoint_events AS MATERIALIZED (
  SELECT s.id AS subscription_id,s.project_id,s.user_id,
    (SELECT o.id FROM outbox_events o WHERE o.project_subscription_id=s.id
    AND o.created_at_ms>=s.active_since AND o.created_at_ms>=${nowMs}-86400000
    ORDER BY o.project_revision DESC LIMIT 1) AS event_id FROM subscriptions s
), receipt AS (
  SELECT o.project_revision AS revision,MIN(o.created_at_ms) AS occurred_ms,MIN(o.webhook_acknowledged_at) AS acknowledged_at,
    MAX(o.settled_at IS NULL AND o.created_at>unixepoch()-${maxDeliveryAgeSeconds} AND (
      o.expanded_at IS NULL OR (d.state='pending' AND (
        d.lease_until>unixepoch() OR (d.attempts<${maxAttempts} AND d.due_at<o.created_at+${maxDeliveryAgeSeconds})
      ))
    )) AS pending
  FROM endpoint_events e JOIN outbox_events o ON o.id=e.event_id
    AND o.project_id=e.project_id AND o.recipient_user_id=e.user_id AND o.event_type='project.changed'
  LEFT JOIN event_deliveries d ON d.event_id=o.id AND d.subscription_id=e.subscription_id
  GROUP BY o.project_revision ORDER BY o.project_revision DESC LIMIT 1
)`;

export async function getProjectSubscriptionStatus(
  env: BrokerEnv & Parameters<typeof grantIsLive>[0], user: string, projectId: string, access: MemoryReadAccess,
): Promise<Status> {
  const scope = projectScope(env, user, access, projectId);
  const snapshot = async () => requireRecord(await scope.query(
    `${subscriptions} SELECT ${identity} FROM permitted p`,
  ).first<Snapshot>(), 'Project');
  const inactive = (row: Snapshot): Status => ({ active: false, checkedAt: date(row.checked_at), latestDelivery: null });
  const first = await snapshot();
  if (!first.grant_id) return inactive(first);
  if (!await grantIsLive(env, user, first.grant_id)) return inactive(await snapshot());

  // Fetch the receipt only after the provider check, in the same snapshot as
  // the final credential, membership and grant checks.
  const current = requireRecord(await scope.query(`${subscriptions} ${latestReceipt}
    SELECT ${identity},r.revision,r.occurred_ms,r.acknowledged_at,r.pending
    FROM permitted p LEFT JOIN receipt r ON true`).first<ReceiptRow>(), 'Project');
  if (current.grant_id !== first.grant_id || current.member_id !== first.member_id) return inactive(current);
  return {
    active: true,
    checkedAt: date(current.checked_at),
    latestDelivery: current.revision === null ? null : {
      revision: current.revision,
      state: current.acknowledged_at !== null ? 'acknowledged' : current.pending ? 'pending' : 'missed',
      occurredAt: new Date(current.occurred_ms).toISOString(),
      acknowledgedAt: current.acknowledged_at === null ? null : date(current.acknowledged_at),
    },
  };
}
