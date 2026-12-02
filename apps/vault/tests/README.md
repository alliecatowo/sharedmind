Local vault checks use synthetic fixtures only.

Run Python coverage from the repository root:

```sh
pnpm test:vault
```

The optional browser regression requires the web workspace's development dependencies, Chromium for Playwright, and `apps/vault/.venv` (created by `uv sync --frozen --project apps/vault`). Run:

```sh
pnpm --filter @sharedmind/web exec playwright test --config ../vault/tests/playwright.config.ts
```

It creates and deletes a disposable encrypted vault, starts the actual read-only local viewer, and checks desktop/mobile search, source evidence, alternate/hidden branches, plain-text rendering, light/dark accessibility, and no outbound browser requests. One-use access links are captured in memory, never printed by the test; tracing is disabled. Synthetic screenshots go to the system temporary directory under `sharedmind-viewer-playwright`.
