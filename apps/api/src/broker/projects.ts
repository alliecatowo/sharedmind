import { z } from 'zod';
import { boundedUserText, BrokerError, idempotencyKey, instant, uid } from './contracts';
import { decrypt, encrypt, fingerprint } from './crypto';
import { date, requireRecord, type BrokerEnv } from './db';
import { currentReader, type MemoryReadAccess } from './memory-access';
import { enqueueProjectRevision } from '../events/project-queue';
import { readMemoryContent } from './memories';
import { projectEntryUrl } from './project-url';

const record = z.strictObject;
const person = record({ agentId: uid, handle: z.string(), displayName: z.string() });
const role = z.enum(['owner', 'editor', 'viewer']);
const memberRole = z.enum(['editor', 'viewer']);
const memberState = z.enum(['invited', 'active']);
const kind = z.enum(['brief', 'decision', 'task', 'note']);
const channel = z.enum(['website', 'assistant']);
const positive = z.number().int().positive();
const project = record({ id: uid, title: z.string(), revision: positive, updatedAt: instant, owner: person, role });
const invitation = record({ id: uid, projectId: uid, title: z.string(), role: memberRole, owner: person });
const entry = record({
  id: uid, kind, text: z.string(), version: positive, author: person.nullable(), updatedBy: person.nullable(),
  authoringChannel: channel, updatedVia: channel, createdAt: instant, updatedAt: instant,
});
const member = record({ id: uid, person, role: memberRole, state: memberState });
export const projectListOutput = record({ projects: z.array(project), invitations: z.array(invitation) });
export const projectCanvasOutput = record({ project, entries: z.array(entry), members: z.array(member) });
export const projectCursor = record({ beforeRevision: positive, atRevision: positive });
export const projectHandoffOutput = record({
  projectId: uid, title: z.string(), role, revision: positive, entries: z.array(entry.extend({ url: z.url().describe('Canonical source link to this entry in the selected project.') })), omittedCount: z.number().int().nonnegative(),
  nextCursor: projectCursor.nullable(),
});
export const createProjectInput = record({ title: z.string().trim().min(1).max(100).refine(s => !/[\p{Cc}\p{Cf}]/u.test(s)), idempotencyKey });
export const createProjectOutput = record({ project });
const projectText = boundedUserText(8_000);
export const addProjectEntryInput = record({ kind, text: projectText, idempotencyKey });
export const projectMemoryCopyInput = addProjectEntryInput.extend({
  memoryId: uid, memoryRevision: uid,
  // Preserve the selected substring, including line endings and indentation.
  text: z.string().min(1).max(1200).refine(value => !!value.trim() && !/[\uD800-\uDFFF]/u.test(value)),
});
export const editProjectEntryInput = record({ text: projectText, expectedVersion: positive, idempotencyKey });
export const removeProjectEntryInput = record({ expectedVersion: positive, idempotencyKey });
export const projectWriteOutput = record({ entryId: uid, version: positive, revision: positive });
export const inviteProjectMemberInput = record({ connectionId: uid, role: memberRole, idempotencyKey });
export const projectRoleInput = record({ role: memberRole });
export const projectResponseInput = record({ decision: z.enum(['accept', 'decline']) });
export const deleteProjectInput = record({ expectedRevision: positive });

type Access = MemoryReadAccess;
type Person = z.infer<typeof person>;
type Role = z.infer<typeof role>;
type MemberRole = z.infer<typeof memberRole>;
type ProjectRow = {
  id: string; title_ciphertext: string; revision: number; updated_at: number; owner_agent: string;
  owner_handle: string; owner_name: string; role: Role; member_id: string | null; state: 'invited' | 'active';
};
type EntryRow = {
  id: string; kind: z.infer<typeof kind>; ciphertext: string; version: number; created_at: number; updated_at: number;
  author_agent: string | null; author_handle: string | null; author_name: string | null;
  editor_agent: string | null; editor_handle: string | null; editor_name: string | null;
  authoring_channel: Access['channel']; updated_via: Access['channel'];
};
type MemberRow = { id: string; agentId: string; handle: string; displayName: string; role: MemberRole; state: 'invited' | 'active' };
type Param = string | number | null;
const changed = () => new BrokerError(409, 'project_changed', 'This project changed. Refresh it and try again.');
const reusedKey = () => new BrokerError(409, 'idempotency_conflict', 'This action key was used with different details.');
const handoffLimit = 12;

type EditReviewGuard = { memberId: string | null; writeGeneration: number; expiresAt: number };

// Every scoped query binds the authenticated subject and current credential. A
// membership is valid only on its original active owner-to-recipient connection.
export function projectScope(env: BrokerEnv, user: string, access: Access, projectId?: string, review?: EditReviewGuard) {
  const reader = currentReader(access, user);
  if (!reader.sql) throw new BrokerError(401, 'authentication_required', 'Use your current SharedMind authorization.');
  return scopedActor(env, user, projectId, reader.sql, reader.bindings, review);
}

export type ProjectReader = { channel: 'project-reader'; readerId: string };
// Project-link members joined this project directly. A connection invitation
// remains tied to the exact active relationship on which it was accepted.
const liveMembership = `(m.connection_id IS NULL OR (k.state='active' AND
  ((k.user_a_id=p.owner_id AND k.user_b_id=m.user_id) OR (k.user_b_id=p.owner_id AND k.user_a_id=m.user_id))))`;

function scopedActor(env: BrokerEnv, user: string, projectId: string | undefined, auth: string, authParams: Param[], review?: EditReviewGuard) {
  const actor = `SELECT user_id FROM agents WHERE user_id=? AND EXISTS (SELECT 1 ${auth})`;
  const params = [user, ...authParams];
  const reviewMatch = review ? `AND member_id IS ? AND unixepoch() < ? AND (member_id IS NULL OR EXISTS (
    SELECT 1 FROM project_members m WHERE m.id=available.member_id AND m.write_generation=?))` : '';
  const available = `SELECT p.*, 'owner' AS role, NULL AS member_id, 'active' AS state
    FROM shared_projects p JOIN actor ON p.owner_id=actor.user_id
    WHERE p.title_ciphertext IS NOT NULL ${projectId ? 'AND p.id=?' : ''}
    UNION ALL SELECT p.*,m.role,m.id,m.state FROM project_members m JOIN actor ON m.user_id=actor.user_id
    JOIN shared_projects p ON p.id=m.project_id LEFT JOIN connections k ON k.id=m.connection_id
    WHERE ${liveMembership} AND p.title_ciphertext IS NOT NULL ${projectId ? 'AND p.id=?' : ''}`;
  return {
    actor: (sql: string, ...args: Param[]) => env.DB.prepare(`WITH actor AS (${actor}) ${sql}`).bind(...params, ...args),
    query: (sql: string, ...args: Param[]) => env.DB.prepare(`WITH actor AS (${actor}), available AS (${available}),
      permitted AS (SELECT * FROM available WHERE state='active' ${reviewMatch}) ${sql}`)
      .bind(...params, ...(projectId ? [projectId, projectId] : []), ...(review ? [review.memberId, review.expiresAt, review.writeGeneration] : []), ...args),
  };
}

const summaryColumns = `p.id,p.title_ciphertext,p.revision,p.updated_at,p.role,p.member_id,p.state,
  a.id AS owner_agent,a.handle AS owner_handle,a.display_name AS owner_name`;
const summaries = (scope: 'permitted' | 'available') => `SELECT ${summaryColumns} FROM ${scope} p
  JOIN agents a ON a.user_id=p.owner_id ORDER BY p.updated_at DESC,p.id`;
const owner = (p: ProjectRow): Person => ({ agentId: p.owner_agent, handle: p.owner_handle, displayName: p.owner_name });
async function summary(env: BrokerEnv, row: ProjectRow) {
  return { id: row.id, title: await decrypt(env.CONTENT_KEY, row.id, row.title_ciphertext), revision: row.revision,
    updatedAt: date(row.updated_at), role: row.role, owner: owner(row) };
}

export async function listProjects(env: BrokerEnv, user: string, access: Access, onlyProjectId?: string) {
  const scope = projectScope(env, user, access, onlyProjectId);
  const { results } = await scope.query(summaries('available')).all<ProjectRow>();
  const decoded = await Promise.all(results.map(async row => ({ row, project: await summary(env, row) })));
  const live = await scope.query('SELECT id,revision,role,member_id,state FROM available').all<ProjectRow>();
  const current = new Map(live.results.map(row => [row.id, row]));
  const output: z.infer<typeof projectListOutput> = { projects: [], invitations: [] };
  for (const { row, project: item } of decoded) {
    const now = current.get(row.id);
    if (!now || now.member_id !== row.member_id || now.state !== row.state || now.role !== row.role || now.revision !== row.revision) continue;
    if (row.state === 'invited') {
      output.invitations.push({ id: row.member_id!, projectId: row.id, title: item.title, role: row.role as MemberRole, owner: item.owner });
    } else output.projects.push(item);
  }
  return output;
}

type Scope = ReturnType<typeof projectScope>;
async function checkRevision(scope: Scope, row: ProjectRow) {
  const live = requireRecord(await scope.query('SELECT revision,member_id FROM permitted').first<ProjectRow>(), 'Project');
  if (live.revision !== row.revision || live.member_id !== row.member_id) throw changed();
}

export async function getProject(env: BrokerEnv, user: string, id: string, access: Access) {
  const scope = projectScope(env, user, access, id);
  const row = requireRecord(await scope.query(summaries('permitted')).first<ProjectRow>(), 'Project');
  const item = await summary(env, row);
  await checkRevision(scope, row);
  return item;
}

export async function createProject(env: BrokerEnv, user: string, input: z.infer<typeof createProjectInput>, access: Access) {
  const scope = projectScope(env, user, access);
  const id = crypto.randomUUID();
  const hash = await fingerprint(env.CONTENT_KEY, ['create project', input.title]);
  const title = await encrypt(env.CONTENT_KEY, id, input.title);
  const [, result] = await env.DB.batch([
    scope.actor(`INSERT INTO shared_projects(id,owner_id,create_key,create_fingerprint,title_ciphertext)
      SELECT ?,actor.user_id,?,?,? FROM actor WHERE
      (SELECT COUNT(*) FROM shared_projects p WHERE p.owner_id=actor.user_id AND title_ciphertext IS NOT NULL)<100
      ON CONFLICT(owner_id,create_key) DO NOTHING`, id, input.idempotencyKey, hash, title),
    scope.actor('SELECT p.id,create_fingerprint FROM shared_projects p JOIN actor ON actor.user_id=p.owner_id WHERE create_key=?', input.idempotencyKey),
  ]);
  const receipt = result!.results[0] as { create_fingerprint: string; id: string } | undefined;
  if (!receipt) {
    requireRecord(await scope.actor('SELECT user_id FROM actor').first(), 'Profile');
    throw new BrokerError(409, 'project_limit', 'You can own up to 100 projects.');
  }
  if (receipt.create_fingerprint !== hash) throw reusedKey();
  return { project: await getProject(env, user, receipt.id, access) };
}

const entriesSelect = `SELECT e.id,e.kind,e.ciphertext,e.version,e.created_at,e.updated_at,
    e.project_revision,e.authoring_channel,e.updated_via,a.id AS author_agent,a.handle AS author_handle,a.display_name AS author_name,
    b.id AS editor_agent,b.handle AS editor_handle,b.display_name AS editor_name
  FROM permitted p JOIN project_entries e ON e.project_id=p.id
  LEFT JOIN agents a ON a.user_id=e.author_id LEFT JOIN agents b ON b.user_id=e.updated_by`;
function entryPerson(id: string | null, handle: string | null, name: string | null) {
  return id && handle && name ? { agentId: id, handle, displayName: name } : null;
}
async function decodeEntry(env: BrokerEnv, row: EntryRow) {
  return { id: row.id, kind: row.kind, text: await decrypt(env.CONTENT_KEY, row.id, row.ciphertext),
    version: row.version, author: entryPerson(row.author_agent, row.author_handle, row.author_name),
    updatedBy: entryPerson(row.editor_agent, row.editor_handle, row.editor_name),
    authoringChannel: row.authoring_channel, updatedVia: row.updated_via,
    createdAt: date(row.created_at), updatedAt: date(row.updated_at) };
}

type EditTarget = { title: string; ownerHandle: string; memberId: string | null; writeGeneration: number; entry: Awaited<ReturnType<typeof decodeEntry>> };

export async function prepareProjectEdit<T>(env: BrokerEnv, user: string, id: string, entryId: string, expectedVersion: number,
  access: Access, prepare: (target: EditTarget) => Promise<T>) {
  const scope = projectScope(env, user, access, id);
  const [project, target] = await env.DB.batch([
    scope.query(`SELECT ${summaryColumns},coalesce(m.write_generation,0) AS write_generation FROM permitted p
      JOIN agents a ON a.user_id=p.owner_id LEFT JOIN project_members m ON m.id=p.member_id`),
    scope.query(`${entriesSelect} WHERE e.id=? AND e.version=? AND ${canWrite}`, entryId, expectedVersion),
  ]);
  const row = requireRecord(project!.results[0] as (ProjectRow & { write_generation: number }) | undefined, 'Project');
  if (row.role === 'viewer') throw new BrokerError(403, 'project_permission', 'Your project role allows reading this project. An owner or editor can revise an entry.');
  const source = target!.results[0] as EntryRow | undefined;
  if (!source) throw new BrokerError(409, 'project_changed', 'The entry changed or is unavailable. Reopen its source before editing.');
  const [title, entry] = await Promise.all([decrypt(env.CONTENT_KEY, id, row.title_ciphertext), decodeEntry(env, source)]);
  const review = await prepare({ title, ownerHandle: row.owner_handle, memberId: row.member_id, writeGeneration: row.write_generation, entry });
  // Check authorization and the exact content/identity snapshot after decryption and signing.
  await checkRevision(scope, row);
  return review;
}

export async function readProject(env: BrokerEnv, user: string, id: string, access: Access) {
  const scope = projectScope(env, user, access, id);
  const [info, content, people] = await env.DB.batch([
    scope.query(summaries('permitted')),
    scope.query(`${entriesSelect} ORDER BY e.created_at,e.rowid`),
    scope.query(`SELECT m.id,a.id AS agentId,a.handle,a.display_name AS displayName,m.role,m.state FROM permitted p
      JOIN project_members m ON m.project_id=p.id LEFT JOIN connections k ON k.id=m.connection_id
      JOIN agents a ON a.user_id=m.user_id WHERE ${liveMembership} AND (p.role='owner' OR m.state='active') ORDER BY a.handle`),
  ]);
  const row = requireRecord(info!.results[0] as ProjectRow | undefined, 'Project');
  const item = await summary(env, row);
  const entries = await Promise.all((content!.results as EntryRow[]).map(e => decodeEntry(env, e)));
  const members = (people!.results as MemberRow[]).map(({ id, role, state, ...person }) => ({ id, role, state, person }));
  await checkRevision(scope, row);
  return { project: item, entries, members };
}

export function projectReadScope(env: BrokerEnv, user: string, id: string, access: Access | ProjectReader) {
  return access.channel === 'project-reader'
    ? scopedActor(env, user, id, `FROM project_readers WHERE id=? AND sponsor_user_id=? AND project_id=?
      AND revoked_at IS NULL AND expires_at>unixepoch()`, [access.readerId, user, id])
    : projectScope(env, user, access, id);
}

export async function getProjectHandoff(env: BrokerEnv, user: string, id: string, access: Access | ProjectReader,
  cursor?: z.infer<typeof projectCursor>) {
  const scope = projectReadScope(env, user, id, access);
  const range = cursor ? 'WHERE e.project_revision<?' : '';
  const args = cursor ? [cursor.beforeRevision] : [];
  const [info, content, count] = await env.DB.batch([
    scope.query(summaries('permitted')),
    scope.query(`${entriesSelect} ${range} ORDER BY e.project_revision DESC LIMIT ?`, ...args, handoffLimit),
    scope.query(`SELECT count(*) AS n FROM project_entries e JOIN permitted p ON p.id=e.project_id ${range}`, ...args),
  ]);
  const row = requireRecord(info!.results[0] as ProjectRow | undefined, 'Project');
  if (cursor && row.revision !== cursor.atRevision) throw changed();
  const title = await decrypt(env.CONTENT_KEY, row.id, row.title_ciphertext);
  const rows = content!.results as (EntryRow & { project_revision: number })[];
  const decoded = await Promise.all(rows.map(e => decodeEntry(env, e)));
  const entries: typeof decoded = [];
  let remainingCharacters = 18_000;
  for (const entry of decoded) {
    if (entry.text.length > remainingCharacters) break;
    entries.push(entry);
    remainingCharacters -= entry.text.length;
  }
  const omittedCount = (count!.results[0] as { n: number }).n - entries.length;
  const nextCursor = omittedCount ? { beforeRevision: rows[entries.length-1]!.project_revision, atRevision: row.revision } : null;
  await checkRevision(scope, row);
  return { projectId: row.id, title, role: access.channel === 'project-reader' ? 'viewer' as const : row.role,
    revision: row.revision, entries: entries.map(entry => ({ ...entry, url: projectEntryUrl(env.ORIGIN, row.id, entry.id) })),
    omittedCount, nextCursor };
}

type WriteSpec = {
  eligible: string; args: Param[]; allowed: string; key: string; hash: string;
  apply: (operationId: string) => D1PreparedStatement;
  unavailable: string;
  changesEntries?: true;
};
// A receipt authorizes its mutation only inside this single D1 batch, using a
// fresh server-generated operation ID. Replays can read the original receipt
// but cannot apply the mutation twice, including after withdrawal.
async function writeOnce(env: BrokerEnv, scope: Scope, spec: WriteSpec) {
  const operationId = crypto.randomUUID();
  const [access, , , receipt] = await env.DB.batch([
    scope.query('SELECT role FROM permitted'),
    scope.query(`INSERT INTO project_operations(id,project_id,actor_id,request_key,fingerprint,target_id,version,revision)
      SELECT ?,p.id,actor.user_id,?,?,candidate.target_id,candidate.version,p.revision+1
      FROM permitted p CROSS JOIN actor JOIN (${spec.eligible}) candidate ON true
      WHERE ${spec.allowed} ON CONFLICT(project_id,actor_id,request_key) DO NOTHING`,
      operationId, spec.key, spec.hash, ...spec.args),
    spec.apply(operationId),
    scope.query(`SELECT o.* FROM permitted p JOIN project_operations o ON o.project_id=p.id
      JOIN actor ON actor.user_id=o.actor_id WHERE o.request_key=? AND ${spec.allowed}`, spec.key),
  ]);
  const row = requireRecord(access!.results[0] as { role: Role } | undefined, 'Project');
  if (!receipt!.results[0]) {
    if (row.role === 'viewer' || (spec.allowed === ownerOnly && row.role !== 'owner')) {
      throw new BrokerError(403, 'project_permission', 'Your project role does not allow this action.');
    }
    throw new BrokerError(409, 'project_changed', spec.unavailable);
  }
  const saved = receipt!.results[0] as { id: string; project_id: string; fingerprint: string; target_id: string; version: number; revision: number };
  if (saved.fingerprint !== spec.hash) throw reusedKey();
  if (spec.changesEntries && saved.id === operationId) {
    try {
      await enqueueProjectRevision(env, saved.project_id, saved.revision);
    } catch {
      // The edit and outbox are already durable. Cron retries the queue handoff.
    }
  }
  return { entryId: saved.target_id, version: saved.version, revision: saved.revision };
}

const canWrite = "p.role IN ('owner','editor')";
const ownerOnly = "p.role='owner'";
type AddEntry = z.infer<typeof addProjectEntryInput>;
type SourceCheck = { memoryId: string; revision: string; verifiedCiphertext: string | null };
const ownedSource = `FROM memories m JOIN actor ON m.owner_user_id=actor.user_id
  WHERE m.id=? AND m.revision=? AND m.retention_at>unixepoch()`;

async function appendEntry(env: BrokerEnv, scope: Scope, input: AddEntry, access: Access, source?: SourceCheck) {
  const entryId = crypto.randomUUID();
  const action = source ? ['copy selected wording', source.memoryId, source.revision] : ['add'];
  const hash = await fingerprint(env.CONTENT_KEY, [...action, input.kind, input.text]);
  const wording = await encrypt(env.CONTENT_KEY, entryId, input.text);
  return writeOnce(env, scope, {
    changesEntries: true,
    eligible: `SELECT ? AS target_id,1 AS version WHERE
      (SELECT count(*) FROM project_entries e JOIN permitted p ON p.id=e.project_id)<100
      ${source ? `AND EXISTS (SELECT 1 ${ownedSource} AND m.ciphertext=?)` : ''}`,
    args: [entryId, ...(source ? [source.memoryId, source.revision, source.verifiedCiphertext] : [])],
    allowed: canWrite, key: input.idempotencyKey, hash,
    apply: op => env.DB.prepare(`INSERT INTO project_entries(id,project_id,kind,ciphertext,author_id,updated_by,
      authoring_channel,updated_via,project_revision)
      SELECT target_id,project_id,?,?,actor_id,actor_id,?,?,revision FROM project_operations WHERE id=?`)
      .bind(input.kind, wording, access.channel, access.channel, op),
    unavailable: source ? 'Refresh your note and confirm the exact excerpt. The project must have room for another entry.'
      : 'This project can hold up to 100 entries. Withdraw an entry before adding another.',
  });
}

export async function addProjectEntry(env: BrokerEnv, user: string, id: string, input: AddEntry, access: Access) {
  return appendEntry(env, projectScope(env, user, access, id), input, access);
}

export async function copyMemoryToProject(env: BrokerEnv, user: string, id: string, input: z.infer<typeof projectMemoryCopyInput>,
  access: Extract<Access, { channel: 'website' }>) {
  if (access.channel !== 'website' || !access.sessionId) {
    throw new BrokerError(401, 'authentication_required', 'Sign in on the website to publish a selected excerpt.');
  }
  const scope = projectScope(env, user, access, id);
  const memory = await scope.query(`SELECT m.id,m.ciphertext ${ownedSource}
    AND EXISTS (SELECT 1 FROM permitted p WHERE ${canWrite})`, input.memoryId, input.memoryRevision)
    .first<{ id: string; ciphertext: string }>();
  const matches = memory && (await readMemoryContent(env, memory)).text.includes(input.text);
  // Compare the exact encrypted source again inside the atomic write. NULL
  // prevents a new write, while allowing a lost response to replay its receipt.
  return appendEntry(env, scope, input, access, { memoryId: input.memoryId, revision: input.memoryRevision,
    verifiedCiphertext: matches ? memory.ciphertext : null });
}

export async function editProjectEntry(env: BrokerEnv, user: string, id: string, entryId: string, input: z.infer<typeof editProjectEntryInput>, access: Access, review?: EditReviewGuard) {
  const scope = projectScope(env, user, access, id, review);
  const hash = await fingerprint(env.CONTENT_KEY, ['edit', entryId, input.expectedVersion, input.text]);
  const wording = await encrypt(env.CONTENT_KEY, entryId, input.text);
  return writeOnce(env, scope, {
    changesEntries: true,
    eligible: `SELECT e.id AS target_id,e.version+1 AS version FROM project_entries e
      JOIN permitted p ON p.id=e.project_id WHERE e.id=? AND e.version=?`,
    args: [entryId, input.expectedVersion], allowed: canWrite, key: input.idempotencyKey, hash,
    apply: op => env.DB.prepare(`UPDATE project_entries SET ciphertext=?, updated_by=o.actor_id, updated_via=?,
      version=o.version, project_revision=o.revision, updated_at=unixepoch()
      FROM project_operations o WHERE o.id=? AND project_entries.id=o.target_id`).bind(wording, access.channel, op),
    unavailable: 'This entry changed or was withdrawn. Refresh the canvas before editing.',
  });
}

export async function removeProjectEntry(env: BrokerEnv, user: string, id: string, entryId: string, input: z.infer<typeof removeProjectEntryInput>, access: Access) {
  const scope = projectScope(env, user, access, id);
  const hash = await fingerprint(env.CONTENT_KEY, ['remove', entryId, input.expectedVersion]);
  return writeOnce(env, scope, {
    changesEntries: true,
    eligible: `SELECT e.id AS target_id,e.version+1 AS version FROM project_entries e
      JOIN permitted p ON p.id=e.project_id CROSS JOIN actor WHERE e.id=? AND e.version=?
      AND (p.role='owner' OR e.author_id=actor.user_id)`,
    args: [entryId, input.expectedVersion], allowed: canWrite, key: input.idempotencyKey, hash,
    apply: op => env.DB.prepare('DELETE FROM project_entries WHERE id=(SELECT target_id FROM project_operations WHERE id=?)').bind(op),
    unavailable: 'Refresh the entry. Only its author with edit access or the project owner can withdraw its current version.',
  });
}

export async function inviteProjectMember(env: BrokerEnv, user: string, id: string, input: z.infer<typeof inviteProjectMemberInput>, access: Access) {
  const scope = projectScope(env, user, access, id);
  const memberId = crypto.randomUUID();
  const hash = await fingerprint(env.CONTENT_KEY, ['invite', input.connectionId, input.role]);
  await writeOnce(env, scope, {
    eligible: `SELECT ? AS target_id,1 AS version FROM permitted p JOIN connections k
      ON p.owner_id IN (k.user_a_id,k.user_b_id) WHERE k.id=? AND k.state='active'
      AND NOT EXISTS (SELECT 1 FROM project_members m WHERE m.project_id=p.id
        AND m.user_id=iif(p.owner_id=k.user_a_id,k.user_b_id,k.user_a_id))
      AND (SELECT count(*) FROM project_members m WHERE m.project_id=p.id)<100`,
    args: [memberId, input.connectionId], allowed: ownerOnly, key: input.idempotencyKey, hash,
    apply: op => env.DB.prepare(`INSERT INTO project_members(id,project_id,user_id,connection_id,role,state)
      SELECT o.target_id,o.project_id,iif(o.actor_id=k.user_a_id,k.user_b_id,k.user_a_id),k.id,?,'invited'
      FROM project_operations o JOIN connections k ON k.id=? WHERE o.id=?`).bind(input.role, input.connectionId, op),
    unavailable: 'Choose an active connection who is not already invited. Projects can have up to 100 members.',
  });
  return { ok: true };
}

export async function setProjectMemberRole(env: BrokerEnv, user: string, id: string, memberId: string, newRole: MemberRole, access: Access) {
  const scope = projectScope(env, user, access, id);
  // Replace the invitation identifier on a pending role change. An older
  // invitation cannot accept a role its recipient has never seen.
  const result = await scope.query(`UPDATE project_members SET
    id=CASE WHEN state='invited' AND role<>? THEN ? ELSE id END,role=?
    WHERE id=? AND project_id IN (SELECT id FROM permitted WHERE role='owner')`,
    newRole, crypto.randomUUID(), newRole, memberId).run();
  requireRecord(result.meta.changes ? true : null, 'Project member');
  return { ok: true };
}

export async function removeProjectMember(env: BrokerEnv, user: string, id: string, memberId: string, access: Access) {
  const result = await projectScope(env, user, access, id).query(`DELETE FROM project_members WHERE id=?
    AND project_id IN (SELECT id FROM permitted WHERE role='owner')`, memberId).run();
  requireRecord(result.meta.changes ? true : null, 'Project member');
  return { ok: true };
}

export async function respondToProjectInvitation(env: BrokerEnv, user: string, id: string, memberId: string, decision: 'accept' | 'decline', access: Access) {
  const scope = projectScope(env, user, access, id);
  const choice = decision === 'accept' ? "UPDATE project_members SET state='active'" : 'DELETE FROM project_members';
  const result = await scope.query(`${choice} WHERE id=? AND id IN
    (SELECT member_id FROM available WHERE member_id IS NOT NULL ${decision === 'decline' ? "AND state='invited'" : ''})`, memberId).run();
  requireRecord(result.meta.changes ? true : null, 'Project invitation');
  return { ok: true };
}

export async function leaveProject(env: BrokerEnv, user: string, id: string, access: Access) {
  const result = await projectScope(env, user, access, id).query(`DELETE FROM project_members
    WHERE id IN (SELECT member_id FROM permitted WHERE member_id IS NOT NULL)`).run();
  requireRecord(result.meta.changes ? true : null, 'Project membership');
  return { ok: true };
}

export async function deleteProject(env: BrokerEnv, user: string, id: string, expectedRevision: number, access: Access) {
  const scope = projectScope(env, user, access, id);
  const deleted = 'SELECT p.id FROM shared_projects p JOIN actor ON actor.user_id=p.owner_id WHERE p.id=? AND p.title_ciphertext IS NULL';
  const [result] = await env.DB.batch([
    scope.query(`UPDATE shared_projects SET title_ciphertext=NULL WHERE id IN
      (SELECT id FROM permitted WHERE role='owner' AND revision=?)`, expectedRevision),
    ...['project_operations', 'project_entries', 'project_members'].map(table =>
      scope.actor(`DELETE FROM ${table} WHERE project_id IN (${deleted})`, id)),
  ]);
  if (!result!.meta.changes) {
    requireRecord(await scope.query("SELECT id FROM permitted WHERE role='owner'").first(), 'Project');
    throw changed();
  }
  return { ok: true };
}
