# Historical interview

Use this offline runner to compare answers to specific questions about an owner's archived history. The owner defines the questions and answer key, verifies source excerpts locally, and labels responses with anonymous IDs. It opens the Vault read-only. It never calls a model, connects to an account, or sends any files.

## 1. Record the interview locally

Use the local Vault's search and evidence views to select narrow source excerpts. Ask questions whose answer is absent from the wording. Include recent and older facts, changed preferences with a clearly stated date, and items whose answer is unknown within the material the owner reviewed. Review the excerpts yourself. If contradictory records make a question ambiguous, resolve its scope before freezing the key or set it aside.

Save an owner-only `study.json` with this structure. Replace the illustrative ref with the full Vault evidence ref. Byte storage is unchanged. Source offsets are zero-based Unicode code points in the indexed source text, and `end` is exclusive.

```json
{
  "format": "sharedmind.interview.v1",
  "questions": [
    {
      "id": "q1",
      "question": "Which material was chosen for the rehearsal prop?",
      "expectation": "known",
      "variants": ["Copper", "copper sheet"],
      "sources": [
        {
          "ref": "REPLACE_WITH_FULL_VAULT_EVIDENCE_REF",
          "start": 0,
          "end": 19,
          "quote": "We selected copper."
        }
      ]
    },
    {
      "id": "q2",
      "question": "Which song played at the close of that rehearsal?",
      "expectation": "unknown",
      "variants": [],
      "sources": []
    }
  ]
}
```

Use complete concise answer strings for the variants. At least one variant must appear as a distinct phrase in a verified source excerpt. Add reasonable alternative spellings before testing. Record `unknown` when the owner expects an abstention under this interview's source scope.

From `apps/vault`, with the locked dependencies available locally, verify the key and generate the packet:

```sh
uv run --offline --locked python evaluation/interview/run.py --vault /path/to/vault.smvault verify study.json --output verification.json
uv run --offline --locked python evaluation/interview/run.py packet study.json --output questions.json
```

`verify` checks each pinned span against an active, visible indexed node with a source appearance. It records the source ref, appearance locations, hashes of the indexed node text and excerpt, and a fingerprint of the study. `score` repeats those checks. Keep the verification and key files local. To check the byte-for-byte archive independently, use the Vault's snapshot export.

## 2. Collect responses under anonymous IDs

Give each comparison arm the same `questions.json` and the same response instructions. That packet contains only question IDs and question text. Check the wording before you choose to copy questions to another service. Keep the map between neutral labels such as `A7`, `M4`, and `R5` and the actual conditions separate until after scoring.

Possible arms include a provider's user-facing chat in its usual owner context, an assistant given only the question packet, and an assistant given explicit offline Vault retrieval. Record the interface, date, cleared or retained context, and what each arm received. Use a new session per arm and collect responses independently. The Vault-assisted arm has different source access, which should be part of the interpretation.

For optional **local** assistance, ask the runner to perform actual lexical lookup in the selected account:

```sh
uv run --offline --locked python evaluation/interview/run.py --vault /path/to/vault.smvault retrieve study.json --account "Personal" --output local-excerpts.json
```

This separate artifact includes excerpts and source refs from current indexed conversations. Retrieval uses only the question text. It broadens keyword combinations when needed and allows up to three results per question by default. It can miss paraphrases and older versions. It may find context without enough evidence to answer. Inspect these owner-only excerpts locally before giving any source text to a comparison arm. The scoring key is never included.

Store each arm's responses manually in a local JSON file. The system answering the questions should use concise strings, with citations when available:

```json
{
  "arm": "A7",
  "answers": [
    {"id": "q1", "answer": "Copper", "citations": []},
    {"id": "q2", "answer": null}
  ]
}
```

Use `null` for an explicit abstention. Leave an ID absent to record a genuinely omitted response. A source citation is a complete Vault ref or an exact pinned source excerpt. An external link that cannot be verified under this key is counted separately as unsupported. Keep the answer file faithful to the arm's actual response. A missing citation and an incorrect answer are independent outcomes.

## 3. Score locally before looking at the arm map

```sh
uv run --offline --locked python evaluation/interview/run.py --vault /path/to/vault.smvault score study.json A7.json M4.json R5.json --output scores.json
```

The output orders arms by anonymous ID and reports separate counts and per-question grades. On known items it distinguishes correct, incorrect, abstained, and omitted. On unknown items it distinguishes explicit abstention, an unsupported answer, and omission. Citation counts distinguish verified refs, verified excerpts, unsupported citations, and known-item answers that supplied no citation.

The comparison ignores case and repeated whitespace, using Unicode NFKC normalization. Equivalent answers that the owner did not list receive no exact-match credit. A correct answer can carry an unsupported citation, and a valid citation can accompany an incorrect answer. Matching an expected excerpt establishes a text match. It cannot independently establish how an arm obtained it. Unknown is an owner-set expectation within the stated source scope. This manual experiment does not establish provider memory access or systematic recall from a single small sample.

## Synthetic verification

```sh
uv run --offline --locked python -m unittest discover -s evaluation/interview -p 'test_*.py' -v
```

The fixtures use four fictional archived records and five questions with varied wording. A real temporary SQLCipher Vault supplies the three known sources. The test checks that the blinded packet and the local retrieval stay the same when the answer key changes, that the archived alternate fact stays out of default retrieval, and that source drift fails verification. Synthetic arm responses exercise exact matches, wrong answers, citation checks, explicit abstentions, and omissions. These are harness tests with no external provider sessions.

## Run the fictional interview on a Mac

Open **Try the demo**, expand **Test what an assistant remembers**, and choose **Try the two-question notebook interview**. The sample asks which paper was selected and who donated it. The archive identifies waterproof paper and gives no donor. Select **Fieldwork**, choose a local method, and score the two answers. Ordinary owner vaults open with an empty interview.

On the development Mac, keyword matching and Apple's first on-device selector both retrieved the waterproof-paper note for both questions. The source scorer marked the donor answer unsupported. The optional English paraphrase method returned the same note for the first question and abstained on the donor. These two questions demonstrate how to inspect an actual error. The larger independent fixtures and their misses are in the [semantic evaluation](../semantic/README.md).
