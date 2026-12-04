CREATE TABLE project_readers (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES shared_projects(id) ON DELETE CASCADE,
  sponsor_user_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  client TEXT NOT NULL CHECK(client IN ('codex', 'claude-code', 'other')),
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  last_read_at INTEGER,
  last_read_revision INTEGER
);
CREATE INDEX project_readers_by_sponsor ON project_readers(project_id,sponsor_user_id,expires_at);

CREATE TRIGGER withdraw_member_project_readers AFTER DELETE ON project_members
BEGIN
  DELETE FROM project_readers WHERE project_id=OLD.project_id AND sponsor_user_id=OLD.user_id;
END;
CREATE TRIGGER withdraw_deleted_project_readers AFTER UPDATE OF title_ciphertext ON shared_projects
WHEN NEW.title_ciphertext IS NULL
BEGIN
  DELETE FROM project_readers WHERE project_id=NEW.id;
END;
CREATE TRIGGER withdraw_disconnected_project_readers AFTER UPDATE OF state ON connections
WHEN NEW.state <> 'active'
BEGIN
  DELETE FROM project_readers WHERE EXISTS (
    SELECT 1 FROM project_members m WHERE m.connection_id=NEW.id
    AND m.project_id=project_readers.project_id AND m.user_id=project_readers.sponsor_user_id
  );
END;
