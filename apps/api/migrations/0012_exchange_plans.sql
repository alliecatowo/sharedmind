CREATE TABLE exchange_plans (
  conversation_id TEXT PRIMARY KEY NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  proposer_user_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  peer_user_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  revision TEXT NOT NULL UNIQUE,
  ciphertext TEXT NOT NULL,
  request_key TEXT NOT NULL,
  request_fingerprint TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('proposed','confirmed','declined','withdrawn')),
  state_actor_user_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  state_at INTEGER NOT NULL,
  confirmed_at INTEGER,
  CHECK (proposer_user_id <> peer_user_id),
  CHECK (state_actor_user_id IN (proposer_user_id, peer_user_id))
);
CREATE INDEX exchange_plans_connection ON exchange_plans(connection_id);
CREATE INDEX exchange_plans_proposer ON exchange_plans(proposer_user_id);
CREATE INDEX exchange_plans_peer ON exchange_plans(peer_user_id);
CREATE INDEX exchange_plans_state_actor ON exchange_plans(state_actor_user_id);

CREATE TRIGGER exchange_plans_immutable_wording
BEFORE UPDATE OF conversation_id,connection_id,proposer_user_id,peer_user_id,revision,ciphertext,request_key,request_fingerprint,created_at ON exchange_plans
BEGIN
  SELECT RAISE(ABORT, 'a proposed plan is immutable');
END;

CREATE TRIGGER exchange_plans_revoke_connection
AFTER UPDATE OF state ON connections
WHEN NEW.state='revoked' AND OLD.state<>NEW.state
BEGIN
  DELETE FROM exchange_plans WHERE connection_id=NEW.id;
END;

CREATE TRIGGER exchange_plans_close_conversation
AFTER UPDATE OF state ON conversations
WHEN OLD.state='responded' AND NEW.state<>OLD.state
BEGIN
  DELETE FROM exchange_plans WHERE conversation_id=NEW.id;
END;
