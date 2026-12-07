import { z } from 'zod';
import { BrokerError, uid } from './contracts';
import { decrypt } from './crypto';
import { requireRecord, type BrokerEnv } from './db';
import { currentReader, type MemoryReadAccess } from './memory-access';
import { readMemoryContent } from './memories';
import { projectReadScope, type ProjectReader } from './projects';
import { projectUrl } from './project-url';
import { rankDocuments, semanticFallbackReasons, type SearchDocument } from './search-ranking';

export const contextSearchInput = z.strictObject({
  query: z.string().trim().min(1).max(240),
  limit: z.number().int().min(1).max(8).optional().describe('Return 1 to 8 results. Omit limit for the default of 5.'),
});
export const projectSearchInput = contextSearchInput.extend({ projectId: uid });
export const contextSearchOutput = z.strictObject({
  results: z
    .array(
      z.strictObject({
        id: uid,
        title: z.string(),
        text: z.string(),
        url: z.url(),
        kind: z.enum(['memory', 'brief', 'decision', 'task', 'note']),
        authorHandle: z.string().nullable().describe('Original contributor when their profile is available.'),
        editorHandle: z.string().nullable().optional().describe('For project entries, the contributor who saved this version. A null handle indicates a removed profile.'),
        version: z.union([z.string(), z.number().int()]),
      }),
    )
    .max(8),
  method: z.enum(['hybrid', 'keyword']),
  semanticCount: z.number().int(),
  semanticFallback: z.enum(semanticFallbackReasons).optional().describe(
    'Why semantic ranking fell back to wording. Show the available results and offer a user-initiated retry for a timeout or a temporarily unavailable service.',
  ),
  partialSemanticCount: z.number().int().optional(),
  searchedCount: z.number().int(),
  projectRevision: z.number().int().optional(),
});
type Input = z.infer<typeof contextSearchInput>;
const changed = () =>
  new BrokerError(
    409,
    'search_changed',
    'Your sources changed during search. Search again for current results.',
  );

async function checkSearchBudget(env: BrokerEnv, user: string) {
  if (env.SEARCH_QUERY_LIMITER && !(await env.SEARCH_QUERY_LIMITER.limit({ key: user })).success)
    throw new BrokerError(429, 'search_rate_limited', 'Search limit reached. Try again in a minute.');
}

type MemoryCandidate = {
  id: string;
  revision: string;
  content_revision: string;
  ciphertext: string;
  search_vector: string | null;
};
const allowedMemory = 'm.owner_user_id=? AND m.assistant_access=1 AND m.retention_at>unixepoch()';

// Personal search is deliberately confined to notes explicitly enabled for the
// assistant. Each returned excerpt has the same receipt as a full assistant read.
export async function searchMyMemories(env: BrokerEnv, user: string, input: Input, access: MemoryReadAccess) {
  const proof = currentReader(access, user);
  if (!proof.sql)
    throw new BrokerError(401, 'authentication_required', 'Use your current SharedMind authorization.');
  await checkSearchBudget(env, user);
  const guard = 'EXISTS(SELECT 1 ' + proof.sql + ')';
  const select = (columns: string) =>
    env.DB.prepare(
      'SELECT ' +
        columns +
        ' FROM memories m WHERE ' +
        allowedMemory +
        ' AND ' +
        guard +
        ' ORDER BY m.updated_at DESC,m.id LIMIT 200',
    ).bind(user, ...proof.bindings);
  const source = await select(
    'm.id,m.revision,m.content_revision,m.ciphertext,m.search_vector',
  ).all<MemoryCandidate>();
  async function checkCurrent() {
    const [auth, current] = await env.DB.batch<Pick<MemoryCandidate, 'id' | 'revision'>>([
      env.DB.prepare('SELECT 1 ' + proof.sql).bind(...proof.bindings),
      select('m.id,m.revision'),
    ]);
    requireRecord(auth!.results[0], 'Memory access');
    if (
      current!.results.length !== source.results.length ||
      current!.results.some(
        (row, i) => row.id !== source.results[i]!.id || row.revision !== source.results[i]!.revision,
      )
    )
      throw changed();
  }
  const docs = await Promise.all(
    source.results.map(async (row) => {
      const { title, text } = await readMemoryContent(env, row);
      return {
        id: row.id,
        kind: 'memory' as const,
        title,
        text,
        url: env.ORIGIN + '/memories/#memory-' + row.id,
        version: row.revision,
        cacheVersion: row.content_revision,
        authorHandle: null,
        cached: row.search_vector,
      };
    }),
  );
  const { response, updates } = await rankDocuments(
    env,
    user,
    input.query,
    input.limit ?? 5,
    docs,
    checkCurrent,
  );
  const writes = updates.map(({ doc, ciphertext }) =>
    env.DB.prepare(
      'UPDATE memories AS m SET search_vector=? WHERE m.id=? AND m.content_revision=? AND m.search_vector IS ? AND ' +
        allowedMemory +
        ' AND ' +
        guard,
    ).bind(ciphertext, doc.id, doc.cacheVersion, doc.cached, user, ...proof.bindings),
  );
  await checkCurrent();
  if (writes.length) await env.DB.batch(writes);
  if (access.channel === 'assistant' && response.results.length) {
    // An item removed, changed or revoked during inference must not receive a
    // receipt or reach the model. Insert all matching receipts in one statement.
    const hits = response.results.map((hit) => ({
      id: hit.id,
      version: hit.version,
      receipt: crypto.randomUUID(),
    }));
    const sent = await env.DB.prepare(
      `WITH eligible AS (
      SELECT json_extract(h.value,'$.receipt') AS receipt,m.id,m.owner_user_id
      FROM json_each(?) h JOIN memories m ON m.id=json_extract(h.value,'$.id') AND m.revision=json_extract(h.value,'$.version')
      WHERE ${allowedMemory} AND ${guard})
      INSERT INTO memory_read_receipts(id,memory_id,reader_user_id,scope,channel)
      SELECT receipt,id,owner_user_id,'owner_assistant','assistant' FROM eligible
      WHERE (SELECT count(*) FROM eligible)=?`,
    )
      .bind(JSON.stringify(hits), user, ...proof.bindings, hits.length)
      .run();
    if (sent.meta.changes !== hits.length) throw changed();
  } else {
    await checkCurrent();
  }
  return response;
}

type ProjectSnapshot = { revision: number; member_id: string | null; title_ciphertext: string };
type ProjectCandidate = {
  id: string;
  version: number;
  kind: Exclude<SearchDocument['kind'], 'memory'>;
  ciphertext: string;
  search_vector: string | null;
  author_handle: string | null;
  editor_handle: string | null;
};

export async function searchProjectEntries(
  env: BrokerEnv,
  user: string,
  id: string,
  input: Input,
  access: MemoryReadAccess | ProjectReader,
) {
  const scope = projectReadScope(env, user, id, access);
  await checkSearchBudget(env, user);
  const [info, source] = await env.DB.batch([
    scope.query('SELECT revision,member_id,title_ciphertext FROM permitted'),
    scope.query(`SELECT e.id,e.version,e.kind,e.ciphertext,e.search_vector,
      a.handle AS author_handle,b.handle AS editor_handle
      FROM permitted p JOIN project_entries e ON p.id=e.project_id
      LEFT JOIN agents a ON e.author_id=a.user_id LEFT JOIN agents b ON e.updated_by=b.user_id
      ORDER BY e.project_revision DESC LIMIT 100`),
  ]);
  const snapshot = requireRecord(info!.results[0] as ProjectSnapshot | undefined, 'Project');
  const checkCurrent = async () => {
    const now = requireRecord(
      await scope.query('SELECT revision,member_id FROM permitted').first<ProjectSnapshot>(),
      'Project',
    );
    if (now.revision !== snapshot.revision || now.member_id !== snapshot.member_id) throw changed();
  };
  const projectTitle = await decrypt(env.CONTENT_KEY, id, snapshot.title_ciphertext);
  const docs = await Promise.all(
    (source!.results as ProjectCandidate[]).map(async (row) => ({
      id: row.id,
      title: projectTitle + ' · ' + row.kind,
      text: await decrypt(env.CONTENT_KEY, row.id, row.ciphertext),
      kind: row.kind,
      url: projectUrl(env.ORIGIN, id) + '#entry-' + row.id,
      authorHandle: row.author_handle,
      editorHandle: row.editor_handle,
      version: row.version,
      cacheVersion: String(row.version),
      cached: row.search_vector,
    })),
  );
  const { updates, response } = await rankDocuments(
    env,
    user,
    input.query,
    input.limit ?? 5,
    docs,
    checkCurrent,
  );
  if (updates.length)
    await env.DB.batch(
      updates.map(({ doc, ciphertext }) =>
        scope.query(
          'UPDATE project_entries SET search_vector=? WHERE id=? AND version=? AND search_vector IS ? AND project_id IN (SELECT id FROM permitted WHERE revision=?)',
          ciphertext,
          doc.id,
          doc.version,
          doc.cached,
          snapshot.revision,
        ),
      ),
    );
  await checkCurrent();
  return { ...response, projectRevision: snapshot.revision };
}
