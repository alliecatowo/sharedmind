-- The cached vector belongs to one exact source wording. Source deletion and
-- retention cleanup also remove its vector because it lives on the same row.
ALTER TABLE memories ADD COLUMN search_vector TEXT;
ALTER TABLE project_entries ADD COLUMN search_vector TEXT;

CREATE TRIGGER forget_changed_memory_vector AFTER UPDATE OF content_revision, assistant_access ON memories
WHEN NEW.search_vector IS NOT NULL AND
  (NEW.content_revision <> OLD.content_revision OR NEW.assistant_access = 0)
BEGIN
  UPDATE memories SET search_vector=NULL WHERE id=NEW.id;
END;

CREATE TRIGGER forget_changed_project_vector AFTER UPDATE OF version ON project_entries
WHEN NEW.search_vector IS NOT NULL AND NEW.version <> OLD.version
BEGIN
  UPDATE project_entries SET search_vector=NULL WHERE id=NEW.id;
END;
