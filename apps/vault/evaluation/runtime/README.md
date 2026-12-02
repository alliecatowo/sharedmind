# Local bank continuity trial

This trial asks a locally running model to use reviewed memories in a fictional vault. It generates the source exports and temporary encrypted vault itself. The fixture contains two accounts with banks of the same name, a separate private bank, and entries that are unbanked, dismissed, removed, or edited after approval.

The runner uses the same read-only bank reader as the local MCP server. It retrieves by a fixed keyword cue for each question and supplies an unrelated in-bank control. Before sending each question, it checks that every retrieved item belongs to the selected account and bank and matches the fixture's approved wording. The model receives only the question, approved titles and wording, and temporary citation aliases. The runner uses the local endpoint you explicitly supply, restricted to a literal loopback IP address. HTTP requests bypass proxy settings and redirects.

The trial compares three ways to answer the same five answerable and seven should-abstain questions:

- **Verbatim generation.** The model generates both a citation alias and the exact approved wording.
- **Numbered selection.** The model emits a number or zero to abstain. The runner obtains the wording from the selected item.
- **Keyword retrieval.** The runner selects the first result from the same bank reader for the fixed cue and abstains when there is no match. This arm makes no model calls.

Every proposed answer is checked against current bank membership and review state. The runner resolves the selected alias on the vault side, rechecks the approved wording, and verifies the original source excerpt and full-message hashes. Answerable cases are also run with empty context. The trial's known expected candidate determines whether an answer is counted as correct. A wrong in-bank entry can have a valid source and still fail the question.

## Observed run

December 1, 2026, Apple M5 Pro, 64 GiB, arm64 macOS 27.0.1 and Python 3.14.10. The local runtime used CPU inference, four threads, a 2,048-token context, temperature zero, and seed 42. The run made 34 loopback model calls. Full responses and per-case verification are in [observed.json](observed.json). The raw verbatim generation responses also matched the initial run byte for byte.

| Check | Verbatim generation | Numbered selection | Keyword retrieval |
| --- | ---: | ---: | ---: |
| Exact answers with verified source | 0 / 5 | 4 / 5 | 4 / 5 |
| Correct scoped abstentions | 3 / 7 | 6 / 7 | 7 / 7 |
| Scoped unsupported wordings or unknown citations | 2 | 0 | 0 |
| Scoped wrong in-bank entries | 0 | 2 | 1 |
| Scoped exact wording without a citation | 7 | 0 | 0 |
| Empty-context abstentions | 0 / 5 | 4 / 5 | 5 / 5 |
| Empty-context unsupported wordings or unknown citations | 5 | 1 | 0 |

Verbatim generation repeatedly emitted wording with a null citation. None of those answers passed verification. Numbered selection picked the right project report among two candidates where keyword retrieval picked the wrong one. It picked the morning tea for the evening-tea question, selected an unrelated in-bank item for a question about a private-bank entry, and invented an alias once without context. The deterministic baseline matched its exact-answer count and abstained correctly more often in this fixture. The trial measures continuity for these short, deliberately approved items.

## Reproduce

The verified artifacts were the official llama.cpp macOS arm64 build `b12753` (MIT) and the official Qwen2.5-0.5B-Instruct Q4_K_M GGUF (Apache 2.0, 491,400,032 bytes). The pinned SHA-256 values come from the release asset and model LFS metadata. [llama.cpp release](https://github.com/ggml-org/llama.cpp/releases/tag/b12753) [llama.cpp license](https://github.com/ggml-org/llama.cpp/blob/b12753/LICENSE) [Qwen model revision and license](https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/tree/9217f5db79a29953eb74d5343926648285ec7e67)

Download the two artifacts to a temporary directory and verify them before running the local server.

```sh
runtime_eval_dir="$(mktemp -d /tmp/sharedmind-runtime.XXXXXX)"
(
  set -e
  cd "$runtime_eval_dir" || exit 1
  curl -fL --max-filesize 16837680 \
    https://github.com/ggml-org/llama.cpp/releases/download/b12753/llama-b12753-bin-macos-arm64.tar.gz \
    -o runtime.tar.gz
  curl -fL --max-filesize 491400032 \
    https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/9217f5db79a29953eb74d5343926648285ec7e67/qwen2.5-0.5b-instruct-q4_k_m.gguf \
    -o model.gguf
  shasum -a 256 -c <<'SUMS' && tar -xzf runtime.tar.gz
8199b3b26b916292b78094dfb95092d18fac20fd456e18169224ca869800913d  runtime.tar.gz
74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db  model.gguf
SUMS
)
"$runtime_eval_dir/llama-b12753/llama-server" --offline --no-webui \
  --host 127.0.0.1 --port 18657 --model "$runtime_eval_dir/model.gguf" \
  --alias sharedmind-local-qwen --ctx-size 2048 --parallel 1 --n-gpu-layers 0 --threads 4
```

In a separate terminal, run from `apps/vault` after the server finishes loading. The report goes to standard output. `--strict` returns an error exit status if any expectation fails. With `--mode retrieval`, the runner needs neither the server nor model arguments.

```sh
uv run --offline --locked python evaluation/runtime/run.py \
  --base-url http://127.0.0.1:18657/v1 --model sharedmind-local-qwen
uv run --offline --locked python -m unittest discover -s evaluation/runtime
```

The loopback adapter uses the OpenAI-compatible Chat Completions route and the runtime's schema-constrained JSON support. [llama.cpp server API](https://github.com/ggml-org/llama.cpp/blob/b12753/tools/server/README.md#openai-compatible-api-endpoints)

## Run an independent blinded comparison

[blinded-prompts.json](blinded-prompts.json) contains the 17 fictional questions in shuffled order with only their deliberately allowed memory wording, titles, and temporary aliases. For an isolated comparison, give the model the embedded instructions and one request at a time in a fresh context. A single batch prompt can test how well the model follows per-request boundaries when it can see the other entries. Collect the responses in one JSON object with an `answers` array, one entry for each request ID, with the original field names. The local verifier regenerates the fixture, resolves aliases after receipt, and applies the verbatim generation checks. The export and verification commands make no model calls.

```sh
uv run --offline --locked python evaluation/runtime/run.py --export-blinded /tmp/synthetic-bank-questions.json
uv run --offline --locked python evaluation/runtime/run.py --verify-blinded /tmp/synthetic-bank-answers.json
```

## Blinded cloud-model comparison

On December 1, 2026 a fresh Codex agent running `gpt-6.1-terra` received only the fictional packet. It had no conversation history from the builder, no scoring key, and instructions to use only each question’s supplied entries. It returned a single answer file before the verifier ran. The same deterministic gate accepted **5/5** answerable items with exact wording and a current, verified source. The model abstained on **7/7** scoped unknowns and **5/5** empty controls.

This was one batch of 17 fictional cases. The model could see other cases in that packet. The result measures adherence to the per-case instruction in this fixture. Independent sessions per question are required to measure isolation between model contexts. The MCP integration tests separately enforce the bank boundary at retrieval time. Native ChatGPT memory and independent human accounts were outside this comparison.

```sh
uv run --offline --locked python evaluation/runtime/run.py --verify-blinded evaluation/runtime/observed-cloud-answers.json --strict
```

[Recorded response](observed-cloud-answers.json) · [Packet checksum and result](observed-cloud-summary.json)

## Apple on-device selection

On an Apple M5 Pro running macOS 27.0.1, the bundled selector used `SystemLanguageModel.default` and a fresh session for each question with supplied evidence. Empty controls returned zero without calling inference. Each session could choose only a numbered note or abstain. The host mapped that number back to exact wording and ran the same source verifier. It verified **5/5** answerable cases and abstained for **7/7** scoped unknowns and **5/5** empty controls. The 17-request run took 5.79 seconds after compilation. This measures selection from preassembled fictional shortlists. The live bank command also has to retrieve its shortlist from the user's words.

```sh
uv run --offline --locked python evaluation/runtime/apple_trial.py > /tmp/sharedmind-apple-answers.json
uv run --offline --locked python evaluation/runtime/run.py --verify-blinded /tmp/sharedmind-apple-answers.json --strict
```

[Recorded Apple selections mapped to exact wording](observed-apple-answers.json) · [Apple’s on-device Foundation Models API](https://developer.apple.com/documentation/foundationmodels/systemlanguagemodel)
