CREATE TABLE auth_user (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  created_at INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE TABLE auth_passkey (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL
);
CREATE TABLE auth_challenge (
  id TEXT PRIMARY KEY,
  challenge TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('register','login')),
  user_id TEXT,
  username TEXT,
  expires_at INTEGER NOT NULL
);
CREATE INDEX auth_challenge_expiration ON auth_challenge(expires_at);
CREATE TABLE auth_session (
  id TEXT PRIMARY KEY,
  token_hash TEXT UNIQUE NOT NULL,
  user_id TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL DEFAULT(unixepoch()),
  expires_at INTEGER NOT NULL
);
CREATE INDEX auth_session_user ON auth_session(user_id);
CREATE INDEX auth_session_expiration ON auth_session(expires_at);
CREATE TABLE oauth_binding (
  user_id TEXT PRIMARY KEY REFERENCES auth_user(id) ON DELETE CASCADE,
  generation TEXT NOT NULL,
  authorized_at INTEGER NOT NULL DEFAULT(unixepoch()),
  expires_at INTEGER NOT NULL
);
