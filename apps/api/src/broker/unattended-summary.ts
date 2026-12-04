import { date, type BrokerEnv } from './db';

export type UnattendedSummary = {
  status: 'active' | 'finished' | 'paused';
  completedTurns: number;
  maxTurns: number;
  remainingTurns: number;
  expiresAt: string;
};

/** Website metadata only. Never decrypts a message or changes its receipt. */
export async function getUnattendedSummary(env: BrokerEnv, owner: string, conversationId: string): Promise<UnattendedSummary | null> {
  const row = await env.DB.prepare(`SELECT r.max_turns,r.expires_at,last.seq,last.finished,
      latest.kind AS latest_kind,lc.state AS latest_state,
      CASE WHEN r.paused_for_review=0 AND r.expires_at>unixepoch() AND a.revision=r.revision_a AND b.revision=r.revision_b
        AND lc.retention_at>unixepoch() AND (lc.expires_at>unixepoch() OR lc.state IN ('responded','declined'))
        AND ((latest.kind='request' AND lc.response_key IS NULL AND lc.state IN ('queued','event_delivered','awaiting_response','failed'))
          OR (latest.kind='response' AND lc.state='responded'))
        AND NOT EXISTS (SELECT 1 FROM unattended_steps h JOIN messages hm ON hm.id=h.message_id
          JOIN conversations hc ON hc.id=hm.conversation_id WHERE h.run_id=r.id
          AND (hc.retention_at<=unixepoch() OR hc.state IN ('cancelled','expired','declined')))
        THEN 1 ELSE 0 END AS active
    FROM conversations c
    JOIN messages selected ON selected.conversation_id=c.id
    JOIN unattended_steps member ON member.message_id=selected.id
    JOIN unattended_runs r ON r.id=member.run_id AND r.connection_id=c.connection_id
    JOIN connections k ON k.id=r.connection_id AND k.state='active'
    JOIN unattended_steps last ON last.run_id=r.id AND last.seq=(SELECT max(s.seq) FROM unattended_steps s WHERE s.run_id=r.id)
    JOIN messages latest ON latest.id=last.message_id
    JOIN conversations lc ON lc.id=latest.conversation_id AND lc.connection_id=k.id
    LEFT JOIN unattended_settings a ON a.connection_id=k.id AND a.owner_id=k.user_a_id
      AND (a.expires_at IS NULL OR a.expires_at>unixepoch())
    LEFT JOIN unattended_settings b ON b.connection_id=k.id AND b.owner_id=k.user_b_id
      AND (b.expires_at IS NULL OR b.expires_at>unixepoch())
    WHERE c.id=?1 AND ?2 IN (c.requester_user_id,c.recipient_user_id) AND ?2 IN (k.user_a_id,k.user_b_id)
      AND c.kind='exchange' AND c.retention_at>unixepoch() AND c.state NOT IN ('cancelled','expired')
      AND (c.expires_at>unixepoch() OR c.state IN ('responded','declined'))
      AND ((c.requester_user_id=k.user_a_id AND c.recipient_user_id=k.user_b_id)
        OR (c.requester_user_id=k.user_b_id AND c.recipient_user_id=k.user_a_id))
      AND ((lc.requester_user_id=k.user_a_id AND lc.recipient_user_id=k.user_b_id)
        OR (lc.requester_user_id=k.user_b_id AND lc.recipient_user_id=k.user_a_id))
      AND NOT EXISTS (SELECT 1 FROM unattended_steps h JOIN messages hm ON hm.id=h.message_id
        JOIN conversations hc ON hc.id=hm.conversation_id WHERE h.run_id=r.id AND hc.retention_at<=unixepoch())
    LIMIT 1`).bind(conversationId, owner).first<{
      max_turns: number; expires_at: number; seq: number; finished: number;
      latest_kind: string; latest_state: string; active: number;
    }>();
  if (!row) return null;
  const maxTurns = Math.min(12, Math.max(0, row.max_turns));
  const completedTurns = Math.min(maxTurns, Math.max(0, row.seq));
  const finished = Boolean(row.finished) || completedTurns >= maxTurns
    || (row.latest_kind === 'request' && ['responded','declined'].includes(row.latest_state));
  const status = finished ? 'finished' : row.active ? 'active' : 'paused';
  return { status, completedTurns, maxTurns, remainingTurns: status === 'active' ? maxTurns-completedTurns : 0, expiresAt: date(row.expires_at) };
}
