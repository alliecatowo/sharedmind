CREATE TABLE shared_projects (
  id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  create_key TEXT NOT NULL,
  create_fingerprint TEXT NOT NULL,
  title_ciphertext TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE(owner_id,create_key)
);

CREATE TABLE project_members (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES shared_projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('viewer','editor')),
  state TEXT NOT NULL CHECK(state IN ('invited','active')),
  UNIQUE(project_id,user_id)
);
CREATE INDEX project_members_user ON project_members(user_id, state);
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

CREATE TABLE project_entries (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES shared_projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('brief','decision','task','note')),
  ciphertext TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  project_revision INTEGER NOT NULL,
  author_id TEXT REFERENCES agents(user_id) ON DELETE SET NULL,
  updated_by TEXT REFERENCES agents(user_id) ON DELETE SET NULL,
  authoring_channel TEXT NOT NULL CHECK(authoring_channel IN ('website','assistant')),
  updated_via TEXT NOT NULL CHECK(updated_via IN ('website','assistant')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX project_entries_revision ON project_entries(project_id,project_revision DESC);
CREATE INDEX project_entries_author ON project_entries(author_id);
CREATE INDEX project_entries_editor ON project_entries(updated_by);

-- Keep retry receipts separate from live content. Removing an entry or declining
-- an invitation must never make a delayed request recreate it.
CREATE TABLE project_operations (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES shared_projects(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  request_key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  target_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  UNIQUE(project_id,actor_id,request_key)
);
CREATE INDEX project_operations_actor ON project_operations(actor_id);
CREATE TRIGGER project_entries_added AFTER INSERT ON project_entries BEGIN
  UPDATE shared_projects SET revision=NEW.project_revision,updated_at=unixepoch() WHERE id=NEW.project_id;
END;
CREATE TRIGGER project_entries_edited AFTER UPDATE OF version ON project_entries BEGIN
  UPDATE shared_projects SET revision=NEW.project_revision,updated_at=unixepoch() WHERE id=NEW.project_id;
END;
CREATE TRIGGER project_entries_withdrawn AFTER DELETE ON project_entries BEGIN
  UPDATE shared_projects SET revision=revision+1,updated_at=unixepoch() WHERE id=OLD.project_id;
END;
