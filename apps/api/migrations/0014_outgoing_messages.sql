ALTER TABLE conversations ADD COLUMN previous_conversation_id TEXT
  REFERENCES conversations(id) ON DELETE SET NULL;
CREATE INDEX conversations_previous ON conversations(previous_conversation_id, created_at DESC);

CREATE TABLE outgoing_message_drafts (
  id TEXT PRIMARY KEY NOT NULL,
  owner_user_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  peer_user_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  previous_conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE,
  topic TEXT NOT NULL CHECK(topic IN ('food','hobbies','entertainment','other')),
  source_key TEXT NOT NULL,
  revision TEXT NOT NULL,
  ciphertext TEXT,
  state TEXT NOT NULL CHECK(state IN ('pending','sent','discarded')),
  sent_conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  UNIQUE(owner_user_id, source_key),
  CHECK(owner_user_id <> peer_user_id),
  CHECK((state='pending') = (ciphertext IS NOT NULL)),
  CHECK((state='sent') = (sent_conversation_id IS NOT NULL))
);
CREATE INDEX outgoing_drafts_expires ON outgoing_message_drafts(expires_at);
CREATE INDEX outgoing_drafts_previous ON outgoing_message_drafts(previous_conversation_id);
CREATE INDEX outgoing_drafts_sent ON outgoing_message_drafts(sent_conversation_id);
