# On-device source selection

This fictional trial exercises the encrypted import, short-turn gates, Apple Foundation Models selector, pending-review store and original source verification. Every model invocation starts a fresh session and sees one owner turn. A proposed span consists of original characters with message and quote fingerprints. The experiment checks exact selection, abstention and category separately.

| Fictional examples | Exact positive passages | Expected categories | Correct abstentions |
| --- | --- | --- | --- |
| Calibration cases used to develop the rules | 5 of 5 | 3 of 5 | 6 of 6 |
| Additional cases written after those rules | 5 of 6 | 4 of 6 | 6 of 7 |

The single additional false proposal classified a one-time bus sighting as an enduring personal fact. The admission rules missed a German preference. The selector labeled a French routine and a Spanish correction as preferences, and an English correction as a decision. All returned passages matched their source fingerprints. Automatic categorization here has no authority to change an existing memory or make a grant. The historical event can be saved manually if the owner wants it for a separate purpose.

The ungated initial classifier also selected third-party Spanish wording, speculative text, an impersonal notebook description and an instruction addressed to the classifier. Those calibration failures motivated the independent source-admission check. These small fictional counts do not measure any person's actual reconstruction.

Run on a compatible Mac with Foundation Models available and the Swift SDK installed.

```sh
uv run --frozen --project apps/vault python apps/vault/evaluation/proposals/trial.py
```

The structured [observations](observed.json) include every case, exact expected and selected strings, category, abstention reason, elapsed time, system version and CPU architecture. Apple supplies the default system model. The API does not give this evaluator a weights checksum.
