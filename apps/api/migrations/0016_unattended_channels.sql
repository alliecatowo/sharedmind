CREATE TABLE unattended_settings (
  connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  revision TEXT NOT NULL,
  max_turns INTEGER NOT NULL CHECK(max_turns IN (4,8,12)),
  expires_at INTEGER NOT NULL,
  PRIMARY KEY(connection_id, owner_id)
);

CREATE TABLE unattended_runs (
  id TEXT PRIMARY KEY NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  revision_a TEXT NOT NULL,
  revision_b TEXT NOT NULL,
  max_turns INTEGER NOT NULL CHECK(max_turns IN (4,8,12)),
  expires_at INTEGER NOT NULL
);

CREATE TABLE unattended_steps (
  run_id TEXT NOT NULL REFERENCES unattended_runs(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL CHECK(seq BETWEEN 0 AND 12),
  message_id TEXT UNIQUE NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  finished INTEGER NOT NULL CHECK(finished IN (0,1)),
  PRIMARY KEY(run_id, seq)
);
