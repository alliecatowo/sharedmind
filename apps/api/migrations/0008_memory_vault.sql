CREATE TABLE memories (
  id TEXT PRIMARY KEY NOT NULL,
  owner_user_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  ciphertext TEXT NOT NULL,
  revision TEXT NOT NULL,
  import_fingerprint TEXT,
  assistant_access INTEGER NOT NULL DEFAULT 0 CHECK (assistant_access IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  retention_at INTEGER NOT NULL,
  UNIQUE (owner_user_id, import_fingerprint),
  UNIQUE (owner_user_id, id)
);
CREATE INDEX memories_owner_created ON memories(owner_user_id, created_at DESC, id);
CREATE INDEX memories_retention ON memories(retention_at);

CREATE TABLE memory_shares (
  memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  PRIMARY KEY (memory_id, connection_id)
);
CREATE INDEX memory_shares_connection ON memory_shares(connection_id, memory_id);

CREATE TABLE memory_save_requests (
  owner_user_id TEXT NOT NULL,
  request_key TEXT NOT NULL,
  request_fingerprint TEXT NOT NULL,
  memory_id TEXT NOT NULL,
  PRIMARY KEY (owner_user_id, request_key),
  FOREIGN KEY (owner_user_id, memory_id) REFERENCES memories(owner_user_id, id) ON DELETE CASCADE
);
CREATE INDEX memory_save_requests_memory ON memory_save_requests(owner_user_id, memory_id);

CREATE TRIGGER memory_shares_revoke_connection
AFTER UPDATE OF state ON connections
WHEN NEW.state = 'revoked' AND OLD.state != NEW.state
BEGIN
  DELETE FROM memory_shares WHERE connection_id = NEW.id;
END;

CREATE TRIGGER memories_shorten_retention
AFTER UPDATE OF retention_days ON agents
WHEN NEW.retention_days < OLD.retention_days
BEGIN
  UPDATE memories SET retention_at = MIN(retention_at, created_at + NEW.retention_days * 86400)
  WHERE owner_user_id = NEW.user_id;
END;
