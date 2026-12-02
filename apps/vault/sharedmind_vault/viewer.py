"""Read-only owner viewer on an authenticated, loopback-only HTTP origin."""

from __future__ import annotations

import json
import secrets
import time
import webbrowser
from http import HTTPStatus
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, HTTPServer
from importlib.resources import files
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

SESSION_SECONDS = 3600
_CSP = (
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; "
    "img-src 'self'; font-src 'none'; object-src 'none'; base-uri 'none'; "
    "frame-ancestors 'none'; form-action 'none'"
)


class _VaultServer(HTTPServer):
    def __init__(self, db, query_api):
        self.db = db
        self.query_api = query_api
        self.bootstrap = secrets.token_urlsafe(32)
        self.session = secrets.token_urlsafe(32)
        self.activated_at = None
        super().__init__(("127.0.0.1", 0), _Handler)
        self.origin = f"http://127.0.0.1:{self.server_port}"
        self.authority = f"127.0.0.1:{self.server_port}"
        self.cookie_name = f"sm_local_vault_{self.server_port}"
        self.assets = {
            "/": ("index.html", "text/html; charset=utf-8"),
            "/viewer.js": ("viewer.js", "text/javascript; charset=utf-8"),
            "/viewer.css": ("viewer.css", "text/css; charset=utf-8"),
        }

    def handle_error(self, request, client_address):
        # Never write request metadata, a credential, or private content to logs.
        pass

    def get_request(self):
        request, address = super().get_request()
        request.settimeout(5)
        return request, address


class _Handler(BaseHTTPRequestHandler):
    server: _VaultServer

    def log_message(self, format, *args):
        pass

    def send_error(self, code, message=None, explain=None):
        self._json(code, {"error": HTTPStatus(code).phrase})

    def _send(self, code, body, content_type, *, cookie=None):
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy", _CSP)
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Connection", "close")
        if cookie:
            self.send_header("Set-Cookie", cookie)
        self.end_headers()
        self.wfile.write(body)
        self.close_connection = True

    def _json(self, code, value, *, cookie=None):
        self._send(
            code,
            json.dumps(value, ensure_ascii=True, allow_nan=False).encode(),
            "application/json; charset=utf-8",
            cookie=cookie,
        )

    def _trusted(self):
        # An exact numeric authority prevents DNS rebinding and Host ambiguity.
        hosts = self.headers.get_all("Host", [])
        origins = self.headers.get_all("Origin", [])
        original_target = self.requestline.split(" ", 2)[1]
        try:
            target = urlsplit(self.path)
        except ValueError:
            self._json(403, {"error": "Use the original local viewer address."})
            return False
        if (
            hosts != [self.server.authority]
            or target.scheme
            or target.netloc
            or not self.path.startswith("/")
            or self.path.startswith("//")
            or original_target.startswith("//")
        ):
            self._json(403, {"error": "Use the original local viewer address."})
            return False
        if origins and origins != [self.server.origin]:
            self._json(403, {"error": "Cross-origin access is not allowed."})
            return False
        return True

    def _authenticated(self):
        cookie = SimpleCookie()
        try:
            cookie.load(self.headers.get("Cookie", ""))
            value = cookie.get(self.server.cookie_name)
            valid = value is not None and secrets.compare_digest(
                value.value, self.server.session
            )
        except (ValueError, TypeError, CookieError):
            valid = False
        if (
            not valid
            or self.server.activated_at is None
            or time.monotonic() - self.server.activated_at >= SESSION_SECONDS
        ):
            self._json(
                401,
                {
                    "error": "This local session is locked. Restart vault browse for a fresh link."
                },
            )
            return False
        return True

    def do_GET(self):
        if not self._trusted():
            return
        parsed = urlsplit(self.path)
        if parsed.path in self.server.assets:
            name, content_type = self.server.assets[parsed.path]
            body = (
                files("sharedmind_vault").joinpath("viewer_assets", name).read_bytes()
            )
            self._send(200, body, content_type)
            return
        if not self._authenticated():
            return
        try:
            params = parse_qs(parsed.query, keep_blank_values=True, max_num_fields=12)
            if any(len(v) != 1 for v in params.values()):
                raise ValueError("Repeated parameter")
            account = params.get("account", [""])[0]
            if len(account) > 100:
                raise ValueError("Account too long")
            queries = self.server.query_api
            if parsed.path == "/api/snapshots":
                payload = {"snapshots": queries.list_snapshots(self.server.db)}
            elif parsed.path == "/api/conversations":
                limit, offset = (
                    int(params.get("limit", ["30"])[0]),
                    int(params.get("offset", ["0"])[0]),
                )
                if not 1 <= limit <= 100 or not 0 <= offset <= 1_000_000:
                    raise ValueError("Invalid page")
                payload = {
                    "conversations": queries.list_conversations(
                        self.server.db, account, limit, offset
                    )
                }
            elif parsed.path == "/api/search":
                query = params.get("q", [""])[0]
                if len(query) > 1024:
                    raise ValueError("Query too long")
                payload = {
                    "results": queries.search(
                        self.server.db,
                        account,
                        query,
                        limit=50,
                        include_alternates=params.get("alternates", ["0"])[0] == "1",
                        include_hidden=params.get("hidden", ["0"])[0] == "1",
                    )
                }
            elif parsed.path == "/api/conversation":
                version = int(params.get("version", [""])[0])
                if version < 1:
                    raise ValueError("Invalid version")
                payload = {
                    "conversation": queries.conversation_nodes(
                        self.server.db, account, version
                    )
                }
            elif parsed.path == "/api/evidence":
                ref = params.get("ref", [""])[0]
                if len(ref) > 4096:
                    raise ValueError("Reference too long")
                payload = {"evidence": queries.read_evidence(self.server.db, ref)}
            else:
                self._json(404, {"error": "Local view not found."})
                return
            self._json(200, payload)
        except (ValueError, TypeError):
            self._json(
                400, {"error": "Check the local account, search, or source reference."}
            )
        except Exception:  # noqa: BLE001 - boundary deliberately hides SQL/private error details.
            # SQL errors and imported content never become response/log details.
            self._json(
                400,
                {
                    "error": "Could not read this local record. Check its source reference."
                },
            )

    def do_POST(self):
        if not self._trusted():
            return
        if self.headers.get_all("Origin", []) != [self.server.origin]:
            self._json(403, {"error": "A same-origin session exchange is required."})
            return
        if urlsplit(self.path).path != "/session":
            self._json(405, {"error": "This viewer is read-only."})
            return
        try:
            lengths = self.headers.get_all("Content-Length", [])
            if (
                len(lengths) != 1
                or self.headers.get("Transfer-Encoding")
                or self.headers.get_content_type() != "application/json"
            ):
                raise ValueError("Invalid body")
            length = int(lengths[0])
            if not 1 <= length <= 1024:
                raise ValueError("Invalid body size")
            body = json.loads(self.rfile.read(length))
            secret = body.get("secret") if isinstance(body, dict) else None
            if (
                not isinstance(secret, str)
                or not secret.isascii()
                or self.server.activated_at is not None
                or not secrets.compare_digest(secret, self.server.bootstrap)
            ):
                self._json(
                    403, {"error": "This local access link is invalid or already used."}
                )
                return
            self.server.bootstrap = ""
            self.server.activated_at = time.monotonic()
            cookie = f"{self.server.cookie_name}={self.server.session}; HttpOnly; SameSite=Strict; Path=/; Max-Age={SESSION_SECONDS}"
            self._json(200, {"ok": True}, cookie=cookie)
        except (ValueError, TypeError, UnicodeError):
            self._json(400, {"error": "Invalid local session exchange."})


def serve(db_path: Path, passphrase: str, *, open_browser: bool = True) -> None:
    """Unlock for a read-only browser session; Ctrl-C closes DB and listener."""
    from . import query
    from .database import open_vault

    with open_vault(Path(db_path), passphrase, readonly=True) as db:
        passphrase = ""
        db.execute("PRAGMA query_only=ON")
        server = _VaultServer(db, query)
        link = f"{server.origin}/#{server.bootstrap}"
        opened = False
        if open_browser:
            try:
                opened = webbrowser.open(link, new=2)
            except webbrowser.Error:
                pass
        if not opened:
            print("Private one-time local access link (do not share):", flush=True)
            print(link, flush=True)
        print(
            f"Local read-only vault at {server.origin}. Session lasts one hour. Press Ctrl-C to close.",
            flush=True,
        )
        try:
            server.serve_forever(poll_interval=0.25)
        except KeyboardInterrupt:
            pass
        finally:
            server.server_close()
