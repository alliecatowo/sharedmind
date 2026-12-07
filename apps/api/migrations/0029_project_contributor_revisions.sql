-- Profile wording is part of project handoffs and citations, including records
-- left by former members. A profile change must invalidate an in-flight read
-- or pagination cursor just as an edit to the entry would.
CREATE INDEX project_entry_activity_actor ON project_entry_activity(actor_id,project_id);
CREATE VIEW project_profile_references(project_id,user_id) AS
  SELECT id,owner_id FROM shared_projects
  UNION ALL SELECT project_id,user_id FROM project_members
  UNION ALL SELECT project_id,author_id FROM project_entries
  UNION ALL SELECT project_id,updated_by FROM project_entries
  UNION ALL SELECT project_id,actor_id FROM project_entry_activity;

CREATE TRIGGER project_profile_changed AFTER UPDATE OF handle,display_name ON agents
WHEN NEW.handle<>OLD.handle OR NEW.display_name<>OLD.display_name BEGIN
  UPDATE shared_projects SET revision=revision+1,updated_at=unixepoch()
    WHERE title_ciphertext IS NOT NULL AND id IN (
      SELECT project_id FROM project_profile_references WHERE user_id=OLD.user_id);
END;

-- Collect references before foreign-key actions erase contributor identities.
CREATE TRIGGER project_profile_erased BEFORE DELETE ON agents BEGIN
  UPDATE shared_projects SET revision=revision+1,updated_at=unixepoch()
    WHERE title_ciphertext IS NOT NULL AND id IN (
      SELECT project_id FROM project_profile_references WHERE user_id=OLD.user_id);
END;
