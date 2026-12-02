"""In-memory, one-exchange owner review for the local browser viewer."""

import base64
import hashlib
import secrets
import time

from . import banks, local_reply
from .bank_answers import ranked_options
from .bank_mcp import BankReader
from .database import VaultError


class ReplyViewer:
    def __init__(self, *, client_factory=None, clock=time.monotonic):
        self.new_client = client_factory or (
            lambda url: local_reply.HostedReply(local_reply.parse_exchange_url(url))
        )
        self.clock = clock
        self.clear()

    def clear(self):
        self.flow = None

    def expire(self):
        if self.flow and self.clock() >= self.flow["deadline"]:
            self.clear()

    def handle(self, db, body, review_deadline):
        action = body.get("action")
        fields = {
            "begin": {"url"},
            "connect": {"code"},
            "search": {"query"},
            "preview": {"candidate"},
            "send": {"preview"},
            "cancel": set(),
        }
        if not isinstance(action, str) or action not in fields:
            raise VaultError("Choose a local reply action.")
        required = {"action", "account", "bank"} | fields[action]
        if action != "begin":
            required.add("flow")
        if set(body) != required or any(not isinstance(v, str) for v in body.values()):
            raise VaultError("Check the fields for this reply.")
        self.expire()
        account, bank = body["account"], body["bank"]
        if action == "begin":
            if len(body["url"]) > 500:
                raise VaultError("Paste the exact conversation link.")
            bank_id = banks._get_bank(db, account, banks._bank_name(bank))["id"]
            client = self.new_client(body["url"])
            verifier, state = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
            challenge = (
                base64.urlsafe_b64encode(
                    hashlib.sha256(verifier.encode("ascii")).digest()
                )
                .decode("ascii")
                .rstrip("=")
            )
            self.flow = {
                "id": secrets.token_urlsafe(24),
                "account": account,
                "bank": bank,
                "bank_id": bank_id,
                "client": client,
                "verifier": verifier,
                "state": state,
                "deadline": min(review_deadline, self.clock() + 600),
                "options": {},
            }
            return {
                "flow": self.flow["id"],
                "consentUrl": client.consent_url(challenge, state),
            }
        flow = self.flow
        if not flow or (body["flow"], account, bank) != (
            flow["id"],
            flow["account"],
            flow["bank"],
        ):
            raise VaultError("Start a fresh reply from the selected bank.")
        if action == "cancel":
            self.clear()
            return {"cancelled": True}

        reader = BankReader(db, account, flow["bank_id"])
        client = flow["client"]
        if action == "connect":
            if "verifier" not in flow or not local_reply.SECRET.fullmatch(body["code"]):
                raise VaultError("Paste the complete one-use code from SharedMind.")
            token = client.redeem(body["code"], flow["verifier"], flow["state"])
            del flow["verifier"], flow["state"]
            try:
                exchange = client.request(token)
            except Exception:
                self.clear()
                raise
            flow["token"] = token
            query = exchange["question"].strip()[:800]
            return {
                "peer": {k: exchange["peer"][k] for k in ("displayName", "handle")},
                "question": exchange["question"],
                "options": self._options(flow, reader, query) if query else [],
            }
        if "token" not in flow:
            raise VaultError("Connect this exchange before choosing a reply.")
        if action == "search":
            return {"options": self._options(flow, reader, body["query"])}
        if action == "preview":
            selected = flow["options"].get(body["candidate"])
            if selected is None:
                raise VaultError("Choose a note from the latest search in this bank.")
            wording, revision = local_reply.verify_selected_wording(reader, selected)
            preview = secrets.token_urlsafe(24)
            flow["selection"] = (selected, revision, preview, secrets.token_urlsafe(18))
            return {"wording": wording, "preview": preview}
        selection = flow.get("selection")
        if not selection or body["preview"] != selection[2]:
            raise VaultError("Review the exact wording before sending it.")
        selected, revision, _, key = selection
        local_reply.propose_reviewed(
            reader,
            selected,
            revision,
            client,
            flow["token"],
            key,
            deadline=flow["deadline"],
        )
        self.clear()
        return {
            "status": "awaiting_approval",
            "approvalsUrl": client.exchange.origin + "/approvals/",
        }

    def _options(self, flow, reader, query):
        flow.pop("selection", None)
        flow["options"] = {}
        for item in ranked_options(reader, query, 8):
            if local_reply._eligible_wording(item["text"]):
                flow["options"][item["id"]] = item
        return [
            {"id": item["id"], "title": item["title"]}
            for item in flow["options"].values()
        ]
