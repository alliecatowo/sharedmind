CREATE TABLE oauth_grant_state (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  provider_grant_id TEXT NOT NULL,
  generation TEXT,
  ciphertext TEXT,
  revision TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX oauth_grant_state_owner ON oauth_grant_state(user_id, generation);
CREATE INDEX oauth_grant_state_expiration ON oauth_grant_state(expires_at);
