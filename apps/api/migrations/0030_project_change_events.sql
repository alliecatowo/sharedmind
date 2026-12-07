-- Keep message subscription IDs, key rotations, queued retries and attempt
-- history intact while extending the checked event types and payload columns.
CREATE TABLE event_subscriptions_v2 (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  grant_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK(event_type IN ('message.received','response.received','project.changed')),
  connection_id TEXT REFERENCES connections(id) ON DELETE CASCADE,
  callback_url TEXT NOT NULL,
  secret TEXT NOT NULL,
  secret_hash TEXT NOT NULL,
  previous_secret TEXT,
  rotate_until INTEGER,
  active_since INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  project_id TEXT REFERENCES shared_projects(id) ON DELETE CASCADE,
  project_member_id TEXT REFERENCES project_members(id) ON DELETE CASCADE,
  CHECK (
    (event_type='project.changed' AND project_id IS NOT NULL AND connection_id IS NULL)
    OR (event_type<>'project.changed' AND project_id IS NULL AND project_member_id IS NULL)
  )
);
INSERT INTO event_subscriptions_v2
    (id,user_id,grant_id,event_type,connection_id,callback_url,secret,secret_hash,previous_secret,rotate_until,active_since,expires_at)
  SELECT id,user_id,grant_id,event_type,connection_id,callback_url,secret,secret_hash,previous_secret,rotate_until,active_since,expires_at
    FROM event_subscriptions;
DROP TABLE event_subscriptions;
ALTER TABLE event_subscriptions_v2 RENAME TO event_subscriptions;
CREATE INDEX event_subscriptions_receiver ON event_subscriptions(user_id,event_type,expires_at);
CREATE INDEX event_subscriptions_expiration ON event_subscriptions(expires_at);
CREATE INDEX event_subscriptions_project ON event_subscriptions(project_id,user_id,grant_id,expires_at) WHERE event_type='project.changed';
CREATE INDEX event_subscriptions_membership ON event_subscriptions(project_member_id) WHERE project_member_id IS NOT NULL;

CREATE TABLE outbox_events_v2 (
  id TEXT PRIMARY KEY NOT NULL,
  event_type TEXT NOT NULL CHECK(event_type IN ('message.received','response.received','project.changed')),
  recipient_user_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE,
  message_id TEXT REFERENCES messages(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  created_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  queued_at INTEGER,
  expanded_at INTEGER,
  settled_at INTEGER,
  webhook_acknowledged_at INTEGER,
  next_enqueue_at INTEGER NOT NULL DEFAULT 0,
  project_id TEXT,
  project_revision INTEGER,
  project_subscription_id TEXT REFERENCES event_subscriptions(id) ON DELETE CASCADE,
  FOREIGN KEY (project_id,project_revision) REFERENCES project_entry_activity(project_id,revision) ON DELETE CASCADE,
  UNIQUE(event_type,message_id),
  UNIQUE(project_subscription_id,project_revision),
  CHECK (
    (event_type='project.changed' AND conversation_id IS NULL AND message_id IS NULL
      AND project_id IS NOT NULL AND project_revision IS NOT NULL AND project_subscription_id IS NOT NULL)
    OR (event_type<>'project.changed' AND conversation_id IS NOT NULL AND message_id IS NOT NULL
      AND project_id IS NULL AND project_revision IS NULL AND project_subscription_id IS NULL)
  )
);
INSERT INTO outbox_events_v2
    (id,event_type,recipient_user_id,conversation_id,message_id,created_at,created_at_ms,queued_at,
     expanded_at,settled_at,webhook_acknowledged_at,next_enqueue_at)
  SELECT id,event_type,recipient_user_id,conversation_id,message_id,created_at,created_at_ms,queued_at,
    expanded_at,settled_at,webhook_acknowledged_at,next_enqueue_at FROM outbox_events;
-- D1 enforces foreign keys during migrations. Dropping the original parent
-- cascades to the two delivery tables. Copy both before restoring the parent.
CREATE TABLE migration_0030_deliveries AS SELECT * FROM event_deliveries;
CREATE TABLE migration_0030_attempts AS SELECT * FROM event_delivery_attempts;
DROP TABLE outbox_events;
ALTER TABLE outbox_events_v2 RENAME TO outbox_events;
CREATE INDEX outbox_events_recipient ON outbox_events(recipient_user_id,created_at DESC);
CREATE INDEX outbox_recovery ON outbox_events(next_enqueue_at,created_at) WHERE settled_at IS NULL;
CREATE INDEX outbox_project_age ON outbox_events(created_at) WHERE event_type='project.changed';
CREATE INDEX outbox_project_activity ON outbox_events(project_id,project_revision) WHERE project_id IS NOT NULL;
INSERT INTO event_deliveries SELECT * FROM migration_0030_deliveries;
INSERT INTO event_delivery_attempts SELECT * FROM migration_0030_attempts;
DROP TABLE migration_0030_deliveries;
DROP TABLE migration_0030_attempts;

CREATE VIEW project_event_audience(project_id,user_id,member_id) AS
  SELECT id,owner_id,NULL FROM shared_projects WHERE title_ciphertext IS NOT NULL
  UNION ALL
  SELECT p.id,m.user_id,m.id FROM shared_projects p JOIN project_members m ON m.project_id=p.id
    LEFT JOIN connections c ON c.id=m.connection_id
    WHERE p.title_ciphertext IS NOT NULL AND m.state='active' AND m.user_id<>p.owner_id
      AND (m.connection_id IS NULL OR (c.state='active' AND
        ((c.user_a_id=p.owner_id AND c.user_b_id=m.user_id) OR
         (c.user_b_id=p.owner_id AND c.user_a_id=m.user_id))));

-- A write produces an outbox row only for subscriptions already eligible at
-- commit. A later join/subscription cannot pick up older edits. Missing grant
-- snapshots are possible for legacy KV grants; dispatch checks grantIsLive.
CREATE TRIGGER enqueue_project_activity AFTER INSERT ON project_entry_activity
WHEN NEW.actor_id IS NOT NULL BEGIN
  INSERT INTO outbox_events(id,event_type,recipient_user_id,created_at,project_id,project_revision,project_subscription_id)
    SELECT lower(hex(randomblob(16))),'project.changed',s.user_id,unixepoch(),NEW.project_id,NEW.revision,s.id
    FROM event_subscriptions s JOIN project_event_audience a ON a.project_id=s.project_id
      AND a.user_id=s.user_id AND a.member_id IS s.project_member_id
    JOIN oauth_binding b ON b.user_id=s.user_id AND b.generation=s.grant_id AND b.expires_at>unixepoch()
    WHERE s.event_type='project.changed' AND s.project_id=NEW.project_id AND s.user_id<>NEW.actor_id
      AND s.active_since<=CAST(unixepoch('subsec')*1000 AS INTEGER)
      AND s.expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)
      AND NOT EXISTS(SELECT 1 FROM oauth_grant_state g WHERE g.user_id=s.user_id AND g.generation=s.grant_id
        AND (g.ciphertext IS NULL OR g.expires_at<=unixepoch()));
END;

CREATE TRIGGER withdraw_changed_project_subscription AFTER UPDATE OF grant_id,active_since,project_id,project_member_id ON event_subscriptions
WHEN OLD.event_type='project.changed' AND (NEW.grant_id<>OLD.grant_id OR NEW.active_since<>OLD.active_since
  OR NEW.project_id IS NOT OLD.project_id OR NEW.project_member_id IS NOT OLD.project_member_id) BEGIN
  DELETE FROM outbox_events WHERE project_subscription_id=OLD.id;
END;
CREATE TRIGGER withdraw_changed_project_event_membership AFTER UPDATE OF state,project_id,user_id,connection_id ON project_members
WHEN NEW.state<>'active' OR NEW.project_id<>OLD.project_id OR NEW.user_id<>OLD.user_id OR NEW.connection_id IS NOT OLD.connection_id BEGIN
  DELETE FROM event_subscriptions WHERE project_member_id=OLD.id;
END;
CREATE TRIGGER withdraw_erased_project_events AFTER UPDATE OF title_ciphertext ON shared_projects
WHEN NEW.title_ciphertext IS NULL BEGIN
  DELETE FROM event_subscriptions WHERE project_id=NEW.id;
END;
CREATE TRIGGER withdraw_deleted_project_event_binding AFTER DELETE ON oauth_binding BEGIN
  DELETE FROM event_subscriptions WHERE user_id=OLD.user_id AND grant_id=OLD.generation AND event_type='project.changed';
END;
CREATE TRIGGER withdraw_changed_project_event_binding AFTER UPDATE OF generation ON oauth_binding
WHEN NEW.generation<>OLD.generation BEGIN
  DELETE FROM event_subscriptions WHERE user_id=OLD.user_id AND grant_id=OLD.generation AND event_type='project.changed';
END;
