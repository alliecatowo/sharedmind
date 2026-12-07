# SharedMind web

Next.js App Router statically exported to `out/`, served by the same Cloudflare Worker as `/api` and `/mcp`. The production browser uses account-scoped API data; synthetic fixtures exist only in Playwright tests.

The UI uses generated shadcn/ui components with Radix primitives, Tailwind 4 semantic theme tokens, Lucide icons, and system fonts. Both themes support reduced motion. The bridge illustration is native SVG/CSS and has a text alternative.

## Development

From the monorepo root:

```sh
pnpm install --frozen-lockfile
pnpm --filter @sharedmind/web dev
pnpm --filter @sharedmind/web lint
pnpm --filter @sharedmind/web typecheck
pnpm --filter @sharedmind/web build
```

Use the API Worker for a complete same-origin session. The standalone development server intentionally does not create a development-only authentication bypass.

The Worker adds per-request CSP nonces to exported inline scripts. Turnstile is loaded only when `/api/auth/config` provides a site key. Browser authentication uses `@simplewebauthn/browser`; no secret tokens are stored by this frontend.

## Routes

Public: `/`, `/how-it-works/`, `/register/`, `/login/`, `/privacy/`, `/terms/`, `/support/`.

Account: `/onboarding/`, `/setup/`, `/dashboard/`, `/connections/`, `/conversations/`, `/approvals/`, `/permissions/`, `/settings/`, `/diagnostics/`.

Dynamic resource inspection uses `/conversation/?id=...` and `/invite/#code=...`. These fixed static entry points allow arbitrary private resource identifiers without exporting private data at build time. Every resource request is authorized again by the API. Diagnostics are unavailable in production.

Installing a plugin, authorizing OAuth, subscribing to events, callback acknowledgment, and submitting an actual agent response remain distinct milestones. The interface never treats a delivery receipt as proof of ChatGPT execution or memory use.

## Browser verification

```sh
pnpm --filter @sharedmind/web exec playwright install chromium
pnpm --filter @sharedmind/web build
pnpm --filter @sharedmind/web test:browser
```

Playwright automatically starts a static HTTP server for `out/` on port 3000. It reuses a running local server outside CI. The normal suite uses clearly labeled synthetic API fixtures for desktop/mobile accessibility, both themes, layout overflow, modal keyboard behavior, approval decisions, support payloads, and preserving idempotency keys when retrying a request.

Real authentication, staging reviewer checks, and production public checks are explicitly opt-in:

```sh
SHAREDMIND_AUTH_E2E=1 PLAYWRIGHT_BASE_URL=http://localhost:8787 pnpm --filter @sharedmind/web exec playwright test auth-flow.spec.ts
SHAREDMIND_LIVE=1 PLAYWRIGHT_BASE_URL=https://sharedmind-staging.alliecatowo.workers.dev pnpm --filter @sharedmind/web exec playwright test live.spec.ts --grep "deployed static assets" --workers 1
SHAREDMIND_LIVE=1 PLAYWRIGHT_BASE_URL=https://sharedmind.alliecatowo.workers.dev pnpm --filter @sharedmind/web exec playwright test live.spec.ts --grep "production public" --workers 1
```

The passkey test uses Chromium's virtual authenticator against the real local Worker and database. It registers, onboards, signs out, signs in, and deletes its synthetic account. A second real-browser test creates an invitation between two synthetic accounts, preserves the invitation through auth switching and interrupted onboarding, accepts it after profile creation, and cleans up both accounts. Validated same-origin return paths also preserve OAuth consent destinations; server-rendered consent uses a full document navigation. Before any navigation or credential file read, the reviewer test requires the exact staging origin `https://sharedmind-staging.alliecatowo.workers.dev`. The production smoke separately requires `https://sharedmind.alliecatowo.workers.dev` and performs no login or account mutation. Other origins are skipped. The staging test obtains reviewer credentials from the ignored root `.sharedmind/staging-secrets.json` file and never prints them. These two suites disable traces and automatic failure screenshots to avoid retaining credentials. Their safe explicit screenshots show public pages and the synthetic reviewer dashboard/setup only.

Passing these checks does not prove unattended ChatGPT execution, existing native memory retrieval, account eligibility, or public plugin approval. Follow `docs/TWO_ACCOUNT_TESTING.md` for those separate live tests.
