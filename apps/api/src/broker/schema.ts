import { sql } from 'drizzle-orm';
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

// The authentication table is managed by the authentication migration.
const authUsers = sqliteTable('auth_user', { id: text('id').primaryKey() });
const authSessions = sqliteTable('auth_session', { id: text('id').primaryKey() });

export const agents = sqliteTable('agents', {
  userId: text('user_id').primaryKey().references(() => authUsers.id, { onDelete: 'cascade' }),
  id: text('id').notNull().unique(),
  handle: text('handle').notNull().unique(),
  displayName: text('display_name').notNull(),
  retentionDays: integer('retention_days').notNull().default(30),
  createdAt: integer('created_at').notNull(),
});

export const connections = sqliteTable('connections', {
  id: text('id').primaryKey(),
  userAId: text('user_a_id').notNull().references(() => agents.userId, { onDelete: 'cascade' }),
  userBId: text('user_b_id').notNull().references(() => agents.userId, { onDelete: 'cascade' }),
  state: text('state', { enum: ['active', 'revoked'] }).notNull(),
  createdAt: integer('created_at').notNull(),
  revokedAt: integer('revoked_at'),
}, (table) => [
  uniqueIndex('connections_active_pair').on(table.userAId, table.userBId).where(sql`${table.state} = 'active'`),
  index('connections_user_a').on(table.userAId, sql`${table.createdAt} desc`),
  index('connections_user_b').on(table.userBId, sql`${table.createdAt} desc`),
]);

export const invitations = sqliteTable('invitations', {
  id: text('id').primaryKey(),
  issuerUserId: text('issuer_user_id').notNull().references(() => agents.userId, { onDelete: 'cascade' }),
  codeHash: text('code_hash').notNull().unique(),
  requestHash: text('request_hash'),
  revokedAt: integer('revoked_at'),
  acceptedByUserId: text('accepted_by_user_id').references(() => agents.userId, { onDelete: 'cascade' }),
  connectionId: text('connection_id').references(() => connections.id, { onDelete: 'cascade' }),
  createdAt: integer('created_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
}, (table) => [
  index('invitations_issuer').on(table.issuerUserId, sql`${table.createdAt} desc`),
  uniqueIndex('invitations_request').on(table.issuerUserId, table.requestHash).where(sql`${table.requestHash} IS NOT NULL`),
]);

const modes = ['auto', 'approval', 'deny'] as const;
export const connectionPolicies = sqliteTable('connection_policies', {
  connectionId: text('connection_id').notNull().references(() => connections.id, { onDelete: 'cascade' }),
  ownerUserId: text('owner_user_id').notNull().references(() => agents.userId, { onDelete: 'cascade' }),
  food: text('food', { enum: modes }).notNull(),
  hobbies: text('hobbies', { enum: modes }).notNull(),
  entertainment: text('entertainment', { enum: modes }).notNull(),
  other: text('other', { enum: ['approval', 'deny'] }).notNull(),
  updatedAt: integer('updated_at').notNull(),
}, (table) => [primaryKey({ columns: [table.connectionId, table.ownerUserId] })]);

export const topicValues = ['food', 'hobbies', 'entertainment', 'other'] as const;
export const conversationStates = [
  'queued', 'event_delivered', 'awaiting_response', 'awaiting_approval', 'responded',
  'declined', 'expired', 'failed', 'cancelled',
] as const;

export const conversations = sqliteTable('conversations', {
  id: text('id').primaryKey(),
  connectionId: text('connection_id').references(() => connections.id, { onDelete: 'cascade' }),
  requesterUserId: text('requester_user_id').notNull().references(() => agents.userId, { onDelete: 'cascade' }),
  recipientUserId: text('recipient_user_id').notNull().references(() => agents.userId, { onDelete: 'cascade' }),
  kind: text('kind', { enum: ['exchange', 'setup'] }).notNull(),
  requestFormat: text('request_format', { enum: ['standard', 'custom'] }).notNull(),
  setupGrantId: text('setup_grant_id'),
  topic: text('topic', { enum: topicValues }).notNull(),
  state: text('state', { enum: conversationStates }).notNull(),
  requestKey: text('request_key').notNull(),
  requestFingerprint: text('request_fingerprint').notNull(),
  responseKey: text('response_key'),
  responseFingerprint: text('response_fingerprint'),
  responseOperationId: text('response_operation_id'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
  retentionAt: integer('retention_at').notNull(),
}, (table) => [
  uniqueIndex('conversations_request_key').on(table.requesterUserId, table.requestKey),
  index('conversations_requester').on(table.requesterUserId, sql`${table.createdAt} desc`),
  index('conversations_recipient').on(table.recipientUserId, sql`${table.createdAt} desc`),
  index('conversations_connection').on(table.connectionId, sql`${table.createdAt} desc`),
  index('conversations_expiration').on(table.state, table.expiresAt),
  index('conversations_retention').on(table.retentionAt),
]);

export const messages = sqliteTable('messages', {
  id: text('id').primaryKey(),
  conversationId: text('conversation_id').notNull().references(() => conversations.id, { onDelete: 'cascade' }),
  senderUserId: text('sender_user_id').notNull().references(() => agents.userId, { onDelete: 'cascade' }),
  kind: text('kind', { enum: ['request', 'response'] }).notNull(),
  ciphertext: text('ciphertext').notNull(),
  createdAt: integer('created_at').notNull(),
}, (table) => [uniqueIndex('messages_conversation_kind').on(table.conversationId, table.kind)]);

export const approvals = sqliteTable('approvals', {
  id: text('id').primaryKey(),
  conversationId: text('conversation_id').notNull().unique().references(() => conversations.id, { onDelete: 'cascade' }),
  ownerUserId: text('owner_user_id').notNull().references(() => agents.userId, { onDelete: 'cascade' }),
  proposedCiphertext: text('proposed_ciphertext'),
  state: text('state', { enum: ['pending', 'approved', 'denied', 'expired', 'cancelled'] }).notNull(),
  createdAt: integer('created_at').notNull(),
  decidedAt: integer('decided_at'),
  localReplyGrantId: text('local_reply_grant_id'),
}, (table) => [
  index('approvals_owner').on(table.ownerUserId, table.state, sql`${table.createdAt} desc`),
  index('approvals_local_reply_pending').on(table.localReplyGrantId).where(sql`${table.state} = 'pending'`),
]);

export const localReplyGrants = sqliteTable('local_reply_grants', {
  id: text('id').primaryKey(),
  conversationId: text('conversation_id').notNull().unique().references(() => conversations.id, { onDelete: 'cascade' }),
  ownerUserId: text('owner_user_id').notNull().references(() => agents.userId, { onDelete: 'cascade' }),
  connectionId: text('connection_id').notNull().references(() => connections.id, { onDelete: 'cascade' }),
  sessionId: text('session_id').notNull().references(() => authSessions.id, { onDelete: 'cascade' }),
  challenge: text('challenge').notNull(),
  requestState: text('request_state').notNull(),
  codeHash: text('code_hash').unique(),
  accessHash: text('access_hash').unique(),
  expiresAt: integer('expires_at').notNull(),
}, (table) => [
  index('local_reply_expiration').on(table.expiresAt),
  index('local_reply_session').on(table.sessionId),
  index('local_reply_connection').on(table.connectionId),
]);

// Event delivery extends this table in its own migration.
export const outboxEvents = sqliteTable('outbox_events', {
  id: text('id').primaryKey(),
  eventType: text('event_type', { enum: ['message.received', 'response.received', 'project.changed'] }).notNull(),
  recipientUserId: text('recipient_user_id').notNull().references(() => agents.userId, { onDelete: 'cascade' }),
  conversationId: text('conversation_id').references(() => conversations.id, { onDelete: 'cascade' }),
  messageId: text('message_id').references(() => messages.id, { onDelete: 'cascade' }),
  projectId: text('project_id'),
  projectRevision: integer('project_revision'),
  projectSubscriptionId: text('project_subscription_id'),
  createdAt: integer('created_at').notNull(),
  createdAtMs: integer('created_at_ms').notNull().default(sql`CAST(unixepoch('subsec') * 1000 AS INTEGER)`),
  queuedAt: integer('queued_at'),
}, (table) => [
  uniqueIndex('outbox_event_message').on(table.eventType, table.messageId),
  index('outbox_events_recipient').on(table.recipientUserId, sql`${table.createdAt} desc`),
]);

export const brokerRateLimits = sqliteTable('broker_rate_limits', {
  userId: text('user_id').notNull().references(() => agents.userId, { onDelete: 'cascade' }),
  action: text('action').notNull(),
  bucket: integer('bucket').notNull(),
  attempts: integer('attempts').notNull(),
}, (table) => [primaryKey({ columns: [table.userId, table.action, table.bucket] })]);

export const brokerAudit = sqliteTable('broker_audit', {
  id: text('id').primaryKey(),
  actorUserId: text('actor_user_id').notNull().references(() => agents.userId, { onDelete: 'cascade' }),
  action: text('action').notNull(),
  entityId: text('entity_id').notNull(),
  createdAt: integer('created_at').notNull(),
}, (table) => [index('broker_audit_created').on(table.createdAt)]);
