CREATE TABLE support_ticket(
  id TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  user_id TEXT REFERENCES auth_user(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE INDEX support_ticket_expiry ON support_ticket(created_at);
