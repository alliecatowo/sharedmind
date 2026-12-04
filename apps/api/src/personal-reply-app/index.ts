import { appMimeType, inlineResource } from '../mcp-app/resource';
import { McpError, type CallToolResult, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { messageReviewReasons } from '../../../../shared/message-review';
import { assertMessageAllowed, BrokerError, conversationInput, uid, userText } from '../broker/contracts';
import { fingerprint } from '../broker/crypto';
import { seconds, type BrokerEnv } from '../broker/db';
import { getConversation, getOwnerReplyOptions, sendOwnerReply } from '../broker/messaging';
import { appProof, proofInput, type AppSubject } from '../mcp-app/proof';
import { personalReplyCard } from './card';

const OPEN = 'write_personal_reply';
const SEND = 'send_personal_reply';
const URI = 'ui://sharedmind/personal-reply-v1.html';
const META = 'sharedmind/personal-reply';
const signature = z.strictObject({
  conversationId: uid, expectedApprovalId: uid.nullable(), idempotencyKey: uid, expiresAt: z.number().int(),
  peer: z.strictObject({ agentId: uid, handle: z.string(), displayName: z.string() }),
  wordingHash: z.string().nullable(),
});
const proofs = appProof('SharedMind personal reply v1', signature);
const input = proofInput.extend({ action: z.enum(['review','send']), text: userText });
const openOutput = z.strictObject({ status: z.enum(['ready','website','unavailable']), replyUrl: z.url() });
const actionOutput = z.strictObject({ status: z.enum(['review','sent']) });
const schema = (s: z.ZodType) => z.toJSONSchema(s) as Tool['inputSchema'];

export const personalReplyTools: Tool[] = [
  {
    name: OPEN, title: 'Write a personal reply',
    description: 'Open a blank private editor for the owner to personally answer a pending incoming custom message in this ChatGPT chat. Use when the owner asks to answer personally, including under a blocked assistant disclosure rule. Supply only the conversation ID. The owner types, reviews the recipient and exact wording, and chooses Send. Opening the editor leaves permission settings and message delivery unchanged.',
    inputSchema: schema(conversationInput), outputSchema: schema(openOutput),
    annotations: { readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false },
    _meta: { ui:{resourceUri:URI,visibility:['app','model']},'openai/outputTemplate':URI },
  },
  {
    name: SEND, title: 'Review and send a personal reply',
    description: 'Review wording entered by the owner in the personal reply card. Send requires a second owner action and the private review proof for that exact wording, recipient and conversation.',
    inputSchema:schema(input),outputSchema:schema(actionOutput),
    annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:true,openWorldHint:true},
    _meta:{ui:{resourceUri:URI,visibility:['app']},'openai/visibility':'private','openai/widgetAccessible':true},
  },
];
export const personalReplyResource = {uri:URI,name:'sharedmind-personal-reply',title:'Personal reply',mimeType:appMimeType};
export function readPersonalReplyResource(origin: string) {
  return inlineResource(URI, origin, personalReplyCard(SEND, origin));
}

function failure(text: string): CallToolResult { return { isError:true,content:[{type:'text',text}] }; }

export async function callPersonalReplyApp(env: BrokerEnv, subject: AppSubject, name: string, args: unknown, canWrite: boolean): Promise<CallToolResult> {
  const expiresAt = Math.min(seconds()+300,subject.expiresAt ?? Infinity);
  const authority = { channel:'app' as const,generation:subject.generation,tokenHash:subject.tokenHash,expiresAt };
  if (name === OPEN) {
    const target = conversationInput.safeParse(args);
    if (!target.success) return failure('Choose one incoming conversation to answer.');
    const {conversationId} = target.data;
    const replyUrl = new URL('/conversation/?id=' + conversationId,env.ORIGIN).href;
    const fallback = (status:'website'|'unavailable',text:string): CallToolResult =>
      ({structuredContent:{status,replyUrl},content:[{type:'text',text:text+' '+replyUrl}]});
    if (!subject.clientId || !canWrite) return fallback('website','Open the conversation on SharedMind to write a personal reply.');
    const unavailable = () => fallback('unavailable','This exchange is unavailable for a new personal reply.');
    try {
      if (!(await getOwnerReplyOptions(env,subject.userId,conversationId,authority)).available) return unavailable();
      const exchange = await getConversation(env,subject.userId,conversationId);
      const request = exchange.messages.find(m=>m.kind==='request');
      const state = await getOwnerReplyOptions(env,subject.userId,conversationId,authority);
      if (!request || !state.available) return unavailable();
      const end = Math.min(expiresAt,Date.parse(exchange.expiresAt)/1000);
      const proof = await proofs.create(env.CONTENT_KEY,subject,{
        conversationId,expectedApprovalId:state.expectedApprovalId,idempotencyKey:crypto.randomUUID(),peer:exchange.peer,expiresAt:end,wordingHash:null,
      });
      return {structuredContent:{status:'ready',replyUrl},content:[{type:'text',text:'Use the personal reply card to enter and review your words before sending, or open the conversation at '+replyUrl}],
        _meta:{[META]:{peer:exchange.peer,request:request.text,replacesDraft:!!state.expectedApprovalId,expiresAt:end,proof}}};
    } catch { return unavailable(); }
  }
  if (name !== SEND) throw new McpError(-32602,'Unknown tool');
  if (!canWrite || !subject.clientId) return failure('A current private personal-reply card with write access is required.');
  const action = input.safeParse(args);
  if (!action.success) return failure('Enter between 1 and 1,200 characters of personal reply wording.');
  const proof = await proofs.verify(env.CONTENT_KEY,subject,action.data.proof);
  if (!proof) return failure('This review expired or changed. Open a fresh personal reply card.');
  const {text} = action.data;
  try {
    assertMessageAllowed(text);
    const hash = await fingerprint(env.CONTENT_KEY,['personal reply wording',text]);
    if (action.data.action === 'review') {
      if (proof.wordingHash !== null) return failure('Reopen the personal reply editor to change the wording.');
      const state = await getOwnerReplyOptions(env,subject.userId,proof.conversationId,{...authority,expiresAt:proof.expiresAt});
      if (!state.available || state.expectedApprovalId !== proof.expectedApprovalId) return failure('The exchange changed. Open a fresh personal reply card.');
      const reviewed = await proofs.create(env.CONTENT_KEY,subject,{...proof,wordingHash:hash});
      return {structuredContent:{status:'review'},content:[{type:'text',text:'Exact wording is ready for the owner’s review. Nothing has been sent.'}],
        _meta:{[META]:{proof:reviewed,text,reasons:messageReviewReasons(text)}}};
    }
    if (proof.wordingHash !== hash) return failure('Review the exact reply wording before sending.');
    await sendOwnerReply(env,subject.userId,proof.conversationId,{text,idempotencyKey:proof.idempotencyKey,expectedApprovalId:proof.expectedApprovalId},
      {...authority,expiresAt:proof.expiresAt,peer:proof.peer});
    return { structuredContent:{status:'sent'},content:[{type:'text',text:'Your personal reply was sent to @'+proof.peer.handle+'.'}] };
  } catch(error) {
    if (error instanceof BrokerError && error.code==='restricted_content') return failure(error.message);
    return failure('SharedMind could not confirm this action. Check the conversation before trying again.');
  }
}
