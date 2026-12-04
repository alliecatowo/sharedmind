-- Preserve each existing membership's identity, connection and state. SQLite
-- requires a table rebuild to make the connection FK optional. Copy before
-- attaching triggers so migrations do not change revisions or reader keys.
CREATE TABLE project_members_v2 (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES shared_projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  connection_id TEXT REFERENCES connections(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('viewer','editor')),
  state TEXT NOT NULL CHECK(state IN ('invited','active')),
  CHECK(connection_id IS NOT NULL OR state='active'),
  UNIQUE(project_id,user_id)
);
INSERT INTO project_members_v2(id,project_id,user_id,connection_id,role,state)
  SELECT id,project_id,user_id,connection_id,role,state FROM project_members;
DROP TRIGGER project_revoke_membership;
DROP TRIGGER withdraw_disconnected_project_readers;
DROP TABLE project_members;
ALTER TABLE project_members_v2 RENAME TO project_members;
CREATE INDEX project_members_user ON project_members(user_id,state);
CREATE INDEX project_members_connection ON project_members(connection_id);
CREATE TRIGGER project_revoke_membership AFTER UPDATE OF state ON connections
WHEN NEW.state='revoked' BEGIN
  DELETE FROM project_members WHERE connection_id=NEW.id;
END;
CREATE TRIGGER project_members_added AFTER INSERT ON project_members BEGIN
  UPDATE shared_projects SET revision=revision+1,updated_at=unixepoch() WHERE id=NEW.project_id;
END;
CREATE TRIGGER project_members_changed AFTER UPDATE OF state,role ON project_members
WHEN OLD.state<>NEW.state OR OLD.role<>NEW.role BEGIN
  UPDATE shared_projects SET revision=revision+1,updated_at=unixepoch() WHERE id=NEW.project_id;
END;
CREATE TRIGGER project_members_removed AFTER DELETE ON project_members BEGIN
  UPDATE shared_projects SET revision=revision+1,updated_at=unixepoch() WHERE id=OLD.project_id;
END;
CREATE TRIGGER withdraw_member_project_readers AFTER DELETE ON project_members BEGIN
  DELETE FROM project_readers WHERE project_id=OLD.project_id AND sponsor_user_id=OLD.user_id;
END;

CREATE TRIGGER withdraw_disconnected_project_readers AFTER UPDATE OF state ON connections
WHEN NEW.state <> 'active'
BEGIN
  DELETE FROM project_readers WHERE EXISTS (
    SELECT 1 FROM project_members m WHERE m.connection_id=NEW.id
    AND m.project_id=project_readers.project_id AND m.user_id=project_readers.sponsor_user_id
  );
END;

CREATE TABLE project_invite_links (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES shared_projects(id) ON DELETE CASCADE,
  request_key TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK(role IN ('viewer','editor')),
  expires_at INTEGER NOT NULL,
  closed_at INTEGER,
  UNIQUE(project_id,request_key)
);
CREATE INDEX project_invite_links_active ON project_invite_links(project_id,expires_at) WHERE closed_at IS NULL;
CREATE TRIGGER withdraw_deleted_project_invites AFTER UPDATE OF title_ciphertext ON shared_projects
WHEN NEW.title_ciphertext IS NULL BEGIN
  DELETE FROM project_invite_links WHERE project_id=NEW.id;
END;
