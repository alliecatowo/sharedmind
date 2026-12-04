CREATE TABLE memory_banks (
  id TEXT PRIMARY KEY NOT NULL,
  owner_user_id TEXT NOT NULL REFERENCES agents(user_id) ON DELETE CASCADE,
  encrypted_name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  assistant_visible INTEGER NOT NULL DEFAULT 0 CHECK (assistant_visible IN (0,1)),
  board_label INTEGER NOT NULL DEFAULT 0 CHECK (board_label IN (0,1)),
  create_request_key TEXT,
  UNIQUE (owner_user_id, create_request_key),
  UNIQUE (owner_user_id, id)
);

CREATE UNIQUE INDEX memory_banks_visible_names ON memory_banks(owner_user_id, name_key) WHERE assistant_visible=1;

CREATE TABLE memory_bank_defaults (
  owner_user_id TEXT PRIMARY KEY NOT NULL,
  bank_id TEXT NOT NULL,
  FOREIGN KEY (owner_user_id, bank_id) REFERENCES memory_banks(owner_user_id, id) ON DELETE CASCADE
);

CREATE TABLE memory_bank_entries (
  owner_user_id TEXT NOT NULL,
  memory_id TEXT PRIMARY KEY NOT NULL,
  bank_id TEXT NOT NULL,
  FOREIGN KEY (owner_user_id, memory_id) REFERENCES memories(owner_user_id, id) ON DELETE CASCADE,
  FOREIGN KEY (owner_user_id, bank_id) REFERENCES memory_banks(owner_user_id, id) ON DELETE CASCADE
);
CREATE INDEX memory_bank_entries_by_bank ON memory_bank_entries(bank_id, memory_id);

-- A pin references one exact wording revision. Editing a note withdraws its pin.
CREATE TABLE memory_board_pins (
  memory_id TEXT PRIMARY KEY NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  content_revision TEXT NOT NULL,
  pinned_at INTEGER NOT NULL
);
CREATE TRIGGER memory_board_pin_edited AFTER UPDATE OF content_revision ON memories
WHEN NEW.content_revision<>OLD.content_revision
BEGIN
  DELETE FROM memory_board_pins WHERE memory_id=NEW.id;
END;
