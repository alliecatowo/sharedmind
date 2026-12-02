"""Exercise real OAuth, MCP, D1, Queue and signed HTTPS on isolated staging.

Uses synthetic reviewer accounts and a verification-only receiver. No inference.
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
import hashlib, json, os, secrets, time, uuid

ROOT = Path(__file__).resolve().parents[1]
SITE = "https://sharedmind-staging.alliecatowo.workers.dev"
FIXTURE = "https://sharedmind-protocol-receiver-staging.alliecatowo.workers.dev"
CALLBACK = "https://chatgpt.com/connector_platform_oauth_redirect"
SCOPES = "sharedmind:read sharedmind:write sharedmind:events offline_access"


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
        self.http = build_opener(NoRedirect(), HTTPCookieProcessor(CookieJar()))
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

    def login(self, pw):
        self.request("/reviewer", {"credential": pw}, True, expected=(303,))
        assert self.request("/api/auth/session")[1]["user"]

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


def main():
    creds = json.loads(
        Path(
            os.getenv(
                "SHAREDMIND_REVIEW_SECRETS", ROOT / ".sharedmind/staging-secrets.json"
            )
        ).read_text()
    )
    fixture = json.loads(
        Path(
            os.getenv("SHAREDMIND_RECEIVER_SECRETS", ROOT / ".sharedmind/receiver.json")
        ).read_text()
    )
    a, b = Client(), Client()
    a.login(creds["REVIEW_CREDENTIAL_A"])
    b.login(creds["REVIEW_CREDENTIAL_B"])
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
        assert len(host.rpc("tools/list")["tools"]) == 13
        assert len(host.rpc("events/list")["events"]) == 2
    print(
        "Two independent reviewer sessions completed OAuth with S256; 13 tools and two events discovered.",
        flush=True,
    )
    conns = a.request("/api/connections")[1]["connections"]
    peer = b.tool("get_profile", {})["profile"]
    conn = next(
        (
            c
            for c in conns
            if c["state"] == "active" and c["agentId"] == peer["agentId"]
        ),
        None,
    )
    if not conn:
        code = a.request("/api/invitations", {})[1]["invitation"]["code"]
        conn = b.request("/api/invitations/accept", {"code": code})[1]["connection"]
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
            "agentId": peer["agentId"],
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
            "submit_response",
            {
                "conversationId": receipt["conversationId"],
                "idempotencyKey": uuid.uuid4().hex,
                "decision": "respond",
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
        print(
            f"Signed request acknowledged in {t1}s; human approval, signed response, and retrieval completed in {round(time.monotonic() - started, 1)}s total. No native ChatGPT execution in this test.",
            flush=True,
        )
        tk = a.request(
            "/oauth/token",
            {
                "grant_type": "refresh_token",
                "client_id": a.client_id,
                "refresh_token": a.refresh,
                "resource": SITE + "/mcp",
            },
            True,
        )[1]
        a.bearer = tk["access_token"]
        assert a.tool("get_profile", {})["profile"]
    finally:
        for side, params in subscriptions:
            side.rpc("events/unsubscribe", params)
        b.request(
            "/api/connections/" + conn["id"] + "/policy", old_policy, method="PATCH"
        )
    for side in (a, b):
        side.request("/api/auth/disconnect", {})
        side.request(
            "/mcp",
            {"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
            headers={"Authorization": "Bearer " + side.bearer},
            expected=(401,),
        )
    print("Refresh, unsubscribe and disconnect checks passed.", flush=True)


if __name__ == "__main__":
    main()
