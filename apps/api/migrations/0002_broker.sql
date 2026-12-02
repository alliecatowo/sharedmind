CREATE TABLE agents (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  id TEXT UNIQUE NOT NULL,
  handle TEXT UNIQUE NOT NULL COLLATE NOCASE,
  display_name TEXT NOT NULL,
  retention_days INTEGER NOT NULL DEFAULT 30 CHECK (retention_days BETWEEN 1 AND 90),
  created_at INTEGER NOT NULL
);

CREATE TABLE connections (
  id TEXT PRIMARY KEY NOT NULL,
  user_a_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  user_b_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('active', 'revoked')),
  created_at INTEGER NOT NULL,
  revoked_at INTEGER,
  CHECK (user_a_id < user_b_id)
);
CREATE UNIQUE INDEX connections_active_pair ON connections(user_a_id, user_b_id) WHERE state = 'active';
CREATE INDEX connections_user_a ON connections(user_a_id, created_at DESC);
CREATE INDEX connections_user_b ON connections(user_b_id, created_at DESC);

CREATE TABLE invitations (
  id TEXT PRIMARY KEY NOT NULL,
  issuer_user_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  code_hash TEXT UNIQUE NOT NULL,
  accepted_by_user_id TEXT REFERENCES agents(user_id) ON DELETE CASCADE,
  connection_id TEXT REFERENCES connections(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX invitations_issuer ON invitations(issuer_user_id, created_at DESC);

CREATE TABLE connection_policies (
  connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  owner_user_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  food TEXT NOT NULL CHECK (food IN ('auto', 'approval', 'deny')),
  hobbies TEXT NOT NULL CHECK (hobbies IN ('auto', 'approval', 'deny')),
  entertainment TEXT NOT NULL CHECK (entertainment IN ('auto', 'approval', 'deny')),
  other TEXT NOT NULL CHECK (other IN ('approval', 'deny')),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (connection_id, owner_user_id)
);

CREATE TABLE conversations (
  id TEXT PRIMARY KEY NOT NULL,
  connection_id TEXT REFERENCES connections(id) ON DELETE CASCADE,
  requester_user_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  recipient_user_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('exchange', 'setup')),
  request_format TEXT NOT NULL CHECK (request_format IN ('standard', 'custom')),
  setup_grant_id TEXT,
  topic TEXT NOT NULL CHECK (topic IN ('food', 'hobbies', 'entertainment', 'other')),
  state TEXT NOT NULL CHECK (state IN ('queued', 'event_delivered', 'awaiting_response', 'awaiting_approval', 'responded', 'declined', 'expired', 'failed', 'cancelled')),
  request_key TEXT NOT NULL,
  request_fingerprint TEXT NOT NULL,
  response_key TEXT,
  response_fingerprint TEXT,
  response_operation_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  retention_at INTEGER NOT NULL,
  UNIQUE (requester_user_id, request_key),
  CHECK (
    (kind = 'setup' AND connection_id IS NULL AND requester_user_id = recipient_user_id AND setup_grant_id IS NOT NULL)
    OR (kind = 'exchange' AND connection_id IS NOT NULL AND requester_user_id != recipient_user_id AND setup_grant_id IS NULL)
  )
);
CREATE INDEX conversations_requester ON conversations(requester_user_id, created_at DESC);
CREATE INDEX conversations_recipient ON conversations(recipient_user_id, created_at DESC);
CREATE INDEX conversations_connection ON conversations(connection_id, created_at DESC);
CREATE INDEX conversations_expiration ON conversations(state, expires_at);
CREATE INDEX conversations_retention ON conversations(retention_at);

CREATE TABLE messages (
  id TEXT PRIMARY KEY NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_user_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('request', 'response')),
  ciphertext TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (conversation_id, kind)
);

CREATE TABLE approvals (
  id TEXT PRIMARY KEY NOT NULL,
  conversation_id TEXT UNIQUE NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  owner_user_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  proposed_ciphertext TEXT,
  state TEXT NOT NULL CHECK (state IN ('pending', 'approved', 'denied', 'expired', 'cancelled')),
  created_at INTEGER NOT NULL,
  decided_at INTEGER
);
CREATE INDEX approvals_owner ON approvals(owner_user_id, state, created_at DESC);

CREATE TABLE outbox_events (
  id TEXT PRIMARY KEY NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('message.received', 'response.received')),
  recipient_user_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  created_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  queued_at INTEGER,
  UNIQUE (event_type, message_id)
);
CREATE INDEX outbox_events_recipient ON outbox_events(recipient_user_id, created_at DESC);

CREATE TABLE broker_rate_limits (
  user_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  bucket INTEGER NOT NULL,
  attempts INTEGER NOT NULL,
  PRIMARY KEY (user_id, action, bucket)
);

CREATE TABLE broker_audit (
  id TEXT PRIMARY KEY NOT NULL,
  actor_user_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX broker_audit_created ON broker_audit(created_at);
