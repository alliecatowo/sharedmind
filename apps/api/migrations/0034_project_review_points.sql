-- Review is personal across this account's authorized clients. It does not
-- edit the project, notify collaborators, or record who read an individual entry.
CREATE TABLE project_review_points (
  project_id TEXT NOT NULL REFERENCES shared_projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  member_id TEXT REFERENCES project_members(id) ON DELETE CASCADE,
  reviewed_through INTEGER NOT NULL CHECK(reviewed_through>=1),
  PRIMARY KEY(project_id,user_id)
);
CREATE INDEX project_review_points_member ON project_review_points(member_id) WHERE member_id IS NOT NULL;
CREATE INDEX project_review_points_user ON project_review_points(user_id);
CREATE TRIGGER withdraw_changed_project_review_membership AFTER UPDATE OF state,project_id,user_id,connection_id ON project_members
WHEN NEW.state<>'active' OR NEW.project_id<>OLD.project_id OR NEW.user_id<>OLD.user_id OR NEW.connection_id IS NOT OLD.connection_id BEGIN
  DELETE FROM project_review_points WHERE member_id=OLD.id;
END;
CREATE TRIGGER withdraw_erased_project_review_points AFTER UPDATE OF title_ciphertext ON shared_projects
WHEN NEW.title_ciphertext IS NULL BEGIN
  DELETE FROM project_review_points WHERE project_id=NEW.id;
END;
