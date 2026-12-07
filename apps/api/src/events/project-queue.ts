import type { Env } from '../env';

type QueueEnv = Pick<Env, 'DB' | 'QUEUE'>;

// Each row is a single subscription's opaque event. Cloudflare accepts 100 messages per sendBatch.
async function publishClaimed(env: QueueEnv, rows: { id: string }[], reservation: number) {
  for (let offset = 0; offset < rows.length; offset += 100) {
    const batch = rows.slice(offset, offset + 100);
    const ids = JSON.stringify(batch.map(row => row.id));
    try {
      await env.QUEUE.sendBatch(batch.map(row => ({ body: { eventId: row.id } })));
    } catch {
      // A failed publication can be retried independently of other endpoints.
      await env.DB.prepare(`UPDATE outbox_events SET next_enqueue_at=unixepoch()+10
        WHERE next_enqueue_at=? AND id IN (SELECT value FROM json_each(?))`)
        .bind(reservation, ids).run();
      continue;
    }
    await env.DB.prepare(`UPDATE outbox_events SET queued_at=COALESCE(queued_at,unixepoch())
      WHERE next_enqueue_at=? AND id IN (SELECT value FROM json_each(?))`)
      .bind(reservation, ids).run();
  }
}

export async function enqueueProjectRevision(env: QueueEnv, projectId: string, revision: number) {
  const reservation = Math.floor(Date.now() / 1000) + 90;
  const claimed = await env.DB.prepare(`UPDATE outbox_events SET next_enqueue_at=?
    WHERE event_type='project.changed' AND project_id=? AND project_revision=?
      AND settled_at IS NULL AND next_enqueue_at<=unixepoch() RETURNING id`)
    .bind(reservation, projectId, revision).all<{ id: string }>();
  await publishClaimed(env, claimed.results, reservation);
}

export async function recoverProjectQueue(env: QueueEnv) {
  const reservation = Math.floor(Date.now() / 1000) + 90;
  const claimed = await env.DB.prepare(`UPDATE outbox_events SET next_enqueue_at=? WHERE id IN (
    SELECT o.id FROM outbox_events o WHERE o.event_type='project.changed'
      AND o.settled_at IS NULL AND o.next_enqueue_at<=unixepoch()
      AND (o.expanded_at IS NULL OR EXISTS (SELECT 1 FROM event_deliveries d WHERE d.event_id=o.id
        AND d.state='pending' AND d.due_at<=unixepoch() AND d.lease_until<=unixepoch()))
    ORDER BY o.next_enqueue_at,o.created_at LIMIT 500) RETURNING id`)
    .bind(reservation).all<{ id: string }>();
  await publishClaimed(env, claimed.results, reservation);
}
