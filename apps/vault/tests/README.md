Local vault checks use synthetic fixtures only.

Run Python coverage from the repository root:

```sh
pnpm test:vault
```

The optional browser regression requires the web workspace's development dependencies, Chromium for Playwright, and `apps/vault/.venv` (created by `uv sync --frozen --project apps/vault`). Run:

```sh
pnpm --filter @sharedmind/web exec playwright test --config ../vault/tests/playwright.config.ts
```

It creates and deletes disposable encrypted vaults and starts the actual viewer in default read-only and explicitly opted-in review modes. Coverage includes desktop/mobile source search, exact evidence, alternate/hidden branches, plain-text rendering, candidate and bank pagination, keep/edit/dismiss/reopen, explicit bank membership and revocation, account isolation, Origin/CSRF/session checks, keyboard use, light/dark accessibility, and no outbound browser requests. The review entry screen also checks that candidate wording is visible at 1190×840 and 390×664. One-use access links and review tokens stay in test memory; tracing is disabled. Synthetic screenshots go to the system temporary directory under `sharedmind-viewer-playwright`.

Curation fixtures additionally cover mixed-language owner selections, emoji/codepoint offsets and CRLF preservation, duplicate proposals, source speaker provenance, concurrent review/bank revisions, explicit reload, paged history, linked corrections and grant removal, coverage drill-down, and questions restricted to one selected bank. Keyword bank questions run against the real encrypted fixture. Native Apple model behavior is evaluated separately; the viewer never selects that method automatically.

OCR fixtures generate PNG/JPEG raster text in memory and exercise the actual Apple Vision engine on macOS. They check bounded selected member access, source checksums and geometry, wrong account/snapshot, unsupported paths/formats, byte/pixel/runtime limits, ephemeral-only output, unchanged encrypted sources and verified backup/reopen. Browser coverage checks inventory pagination, the real text-recognition button, source proof, clear/account changes, unauthenticated and cross-origin negatives, and light/dark accessibility without outbound requests. The actual-engine cases are skipped on other operating systems; synthetic parser/security checks still run.

After building a Mac bundle, verify its signed helper and frozen engine together with:

```sh
uv run --project apps/vault python apps/vault/tests/smoke_frozen_ocr.py '/path/SharedMind Vault.app'
```

The smoke uses generated PNG and JPEG images in a disposable encrypted vault, calls the actual bundle's native helper and frozen `ocr` command with Python/source tools removed from the child PATH, and checks exact source hashes plus an unchanged vault. No archive originals are extracted. This is synthetic hardware acceptance; final two-person testing remains deferred.

Bank onboarding tests use actual official MCP stdio clients against browser-started grants. They verify the fixed bank/account, current membership checks, one-use socket permissions, waiting and connected expiry, immediate revocation, startup/shutdown cleanup, virtualenv versus frozen executable paths and literal shell quoting. Desktop/mobile browser tests exercise explicit owner consent, generated project commands, real reads, readonly/Origin/account denial, visible revoke and account-change cleanup. Existing CLI relay behavior remains separately covered.

`smoke_bank_onboarding.py --claude ABSOLUTE_CLAUDE --gemini ABSOLUTE_GEMINI --node ABSOLUTE_NODE` reruns the generated commands and native discovery in the existing OS-fenced disposable client harness. `smoke_frozen_bank.py '/path/SharedMind Vault.app'` checks the signed app's actual browser authorization and literal bundled-engine attach command with source tools unavailable. Neither script calls a provider model or edits the owner's client configuration.
