import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { directoryCohortSql } from '../directory-review';
import type { Env } from '../env';
import { BrokerError, idempotencyKey, parse, uid } from './contracts';
import { decrypt, invitationHash, randomInvitationCode } from './crypto';
import { date, requireRecord } from './db';
import { projectScope } from './projects';

type Website = { Bindings: Env; Variables: { userId: string; sessionId?: string } };
type Link = { id: string; role: 'viewer' | 'editor'; expires_at: number };
type Preview = Link & {
  project_id: string;
  title_ciphertext: string;
  agent_id: string;
  handle: string;
  display_name: string;
};

export const projectInviteLinkRoutes = new Hono<Website>();
const createInput = z.strictObject({
  role: z.enum(['viewer', 'editor']),
  days: z.union([z.literal(1), z.literal(7)]),
  idempotencyKey,
});
const tokenInput = z.strictObject({ token: z.string().max(256) });
const unavailable = () =>
  new BrokerError(404, 'invitation_unavailable', 'This project invitation is unavailable.');
const liveLink = 'l.closed_at IS NULL AND l.expires_at > unixepoch()';
const ownerOnly = "SELECT id FROM permitted WHERE role='owner'";
const presentLink = (link: Link) => ({ id: link.id, role: link.role, expiresAt: date(link.expires_at) });

function websiteScope(c: Context<Website>, projectId?: string) {
  const sessionId = c.get('sessionId');
  if (!sessionId)
    throw new BrokerError(401, 'session_required', 'Sign in on the website to use project invitations.');
  return projectScope(c.env, c.get('userId'), { channel: 'website', sessionId }, projectId);
}

projectInviteLinkRoutes.get('/projects/:id/invite-links', async (c) => {
  const scope = websiteScope(c, parse(uid, c.req.param('id')));
  const [access, list] = await c.env.DB.batch<Link>([
    scope.query(ownerOnly),
    scope.query(`SELECT l.id,l.role,l.expires_at FROM project_invite_links l
      WHERE l.project_id IN (${ownerOnly}) AND ${liveLink} ORDER BY l.expires_at,l.id`),
  ]);
  requireRecord(access!.results[0], 'Project');
  return c.json({ links: list!.results.map(presentLink) });
});

projectInviteLinkRoutes.post('/projects/:id/invite-links', async (c) => {
  const scope = websiteScope(c, parse(uid, c.req.param('id')));
  const input = parse(createInput, await c.req.json());
  const id = crypto.randomUUID();
  const token = 'smpi_' + randomInvitationCode();
  const hash = await invitationHash(token);
  const [access, issued] = await c.env.DB.batch<Link>([
    scope.query(ownerOnly),
    scope.query(
      `INSERT INTO project_invite_links(id,project_id,request_key,role,token_hash,expires_at)
      SELECT ?,p.id,?,?,?,unixepoch()+? FROM permitted p WHERE p.role='owner'
      AND (SELECT count(*) FROM project_invite_links l WHERE l.project_id=p.id AND ${liveLink})<20
      ON CONFLICT(project_id,request_key) DO NOTHING RETURNING id,role,expires_at`,
      id,
      input.idempotencyKey,
      input.role,
      hash,
      input.days * 86_400,
    ),
  ]);
  requireRecord(access!.results[0], 'Project');
  const link = issued!.results[0];
  if (!link)
    throw new BrokerError(
      409,
      'invite_link_unavailable',
      'Check the outstanding links and create a new one. A project can have up to 20 active links.',
    );
  return c.json({ ...presentLink(link), token }, 201, { 'Cache-Control': 'no-store' });
});

projectInviteLinkRoutes.delete('/projects/:id/invite-links/:linkId', async (c) => {
  const scope = websiteScope(c, parse(uid, c.req.param('id')));
  const revoked = await scope
    .query(
      `UPDATE project_invite_links AS l SET closed_at=unixepoch()
    WHERE l.id=? AND l.project_id IN (${ownerOnly}) AND ${liveLink}`,
      parse(uid, c.req.param('linkId')),
    )
    .run();
  if (!revoked.meta.changes) throw unavailable();
  return c.json({ ok: true });
});

// Public directory reviews, staging reviews and staging probes each have their
// own synthetic accounts. A bearer link must never cross those boundaries.
function cohort(user: 'p.owner_id' | 'actor.user_id') {
  return `CASE WHEN ${user} IN ${directoryCohortSql} THEN 1
    WHEN ${user} IN ('probe-alpha','probe-beta') THEN 2
    WHEN ${user} IN ('reviewer-alpha','reviewer-beta') THEN 3 ELSE 0 END`;
}

// Both preview and acceptance use the same current session, project, capacity
// and membership checks. Possession grants no read access to project entries.
const eligible = `FROM project_invite_links l JOIN shared_projects p ON p.id=l.project_id
  JOIN agents a ON a.user_id=p.owner_id CROSS JOIN actor
  WHERE l.token_hash=? AND ${liveLink} AND p.title_ciphertext IS NOT NULL
    AND p.owner_id<>actor.user_id AND ${cohort('p.owner_id')}=${cohort('actor.user_id')}
    AND NOT EXISTS(SELECT 1 FROM project_members m WHERE m.project_id=p.id AND m.user_id=actor.user_id)
    AND (SELECT count(*) FROM project_members m WHERE m.project_id=p.id)<100`;

async function tokenHash(c: Context<Website>) {
  const { token } = parse(tokenInput, await c.req.json());
  if (!/^smpi_[A-Za-z0-9_-]{43}$/.test(token)) throw unavailable();
  return invitationHash(token);
}

projectInviteLinkRoutes.post('/project-invitations/preview', async (c) => {
  const scope = websiteScope(c);
  const hash = await tokenHash(c);
  const row = await scope
    .actor(
      `SELECT l.id,l.role,l.expires_at,p.id AS project_id,p.title_ciphertext,
    a.id AS agent_id,a.handle,a.display_name ${eligible}`,
      hash,
    )
    .first<Preview>();
  if (!row) throw unavailable();
  const title = await decrypt(c.env.CONTENT_KEY, row.project_id, row.title_ciphertext);
  if (!(await scope.actor(`SELECT l.id ${eligible}`, hash).first())) throw unavailable();
  return c.json({
    projectId: row.project_id,
    title,
    role: row.role,
    expiresAt: date(row.expires_at),
    owner: { agentId: row.agent_id, handle: row.handle, displayName: row.display_name },
  });
});

projectInviteLinkRoutes.post('/project-invitations/accept', async (c) => {
  const scope = websiteScope(c);
  const hash = await tokenHash(c);
  const memberId = crypto.randomUUID();
  // Only the freshly inserted membership consumes the link, in the same D1
  // transaction. Losing a race never creates or promotes another membership.
  const [member] = await c.env.DB.batch<{ project_id: string }>([
    scope.actor(
      `INSERT INTO project_members(id,project_id,user_id,connection_id,role,state)
      SELECT ?,p.id,actor.user_id,NULL,l.role,'active' ${eligible}
      ON CONFLICT(project_id,user_id) DO NOTHING RETURNING project_id`,
      memberId,
      hash,
    ),
    c.env.DB.prepare(
      `UPDATE project_invite_links SET closed_at=unixepoch() WHERE token_hash=?
      AND EXISTS(SELECT 1 FROM project_members m WHERE m.id=? AND m.project_id=project_invite_links.project_id)`,
    ).bind(hash, memberId),
  ]);
  const row = member!.results[0];
  if (!row) throw unavailable();
  return c.json({ projectId: row.project_id });
});
