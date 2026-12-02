"""Loopback viewer security tests, using synthetic query responses only."""

import contextlib
import http.client
import io
import json
import threading
import time
import unittest
from types import SimpleNamespace

from sharedmind_vault.viewer import SESSION_SECONDS, _VaultServer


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
                    }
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
        self.server = _VaultServer(None, queries)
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
        for path in ("/", "/viewer.js", "/viewer.css"):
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
        status, _, body = self.request("/api/evidence?ref=smvault%3Asynthetic")
        self.assertEqual(status, 200)
        self.assertEqual(
            json.loads(body)["evidence"]["body"], "<script>PRIVATE SOURCE</script>"
        )
        for path in (
            "/api/conversations?limit=10000",
            "/api/conversation?version=-1",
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


if __name__ == "__main__":
    unittest.main()
