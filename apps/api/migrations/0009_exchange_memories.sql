ALTER TABLE memories ADD COLUMN content_revision TEXT NOT NULL DEFAULT '';
UPDATE memories SET content_revision = revision;

CREATE TABLE exchange_memory_attachments (
  id TEXT PRIMARY KEY NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  owner_user_id TEXT NOT NULL,
  memory_id TEXT NOT NULL,
  content_revision TEXT NOT NULL,
  request_revision TEXT NOT NULL,
  request_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER,
  UNIQUE (owner_user_id, request_key),
  FOREIGN KEY (owner_user_id, memory_id) REFERENCES memories(owner_user_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX exchange_memory_current
  ON exchange_memory_attachments(conversation_id, memory_id) WHERE revoked_at IS NULL;
CREATE INDEX exchange_memory_owner ON exchange_memory_attachments(conversation_id, owner_user_id, revoked_at);
CREATE INDEX exchange_memory_source ON exchange_memory_attachments(owner_user_id, memory_id);

CREATE TRIGGER exchange_memory_revision_changed
AFTER UPDATE OF content_revision ON memories
WHEN OLD.content_revision <> NEW.content_revision
BEGIN
  UPDATE exchange_memory_attachments SET revoked_at = unixepoch()
  WHERE owner_user_id = NEW.owner_user_id AND memory_id = NEW.id AND revoked_at IS NULL;
END;

CREATE TRIGGER exchange_memory_closed
AFTER UPDATE OF state ON conversations
WHEN NEW.state IN ('declined', 'cancelled', 'expired') AND OLD.state <> NEW.state
BEGIN
  UPDATE exchange_memory_attachments SET revoked_at = unixepoch()
  WHERE conversation_id = NEW.id AND revoked_at IS NULL;
END;

CREATE TRIGGER exchange_memory_connection_revoked
AFTER UPDATE OF state ON connections
WHEN NEW.state = 'revoked' AND OLD.state <> NEW.state
BEGIN
  UPDATE exchange_memory_attachments SET revoked_at = unixepoch()
  WHERE revoked_at IS NULL
    AND conversation_id IN (SELECT id FROM conversations WHERE connection_id = NEW.id);
END;
