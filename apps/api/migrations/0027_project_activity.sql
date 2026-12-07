-- The old schema only retained live wording. Record the first revision at which
-- each existing project can give a complete account of later entry changes.
ALTER TABLE shared_projects ADD COLUMN activity_start_revision INTEGER NOT NULL DEFAULT 1;
UPDATE shared_projects SET activity_start_revision = revision;

CREATE TABLE project_entry_activity (
  project_id TEXT NOT NULL REFERENCES shared_projects(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  entry_id TEXT NOT NULL,
  entry_version INTEGER NOT NULL,
  kind TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('added','edited','withdrawn')),
  actor_id TEXT REFERENCES agents(user_id) ON DELETE SET NULL,
  changed_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY(project_id,revision)
);

CREATE TRIGGER record_project_entry_added AFTER INSERT ON project_entries BEGIN
  INSERT INTO project_entry_activity(project_id,revision,entry_id,entry_version,kind,action,actor_id)
    VALUES (NEW.project_id,NEW.project_revision,NEW.id,NEW.version,NEW.kind,'added',NEW.author_id);
END;

CREATE TRIGGER record_project_entry_edited AFTER UPDATE OF version ON project_entries WHEN NEW.version>OLD.version BEGIN
  INSERT INTO project_entry_activity(project_id,revision,entry_id,entry_version,kind,action,actor_id)
    VALUES (NEW.project_id,NEW.project_revision,NEW.id,NEW.version,NEW.kind,'edited',NEW.updated_by);
END;

-- The deletion receipt identifies the acting member. When the whole project
-- is being erased there is no activity to preserve.
DROP TRIGGER project_entries_withdrawn;
CREATE TRIGGER project_entries_withdrawn AFTER DELETE ON project_entries BEGIN
  UPDATE shared_projects SET revision=revision+1,updated_at=unixepoch() WHERE id=OLD.project_id;
  INSERT INTO project_entry_activity(project_id,revision,entry_id,entry_version,kind,action,actor_id)
    SELECT p.id,p.revision,OLD.id,OLD.version+1,OLD.kind,'withdrawn',
      (SELECT actor_id FROM project_operations WHERE project_id=p.id AND target_id=OLD.id AND revision=p.revision LIMIT 1)
    FROM shared_projects p WHERE p.id=OLD.project_id AND p.title_ciphertext IS NOT NULL;
END;

CREATE TRIGGER erase_project_activity AFTER UPDATE OF title_ciphertext ON shared_projects WHEN NEW.title_ciphertext IS NULL BEGIN
  DELETE FROM project_entry_activity WHERE project_id=NEW.id;
END;
