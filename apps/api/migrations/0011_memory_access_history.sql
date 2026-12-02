CREATE TABLE memory_read_receipts (
  sequence INTEGER PRIMARY KEY,
  id TEXT UNIQUE NOT NULL,
  memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  reader_user_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  scope TEXT NOT NULL CHECK (scope IN ('owner_assistant', 'connection', 'exchange')),
  channel TEXT NOT NULL CHECK (channel IN ('assistant', 'website')),
  connection_id TEXT REFERENCES connections(id) ON DELETE SET NULL,
  conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  returned_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  CHECK (scope != 'owner_assistant' OR (channel = 'assistant' AND connection_id IS NULL)),
  CHECK (scope = 'exchange' OR conversation_id IS NULL)
);
CREATE INDEX memory_read_receipts_recent ON memory_read_receipts(memory_id, sequence DESC);
CREATE INDEX memory_read_receipts_expiry ON memory_read_receipts(returned_at_ms);
CREATE INDEX memory_read_receipts_reader ON memory_read_receipts(reader_user_id);
CREATE INDEX memory_read_receipts_connection ON memory_read_receipts(connection_id);
CREATE INDEX memory_read_receipts_conversation ON memory_read_receipts(conversation_id);

-- Keep the latest 100 returns per live note, including concurrent reads.
CREATE TRIGGER memory_read_receipts_bound
AFTER INSERT ON memory_read_receipts
BEGIN
  DELETE FROM memory_read_receipts
    WHERE memory_id = NEW.memory_id AND sequence IN (
      SELECT sequence FROM memory_read_receipts
        WHERE memory_id = NEW.memory_id ORDER BY sequence DESC LIMIT -1 OFFSET 100
    );
END;
