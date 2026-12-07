import { Hono, type Context } from 'hono';
import { requireMemorySession } from './memory-access';
import type { Env } from '../env';
import { parse, uid } from './contracts';
import {
  bankChoice, bankVisibilityInput, boardLabelInput, createBank, createBankInput, fileMemory, fileMemoryInput,
  listBanks, setBankVisibility, setBoardLabel, setDefaultBank,
} from './memory-banks';

import {listTopicFiling,setTopicFiling} from './topic-memory-banks';
import { boardInput, boardPinInput, pinMemory, readBoard } from './memories';

type Website = { Bindings: Env; Variables: { userId: string; sessionId?: string } };
const websiteAccess = (c: Context<Website>) => ({ channel: 'website' as const, sessionId: requireMemorySession(c.get('sessionId')) });
export const bankRoutes = new Hono<Website>();
bankRoutes.get('/memory-banks', async c => c.json(await listBanks(c.env, c.get('userId'), websiteAccess(c))));
bankRoutes.post('/memory-banks', async c => c.json(await createBank(c.env, c.get('userId'), parse(createBankInput, await c.req.json()), websiteAccess(c).sessionId), 201));
bankRoutes.put('/memory-banks/default', async c => {
  await setDefaultBank(c.env, c.get('userId'), parse(bankChoice, await c.req.json()).bankId, websiteAccess(c));
  return c.json({ ok: true });
});
bankRoutes.put('/memory-banks/:id/visibility', async c => {
  await setBankVisibility(c.env, c.get('userId'), parse(uid, c.req.param('id')), parse(bankVisibilityInput, await c.req.json()).assistantVisible, websiteAccess(c).sessionId);
  return c.json({ ok: true });
});
bankRoutes.put('/memories/:id/bank', async c => {
  await fileMemory(c.env, c.get('userId'), parse(uid, c.req.param('id')), parse(fileMemoryInput, await c.req.json()), websiteAccess(c));
  return c.json({ ok: true });
});

bankRoutes.put('/memories/:id/pin', async c => {
  await pinMemory(c.env, c.get('userId'), parse(uid, c.req.param('id')), parse(boardPinInput, await c.req.json()), websiteAccess(c));
  return c.json({ ok: true });
});
bankRoutes.get('/memory-board', async c => c.json(await readBoard(c.env, c.get('userId'),
  parse(boardInput, c.req.query()), websiteAccess(c))));

bankRoutes.put('/memory-banks/:id/board-label', async c => {
  await setBoardLabel(c.env, c.get('userId'), parse(uid, c.req.param('id')), parse(boardLabelInput, await c.req.json()).boardLabel, websiteAccess(c).sessionId);
  return c.json({ ok: true });
});

bankRoutes.get('/connections/:id/topic-memory-banks', async c => c.json(await listTopicFiling(c.env,c.get('userId'),
  parse(uid,c.req.param('id')),websiteAccess(c))));
bankRoutes.put('/connections/:id/topics/:topicId/memory-bank', async c => c.json(await setTopicFiling(c.env,c.get('userId'),{
  connectionId:parse(uid,c.req.param('id')), topicId:parse(uid,c.req.param('topicId')), ...parse(bankChoice,await c.req.json()),
},websiteAccess(c))));
