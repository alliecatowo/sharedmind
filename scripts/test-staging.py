"""Exercise real OAuth, MCP, D1, Queue and signed HTTPS on isolated staging.

Uses dedicated protocol probe accounts and a verification-only receiver. No inference.
Credentials stay in process memory. Expected input filenames are ignored by git.
"""

from pathlib import Path
from urllib.parse import urlencode, urlsplit, parse_qs
from urllib.request import (
    build_opener,
    Request,
    HTTPCookieProcessor,
    HTTPRedirectHandler,
)
from urllib.error import HTTPError
from http.cookiejar import CookieJar
from html.parser import HTMLParser
from base64 import urlsafe_b64encode
import hashlib, json, os, re, secrets, time, uuid

ROOT = Path(__file__).resolve().parents[1]
SITE = "https://sharedmind-staging.alliecatowo.workers.dev"
FIXTURE = "https://sharedmind-protocol-receiver-staging.alliecatowo.workers.dev"
CALLBACK = "https://chatgpt.com/connector_platform_oauth_redirect"
SCOPES = "sharedmind:read sharedmind:write sharedmind:events offline_access"


def check_schema_patterns(schema):
    if isinstance(schema, list):
        for child in schema:
            check_schema_patterns(child)
    elif isinstance(schema, dict):
        for key, child in schema.items():
            if key == "pattern":
                re.compile(child)
            else:
                check_schema_patterns(child)


def mcp_response_metadata(response):
    mime = response.headers.get("Content-Type", "").partition(";")[0].strip().lower()
    ray = response.headers.get("CF-Ray", "").strip()
    mime = mime if re.fullmatch(r"[a-z0-9_.+-]{1,48}/[a-z0-9_.+-]{1,48}", mime) else "unknown"
    ray = ray if re.fullmatch(r"[0-9a-fA-F]{12,40}(?:-[A-Z0-9]{3,6})?", ray) else "unknown"
    return f"HTTP {response.code}, content type {mime}, CF-Ray {ray}"


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


class Fields(HTMLParser):
    def __init__(self):
        super().__init__()
        self.values = {}

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "input" and "name" in a:
            self.values[a["name"]] = a.get("value", "")


class Client:
    def __init__(self):
        self.cookies = CookieJar()
        self.http = build_opener(NoRedirect(), HTTPCookieProcessor(self.cookies))
        self.bearer = None

    def request(
        self,
        path,
        data=None,
        form=False,
        headers=None,
        method=None,
        expected=(200, 201, 202),
    ):
        body = (
            None
            if data is None
            else (urlencode(data) if form else json.dumps(data)).encode()
        )
        h = {
            "Content-Type": "application/x-www-form-urlencoded"
            if form
            else "application/json",
            "User-Agent": "SharedMind-Staging-Protocol-Test",
            "Origin": SITE,
            **(headers or {}),
        }
        req = Request(SITE + path, data=body, headers=h, method=method)
        try:
            r = self.http.open(req, timeout=65)
        except HTTPError as e:
            r = e
        if path == "/mcp":
            serving = r.headers.get("X-SharedMind-Version")
            previous = getattr(self, "mcp_version", None)
            if not serving or (previous and serving != previous):
                metadata = mcp_response_metadata(r)
                r.close()
                if not serving:
                    raise RuntimeError(f"MCP response lacked the serving Worker version ({metadata}).")
                raise RuntimeError(f"MCP serving Worker version changed ({metadata}).")
            self.mcp_version = serving
        content = r.read().decode()
        if r.code not in expected:
            detail = (
                content[:180]
                if "/oauth/token" not in path
                else json.loads(content).get(
                    "error_description", "token exchange failed"
                )
            )
            raise RuntimeError(f"{path.split('?')[0]} returned {r.code}: {detail}")
        return r.headers, json.loads(content) if "application/json" in r.headers.get(
            "Content-Type", ""
        ) else content

    def login(self, pw, expected_user_id):
        self.request("/reviewer", {"credential": pw}, True, expected=(303,))
        user = self.request("/api/auth/session")[1]["user"]
        if not user or user["id"] != expected_user_id:
            raise RuntimeError("Use the dedicated staging protocol probe accounts.")

    def authorize(self, client):
        self.client_id = client["client_id"]
        verifier = secrets.token_urlsafe(48)
        challenge = (
            urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
            .decode()
            .rstrip("=")
        )
        state = uuid.uuid4().hex
        query = {
            "response_type": "code",
            "client_id": self.client_id,
            "redirect_uri": CALLBACK,
            "state": state,
            "scope": SCOPES,
            "resource": SITE + "/mcp",
            "code_challenge_method": "S256",
            "code_challenge": challenge,
        }
        url = "/authorize?" + urlencode(query)
        _, html = self.request(url)
        fields = Fields()
        fields.feed(html)
        fields.values["decision"] = "approve"
        redirect, _ = self.request(url, fields.values, True, expected=(302, 303))
        issued = parse_qs(urlsplit(redirect["Location"]).query)
        assert issued["state"] == [state] and issued["iss"] == [SITE]
        _, tk = self.request(
            "/oauth/token",
            {
                "grant_type": "authorization_code",
                "code": issued["code"][0],
                "client_id": self.client_id,
                "redirect_uri": CALLBACK,
                "code_verifier": verifier,
                "resource": SITE + "/mcp",
            },
            True,
        )
        self.bearer = tk["access_token"]
        self.refresh = tk["refresh_token"]

    def revoke_token(self, token, hint):
        self.request(
            "/oauth/token",
            {"token": token, "token_type_hint": hint, "client_id": self.client_id},
            form=True,
            expected=(200,),
        )

    def exchange_refresh(self, expected=(200,)):
        return self.request(
            "/oauth/token",
            {
                "grant_type": "refresh_token",
                "client_id": self.client_id,
                "refresh_token": self.refresh,
                "resource": SITE + "/mcp",
            },
            form=True,
            expected=expected,
        )[1]

    def assert_mcp_rejected(self):
        headers, _ = self.request(
            "/mcp",
            {"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
            headers={
                "Authorization": "Bearer " + self.bearer,
                "Accept": "application/json, text/event-stream",
            },
            expected=(401,),
        )
        assert "Bearer" in headers["WWW-Authenticate"]

    def rpc(self, method, params=None):
        body = {"jsonrpc": "2.0", "id": 1, "method": method}
        if params is not None:
            body["params"] = params
        _, r = self.request(
            "/mcp",
            body,
            headers={
                "Authorization": "Bearer " + self.bearer,
                "Accept": "application/json, text/event-stream",
            },
        )
        if "error" in r:
            raise RuntimeError(f"{method}: {r['error']}")
        return r["result"]

    def tool(self, name, args):
        result = self.rpc("tools/call", {"name": name, "arguments": args})
        if result.get("isError"):
            raise RuntimeError(f"{name}: " + str(result.get("content")))
        return result["structuredContent"]

    def ack(self, event_name, start):
        for _ in range(36):
            rows = self.request("/api/event-diagnostics")[1]["deliveries"]
            if any(
                x["eventType"] == event_name
                and x["acknowledgedAt"]
                and x["eventId"] not in start
                for x in rows
            ):
                return
            time.sleep(2)
        raise RuntimeError(
            "Signed delivery acknowledgment was not observed for " + event_name
        )


def verify_revocation(a, b):
    a.revoke_token(a.bearer, "access_token")
    a.assert_mcp_rejected()
    assert a.request("/api/status")[1]["status"]["oauthAuthorized"]

    pair = a.exchange_refresh()
    a.bearer, a.refresh = pair["access_token"], pair["refresh_token"]
    assert a.tool("get_profile", {})["id"]
    print(
        "RFC 7009 access revocation returned 401 on MCP; the original refresh credential still worked.",
        flush=True,
    )

    a.revoke_token(a.refresh, "refresh_token")
    a.assert_mcp_rejected()
    assert a.exchange_refresh(expected=(400,))["error"] == "invalid_grant"
    assert not a.request("/api/status")[1]["status"]["oauthAuthorized"]
    assert b.tool("get_profile", {})["id"]
    print(
        "RFC 7009 refresh revocation returned 401 on MCP and invalid_grant on refresh. The second account stayed authorized.",
        flush=True,
    )


def verify_vault(owner, peer, connection_id):
    marker = "synthetic-" + uuid.uuid4().hex
    body = {
        "title": "Staging memory access check",
        "text": "The synthetic expedition chose " + marker,
        "source": {"kind": "import", "label": "example.md", "reference": "test only"},
        "idempotencyKey": marker,
    }
    created = owner.request("/api/memories", body)[1]["memory"]
    mid = created["id"]
    path = "/api/memories/" + mid
    peer_args = {"connectionId": connection_id, "memoryId": mid}

    def denied(host, name, args):
        result = host.rpc("tools/call", {"name": name, "arguments": args})
        assert result.get("isError") and marker not in json.dumps(result)

    try:
        assert not created["assistantAccess"] and not created["sharedConnectionIds"]
        assert owner.request("/api/memories", body)[1]["deduplicated"]
        denied(owner, "get_my_memories", {"memoryId": mid})
        denied(peer, "get_shared_memories", peer_args)
        peer.request(path, expected=(404,))
        granted = owner.request(path + "/shares", {
            "revision": created["revision"], "connectionIds": [connection_id], "assistantAccess": True,
        }, method="PUT")[1]["memory"]
        expected = {"id": mid, "title": body["title"], "text": body["text"]}
        exported = owner.request("/api/memories/export")[1]
        assert exported["format"] == "sharedmind.memory-library.v1"
        [entry] = [v for v in exported["memories"] if v["recordId"] == mid]
        assert entry["text"] == body["text"] and entry["source"] == body["source"]
        assert set(entry) == {"recordId", "title", "text", "source", "updatedAt"}
        peer_export = peer.request("/api/memories/export")[1]
        assert mid not in {v["recordId"] for v in peer_export["memories"]}
        preview = "/api/connections/" + connection_id + "/outgoing-memories/connection"
        titles = owner.request(preview)[1]["disclosures"]
        assert any(item["id"] == mid and item["title"] == body["title"] and "text" not in item for item in titles)
        assert owner.request(preview + "/" + mid)[1]["disclosure"]["text"] == body["text"]
        peer.request(preview + "/" + mid, expected=(404,))
        assert owner.request(path + "/access-history")[1]["receipts"] == []
        assert owner.tool("get_my_memories", {"memoryId": mid})["memory"] == expected
        assert peer.tool("get_shared_memories", peer_args)["memory"] == expected
        assert peer.request("/api/connections/" + connection_id + "/shared-memories/" + mid)[1]["memory"] == expected
        receipts = owner.request(path + "/access-history")[1]["receipts"]
        assert sorted((r["scope"], r["channel"]) for r in receipts) == [
            ("connection", "assistant"), ("connection", "website"), ("owner_assistant", "assistant")
        ]
        assert all(r["returnedAt"].endswith("Z") and marker not in json.dumps(r) for r in receipts)
        peer.request(path + "/access-history", expected=(404,))
        assert owner.request(preview + "/" + mid)[1]["disclosure"]["text"] == body["text"]
        assert len(owner.request(path + "/access-history")[1]["receipts"]) == len(receipts)
        edited = owner.request(path, {
            "revision": granted["revision"], "title": body["title"], "text": "Revised privately.",
        }, method="PATCH")[1]["memory"]
        assert not edited["assistantAccess"] and not edited["sharedConnectionIds"]
        owner.request(preview + "/" + mid, expected=(404,))
        denied(owner, "get_my_memories", {"memoryId": mid})
        denied(peer, "get_shared_memories", peer_args)
    finally:
        owner.request(path, method="DELETE")
    owner.request(path, expected=(404,))
    print("Verified private import, owner preview without receipts, three scoped authorized return receipts, withdrawal on edit, and deletion.", flush=True)


def verify_workspace(owner, peer, connection_id):
    # These accounts are reserved protocol fixtures. Reuse one bank/topic across runs.
    banks = owner.request("/api/memory-banks")[1]["banks"]
    previous_default = next((bank["id"] for bank in banks if bank["isDefault"]), None)
    bank = owner.tool("create_memory_bank", {"name": "Protocol field notes", "idempotencyKey": "workspace-probe-bank-v1"})["id"]
    topic = owner.tool("create_message_topic", {"connectionId": connection_id, "label": "Protocol field notes"})["topic"]["id"]
    mine = owner.tool("list_message_topics", {"connectionId": connection_id})["topics"]
    assert any(item["id"] == topic for item in mine)
    assert all(item["id"] != topic for item in peer.tool("list_message_topics", {"connectionId": connection_id})["topics"])
    card = owner.rpc("tools/call", {"name": "review_connection_permissions", "arguments": {"connectionId": connection_id}})
    assert not card.get("isError") and card["structuredContent"]["connectionId"] == connection_id
    assert "proof" not in json.dumps(card["structuredContent"])
    note_id = None
    try:
        owner.tool("set_default_memory_bank", {"bankId": bank})
        args = {"title": "Protocol journal", "text": "Bring a sketchbook for field notes.", "idempotencyKey": str(uuid.uuid4())}
        saved = owner.tool("save_memory", args)
        note_id = saved["id"]
        assert owner.tool("save_memory", args)["id"] == note_id
        note = owner.request("/api/memories/" + note_id)[1]["memory"]
        assert note["bankId"] == bank and not note["sharedConnectionIds"] and not note["assistantAccess"]
        owner.request("/api/memories/" + note_id + "/pin", {"pinned": True, "revision": note["revision"]}, method="PUT")
        assert any(item["id"] == note_id for item in owner.request("/api/memory-board")[1]["memories"])
        assert all(item["id"] != note_id for item in peer.tool("get_memory_board", {"connectionId": connection_id})["memories"])
    finally:
        if note_id:
            owner.request("/api/memories/" + note_id, method="DELETE")
        owner.request("/api/memory-banks/default", {"bankId": previous_default}, method="PUT")
    print("Verified owner-only topic, permission card, default-bank capture, exact retry and private pin isolation.", flush=True)


def verify_exchange_attachment(owner, peer, conversation_id, connection_id):
    wording = "Synthetic exchange keepsake " + uuid.uuid4().hex
    memory = owner.request("/api/memories", {
        "title": "Synthetic exchange note",
        "text": wording,
        "source": {"kind": "manual"},
    })[1]["memory"]
    note_path = "/api/memories/" + memory["id"]
    path = "/api/conversations/" + conversation_id + "/memory-attachments"
    payload = {
        "memoryId": memory["id"],
        "revision": memory["revision"],
        "idempotencyKey": uuid.uuid4().hex,
    }
    try:
        attachment_id = owner.request(path, payload)[1]["attachmentId"]
        retry = owner.request(path, payload)[1]
        assert retry == {"attachmentId": attachment_id, "deduplicated": True}
        args = {"conversationId": conversation_id, "attachmentId": attachment_id}
        expected = {"id": attachment_id, "title": memory["title"], "text": wording}
        assert peer.request(path + "/" + attachment_id)[1]["attachment"] == expected
        assert peer.tool("get_exchange_memories", args)["attachment"] == expected
        assert memory["id"] not in {
            row["id"] for row in peer.tool("get_shared_memories", {"connectionId": connection_id})["memories"]
        }
        assert memory["id"] not in {row["id"] for row in owner.tool("get_my_memories", {})["memories"]}
        headers, export = owner.request("/api/memories/export")
        assert "attachment" in headers["Content-Disposition"]
        assert export["format"] == "sharedmind.memory-library.v1"
        assert next(row for row in export["memories"] if row["recordId"] == memory["id"]) == {
            "recordId": memory["id"], "title": memory["title"], "text": wording,
            "source": memory["source"], "updatedAt": memory["updatedAt"],
        }
        assert memory["id"] not in {
            row["recordId"] for row in peer.request("/api/memories/export")[1]["memories"]
        }
        owner.request(path + "/" + attachment_id, method="DELETE")
        peer.request(path + "/" + attachment_id, expected=(404,))
        owner.request(path, payload, expected=(409,))
        result = peer.rpc("tools/call", {"name": "get_exchange_memories", "arguments": args})
        assert result.get("isError") and wording not in json.dumps(result)
    finally:
        owner.request(note_path, method="DELETE")
    print("Exchange-only attachment, exact read, owner export isolation, and revocation passed for the synthetic exchange.", flush=True)


def main(existing_exchange=False, check_memory_access=False):
    creds = json.loads(
        Path(
            os.getenv(
                "SHAREDMIND_REVIEW_SECRETS", ROOT / ".sharedmind/staging-secrets.json"
            )
        ).read_text()
    )
    a, b = Client(), Client()
    a.login(creds["PROBE_CREDENTIAL_A"], "probe-alpha")
    b.login(creds["PROBE_CREDENTIAL_B"], "probe-beta")
    try:
        check_protocol(a, b, existing_exchange, check_memory_access)
    finally:
        for side in (a, b):
            side.request("/api/auth/disconnect", {})
            if getattr(side, "bearer", None):
                side.assert_mcp_rejected()
    print("Website disconnect checks passed.", flush=True)


def check_protocol(a, b, existing_exchange, check_memory_access):
    _, client = a.request(
        "/oauth/register",
        {
            "client_name": "SharedMind protocol test",
            "redirect_uris": [CALLBACK],
            "token_endpoint_auth_method": "none",
            "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"],
        },
    )
    for host in (a, b):
        host.authorize(client)
        init = host.rpc(
            "initialize",
            {
                "protocolVersion": "2025-03-26",
                "capabilities": {},
                "clientInfo": {"name": "sharedmind-staging-test", "version": "1"},
            },
        )
        assert "events" in init["capabilities"]
        catalog = host.rpc("tools/list")["tools"]
        names = {tool["name"] for tool in catalog}
        assert len(names) == len(catalog), "Duplicate MCP tool registration"
        proposal = next(t for t in catalog if t["name"] == "propose_response")
        assert not proposal["annotations"]["openWorldHint"] and not proposal["annotations"]["destructiveHint"]
        assert set(proposal["inputSchema"]["properties"]) == {"conversationId", "idempotencyKey", "answer"}
        required = {"search", "fetch", "post_channel_turn", "review_pending_messages", "get_my_memories",
                    "get_shared_memories", "get_exchange_memories", "get_memory_board", "list_memory_banks",
                    "create_memory_bank", "file_memory", "set_default_memory_bank", "save_memory", "pin_memory",
                    "review_connection_permissions", "apply_connection_permission", "write_personal_reply",
                    "send_personal_reply", "create_message_topic", "list_message_topics",
                    "review_memory_access", "apply_memory_access", "list_topic_memory_banks", "set_topic_memory_bank"}
        assert required <= names, f"Missing MCP tools: {sorted(required - names)}"
        for tool in catalog:
            check_schema_patterns(tool["inputSchema"])
            check_schema_patterns(tool["outputSchema"])
            policy = tool["securitySchemes"]
            assert policy == tool["_meta"]["securitySchemes"]
            assert policy[0]["type"] == "oauth2"
            scope = "sharedmind:read" if tool["annotations"]["readOnlyHint"] else "sharedmind:write"
            assert policy[0]["scopes"] == [scope]
        assert {e["name"] for e in host.rpc("events/list")["events"]} == {"message.received", "response.received", "project.changed"}
    print(
        f"Two independent probe sessions completed OAuth with S256. They discovered {len(catalog)} tools and three events.",
        flush=True,
    )
    if existing_exchange and check_memory_access:
        peer_id = b.tool("get_profile", {})["id"]
        conn = next((c for c in a.request("/api/connections")[1]["connections"] if c["state"] == "active" and c["agentId"] == peer_id), None)
        if not conn:
            raise RuntimeError("The managed memory check requires an existing accepted probe connection.")
        verify_workspace(a, b, conn["id"])
        verify_vault(a, b, conn["id"])
    if existing_exchange:
        rows = a.tool("list_conversations", {})["conversations"]
        previous = next((row for row in rows if row["direction"] == "outgoing" and row["state"] == "responded"), None)
        if not previous:
            raise RuntimeError("The probe pair needs a completed synthetic exchange for this read smoke.")
        request = {"conversationId": previous["id"]}
        notes = [host.tool("get_conversation", request)["conversation"]["messages"] for host in (a, b)]
        assert any(m["kind"] == "response" and m["text"] for m in notes[0])
        assert [(m["id"], m["text"]) for m in notes[0]] == [(m["id"], m["text"]) for m in notes[1]]
        for host in (a, b):
            host.tool("get_exchange_memories", request)
        for host in (a, b):
            headers, error = host.request("/local-reply?exchange=" + previous["id"], expected=(404,))
            assert headers.get("X-SharedMind-Version") == host.mcp_version
            assert error["error"]["code"] == "not_found"
            _, error = host.request("/local-reply/exchange", expected=(401,))
            assert error["error"]["code"] == "local_grant_required"
        assert a.mcp_version == b.mcp_version
        print("Verified that the deployed local-reply routes reject a finished exchange and require their own grant.", flush=True)
        print("Verified the existing released exchange from both owners and its scoped attachment listing on Worker " + a.mcp_version, flush=True)
        return
    fixture = json.loads(
        Path(
            os.getenv("SHAREDMIND_RECEIVER_SECRETS", ROOT / ".sharedmind/receiver.json")
        ).read_text()
    )
    conns = a.request("/api/connections")[1]["connections"]
    peer = b.tool("get_profile", {})
    conn = next(
        (
            c
            for c in conns
            if c["state"] == "active" and c["agentId"] == peer["id"]
        ),
        None,
    )
    if not conn:
        code = a.request("/api/invitations", {})[1]["invitation"]["code"]
        preview = b.request("/api/invitations/preview", {"code": code})[1]
        conn = b.request("/api/invitations/accept", {
            "code": code, "expectedInviter": preview["inviter"], "expectedUserId": b.request("/api/auth/session")[1]["user"]["id"],
        })[1]["connection"]
    verify_vault(a, b, conn["id"])
    old_policy = b.request("/api/connections/" + conn["id"])[1]["connection"]["policy"]
    subscriptions = []
    try:
        for side, key, event in [
            (a, "A", "response.received"),
            (b, "B", "message.received"),
        ]:
            params = {
                "name": event,
                "arguments": {},
                "delivery": {
                    "mode": "webhook",
                    "url": FIXTURE + "/" + key.lower(),
                    "secret": fixture["CALLBACK_" + key],
                },
                "ttlMs": 900000,
            }
            # A first start may still be provisioning a new Cloudflare container.
            for i in range(4):
                try:
                    result = side.rpc("events/subscribe", params)
                    break
                except RuntimeError as e:
                    if "CallbackEndpointError" not in str(e) and "-32015" not in str(e):
                        raise
                    if i == 3:
                        raise
                    print("Callback cold start; retrying verification.", flush=True)
                    time.sleep(8)
            assert result["id"] == side.rpc("events/subscribe", params)["id"]
            subscriptions.append(
                (
                    side,
                    {
                        "name": event,
                        "arguments": {},
                        "delivery": {"url": params["delivery"]["url"]},
                    },
                )
            )
        print(
            "Signed HTTPS callback challenge and idempotent subscription refresh passed in both directions.",
            flush=True,
        )
        seen = lambda user: {
            r["eventId"]
            for r in user.request("/api/event-diagnostics")[1]["deliveries"]
        }
        a_seen, b_seen = seen(a), seen(b)
        b.request(
            "/api/connections/" + conn["id"] + "/policy",
            {**old_policy, "food": "approval"},
            method="PATCH",
        )
        send = {
            "agentId": peer["id"],
            "topic": "food",
            "idempotencyKey": uuid.uuid4().hex,
        }
        started = time.monotonic()
        receipt = a.tool("send_message", send)["receipt"]
        assert (
            a.tool("send_message", send)["receipt"]["conversationId"]
            == receipt["conversationId"]
        )
        b.ack("message.received", b_seen)
        t1 = round(time.monotonic() - started, 1)
        b.tool("get_message", {"messageId": receipt["messageId"]})
        response = b.tool(
            "propose_response",
            {
                "conversationId": receipt["conversationId"],
                "idempotencyKey": uuid.uuid4().hex,
                "answer": "Synthetic review answer: Thai food.",
            },
        )["receipt"]
        assert response["state"] == "awaiting_approval"
        assert (
            len(
                a.tool(
                    "get_conversation", {"conversationId": receipt["conversationId"]}
                )["conversation"]["messages"]
            )
            == 1
        )
        proposed = next(
            p
            for p in b.request("/api/approvals")[1]["approvals"]
            if p["conversationId"] == receipt["conversationId"]
        )
        b.request("/api/approvals/" + proposed["id"], {"decision": "approve"})
        a.ack("response.received", a_seen)
        conversation = a.tool(
            "get_conversation", {"conversationId": receipt["conversationId"]}
        )["conversation"]
        assert (
            conversation["state"] == "responded" and len(conversation["messages"]) == 2
        )
        found = a.tool("search", {"query": "food"})["results"]
        assert any(item["id"] == receipt["conversationId"] for item in found)
        fetched = a.tool("fetch", {"id": receipt["conversationId"]})
        assert fetched["url"] == SITE + "/conversation/?id=" + receipt["conversationId"]
        assert "Thai food" in fetched["text"]
        print(
            f"Signed request acknowledged in {t1}s; human approval, signed response, and retrieval completed in {round(time.monotonic() - started, 1)}s total. No native ChatGPT execution in this test.",
            flush=True,
        )
        verify_exchange_attachment(a, b, receipt["conversationId"], conn["id"])
    finally:
        for side, params in subscriptions:
            side.rpc("events/unsubscribe", params)
        b.request(
            "/api/connections/" + conn["id"] + "/policy", old_policy, method="PATCH"
        )
    verify_revocation(a, b)


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--existing-exchange", action="store_true",
                        help="Inspect an already released staging exchange with both dedicated probes. Skips sending and subscription changes.")
    parser.add_argument("--check-memory-access", action="store_true",
                        help="With --existing-exchange, create and delete one fictional private note to verify current grants, receipts and owner previews.")
    args = parser.parse_args()
    if args.check_memory_access and not args.existing_exchange:
        parser.error("--check-memory-access is the optional note check for --existing-exchange")
    main(args.existing_exchange, args.check_memory_access)
