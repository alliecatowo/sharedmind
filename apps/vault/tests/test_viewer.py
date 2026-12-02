"""Loopback viewer security tests, using synthetic query responses only."""

import contextlib
import http.client
import io
import json
import threading
import time
import unittest
from types import SimpleNamespace

from sharedmind_vault.viewer import REVIEW_SECONDS, SESSION_SECONDS, _VaultServer


class ViewerTests(unittest.TestCase):
    def setUp(self):
        self.calls = []

        def record(name, response):
            def call(db, *args, **kwargs):
                self.calls.append((name, args, kwargs))
                return response

            return call

        queries = SimpleNamespace(
            list_snapshots=record(
                "snapshots",
                [
                    {
                        "account": "Synthetic account",
                        "filename": "synthetic.json",
                        "report": {},
                    },
                    {
                        "account": "Other account",
                        "filename": "other.json",
                        "report": {},
                    },
                ],
            ),
            list_conversations=record(
                "conversations", [{"title": "Synthetic conversation", "version": 1}]
            ),
            search=record(
                "search",
                [{"ref": "smvault:synthetic", "excerpt": "Synthetic source text"}],
            ),
            conversation_nodes=record(
                "conversation", {"nodes": [{"text": "Synthetic turn"}]}
            ),
            read_evidence=record(
                "evidence",
                {"body": "<script>PRIVATE SOURCE</script>", "raw": {"original": True}},
            ),
        )
        reviews = SimpleNamespace(
            candidates=record("candidates", []),
            compile_and_store=record("compile", {"counts": {"candidates": 1}}),
            decide=record("decide", {"review": "kept"}),
        )
        banks = SimpleNamespace(
            list_banks=record("banks", []),
            list_bank_items=record("bank_items", []),
            create_bank=record("create_bank", {"name": "Named bank"}),
            add_to_bank=record("add_bank", {"added": True}),
            remove_from_bank=record("remove_bank", {"removed": True}),
        )
        answers = SimpleNamespace(
            ask_bank=record(
                "ask_bank",
                {"status": "no_matching_words", "engine": "lookup", "memories": []},
            )
        )
        self.server = _VaultServer(
            None, queries, review_api=reviews, bank_api=banks, answer_api=answers
        )
        self.thread = threading.Thread(
            target=self.server.serve_forever,
            kwargs={"poll_interval": 0.01},
            daemon=True,
        )
        self.thread.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.cookie = None

    def request(self, path="/", method="GET", body=None, headers=None):
        connection = http.client.HTTPConnection(
            "127.0.0.1", self.server.server_port, timeout=3
        )
        self.addCleanup(connection.close)
        values = dict(headers or {})
        if self.cookie and "Cookie" not in values:
            values["Cookie"] = self.cookie
        if isinstance(body, dict):
            body = json.dumps(body)
            values.setdefault("Content-Type", "application/json")
        connection.request(method, path, body, values)
        response = connection.getresponse()
        return response.status, dict(response.getheaders()), response.read()

    def unlock(self):
        status, headers, _ = self.request(
            "/session",
            "POST",
            {"secret": self.server.bootstrap},
            {"Origin": self.server.origin},
        )
        self.assertEqual(status, 200)
        self.cookie = headers["Set-Cookie"].split(";")[0]
        return headers

    def test_public_shell_has_no_secret_or_data_and_resources_are_local(self):
        secret = self.server.bootstrap.encode()
        for path in ("/", "/viewer.js", "/review.js", "/viewer.css", "/icon.svg"):
            status, headers, body = self.request(path)
            self.assertEqual(status, 200)
            self.assertEqual(headers["Cache-Control"], "no-store")
            self.assertIn("default-src 'none'", headers["Content-Security-Policy"])
            self.assertIn("frame-ancestors 'none'", headers["Content-Security-Policy"])
            self.assertEqual(headers["Referrer-Policy"], "no-referrer")
            self.assertNotIn(secret, body)
            self.assertNotIn(b"PRIVATE SOURCE", body)
            self.assertNotIn(b"https://", body)
            if path == "/viewer.js":
                self.assertNotIn(b"innerHTML", body)
                self.assertIn(b"textContent", body)
                self.assertLess(
                    body.index(b"history.replaceState"), body.index(b"if (secret)")
                )
        self.assertEqual(self.calls, [])
        self.assertEqual(self.request("/api/snapshots")[0], 401)

    def test_fragment_exchange_needs_origin_secret_and_is_single_use(self):
        secret = self.server.bootstrap
        self.assertEqual(self.request("/session", "POST", {"secret": secret})[0], 403)
        self.assertEqual(
            self.request(
                "/session",
                "POST",
                {"secret": secret},
                {"Origin": "https://evil.example"},
            )[0],
            403,
        )
        self.assertEqual(
            self.request(
                "/session", "POST", {"secret": "wrong"}, {"Origin": self.server.origin}
            )[0],
            403,
        )
        headers = self.unlock()
        self.assertIn("HttpOnly", headers["Set-Cookie"])
        self.assertIn("SameSite=Strict", headers["Set-Cookie"])
        self.assertIn("Path=/", headers["Set-Cookie"])
        self.assertEqual(self.server.bootstrap, "")
        self.assertEqual(
            self.request(
                "/session", "POST", {"secret": secret}, {"Origin": self.server.origin}
            )[0],
            403,
        )
        self.assertEqual(self.request("/api/snapshots")[0], 200)
        self.assertEqual(
            self.request("/api/snapshots", headers={"Cookie": "wrong=session"})[0], 401
        )
        self.server.activated_at = time.monotonic() - SESSION_SECONDS
        self.assertEqual(self.request("/api/snapshots")[0], 401)

    def test_exact_host_rejects_rebinding_and_cross_origin_even_with_session(self):
        self.unlock()
        for host in (
            "evil.example",
            f"localhost:{self.server.server_port}",
            "127.0.0.1",
            f"127.0.0.1:{self.server.server_port}.evil.example",
        ):
            with self.subTest(host=host):
                self.assertEqual(
                    self.request("/api/snapshots", headers={"Host": host})[0], 403
                )
        self.assertEqual(
            self.request("/api/snapshots", headers={"Origin": "null"})[0], 403
        )
        self.assertEqual(self.request("//evil.example/api/snapshots")[0], 403)
        self.assertEqual(self.request("http://evil.example/api/snapshots")[0], 403)
        self.assertFalse(any(name == "snapshots" for name, _, _ in self.calls))

    def test_query_routes_forward_only_bounded_owner_selected_read_parameters(self):
        self.unlock()
        self.assertEqual(
            self.request("/api/conversations?account=Owner&limit=30&offset=60")[0], 200
        )
        self.assertIn(("conversations", ("Owner", 30, 60), {}), self.calls)
        self.assertEqual(
            self.request("/api/search?account=Owner&q=lentils&alternates=1&hidden=1")[
                0
            ],
            200,
        )
        self.assertIn(
            (
                "search",
                ("Owner", "lentils"),
                {"limit": 50, "include_alternates": True, "include_hidden": True},
            ),
            self.calls,
        )
        self.assertEqual(
            self.request("/api/conversation?account=Owner&version=7")[0], 200
        )
        self.assertIn(("conversation", ("Owner", 7), {}), self.calls)
        status, _, body = self.request(
            "/api/evidence?account=Owner&ref=smvault%3Av1/Owner/" + "a" * 64 + "/node"
        )
        self.assertEqual(status, 200)
        self.assertEqual(
            json.loads(body)["evidence"]["body"], "<script>PRIVATE SOURCE</script>"
        )
        self.assertEqual(
            self.request(
                "/api/evidence?account=Owner&ref=smvault%3Av1/Other/"
                + "a" * 64
                + "/node"
            )[0],
            400,
        )
        for path in (
            "/api/conversations?limit=10000",
            "/api/conversation?version=-1",
            "/api/search?at_snapshot=-1",
            "/api/search?at_snapshot=123456789123456789123456789",
            "/api/search?q=" + "x" * 1025,
            "/api/snapshots?x=1&x=2",
            "/api/snapshots?" + "&".join(f"p{i}=x" for i in range(20)),
        ):
            self.assertEqual(self.request(path)[0], 400)

    def test_no_mutations_directory_listing_cors_or_request_logs(self):
        self.unlock()
        captured = io.StringIO()
        with contextlib.redirect_stderr(captured), contextlib.redirect_stdout(captured):
            status, headers, _ = self.request(
                "/api/delete",
                "POST",
                {"private": "DO NOT LOG"},
                {"Origin": self.server.origin},
            )
            self.assertEqual(status, 405)
            self.assertNotIn("Access-Control-Allow-Origin", headers)
            self.assertEqual(self.request("/viewer_assets/")[0], 404)
            self.assertEqual(self.request("/../../database.py")[0], 404)
            self.assertEqual(
                self.request(
                    "/api/snapshots", "OPTIONS", headers={"Origin": self.server.origin}
                )[0],
                501,
            )
        self.assertEqual(captured.getvalue(), "")

    def test_bad_session_payloads_are_bounded_and_do_not_consume_access_link(self):
        for body, content_type in (
            ("x" * 1025, "application/json"),
            ("bad-json", "application/json"),
            ("{}", "text/plain"),
            ("[]", "application/json"),
        ):
            self.assertIn(
                self.request(
                    "/session",
                    "POST",
                    body,
                    {"Origin": self.server.origin, "Content-Type": content_type},
                )[0],
                (400, 403),
            )
        self.unlock()

    def confirm_review(self, account="Synthetic account"):
        status, _, body = self.request(
            "/api/review/confirm",
            "POST",
            {"account": account, "confirmation": account},
            {"Origin": self.server.origin},
        )
        self.assertEqual(status, 200)
        return json.loads(body)["reviewToken"]

    def test_readonly_cannot_be_upgraded_by_any_http_review_request(self):
        self.unlock()
        self.assertFalse(json.loads(self.request("/api/capabilities")[2])["reviewMode"])
        for path in (
            "/api/review/confirm",
            "/api/review/compile",
            "/api/review/suggest",
            "/api/review/decide",
            "/api/banks/create",
            "/api/banks/add",
            "/api/banks/remove",
        ):
            self.assertEqual(
                self.request(
                    path,
                    "POST",
                    {
                        "account": "Synthetic account",
                        "confirmation": "Synthetic account",
                    },
                    {"Origin": self.server.origin, "X-SharedMind-Review": "forged"},
                )[0],
                405,
            )
        self.assertEqual(self.calls, [])

    def test_review_requires_separate_account_confirmation_cookie_origin_and_csrf(self):
        self.server.review_mode = True
        body = {"account": "Synthetic account", "version": 1}
        self.assertEqual(
            self.request(
                "/api/review/compile", "POST", body, {"Origin": self.server.origin}
            )[0],
            401,
        )
        self.unlock()
        self.assertEqual(
            self.request(
                "/api/review/compile", "POST", body, {"Origin": self.server.origin}
            )[0],
            403,
        )
        self.assertEqual(
            self.request(
                "/api/review/confirm",
                "POST",
                {"account": "Synthetic account", "confirmation": "wrong"},
                {"Origin": self.server.origin},
            )[0],
            400,
        )
        token = self.confirm_review()
        self.assertEqual(
            self.request(
                "/api/review/compile",
                "POST",
                body,
                {"Origin": "https://evil.example", "X-SharedMind-Review": token},
            )[0],
            403,
        )
        self.assertEqual(
            self.request(
                "/api/review/compile",
                "POST",
                body,
                {"Origin": self.server.origin, "X-SharedMind-Review": "wrong"},
            )[0],
            403,
        )
        self.assertEqual(
            self.request(
                "/api/review/compile",
                "POST",
                body,
                {"Origin": self.server.origin, "X-SharedMind-Review": token},
            )[0],
            200,
        )
        self.assertIn(("compile", ("Synthetic account", 1), {}), self.calls)
        self.assertEqual(
            self.request(
                "/api/review/compile",
                "POST",
                {**body, "account": "Other account"},
                {"Origin": self.server.origin, "X-SharedMind-Review": token},
            )[0],
            403,
        )
        self.server.review_activated_at = time.monotonic() - REVIEW_SECONDS
        self.assertEqual(
            self.request(
                "/api/review/compile",
                "POST",
                body,
                {"Origin": self.server.origin, "X-SharedMind-Review": token},
            )[0],
            403,
        )
        second = self.confirm_review("Other account")
        self.assertNotEqual(token, second)
        self.assertEqual(
            self.request(
                "/api/review/compile",
                "POST",
                body,
                {"Origin": self.server.origin, "X-SharedMind-Review": token},
            )[0],
            403,
        )
        headers = {"Origin": self.server.origin, "X-SharedMind-Review": second}
        self.assertEqual(
            self.request(
                "/api/review/lock", "POST", {"account": "Other account"}, headers
            )[0],
            200,
        )
        self.assertEqual(
            self.request(
                "/api/review/compile",
                "POST",
                {"account": "Other account", "version": 1},
                headers,
            )[0],
            403,
        )

    def test_candidate_bank_pagination_and_write_payloads_are_scoped_and_bounded(self):
        self.server.review_mode = True
        self.unlock()
        token = self.confirm_review()
        headers = {"Origin": self.server.origin, "X-SharedMind-Review": token}
        self.assertEqual(
            self.request(
                "/api/candidates?account=Synthetic%20account&status=kept&limit=30&offset=60"
            )[0],
            200,
        )
        self.assertIn(
            ("candidates", ("Synthetic account", "kept", 30, 60), {}), self.calls
        )
        self.assertEqual(
            self.request(
                "/api/bank-items?account=Synthetic%20account&name=Named&limit=30&offset=90"
            )[0],
            200,
        )
        self.assertIn(
            ("bank_items", ("Synthetic account", "Named", 30, 90), {}), self.calls
        )
        self.assertEqual(
            self.request(
                "/api/review/decide",
                "POST",
                {
                    "account": "Synthetic account",
                    "candidate": "test",
                    "decision": "kept",
                    "title": "Reviewed",
                    "text": "Exact reviewed text",
                    "expected_revision": 0,
                },
                headers,
            )[0],
            200,
        )
        self.assertIn(
            (
                "decide",
                (
                    "Synthetic account",
                    "test",
                    "kept",
                    "Reviewed",
                    "Exact reviewed text",
                ),
                {"expected_revision": 0},
            ),
            self.calls,
        )
        self.assertEqual(
            self.request(
                "/api/banks/add",
                "POST",
                {
                    "account": "Synthetic account",
                    "name": "Named bank",
                    "candidate": "test",
                    "expected_revision": 0,
                },
                headers,
            )[0],
            200,
        )
        self.assertIn(
            (
                "add_bank",
                ("Synthetic account", "Named bank", "test"),
                {"expected_revision": 0},
            ),
            self.calls,
        )
        for body in (
            {"account": "Synthetic account", "version": True},
            {"account": "Synthetic account", "version": 1, "unexpected": True},
        ):
            self.assertEqual(
                self.request("/api/review/compile", "POST", body, headers)[0], 400
            )
        self.assertEqual(
            self.request(
                "/api/review/decide",
                "POST",
                {
                    "account": "Synthetic account",
                    "candidate": "test",
                    "decision": "kept",
                    "title": 1,
                    "text": "text",
                },
                headers,
            )[0],
            400,
        )
        self.assertEqual(self.request("/api/candidates?account=x&limit=10000")[0], 400)

    def test_on_device_suggestions_require_account_review_and_return_only_counts(self):
        from unittest.mock import patch

        self.server.review_mode = True
        self.unlock()
        token = self.confirm_review()
        body = {"account": "Synthetic account", "version": 1}
        path = "/api/review/suggest"
        headers = {"Origin": self.server.origin, "X-SharedMind-Review": token}
        self.assertEqual(
            self.request(path, "POST", body, {"Origin": self.server.origin})[0], 403
        )
        self.assertEqual(self.request(path, "POST", body, headers)[0], 400)
        self.server.apple_available = True
        with patch("sharedmind_vault.suggestions.suggest") as model:
            model.return_value = {
                "complete": True,
                "turns": [{"reason": "proposed", "ref": "owner-only"}],
            }
            self.assertEqual(
                self.request(
                    path, "POST", {**body, "account": "Another account"}, headers
                )[0],
                403,
            )
            model.assert_not_called()
            status, _, result = self.request(path, "POST", body, headers)
            self.assertEqual(status, 200)
            self.assertEqual(
                json.loads(result), {"inspected": 1, "proposed": 1, "complete": True}
            )
            self.assertGreater(model.call_args.kwargs["review_deadline"], 0)

    def test_bank_question_is_a_bounded_scoped_authenticated_read(self):
        body = {
            "account": "Synthetic account",
            "name": "Named bank",
            "question": "tea",
            "engine": "lookup",
        }
        headers = {"Origin": self.server.origin}
        self.assertEqual(self.request("/api/bank-ask", "POST", body, headers)[0], 401)
        self.unlock()
        status, _, payload = self.request("/api/bank-ask", "POST", body, headers)
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(payload)["status"], "no_matching_words")
        self.assertIn(
            (
                "ask_bank",
                ("Synthetic account", "Named bank", "tea"),
                {"engine": "lookup", "limit": 5},
            ),
            self.calls,
        )
        self.assertEqual(
            self.request(
                "/api/bank-ask", "POST", body, {"Origin": "https://evil.example"}
            )[0],
            403,
        )
        self.assertEqual(
            self.request(
                "/api/bank-ask", "POST", {**body, "question": "x" * 801}, headers
            )[0],
            400,
        )
        self.assertEqual(
            self.request("/api/bank-ask", "POST", {**body, "engine": "apple"}, headers)[
                0
            ],
            400,
        )
        self.server.apple_available = True
        self.server.answer_api.ask_bank = lambda *args, **kwargs: {
            "status": "insufficient_evidence",
            "engine": "apple",
            "memories": [],
        }
        status, _, payload = self.request(
            "/api/bank-ask", "POST", {**body, "engine": "apple"}, headers
        )
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(payload)["status"], "insufficient_evidence")


if __name__ == "__main__":
    unittest.main()
