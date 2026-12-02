ALTER TABLE outbox_events ADD COLUMN expanded_at INTEGER;
ALTER TABLE outbox_events ADD COLUMN settled_at INTEGER;
ALTER TABLE outbox_events ADD COLUMN webhook_acknowledged_at INTEGER;
ALTER TABLE outbox_events ADD COLUMN next_enqueue_at INTEGER NOT NULL DEFAULT 0;
CREATE INDEX outbox_recovery ON outbox_events(next_enqueue_at, created_at) WHERE settled_at IS NULL;

CREATE TABLE event_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  grant_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK(event_type IN ('message.received','response.received')),
  connection_id TEXT REFERENCES connections(id) ON DELETE CASCADE,
  callback_url TEXT NOT NULL,
  secret TEXT NOT NULL,
  secret_hash TEXT NOT NULL,
  previous_secret TEXT,
  rotate_until INTEGER,
  active_since INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX event_subscriptions_receiver ON event_subscriptions(user_id, event_type, expires_at);
CREATE INDEX event_subscriptions_expiration ON event_subscriptions(expires_at);

CREATE TABLE event_callback_verifications (
  user_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  url_hash TEXT NOT NULL,
  secret_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (user_id,url_hash,secret_hash)
);
CREATE INDEX event_verifications_expiration ON event_callback_verifications(expires_at);

CREATE TABLE event_verification_attempts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  host_hash TEXT NOT NULL,
  attempted_at INTEGER NOT NULL
);
CREATE INDEX event_verification_attempts_host ON event_verification_attempts(host_hash, attempted_at);
CREATE INDEX event_verification_attempts_user ON event_verification_attempts(user_id, attempted_at);
CREATE INDEX event_verification_attempts_age ON event_verification_attempts(attempted_at);

CREATE TABLE event_deliveries (
  event_id TEXT NOT NULL REFERENCES outbox_events(id) ON DELETE CASCADE,
  subscription_id TEXT NOT NULL REFERENCES event_subscriptions(id) ON DELETE CASCADE,
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','acknowledged','failed','cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  due_at INTEGER NOT NULL,
  lease_until INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT,
  acknowledged_at INTEGER,
  PRIMARY KEY (event_id,subscription_id)
);
CREATE INDEX event_deliveries_recovery ON event_deliveries(state, due_at, lease_until);
CREATE INDEX event_deliveries_subscription ON event_deliveries(subscription_id, state);

CREATE TABLE event_delivery_attempts (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  subscription_id TEXT NOT NULL,
  attempted_at INTEGER NOT NULL,
  finished_at INTEGER,
  result TEXT,
  http_status INTEGER,
  FOREIGN KEY (event_id,subscription_id) REFERENCES event_deliveries(event_id,subscription_id) ON DELETE CASCADE
);
CREATE INDEX event_delivery_attempts_delivery ON event_delivery_attempts(event_id, subscription_id, attempted_at);
