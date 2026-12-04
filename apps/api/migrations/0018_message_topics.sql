CREATE TABLE message_topics (
  id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  creator_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  name_hash TEXT NOT NULL,
  label_ciphertext TEXT NOT NULL,
  shared_at INTEGER,
  UNIQUE(connection_id, creator_id, name_hash)
);
CREATE UNIQUE INDEX message_topics_shared_name ON message_topics(connection_id,name_hash) WHERE shared_at IS NOT NULL;
CREATE INDEX message_topics_connection ON message_topics(connection_id);
CREATE TABLE message_topic_policies (
  topic_id TEXT NOT NULL REFERENCES message_topics(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK(mode IN ('inherit','approval','deny')),
  PRIMARY KEY(topic_id, owner_id)
);
ALTER TABLE conversations ADD COLUMN named_topic_id TEXT REFERENCES message_topics(id) ON DELETE SET NULL;
ALTER TABLE outgoing_message_drafts ADD COLUMN named_topic_id TEXT REFERENCES message_topics(id) ON DELETE SET NULL;
ALTER TABLE outgoing_message_drafts ADD COLUMN authoring TEXT CHECK(authoring IN ('owner','assistant_draft'));
ALTER TABLE messages ADD COLUMN authoring TEXT CHECK(authoring IN ('owner','assistant_draft','automatic','reviewed'));
ALTER TABLE conversations ADD COLUMN review_only INTEGER NOT NULL DEFAULT 0 CHECK(review_only IN (0,1));
ALTER TABLE outgoing_message_drafts ADD COLUMN review_requested INTEGER NOT NULL DEFAULT 0 CHECK(review_requested IN (0,1));
ALTER TABLE unattended_runs ADD COLUMN paused_for_review INTEGER NOT NULL DEFAULT 0 CHECK(paused_for_review IN (0,1));
