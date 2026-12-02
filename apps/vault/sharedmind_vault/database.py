"""Encrypted, local SQLite store for immutable export snapshots and derived indexes."""

import errno
import io
import json
import os
import tempfile
from contextlib import closing, contextmanager
from hashlib import sha256
from pathlib import Path

from sqlcipher3 import dbapi2 as sql

BLOCK = 1024 * 1024
APPLICATION_ID = 0x534D5641
SCHEMA_VERSION = 5

_REVIEW_HISTORY = """
CREATE TABLE review_history (
    candidate TEXT NOT NULL REFERENCES proposals ON DELETE CASCADE,
    revision INTEGER NOT NULL CHECK(revision>=1),
    event TEXT NOT NULL, decision TEXT NOT NULL,
    title TEXT, wording TEXT, related TEXT REFERENCES proposals ON DELETE SET NULL,
    effective_on TEXT, recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY(candidate,revision)
) WITHOUT ROWID;
"""
_SNAPSHOTS = """
CREATE TABLE snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT, account TEXT NOT NULL, provider TEXT NOT NULL DEFAULT 'chatgpt', digest TEXT NOT NULL, filename TEXT NOT NULL,
  byte_size INTEGER NOT NULL DEFAULT 0, imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  report TEXT NOT NULL DEFAULT '{}', UNIQUE(account,provider,digest,filename)
);
"""
_VERSIONS = """
CREATE TABLE versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, account TEXT NOT NULL, provider TEXT NOT NULL DEFAULT 'chatgpt', conversation TEXT NOT NULL, digest TEXT NOT NULL,
  title TEXT NOT NULL, updated_at TEXT, current_node TEXT,
  UNIQUE(account,provider,conversation,digest)
);
"""
_LATEST = """
CREATE VIEW latest_versions AS
SELECT account,provider,conversation,version FROM (
 SELECT v.account,v.provider,v.conversation,a.version,row_number() OVER (
  PARTITION BY v.account,v.provider,v.conversation ORDER BY a.snapshot DESC,a.member DESC,a.ordinal DESC
 ) AS recency FROM appearances a JOIN versions v ON v.id=a.version
) WHERE recency=1;
"""
_COMPILER_PASS_SCHEMA = """
CREATE TABLE IF NOT EXISTS compiler_passes (
  id TEXT PRIMARY KEY, account TEXT NOT NULL, plan_sha256 TEXT NOT NULL,
  method TEXT NOT NULL, scope TEXT NOT NULL CHECK(scope IN ('selected','account')),
  state TEXT NOT NULL DEFAULT 'ready' CHECK(state IN ('ready','complete','cancelled')),
  revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0),
  planned INTEGER NOT NULL CHECK(planned BETWEEN 1 AND 120),
  conversations INTEGER NOT NULL CHECK(conversations BETWEEN 1 AND 20),
  failures INTEGER NOT NULL DEFAULT 0 CHECK(failures>=0),
  last_issue TEXT, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS compiler_one_active_pass ON compiler_passes(account) WHERE state='ready';
CREATE INDEX IF NOT EXISTS compiler_passes_by_account ON compiler_passes(account,updated_at,id);
CREATE TABLE IF NOT EXISTS compiler_pass_turns (
  pass TEXT NOT NULL REFERENCES compiler_passes ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 119),
  node INTEGER REFERENCES nodes ON DELETE SET NULL,
  reason TEXT, candidate TEXT REFERENCES proposals ON DELETE SET NULL,
  macos TEXT, PRIMARY KEY(pass,position), UNIQUE(pass,node)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS compiler_pass_turns_by_node ON compiler_pass_turns(node,reason);
CREATE INDEX IF NOT EXISTS compiler_proposals_by_turn ON proposals(version,json_extract(source,'$.message_id'))
  WHERE json_valid(source);
CREATE TRIGGER IF NOT EXISTS compiler_pass_forget_account AFTER DELETE ON snapshots
  WHEN NOT EXISTS (SELECT 1 FROM snapshots WHERE account=OLD.account)
BEGIN
  DELETE FROM compiler_passes WHERE account=OLD.account;
END;
"""

_SCHEMA = (
    _SNAPSHOTS
    + _VERSIONS
    + """
CREATE TABLE source_blocks (
  snapshot INTEGER NOT NULL REFERENCES snapshots ON DELETE CASCADE,
  ordinal INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY(snapshot,ordinal)
) WITHOUT ROWID;
CREATE TABLE appearances (
  snapshot INTEGER NOT NULL REFERENCES snapshots ON DELETE CASCADE, member TEXT NOT NULL,
  ordinal INTEGER NOT NULL, version INTEGER NOT NULL REFERENCES versions,
  PRIMARY KEY(snapshot,member,ordinal)
) WITHOUT ROWID;
CREATE INDEX appearances_by_version ON appearances(version,snapshot);
CREATE TABLE nodes (
  id INTEGER PRIMARY KEY AUTOINCREMENT, version INTEGER NOT NULL REFERENCES versions ON DELETE CASCADE,
  node TEXT NOT NULL, parent TEXT, speaker TEXT, created_at TEXT, provider_message TEXT,
  active INTEGER NOT NULL, visible INTEGER NOT NULL, body TEXT NOT NULL, raw TEXT NOT NULL,
  children TEXT NOT NULL, attachments TEXT NOT NULL, UNIQUE(version,node)
);
CREATE VIRTUAL TABLE body_index USING fts5(body, content='nodes', content_rowid='id', tokenize='unicode61');
CREATE TRIGGER index_node AFTER INSERT ON nodes WHEN NEW.body != '' BEGIN
  INSERT INTO body_index(rowid,body) VALUES(NEW.id,NEW.body);
END;
CREATE TRIGGER unindex_node AFTER DELETE ON nodes WHEN OLD.body != '' BEGIN
  INSERT INTO body_index(body_index,rowid,body) VALUES('delete',OLD.id,OLD.body);
END;
CREATE TABLE compilations (
  version INTEGER NOT NULL REFERENCES versions ON DELETE CASCADE, rules TEXT NOT NULL,
  outcome TEXT NOT NULL, compiled_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(version,rules)
);
CREATE TABLE proposals (
  id TEXT PRIMARY KEY, version INTEGER NOT NULL REFERENCES versions ON DELETE CASCADE,
  rules TEXT NOT NULL, kind TEXT NOT NULL, quote TEXT NOT NULL, source TEXT NOT NULL,
  review TEXT NOT NULL DEFAULT 'pending' CHECK(review IN ('pending','kept','dismissed')),
  edited_title TEXT, edited_text TEXT, reviewed_at TEXT,
  FOREIGN KEY(version,rules) REFERENCES compilations(version,rules) ON DELETE CASCADE
);
CREATE INDEX proposals_for_review ON proposals(version,rules,review);
"""
    + _LATEST
)


class VaultError(Exception):
    """A user-actionable archive error, without message content or passwords."""


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


@contextmanager
def open_vault(
    path: Path, passphrase: str, *, create=False, readonly=False, allow_legacy=False
):
    path = path.expanduser()
    if create and readonly:
        raise VaultError("Cannot create a read-only vault.")
    if not passphrase:
        raise VaultError("Enter a vault passphrase.")
    if create:
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        try:
            # Refuse existing destinations, including symlinks.
            os.close(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600))
        except FileExistsError as exc:
            raise VaultError("That vault path already exists.") from exc
    elif not path.is_file():
        raise VaultError("Vault file does not exist. Use init first.")
    db = None
    initialized = False
    try:
        db = sql.connect(
            path.resolve().as_uri() + "?mode=ro" if readonly else str(path),
            uri=readonly,
            isolation_level=None,
            timeout=15,
        )
        try:
            db.set_key(passphrase.encode("utf-8"))
        finally:
            # The live SQLCipher handle keeps its derived key. Release the Python
            # passphrase reference instead of holding it in the context generator.
            passphrase = ""
        db.row_factory = sql.Row
        db.execute("PRAGMA temp_store=MEMORY")
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("PRAGMA query_only=ON" if readonly else "PRAGMA secure_delete=ON")
        try:
            app = db.execute("PRAGMA application_id").fetchone()[0]
        except sql.DatabaseError as exc:
            if getattr(exc, "sqlite_errorcode", 0) & 0xFF in (
                sql.SQLITE_BUSY,
                sql.SQLITE_LOCKED,
            ):
                raise VaultError(
                    "The Vault is busy. Try again when writes have settled."
                ) from exc
            raise VaultError(
                "Could not unlock vault. Check the passphrase and file."
            ) from exc
        if create:
            from .banks import BANK_SCHEMA

            db.executescript(
                "BEGIN IMMEDIATE;\n"
                + _SCHEMA
                + BANK_SCHEMA
                + _REVIEW_HISTORY
                + (_COMPILER_PASS_SCHEMA if SCHEMA_VERSION >= 5 else "")
                + f"\nPRAGMA application_id={APPLICATION_ID}; PRAGMA user_version={SCHEMA_VERSION}; COMMIT;"
            )
        else:
            version = db.execute("PRAGMA user_version").fetchone()[0]
            if app != APPLICATION_ID or not 1 <= version <= SCHEMA_VERSION:
                raise VaultError("This file is not a supported SharedMind local vault.")
            if version < SCHEMA_VERSION:
                if readonly and not allow_legacy:
                    raise VaultError(
                        "Open this earlier vault with the snapshots command to upgrade it, then retry."
                    )
                if not readonly:
                    if version == 1:
                        _upgrade_provider_tables(db)
                    _upgrade_review_history(db)
                    _upgrade_markdown_identity(db)
                    _upgrade_compiler_passes(db)
        initialized = True
        yield db
    finally:
        if db:
            db.close()
        if create and not initialized:
            path.unlink(missing_ok=True)


@contextmanager
def write_transaction(db):
    db.execute("BEGIN IMMEDIATE")
    try:
        yield
        db.commit()
    except BaseException:
        db.rollback()
        raise


def _upgrade_provider_tables(db):
    """Upgrade the original single-provider metadata without rewriting encrypted source blocks."""
    from sqlite3 import complete_statement

    from .banks import BANK_SCHEMA

    db.execute("PRAGMA foreign_keys=OFF")
    db.execute("PRAGMA legacy_alter_table=ON")
    try:
        with write_transaction(db):
            if db.execute("PRAGMA user_version").fetchone()[0] >= 2:
                return
            triggers = [
                row[0]
                for row in db.execute(
                    "SELECT sql FROM sqlite_schema WHERE type='trigger' AND tbl_name IN ('snapshots','versions')"
                )
            ]
            db.execute("DROP VIEW latest_versions")
            for table, ddl, columns in (
                (
                    "snapshots",
                    _SNAPSHOTS,
                    "id,account,digest,filename,byte_size,imported_at,report",
                ),
                (
                    "versions",
                    _VERSIONS,
                    "id,account,conversation,digest,title,updated_at,current_node",
                ),
            ):
                old_high = db.execute(
                    "SELECT seq FROM sqlite_sequence WHERE name=?", (table,)
                ).fetchone()
                db.execute(
                    ddl.replace(
                        "CREATE TABLE " + table, "CREATE TABLE next_" + table, 1
                    )
                )
                db.execute(
                    f"INSERT INTO next_{table} ({columns}) SELECT {columns} FROM {table}"
                )
                db.execute(f"DROP TABLE {table}")
                db.execute(f"ALTER TABLE next_{table} RENAME TO {table}")
                if old_high is not None:
                    db.execute(
                        "UPDATE sqlite_sequence SET seq=MAX(seq,?) WHERE name=?",
                        (old_high[0], table),
                    )
            db.execute(_LATEST)
            if db.execute(
                "SELECT 1 FROM sqlite_schema WHERE name='memory_banks'"
            ).fetchone():
                for trigger in triggers:
                    db.execute(trigger)
            else:
                statement = ""
                for line in BANK_SCHEMA.splitlines(keepends=True):
                    statement += line
                    if complete_statement(statement):
                        db.execute(statement)
                        statement = ""
                for trigger in triggers:
                    db.execute(trigger)
            if db.execute("PRAGMA foreign_key_check").fetchone() is not None:
                raise VaultError(
                    "Could not upgrade the vault because a source reference is inconsistent."
                )
            db.execute("PRAGMA user_version=2")
    finally:
        db.execute("PRAGMA legacy_alter_table=OFF")
        db.execute("PRAGMA foreign_keys=ON")


def _upgrade_review_history(db):
    with write_transaction(db):
        if db.execute("PRAGMA user_version").fetchone()[0] >= 3:
            return
        db.execute(_REVIEW_HISTORY)
        db.execute("""
            INSERT INTO review_history(candidate,revision,event,decision,title,wording,recorded_at)
            SELECT id,1,'existing_review',review,edited_title,
                CASE WHEN review='kept' THEN COALESCE(edited_text,quote) END,reviewed_at
            FROM proposals WHERE reviewed_at IS NOT NULL
        """)
        db.execute("PRAGMA user_version=3")


def _upgrade_markdown_identity(db):
    """Allow byte-identical standalone notes with different explicit logical names."""
    db.execute("PRAGMA foreign_keys=OFF")
    db.execute("PRAGMA legacy_alter_table=ON")
    try:
        with write_transaction(db):
            if db.execute("PRAGMA user_version").fetchone()[0] >= 4:
                return
            dependent = [
                row[0]
                for row in db.execute(
                    "SELECT sql FROM sqlite_schema WHERE tbl_name='snapshots' AND type IN ('trigger','index') AND sql IS NOT NULL"
                )
            ]
            high = db.execute(
                "SELECT seq FROM sqlite_sequence WHERE name='snapshots'"
            ).fetchone()
            db.execute(
                _SNAPSHOTS.replace(
                    "CREATE TABLE snapshots", "CREATE TABLE next_snapshots", 1
                )
            )
            db.execute("INSERT INTO next_snapshots SELECT * FROM snapshots")
            db.execute("DROP TABLE snapshots")
            db.execute("ALTER TABLE next_snapshots RENAME TO snapshots")
            if high is not None:
                db.execute(
                    "UPDATE sqlite_sequence SET seq=MAX(seq,?) WHERE name='snapshots'",
                    (high[0],),
                )
            for statement in dependent:
                db.execute(statement)
            if db.execute("PRAGMA foreign_key_check").fetchone() is not None:
                raise VaultError(
                    "Could not upgrade the vault because a source reference is inconsistent."
                )
            db.execute("PRAGMA user_version=4")
    finally:
        db.execute("PRAGMA legacy_alter_table=OFF")
        db.execute("PRAGMA foreign_keys=ON")


def _upgrade_compiler_passes(db):
    from sqlite3 import complete_statement

    with write_transaction(db):
        if db.execute("PRAGMA user_version").fetchone()[0] >= 5:
            return
        statement = ""
        for line in _COMPILER_PASS_SCHEMA.splitlines(keepends=True):
            statement += line
            if complete_statement(statement):
                db.execute(statement)
                statement = ""
        db.execute("PRAGMA user_version=5")


class SnapshotReader(io.RawIOBase):
    """Seekable view of the exact bytes already committed to the import transaction."""

    def __init__(self, db, snapshot, size):
        super().__init__()
        self.db, self.snapshot, self.size = db, snapshot, size
        self.pos, self.cached, self.data = 0, -1, b""

    def seekable(self):
        return True

    def readable(self):
        return True

    def tell(self):
        return self.pos

    def seek(self, offset, whence=os.SEEK_SET):
        if whence not in (os.SEEK_SET, os.SEEK_CUR, os.SEEK_END):
            raise ValueError("Invalid seek mode")
        base = {os.SEEK_SET: 0, os.SEEK_CUR: self.pos, os.SEEK_END: self.size}[whence]
        if base + offset < 0:
            raise OSError(errno.EINVAL, "Negative seek position")
        self.pos = base + offset
        return self.pos

    def readinto(self, target):
        count = 0
        while count < len(target) and self.pos < self.size:
            ordinal, start = divmod(self.pos, BLOCK)
            if self.cached != ordinal:
                row = self.db.execute(
                    "SELECT data FROM source_blocks WHERE snapshot=? AND ordinal=?",
                    (self.snapshot, ordinal),
                ).fetchone()
                if row is None:
                    raise VaultError("Vault integrity error: missing source block.")
                self.cached, self.data = ordinal, row[0]
            take = min(len(self.data) - start, len(target) - count)
            if take <= 0:
                raise VaultError("Vault integrity error: incomplete source block.")
            target[count : count + take] = self.data[start : start + take]
            self.pos += take
            count += take
        return count


def source_info(db, snapshot):
    row = db.execute("SELECT * FROM snapshots WHERE id=?", (snapshot,)).fetchone()
    if row is None:
        raise VaultError("Snapshot not found.")
    return row


@contextmanager
def new_output(output: Path):
    """Publish a complete owner-only file atomically, without overwriting an existing name."""
    if os.path.lexists(output):
        raise VaultError("Choose a new destination for the exported file.")
    with tempfile.NamedTemporaryFile(
        dir=output.parent, prefix=".sharedmind-export-", delete=False
    ) as dest:
        temp = Path(dest.name)
        try:
            yield dest
            dest.flush()
            os.fsync(dest.fileno())
            dest.close()
            os.link(temp, output)
        finally:
            temp.unlink(missing_ok=True)


def export_snapshot(db, snapshot, output: Path):
    info = source_info(db, snapshot)
    digest = sha256()
    with (
        new_output(output) as dest,
        closing(SnapshotReader(db, snapshot, info["byte_size"])) as reader,
    ):
        while block := reader.read(BLOCK):
            dest.write(block)
            digest.update(block)
        if digest.hexdigest() != info["digest"]:
            raise VaultError("Vault integrity error: source checksum mismatch.")


def forget_snapshot(db, snapshot):
    with write_transaction(db):
        source_info(db, snapshot)
        db.execute("DELETE FROM snapshots WHERE id=?", (snapshot,))
        db.execute(
            "DELETE FROM versions WHERE NOT EXISTS (SELECT 1 FROM appearances WHERE version=versions.id)"
        )
