import io
import json
import os
import unittest
from contextlib import redirect_stdout
from copy import deepcopy
from unittest.mock import MagicMock, patch
from uuid import uuid4

from sharedmind_vault.cli import main
from sharedmind_vault.database import VaultError
from sharedmind_vault.project_ask import PROJECT_TOKEN_ENV, ProjectReader, ask_project

ORIGIN = "https://sharedmind-staging.alliecatowo.workers.dev"
QUESTION = "Where should the maps go for delivery?"
EVIDENCE = "Deliver the printed maps to the green desk inside the transit museum."
KEY = "smpr_" + "1" * 43


def entry(text):
    return {
        "id": str(uuid4()),
        "kind": "decision",
        "text": text,
        "version": 2,
        "author": {"agentId": str(uuid4()), "handle": "maya", "displayName": "Maya"},
        "updatedBy": {
            "agentId": str(uuid4()),
            "handle": "ellis",
            "displayName": "Ellis",
        },
    }


class ProjectFixture:
    origin = ORIGIN

    def __init__(self, entries, page_size=2):
        self.entries = entries
        self.project_id = str(uuid4())
        self.revision = 100
        self.page_size = page_size
        self.cursors = []
        self.active = True
        self.initialized = False

    def initialize(self):
        self.initialized = True

    def page(self, cursor):
        assert self.initialized
        self.cursors.append(deepcopy(cursor))
        if not self.active:
            raise VaultError("Project access was denied.")
        offset = 0 if cursor is None else self.revision - cursor["beforeRevision"]
        entries = self.entries[offset : offset + self.page_size]
        after = offset + len(entries)
        omitted = len(self.entries) - after
        return {
            "projectId": self.project_id,
            "revision": self.revision,
            "role": "viewer",
            "title": "Tideway",
            "entries": deepcopy(entries),
            "omittedCount": omitted,
            "nextCursor": None
            if not omitted
            else {
                "atRevision": self.revision,
                "beforeRevision": self.revision - after,
            },
        }


def find_source(requests):
    return [
        next((i for i, e in enumerate(r["entries"], 1) if EVIDENCE in e["wording"]), 0)
        for r in requests
    ]


class ProjectAskTests(unittest.TestCase):
    def test_reads_paged_project_and_rechecks_exact_selected_page(self):
        data = [
            entry("The quartet plays Monday."),
            entry("Check the weather."),
            entry(EVIDENCE),
        ]
        reader = ProjectFixture(data)
        # Readers can now include a URL. The Vault still builds its citation from the validated IDs.
        data[-1]["url"] = "https://example.invalid/unrelated"
        result = ask_project(reader, QUESTION, choose=find_source)
        self.assertEqual(
            result["coverage"],
            {"entriesRead": 3, "totalEntries": 3, "omittedEntries": 0},
        )
        self.assertEqual(
            result["citation"],
            {
                "entryId": data[-1]["id"],
                "version": 2,
                "author": data[-1]["author"],
                "updatedBy": data[-1]["updatedBy"],
                "wording": EVIDENCE,
                "url": ORIGIN
                + "/projects/?id="
                + reader.project_id
                + "#entry-"
                + data[-1]["id"],
            },
        )
        self.assertEqual(
            reader.cursors,
            [
                None,
                {"beforeRevision": 98, "atRevision": 100},
                {"beforeRevision": 98, "atRevision": 100},
            ],
        )

    def test_long_entry_uses_exact_passage_and_keeps_bounds(self):
        document = ("Roll the maps tightly for packing. " * 165) + EVIDENCE
        reader = ProjectFixture([entry(document)])
        packets = []

        def choose(requests):
            packets.extend(requests)
            return find_source(requests)

        result = ask_project(reader, QUESTION, choose=choose)
        self.assertIn(EVIDENCE, result["citation"]["wording"])
        self.assertIn(result["citation"]["wording"], document)
        self.assertTrue(
            all(len(p["entries"]) <= 8 and p["verifySupport"] for p in packets)
        )
        self.assertTrue(
            all(len(e["wording"]) <= 1200 for p in packets for e in p["entries"])
        )
        self.assertTrue(
            all(set(e) == {"title", "wording"} for p in packets for e in p["entries"])
        )

    def test_capped_page_scan_reports_omissions_and_abstains(self):
        reader = ProjectFixture(
            [entry("The band will rehearse.") for _ in range(12)] + [entry(EVIDENCE)]
        )
        result = ask_project(reader, QUESTION, choose=find_source)
        self.assertEqual(
            result["coverage"],
            {"entriesRead": 12, "totalEntries": 13, "omittedEntries": 1},
        )
        self.assertEqual(result["status"], "insufficient_evidence")
        self.assertNotIn("citation", result)
        self.assertEqual(len(reader.cursors), 7)

    def test_changed_project_revoked_reader_or_changed_source_cannot_return_cached_wording(
        self,
    ):
        for change in ("revoke", "advance", "redact", "rename"):
            with self.subTest(change=change):
                reader = ProjectFixture([entry(EVIDENCE)])

                def choose(requests, change=change, reader=reader):
                    if change == "revoke":
                        reader.active = False
                    if change == "advance":
                        reader.revision += 1
                    if change == "redact":
                        reader.entries[0]["text"] = "Withdrawn."
                    if change == "rename":
                        reader.entries[0]["updatedBy"]["handle"] = "updated"
                    return find_source(requests)

                with self.assertRaises(VaultError):
                    ask_project(reader, QUESTION, choose=choose)

    def test_empty_project_abstains_without_running_model(self):
        result = ask_project(
            ProjectFixture([]), QUESTION, choose=lambda _: self.fail("model invoked")
        )
        self.assertEqual(result["status"], "insufficient_evidence")
        self.assertEqual(result["coverage"]["entriesRead"], 0)

    def test_invalid_cursor_and_wrong_scope_stop_before_inference(self):
        for change in ("cursor", "project", "role"):
            with self.subTest(change=change):
                reader = ProjectFixture(
                    [entry(EVIDENCE), entry("Second"), entry("Third")]
                )
                normal = reader.page

                def read(cursor, change=change, normal=normal):
                    page = normal(cursor)
                    if change == "cursor" and page["nextCursor"]:
                        page["nextCursor"]["atRevision"] = 1
                    if change == "project" and cursor:
                        page["projectId"] = str(uuid4())
                    if change == "role":
                        page["role"] = "owner"
                    return page

                reader.page = read
                with self.assertRaises(VaultError):
                    ask_project(
                        reader, QUESTION, choose=lambda _: self.fail("model invoked")
                    )

    def test_cli_keeps_question_out_of_network_requests_and_key_out_of_model_process(
        self,
    ):
        fixture = ProjectFixture([entry(EVIDENCE)])
        fixture.initialize()
        page = fixture.page(None)
        fake = MagicMock()
        calls = []

        def request(method, path, body, headers):
            self.assertEqual(method, "POST")
            self.assertEqual(path, "/project-mcp")
            self.assertEqual(headers["Authorization"], "Bearer " + KEY)
            self.assertNotIn(QUESTION, body)
            self.assertNotIn(KEY, body)
            request = json.loads(body)
            calls.append(request)
            result = (
                {"protocolVersion": "2025-03-26"}
                if request["method"] == "initialize"
                else {"structuredContent": page}
            )
            response = fake.getresponse.return_value
            response.status = 202 if "id" not in request else 200
            response.read.return_value = json.dumps(
                {"jsonrpc": "2.0", "id": 1, "result": result}
            ).encode()

        fake.request.side_effect = request

        def ask(reader, question):
            self.assertNotIn(PROJECT_TOKEN_ENV, os.environ)
            self.assertEqual(question, QUESTION)
            return ask_project(reader, question, choose=find_source)

        with (
            patch.dict(os.environ, {PROJECT_TOKEN_ENV: KEY}),
            patch(
                "sharedmind_vault.project_ask.http.client.HTTPSConnection",
                return_value=fake,
            ) as connect,
            patch("sharedmind_vault.project_ask.ask_project", side_effect=ask),
            patch("sys.stdin", io.StringIO(QUESTION)),
            redirect_stdout(io.StringIO()) as out,
        ):
            self.assertEqual(main(["project", "ask", "--environment", "staging"]), 0)
        self.assertEqual(json.loads(out.getvalue())["status"], "selected")
        self.assertNotIn(KEY, out.getvalue())
        self.assertEqual(
            [call["method"] for call in calls],
            ["initialize", "notifications/initialized", "tools/call", "tools/call"],
        )
        self.assertEqual(
            calls[-1]["params"], {"name": "get_project_context", "arguments": {}}
        )
        self.assertTrue(
            all(
                c.args == ("sharedmind-staging.alliecatowo.workers.dev",)
                for c in connect.call_args_list
            )
        )

    def test_only_canonical_environment_and_project_secret_accepted_and_redirects_refused(
        self,
    ):
        for target, token in [
            ("example.org", KEY),
            ("production", "Bearer account-token"),
        ]:
            with self.assertRaises(VaultError):
                ProjectReader(target, token)
        with patch(
            "sharedmind_vault.project_ask.http.client.HTTPSConnection"
        ) as connect:
            connect.return_value.getresponse.return_value.status = 307
            with self.assertRaises(VaultError):
                ProjectReader("production", KEY).initialize()
            self.assertEqual(connect.call_count, 1)
            connect.return_value.close.assert_called_once()

    @unittest.skipUnless(
        os.environ.get("SHAREDMIND_APPLE_PROJECT_TEST") == "1",
        "Requires an available Apple Foundation Models runtime.",
    )
    def test_actual_apple_model_selects_a_current_source_and_abstains(self):
        reader = ProjectFixture(
            [entry("Rehearse the cello quartet on Sunday."), entry(EVIDENCE)]
        )
        chosen = ask_project(reader, QUESTION)
        self.assertEqual(chosen["status"], "selected")
        self.assertEqual(chosen["citation"]["wording"], EVIDENCE)
        missing = ask_project(reader, "Which brand of telescope are we buying?")
        self.assertEqual(missing["status"], "insufficient_evidence")
