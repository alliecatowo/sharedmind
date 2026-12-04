-- The newest audit row for this owner's connection is a private review revision.
CREATE INDEX broker_audit_owner_entity ON broker_audit(actor_user_id, entity_id);
