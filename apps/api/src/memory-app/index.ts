import { McpError, type CallToolResult, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { assertShareable, BrokerError, uid } from '../broker/contracts';
import { audit, type BrokerEnv, requireRecord, seconds } from '../broker/db';
import { maximumShares, readMemoryContent } from '../broker/memories';
import { appProof, type AppSubject, proofInput } from '../mcp-app/proof';
import { appMimeType, inlineResource } from '../mcp-app/resource';
import { currentAccessTokenCondition } from '../token-ledger';
import { memoryCard } from './card';

const OPEN = 'review_memory_access';
const APPLY = 'apply_memory_access';
const URI = 'ui://sharedmind/memory-access-v1.html';
const META = 'sharedmind/memory-access';
const openInput = z.strictObject({ memoryId: uid, connectionId: uid.optional() });
const signedChange = z.strictObject({
  memoryId: uid, revision: uid, allow: z.boolean(), expiresAt: z.number().int(),
  recipient: z.strictObject({ id: uid, handle: z.string(), displayName: z.string() }).nullable(),
});
type Change = z.infer<typeof signedChange>;
const proofs = appProof('SharedMind MCP memory access decision v1', signedChange);
const schema = (s: z.ZodType) => z.toJSONSchema(s) as Tool['inputSchema'];
const resultSchema = (status: string) => schema(z.strictObject({ status: z.literal(status), settingsUrl: z.url() }));
const settingsUrl = (env: BrokerEnv) => new URL('/memories/', env.ORIGIN).href;

export const memoryCardMeta = { ui: { resourceUri: URI, visibility: ['model', 'app'] }, 'openai/outputTemplate': URI };
export const memoryAppTools: Tool[] = [
  {
    name: OPEN, title: 'Review access to a memory',
    description: 'Open an owner-only card to review who can read one of your notes returned by get_my_memories. Optionally select an accepted connection ID. The card shows the exact wording and lets the owner grant or revoke access for one reader at a time.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: schema(openInput), outputSchema: resultSchema('ready'), _meta: memoryCardMeta,
  },
  {
    name: APPLY, title: 'Change access to the reviewed memory',
    description: 'Apply the single grant or revocation displayed on the owner’s memory card. Requires its private, current confirmation proof.',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    inputSchema: schema(proofInput), outputSchema: resultSchema('applied'),
    _meta: { ui: { resourceUri: URI, visibility: ['app'] }, 'openai/visibility': 'private', 'openai/widgetAccessible': true },
  },
];
export const memoryAppResource = { uri: URI, name: 'sharedmind-memory-access', title: 'SharedMind memory access', mimeType: appMimeType };
export function readMemoryAppResource(origin: string) {
  return inlineResource(URI, origin, memoryCard(APPLY, origin));
}

const liveNote = `m.owner_user_id=?1 AND m.id=?2 AND m.retention_at>unixepoch()
  AND ${currentAccessTokenCondition('?1', '?3', '?4')}`;
const activePeer = `FROM connections k JOIN agents a ON a.user_id=
  CASE WHEN k.user_a_id=?1 THEN k.user_b_id ELSE k.user_a_id END
  WHERE ?1 IN (k.user_a_id,k.user_b_id) AND k.state='active'`;
type Note = { id: string; ciphertext: string; revision: string; assistant_access: number; pinned: number };
type Peer = { id: string; handle: string; displayName: string; allowed: number };

async function review(env: BrokerEnv, subject: AppSubject, memoryId: string, canWrite: boolean,
  selected?: string, exactRevision?: string, deadline = seconds() + 180) {
  const bindings = [subject.userId, memoryId, subject.generation, subject.tokenHash, exactRevision ?? null];
  // An exact revision here comes exclusively from a fresh insertion or an applied, signed decision.
  const selection = `${liveNote} AND ((?5 IS NULL AND m.assistant_access=1) OR m.revision=?5)`;
  const note = requireRecord(await env.DB.prepare(`SELECT m.id,m.ciphertext,m.revision,m.assistant_access,
    EXISTS(SELECT 1 FROM memory_board_pins p WHERE p.memory_id=m.id AND p.content_revision=m.content_revision) AS pinned
    FROM memories m WHERE ${selection}`).bind(...bindings).first<Note>(), 'Memory');
  const {title,text} = await readMemoryContent(env, note);
  let shareable = true;
  try { assertShareable(title + '\n' + text); }
  catch (error) {
    if (!(error instanceof BrokerError)) throw error;
    shareable = false;
  }
  const peers = await env.DB.prepare(`SELECT k.id,a.handle,a.display_name AS displayName,
    EXISTS(SELECT 1 FROM memory_shares s WHERE s.memory_id=?2 AND s.connection_id=k.id) AS allowed
    ${activePeer} AND (?3 IS NULL OR k.id=?3) ORDER BY allowed DESC,a.handle,k.id LIMIT 100`)
    .bind(subject.userId,memoryId,selected ?? null).all<Peer>();
  if (selected) requireRecord(peers.results[0], 'Connection');
  const expiresAt = Math.min(deadline, subject.expiresAt ?? Infinity);
  const readers = await Promise.all([null, ...peers.results].map(async peer => {
    const recipient = peer && { id: peer.id, displayName: peer.displayName, handle: peer.handle };
    const allowed = Boolean(peer ? peer.allowed : note.assistant_access);
    const proof = canWrite && subject.clientId && (allowed || shareable) ? await proofs.create(env.CONTENT_KEY, subject, {
      memoryId, revision: note.revision, allow: !allowed, recipient, expiresAt,
    }) : null;
    return { recipient, allowed, proof };
  }));
  requireRecord(await env.DB.prepare(`SELECT 1 FROM memories m WHERE ${selection} AND m.revision=?6 AND ?7>unixepoch()`)
    .bind(...bindings,note.revision,expiresAt).first(), 'Memory');
  return { title, text, pinned: !!note.pinned, readers, selected, expiresAt, shareable, settingsUrl: settingsUrl(env) };
}

// A retry can return a historical memory ID. Only a brand-new, unchanged save can expose this card.
export async function addSavedMemoryCard(env: BrokerEnv, subject: AppSubject, result: CallToolResult, canRead: boolean) {
  const saved = result.structuredContent;
  if (!canRead || result.isError || !saved || saved.deduplicated !== false || typeof saved.id !== 'string') return result;
  try {
    const detail = await review(env, subject, saved.id, true, undefined, saved.id);
    return { ...result, _meta: { ...result._meta, [META]: detail } };
  } catch { return result; } // The private save succeeded even if the review became unavailable.
}

async function apply(env: BrokerEnv, subject: AppSubject, change: Change) {
  const { memoryId, revision, allow, recipient } = change;
  const next = crypto.randomUUID();
  const peerCheck = recipient ? `AND EXISTS(SELECT 1 ${activePeer} AND k.id=?9 AND a.handle=?10 AND a.display_name=?11)
    AND EXISTS(SELECT 1 FROM memory_shares WHERE memory_id=?2 AND connection_id=?9) != ?7
    AND (?7=0 OR (SELECT COUNT(*) FROM memory_shares s JOIN connections k ON k.id=s.connection_id
      WHERE s.memory_id=?2 AND k.state='active') < ${maximumShares})` : 'AND assistant_access != ?7';
  const write = env.DB.prepare(`UPDATE memories AS m SET revision=?6${recipient ? '' : ', assistant_access=?7'}
    WHERE ${liveNote} AND m.revision=?5 AND ?8>unixepoch() ${peerCheck}`)
    .bind(subject.userId,memoryId,subject.generation,subject.tokenHash,revision,next,Number(allow),change.expiresAt,
      ...(recipient ? [recipient.id,recipient.handle,recipient.displayName] : []));
  const batch = [write, audit(env,subject.userId,'memory.shares_updated',memoryId,seconds())];
  if (recipient) {
    const updated = 'SELECT id FROM memories WHERE id=?1 AND owner_user_id=?2 AND revision=?3';
    batch.push(env.DB.prepare(allow
      ? `INSERT INTO memory_shares(memory_id,connection_id) SELECT id,?4 FROM (${updated})`
      : `DELETE FROM memory_shares WHERE memory_id IN (${updated}) AND connection_id=?4`
    ).bind(memoryId,subject.userId,next,recipient.id));
  }
  const [changed] = await env.DB.batch(batch);
  requireRecord(changed.meta.changes || null, 'Current review');
  return next;
}

export async function callMemoryApp(env: BrokerEnv, subject: AppSubject, name: string, args: unknown, canWrite: boolean): Promise<CallToolResult> {
  const fail = (text: string): CallToolResult => ({ isError: true, content: [{ type: 'text', text }] });
  if (name === OPEN) {
    const input = openInput.safeParse(args);
    if (!input.success) return fail('Choose a note from your ChatGPT-visible memories.');
    try {
      const detail = await review(env, subject, input.data.memoryId, canWrite, input.data.connectionId);
      return { structuredContent: { status: 'ready', settingsUrl: settingsUrl(env) },
        content: [{ type: 'text', text: 'Review the selected note and its readers on the private card.' }], _meta: { [META]: detail } };
    } catch { return fail('This memory review is unavailable. Open a current note from your ChatGPT-visible memories.'); }
  }
  if (name !== APPLY) throw new McpError(-32602,'Unknown tool');
  const input = proofInput.safeParse(args);
  if (!input.success || !canWrite || !subject.clientId) return fail('Use a current private memory review with write access.');
  const change = await proofs.verify(env.CONTENT_KEY, subject, input.data.proof);
  if (!change) return fail('Open a fresh memory review before changing its readers.');
  let next: string;
  try { next = await apply(env,subject,change); }
  catch { return fail('The access change could not be confirmed. Review the current readers before trying again.'); }
  const result = { structuredContent: { status: 'applied', settingsUrl: settingsUrl(env) },
    content: [{ type: 'text' as const, text: 'SharedMind applied the reviewed access change.' }] };
  // Removing assistant access ends this review. A successful grant can be followed by another owner choice.
  if (!change.recipient && !change.allow) return result;
  try {
    const detail = await review(env,subject,change.memoryId,canWrite,undefined,next,change.expiresAt);
    return { ...result, _meta: { [META]: detail } };
  } catch { return result; }
}
