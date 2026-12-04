import { z } from 'zod';
import { BrokerError, summary, uid } from './contracts';
import type { BrokerEnv } from './db';
import { filterReadableConversationIds, getConversation, listConversations, listInbox } from './messaging';

type Summary = z.infer<typeof summary>;
export const searchInput = z.strictObject({ query: z.string().trim().min(1).max(600) });
const searchResult = z.strictObject({ id: uid, title: z.string(), url: z.url() });
export const searchOutput = z.strictObject({ results: z.array(searchResult).max(20) });
export const fetchInput = z.strictObject({ id: uid });
export const fetchOutput = searchResult.extend({ text: z.string() });

const ignoredWords = new Set([
  'a', 'an', 'and', 'are', 'about', 'assistant', 'assistants', 'by', 'conversation',
  'conversations', 'exchange', 'exchanges', 'find', 'for', 'from', 'get', 'gpt', 'gpts',
  'i', 'in', 'is', 'latest', 'look', 'me', 'message', 'messages', 'my', 'of', 'on',
  'preference', 'preferences', 'suggestion', 'suggestions', 'please', 'recent', 's', 'sharedmind', 'show', 'the', 'to', 'up', 'with', 'all',
]);
const stateWords: Record<Summary['state'], string> = {
  queued: 'queued waiting pending outstanding',
  event_delivered: 'event delivered waiting pending outstanding',
  awaiting_response: 'awaiting response waiting pending outstanding',
  awaiting_approval: 'awaiting approval waiting pending outstanding',
  responded: 'responded replied replies answered completed response responses',
  declined: 'declined refused completed response responses',
  expired: 'expired',
  failed: 'failed error',
  cancelled: 'cancelled canceled',
};
function title(conversation: Summary) {
  return `SharedMind ${conversation.topicLabel ?? (conversation.topic === 'other' ? 'general' : conversation.topic)} exchange with ${conversation.peer.displayName} (@${conversation.peer.handle}) — ${conversation.state.replaceAll('_', ' ')}`;
}
function citation(env: BrokerEnv, id: string) {
  const url = new URL('/conversation/', env.ORIGIN);
  url.searchParams.set('id', id);
  return url.href;
}
function metadataText(conversation: Summary) {
  return [conversation.topicLabel ?? '', conversation.topic === 'other' ? 'general other' : conversation.topic, conversation.peer.displayName, conversation.peer.handle,
    conversation.direction, conversation.direction === 'incoming' ? 'request requests received' : 'request requests sent', conversation.state, stateWords[conversation.state]].join(' ').normalize('NFKC').toLowerCase();
}

/** Bounded summary-only search: it neither reads message text nor searches memory. */
export async function searchConversations(env: BrokerEnv, userId: string, query: string) {
  const tokens: string[] = query.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}_-]+/gu) ?? [];
  if (!tokens.length) return { results: [] };
  const inbox = tokens.includes('inbox');
  const terms = tokens.filter(token => token !== 'inbox' && !ignoredWords.has(token));
  const candidates = inbox
    ? [...new Map((await listInbox(env, userId)).map(item => [item.conversation.id, item.conversation])).values()]
    : await listConversations(env, userId);
  const matches = candidates.filter(conversation => terms.every(term => metadataText(conversation).includes(term)));
  // Recheck current authorization after listing, immediately before disclosing
  // result metadata. Revoked, expired, cancelled, and retained-out items vanish.
  const readable = await filterReadableConversationIds(env, userId, matches.map(item => item.id));
  return { results: matches.filter(item => readable.has(item.id)).slice(0, 20).map(item => ({
    id: item.id, title: title(item), url: citation(env, item.id),
  })) };
}

export async function fetchConversation(env: BrokerEnv, userId: string, id: string) {
  // The existing broker reader rechecks participants, relationship, retention,
  // expiry and revocation after decryption. Draft approvals are not messages.
  const conversation = await getConversation(env, userId, id);
  if (!conversation.messages.length) throw new BrokerError(404, 'not_found', 'Conversation was not found.');
  return {
    id: conversation.id,
    title: title(conversation),
    text: [
      `Topic: ${conversation.topicLabel ?? (conversation.topic === 'other' ? 'general' : conversation.topic)}`,
      `State: ${conversation.state.replaceAll('_', ' ')}`,
      `Direction: ${conversation.direction}`,
      ...conversation.messages.map(message => `\n${message.kind === 'request' ? 'Request' : 'Released response'} (${message.createdAt}):\n${message.text}`),
    ].join('\n'),
    url: citation(env, conversation.id),
  };
}
