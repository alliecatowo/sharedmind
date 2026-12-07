import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Env } from '../env';
import { sqliteBinding } from '../sqlite-test-binding';
import { enqueueProjectRevision, recoverProjectQueue } from './project-queue';

const folder = new URL('../../migrations/', import.meta.url);
const projectEvents = '0030_project_change_events.sql';
let db: DatabaseSync;

function migrate(name: string) {
  db.exec(readFileSync(new URL(name, folder), 'utf8'));
}

beforeEach(() => {
  db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  for (const name of readdirSync(folder).sort()) {
    if (name.endsWith('.sql') && name < projectEvents) migrate(name);
  }
  for (const name of ['alice', 'bob', 'casey', 'drew']) {
    db.prepare('INSERT INTO auth_user(id,username) VALUES (?,?)').run(name, name);
    db.prepare('INSERT INTO agents(user_id,id,handle,display_name,created_at) VALUES (?,?,?,?,unixepoch())').run(name, name, name, name);
    db.prepare('INSERT INTO oauth_binding(user_id,generation,expires_at) VALUES (?, ?,unixepoch()+600)').run(name, name);
  }
});
afterEach(() => db.close());

function project() {
  migrate(projectEvents);
  db.exec(`
    INSERT INTO shared_projects(id,owner_id,create_key,create_fingerprint,title_ciphertext)
      VALUES ('studio','alice','first','fingerprint','encrypted'),('other','alice','second','fingerprint','encrypted');
    INSERT INTO connections(id,user_a_id,user_b_id,state,created_at)
      VALUES ('ab','alice','bob','active',unixepoch()),('ad','alice','drew','active',unixepoch());
    INSERT INTO project_members(id,project_id,user_id,connection_id,role,state)
      VALUES ('mb','studio','bob','ab','editor','active'),('mc','studio','casey',NULL,'viewer','active'),
             ('md','studio','drew','ad','editor','invited');`);
}

function follow(id: string, user: string, member: string | null, scope = 'studio') {
  db.prepare(`INSERT INTO event_subscriptions(id,user_id,grant_id,event_type,callback_url,secret,secret_hash,
    active_since,expires_at,project_id,project_member_id)
    VALUES (?,?,?,'project.changed','url','secret','hash',0,(unixepoch()+600)*1000,?,?)`).run(id, user, user, scope, member);
}

function write(id: string, actor: string) {
  db.prepare(`INSERT INTO project_entries(id,project_id,kind,ciphertext,project_revision,author_id,updated_by,authoring_channel,updated_via)
    SELECT ?,id,'decision','encrypted',revision+1,?,?,'website','website' FROM shared_projects WHERE id='studio'`).run(id, actor, actor);
}

const queued = () => db.prepare(`SELECT project_subscription_id AS sub,project_revision AS rev FROM outbox_events
  WHERE event_type='project.changed' ORDER BY project_revision,project_subscription_id`).all();

it('upgrades populated message subscriptions and keeps settled history, retry leases, and cascade behavior', () => {
  db.exec(`
    INSERT INTO event_subscriptions VALUES ('s','alice','alice','message.received',NULL,'url','secret','hash','previous',60,1,9000);
    INSERT INTO conversations(id,requester_user_id,recipient_user_id,kind,request_format,setup_grant_id,
      topic,state,request_key,request_fingerprint,created_at,updated_at,expires_at,retention_at)
      VALUES ('c','alice','alice','setup','standard','alice','other','queued','key','fingerprint',1,2,1000,1100);
    INSERT INTO messages(id,conversation_id,sender_user_id,kind,ciphertext,created_at) VALUES ('msg','c','alice','request','ciphertext',2);
    INSERT INTO outbox_events VALUES ('event','message.received','alice','c','msg',2,2678,3,4,5,6,7);
    INSERT INTO event_deliveries VALUES ('event','s','pending',2,91,110,'lease',NULL),
      ('event','deleted-sub','acknowledged',1,3,0,NULL,5);
    INSERT INTO event_delivery_attempts VALUES ('attempt','event','s',7,NULL,NULL,NULL),
      ('finished','event','deleted-sub',3,5,'ok',204);`);
  const tables = ['event_subscriptions','outbox_events','event_deliveries','event_delivery_attempts'];
  const snapshot = tables.map(table => db.prepare('SELECT * FROM ' + table + ' ORDER BY 1,2').all());
  migrate(projectEvents);
  for (const [i, table] of tables.entries()) {
    const rows = snapshot[i]!;
    const fields = Object.keys(rows[0]!).join(',');
    expect(db.prepare('SELECT ' + fields + ' FROM ' + table + ' ORDER BY 1,2').all()).toEqual(rows);
  }
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  db.exec("DELETE FROM conversations WHERE id='c'");
  expect(db.prepare('SELECT * FROM event_delivery_attempts').all()).toEqual([]);
  expect(db.prepare('SELECT id FROM event_subscriptions').all()).toEqual([{ id:'s' }]);
});

it('snapshots subscriptions for another author’s committed adds, edits and withdrawals only', () => {
  project();
  write('earlier','alice');
  follow('owner','alice',null);
  follow('other-project','alice',null,'other');
  follow('editor','bob','mb');
  follow('viewer','casey','mc');
  follow('viewer-second','casey','mc');
  // Invalid scopes injected at the database boundary cannot enqueue an event.
  follow('invited','drew','md');
  follow('wrong-member','bob','md');
  const before = Number(db.prepare("SELECT revision FROM shared_projects WHERE id='studio'").get()!.revision);
  db.exec('BEGIN');
  write('rolled-back','alice');
  db.exec('ROLLBACK');
  expect(queued()).toEqual([]);
  write('decision','alice');
  db.exec(`UPDATE project_entries SET ciphertext='new',updated_by='bob',version=version+1,project_revision=
    (SELECT revision+1 FROM shared_projects WHERE id='studio') WHERE id='decision';
    INSERT INTO project_operations(id,project_id,actor_id,request_key,fingerprint,target_id,version,revision)
      SELECT 'withdraw','studio','alice','withdraw','fingerprint','decision',3,revision+1 FROM shared_projects WHERE id='studio';
    DELETE FROM project_entries WHERE id='decision';`);
  expect(queued()).toEqual([
    {sub:'editor',rev:before+1},{sub:'viewer',rev:before+1},{sub:'viewer-second',rev:before+1},
    {sub:'owner',rev:before+2},{sub:'viewer',rev:before+2},{sub:'viewer-second',rev:before+2},
    {sub:'editor',rev:before+3},{sub:'viewer',rev:before+3},{sub:'viewer-second',rev:before+3},
  ]);
  expect(db.prepare('SELECT COUNT(*) AS n FROM outbox_events WHERE message_id IS NOT NULL OR conversation_id IS NOT NULL').get()!.n).toBe(0);
});

it('cannot revive pending project events across connection revocation, rejoin, or project deletion', () => {
  project();
  follow('stable','bob','mb');
  write('old','alice');
  expect(queued()).toHaveLength(1);
  db.exec("UPDATE connections SET state='revoked' WHERE id='ab'");
  expect(queued()).toEqual([]);
  expect(db.prepare("SELECT id FROM event_subscriptions WHERE id='stable'").get()).toBeUndefined();
  db.exec("INSERT INTO project_members(id,project_id,user_id,role,state) VALUES ('new','studio','bob','editor','active')");
  write('before-refollow','alice');
  expect(queued()).toEqual([]);
  follow('stable','bob','new');
  write('after-refollow','alice');
  expect(queued()).toHaveLength(1);
  db.exec("UPDATE shared_projects SET title_ciphertext=NULL WHERE id='studio'");
  expect(queued()).toEqual([]);
  expect(db.prepare('SELECT id FROM event_subscriptions').all()).toEqual([]);
});

it.each([
  "UPDATE event_subscriptions SET active_since=1",
  "UPDATE event_subscriptions SET grant_id='new'",
  "DELETE FROM event_subscriptions",
  "UPDATE oauth_binding SET generation='new' WHERE user_id='bob'",
  "DELETE FROM oauth_binding WHERE user_id='bob'",
])('removes earlier events when a subscription is replaced or authorization ends (%s)', change => {
  project();
  follow('stable','bob','mb');
  write('old','alice');
  expect(queued()).toHaveLength(1);
  db.exec(change);
  expect(queued()).toEqual([]);
});

it.each([
  "UPDATE oauth_binding SET expires_at=unixepoch() WHERE user_id='bob'",
  "UPDATE event_subscriptions SET expires_at=CAST(unixepoch('subsec')*1000 AS INTEGER)",
  "UPDATE event_subscriptions SET active_since=(unixepoch()+1)*1000",
  "INSERT INTO oauth_grant_state VALUES ('key','bob','provider','bob',NULL,'rev',unixepoch()+600)",
  "INSERT INTO oauth_grant_state VALUES ('key','bob','provider','bob','encrypted','rev',unixepoch()-1)",
])('requires a current subscription, binding and any known provider grant at write time (%s)', change => {
  project();
  follow('stable','bob','mb');
  db.exec(change);
  write('new','alice');
  expect(queued()).toEqual([]);
});

it('does not require the original access token to remain unexpired when its OAuth grant is still active', () => {
  project();
  follow('stable','bob','mb');
  db.exec(`INSERT INTO oauth_grant_state VALUES ('key','bob','provider','bob','ciphertext','rev',unixepoch()+600);
    INSERT INTO oauth_token_ledger VALUES ('${'a'.repeat(64)}','bob','bob','provider','client','access',unixepoch()-1,NULL);`);
  write('new','alice');
  expect(queued()).toHaveLength(1);
});

it('retains every endpoint at capacity and retries only the failed 100-message queue batch', async () => {
  migrate(projectEvents);
  db.exec("INSERT INTO shared_projects(id,owner_id,create_key,create_fingerprint,title_ciphertext) VALUES ('studio','alice','new','hash','encrypted')");
  db.exec('BEGIN');
  for (let member = 0; member < 100; member++) {
    const user = 'user-' + member;
    db.prepare('INSERT INTO auth_user(id,username) VALUES (?,?)').run(user, user);
    db.prepare('INSERT INTO agents(user_id,id,handle,display_name,created_at) VALUES (?,?,?,?,unixepoch())').run(user, user, user, user);
    db.prepare('INSERT INTO oauth_binding(user_id,generation,expires_at) VALUES (?,?,unixepoch()+600)').run(user, user);
    db.prepare("INSERT INTO project_members(id,project_id,user_id,role,state) VALUES (?,'studio',?,'viewer','active')").run(user, user);
    for (let endpoint = 0; endpoint < 16; endpoint++) follow(user + '-' + endpoint, user, user);
  }
  db.exec('COMMIT');
  write('full-project','alice');
  expect(db.prepare(`SELECT COUNT(*) events,COUNT(DISTINCT project_subscription_id) endpoints,
    COUNT(DISTINCT recipient_user_id) recipients FROM outbox_events`).get()).toEqual({
    events:1600, endpoints:1600, recipients:100,
  });

  const batches: string[][] = [];
  const sendBatch = vi.fn(async (messages: { body: { eventId: string } }[]) => {
    batches.push(messages.map(message => message.body.eventId));
    if (batches.length === 1) throw new Error('temporary queue failure');
  });
  const env = { DB: sqliteBinding(db), QUEUE: { sendBatch } as unknown as Env['QUEUE'] };
  const revision = Number(db.prepare("SELECT revision FROM shared_projects WHERE id='studio'").get()!.revision);
  await enqueueProjectRevision(env, 'studio', revision);
  expect(batches.map(batch => batch.length)).toEqual(Array(16).fill(100));
  expect(new Set(batches.flat()).size).toBe(1600);
  expect(db.prepare(`SELECT COUNT(*) AS n FROM outbox_events WHERE queued_at IS NULL
    AND next_enqueue_at BETWEEN unixepoch() AND unixepoch()+10`).get()).toEqual({n:100});
  const failed = db.prepare('SELECT id FROM outbox_events WHERE queued_at IS NULL ORDER BY id').all().map(row => row.id);
  expect([...batches[0]!].sort()).toEqual(failed);
  await recoverProjectQueue(env);
  expect(batches).toHaveLength(16);
  db.exec('UPDATE outbox_events SET next_enqueue_at=0 WHERE queued_at IS NULL');
  await recoverProjectQueue(env);
  expect(batches).toHaveLength(17);
  expect([...batches[16]!].sort()).toEqual(failed);
  expect(db.prepare('SELECT COUNT(*) AS n FROM outbox_events WHERE queued_at IS NULL').get()).toEqual({n:0});
});
