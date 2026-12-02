CREATE TABLE oauth_token_ledger (
  token_hash TEXT PRIMARY KEY NOT NULL CHECK(length(token_hash) = 64),
  user_id TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  generation TEXT NOT NULL,
  provider_grant_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('access', 'refresh')),
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX oauth_token_ledger_expiration ON oauth_token_ledger(expires_at);
CREATE INDEX oauth_token_ledger_user_grant ON oauth_token_ledger(user_id, generation, provider_grant_id);
