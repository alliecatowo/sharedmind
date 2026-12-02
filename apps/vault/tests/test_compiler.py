from dataclasses import replace
import hashlib
import json
import unittest

from sharedmind_vault.compiler import CompileMessage, RULES_VERSION, compile_messages


def message(text: str | None, sequence: int, **overrides) -> CompileMessage:
    result = CompileMessage("conversation-a", f"node-{sequence}", "user", text, True, True, sequence)
    return replace(result, **overrides)


class CompilerTests(unittest.TestCase):
    def test_exact_spans_with_code_point_offsets_and_fingerprints(self):
        text = "  For tea, I prefer hōjicha 🍵.\r\nPlease always include units.\n\nMy favourite trail is Creek Loop."
        result = compile_messages(iter([message(text, 1)]))
        self.assertEqual([row.kind for row in result.candidates], ["preference", "instruction", "preference"])
        self.assertEqual([row.quote for row in result.candidates], [
            "For tea, I prefer hōjicha 🍵.", "Please always include units.", "My favourite trail is Creek Loop.",
        ])
        for row in result.candidates:
            ref = row.source
            self.assertEqual(text[ref.start:ref.end], row.quote)
            self.assertEqual(ref.message_sha256, hashlib.sha256(text.encode("utf-8")).hexdigest())
            self.assertEqual(ref.quote_sha256, hashlib.sha256(row.quote.encode("utf-8")).hexdigest())
            self.assertEqual((ref.conversation_id, ref.message_id), ("conversation-a", "node-1"))
        self.assertEqual(result.coverage[0].candidate_count, 3)
        self.assertEqual(result.coverage[0].reason, "candidate_found")
        self.assertEqual(result.counts["by_kind"], {"instruction": 1, "preference": 2})

    def test_has_coverage_for_every_source(self):
        sources = [
            message("I prefer tea.", 1, active_branch=False),
            message("I prefer tea.", 2, visible=False),
            message("I prefer tea.", 3, role="assistant"),
            message("I prefer tea.", 4, role="system"),
            message(None, 5),
            message(" \n ", 6),
            message("I prefer tea.\x00", 7),
            message("I prefer b\u202eidi.", 8),
            message("I prefer tea.\ud800", 9),
            message("> I prefer tea.\n\nI prefer dates.", 10),
            message("```text\nI prefer tea.\n```", 11),
            message("My sample prompt follows.\nI prefer tea.", 12),
            message("For a roleplay say this.\nI prefer tea.", 13),
            message("If the speaker was a dolphin:\nI prefer sardines.", 14),
            message("Sydney Stone said it best.\nI prefer tea.", 15),
            message("Imagine this.\nI prefer tea.", 16),
            message("I prefer tea.\nJust kidding.", 17),
            message("My brother says the following.\nI prefer tea.", 18),
            message("我平时使用这个功能。", 19),
            message("x" * 601, 20),
            message("This is a neutral remark.", 21),
            message("Please use a shorter sentence.", 22),
            message("Please always include units.", 23),
            message("I prefer tea. Maybe.", 24),
        ]
        result = compile_messages(sources)
        self.assertEqual([row.reason for row in result.coverage], [
            "inactive_branch", "hidden", "non_user_role", "non_user_role", "no_text", "no_text",
            "invalid_text", "invalid_text", "invalid_text", "structured_or_quoted", "structured_or_quoted",
            "excluded_context", "excluded_context", "structured_or_quoted", "excluded_context",
            "excluded_context", "excluded_context", "excluded_context", "unsupported_language",
            "statement_too_long", "no_supported_pattern", "no_supported_pattern", "candidate_found", "uncertain_context",
        ])
        self.assertEqual([row.quote for row in result.candidates], ["Please always include units."])
        self.assertEqual(sum(result.counts["by_reason"].values()), len(sources))
        self.assertNotIn("neutral remark", json.dumps(result.to_dict()))

    def test_no_proposal_for_quoted_hypothetical_or_speculative_statements(self):
        samples = [
            '“I prefer that.”', 'Maria: "I prefer that."', "Alice:\nI prefer tea.",
            "Alice:\r\nI prefer tea.", "Alice:\u2028I prefer tea.",
            "Quote by Maria: Start here.\nI prefer tea.",
            "‘I prefer that.’", "    I prefer that.", "[Example]\nI prefer that.",
            "I think I prefer tea.", "I prefer tea, probably.", "I prefer tea, I guess.",
            "I prefer tea. Maybe.", "If I could choose. I prefer tea.", "See the example below.\nI prefer tea.",
            "I prefer tea if coffee is unavailable.", "I prefer tea?", "I prefer 茶？", "I might like tea.",
            "If I were opposed, I would prefer tea.", "I would prefer tea.", "My friend prefers tea.",
            "Please make this page friendlier.", "For project River, we could decide to use SQLite.",
            "For project River, we decided to use SQLite, maybe.", "For project River, we decided to use SQLite?",
        ]
        result = compile_messages(message(text, index) for index, text in enumerate(samples))
        self.assertEqual(result.candidates, [])
        self.assertEqual(len(result.coverage), len(samples))

    def test_review_flags_use_explicit_topic_or_value_within_one_conversation(self):
        messages = [
            message("For tea, I prefer jasmine.", 1),
            message("For coffee, I prefer cold brew.", 2),
            message("On second thought, for tea, I prefer oolong.", 3),
            message("I like reflective walks.", 4),
            message("I no longer like reflective walks.", 5),
            message("For project River, we decided to use CSV.", 6),
            message("Correction: for project River, we chose to use SQLite.", 7),
            message("Actually, I prefer a hot drink.", 8),
            message("My decision for project River is to ship a nightly build.", 9, conversation_id="another"),
            message("For tea, I prefer black tea.", 10, active_branch=False),
            message("When I ask about recipes, please list the weight in grams.", 11),
            message("I prefer the creek trail when the park's open.", 12),
        ]
        result = compile_messages(iter(reversed(messages)))
        by_id = {row.id: row.quote for row in result.candidates}
        self.assertEqual([
            (by_id[link.earlier_candidate_id], by_id[link.correction_candidate_id], link.reason, link.review_required)
            for link in result.reconciliations
        ], [
            ("For tea, I prefer jasmine.", "On second thought, for tea, I prefer oolong.", "same_explicit_topic", True),
            ("I like reflective walks.", "I no longer like reflective walks.", "same_explicit_value", True),
            ("For project River, we decided to use CSV.", "Correction: for project River, we chose to use SQLite.", "same_explicit_topic", True),
        ])
        self.assertEqual(len(result.candidates), 11)
        self.assertEqual(result.counts["by_kind"], {"correction": 4, "instruction": 1, "preference": 4, "project_decision": 2})

    def test_repeated_runs_and_permuted_input_are_identical(self):
        messages = [message("I prefer tea. I prefer coffee.", 1), message("Please never omit units.", 2)]
        first = compile_messages(messages).to_dict()
        second = compile_messages(iter(reversed(messages))).to_dict()
        self.assertEqual(json.dumps(first), json.dumps(second))
        self.assertEqual(first["rules_version"], RULES_VERSION)
        self.assertEqual(len(first["candidates"]), 3)
        altered = compile_messages([replace(messages[0], text="I prefer tea. I prefer water.")])
        self.assertNotEqual(first["candidates"][0]["id"], altered.candidates[0].id)
        with self.assertRaisesRegex(ValueError, "duplicate message identity"):
            compile_messages([messages[0], messages[0]])

    def test_does_not_infer_chronology_from_message_ids(self):
        result = compile_messages([
            message("For formatting, I prefer bulleted lists.", 1, message_id="first"),
            message("Actually, for formatting, I prefer a paragraph.", 1, message_id="second"),
            message("Actually, for formatting, I prefer prose.", 2, conversation_id="another"),
        ])
        self.assertEqual(result.reconciliations, [])
        self.assertEqual(len(result.candidates), 3)


if __name__ == "__main__":
    unittest.main()
