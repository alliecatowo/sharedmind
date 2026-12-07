"""Explicitly exercise the local reply flow on the dedicated staging accounts."""

import argparse
import json
import tempfile
import uuid
from contextlib import ExitStack
from http.cookiejar import CookieJar
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import (
    HTTPCookieProcessor,
    HTTPRedirectHandler,
    ProxyHandler,
    Request,
    build_opener,
)

from loopback_local_reply import run_synthetic_reply

ORIGIN = "https://sharedmind-staging.alliecatowo.workers.dev"
QUESTION = "Which paper should the Tideway field notebook use?"
WORDING = "Use waterproof paper for the Tideway field notebook."
EXPECTED_USERS = {"alice": "probe-alpha", "bob": "probe-beta"}
CREDENTIALS = {"alice": "PROBE_CREDENTIAL_A", "bob": "PROBE_CREDENTIAL_B"}
VERSION_HEADER = "X-SharedMind-Version"


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


class StagingBrowser:
    origin = ORIGIN

    def __init__(self, expected_worker_version):
        self.expected_worker_version = str(expected_worker_version)
        self.clients = {
            name: build_opener(
                ProxyHandler({}), NoRedirect(), HTTPCookieProcessor(CookieJar())
            )
            for name in EXPECTED_USERS
        }

    def request(self, user, path, data=None, *, form=False, method=None):
        if not path.startswith("/") or path.startswith("//"):
            raise ValueError("Invalid staging route.")
        headers = {
            "Origin": self.origin,
            "User-Agent": "SharedMind-Synthetic-Local-Reply",
        }
        body = None
        if data is not None:
            headers["Content-Type"] = (
                "application/x-www-form-urlencoded" if form else "application/json"
            )
            body = (urlencode(data) if form else json.dumps(data)).encode()
        request = Request(self.origin + path, data=body, headers=headers, method=method)
        try:
            response = self.clients[user].open(request, timeout=15)
        except HTTPError as error:
            response = error
        with response:
            if response.headers.get(VERSION_HEADER) != self.expected_worker_version:
                raise RuntimeError(
                    f"Staging {path.split('?')[0]} did not return the selected Worker version."
                )
            content = response.read(128 * 1024 + 1)
            if len(content) > 128 * 1024:
                raise RuntimeError("Staging response exceeded the fixture limit.")
            return response.code, content.decode("utf-8")

    def expect(self, user, path, data=None, *, form=False, method=None, status=200):
        code, content = self.request(user, path, data, form=form, method=method)
        if code != status:
            raise RuntimeError(f"Staging {path.split('?')[0]} returned HTTP {code}.")
        return content

    def api(self, user, path, data=None, *, method=None, status=200):
        return json.loads(self.expect(user, path, data, method=method, status=status))


def cancel_unsettled(browser, conversation):
    path = "/api/conversations/" + conversation
    current = browser.api("alice", path)["conversation"]
    if current["state"] in {
        "queued",
        "event_delivered",
        "awaiting_response",
        "awaiting_approval",
        "failed",
    }:
        browser.api("alice", path + "/cancel", {})


def check_staging(credential_path, expected_worker_version):
    browser = StagingBrowser(expected_worker_version)
    for user in EXPECTED_USERS:
        browser.expect(user, "/health")
    credentials = json.loads(credential_path.read_text())
    with ExitStack() as cleanup:
        for user, expected in EXPECTED_USERS.items():
            browser.expect(
                user,
                "/reviewer",
                {"credential": credentials[CREDENTIALS[user]]},
                form=True,
                status=303,
            )
            cleanup.callback(browser.api, user, "/api/auth/logout", {})
            session = browser.api(user, "/api/auth/session")["user"]
            if not session or session["id"] != expected:
                raise RuntimeError(
                    "The fixture requires the two dedicated staging probe accounts."
                )
        del credentials
        sender = browser.api("alice", "/api/profile")["profile"]
        peer = browser.api("bob", "/api/profile")["profile"]
        conns = browser.api("alice", "/api/connections")["connections"]
        connection = next(
            (
                item
                for item in conns
                if item["state"] == "active" and item["agentId"] == peer["agentId"]
            ),
            None,
        )
        if connection is None:
            invite = browser.api("alice", "/api/invitations", {}, status=201)[
                "invitation"
            ]
            preview = browser.api("bob", "/api/invitations/preview", {"code": invite["code"]})
            connection = browser.api("bob", "/api/invitations/accept", {
                "code": invite["code"], "expectedInviter": preview["inviter"], "expectedUserId": peer["userId"],
            })["connection"]
            cleanup.callback(
                browser.api,
                "alice",
                "/api/connections/" + connection["id"] + "/revoke",
                {},
            )
        connection_path = "/api/connections/" + connection["id"]
        policy = browser.api("bob", connection_path)["connection"]["policy"]
        if policy["hobbies"] == "deny":
            browser.api(
                "bob",
                connection_path + "/policy",
                {**policy, "hobbies": "approval"},
                method="PATCH",
            )
            cleanup.callback(
                browser.api, "bob", connection_path + "/policy", policy, method="PATCH"
            )

        for revoke in (False, True):
            receipt = browser.api(
                "alice",
                "/api/conversations",
                {
                    "agentId": peer["agentId"],
                    "topic": "hobbies",
                    "question": QUESTION,
                    "idempotencyKey": uuid.uuid4().hex,
                },
                status=202,
            )["receipt"]
            conversation = receipt["conversationId"]
            cleanup.callback(cancel_unsettled, browser, conversation)
            with tempfile.TemporaryDirectory(
                prefix="sharedmind-staging-vault-"
            ) as directory:
                preview, proposal, resolution = run_synthetic_reply(
                    {
                        "conversationId": conversation,
                        "recipientId": EXPECTED_USERS["bob"],
                        "senderHandle": sender["handle"],
                        "wording": WORDING,
                    },
                    Path(directory),
                    browser=browser,
                    revoke=revoke,
                    test_loopback=False,
                )
            outcome = (
                "Revoked draft remained unreleased"
                if revoke
                else "Owner approved and sender received exact wording"
            )
            print(
                f"{outcome}. Consent to preview {preview:.2f}s. Proposal {proposal:.2f}s. Resolution {resolution:.2f}s.",
                flush=True,
            )
    print(
        "Closed the synthetic site sessions and canceled any open trial exchanges.",
        flush=True,
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--credentials-file", required=True, type=Path)
    parser.add_argument("--expected-worker-version", required=True, type=uuid.UUID)
    args = parser.parse_args()
    check_staging(args.credentials_file, args.expected_worker_version)
