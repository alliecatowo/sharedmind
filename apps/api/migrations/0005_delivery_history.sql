-- Delivery attempts may outlive a subscription. Their outbox parent still
-- removes them when the corresponding account or retained content is deleted.
CREATE TABLE event_deliveries_history (
  event_id TEXT NOT NULL REFERENCES outbox_events(id) ON DELETE CASCADE,
  subscription_id TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','acknowledged','failed','cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  due_at INTEGER NOT NULL,
  lease_until INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT,
  acknowledged_at INTEGER,
  PRIMARY KEY (event_id,subscription_id)
);

CREATE TABLE event_delivery_attempts_history (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  subscription_id TEXT NOT NULL,
  attempted_at INTEGER NOT NULL,
  finished_at INTEGER,
  result TEXT,
  http_status INTEGER,
  FOREIGN KEY (event_id,subscription_id) REFERENCES event_deliveries_history(event_id,subscription_id) ON DELETE CASCADE
);

INSERT INTO event_deliveries_history (event_id,subscription_id,state,attempts,due_at,lease_until,lease_token,acknowledged_at)
  SELECT event_id,subscription_id,state,attempts,due_at,lease_until,lease_token,acknowledged_at FROM event_deliveries;
INSERT INTO event_delivery_attempts_history (id,event_id,subscription_id,attempted_at,finished_at,result,http_status)
  SELECT id,event_id,subscription_id,attempted_at,finished_at,result,http_status FROM event_delivery_attempts;

DROP TABLE event_delivery_attempts;
DROP TABLE event_deliveries;
ALTER TABLE event_deliveries_history RENAME TO event_deliveries;
ALTER TABLE event_delivery_attempts_history RENAME TO event_delivery_attempts;

CREATE INDEX event_deliveries_recovery ON event_deliveries(state,due_at,lease_until);
CREATE INDEX event_deliveries_subscription ON event_deliveries(subscription_id,state);
CREATE INDEX event_delivery_attempts_delivery ON event_delivery_attempts(event_id,subscription_id,attempted_at);
CREATE INDEX event_delivery_attempts_active ON event_delivery_attempts(attempted_at) WHERE finished_at IS NULL;
