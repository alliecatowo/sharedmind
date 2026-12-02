"""Run the fictional blinded packet with one fresh on-device session per question."""

import json
import sys
from pathlib import Path

from sharedmind_vault.bank_answers import apple_choices


def main():
    packet = json.loads(Path(__file__).with_name("blinded-prompts.json").read_bytes())
    cases = packet["requests"]
    requests = [
        {
            "question": c["question"],
            "entries": [
                {"title": v["title"], "wording": v["wording"]} for v in c["evidence"]
            ],
        }
        for c in cases
    ]
    selected = apple_choices(requests, timeout=240)
    answers = []
    for case, number in zip(cases, selected, strict=True):
        entry = case["evidence"][number - 1] if number else {}
        answers.append(
            {
                "id": case["id"],
                "citation": entry.get("citation"),
                "wording": entry.get("wording"),
            }
        )
    json.dump({"answers": answers}, sys.stdout, ensure_ascii=False, indent=2)
    print()


if __name__ == "__main__":
    main()
