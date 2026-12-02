-- The reserved subject IDs are the directory-review cohort. A normal account
-- can never enroll in it. Keep this list in sync with directory-review.ts.
CREATE TABLE directory_review_accounts (
  user_id TEXT PRIMARY KEY REFERENCES auth_user(id) ON DELETE CASCADE
    CHECK(user_id IN ('directory-review-synthetic-alpha','directory-review-synthetic-beta'))
);

CREATE TRIGGER directory_review_connections_insert BEFORE INSERT ON connections
WHEN (NEW.user_a_id IN ('directory-review-synthetic-alpha','directory-review-synthetic-beta'))
  <> (NEW.user_b_id IN ('directory-review-synthetic-alpha','directory-review-synthetic-beta'))
BEGIN
  SELECT RAISE(ABORT, 'account cohort mismatch');
END;

CREATE TRIGGER connection_participants_immutable BEFORE UPDATE OF user_a_id,user_b_id ON connections
WHEN NEW.user_a_id IS NOT OLD.user_a_id OR NEW.user_b_id IS NOT OLD.user_b_id
BEGIN
  SELECT RAISE(ABORT, 'connection participants are immutable');
END;

CREATE TRIGGER directory_review_invitations_insert BEFORE INSERT ON invitations
WHEN NEW.accepted_by_user_id IS NOT NULL
  AND (NEW.issuer_user_id IN ('directory-review-synthetic-alpha','directory-review-synthetic-beta'))
  <> (NEW.accepted_by_user_id IN ('directory-review-synthetic-alpha','directory-review-synthetic-beta'))
BEGIN
  SELECT RAISE(ABORT, 'account cohort mismatch');
END;

CREATE TRIGGER directory_review_invitations_change BEFORE UPDATE OF issuer_user_id,accepted_by_user_id ON invitations
WHEN NEW.issuer_user_id IS NOT OLD.issuer_user_id
  OR (OLD.accepted_by_user_id IS NOT NULL AND NEW.accepted_by_user_id IS NOT OLD.accepted_by_user_id)
  OR (NEW.accepted_by_user_id IS NOT NULL
      AND (NEW.issuer_user_id IN ('directory-review-synthetic-alpha','directory-review-synthetic-beta'))
      <> (NEW.accepted_by_user_id IN ('directory-review-synthetic-alpha','directory-review-synthetic-beta')))
BEGIN
  SELECT RAISE(ABORT, 'account cohort mismatch');
END;

CREATE TRIGGER directory_review_passkey_insert BEFORE INSERT ON auth_passkey
WHEN NEW.user_id IN ('directory-review-synthetic-alpha','directory-review-synthetic-beta')
BEGIN
  SELECT RAISE(ABORT, 'directory reviewer sign-in is separate');
END;

CREATE TRIGGER directory_review_passkey_change BEFORE UPDATE OF user_id ON auth_passkey
WHEN NEW.user_id IN ('directory-review-synthetic-alpha','directory-review-synthetic-beta')
BEGIN
  SELECT RAISE(ABORT, 'directory reviewer sign-in is separate');
END;

CREATE TRIGGER directory_review_identity_insert BEFORE INSERT ON auth_chatgpt_identity
WHEN NEW.user_id IN ('directory-review-synthetic-alpha','directory-review-synthetic-beta')
BEGIN
  SELECT RAISE(ABORT, 'directory reviewer sign-in is separate');
END;

CREATE TRIGGER directory_review_identity_change BEFORE UPDATE OF user_id ON auth_chatgpt_identity
WHEN NEW.user_id IN ('directory-review-synthetic-alpha','directory-review-synthetic-beta')
BEGIN
  SELECT RAISE(ABORT, 'directory reviewer sign-in is separate');
END;
