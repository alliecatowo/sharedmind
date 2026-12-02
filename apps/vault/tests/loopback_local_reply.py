"""Drive a genuine foreground CLI against synthetic Hono/SQLite exchange routes."""

import http.client
import json
import os
import pty
import re
import secrets
import select
import signal
import sys
import tempfile
from pathlib import Path
from time import monotonic
from urllib.parse import parse_qs, urlencode, urlsplit

from sharedmind_vault.demo import seed


class Browser:
    def __init__(self, config):
        self.origin = config["origin"]
        self.port = urlsplit(self.origin).port
        self.config = config

    def request(self, user, path, data=None, *, form=False):
        headers = {"Cookie": self.config[user]}
        body = None
        method = "GET"
        if data is not None:
            method = "POST"
            headers["Origin"] = self.origin
            headers["Content-Type"] = (
                "application/x-www-form-urlencoded" if form else "application/json"
            )
            body = urlencode(data) if form else json.dumps(data)
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            connection.request(method, path, body, headers)
            response = connection.getresponse()
            return response.status, response.read(128 * 1024).decode("utf-8")
        finally:
            connection.close()


def until(terminal, marker):
    deadline = monotonic() + 10
    data = bytearray()
    while monotonic() < deadline:
        if not select.select([terminal], [], [], max(0, deadline - monotonic()))[0]:
            break
        try:
            incoming = os.read(terminal, 4096)
        except OSError:
            break
        data.extend(incoming)
        if marker in data:
            return bytes(data)
        if not incoming:
            break
    raise RuntimeError(
        "CLI stopped before the expected prompt: " + marker.decode("utf-8")
    )


def send(terminal, line):
    os.write(terminal, line.encode("utf-8") + b"\n")


def release_synthetic_reply(browser, draft, sender_path, wording, *, revoke, subject):
    path = "/api/approvals/" + draft["id"]
    assert browser.request("alice", path, {"decision": "approve"})[0] == 404
    if revoke:
        status, _ = browser.request(
            "bob",
            "/local-reply",
            {
                "exchange": draft["conversationId"],
                "subject": subject,
                "decision": "revoke",
            },
            form=True,
        )
        assert status == 200
        assert browser.request("bob", path, {"decision": "approve"})[0] == 404
        assert wording not in browser.request("alice", sender_path)[1]
        return
    assert browser.request("bob", path, {"decision": "approve"})[0] == 200
    status, released = browser.request("alice", sender_path)
    assert status == 200
    [request, response] = json.loads(released)["conversation"]["messages"]
    assert request["kind"] == "request"
    assert (response["kind"], response["text"]) == ("response", wording)


def run_synthetic_reply(
    config, fixture, *, browser=None, revoke=False, test_loopback=True
):
    conversation_id = config["conversationId"]
    subject = config.get("recipientId", "bob")
    browser = browser or Browser(config)
    secret = secrets.token_urlsafe(32)
    vault = seed(fixture, secret)
    exchange_url = browser.origin + "/conversation/?id=" + conversation_id
    sender_path = "/api/conversations/" + conversation_id
    pid, terminal = pty.fork()
    if pid == 0:
        args = [
            sys.executable,
            "-m",
            "sharedmind_vault.cli",
            "--vault",
            str(vault),
            "reply",
            "Fieldwork",
            "--account",
            "Demo",
            "--exchange",
            exchange_url,
            "--no-open",
        ]
        if test_loopback:
            args.append("--allow-loopback-test")
        os.execv(sys.executable, args)
    child_exited = False
    try:
        until(terminal, b"Vault passphrase: ")
        send(terminal, secret)
        invitation = until(terminal, b"Paste the one-use code")
        assert secret.encode() not in invitation
        link = next(
            line
            for line in invitation.decode("utf-8").splitlines()
            if line.startswith(browser.origin)
        )
        fields = {
            key: values[0] for key, values in parse_qs(urlsplit(link).query).items()
        }
        assert fields.pop("exchange") == conversation_id
        status, page = browser.request("bob", "/local-reply?" + urlsplit(link).query)
        assert (
            status == 200 and "(@" + config.get("senderHandle", "alice") + ")" in page
        )
        started = monotonic()
        status, consent = browser.request(
            "bob",
            "/local-reply",
            {
                **fields,
                "exchange": conversation_id,
                "subject": subject,
                "decision": "authorize",
            },
            form=True,
        )
        assert status == 200
        match = re.search(
            r'<pre id="local-reply-code">([A-Za-z0-9_-]{43})</pre>', consent
        )
        assert match is not None
        code = match.group(1)
        send(terminal, code)
        request = until(terminal, b"Choose a reviewed note by number")
        assert b"Tideway field notebook use?" in request
        assert code.encode() not in request
        send(terminal, "1")
        preview = until(terminal, b"Type PROPOSE")
        assert config["wording"].encode() in preview
        preview_seconds = monotonic() - started
        status, before_draft = browser.request("bob", "/api/approvals")
        assert status == 200
        assert not any(
            a["conversationId"] == conversation_id
            for a in json.loads(before_draft)["approvals"]
        )
        assert config["wording"] not in browser.request("alice", sender_path)[1]
        started = monotonic()
        send(terminal, "PROPOSE")
        outcome = until(terminal, b"/approvals/")
        assert b"awaiting your approval" in outcome
        proposal_seconds = monotonic() - started
        assert config["wording"] not in browser.request("alice", sender_path)[1]
        status, drafts = browser.request("bob", "/api/approvals")
        assert status == 200
        [draft] = [
            a
            for a in json.loads(drafts)["approvals"]
            if a["conversationId"] == conversation_id
        ]
        assert draft["proposedText"] == config["wording"]
        started = monotonic()
        release_synthetic_reply(
            browser,
            draft,
            sender_path,
            config["wording"],
            revoke=revoke,
            subject=subject,
        )
        release_seconds = monotonic() - started
        _, exit_status = os.waitpid(pid, 0)
        child_exited = True
        assert os.waitstatus_to_exitcode(exit_status) == 0
        return preview_seconds, proposal_seconds, release_seconds
    finally:
        os.close(terminal)
        if not child_exited:
            try:
                os.kill(pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            os.waitpid(pid, 0)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(
        prefix="sharedmind-local-reply-test-"
    ) as directory:
        run_synthetic_reply(json.load(sys.stdin), Path(directory))
