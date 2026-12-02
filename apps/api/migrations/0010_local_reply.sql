CREATE TABLE local_reply_grants (
  id TEXT PRIMARY KEY NOT NULL,
  conversation_id TEXT UNIQUE NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  owner_user_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES auth_session(id) ON DELETE CASCADE,
  challenge TEXT NOT NULL,
  request_state TEXT NOT NULL,
  code_hash TEXT UNIQUE,
  access_hash TEXT UNIQUE,
  expires_at INTEGER NOT NULL,
  CHECK ((code_hash IS NULL) != (access_hash IS NULL))
);
CREATE INDEX local_reply_expiration ON local_reply_grants(expires_at);
CREATE INDEX local_reply_session ON local_reply_grants(session_id);
CREATE INDEX local_reply_connection ON local_reply_grants(connection_id);

-- A settled approval keeps its origin marker even when its grant is removed.
-- In particular, a stale local proposal must never become a native proposal.
ALTER TABLE approvals ADD COLUMN local_reply_grant_id TEXT;
CREATE INDEX approvals_local_reply_pending ON approvals(local_reply_grant_id) WHERE state='pending';

CREATE TRIGGER local_reply_discard_draft
AFTER DELETE ON local_reply_grants
BEGIN
  DELETE FROM approvals WHERE local_reply_grant_id=OLD.id AND state='pending';
END;

CREATE TRIGGER local_reply_reset_after_discard
AFTER DELETE ON approvals
WHEN OLD.local_reply_grant_id IS NOT NULL AND OLD.state='pending'
BEGIN
  UPDATE conversations SET state='awaiting_response', response_operation_id=NULL,
    response_key=NULL, response_fingerprint=NULL, updated_at=unixepoch()
  WHERE id=OLD.conversation_id AND state='awaiting_approval' AND response_operation_id=OLD.id
    AND expires_at>unixepoch() AND retention_at>unixepoch();
END;

CREATE TRIGGER local_reply_revoke_connection
AFTER UPDATE OF state ON connections
WHEN NEW.state='revoked' AND NEW.state!=OLD.state
BEGIN
  DELETE FROM local_reply_grants WHERE connection_id=NEW.id;
END;
