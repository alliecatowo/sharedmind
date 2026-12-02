import { z } from 'zod';
import { assertShareable, BrokerError, idempotencyKey, uid, userText } from './contracts';
import { decrypt, encrypt, fingerprint } from './crypto';
import { activeRelationship, date, optionalDate, requireRecord, type BrokerEnv } from './db';

type PlanEnv = Pick<BrokerEnv, 'DB' | 'CONTENT_KEY'>;
type Access = { userId: string; sessionId?: string };
type State = 'proposed' | 'confirmed' | 'declined' | 'withdrawn';

const timing = z.strictObject({
  startsAt: z.iso.datetime({ precision: 3 }).refine(value => {
    const instant = Date.parse(value);
    return Number.isFinite(instant) && new Date(instant).toISOString() === value;
  }),
  timeZone: z.string().regex(/^[A-Za-z][A-Za-z0-9_+/-]{0,79}$/),
  localDateTime: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/),
  utcOffsetSeconds: z.number().int().min(-86_399).max(86_399),
}).refine(({ startsAt, localDateTime, utcOffsetSeconds }) => {
  const wall = Date.parse(localDateTime + ':00Z');
  return Number.isFinite(wall) && new Date(wall).toISOString().slice(0, 16) === localDateTime
    && Date.parse(startsAt) + utcOffsetSeconds * 1_000 === wall;
});

function matchesReviewedTimezone(time: z.output<typeof timing>) {
  try {
    const render = new Intl.DateTimeFormat('en-CA', {
      timeZone: time.timeZone, calendar: 'iso8601', numberingSystem: 'latn', hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    const parts = Object.fromEntries(render.formatToParts(new Date(time.startsAt)).map(part => [part.type, part.value]));
    const clock = `${parts.year?.padStart(4, '0')}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
    return clock === time.localDateTime + ':00';
  } catch {
    return false;
  }
}
const title = z.string().min(1).max(100)
  .refine(value => value === value.trim() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value));
const wording = z.string().max(1_200).refine(value => {
  const checked = userText.safeParse(value);
  return checked.success && checked.data === value;
});
const content = z.strictObject({ title, wording, timing: timing.nullable() });
export const proposalInput = content.extend({ idempotencyKey });
export const planActionInput = z.strictObject({
  revision: uid,
  action: z.enum(['confirm', 'decline', 'withdraw']),
});
type Proposal = z.infer<typeof proposalInput>;
type Action = z.infer<typeof planActionInput>;

type ExchangeRow = {
  conversation_id: string;
  connection_id: string;
  requester_user_id: string;
  recipient_user_id: string;
  retention_at: number;
};
type Plan = {
  revision: string;
  proposer_user_id: string;
  peer_user_id: string;
  ciphertext: string;
  request_key: string;
  request_fingerprint: string;
  state: State;
  state_actor_user_id: string;
  created_at: number;
  state_at: number;
  confirmed_at: number | null;
};
type EmptyExchange = { [Key in keyof Plan]: null };
type ContextRow = ExchangeRow & (Plan | EmptyExchange);

const participant = '?2 IN (c.requester_user_id,c.recipient_user_id)';
const completedExchange = `c.id=?1 AND ${participant}
  AND c.kind='exchange' AND c.state='responded' AND c.requester_user_id<>c.recipient_user_id
  AND c.retention_at>unixepoch() AND ${activeRelationship}
  AND EXISTS (SELECT 1 FROM messages r WHERE r.conversation_id=c.id AND r.kind='response')
  AND EXISTS (SELECT 1 FROM auth_session s WHERE s.id=?3 AND s.user_id=?2 AND s.expires_at>unixepoch())`;
const boundPlan = `p.conversation_id=c.id AND p.connection_id=c.connection_id AND (
  (p.proposer_user_id=c.requester_user_id AND p.peer_user_id=c.recipient_user_id)
  OR (p.proposer_user_id=c.recipient_user_id AND p.peer_user_id=c.requester_user_id)
)`;
const peerId = 'CASE WHEN c.requester_user_id=?2 THEN c.recipient_user_id ELSE c.requester_user_id END';

function actorBindings(conversationId: string, { userId, sessionId }: Access) {
  if (!sessionId) throw new BrokerError(401, 'session_required', 'Sign in on the SharedMind website.');
  return [conversationId, userId, sessionId];
}

async function context(env: PlanEnv, access: Access, conversationId: string) {
  return requireRecord(await env.DB.prepare(`
    SELECT c.id AS conversation_id,c.connection_id,c.requester_user_id,c.recipient_user_id,c.retention_at,
      p.revision,p.proposer_user_id,p.peer_user_id,p.ciphertext,p.request_key,p.request_fingerprint,
      p.state,p.state_actor_user_id,p.created_at,p.state_at,p.confirmed_at
    FROM conversations c LEFT JOIN exchange_plans p ON ${boundPlan}
    WHERE ${completedExchange}
  `).bind(...actorBindings(conversationId, access)).first<ContextRow>(), 'Completed exchange');
}

function binding(conversationId: string, connectionId: string, proposer: string, peer: string, revision: string) {
  return JSON.stringify(['exchange plan', conversationId, connectionId, proposer, peer, revision]);
}

export async function getExchangePlan(env: PlanEnv, access: Access, conversationId: string) {
  const initial = await context(env, access, conversationId);
  if (initial.revision === null) return { plan: null, expiresAt: date(initial.retention_at) };
  const plaintext = await decrypt(
    env.CONTENT_KEY,
    binding(conversationId, initial.connection_id, initial.proposer_user_id, initial.peer_user_id, initial.revision),
    initial.ciphertext,
  );
  const details = content.parse(JSON.parse(plaintext));
  const current = await context(env, access, conversationId);
  if (current.revision !== initial.revision) {
    throw new BrokerError(409, 'plan_changed', 'Refresh to see the current plan.');
  }
  return {
    expiresAt: date(current.retention_at),
    plan: {
      ...details, revision: current.revision, state: current.state,
      mine: current.proposer_user_id === access.userId,
      lastActionByMe: current.state_actor_user_id === access.userId,
      createdAt: date(current.created_at), stateAt: date(current.state_at), confirmedAt: optionalDate(current.confirmed_at),
    },
  };
}

export async function proposeExchangePlan(env: PlanEnv, access: Access, conversationId: string, input: Proposal) {
  const initial = await context(env, access, conversationId);
  const { idempotencyKey: key, ...details } = input;
  assertShareable(details.title + '\n' + details.wording);
  const requestHash = await fingerprint(env.CONTENT_KEY, ['exchange plan', conversationId, access.userId, details]);
  if (initial.revision === null) {
    if (details.timing && !matchesReviewedTimezone(details.timing)) {
      throw new BrokerError(400, 'invalid_plan_time', 'Choose a time and offset that match the named timezone.');
    }
    const revision = crypto.randomUUID();
    const peer = initial.requester_user_id === access.userId ? initial.recipient_user_id : initial.requester_user_id;
    const ciphertext = await encrypt(env.CONTENT_KEY,
      binding(conversationId, initial.connection_id, access.userId, peer, revision), JSON.stringify(details));
    await env.DB.prepare(`
      INSERT INTO exchange_plans (conversation_id,connection_id,proposer_user_id,peer_user_id,revision,ciphertext,
        request_key,request_fingerprint,state,state_actor_user_id,created_at,state_at)
      SELECT c.id,c.connection_id,?2,${peerId},?4,?5,?6,?7,'proposed',?2,unixepoch(),unixepoch()
      FROM conversations c WHERE ${completedExchange} AND c.connection_id=?8 AND (${peerId})=?9
      ON CONFLICT(conversation_id) DO NOTHING
    `).bind(...actorBindings(conversationId, access), revision, ciphertext, key, requestHash, initial.connection_id, peer).run();
  }
  const current = await context(env, access, conversationId);
  if (current.revision === null || current.request_key !== key || current.proposer_user_id !== access.userId) {
    throw new BrokerError(409, 'plan_already_proposed', 'There is already a plan for this exchange. Refresh to see it.');
  }
  if (current.request_fingerprint !== requestHash) {
    throw new BrokerError(409, 'idempotency_conflict', 'This retry key belongs to different wording or timing.');
  }
  return getExchangePlan(env, access, conversationId);
}

const outcome = { confirm: 'confirmed', decline: 'declined', withdraw: 'withdrawn' } as const;

export async function decideExchangePlan(env: PlanEnv, access: Access, conversationId: string, { revision, action }: Action) {
  const previous = await context(env, access, conversationId);
  if (previous.revision !== revision) {
    throw new BrokerError(409, 'plan_changed', 'Refresh to review the exact plan before deciding.');
  }
  if (action !== 'withdraw' && previous.peer_user_id !== access.userId) {
    throw new BrokerError(403, 'peer_decision_required', 'The other participant can confirm or decline this plan.');
  }
  const next = outcome[action];
  const update = await env.DB.prepare(`
    UPDATE exchange_plans AS p SET state=?5,state_actor_user_id=?2,state_at=unixepoch(),
      confirmed_at=CASE WHEN ?5='confirmed' THEN unixepoch() ELSE p.confirmed_at END
    WHERE p.conversation_id=?1 AND p.revision=?4 AND EXISTS (
      SELECT 1 FROM conversations c WHERE ${completedExchange} AND ${boundPlan}
    ) AND (
      (?5 IN ('confirmed','declined') AND p.state='proposed' AND p.peer_user_id=?2)
      OR (?5='withdrawn' AND p.state IN ('proposed','confirmed'))
    )
  `).bind(...actorBindings(conversationId, access), revision, next).run();
  if (!update.meta.changes) {
    const current = await context(env, access, conversationId);
    if (current.revision !== revision || current.state !== next) {
      throw new BrokerError(409, 'plan_action_unavailable', 'This plan changed. Refresh before trying again.');
    }
  }
  return getExchangePlan(env, access, conversationId);
}
