"""Owner-confirmed proposal from one reviewed bank to one SharedMind exchange."""

from __future__ import annotations

import base64
import hashlib
import http.client
import json
import re
import secrets
import sys
import time
import unicodedata
import warnings
import webbrowser
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass
from getpass import GetPassWarning, getpass
from urllib.parse import parse_qs, urlencode, urlsplit
from uuid import UUID

from . import banks, database
from .bank_answers import ranked_options
from .bank_mcp import BankReader
from .review import candidate_evidence, review_history

HOSTS_BY_ENVIRONMENT = {
    "production": "sharedmind.alliecatowo.workers.dev",
    "staging": "sharedmind-staging.alliecatowo.workers.dev",
}
HOSTS = frozenset(HOSTS_BY_ENVIRONMENT.values())
SECRET = re.compile(r"[A-Za-z0-9_-]{43}")
LIMIT = 128 * 1024
TRANSFER_TIMEOUT_SECONDS = 5
LOCK_WAIT_MILLIS = 1_500


@dataclass(frozen=True, slots=True)
class Exchange:
    origin: str
    conversation_id: str


class _ProposalTransfer:
    def __init__(self, client, connection, token, idempotency_key):
        self.client = client
        self.connection = connection
        self.token = token
        self.idempotency_key = idempotency_key

    def send(self, wording):
        self.client._send(
            self.connection,
            "POST",
            "/local-reply/propose",
            token=self.token,
            data={"wording": wording, "idempotencyKey": self.idempotency_key},
        )

    def receipt(self):
        return self.client._proposal_receipt(self.connection)


def _uuid(value: str) -> str:
    if not isinstance(value, str) or len(value) != 36:
        raise ValueError("invalid exchange ID")
    return str(UUID(value))


def parse_exchange_url(value: str, *, allow_loopback_test=False) -> Exchange:
    try:
        parsed = urlsplit(value)
        query = parse_qs(parsed.query, max_num_fields=1, strict_parsing=True)
        if (
            parsed.fragment
            or parsed.username is not None
            or parsed.password is not None
            or parsed.path not in ("/conversation", "/conversation/")
            or set(query) != {"id"}
            or len(query["id"]) != 1
        ):
            raise ValueError("invalid exchange URL")
        if parsed.scheme == "https" and parsed.netloc in HOSTS:
            return Exchange(f"https://{parsed.netloc}", _uuid(query["id"][0]))
        if (
            allow_loopback_test
            and parsed.scheme == "http"
            and parsed.hostname in ("127.0.0.1", "::1")
            and parsed.port is not None
            and 1 <= parsed.port <= 65535
        ):
            return Exchange(f"http://{parsed.netloc}", _uuid(query["id"][0]))
    except ValueError:
        pass
    raise database.VaultError(
        "Use an exact SharedMind conversation URL for this incoming exchange."
    )


class HostedReply:
    def __init__(self, exchange: Exchange, *, allow_loopback_test=False):
        # This gate also applies when a caller constructs an Exchange directly.
        verify = parse_exchange_url(
            f"{exchange.origin}/conversation/?id={exchange.conversation_id}",
            allow_loopback_test=allow_loopback_test,
        )
        self.exchange = verify
        parsed = urlsplit(verify.origin)
        self.host, self.port = parsed.hostname, parsed.port
        self.connection = (
            http.client.HTTPSConnection
            if parsed.scheme == "https"
            else http.client.HTTPConnection
        )

    def consent_url(self, challenge: str, state: str) -> str:
        query = urlencode(
            {
                "exchange": self.exchange.conversation_id,
                "challenge": challenge,
                "state": state,
            }
        )
        return self.exchange.origin + "/local-reply?" + query

    @staticmethod
    def _transport_error(path):
        if path == "/local-reply/propose":
            return database.VaultError(
                "The proposal outcome is unclear. Check SharedMind Approvals before retrying."
            )
        return database.VaultError("Could not reach the selected SharedMind exchange.")

    def _send(self, connection, method, path, *, token=None, data=None):
        headers = {"Accept": "application/json"}
        if token:
            headers["Authorization"] = "Bearer " + token
        body = None
        if data is not None:
            body = database.encode(data).encode("utf-8")
            headers["Content-Type"] = "application/json"
        try:
            connection.request(method, path, body=body, headers=headers)
        except (OSError, http.client.HTTPException) as error:
            raise self._transport_error(path) from error

    def _receive(self, connection, path, expected) -> dict:
        try:
            response = connection.getresponse()
            status = response.status
            raw = response.read(LIMIT + 1)
        except (OSError, http.client.HTTPException) as error:
            raise self._transport_error(path) from error
        if status == 401:
            raise database.VaultError(
                "Local authorization is invalid, expired, or revoked. Reopen the exchange to retry."
            )
        if status in (403, 404, 409):
            raise database.VaultError(
                "This exchange no longer accepts this reply. Check its connection, policy, and current status."
            )
        if status != expected or len(raw) > LIMIT:
            raise database.VaultError(
                "SharedMind did not return a usable result. Check the exchange or Approvals before retrying."
            )
        try:
            result = json.loads(raw)
        except (ValueError, UnicodeError) as error:
            raise database.VaultError(
                "SharedMind returned an unreadable result."
            ) from error
        if not isinstance(result, dict):
            raise database.VaultError("SharedMind returned an incomplete result.")
        return result

    def _request(self, method, path, expected, *, token=None, data=None) -> dict:
        connection = self.connection(self.host, self.port, timeout=15)
        try:
            self._send(connection, method, path, token=token, data=data)
            return self._receive(connection, path, expected)
        finally:
            connection.close()

    def redeem(self, code, verifier, state) -> str:
        result = self._request(
            "POST",
            "/local-reply/token",
            200,
            data={"code": code, "verifier": verifier, "state": state},
        )
        token = result.get("accessToken")
        if (
            result.get("conversationId") != self.exchange.conversation_id
            or not isinstance(token, str)
            or not SECRET.fullmatch(token)
        ):
            raise database.VaultError(
                "The authorization does not match the exchange you selected."
            )
        return token

    def request(self, token) -> dict:
        result = self._request("GET", "/local-reply/exchange", 200, token=token)
        peer = result.get("peer")
        if (
            result.get("conversationId") != self.exchange.conversation_id
            or not isinstance(result.get("connectionId"), str)
            or not isinstance(result.get("question"), str)
            or not 1 <= len(result["question"]) <= 1200
            or not isinstance(peer, dict)
            or not all(
                isinstance(peer.get(field), str) for field in ("handle", "displayName")
            )
        ):
            raise database.VaultError(
                "SharedMind did not confirm the selected exchange and peer."
            )
        return result

    @contextmanager
    def proposal_transport(self, token, idempotency_key):
        connection = self.connection(
            self.host, self.port, timeout=TRANSFER_TIMEOUT_SECONDS
        )
        # Perform DNS, TCP and TLS before taking the Vault write reservation. A
        # later socket failure must surface instead of reconnecting under it.
        connection.auto_open = 0
        try:
            try:
                connection.connect()
            except (OSError, http.client.HTTPException) as error:
                raise database.VaultError(
                    "Could not connect to the selected SharedMind exchange. No proposal was sent."
                ) from error
            yield _ProposalTransfer(self, connection, token, idempotency_key)
        finally:
            connection.close()

    def _proposal_receipt(self, connection) -> dict:
        result = self._receive(connection, "/local-reply/propose", 202)
        receipt = result.get("receipt")
        if (
            not isinstance(receipt, dict)
            or receipt.get("conversationId") != self.exchange.conversation_id
            or receipt.get("state") != "awaiting_approval"
            or receipt.get("messageId") is not None
        ):
            raise database.VaultError(
                "Review this exchange in SharedMind to confirm the proposal status."
            )
        return receipt


def _display(text: str) -> str:
    # Keep terminal escape sequences and bidi overrides inert, including when
    # peer-supplied wording is pasted into a terminal with bracketed input.
    display = "".join(
        character
        if unicodedata.category(character) not in ("Cc", "Cf", "Cs")
        or character in ("\n", "\t")
        else ascii(character)[1:-1]
        for character in text
    )
    return json.dumps(display, ensure_ascii=False)


def _eligible_wording(text: str) -> bool:
    return (
        bool(text)
        and text == text.strip()
        and not any(unicodedata.category(char) in ("Cf", "Cs") for char in text)
        and not any(ord(char) < 32 and char not in ("\t", "\n") for char in text)
        and len(text.encode("utf-16-le")) <= 2400
    )


def _read_secret(prompt: str) -> str:
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", GetPassWarning)
            return getpass(prompt)
    except (EOFError, GetPassWarning, OSError) as error:
        raise database.VaultError(
            "A private terminal prompt is unavailable."
        ) from error


def verify_selected_wording(
    reader: BankReader, preview: dict, *, expected_revision: int | None = None
) -> tuple[str, int]:
    owns_transaction = not reader.db.in_transaction
    try:
        if owns_transaction:
            reader.db.execute("BEGIN")
        current = reader.read(preview["id"])["memory"]
        if current != preview:
            raise database.VaultError("The bank wording changed after preview.")
        candidate_evidence(reader.db, reader.account, current["id"])
        history = review_history(reader.db, reader.account, current["id"], limit=1)
        revision = history[0]["revision"] if history else 0
        if expected_revision is not None and revision != expected_revision:
            raise database.VaultError("The review revision changed after preview.")
    except database.VaultError as error:
        raise database.VaultError(
            "That bank note changed, was removed, or lost its source. No proposal was sent."
        ) from error
    finally:
        if owns_transaction and reader.db.in_transaction:
            reader.db.rollback()
    return current["text"], revision


def propose_reviewed(
    reader: BankReader,
    selected: dict,
    expected_revision: int,
    client: HostedReply,
    token: str,
    idempotency_key: str,
    *,
    deadline: float | None = None,
) -> dict:
    """Serialize the final wording check and request send with Vault writers."""
    if type(expected_revision) is not int or expected_revision < 0:
        raise database.VaultError(
            "Preview a specific review revision before sending a proposal."
        )
    db = reader.db
    if db.in_transaction:
        raise database.VaultError(
            "Finish the current Vault operation before sending a proposal."
        )
    if db.execute("PRAGMA query_only").fetchone()[0]:
        raise database.VaultError("Open a writable Vault to send this proposal.")
    with client.proposal_transport(token, idempotency_key) as transfer:
        previous_timeout = int(db.execute("PRAGMA busy_timeout").fetchone()[0])
        db.execute(f"PRAGMA busy_timeout={LOCK_WAIT_MILLIS}")
        try:
            try:
                db.execute("BEGIN IMMEDIATE")
            except database.sql.OperationalError as error:
                raise database.VaultError(
                    "Could not reserve the Vault for the final check. Ensure it is writable and try again. No proposal was sent."
                ) from error
            wording, _ = verify_selected_wording(
                reader, selected, expected_revision=expected_revision
            )
            if deadline is not None and time.monotonic() >= deadline:
                raise database.VaultError(
                    "Local reply authorization expired. Start a fresh reply."
                )
            transfer.send(wording)
        finally:
            try:
                if db.in_transaction:
                    db.rollback()
            finally:
                db.execute(f"PRAGMA busy_timeout={previous_timeout}")
        # Waiting on the hosted receipt should never block edits in the Vault.
        return transfer.receipt()


def prepare_reply(
    db,
    account: str,
    bank: str,
    client: HostedReply,
    *,
    transfer_db,
    open_browser=None,
    read_line=input,
    read_secret=_read_secret,
    write=print,
) -> dict | None:
    account = banks._account_label(account)
    bank = banks._bank_name(bank)
    reader = BankReader(db, account, banks._get_bank(db, account, bank)["id"])
    write("Local bank " + _display(bank) + " (" + _display(account) + ")")
    verifier = secrets.token_urlsafe(32)
    state = secrets.token_urlsafe(32)
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    challenge = base64.urlsafe_b64encode(digest).decode("ascii").rstrip("=")
    consent = client.consent_url(challenge, state)
    write("Review this one-exchange authorization in SharedMind.")
    write(consent)
    if open_browser:
        try:
            open_browser(consent)
        except webbrowser.Error:
            pass
    code = read_secret("Paste the one-use code (Enter cancels): ").strip()
    if not code:
        return None
    if not SECRET.fullmatch(code):
        raise database.VaultError("Paste the complete one-use code from SharedMind.")
    access_token = client.redeem(code, verifier, state)
    del code, verifier, state
    exchange = client.request(access_token)
    peer = exchange["peer"]
    write("Incoming exchange " + client.exchange.conversation_id)
    write(
        "From " + _display(peer["displayName"]) + " (@" + _display(peer["handle"]) + ")"
    )
    write("Request " + _display(exchange["question"]))
    options = [
        item
        for item in ranked_options(reader, exchange["question"][:800], 8)
        if _eligible_wording(item["text"])
    ]
    if not options:
        write("This bank has no matching wording eligible for the exchange.")
        return None
    for index, note in enumerate(options, 1):
        write(f"{index}. {_display(note['title'])}  {_display(note['text'])}")
    choice = read_line("Choose a reviewed note by number (Enter cancels): ").strip()
    if not choice:
        return None
    if not re.fullmatch(r"[1-8]", choice) or int(choice) > len(options):
        raise database.VaultError("Choose one of the displayed notes.")
    selected = options[int(choice) - 1]
    preview, revision = verify_selected_wording(reader, selected)
    write("Exact draft for " + _display(peer["displayName"]))
    write(_display(preview))
    action = read_line(
        "Type PROPOSE to request website approval (Enter cancels): "
    ).strip()
    if action != "PROPOSE":
        return None
    transfer_reader = BankReader(transfer_db, reader.account, reader.bank_id)
    receipt = propose_reviewed(
        transfer_reader,
        selected,
        revision,
        client,
        access_token,
        secrets.token_urlsafe(18),
    )
    write("The encrypted draft is awaiting your approval in SharedMind.")
    write(client.exchange.origin + "/approvals/")
    return receipt


def run_local_reply(args) -> int:
    if args.passphrase_stdin or not sys.stdin.isatty():
        raise database.VaultError(
            "Run reply in a foreground terminal with interactive owner confirmation."
        )
    target = parse_exchange_url(
        args.exchange, allow_loopback_test=args.allow_loopback_test
    )
    client = HostedReply(target, allow_loopback_test=args.allow_loopback_test)
    try:
        with ExitStack() as vaults:
            passphrase = _read_secret("Vault passphrase: ")
            try:
                path = args.vault.expanduser().resolve()
                db = vaults.enter_context(
                    database.open_vault(path, passphrase, readonly=True)
                )
                # Opening the read handle first also refuses any legacy schema before
                # the ordinary writable handle can perform a schema migration.
                transfer_db = vaults.enter_context(
                    database.open_vault(path, passphrase)
                )
            finally:
                passphrase = ""
            result = prepare_reply(
                db,
                args.account,
                args.bank,
                client,
                transfer_db=transfer_db,
                open_browser=None if args.no_open else webbrowser.open,
            )
    except KeyboardInterrupt:
        print("Stopped. Check SharedMind Approvals for any pending reply.")
        return 130
    if result is None:
        print("No proposal was sent.")
    return 0
