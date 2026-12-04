import { Hono, type Context } from 'hono';
import type { Env } from '../env';
import { parse, uid } from './contracts';
import {
  addProjectEntry, addProjectEntryInput, createProject, createProjectInput, deleteProject, deleteProjectInput,
  editProjectEntry, editProjectEntryInput, getProjectHandoff, inviteProjectMember, inviteProjectMemberInput,
  leaveProject, listProjects, projectResponseInput, projectRoleInput, readProject, removeProjectEntry,
  removeProjectEntryInput, removeProjectMember, respondToProjectInvitation, setProjectMemberRole,
} from './projects';

type Website = { Bindings: Env; Variables: { userId: string; sessionId?: string } };
export const projectRoutes = new Hono<Website>();
const proof = (c: Context<Website>) => ({ channel: 'website' as const, sessionId: c.get('sessionId') });
const projectId = (c: Context<Website>) => parse(uid, c.req.param('id'));
const memberId = (c: Context<Website>) => parse(uid, c.req.param('memberId'));
const entryId = (c: Context<Website>) => parse(uid, c.req.param('entryId'));

projectRoutes.get('/projects', async c => c.json(await listProjects(c.env, c.get('userId'), proof(c))));
projectRoutes.post('/projects', async c => c.json(await createProject(c.env, c.get('userId'),
  parse(createProjectInput, await c.req.json()), proof(c)), 201));
projectRoutes.get('/projects/:id', async c => c.json(await readProject(c.env, c.get('userId'), projectId(c), proof(c))));
projectRoutes.get('/projects/:id/handoff', async c => c.json(await getProjectHandoff(c.env, c.get('userId'), projectId(c), proof(c))));
projectRoutes.delete('/projects/:id', async c => c.json(await deleteProject(c.env, c.get('userId'), projectId(c),
  parse(deleteProjectInput, await c.req.json()).expectedRevision, proof(c))));
projectRoutes.post('/projects/:id/entries', async c => c.json(await addProjectEntry(c.env, c.get('userId'), projectId(c),
  parse(addProjectEntryInput, await c.req.json()), proof(c)), 201));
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
