CREATE TABLE auth_chatgpt_identity (
  issuer TEXT NOT NULL,
  client_id TEXT NOT NULL,
  subject_hash TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  PRIMARY KEY (issuer, client_id, subject_hash),
  UNIQUE (issuer, client_id, user_id)
);
CREATE INDEX auth_chatgpt_identity_owner ON auth_chatgpt_identity(user_id);

CREATE TABLE auth_chatgpt_flow (
  browser_hash TEXT PRIMARY KEY,
  state_hash TEXT NOT NULL,
  issuer TEXT NOT NULL,
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  verifier TEXT NOT NULL,
  nonce TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('login','register','link')),
  username TEXT,
  next_path TEXT,
  session_id TEXT REFERENCES auth_session(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX auth_chatgpt_flow_expiration ON auth_chatgpt_flow(expires_at);
CREATE INDEX auth_chatgpt_flow_session ON auth_chatgpt_flow(session_id);

CREATE TABLE auth_chatgpt_session (
  session_id TEXT PRIMARY KEY REFERENCES auth_session(id) ON DELETE CASCADE,
  issuer TEXT NOT NULL,
  client_id TEXT NOT NULL,
  subject_hash TEXT NOT NULL,
  sid_hash TEXT,
  FOREIGN KEY (issuer, client_id, subject_hash)
    REFERENCES auth_chatgpt_identity(issuer, client_id, subject_hash) ON DELETE CASCADE
);
CREATE INDEX auth_chatgpt_session_identity ON auth_chatgpt_session(issuer, client_id, subject_hash);
