ALTER TABLE invitations ADD COLUMN revoked_at INTEGER;
ALTER TABLE invitations ADD COLUMN request_hash TEXT;
CREATE UNIQUE INDEX invitations_request ON invitations(issuer_user_id, request_hash) WHERE request_hash IS NOT NULL;
