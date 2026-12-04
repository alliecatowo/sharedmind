import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { acceptInvitation, createInvitation, revokeConnection, setProfile } from '../broker/account';
import { executeBrokerTool } from '../broker';
import { seconds, type BrokerEnv } from '../broker/db';
import { getMemory, readMyMemories, readSharedMemories, updateMemory } from '../broker/memories';
import { sqliteBinding } from '../sqlite-test-binding';
import { addSavedMemoryCard, callMemoryApp } from '.';

vi.mock('../oauth', () => ({ grantIsLive: vi.fn() }));
let db: DatabaseSync;
let env: BrokerEnv;
let peerId: string;
let secondId: string;
const me = { userId:'owner', clientId:'test-client', generation:'grant-generation', tokenHash:'a'.repeat(64) };
const input = {title:'Music evening',text:'I play violin.',idempotencyKey:'note-save-key-001'};
beforeEach(async () => {
  db = new DatabaseSync(':memory:');
  const dir = new URL('../../migrations/',import.meta.url);
  for (const file of readdirSync(dir).filter(f=>f.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(file,dir),'utf8'));
  env = { DB:sqliteBinding(db),ORIGIN:'https://sharedmind.example',CONTENT_KEY:btoa('X'.repeat(32)) } as BrokerEnv;
  for (const user of ['owner','juniper','laurel']) {
    db.prepare('INSERT INTO auth_user (id,username) VALUES (?,?)').run(user,user);
    await setProfile(env,user,{handle:user,displayName:user});
  }
  peerId = (await acceptInvitation(env,'owner',(await createInvitation(env,'juniper')).code)).id;
  secondId = (await acceptInvitation(env,'owner',(await createInvitation(env,'laurel')).code)).id;
  db.prepare('INSERT INTO oauth_binding (user_id,generation,expires_at) VALUES (?,?,?)').run(me.userId,me.generation,seconds()+600);
  db.prepare("INSERT INTO oauth_token_ledger (token_hash,user_id,generation,provider_grant_id,client_id,kind,expires_at) VALUES (?,?,?,'grant',?,'access',?)")
    .run(me.tokenHash,me.userId,me.generation,me.clientId,seconds()+600);
});
afterEach(()=>db.close());
function view(result: CallToolResult) {
  return result._meta?.['sharedmind/memory-access'] as { title:string; readers:Array<{recipient:{id:string}|null; proof:string|null; allowed:boolean}> } | undefined;
}
function token(result: CallToolResult, id: string | null) {
  const value = view(result)?.readers.find(item=>(item.recipient?.id ?? null)===id)?.proof;
  expect(value).toBeTypeOf('string');
  return value!;
}
function open(memoryId:string, write=true) {
  return callMemoryApp(env,me,'review_memory_access',{memoryId},write);
}
function apply(proof:string, subject=me, write=true) {
  return callMemoryApp(env,subject,'apply_memory_access',{proof},write);
}
async function save(data=input, canRead=true) {
  const result = await executeBrokerTool(env,me.userId,'save_memory',data,me);
  return addSavedMemoryCard(env,me,result,canRead);
}

it('keeps a new note private until the owner chooses each reader and supports granular revocation', async ()=>{
  const saved = await save();
  const id = saved.structuredContent!.id as string;
  const peerProof = token(saved,peerId);
  expect(JSON.stringify([saved.content,saved.structuredContent])).not.toMatch(/violin|juniper|proof|Music evening/);
  expect(view(saved)?.title).toBe(input.title);
  expect(await open(id)).toMatchObject({isError:true});
  expect(await readMyMemories(env,'owner',{})).toEqual({memories:[]});
  expect(await readSharedMemories(env,'juniper',{connectionId:peerId})).toEqual({memories:[]});
  const shared = await apply(peerProof);
  expect(await readSharedMemories(env,'juniper',{connectionId:peerId,memoryId:id})).toMatchObject({memory:{text:input.text}});
  expect(await apply(peerProof)).toMatchObject({isError:true});
  expect(await apply(token(saved,null))).toMatchObject({isError:true});
  const allowed = await apply(token(shared,null));
  expect(await readMyMemories(env,'owner',{memoryId:id})).toMatchObject({memory:{text:input.text}});
  expect(view(await open(id,false))?.readers.every(r=>r.proof===null)).toBe(true);
  const both = await apply(token(allowed,secondId));
  const revoked = await apply(token(both,peerId));
  expect(await getMemory(env,'owner',id)).toMatchObject({assistantAccess:true,sharedConnectionIds:[secondId]});
  const final = await apply(token(revoked,null));
  expect(view(final)).toBeUndefined();
  expect(await open(id)).toMatchObject({isError:true});
  expect(await getMemory(env,'owner',id)).toMatchObject({assistantAccess:false,sharedConnectionIds:[secondId]});
});

it('does not revive private access from deduplication, missing read scope, or a guessed ID',async ()=>{
  const saved = await save(input,false);
  const id = saved.structuredContent!.id as string;
  expect(view(saved)).toBeUndefined();
  expect(view(await save())).toBeUndefined();
  expect(await open(id)).toMatchObject({isError:true});
  expect(await open(crypto.randomUUID())).toEqual(await open(id));
  const current = await getMemory(env,'owner',id);
  await updateMemory(env,'owner',id,{title:'Edited privately',text:'New private wording',revision:current.revision});
  expect(view(await addSavedMemoryCard(env,me,saved,true))).toBeUndefined();
});

it('fences permissions by live OAuth identity, accepted peer, reviewed revision and expiry',async ()=>{
  const saved = await save();
  const decision = token(saved,peerId);
  for (const override of [{userId:'laurel'},{clientId:'other'},{generation:'other'},{tokenHash:'b'.repeat(64)}]) {
    expect(await apply(decision,{...me,...override})).toMatchObject({isError:true});
  }
  expect(await apply(decision,me,false)).toMatchObject({isError:true});
  await revokeConnection(env,'juniper',peerId);
  expect(await apply(decision)).toMatchObject({isError:true});
  const id = saved.structuredContent!.id as string;
  const before = await getMemory(env,'owner',id);
  await updateMemory(env,'owner',id,{title:'New title',text:'Private edit',revision:before.revision});
  expect(await apply(token(saved,null))).toMatchObject({isError:true});
  const fresh = await save({...input,idempotencyKey:'note-save-key-002'});
  const current = token(fresh,null);
  const raw = { structuredContent:fresh.structuredContent, content:fresh.content };
  expect(view(await addSavedMemoryCard(env,{...me,expiresAt:seconds()-1},raw,true))).toBeUndefined();
  db.prepare("UPDATE oauth_token_ledger SET revoked_at=unixepoch()").run();
  expect(await apply(current)).toMatchObject({isError:true});

});

it('issues no grant for restricted wording and accepts at most one racing decision',async ()=>{
  const blocked = await save({...input,text:'My recovery phrase'});
  expect(view(blocked)?.readers.length).toBeGreaterThan(0);
  expect(view(blocked)?.readers.every(row=>row.proof===null)).toBe(true);
  const saved = await save({...input,idempotencyKey:'note-save-key-002'});
  const results = await Promise.all([apply(token(saved,peerId)),apply(token(saved,secondId))]);
  expect(results.filter(r=>r.structuredContent?.status==='applied')).toHaveLength(1);
});
