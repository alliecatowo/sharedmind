-- Keep the original destination even after an entry is withdrawn. Recipients
-- learn the opaque ID only when they become project members. Existing invites
-- and older issuers leave this column NULL and open the project itself.
ALTER TABLE project_invite_links ADD COLUMN entry_id TEXT;
