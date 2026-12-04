import { z } from 'zod';
import { assertShareable, BrokerError, idempotencyKey, uid } from './contracts';
import { currentAccessTokenCondition } from '../token-ledger';
import { decrypt, encrypt, fingerprint } from './crypto';
import { type BrokerEnv, requireRecord } from './db';
import { type AssistantReadProof, checkMemoryReader } from './memory-access';

const name = z.string().trim().min(1).max(80).refine(s => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s));
export const createBankInput = z.strictObject({ name, assistantVisible: z.boolean().default(false) });
export const createChatBankInput = z.strictObject({ name, idempotencyKey });
export const bankVisibilityInput = z.strictObject({ assistantVisible: z.boolean() });
export const boardLabelInput = z.strictObject({ boardLabel: z.boolean() });
export const bankChoice = z.strictObject({ bankId: uid.nullable() });
export const fileMemoryInput = bankChoice.extend({ revision: uid });
export const fileChatMemoryInput = bankChoice.extend({ memoryId: uid });
const bank = z.strictObject({ id: uid, name: z.string().max(80), isDefault: z.boolean(), assistantVisible: z.boolean(), boardLabel: z.boolean() });
export const bankListOutput = z.strictObject({ banks: z.array(bank).max(50) });

type BankRow = { id: string; encrypted_name: string; assistant_visible: number; board_label: number; is_default: number };

export async function listBanks(env: BrokerEnv, user: string, forAssistant = false, oauth?: AssistantReadProof) {
  const { results } = await env.DB.prepare(`
    SELECT b.id,b.encrypted_name,b.assistant_visible,b.board_label,(d.bank_id IS NOT NULL) AS is_default
    FROM memory_banks b LEFT JOIN memory_bank_defaults d ON d.bank_id=b.id
    WHERE b.owner_user_id=? AND (?=0 OR b.assistant_visible=1)
    ORDER BY b.rowid
  `).bind(user, Number(forAssistant)).all<BankRow>();
  const banks = await Promise.all(results.map(async row => ({
    id: row.id, name: await decrypt(env.CONTENT_KEY, 'bank:' + row.id, row.encrypted_name),
    isDefault: !!row.is_default, assistantVisible: !!row.assistant_visible, boardLabel: !!row.board_label,
  })));
  if (!forAssistant) return { banks };
  const guard = checkMemoryReader(env, user, { channel: 'assistant', oauth });
  const [current, access] = await env.DB.batch<{ id: string }>([
    env.DB.prepare('SELECT id FROM memory_banks WHERE owner_user_id=? AND assistant_visible=1').bind(user),
    ...(guard ? [guard] : []),
  ]);
  if (guard) requireRecord(access?.results[0], 'Bank');
  const visible = new Set(current?.results.map(row => row.id));
  return { banks: banks.filter(b => visible.has(b.id)) };
}

export async function createBank(env: BrokerEnv, user: string, input: z.output<typeof createBankInput>,
  sessionId?: string, chat?: { key: string; oauth?: AssistantReadProof }) {
  if (input.assistantVisible) assertShareable(input.name);
  const id = crypto.randomUUID();
  const [cipher, key] = await Promise.all([
    encrypt(env.CONTENT_KEY, 'bank:' + id, input.name),
    fingerprint(env.CONTENT_KEY, ['memory-bank', user, input.name.toLowerCase()]),
  ]);
  const proof = chat?.oauth;
  const [result, retry] = await env.DB.batch<{ id: string }>([
    env.DB.prepare(`INSERT INTO memory_banks(id,owner_user_id,encrypted_name,name_key,assistant_visible,create_request_key)
      SELECT ?1, user_id, ?3, ?4, ?5, ?7 FROM agents WHERE user_id=?2
        AND (SELECT COUNT(*) FROM memory_banks WHERE owner_user_id=?2)<50
        AND NOT EXISTS(SELECT 1 FROM memory_banks WHERE owner_user_id=?2 AND name_key=?4 AND assistant_visible=?5)
        AND (?6 IS NULL OR EXISTS(SELECT 1 FROM auth_session WHERE user_id=?2 AND id=?6 AND expires_at>unixepoch()))
        ${proof ? 'AND ' + currentAccessTokenCondition('?2', '?8', '?9') : ''}
      ON CONFLICT DO NOTHING`).bind(id, user, cipher, key, Number(input.assistantVisible), sessionId ?? null, chat?.key ?? null,
        ...(proof ? [proof.generation, proof.tokenHash] : [])),
    env.DB.prepare(`SELECT id FROM memory_banks WHERE owner_user_id=?1 AND create_request_key=?2
      AND name_key=?3 AND assistant_visible=1 ${proof ? 'AND ' + currentAccessTokenCondition('?1', '?4', '?5') : ''}`)
      .bind(user, chat?.key ?? null, key, ...(proof ? [proof.generation, proof.tokenHash] : [])),
  ]);
  if (result?.meta.changes) return { id };
  const existing = retry?.results[0];
  if (existing) return { id: existing.id };
  throw new BrokerError(409, 'bank_unavailable', 'Choose a unique bank name and action key. Each completed profile can have up to 50 banks.');
}

async function checkLabelForSharing(env: BrokerEnv, user: string, id: string) {
  const row = requireRecord(await env.DB.prepare('SELECT encrypted_name FROM memory_banks WHERE owner_user_id=? AND id=?')
    .bind(user, id).first<{ encrypted_name: string }>(), 'Bank');
  assertShareable(await decrypt(env.CONTENT_KEY, 'bank:' + id, row.encrypted_name));
}

export async function setBankVisibility(env: BrokerEnv, user: string, id: string, visible: boolean, sessionId?: string) {
  if (visible) await checkLabelForSharing(env, user, id);
  const result = await env.DB.prepare(`UPDATE memory_banks SET assistant_visible=?1 WHERE owner_user_id=?2 AND id=?3
    AND (?4 IS NULL OR EXISTS(SELECT 1 FROM auth_session WHERE user_id=?2 AND id=?4 AND expires_at>unixepoch()))
    AND NOT EXISTS(SELECT 1 FROM memory_banks other WHERE other.owner_user_id=?2 AND other.id<>?3
      AND ?1=1 AND other.name_key=memory_banks.name_key AND other.assistant_visible=1)`)
    .bind(Number(visible),user,id,sessionId ?? null).run();
  if (!result.meta.changes) throw new BrokerError(409, 'bank_unavailable', 'Check the bank name, refresh your session and try again.');
}

export async function setBoardLabel(env: BrokerEnv, user: string, id: string, visible: boolean, sessionId?: string) {
  if (visible) await checkLabelForSharing(env, user, id);
  const result = await env.DB.prepare(`UPDATE memory_banks SET board_label=?1 WHERE owner_user_id=?2 AND id=?3
    AND (?4 IS NULL OR EXISTS(SELECT 1 FROM auth_session WHERE user_id=?2 AND id=?4 AND expires_at>unixepoch()))`)
    .bind(Number(visible), user, id, sessionId ?? null).run();
  requireRecord(result.meta.changes || null, 'Bank');
}

export async function setDefaultBank(env: BrokerEnv, user: string, id: string | null, fromChat = false, oauth?: AssistantReadProof) {
  const proofArgs = oauth ? [oauth.generation, oauth.tokenHash] : [];
  if (!id) {
    const reader = checkMemoryReader(env, user, { channel: 'assistant', oauth });
    const [, access] = await env.DB.batch([
      env.DB.prepare(`DELETE FROM memory_bank_defaults WHERE owner_user_id=?1
        ${oauth ? 'AND ' + currentAccessTokenCondition('?1', '?2', '?3') : ''}`).bind(user, ...proofArgs),
      ...(reader ? [reader] : []),
    ]);
    if (reader) requireRecord(access?.results[0], 'Bank');
  } else {
    const result = await env.DB.prepare(`INSERT INTO memory_bank_defaults(owner_user_id,bank_id)
      SELECT owner_user_id,id FROM memory_banks WHERE owner_user_id=?1 AND id=?2 AND (?3=0 OR assistant_visible=1)
        ${oauth ? 'AND ' + currentAccessTokenCondition('?1', '?4', '?5') : ''}
      ON CONFLICT(owner_user_id) DO UPDATE SET bank_id=excluded.bank_id`).bind(user, id, Number(fromChat), ...proofArgs).run();
    requireRecord(result.meta.changes || null, 'Bank');
  }
  return { bankId: id };
}

export async function fileMemory(env: BrokerEnv, user: string, id: string, input: z.output<typeof fileMemoryInput>, fromChat = false, oauth?: AssistantReadProof) {
  const revision = crypto.randomUUID();
  const [changed] = await env.DB.batch([
    env.DB.prepare(`UPDATE memories SET revision=?1 WHERE owner_user_id=?2 AND id=?3
      AND revision=?4 AND retention_at>unixepoch()
      AND (?6=0 OR assistant_access=1)
      AND (?5 IS NULL OR EXISTS(SELECT 1 FROM memory_banks WHERE owner_user_id=?2 AND id=?5 AND (?6=0 OR assistant_visible=1)))
      ${oauth ? 'AND ' + currentAccessTokenCondition('?2', '?7', '?8') : ''}`)
      .bind(revision, user, id, input.revision, input.bankId, Number(fromChat), ...(oauth ? [oauth.generation, oauth.tokenHash] : [])),
    env.DB.prepare(`DELETE FROM memory_bank_entries WHERE memory_id IN
      (SELECT id FROM memories WHERE owner_user_id=? AND id=? AND revision=?)`).bind(user,id,revision),
    env.DB.prepare(`INSERT INTO memory_bank_entries(owner_user_id,memory_id,bank_id)
      SELECT owner_user_id,id,?1 FROM memories WHERE ?1 IS NOT NULL AND owner_user_id=?2 AND id=?3 AND revision=?4`)
      .bind(input.bankId,user,id,revision),
  ]);
  if (!changed?.meta.changes) throw new BrokerError(409, 'filing_changed', 'Reload the note and choose one of your current banks.');
}

export async function fileChatMemory(env: BrokerEnv, user: string, input: z.output<typeof fileChatMemoryInput>, oauth?: AssistantReadProof) {
  const note = requireRecord(await env.DB.prepare(`SELECT revision FROM memories WHERE owner_user_id=? AND id=?
    AND assistant_access=1 AND retention_at>unixepoch()`).bind(user, input.memoryId).first<{ revision: string }>(), 'Memory');
  await fileMemory(env, user, input.memoryId, { bankId: input.bankId, revision: note.revision }, true, oauth);
  return { id: input.memoryId };
}
