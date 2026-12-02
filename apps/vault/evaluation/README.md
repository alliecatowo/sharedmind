# Synthetic local Vault evaluation

From `apps/vault`, with the locked dependencies available locally, run:

```sh
uv run --offline --locked python evaluation/run.py
```

The default runs use 1,000 and 15,000 conversations. Use `--sizes 1 10` for a quick check. Each run generates a deterministic ZIP, creates a fresh encrypted Vault in a temporary directory, and emits one JSON result per corpus size. An unexpected result exits nonzero and identifies the failed check. The script removes the fixture, recovered ZIP, and Vault after each run. It uses synthetic data and opens no network connections.

## What the checks cover

- **Exact recovery.** The import and export CLI commands operate on the encrypted snapshot. The SHA-256 and length of the recovered ZIP must match the source, which also contains an unknown binary member. For every historical probe, the evidence API must return the exact original mapping node and its snapshot, ZIP member, and conversation offset.
- **All branches.** Each conversation has eight nodes across two branch tips. The evaluation compares every recorded node, parent link, and visibility flag with the fixture. Hidden nodes are retained on both the active and alternate branches.
- **Historical retrieval.** Sixty probes are spaced across each measured corpus. Queries contain a two-word cue and leave out the expected opaque receipt. The cue occurs in other branches and shares words with unrelated records. The expected historical node must appear in the top five and provide the exact receipt in its source text. This measures lexical search for deliberately planted facts.
- **Search controls.** Each probe tests alternate-only, hidden-only, and alternate-plus-hidden nodes against all four combinations of the two search flags. Every permitted lookup must return the expected node. Restricted lookups must return zero results.
- **Stable identifiers.** Re-importing the same bytes under the same account must keep one snapshot. Version IDs, source references for every node, and evidence proposal IDs must match the first run.
- **Rule coverage.** The fixture contains equal numbers of explicit preferences, standing instructions, project decisions, implicit wording, and quoted statements. The compiler must produce one source-linked, verbatim candidate for every supported explicit statement and record a disposition for every node. It skips the implicit and quoted statements, hidden and alternate nodes, and visible assistant replies.

## Observed synthetic results

Single runs on December 1, 2026, on an Apple M5 Pro with 64 GiB RAM, ARM64 macOS, Python 3.14.10 and SQLCipher 4.20.0. Search times measure the 60 top-five calls against an already open Vault. End-to-end time includes fixture creation, CLI operations, and verification. File sizes are logical on-disk bytes after the relevant CLI operation.

| Check | 1,000 conversations | 15,000 conversations |
| --- | ---: | ---: |
| Conversations preserved | 1,000 / 1,000 | 15,000 / 15,000 |
| Nodes preserved | 8,000 / 8,000 | 120,000 / 120,000 |
| Branch tips preserved | 2,000 / 2,000 | 30,000 / 30,000 |
| Alternate nodes preserved | 3,000 / 3,000 | 45,000 / 45,000 |
| Hidden nodes preserved | 3,000 / 3,000 | 45,000 / 45,000 |
| Historical facts in top five, exact source verified | 60 / 60 | 60 / 60 |
| Restricted queries returning a hit | 0 / 420 | 0 / 420 |
| Permitted branch controls returning the expected source | 300 / 300 | 300 / 300 |
| Source nodes classified by compiler | 8,000 / 8,000 | 120,000 / 120,000 |
| Supported candidates found | 600 / 600 | 9,000 / 9,000 |
| Exact ZIP recovery and repeat-import identity checks | Passed | Passed |
| Fixture ZIP | 86,418 B | 1,088,724 B |
| Vault after indexing | 5,210,112 B | 79,933,440 B |
| Vault after compiling | 9,838,592 B | 149,467,136 B |
| First import | 0.256 s | 3.423 s |
| Compile all conversations | 0.535 s | 7.173 s |
| Search median / 95th percentile | 0.750 / 0.811 ms | 10.765 / 11.401 ms |
| Exact ZIP export | 0.045 s | 0.045 s |
| Same-archive re-import | 0.042 s | 0.044 s |
| Entire evaluation | 1.420 s | 15.954 s |

The fixture has short, repetitive conversations and a small binary payload. Its compression ratio, disk footprint, and timings apply to these fixtures. The candidate counts measure coverage of the specified English rules. The evaluation has no model calls and does not measure semantic recall or provider-native memory.
