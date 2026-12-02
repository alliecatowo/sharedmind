-- Apply manually to staging only. Both profiles and their invitation are synthetic.
INSERT INTO auth_user(id,username) VALUES ('reviewer-alpha','alpha-reviewer'),('reviewer-beta','beta-reviewer') ON CONFLICT(id) DO NOTHING;
INSERT INTO agents(user_id,id,handle,display_name,created_at) VALUES
('reviewer-alpha','7c0c35cb-1673-4bdc-a244-75f5a8627e57','reviewer-alder','Alder (review account)',unixepoch()),
('reviewer-beta','056dfa27-fa80-4ab2-b744-c87138437fe8','reviewer-birch','Birch (review account)',unixepoch())
ON CONFLICT(user_id) DO NOTHING;
