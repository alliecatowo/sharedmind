"""Confirmed, encrypted file imports through a private loopback picker."""

from __future__ import annotations

import json
import re
import secrets
import socket
import tempfile
import threading
import time
import unicodedata
import webbrowser
from dataclasses import dataclass, field
from http.server import ThreadingHTTPServer
from importlib.resources import files
from pathlib import Path
from urllib.parse import urlsplit

from sqlcipher3 import dbapi2 as sql

from .code_transcripts import MAX_INDEX_BYTES as MAX_CODE_INDEX_BYTES
from .database import BLOCK, SnapshotReader, VaultError, open_vault, write_transaction
from .ingest import import_seekable
from .markdown_source import MAX_NOTE_BYTES
from .provider_sources import PROVIDERS
from .viewer import SESSION_SECONDS, _Handler

MAX_FILES = 8
MAX_BYTES = 256 * BLOCK
UPLOAD_SECONDS = 120
INDEX_SECONDS = 180
MAX_IDLE_SECONDS = 5
PLAN_SECONDS = 45 * 60
_TICKET = re.compile(r"[0-9a-f]{48}")
_ASSETS = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/import.css": ("import.css", "text/css; charset=utf-8"),
    "/import.js": ("import.js", "text/javascript; charset=utf-8"),
}


class RequestProblem(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


class StopImport(VaultError):
    pass


@dataclass(slots=True)
class Upload:
    name: str
    size: int
    provider: str
    allow_mixed: bool
    expires: float
    id: str = field(default_factory=lambda: secrets.token_hex(24))
    cancelled: threading.Event = field(default_factory=threading.Event)
    phase: str = "planned"
    deadline: float = 0
    received: int = 0
    error: str | None = None
    receipt: dict | None = None

    def checkpoint(self) -> None:
        if self.cancelled.is_set():
            raise StopImport("Import cancelled. This file was not saved.")
        if time.monotonic() >= self.deadline:
            raise StopImport(
                "The local import reached its time limit. Try again or use the CLI for a large export."
            )

    def progress_interrupt(self) -> int:
        if self.phase == "committing":
            return 0
        return int(self.cancelled.is_set() or time.monotonic() >= self.deadline)

    def display(self) -> dict:
        return {
            "id": self.id,
            "name": self.name,
            "size": self.size,
            "phase": self.phase,
            "received": self.received,
            "error": self.error,
            "receipt": self.receipt,
        }


def _filename(name, provider=None) -> str:
    extensions = {"markdown": (".md", ".zip"), "claude-code": (".jsonl",)}
    if (
        not isinstance(name, str)
        or not 1 <= len(name) <= 255
        or not name.casefold().endswith(extensions.get(provider, (".json", ".zip")))
        or "/" in name
        or "\\" in name
        or name in (".", "..")
        or any(
            unicodedata.category(char) in {"Cc", "Cf", "Cs", "Zl", "Zp"}
            for char in name
        )
    ):
        raise RequestProblem(
            400,
            "Select a supported file with a regular filename for the chosen source.",
        )
    return name


class ImportServer(ThreadingHTTPServer):
    daemon_threads = False

    def __init__(
        self,
        vault: Path,
        passphrase: str,
        account: str,
        *,
        staging_dir: Path | None = None,
    ):
        self.vault = vault
        self.passphrase = passphrase
        self.account = account
        self.staging_dir = staging_dir
        self.bootstrap = secrets.token_urlsafe(32)
        self.session = secrets.token_urlsafe(32)
        self.activated_at = None
        self.lock = threading.Lock()
        self.session_exchange = threading.Lock()
        self.capacity = threading.BoundedSemaphore(12)
        self.connections: set[socket.socket] = set()
        self.jobs: dict[str, Upload] = {}
        self.active: str | None = None
        self.created = time.monotonic()
        super().__init__(("127.0.0.1", 0), ImportHandler)
        self.origin = f"http://127.0.0.1:{self.server_port}"
        self.authority = f"127.0.0.1:{self.server_port}"
        self.cookie_name = f"sm_local_import_{self.server_port}"
        self.timeout = 0.25

    def get_request(self):
        request, address = super().get_request()
        request.settimeout(MAX_IDLE_SECONDS)
        return request, address

    def process_request(self, request, client_address):
        if not self.capacity.acquire(blocking=False):
            self.shutdown_request(request)
            return
        with self.lock:
            self.connections.add(request)
        try:
            super().process_request(request, client_address)
        except BaseException:
            with self.lock:
                self.connections.discard(request)
            self.capacity.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            with self.lock:
                self.connections.discard(request)
            self.capacity.release()

    def handle_error(self, request, client_address):
        # An interrupted browser connection must not print a filename or token.
        pass

    def server_close(self):
        with self.lock:
            for job in self.jobs.values():
                if job.phase in {"planned", "receiving", "indexing"}:
                    job.cancelled.set()
            pending = tuple(self.connections)
        for connection in pending:
            try:
                connection.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
        super().server_close()
        self.passphrase = ""

    def plan(self, body) -> list[dict]:
        if not isinstance(body, dict) or set(body) != {
            "provider",
            "allowMixed",
            "files",
        }:
            raise RequestProblem(400, "Confirm a provider and the files you selected.")
        provider = body["provider"]
        allow_mixed = body["allowMixed"]
        selected = body["files"]
        if (
            not isinstance(provider, str)
            or provider not in PROVIDERS
            or type(allow_mixed) is not bool
            or (allow_mixed and provider != "gemini")
            or not isinstance(selected, list)
            or not 1 <= len(selected) <= MAX_FILES
        ):
            raise RequestProblem(
                400, f"Choose an export provider and up to {MAX_FILES} files."
            )
        plans = []
        expires = time.monotonic() + PLAN_SECONDS
        for item in selected:
            if not isinstance(item, dict) or set(item) != {"name", "size"}:
                raise RequestProblem(
                    400, "Confirm only the selected file names and sizes."
                )
            name = _filename(item["name"], provider)
            size = item["size"]
            if type(size) is not int or not 1 <= size <= MAX_BYTES:
                raise RequestProblem(
                    413, "Choose a nonempty file of up to 256 MiB, or use the CLI."
                )
            plans.append(Upload(name, size, provider, allow_mixed, expires))
        with self.lock:
            if self.active is not None:
                raise RequestProblem(
                    409, "Wait for the current file to finish or cancel it."
                )
            self.jobs = {job.id: job for job in plans}
        return [job.display() for job in plans]

    def status(self, identifier: str) -> dict:
        with self.lock:
            return self.require_job(identifier).display()

    def require_job(self, identifier: str) -> Upload:
        job = self.jobs.get(identifier) if _TICKET.fullmatch(identifier) else None
        if job is None:
            raise RequestProblem(
                404,
                "This import plan is no longer available. Check Vault snapshots for a saved copy.",
            )
        return job

    def start_import(self, identifier: str, length: int) -> Upload:
        with self.lock:
            job = self.require_job(identifier)
            if (
                job.phase != "planned"
                or job.cancelled.is_set()
                or time.monotonic() >= job.expires
            ):
                raise RequestProblem(
                    409, "This file needs a new confirmation before importing."
                )
            if self.active is not None:
                raise RequestProblem(
                    409, "Finish the current local file before starting the next."
                )
            if length != job.size:
                raise RequestProblem(
                    400, "The file size differs from the confirmed selection."
                )
            self.active = identifier
            job.phase = "receiving"
            job.deadline = time.monotonic() + UPLOAD_SECONDS
            return job

    def cancel(self, identifier: str) -> dict:
        with self.lock:
            job = self.require_job(identifier)
            if job.phase in {"planned", "receiving", "indexing"}:
                job.cancelled.set()
                if job.phase == "planned":
                    job.phase = "cancelled"
            return job.display()

    def start_index(self, job: Upload) -> None:
        with self.lock:
            job.checkpoint()
            job.phase = "indexing"
            job.deadline = time.monotonic() + INDEX_SECONDS

    def prepare_commit(self, job: Upload) -> None:
        with self.lock:
            job.checkpoint()
            job.phase = "committing"

    def finish(self, job: Upload, receipt=None, error=None) -> dict:
        with self.lock:
            job.receipt = receipt
            job.error = error
            if receipt is not None:
                job.phase = "complete"
            elif job.cancelled.is_set():
                job.phase = "cancelled"
            else:
                job.phase = "error"
            self.active = None
            return job.display()


class ImportHandler(_Handler):
    server: ImportServer

    def _content_length(self, content_type: str, maximum: int) -> int:
        lengths = self.headers.get_all("Content-Length", [])
        content = self.headers.get_all("Content-Type", [])
        if (
            len(lengths) != 1
            or not re.fullmatch(r"[0-9]{1,12}", lengths[0])
            or len(content) != 1
            or self.headers.get_content_type() != content_type
            or self.headers.get_all("Transfer-Encoding")
            or self.headers.get_all("Content-Encoding")
        ):
            raise RequestProblem(
                400, "Send a file or confirmation with a bounded, known length."
            )
        length = int(lengths[0])
        if not 1 <= length <= maximum:
            raise RequestProblem(413, "This submission exceeds the local import limit.")
        return length

    def _action(self, path: str, prefix: str) -> str:
        identifier = path.removeprefix(prefix)
        if not _TICKET.fullmatch(identifier):
            raise RequestProblem(404, "Local import action not found.")
        return identifier

    def _body(self, maximum):
        try:
            return self._confirmation_body(maximum)
        except RequestProblem as error:
            raise ValueError("Invalid local session exchange.") from error

    def _confirmation_body(self, maximum):
        length = self._content_length("application/json", maximum)
        body = bytearray()
        deadline = time.monotonic() + MAX_IDLE_SECONDS
        try:
            while len(body) < length:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError
                self.connection.settimeout(remaining)
                chunk = self.rfile.read1(length - len(body))
                if not chunk:
                    raise RequestProblem(
                        400, "The confirmation did not arrive in full."
                    )
                body.extend(chunk)
        except TimeoutError as error:
            raise RequestProblem(
                408, "The local confirmation took too long."
            ) from error
        payload = json.loads(body)
        if not isinstance(payload, dict):
            raise TypeError("Expected a confirmation object.")
        return payload

    def do_GET(self):
        if not self._trusted():
            return
        path = urlsplit(self.path).path
        if path in _ASSETS:
            asset, content_type = _ASSETS[path]
            body = (
                files("sharedmind_vault").joinpath("import_assets", asset).read_bytes()
            )
            self._send(200, body, content_type)
            return
        if not self._authenticated():
            return
        try:
            if path == "/api/config":
                self._json(
                    200,
                    {
                        "account": self.server.account,
                        "maxBytes": MAX_BYTES,
                        "maxFiles": MAX_FILES,
                        "markdownMaxNoteBytes": MAX_NOTE_BYTES,
                        "claudeCodeMaxIndexBytes": MAX_CODE_INDEX_BYTES,
                    },
                )
            elif path.startswith("/api/status/"):
                self._json(200, self.server.status(self._action(path, "/api/status/")))
            else:
                self._json(404, {"error": "Local import view not found."})
        except RequestProblem as error:
            self._json(error.status, {"error": str(error)})

    def do_POST(self):
        if not self._trusted():
            return
        if self.headers.get_all("Origin", []) != [self.server.origin]:
            self._json(
                403, {"error": "The local import requires the original browser tab."}
            )
            return
        path = urlsplit(self.path).path
        if path == "/session":
            with self.server.session_exchange:
                super().do_POST()
            return
        if not self._authenticated():
            return
        try:
            if urlsplit(self.path).query:
                raise RequestProblem(400, "Use the confirmed local import action.")
            if path == "/api/confirm":
                self._json(
                    200, {"files": self.server.plan(self._confirmation_body(8192))}
                )
            elif path.startswith("/api/upload/"):
                length = self._content_length("application/octet-stream", MAX_BYTES)
                job = self.server.start_import(
                    self._action(path, "/api/upload/"), length
                )
                response = self._run(job)
                self._json(200, response)
            elif path.startswith("/api/cancel/"):
                self._json(200, self.server.cancel(self._action(path, "/api/cancel/")))
            else:
                self._json(404, {"error": "Local import action not found."})
        except RequestProblem as error:
            self._json(error.status, {"error": str(error)})
        except (ValueError, TypeError, UnicodeError):
            self._json(400, {"error": "Invalid local import confirmation."})

    def _read_blocks(self, job: Upload, scratch, snapshot: int) -> None:
        size = 0
        ordinal = 0
        while size < job.size:
            chunk = bytearray()
            expected = min(BLOCK, job.size - size)
            while len(chunk) < expected:
                job.checkpoint()
                self.connection.settimeout(
                    min(MAX_IDLE_SECONDS, max(0.01, job.deadline - time.monotonic()))
                )
                part = self.rfile.read1(expected - len(chunk))
                if not part:
                    raise StopImport(
                        "The file transfer ended before receiving all bytes."
                    )
                chunk.extend(part)
            job.checkpoint()
            scratch.execute(
                "INSERT INTO source_blocks VALUES(?,?,?)",
                (snapshot, ordinal, bytes(chunk)),
            )
            size += expected
            ordinal += 1
            with self.server.lock:
                job.received = size

    def _run(self, job: Upload) -> dict:
        receipt = None
        message = None
        try:
            with tempfile.TemporaryDirectory(
                prefix="sharedmind-upload-", dir=self.server.staging_dir
            ) as directory:
                scratch_path = Path(directory) / "encrypted-upload.smvault"
                with open_vault(
                    scratch_path, secrets.token_urlsafe(48), create=True
                ) as scratch:
                    with write_transaction(scratch):
                        snapshot = scratch.execute(
                            "INSERT INTO snapshots(account,provider,digest,filename) VALUES(?,?,?,?) RETURNING id",
                            ("upload", job.provider, secrets.token_hex(32), job.name),
                        ).fetchone()[0]
                        self._read_blocks(job, scratch, snapshot)
                    self.server.start_index(job)
                    with (
                        SnapshotReader(scratch, snapshot, job.size) as source,
                        open_vault(self.server.vault, self.server.passphrase) as target,
                    ):
                        target.execute("PRAGMA busy_timeout=3000")
                        target.set_progress_handler(job.progress_interrupt, 5000)
                        receipt = import_seekable(
                            target,
                            source,
                            job.name,
                            self.server.account,
                            MAX_BYTES,
                            provider=job.provider,
                            allow_multi_product=job.allow_mixed,
                            checkpoint=job.checkpoint,
                            before_commit=lambda: self.server.prepare_commit(job),
                        )
        except VaultError as error:
            message = str(error)
            if "--allow-multi-product" in message:
                message = (
                    "This ZIP contains other Google product data. Choose a Gemini-only ZIP, "
                    "or explicitly allow the whole Takeout ZIP before confirming again."
                )
        except (TimeoutError, sql.OperationalError):
            if job.cancelled.is_set():
                message = "Import cancelled. This file was not saved."
            elif time.monotonic() >= job.deadline:
                message = "This file exceeded the local import time limit. Try the CLI for large exports."
            else:
                message = "The transfer stalled, or the Vault was busy. Check saved snapshots before retrying."
        except Exception:  # noqa: BLE001 - keep private file and database details out of HTTP.
            message = (
                "Could not complete this file. Check saved snapshots before retrying."
            )
        return self.server.finish(job, receipt, message)


def serve_import(
    vault: Path, passphrase: str, account: str, *, open_browser: bool = True
) -> None:
    account = account.strip()
    if not 1 <= len(account) <= 100:
        raise VaultError("Choose an account label of 1–100 characters.")
    # Opening the picker is read-only. Upgrade a legacy vault explicitly via CLI first.
    with open_vault(vault, passphrase, readonly=True):
        pass
    with ImportServer(vault, passphrase, account) as server:
        link = f"{server.origin}/#{server.bootstrap}"
        opened = False
        if open_browser:
            try:
                opened = webbrowser.open(link, new=2)
            except webbrowser.Error:
                pass
        if not opened:
            print("Private one-time import link (do not share):", flush=True)
            print(link, flush=True)
        print(
            f"Local Vault import at {server.origin}. Press Ctrl-C to close.", flush=True
        )
        try:
            while time.monotonic() < server.created + SESSION_SECONDS:
                server.handle_request()
        except KeyboardInterrupt:
            pass
