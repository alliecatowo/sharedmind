-- An editor who later regains write access must review the entry again.
-- Keep the membership ID stable for existing readers and project subscriptions.
ALTER TABLE project_members ADD COLUMN write_generation INTEGER NOT NULL DEFAULT 1;
CREATE TRIGGER retire_project_edit_reviews AFTER UPDATE OF role ON project_members
WHEN OLD.role='editor' AND NEW.role='viewer' BEGIN
  UPDATE project_members SET write_generation=write_generation+1 WHERE id=NEW.id;
END;
