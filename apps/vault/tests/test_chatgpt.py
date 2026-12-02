"""Synthetic export coverage; never opens a real account archive."""

import json
import unittest
from copy import deepcopy
from datetime import UTC, datetime
from decimal import Decimal
from pathlib import Path

from sharedmind_vault.chatgpt import MAX_WARNINGS, normalize_conversation


class ChatGPTNormalizationTests(unittest.TestCase):
    def fixture(self):
        return json.loads(
            (Path(__file__).parent / "fixtures/chatgpt-branches.json").read_text()
        )

    def test_every_branch_role_and_raw_node_is_retained(self):
        original = self.fixture()
        snapshot = deepcopy(original)
        result = normalize_conversation(original)
        self.assertIsNotNone(result)
        self.assertEqual(original, snapshot)
        self.assertEqual(result["id"], "synthetic-conversation")
        self.assertEqual(result["title"], "Unicode 🌿 and every branch")
        self.assertEqual(result["current_node"], "active")
        self.assertEqual(result["updated_at"], "2026-12-01T18:00:00.250000Z")
        self.assertEqual([n["id"] for n in result["nodes"]], list(original["mapping"]))
        nodes = {n["id"]: n for n in result["nodes"]}
        for key, raw in original["mapping"].items():
            self.assertEqual(nodes[key]["raw"], raw)
        self.assertEqual(
            {n["role"] for n in nodes.values()},
            {None, "system", "user", "tool", "assistant"},
        )
        self.assertFalse(nodes["alternate"]["active"])
        self.assertIn("Alternate answer", nodes["alternate"]["text"])
        self.assertTrue(nodes["system"]["active"])
        self.assertFalse(nodes["system"]["visible"])
        self.assertIn("System context", nodes["system"]["text"])
        self.assertFalse(nodes["tool"]["visible"])
        self.assertIn("tool result", nodes["tool"]["text"])
        self.assertEqual(
            nodes["active"]["text"], "First part.\nStructured text part.\nLast part."
        )
        self.assertEqual(nodes["user"]["children"], ["alternate", "tool"])
        self.assertEqual(nodes["user"]["parent"], "system")
        self.assertEqual(nodes["user"]["message_id"], "m-user")
        self.assertEqual(
            result["coverage"]["normalized_nodes"], len(original["mapping"])
        )
        self.assertEqual(result["coverage"]["dropped_nodes"], 0)
        self.assertEqual(result["coverage"]["unsupported_content_parts"], 1)
        json.dumps(result, allow_nan=False)

    def test_attachment_provider_refs_are_unique_without_treating_links_as_files(self):
        original = self.fixture()
        original["mapping"]["user"]["message"]["content"]["parts"].append(
            {"image_url": {"url": "synthetic-image-url"}}
        )
        original["mapping"]["user"]["message"]["content"]["parts"].append(
            "https://example.com/not-an-attachment"
        )
        result = normalize_conversation(original)
        user = next(n for n in result["nodes"] if n["id"] == "user")
        self.assertEqual(
            user["attachments"],
            ["file-service://synthetic-image", "synthetic-image-url", "synthetic-file"],
        )
        self.assertEqual(result["coverage"]["attachments_missing_refs"], 1)
        self.assertEqual(result["coverage"]["attachment_refs"], 3)
        self.assertNotIn("https://example.com/not-an-attachment", user["attachments"])

    def test_duplicate_and_malformed_ids_never_overwrite_entries(self):
        obj = {
            "conversation_id": "fallback-id",
            "mapping": {
                "first": {
                    "id": "duplicate",
                    "parent": None,
                    "children": ["duplicate", "missing", {}],
                    "message": {
                        "id": "shared-message",
                        "author": {"role": "user"},
                        "content": {"parts": ["First"]},
                    },
                },
                "second": {
                    "id": "duplicate",
                    "parent": "first",
                    "message": {
                        "id": "shared-message",
                        "author": {"role": "assistant"},
                        "content": {"parts": ["Second"]},
                    },
                },
                "": {
                    "id": [],
                    "parent": {"invalid": True},
                    "children": "bad",
                    "message": "malformed message",
                },
                "local-node-3": 42,
            },
            "current_node": "second",
        }
        result = normalize_conversation(obj)
        self.assertEqual(result["id"], "fallback-id")
        self.assertEqual(len(result["nodes"]), 4)
        self.assertEqual(len({n["id"] for n in result["nodes"]}), 4)
        self.assertEqual(result["nodes"][2]["id"], "local-node-3-local")
        self.assertEqual(result["nodes"][3]["raw"], 42)
        self.assertEqual(result["nodes"][2]["raw"], obj["mapping"][""])
        self.assertEqual(result["coverage"]["duplicate_node_ids"], 1)
        self.assertEqual(result["coverage"]["duplicate_message_ids"], 1)
        self.assertEqual(result["coverage"]["ambiguous_refs"], 1)
        self.assertEqual(result["coverage"]["missing_refs"], 2)
        self.assertEqual(result["coverage"]["malformed_nodes"], 1)
        self.assertEqual(result["coverage"]["malformed_messages"], 1)
        self.assertEqual(result["coverage"]["dropped_nodes"], 0)

    def test_missing_conversation_ids_get_stable_content_derived_ids(self):
        obj = {"title": "No ID", "mapping": {"n": {"message": None}}}
        first = normalize_conversation(obj)
        second = normalize_conversation(deepcopy(obj))
        self.assertTrue(first["id"].startswith("local-conversation-"))
        self.assertEqual(first["id"], second["id"])
        self.assertFalse(first["nodes"][0]["active"])
        self.assertEqual(first["coverage"]["missing_current_node"], 1)
        self.assertEqual(first["coverage"]["missing_conversation_id"], 1)
        obj["title"] += " changed"
        self.assertNotEqual(normalize_conversation(obj)["id"], first["id"])

    def test_active_branch_loops_and_missing_refs_are_bounded(self):
        obj = {
            "id": "cycle",
            "current_node": "alias-a",
            "mapping": {
                "a": {"id": "alias-a", "parent": "b", "children": ["missing"]},
                "b": {"id": "b", "parent": "a", "children": []},
            },
        }
        result = normalize_conversation(obj)
        self.assertTrue(all(n["active"] for n in result["nodes"]))
        self.assertEqual(result["coverage"]["active_path_loops"], 1)
        self.assertEqual(result["coverage"]["missing_refs"], 1)
        self.assertTrue(any("loop" in w for w in result["warnings"]))
        self.assertLessEqual(len(result["warnings"]), MAX_WARNINGS)

    def test_nonstandard_mapping_lists_preserve_duplicate_declared_ids(self):
        entries = [
            {"id": "repeated", "message": None},
            {"id": "repeated", "message": None},
            None,
        ]
        result = normalize_conversation(
            {"id": "list", "mapping": entries, "current_node": "repeated"}
        )
        self.assertEqual([n["raw"] for n in result["nodes"]], entries)
        self.assertEqual(
            [n["id"] for n in result["nodes"]],
            ["local-node-1", "local-node-2", "local-node-3"],
        )
        self.assertFalse(any(n["active"] for n in result["nodes"]))
        self.assertEqual(result["coverage"]["duplicate_node_ids"], 1)
        self.assertEqual(result["coverage"]["ambiguous_refs"], 1)

    def test_decimal_datetime_unicode_and_unsupported_parts_stay_json_serializable(
        self,
    ):
        obj = {
            "id": "numeric",
            "title": "你好 🌿",
            "update_time": Decimal("1796148000.25"),
            "mapping": {
                "n": {
                    "id": "n",
                    "message": {
                        "id": "m",
                        "author": {"role": "new_provider_role"},
                        "create_time": datetime(2026, 12, 1, 18, tzinfo=UTC),
                        "content": {
                            "content_type": "new_type",
                            "parts": [{"unsupported": True}, None, 5, "known text"],
                        },
                        "metadata": {
                            "precise": Decimal("0.12345678901234567890123456789"),
                            "integral": Decimal(42),
                            "huge": Decimal("1E999999"),
                            "odd": float("nan"),
                        },
                    },
                }
            },
        }
        result = normalize_conversation(obj)
        node = result["nodes"][0]
        self.assertEqual(node["text"], "known text")
        self.assertEqual(node["role"], "new_provider_role")
        self.assertEqual(node["created_at"], "2026-12-01T18:00:00Z")
        self.assertEqual(
            node["raw"]["message"]["metadata"]["precise"],
            "0.12345678901234567890123456789",
        )
        self.assertEqual(node["raw"]["message"]["metadata"]["integral"], 42)
        self.assertEqual(node["raw"]["message"]["metadata"]["huge"], "1E+999999")
        self.assertEqual(result["coverage"]["unsupported_content_parts"], 3)
        self.assertEqual(result["coverage"]["unsupported_raw_values"], 1)
        self.assertIn("你好", json.dumps(result, ensure_ascii=False, allow_nan=False))

    def test_malformed_timestamps_and_unknown_content_are_counted(self):
        obj = {
            "id": "malformed",
            "update_time": True,
            "mapping": {
                "a": {
                    "message": {
                        "author": {},
                        "create_time": "not-a-date",
                        "content": {"unknown": "still raw"},
                        "metadata": {"is_visually_hidden_from_conversation": "bad"},
                    }
                },
                "b": {
                    "message": {
                        "create_time": "2026-12-01T18:00:00",
                        "content": ["unsupported array"],
                    }
                },
                "c": {"message": {"content": {"parts": "not-an-array", "text": 4}}},
            },
        }
        result = normalize_conversation(obj)
        self.assertIsNone(result["updated_at"])
        self.assertEqual(result["coverage"]["malformed_timestamps"], 2)
        self.assertEqual(result["coverage"]["naive_timestamps"], 1)
        self.assertEqual(result["coverage"]["unsupported_content"], 2)
        self.assertEqual(result["coverage"]["malformed_content_parts"], 2)
        self.assertFalse(result["nodes"][0]["visible"])
        self.assertEqual(result["nodes"][0]["raw"], obj["mapping"]["a"])

    def test_unindexable_shapes_are_reported_to_caller_as_none(self):
        for value in [
            None,
            [],
            "text",
            {},
            {"mapping": {}},
            {"mapping": []},
            {"mapping": "bad"},
        ]:
            with self.subTest(value=value):
                self.assertIsNone(normalize_conversation(value))

    def test_long_active_paths_and_many_bad_nodes_do_not_drop_entries(self):
        count = 2500
        mapping = {
            f"n-{i}": {
                "id": f"n-{i}",
                "parent": f"n-{i - 1}" if i else None,
                "children": ["missing"],
                "message": ["malformed"],
            }
            for i in range(count)
        }
        result = normalize_conversation(
            {"id": "long-path", "current_node": f"n-{count - 1}", "mapping": mapping}
        )
        self.assertEqual(len(result["nodes"]), count)
        self.assertTrue(all(node["active"] for node in result["nodes"]))
        self.assertEqual(result["coverage"]["missing_refs"], count)
        self.assertEqual(result["coverage"]["malformed_messages"], count)
        self.assertLessEqual(len(result["warnings"]), MAX_WARNINGS)
        self.assertTrue(all(len(w) <= 240 for w in result["warnings"]))


if __name__ == "__main__":
    unittest.main()
