import { timingSafeEqual } from 'node:crypto';
import { McpError, type CallToolResult, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { base64Url, fingerprint } from '../broker/crypto';
import { seconds } from '../broker/db';
import { approveReplyDraft, listReplyDraftReviews } from '../broker/messaging';
import { confirmOutgoingDraft, listOutgoingDraftReviews } from '../broker/outgoing-messages';
import type { AppReviewAuthority, DraftReview } from '../broker/app-review';
import { currentAccessTokenCondition } from '../token-ledger';
import type { Env } from '../env';
import { approvalCard } from './card';

const APP_META = 'sharedmind/review';
const MIME_TYPE = 'text/html;profile=mcp-app';
const RESOURCE_URI = 'ui://sharedmind/review-pending-messages-v1.html';
const OPEN_TOOL = 'review_pending_messages';
const DECIDE_TOOL = 'approve_private_message';
const proofSchema = z.strictObject({
  kind: z.enum(['reply', 'outgoing']),
  id: z.uuid(),
  revision: z.string().min(1).max(256),
  expiresAt: z.number().int().positive(),
});
type Proof = z.infer<typeof proofSchema>;
type Subject = {
  userId: string;
  clientId: string;
  generation: string;
  tokenHash: string;
  expiresAt?: number;
};
type ReviewEnv = Pick<Env, 'DB' | 'CONTENT_KEY' | 'ORIGIN' | 'QUEUE'>;
type Adapter = {
  list: (env: ReviewEnv, userId: string, oauth: AppReviewAuthority) => Promise<DraftReview[]>;
  approve: (env: ReviewEnv, userId: string, id: string, revision: string, oauth: AppReviewAuthority) => Promise<unknown>;
};
const adapters: Record<Proof['kind'], Adapter> = {
  reply: { list: listReplyDraftReviews, approve: approveReplyDraft },
  outgoing: {
    async list(env, userId, oauth) {
      const drafts = await listOutgoingDraftReviews(env, userId, oauth);
      return drafts.flatMap(draft => draft?.text ? [{
        id: draft.id, revision: draft.revision, peer: draft.recipient,
        text: draft.text, expiresAt: Date.parse(draft.expiresAt) / 1000,
      }] : []);
    },
    approve: confirmOutgoingDraft,
  },
};

const openInput = z.strictObject({});
const openOutput = z.strictObject({ status: z.enum(['ready', 'empty', 'website']), reviewUrl: z.url(), outgoingReviewUrl: z.url() });
const approvalInput = z.strictObject({ proof: z.string().max(1024).regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/) });
const approvalOutput = z.strictObject({ status: z.literal('sent') });
function descriptor(schema: z.ZodType) {
  return z.toJSONSchema(schema) as Tool['inputSchema'];
}

export const approvalAppTools: Tool[] = [
  {
    name: OPEN_TOOL,
    title: 'Review private messages',
    description: 'Open a private SharedMind review card when the owner asks to review drafts. The card shows the exact wording and who would receive it. The owner decides whether to send each message. This tool does not send and returns no private wording.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: descriptor(openInput),
    outputSchema: descriptor(openOutput),
    _meta: {
      ui: { resourceUri: RESOURCE_URI, visibility: ['model', 'app'] },
      'openai/outputTemplate': RESOURCE_URI,
      'openai/toolInvocation/invoking': 'Opening private reviews…',
      'openai/toolInvocation/invoked': 'Private reviews ready',
    },
  },
  {
    name: DECIDE_TOOL,
    title: 'Send reviewed SharedMind message',
    description: 'Send displayed wording to the shown SharedMind recipient after the owner explicitly chooses Send on the review card. A current app-private review proof is required.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: descriptor(approvalInput),
    outputSchema: descriptor(approvalOutput),
    _meta: {
      ui: { resourceUri: RESOURCE_URI, visibility: ['app'] },
      'openai/visibility': 'private',
      'openai/widgetAccessible': true,
    },
  },
];

export const approvalAppResource = {
  uri: RESOURCE_URI,
  name: 'sharedmind-private-review',
  title: 'SharedMind private message review',
  mimeType: MIME_TYPE,
};

export function readApprovalAppResource(uri: string, origin: string) {
  if (uri !== RESOURCE_URI) throw new McpError(-32602, 'Unknown resource');
  return {
    contents: [{
      uri,
      mimeType: MIME_TYPE,
      text: approvalCard(DECIDE_TOOL, origin),
      _meta: {
        ui: { domain: origin, prefersBorder: true, csp: { connectDomains: [], resourceDomains: [] } },
        'openai/ui': { availableDisplayModes: ['inline'] },
        'openai/widgetDomain': origin,
        'openai/widgetPrefersBorder': true,
        'openai/widgetCSP': { connect_domains: [], resource_domains: [], redirect_domains: [origin] },
      },
    }],
  };
}

function sign(secret: string, subject: Subject, body: string) {
  return fingerprint(secret, [
    'SharedMind MCP app approval proof v1', subject.userId, subject.clientId, subject.generation, subject.tokenHash, body,
  ]);
}

async function makeProof(secret: string, subject: Subject, proof: Proof) {
  const body = base64Url(new TextEncoder().encode(JSON.stringify(proof)));
  return body + '.' + await sign(secret, subject, body);
}

async function checkProof(secret: string, subject: Subject, token: string) {
  const [body, mac] = token.split('.');
  const expected = await sign(secret, subject, body);
  if (!timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return null;
  const decoded = proofSchema.safeParse(JSON.parse(Buffer.from(body, 'base64url').toString('utf8')));
  return decoded.success && decoded.data.expiresAt > seconds() ? decoded.data : null;
}

function currentAccess(env: ReviewEnv, subject: Subject) {
  return env.DB.prepare(`SELECT 1 WHERE ${currentAccessTokenCondition('?1', '?2', '?3')}`)
    .bind(subject.userId, subject.generation, subject.tokenHash).first();
}

function failure(text: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text }] };
}

export async function callApprovalApp(
  env: ReviewEnv, subject: Subject, name: string, args: unknown, canWrite: boolean,
): Promise<CallToolResult> {
  const reviewUrl = new URL('/approvals/', env.ORIGIN).href;
  const outgoingReviewUrl = new URL('/compose/', env.ORIGIN).href;
  if (name === OPEN_TOOL) {
    if (!openInput.safeParse(args).success) return failure('Open the private review card without arguments.');
    const fallback = {
      structuredContent: { status: 'website', reviewUrl, outgoingReviewUrl },
      content: [{ type: 'text' as const, text: 'Use SharedMind Approvals for reply drafts or SharedMind Compose for outgoing drafts.' }],
    };
    if (!subject.clientId || !canWrite || !await currentAccess(env, subject)) return fallback;
    const expiresAt = Math.min(seconds() + 180, subject.expiresAt ?? Infinity);
    const authority = { channel: 'app' as const, generation: subject.generation, tokenHash: subject.tokenHash, expiresAt };
    const sources = await Promise.all(Object.entries(adapters).map(async ([kind, adapter]) => {
      const drafts = await adapter.list(env, subject.userId, authority);
      return drafts.map((draft) => ({ ...draft, kind: kind as Proof['kind'] }));
    }));
    const items = await Promise.all(sources.flat().slice(0, 10).map(async (draft) => {
      const expiry = Math.min(draft.expiresAt, expiresAt);
      return {
        id: draft.id, kind: draft.kind, peer: draft.peer, text: draft.text, expiresAt: expiry,
        proof: await makeProof(env.CONTENT_KEY, subject, {
          kind: draft.kind, id: draft.id, revision: draft.revision, expiresAt: expiry,
        }),
      };
    }));
    if (!await currentAccess(env, subject)) return fallback;
    const current = items.filter((item) => item.expiresAt > seconds());
    return {
      structuredContent: { status: current.length ? 'ready' : 'empty', reviewUrl, outgoingReviewUrl },
      content: [{ type: 'text', text: current.length
        ? 'Use the review card to check private drafts. Only the owner can choose to send.'
        : 'There are no actionable private drafts for this card. SharedMind Approvals on the website may show other drafts.' }],
      _meta: { [APP_META]: { items: current } },
    };
  }
  if (name !== DECIDE_TOOL) throw new McpError(-32602, 'Unknown tool');
  if (!subject.clientId || !canWrite) return failure('Open a new SharedMind review card to send this draft.');
  const input = approvalInput.safeParse(args);
  if (!input.success) return failure('A current private review proof is required.');
  const proof = await checkProof(env.CONTENT_KEY, subject, input.data.proof);
  const adapter = proof && adapters[proof.kind];
  if (!proof || !adapter) return failure('Open a new SharedMind review card to send this draft.');
  try {
    await adapter.approve(env, subject.userId, proof.id, proof.revision, {
      channel: 'app', generation: subject.generation, tokenHash: subject.tokenHash, expiresAt: proof.expiresAt,
    });
  } catch {
    return failure('SharedMind could not confirm this send. Check Approvals or the exchange before trying again.');
  }
  return { structuredContent: { status: 'sent' }, content: [{ type: 'text', text: 'The reviewed message was sent.' }] };
}
