"""One browser-authorized, expiring bank projection, with a thread-owned RO handle.

The worker opens its own SQLCipher connection and consumes the unlock string at
startup. Only that worker uses its connection. No key is passed to a host, socket,
command line, URL or environment. No host configuration is written here.
"""

from __future__ import annotations

import os
import queue
import secrets
import shlex
import socket
import sys
import tempfile
import threading
import time
from dataclasses import dataclass, field
from datetime import UTC, datetime
from importlib.util import find_spec
from pathlib import Path

from . import banks
from .bank_mcp import BankReader, _client_registration_args, _run_sdk
from .database import VaultError, open_vault

LIFETIME_SECONDS = 300
ACTIVE = {"starting", "waiting", "connected"}


def attach_command(path):
    """Use the current installed engine, never PATH or an imported executable."""
    # Resolving a virtualenv's Python symlink would discard its installed modules.
    return [
        os.path.abspath(sys.executable),
        *([] if getattr(sys, "frozen", False) else ["-m", "sharedmind_vault.cli"]),
        "bank",
        "attach",
        str(path),
    ]


def supported():
    return (
        os.name == "posix"
        and hasattr(socket, "AF_UNIX")
        and find_spec("mcp") is not None
    )


@dataclass
class _Grant:
    account: str
    name: str
    client: str
    alias: str
    deadline: float
    expires_at: str
    id: str = field(default_factory=lambda: secrets.token_urlsafe(24))
    state: str = "starting"
    path: Path | None = None
    listener: socket.socket | None = None
    connection: socket.socket | None = None
    ready: threading.Event = field(default_factory=threading.Event)
    stop: threading.Event = field(default_factory=threading.Event)


class BankConnections:
    def __init__(self, path: Path, passphrase: str):
        if not supported():
            raise VaultError(
                "This installation cannot open local bank MCP connections."
            )
        self._path = Path(path)
        self._lock = threading.RLock()
        self._stop = threading.Event()
        self._ready = threading.Event()
        self._initial_error = False
        self._jobs = queue.Queue(maxsize=1)
        self._key = queue.Queue(maxsize=1)
        self._key.put(passphrase)
        passphrase = ""
        self._grant = None
        self._worker = threading.Thread(
            target=self._work, name="local-bank-reader", daemon=True
        )
        try:
            self._worker.start()
        except BaseException:
            self._key.get_nowait()
            raise
        if not self._ready.wait(20) or self._initial_error:
            self.close()
            raise VaultError("Could not open the separate read-only bank handle.")

    def _work(self):
        secret = self._key.get()
        try:
            with open_vault(self._path, secret, readonly=True) as db:
                secret = ""
                self._ready.set()
                while not self._stop.is_set():
                    try:
                        grant = self._jobs.get(timeout=0.1)
                    except queue.Empty:
                        continue
                    if grant.stop.is_set():
                        grant.ready.set()
                        continue
                    self._serve(db, grant)
        except Exception:  # noqa: BLE001 - no SQL/key/host diagnostics escape this worker.
            self._initial_error = True
            with self._lock:
                if self._grant and self._grant.state in ACTIVE:
                    self._end(self._grant, "error")
                    self._grant.ready.set()
        finally:
            secret = ""
            self._ready.set()

    def _allowed(self, grant):
        return (
            not self._stop.is_set()
            and not grant.stop.is_set()
            and time.monotonic() < grant.deadline
        )

    def _serve(self, db, grant):
        timer = None
        try:
            bank = banks._get_bank(db, grant.account, grant.name)
            with tempfile.TemporaryDirectory(prefix="smvault-", dir="/tmp") as folder:
                path = Path(folder) / "mcp.sock"
                with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as listener:
                    listener.bind(str(path))
                    path.chmod(0o600)
                    listener.listen(1)
                    listener.settimeout(0.1)
                    with self._lock:
                        if not self._allowed(grant):
                            return
                        grant.listener, grant.path, grant.state = (
                            listener,
                            path,
                            "waiting",
                        )
                        timer = threading.Timer(
                            max(0, grant.deadline - time.monotonic()),
                            self._expire,
                            (grant,),
                        )
                        timer.daemon = True
                        timer.start()
                        grant.ready.set()
                    while self._allowed(grant):
                        try:
                            connection, _ = listener.accept()
                            break
                        except TimeoutError:
                            continue
                    else:
                        return
                    with self._lock:
                        if not self._allowed(grant):
                            connection.close()
                            return
                        grant.connection, grant.state = connection, "connected"
                        path.unlink(missing_ok=True)
                    listener.close()
                    # Interrupt a long scan if the owner revokes or the deadline passes.
                    db.set_progress_handler(
                        lambda: 0 if self._allowed(grant) else 1, 1000
                    )
                    with (
                        connection,
                        connection.makefile(
                            "r", encoding="utf-8", errors="replace"
                        ) as incoming,
                        connection.makefile("w", encoding="utf-8") as outgoing,
                    ):
                        _run_sdk(
                            BankReader(db, grant.account, bank["id"]),
                            incoming,
                            outgoing,
                            authorized=lambda: self._allowed(grant),
                        )
        except Exception:  # noqa: BLE001 - imported wording and protocol details stay private.
            with self._lock:
                if grant.state in ACTIVE:
                    self._end(grant, "error")
        finally:
            if timer:
                timer.cancel()
            db.set_progress_handler(None, 0)
            with self._lock:
                if grant.state in ACTIVE:
                    self._end(grant, "closed" if self._allowed(grant) else "expired")
                grant.listener = grant.connection = None
                grant.ready.set()

    def _expire(self, grant):
        with self._lock:
            if grant.state in ACTIVE:
                self._end(grant, "expired")

    @staticmethod
    def _end(grant, reason):
        grant.stop.set()
        grant.state = reason
        if grant.path:
            grant.path.unlink(missing_ok=True)
        if grant.connection:
            try:
                grant.connection.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
        # The worker closes its own descriptors and private directory in finally.

    def start(self, account, name, client, *, deadline):
        account, name = banks._account_label(account), banks._bank_name(name)
        alias = "sharedmind-bank-" + secrets.token_hex(4)
        if client not in ("claude", "gemini"):
            raise VaultError("Choose Claude Code or Gemini CLI.")
        _client_registration_args(client, alias)
        now = time.monotonic()
        deadline = min(deadline, now + LIFETIME_SECONDS)
        if deadline - now < 1:
            raise VaultError(
                "Confirm local review again before opening a bank connection."
            )
        expires = datetime.fromtimestamp(time.time() + deadline - now, UTC).isoformat()
        grant = _Grant(account, name, client, alias, deadline, expires)
        with self._lock:
            if self._stop.is_set() or self._initial_error:
                raise VaultError("Restart the viewer to open a bank connection.")
            if self._grant and self._grant.state in ACTIVE:
                raise VaultError(
                    "Revoke the active local bank connection before opening another."
                )
            self._grant = grant
            try:
                self._jobs.put_nowait(grant)
            except queue.Full as exc:
                self._end(grant, "error")
                raise VaultError(
                    "The previous bank connection is still closing. Try again."
                ) from exc
        if not grant.ready.wait(5):
            self.revoke(account, name, grant.id)
            raise VaultError("The local bank connection could not start in time.")
        if grant.state not in ("waiting", "connected"):
            raise VaultError("Could not open that bank in the selected account.")
        return self.status(account, name)

    def status(self, account, name):
        with self._lock:
            g = self._grant
            if not g or (account, name) != (g.account, g.name):
                return None
            if g.state in ACTIVE and not self._allowed(g):
                self._end(g, "expired")
            value = {
                "id": g.id,
                "account": g.account,
                "name": g.name,
                "client": g.client,
                "alias": g.alias,
                "state": g.state,
                "expiresAt": g.expires_at,
                "remove": shlex.join(
                    [
                        g.client,
                        "mcp",
                        "remove",
                        "--scope",
                        "local" if g.client == "claude" else "project",
                        g.alias,
                    ]
                ),
            }
            if g.state == "waiting" and g.path:
                attach = attach_command(g.path)
                value.update(
                    registration=shlex.join(
                        [*_client_registration_args(g.client, g.alias), *attach]
                    ),
                    attach=shlex.join(attach),
                )
            return value

    def revoke(self, account, name, identifier):
        with self._lock:
            if not self._grant or (account, name, identifier) != (
                self._grant.account,
                self._grant.name,
                self._grant.id,
            ):
                raise VaultError(
                    "Local bank connection not found in this account and bank."
                )
            self._end(self._grant, "revoked")
            return self.status(account, name)

    def revoke_account(self, account):
        with self._lock:
            if (
                self._grant
                and self._grant.account == account
                and self._grant.state in ACTIVE
            ):
                self._end(self._grant, "revoked")

    def close(self):
        self._stop.set()
        with self._lock:
            if self._grant:
                self._end(self._grant, "revoked")
        self._worker.join(20)
