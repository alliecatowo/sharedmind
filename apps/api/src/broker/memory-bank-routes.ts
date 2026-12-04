import { Hono } from 'hono';
import type { Env } from '../env';
import { parse, uid } from './contracts';
import {
  bankChoice, bankVisibilityInput, boardLabelInput, createBank, createBankInput, fileMemory, fileMemoryInput,
  listBanks, setBankVisibility, setBoardLabel, setDefaultBank,
} from './memory-banks';

import {listTopicFiling,setTopicFiling} from './topic-memory-banks';
import { boardInput, boardPinInput, pinMemory, readBoard } from './memories';

export const bankRoutes = new Hono<{ Bindings: Env; Variables: { userId: string; sessionId?: string } }>();
bankRoutes.get('/memory-banks', async c => c.json(await listBanks(c.env, c.get('userId'))));
bankRoutes.post('/memory-banks', async c => c.json(await createBank(c.env, c.get('userId'), parse(createBankInput, await c.req.json()), c.get('sessionId')), 201));
bankRoutes.put('/memory-banks/default', async c => {
  await setDefaultBank(c.env, c.get('userId'), parse(bankChoice, await c.req.json()).bankId);
  return c.json({ ok: true });
});
bankRoutes.put('/memory-banks/:id/visibility', async c => {
  await setBankVisibility(c.env, c.get('userId'), parse(uid, c.req.param('id')), parse(bankVisibilityInput, await c.req.json()).assistantVisible, c.get('sessionId'));
  return c.json({ ok: true });
});
bankRoutes.put('/memories/:id/bank', async c => {
  await fileMemory(c.env, c.get('userId'), parse(uid, c.req.param('id')), parse(fileMemoryInput, await c.req.json()));
  return c.json({ ok: true });
});

bankRoutes.put('/memories/:id/pin', async c => {
  await pinMemory(c.env, c.get('userId'), parse(uid, c.req.param('id')), parse(boardPinInput, await c.req.json()), { channel: 'website', sessionId: c.get('sessionId') });
  return c.json({ ok: true });
});
bankRoutes.get('/memory-board', async c => c.json(await readBoard(c.env, c.get('userId'),
  parse(boardInput, c.req.query()), { channel: 'website', sessionId: c.get('sessionId') })));

bankRoutes.put('/memory-banks/:id/board-label', async c => {
  await setBoardLabel(c.env, c.get('userId'), parse(uid, c.req.param('id')), parse(boardLabelInput, await c.req.json()).boardLabel, c.get('sessionId'));
  return c.json({ ok: true });
});

bankRoutes.get('/connections/:id/topic-memory-banks', async c => c.json(await listTopicFiling(c.env,c.get('userId'),
  parse(uid,c.req.param('id')),{channel:'website',sessionId:c.get('sessionId')})));
bankRoutes.put('/connections/:id/topics/:topicId/memory-bank', async c => c.json(await setTopicFiling(c.env,c.get('userId'),{
  connectionId:parse(uid,c.req.param('id')), topicId:parse(uid,c.req.param('topicId')), ...parse(bankChoice,await c.req.json()),
},{channel:'website',sessionId:c.get('sessionId')})));
