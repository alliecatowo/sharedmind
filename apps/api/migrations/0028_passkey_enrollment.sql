-- Only a new sign-in ceremony can authorize enrollment. Existing sessions keep
-- their ordinary access and can reauthenticate to add a credential.
ALTER TABLE auth_session ADD COLUMN enrollment_verified_at INTEGER;
ALTER TABLE auth_session ADD COLUMN enrollment_challenge TEXT;
