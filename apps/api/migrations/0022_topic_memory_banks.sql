CREATE TABLE topic_memory_banks (
  owner_user_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  topic_id TEXT NOT NULL REFERENCES message_topics(id) ON DELETE CASCADE,
  bank_id TEXT NOT NULL,
  PRIMARY KEY(owner_user_id, topic_id),
  FOREIGN KEY(owner_user_id, bank_id) REFERENCES memory_banks(owner_user_id,id) ON DELETE CASCADE
);
