import { getProjectSubscriptionStatus } from '../events/project-changes';
import { activityInput, readProjectChanges } from './project-activity';
import { markProjectReviewed, projectCatchupInput, projectReviewedInput, readProjectCatchup } from './project-review';
import { Hono, type Context } from 'hono';
import type { Env } from '../env';
import { z } from 'zod';
import { projectInviteLinkRoutes } from './project-invite-links';
import { parse, uid } from './contracts';
import {
  addProjectEntry, addProjectEntryInput, copyMemoryToProject, projectMemoryCopyInput, createProject, createProjectInput, deleteProject, deleteProjectInput,
  editProjectEntry, editProjectEntryInput, getProjectHandoff, inviteProjectMember, inviteProjectMemberInput,
  leaveProject, listProjects, projectCursor, projectResponseInput, projectRoleInput, readProject, removeProjectEntry,
  removeProjectEntryInput, removeProjectMember, respondToProjectInvitation, setProjectMemberRole,
} from './projects';

type Website = { Bindings: Env; Variables: { userId: string; sessionId?: string } };
export const projectRoutes = new Hono<Website>();
projectRoutes.route('/', projectInviteLinkRoutes);
const proof = (c: Context<Website>) => ({ channel: 'website' as const, sessionId: c.get('sessionId') });
const projectId = (c: Context<Website>) => parse(uid, c.req.param('id'));
const memberId = (c: Context<Website>) => parse(uid, c.req.param('memberId'));
const entryId = (c: Context<Website>) => parse(uid, c.req.param('entryId'));

projectRoutes.get('/projects', async c => c.json(await listProjects(c.env, c.get('userId'), proof(c))));
projectRoutes.post('/projects', async c => c.json(await createProject(c.env, c.get('userId'),
  parse(createProjectInput, await c.req.json()), proof(c)), 201));
projectRoutes.get('/projects/:id', async c => c.json(await readProject(c.env, c.get('userId'), projectId(c), proof(c))));
projectRoutes.get('/projects/:id/my-invitation', async c => {
  const { invitations } = await listProjects(c.env, c.get('userId'), proof(c), projectId(c));
  return c.json({ invitation: invitations[0] ?? null });
});
projectRoutes.get('/projects/:id/change-subscription', async c =>
  c.json(await getProjectSubscriptionStatus(c.env, c.get('userId'), projectId(c), proof(c))));
const pageNumber = z.string().regex(/^[1-9][0-9]*$/).transform(Number);
const handoffPage = z.strictObject({ beforeRevision: pageNumber, atRevision: pageNumber }).pipe(projectCursor);
projectRoutes.get('/projects/:id/handoff', async c => {
  const query = c.req.query();
  const cursor = Object.keys(query).length ? parse(handoffPage, query) : undefined;
  return c.json(await getProjectHandoff(c.env, c.get('userId'), projectId(c), proof(c), cursor));
});
projectRoutes.get('/projects/:id/changes', async c => {
  const { afterRevision } = parse(z.strictObject({ afterRevision: z.string().regex(/^(0|[1-9][0-9]*)$/).transform(Number) }).pipe(activityInput.pick({ afterRevision: true })), c.req.query());
  return c.json(await readProjectChanges(c.env, c.get('userId'), projectId(c), afterRevision, proof(c)));
});
projectRoutes.get('/projects/:id/catchup', async c => {
  const query = z.strictObject({ cursor: projectCatchupInput.shape.cursor, throughRevision: pageNumber.optional() })
    .pipe(projectCatchupInput.omit({ projectId: true }));
  const { cursor, throughRevision } = parse(query, c.req.query());
  return c.json(await readProjectCatchup(c.env, c.get('userId'), projectId(c), proof(c), cursor, throughRevision), 200, { 'Cache-Control': 'no-store' });
});
projectRoutes.post('/projects/:id/reviewed', async c => {
  const { reviewToken, throughRevision } = parse(projectReviewedInput.omit({ projectId: true }), await c.req.json());
  return c.json(await markProjectReviewed(c.env, c.get('userId'), projectId(c), proof(c), reviewToken, throughRevision), 200, { 'Cache-Control': 'no-store' });
});
projectRoutes.delete('/projects/:id', async c => c.json(await deleteProject(c.env, c.get('userId'), projectId(c),
  parse(deleteProjectInput, await c.req.json()).expectedRevision, proof(c))));
projectRoutes.post('/projects/:id/entries', async c => c.json(await addProjectEntry(c.env, c.get('userId'), projectId(c),
  parse(addProjectEntryInput, await c.req.json()), proof(c)), 201));
projectRoutes.post('/projects/:id/from-memory', async c => c.json(await copyMemoryToProject(c.env, c.get('userId'),
  projectId(c), parse(projectMemoryCopyInput, await c.req.json()), proof(c)), 201));
projectRoutes.patch('/projects/:id/entries/:entryId', async c => c.json(await editProjectEntry(c.env, c.get('userId'),
  projectId(c), entryId(c), parse(editProjectEntryInput, await c.req.json()), proof(c))));
projectRoutes.delete('/projects/:id/entries/:entryId', async c => c.json(await removeProjectEntry(c.env, c.get('userId'),
  projectId(c), entryId(c), parse(removeProjectEntryInput, await c.req.json()), proof(c))));
projectRoutes.post('/projects/:id/members', async c => c.json(await inviteProjectMember(c.env, c.get('userId'), projectId(c),
  parse(inviteProjectMemberInput, await c.req.json()), proof(c))));
projectRoutes.patch('/projects/:id/members/:memberId', async c => c.json(await setProjectMemberRole(c.env, c.get('userId'),
  projectId(c), memberId(c), parse(projectRoleInput, await c.req.json()).role, proof(c))));
projectRoutes.delete('/projects/:id/members/:memberId', async c => c.json(await removeProjectMember(c.env, c.get('userId'),
  projectId(c), memberId(c), proof(c))));
projectRoutes.post('/projects/:id/members/:memberId/respond', async c => c.json(await respondToProjectInvitation(c.env,
  c.get('userId'), projectId(c), memberId(c), parse(projectResponseInput, await c.req.json()).decision, proof(c))));
projectRoutes.post('/projects/:id/leave', async c => c.json(await leaveProject(c.env, c.get('userId'), projectId(c), proof(c))));
