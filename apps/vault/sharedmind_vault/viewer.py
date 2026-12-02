"""Owner viewer with read-only default and separately scoped local review."""

from __future__ import annotations

import json
import re
import secrets
import sys
import time
import webbrowser
from contextlib import ExitStack
from http import HTTPStatus
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, HTTPServer
from importlib.resources import files
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

from . import reconcile

SESSION_SECONDS = 3600
REVIEW_SECONDS = 900
_CSP = (
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; "
    "img-src 'self'; font-src 'none'; object-src 'none'; base-uri 'none'; "
    "frame-ancestors 'none'; form-action 'none'"
)


class _VaultServer(HTTPServer):
    def __init__(
        self,
        db,
        query_api,
        *,
        review_mode=False,
        demo_mode=False,
        review_api=None,
        bank_api=None,
        coverage_api=None,
        answer_api=None,
        apple_available=False,
        ocr_api=None,
        bank_connections=None,
        vault_error=(),
    ):
        self.db = db
        self.query_api = query_api
        self.review_mode = review_mode
        self.demo_mode = demo_mode
        self.coverage_api = coverage_api
        self.answer_api, self.apple_available = answer_api, apple_available
        self.ocr_api = ocr_api
        self.bank_connections = bank_connections
        self.review_api, self.bank_api, self.vault_error = (
            review_api,
            bank_api,
            vault_error,
        )
        from .reply_viewer import ReplyViewer

        self.reply = ReplyViewer()
        self.review_account = None
        self.review_token = None
        self.review_activated_at = None
        self.bootstrap = secrets.token_urlsafe(32)
        self.session = secrets.token_urlsafe(32)
        self.interview_receipt_key = secrets.token_bytes(32)
        self.activated_at = None
        super().__init__(("127.0.0.1", 0), _Handler)
        self.origin = f"http://127.0.0.1:{self.server_port}"
        self.authority = f"127.0.0.1:{self.server_port}"
        self.cookie_name = f"sm_local_vault_{self.server_port}"
        self.assets = {
            "/": ("index.html", "text/html; charset=utf-8"),
            "/viewer.js": ("viewer.js", "text/javascript; charset=utf-8"),
            "/viewer.css": ("viewer.css", "text/css; charset=utf-8"),
            "/review.js": ("review.js", "text/javascript; charset=utf-8"),
            "/compiler-pass.js": ("compiler-pass.js", "text/javascript; charset=utf-8"),
            "/curation.js": ("curation.js", "text/javascript; charset=utf-8"),
            "/interview.js": ("interview.js", "text/javascript; charset=utf-8"),
            "/reply.js": ("reply.js", "text/javascript; charset=utf-8"),
            "/changes.js": ("changes.js", "text/javascript; charset=utf-8"),
            "/attachments.js": ("attachments.js", "text/javascript; charset=utf-8"),
            "/bank-connect.js": ("bank-connect.js", "text/javascript; charset=utf-8"),
            "/icon.svg": ("icon.svg", "image/svg+xml"),
            "/tideway.webp": ("tideway.webp", "image/webp"),
        }

    def service_actions(self):
        self.reply.expire()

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
            elif parsed.path == "/api/capabilities":
                payload = {
                    "reviewMode": self.server.review_mode,
                    "reviewDurationSeconds": REVIEW_SECONDS,
                    "demoInterview": self.server.demo_mode,
                    "appleBankAsk": self.server.apple_available,
                    "appleImageText": bool(
                        self.server.ocr_api and self.server.ocr_api.available()
                    ),
                    "localBankConnections": self.server.bank_connections is not None,
                }
            elif parsed.path == "/api/bank-link":
                name = params.get("name", [""])[0]
                if not account or not isinstance(name, str) or not 1 <= len(name) <= 80:
                    raise ValueError("Choose one named bank")
                payload = {
                    "connection": self.server.bank_connections.status(account, name)
                    if self.server.bank_connections
                    else None
                }
            elif parsed.path in ("/api/attachments", "/api/attachment-image"):
                if not self.server.ocr_api or not account:
                    raise ValueError("Image inspection unavailable")
                snapshot = int(params.get("snapshot", ["0"])[0])
                if parsed.path == "/api/attachments":
                    payload = self.server.ocr_api.inventory(
                        self.server.db,
                        account,
                        snapshot,
                        params.get("query", [""])[0],
                        int(params.get("limit", ["30"])[0]),
                        int(params.get("offset", ["0"])[0]),
                    )
                else:
                    image, proof = self.server.ocr_api.read_image(
                        self.server.db, account, snapshot, params.get("member", [""])[0]
                    )
                    self._send(200, image, "image/" + proof["format"])
                    return
            elif parsed.path == "/api/candidate":
                payload = {
                    "candidate": self.server.review_api.get_candidate(
                        self.server.db, account, params.get("id", [""])[0]
                    )
                }
            elif parsed.path == "/api/coverage":
                payload = {
                    "coverage": self.server.coverage_api.coverage_report(
                        self.server.db, account
                    )
                }
            elif parsed.path in (
                "/api/candidates",
                "/api/banks",
                "/api/bank-items",
                "/api/review/history",
                "/api/coverage-items",
            ):
                limit, offset = (
                    int(params.get("limit", ["30"])[0]),
                    int(params.get("offset", ["0"])[0]),
                )
                if not 1 <= limit <= 100 or not 0 <= offset <= 2_147_483_647:
                    raise ValueError("Invalid page")
                if parsed.path == "/api/review/history":
                    payload = {
                        "history": self.server.review_api.review_history(
                            self.server.db,
                            account,
                            params.get("id", [""])[0],
                            limit,
                            offset,
                        )
                    }
                elif parsed.path == "/api/coverage-items":
                    payload = {
                        "items": self.server.coverage_api.coverage_items(
                            self.server.db,
                            account,
                            params.get("reason", [""])[0],
                            limit,
                            offset,
                        )
                    }
                elif parsed.path == "/api/candidates":
                    payload = {
                        "candidates": self.server.review_api.candidates(
                            self.server.db,
                            account,
                            params.get("status", ["pending"])[0],
                            limit,
                            offset,
                        )
                    }
                elif parsed.path == "/api/banks":
                    payload = {
                        "banks": self.server.bank_api.list_banks(
                            self.server.db, account
                        )
                    }
                else:
                    payload = {
                        "items": self.server.bank_api.list_bank_items(
                            self.server.db,
                            account,
                            params.get("name", [""])[0],
                            limit,
                            offset,
                        )
                    }
            elif parsed.path == "/api/conversations":
                limit, offset = (
                    int(params.get("limit", ["30"])[0]),
                    int(params.get("offset", ["0"])[0]),
                )
                if not 1 <= limit <= 100 or not 0 <= offset <= 2_147_483_647:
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
                options = {
                    key: params[key][0]
                    for key in ("from_date", "through_date", "match", "provider", "role")
                    if key in params
                }
                if "at_snapshot" in params:
                    snapshot = int(params["at_snapshot"][0])
                    if not 1 <= snapshot <= 2**63 - 1:
                        raise ValueError("Invalid snapshot")
                    options["at_snapshot"] = snapshot
                payload = {
                    "results": queries.search(
                        self.server.db,
                        account,
                        query,
                        limit=50,
                        include_alternates=params.get("alternates", ["0"])[0] == "1",
                        include_hidden=params.get("hidden", ["0"])[0] == "1",
                        **options,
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
            elif parsed.path == "/api/changes":
                payload = reconcile.version_changes(
                    self.server.db,
                    account,
                    int(params.get("version", [""])[0]),
                    offset=int(params.get("offset", ["0"])[0]),
                    review_offset=int(params.get("review_offset", ["0"])[0]),
                    include_alternates=params.get("alternates", ["0"])[0] == "1",
                    include_hidden=params.get("hidden", ["0"])[0] == "1",
                )
            elif parsed.path == "/api/carry-forward":
                candidate = params.get("candidate", [""])[0]
                if not re.fullmatch(r"evidence_[a-f0-9]{64}", candidate):
                    raise ValueError("Invalid candidate")
                payload = reconcile.carry_forward(
                    self.server.db,
                    account,
                    int(params.get("version", [""])[0]),
                    candidate,
                )
            elif parsed.path == "/api/evidence":
                ref = params.get("ref", [""])[0]
                if len(ref) > 4096:
                    raise ValueError("Reference too long")
                parts = ref.split("/")
                if not account or len(parts) != 4 or unquote(parts[1]) != account:
                    raise ValueError("Evidence account mismatch")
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
        path = urlsplit(self.path).path
        if path == "/api/interview":
            self._interview()
            return
        if path == "/api/bank-link/revoke":
            self._revoke_bank_link()
            return
        if path == "/api/attachment-ocr":
            self._attachment_ocr()
            return
        if path in ("/api/bank-ask", "/api/interview-answer"):
            self._bank_ask(interview=path == "/api/interview-answer")
            return
        if path != "/session":
            self._review_post(path)
            return
        try:
            body = self._body(1024)
            secret = body.get("secret")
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

    def _body(self, maximum):
        lengths = self.headers.get_all("Content-Length", [])
        if (
            len(lengths) != 1
            or self.headers.get("Transfer-Encoding")
            or self.headers.get_content_type() != "application/json"
        ):
            raise ValueError("Invalid body")
        length = int(lengths[0])
        if not 1 <= length <= maximum:
            raise ValueError("Invalid body size")
        body = json.loads(self.rfile.read(length))
        if not isinstance(body, dict):
            raise TypeError("Expected object")
        return body

    def _interview(self):
        from .interview import viewer_interview

        if not self._authenticated():
            return
        try:
            if urlsplit(self.path).query:
                raise ValueError("Unexpected interview query")
            body = self._body(384 * 1024)
            if body.get("action") == "example":
                from .demo import sample_interview

                if not self.server.demo_mode or body != {
                    "action": "example",
                    "account": "Demo",
                }:
                    raise ValueError("Open the fictional demo notebook.")
                self._json(200, sample_interview(self.server.db))
                return
            self._json(
                200,
                viewer_interview(
                    self.server.db, body, receipt_key=self.server.interview_receipt_key
                ),
            )
        except (ValueError, TypeError, UnicodeError):
            self._json(
                400, {"error": "Choose a bounded interview and valid response files."}
            )
        except Exception as exc:
            message = (
                str(exc)
                if isinstance(exc, self.server.vault_error)
                else "The interview could not be verified."
            )
            self._json(400, {"error": message})

    def _bank_ask(self, *, interview=False):
        if not self._authenticated():
            return
        try:
            if urlsplit(self.path).query:
                raise ValueError("Unexpected bank query")
            body = self._body(8192)
            required = {"account", "name", "question", "engine"}
            if interview:
                required.add("questionId")
            if (
                set(body) != required
                or any(not isinstance(body.get(key), str) for key in body)
                or not 1 <= len(body["account"]) <= 100
                or not 1 <= len(body["name"]) <= 80
                or not 1 <= len(body["question"].strip()) <= 800
                or body["engine"] not in ("lookup", "apple", "apple-semantic")
                or (
                    body["engine"].startswith("apple")
                    and not self.server.apple_available
                )
            ):
                raise ValueError("Choose a bank and bounded local question")
            if interview:
                from .banks import _get_bank
                from .interview import QUESTION_ID, bank_answer_receipt

                if not QUESTION_ID.fullmatch(body["questionId"]):
                    raise ValueError("Choose a short interview question identifier")
                bank_id = _get_bank(self.server.db, body["account"], body["name"])["id"]
            result = self.server.answer_api.ask_bank(
                self.server.db,
                body["account"],
                body["name"],
                body["question"],
                engine=body["engine"],
                limit=5,
            )
            if interview:
                selection = bank_answer_receipt(
                    self.server.interview_receipt_key,
                    body["account"],
                    bank_id,
                    body["questionId"],
                    body["question"],
                    result,
                )
                memory = next(iter(result["memories"]), None)
                result = {
                    "engine": result["engine"],
                    "selection": selection,
                    "wording": memory["text"] if memory is not None else None,
                }
            self._json(200, result)
        except (ValueError, TypeError, UnicodeError):
            self._json(
                400,
                {
                    "error": "Choose one local bank, a question of 1–800 characters, and an available local method."
                },
            )
        except Exception as exc:  # noqa: BLE001 - keep provider/SQL diagnostics private.
            message = (
                str(exc)
                if isinstance(exc, self.server.vault_error)
                else "Unable to read approved wording from this bank."
            )
            self._json(400, {"error": message})

    def _attachment_ocr(self):
        if not self._authenticated():
            return
        try:
            body = self._body(8192)
            if (
                urlsplit(self.path).query
                or not self.server.ocr_api
                or set(body) != {"account", "snapshot", "member"}
                or not isinstance(body["account"], str)
                or not 1 <= len(body["account"]) <= 100
                or type(body["snapshot"]) is not int
                or body["snapshot"] < 1
                or not isinstance(body["member"], str)
                or not 1 <= len(body["member"]) <= 1024
            ):
                raise ValueError("Choose one local image")
            result = self.server.ocr_api.recognize(
                self.server.db, body["account"], body["snapshot"], body["member"]
            )
            # Compilation/recognition can outlast a local session; do not release
            # results after its deadline, even though no database write took place.
            if not self._authenticated():
                return
            self._json(200, result)
        except (ValueError, TypeError, UnicodeError):
            self._json(
                400,
                {"error": "Choose one selected account, snapshot and PNG/JPEG member."},
            )
        except Exception as exc:  # noqa: BLE001 - do not expose private SQL/native diagnostics.
            message = (
                str(exc)
                if isinstance(exc, self.server.vault_error)
                else "Unable to recognize this local image."
            )
            self._json(400, {"error": message})

    def _revoke_bank_link(self):
        # Ending disclosure must remain possible after the editing grant expires.
        if not self._authenticated():
            return
        try:
            body = self._body(4096)
            if (
                urlsplit(self.path).query
                or not self.server.bank_connections
                or set(body) != {"account", "name", "id"}
                or any(
                    not isinstance(body[key], str) or not 1 <= len(body[key]) <= 100
                    for key in body
                )
            ):
                raise ValueError("Choose one bank connection")
            self._json(
                200,
                {
                    "connection": self.server.bank_connections.revoke(
                        body["account"], body["name"], body["id"]
                    )
                },
            )
        except (ValueError, TypeError, UnicodeError):
            self._json(
                400, {"error": "Choose the current account, bank and connection."}
            )
        except Exception:  # noqa: BLE001 - this boundary exposes no socket/SQL diagnostics.
            self._json(400, {"error": "Could not revoke that local bank connection."})

    def _review_post(self, path):
        if not self.server.review_mode:
            self._json(405, {"error": "This viewer is read-only."})
            return
        if not self._authenticated():
            return
        allowed = {
            "/api/review/confirm",
            "/api/review/lock",
            "/api/review/local-reply",
            "/api/review/compile",
            "/api/review/compiler-pass",
            "/api/review/suggest",
            "/api/review/decide",
            "/api/review/select-excerpt",
            "/api/review/correct",
            "/api/review/carry-forward",
            "/api/banks/create",
            "/api/banks/add",
            "/api/banks/remove",
            "/api/bank-link/start",
        }
        if path not in allowed:
            self._json(405, {"error": "Unknown local review operation."})
            return
        try:
            body = self._body(32768)
            account = body.get("account")
            if not isinstance(account, str) or not account or len(account) > 100:
                raise ValueError("Invalid account")
            if urlsplit(self.path).query:
                raise ValueError("Unexpected query")
            if path == "/api/review/confirm":
                accounts = {
                    s["account"]
                    for s in self.server.query_api.list_snapshots(self.server.db)
                }
                if (
                    set(body) != {"account", "confirmation"}
                    or body.get("confirmation") != account
                    or account not in accounts
                ):
                    raise ValueError("Confirm selected account")
                self.server.reply.clear()
                if self.server.bank_connections and self.server.review_account:
                    self.server.bank_connections.revoke_account(
                        self.server.review_account
                    )
                self.server.review_account = account
                self.server.review_token = secrets.token_urlsafe(32)
                self.server.review_activated_at = time.monotonic()
                self._json(
                    200,
                    {
                        "account": account,
                        "reviewToken": self.server.review_token,
                        "durationSeconds": REVIEW_SECONDS,
                    },
                )
                return
            tokens = self.headers.get_all("X-SharedMind-Review", [])
            if (
                len(tokens) != 1
                or not tokens[0].isascii()
                or not self.server.review_token
                or not secrets.compare_digest(tokens[0], self.server.review_token)
                or self.server.review_account != account
                or self.server.review_activated_at is None
                or time.monotonic() - self.server.review_activated_at >= REVIEW_SECONDS
            ):
                self._json(
                    403,
                    {
                        "error": "Confirm local review for this account again before making changes.",
                        "reviewExpired": True,
                    },
                )
                return
            if path == "/api/review/lock":
                self.server.reply.clear()
                if self.server.bank_connections:
                    self.server.bank_connections.revoke_account(account)
                self.server.review_token = None
                self.server.review_account = None
                self.server.review_activated_at = None
                payload = {"ok": True}
            elif path == "/api/review/local-reply":
                payload = self.server.reply.handle(
                    self.server.db,
                    body,
                    min(
                        self.server.review_activated_at + REVIEW_SECONDS,
                        self.server.activated_at + SESSION_SECONDS,
                    ),
                )
            elif path == "/api/bank-link/start":
                if (
                    not self.server.bank_connections
                    or set(body) != {"account", "name", "client"}
                    or not isinstance(body.get("name"), str)
                    or not 1 <= len(body["name"]) <= 80
                    or body.get("client") not in ("claude", "gemini")
                ):
                    raise ValueError("Choose one named bank and local client")
                payload = {
                    "connection": self.server.bank_connections.start(
                        account,
                        body["name"],
                        body["client"],
                        deadline=min(
                            self.server.review_activated_at + REVIEW_SECONDS,
                            self.server.activated_at + SESSION_SECONDS,
                        ),
                    )
                }
            elif path == "/api/review/compiler-pass":
                payload = self._compiler_pass(account, body)
            elif path == "/api/review/compile":
                if (
                    set(body) != {"account", "version"}
                    or type(body.get("version")) is not int
                ):
                    raise ValueError("Choose conversation")
                outcome = self.server.review_api.compile_and_store(
                    self.server.db, account, body["version"]
                )
                # Preview content is fetched only through bounded review pages.
                payload = {
                    "outcome": {
                        "counts": outcome["counts"],
                        "rules_version": outcome.get("rules_version"),
                    }
                }
            elif path == "/api/review/suggest":
                from .suggestions import suggest

                if (
                    set(body) != {"account", "version"}
                    or type(body.get("version")) is not int
                    or not self.server.apple_available
                ):
                    raise ValueError(
                        "Choose a current conversation on a supported Mac."
                    )
                result = suggest(
                    self.server.db,
                    account,
                    body["version"],
                    review_deadline=min(
                        self.server.review_activated_at + REVIEW_SECONDS,
                        self.server.activated_at + SESSION_SECONDS,
                    ),
                )
                payload = {
                    "inspected": len(result["turns"]),
                    "proposed": sum(r["reason"] == "proposed" for r in result["turns"]),
                    "complete": result["complete"],
                }
            elif path == "/api/review/decide":
                if (
                    set(body)
                    - {
                        "account",
                        "candidate",
                        "decision",
                        "title",
                        "text",
                        "expected_revision",
                    }
                    or not isinstance(body.get("candidate"), str)
                    or len(body["candidate"]) > 128
                    or type(body.get("expected_revision")) is not int
                    or body["expected_revision"] < 0
                ):
                    raise ValueError("Choose candidate")
                if body.get("decision") == "kept" and (
                    not isinstance(body.get("title"), str)
                    or not isinstance(body.get("text"), str)
                ):
                    raise ValueError("Review wording")
                payload = {
                    "candidate": self.server.review_api.decide(
                        self.server.db,
                        account,
                        body["candidate"],
                        body.get("decision"),
                        body.get("title"),
                        body.get("text"),
                        expected_revision=body["expected_revision"],
                    )
                }
            elif path == "/api/review/select-excerpt":
                if (
                    set(body) != {"account", "ref", "start", "end", "quote_sha256"}
                    or not isinstance(body.get("ref"), str)
                    or len(body["ref"]) > 4096
                    or type(body.get("start")) is not int
                    or type(body.get("end")) is not int
                    or not isinstance(body.get("quote_sha256"), str)
                    or not re.fullmatch(r"[a-f0-9]{64}", body["quote_sha256"])
                ):
                    raise ValueError("Choose exact source passage")
                payload = {
                    "selection": self.server.review_api.select_excerpt(
                        self.server.db,
                        account,
                        body["ref"],
                        body["start"],
                        body["end"],
                        quote_sha256=body["quote_sha256"],
                    )
                }
            elif path == "/api/review/correct":
                if (
                    set(body)
                    - {
                        "account",
                        "previous",
                        "replacement",
                        "previous_revision",
                        "replacement_revision",
                        "effective_on",
                    }
                    or any(
                        not isinstance(body.get(key), str) or len(body[key]) > 128
                        for key in ("previous", "replacement")
                    )
                    or any(
                        type(body.get(key)) is not int or body[key] < 0
                        for key in ("previous_revision", "replacement_revision")
                    )
                    or (
                        body.get("effective_on") is not None
                        and not isinstance(body["effective_on"], str)
                    )
                ):
                    raise ValueError("Choose two reviewed wordings")
                payload = self.server.review_api.correct(
                    self.server.db,
                    account,
                    body["previous"],
                    body["replacement"],
                    previous_revision=body["previous_revision"],
                    replacement_revision=body["replacement_revision"],
                    effective_on=body.get("effective_on"),
                )
            elif path == "/api/review/carry-forward":
                if (
                    set(body) != {"account", "version", "candidate", "confirmation"}
                    or type(body.get("version")) is not int
                    or not isinstance(body.get("candidate"), str)
                    or not re.fullmatch(r"evidence_[a-f0-9]{64}", body["candidate"])
                    or not isinstance(body.get("confirmation"), str)
                ):
                    raise ValueError(
                        "Choose the reviewed candidate and confirm the exact preview"
                    )
                payload = reconcile.carry_forward(
                    self.server.db,
                    account,
                    body["version"],
                    body["candidate"],
                    confirmation=body["confirmation"],
                )
            elif path == "/api/banks/create":
                if set(body) != {"account", "name"} or not isinstance(
                    body.get("name"), str
                ):
                    raise ValueError("Choose bank name")
                payload = {
                    "bank": self.server.bank_api.create_bank(
                        self.server.db, account, body["name"]
                    )
                }
            else:
                if (
                    set(body)
                    != (
                        {"account", "name", "candidate", "expected_revision"}
                        if path.endswith("/add")
                        else {"account", "name", "candidate"}
                    )
                    or not isinstance(body.get("name"), str)
                    or not isinstance(body.get("candidate"), str)
                    or (
                        path.endswith("/add")
                        and (
                            type(body.get("expected_revision")) is not int
                            or body["expected_revision"] < 0
                        )
                    )
                ):
                    raise ValueError("Choose bank and candidate")
                operation = (
                    self.server.bank_api.add_to_bank
                    if path.endswith("/add")
                    else self.server.bank_api.remove_from_bank
                )
                payload = operation(
                    self.server.db,
                    account,
                    body["name"],
                    body["candidate"],
                    **(
                        {"expected_revision": body["expected_revision"]}
                        if path.endswith("/add")
                        else {}
                    ),
                )
            self._json(200, payload)
        except (ValueError, TypeError, UnicodeError):
            self._json(
                400,
                {
                    "error": "Check the selected account, candidate, bank, and reviewed wording."
                },
            )
        except Exception as exc:  # noqa: BLE001 - hide unexpected SQL/private details at HTTP boundary.
            message = (
                str(exc)
                if isinstance(exc, self.server.vault_error)
                else "Unable to complete this local review operation."
            )
            stale = isinstance(exc, self.server.vault_error) and message in (
                "This review changed. Reload it before saving.",
                "The reviewed wording changed. Reload it before adding it to a bank.",
                "The source version or review changed. Preview again before confirming.",
                "Choose a current version in this account and preview again.",
            )
            self._json(
                409 if stale else 400,
                {"error": message, **({"staleReview": True} if stale else {})},
            )

    def _compiler_pass(self, account, body):
        from . import compiler_pass as passes
        from .database import VaultError

        action = body.get("action")
        if action in ("preview", "start", "batch") and not self.server.apple_available:
            raise VaultError("The on-device suggestion pass requires a supported Mac.")
        db = self.server.db
        deadline = min(
            self.server.review_activated_at + REVIEW_SECONDS,
            self.server.activated_at + SESSION_SECONDS,
        )
        params = set(body) - {"account", "action"}
        if action == "list" and not params:
            return {"passes": passes.list_passes(db, account)}
        if action == "preview" and params == {"spec"}:
            return {"preview": passes.preview(db, account, body["spec"])}
        if action == "start" and params == {"spec", "fingerprint", "id"}:
            return {
                "pass": passes.start(
                    db, account, body["spec"], body["fingerprint"], body["id"],
                    review_deadline=deadline,
                )
            }
        if action == "batch" and params == {"id", "revision"}:
            return {
                "pass": passes.batch(
                    db, account, body["id"], body["revision"], review_deadline=deadline,
                )
            }
        if action == "cancel" and params == {"id", "revision"}:
            return {"pass": passes.cancel(db, account, body["id"], body["revision"])}
        raise VaultError("Choose a valid suggestion pass action.")


def serve(
    db_path: Path,
    passphrase: str,
    *,
    open_browser: bool = True,
    review: bool = False,
    demo_mode: bool = False,
) -> None:
    """Browse read-only by default; review still needs scoped browser consent."""
    from . import bank_answers, banks, coverage, ocr, query
    from . import review as review_api
    from .database import VaultError, open_vault

    with (
        open_vault(Path(db_path), passphrase, readonly=not review) as db,
        ExitStack() as lifecycle,
    ):
        from .bank_connections import BankConnections, supported

        connections = (
            BankConnections(Path(db_path), passphrase)
            if review and supported()
            else None
        )
        if connections:
            lifecycle.callback(connections.close)
        passphrase = ""
        if not review:
            db.execute("PRAGMA query_only=ON")
        server = _VaultServer(
            db,
            query,
            review_mode=review,
            demo_mode=demo_mode,
            review_api=review_api,
            bank_api=banks,
            coverage_api=coverage,
            answer_api=bank_answers,
            apple_available=sys.platform == "darwin",
            ocr_api=ocr,
            bank_connections=connections,
            vault_error=VaultError,
        )
        lifecycle.callback(server.server_close)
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
            f"Local {'review-capable' if review else 'read-only'} vault at {server.origin}. Session lasts one hour. Press Ctrl-C to close.",
            flush=True,
        )
        try:
            server.serve_forever(poll_interval=0.25)
        except KeyboardInterrupt:
            pass
