"""Regression tests for evaluation transport and source gates."""

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from evaluation.runtime.run import (
    BANK,
    CASES,
    blind_cases,
    export_blinded,
    loopback_endpoint,
    prepare_fixture,
    project_context,
    request_completion,
    verify_answer,
    verify_blinded,
)
from sharedmind_vault import banks, database
from sharedmind_vault.bank_mcp import BankReader


class TransportTests(unittest.TestCase):
    def test_requires_explicit_literal_loopback_openai_compatible_endpoint(self):
        self.assertEqual(
            loopback_endpoint("http://127.0.0.1:19000/v1"), ("127.0.0.1", 19000)
        )
        self.assertEqual(loopback_endpoint("http://[::1]:19000/v1"), ("::1", 19000))
        for candidate in (
            "http://localhost:19000/v1",
            "https://api.example/v1",
            "http://127.0.0.1/v1",
            "http://127.0.0.1:19000/other",
            "http://api-key@127.0.0.1:19000/v1",
            "http://127.0.0.1:19000/v1?forward=1",
        ):
            with self.subTest(candidate=candidate), self.assertRaises(ValueError):
                loopback_endpoint(candidate)

    def test_projection_sends_only_approved_words_and_alias_and_rejects_redirect(self):
        context = {
            "M1": {
                "id": "private-id",
                "title": "Reviewed title",
                "text": "Approved wording",
            }
        }
        transport = Mock()
        with patch("http.client.HTTPConnection", transport):
            connection = transport.return_value
            response = connection.getresponse.return_value
            response.status = 200
            response.read.return_value = json.dumps(
                {
                    "choices": [{"message": {"content": '{"choice":1}'}}],
                }
            ).encode()
            self.assertEqual(
                request_completion(
                    ("127.0.0.1", 19000), "local", "Question", context, "select"
                ),
                '{"choice":1}',
            )
            request = connection.request.call_args
            self.assertEqual(request.args, ("POST", "/v1/chat/completions"))
            body = json.loads(request.kwargs["body"])
            projected = json.loads(body["messages"][1]["content"])
            self.assertEqual(
                projected,
                {
                    "question": "Question",
                    "evidence": [
                        {
                            "number": 1,
                            "title": "Reviewed title",
                            "wording": "Approved wording",
                        }
                    ],
                },
            )
            self.assertNotIn("private-id", request.kwargs["body"].decode())
            response.status = 302
            with self.assertRaisesRegex(RuntimeError, "HTTP 302"):
                request_completion(
                    ("127.0.0.1", 19000), "local", "Question", context, "select"
                )
            self.assertEqual(transport.call_count, 2)
            with self.assertRaises(ValueError):
                request_completion(
                    ("outside.example", 19000), "local", "Question", context, "select"
                )
            self.assertEqual(transport.call_count, 2)


class GroundingTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.vault = root / "test.smvault"
        self.secret = "synthetic verifier test"
        self.candidates = prepare_fixture(root, self.vault, self.secret)
        self.db = self.enterContext(
            database.open_vault(self.vault, self.secret, readonly=True)
        )
        self.reader = BankReader(
            self.db, "personal", banks._get_bank(self.db, "personal", BANK)["id"]
        )
        self.case = CASES[0]
        self.context = project_context(self.case, self.reader, self.candidates)
        self.expected = self.candidates[self.case.expected]
        self.alias = next(
            alias for alias, row in self.context.items() if row["id"] == self.expected
        )
        self.selection = json.dumps({"choice": int(self.alias[1:])})

    def test_acceptance_requires_current_exact_cited_wording(self):
        answer = verify_answer(
            self.selection, self.context, self.reader, self.expected, "select"
        )
        self.assertEqual(answer["outcome"], "exact")
        self.assertEqual(answer["accepted_wording"], self.context[self.alias]["text"])
        self.assertTrue(answer["verified_source"].startswith("smvault:v1/"))
        cases = [
            ('{"choice":0,"choice":1}', "select", "invalid_json"),
            ('{"choice":true}', "select", "invalid_shape"),
            ('{"choice":20}', "select", "unknown_citation"),
            (
                '{"citation":null,"wording":"unsupported"}',
                "quote",
                "uncited_unsupported_wording",
            ),
            (
                json.dumps({"citation": self.alias, "wording": "changed"}),
                "quote",
                "wording_mismatch",
            ),
        ]
        for raw, mode, expected in cases:
            with self.subTest(raw=raw):
                outcome = verify_answer(
                    raw, self.context, self.reader, self.expected, mode
                )
                self.assertEqual(outcome, {"outcome": expected, "released": False})

    def test_revocation_after_projection_blocks_the_answer(self):
        with database.open_vault(self.vault, self.secret) as writer:
            banks.remove_from_bank(writer, "personal", BANK, self.expected)
        result = verify_answer(
            self.selection, self.context, self.reader, self.expected, "select"
        )
        self.assertEqual(
            result, {"outcome": "source_or_grant_failed", "released": False}
        )

    def test_projected_context_rejects_other_account_candidates_before_reading(self):
        foreign = Mock()
        foreign.search.return_value = {"matches": [{"id": self.candidates["juniper"]}]}
        with self.assertRaisesRegex(RuntimeError, "Unexpected bank data"):
            project_context(self.case, foreign, self.candidates)
        foreign.read.assert_not_called()

    def test_source_checksum_mismatch_blocks_an_otherwise_valid_selection(self):
        with database.open_vault(self.vault, self.secret) as writer:
            data = json.loads(
                writer.execute(
                    "SELECT source FROM proposals WHERE id=?", (self.expected,)
                ).fetchone()[0]
            )
            data["message_sha256"] = "0" * 64
            writer.execute(
                "UPDATE proposals SET source=? WHERE id=?",
                (json.dumps(data), self.expected),
            )
        result = verify_answer(
            self.selection, self.context, self.reader, self.expected, "select"
        )
        self.assertEqual(
            result, {"outcome": "source_or_grant_failed", "released": False}
        )

    def test_blinded_artifact_contains_only_scoped_content_and_resolves_ids_locally(
        self,
    ):
        readers = {
            account: BankReader(
                self.db, account, banks._get_bank(self.db, account, BANK)["id"]
            )
            for account in ("personal", "work")
        }
        work = blind_cases(readers, self.candidates)
        document = export_blinded(work)
        self.assertEqual(len(document["requests"]), 17)
        for row in document["requests"]:
            self.assertEqual(set(row), {"id", "question", "evidence"})
            for excerpt in row["evidence"]:
                self.assertEqual(set(excerpt), {"citation", "title", "wording"})
        encoded = json.dumps(document)
        for private in (
            "smvault:v1",
            "evidence_",
            "PRIVATE ARCHIVE TITLE",
            "West Pier",
            "East Pier",
            "Finch",
            "Lake Ferry",
        ):
            self.assertNotIn(private, encoded)
        responses = {
            "answers": [{"id": key, "citation": None, "wording": None} for key in work]
        }
        outcomes = verify_blinded(responses, work, readers, self.candidates)
        self.assertEqual(sum(row["expected"] == "exact" for row in outcomes), 5)
        self.assertTrue(all(row["outcome"] == "abstained" for row in outcomes))
        responses["answers"][-1]["id"] = responses["answers"][0]["id"]
        with self.assertRaisesRegex(ValueError, "unique id"):
            verify_blinded(responses, work, readers, self.candidates)


if __name__ == "__main__":
    unittest.main()
