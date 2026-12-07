# Deployment and operations

The checked-in Wrangler config pins Cloudflare account `b5a5597b0747d132aa369ff7e5739966`. Use the workspace Wrangler via pnpm. The GitHub repository is public. Local development uses simulated bindings, staging and production each use distinct Cloudflare resources. Vercel is unnecessary for this deployment.

| Environment | Worker and MCP | Data / delivery |
| --- | --- | --- |
| Development | http://localhost:8787/mcp | Local D1, local KV, local Queue. Cloud callback subscription needs the private transport binding. |
| Staging | https://sharedmind-staging.alliecatowo.workers.dev/mcp | sharedmind-staging, sharedmind-oauth-staging, sharedmind-delivery-staging and its own lite Container |
| Production | https://sharedmind.alliecatowo.workers.dev/mcp | sharedmind-production, sharedmind-oauth-production, sharedmind-delivery-production and its own lite Container |

The static site's MCP address, installation instructions and downloaded ZIP come from the selected Wrangler environment. An unqualified `pnpm build` produces the staging export. For production run `SHAREDMIND_WEB_TARGET=production pnpm build` and `python3 scripts/check-web-target.py production`. The deployment workflow selects the matching target automatically and compares the live download to the local package. `pnpm dev` selects the local Worker and omits the hosted installation ZIP.

See [Wrangler configuration](../apps/api/wrangler.json) for D1 and KV identifiers, schedules, rate-limit namespaces, transport size and instance limit. Each environment has its own managed Turnstile widget restricted to its hostname. Keep startup billing correspondence outside source control.

## Local keys and production secrets

`pnpm install --frozen-lockfile` resolves all workspace packages. `node scripts/init-local.mjs` creates a random 32-byte base64 development CONTENT_KEY in ignored apps/api/.dev.vars. Docker through OrbStack works for the Linux amd64 callback image. A local web development preview is separate from the deployed MCP runtime.

Set these via `pnpm --filter @sharedmind/api exec wrangler secret put NAME --env staging` (or production). Wrangler reads the value from protected interactive input. Never put a secret in Git, a URL, a chat, or the command line. Worker secrets survive later code-only deployments.

- **CONTENT_KEY** is an environment-specific 32-byte base64 encryption key. Back it up in a managed secret vault. Rotation requires re-encryption of existing records with old and new keys. Blind replacement makes old messages and callbacks unreadable.
- **TURNSTILE_SECRET** belongs to the hostname-bound widget identified by the public TURNSTILE_SITE_KEY in Wrangler vars.
- **CALLBACK_TRANSPORT_TOKEN** is a fresh high-entropy, URL-safe credential for the private Container. The Worker injects it into the Container environment. A key change requires replacing or restarting any warm instance.
- **OPENAI_DOMAIN_CHALLENGE** is optional until the publisher portal issues it. Its exact plain-text value is publicly served at the verification path.
- **REVIEW_CREDENTIAL_A/B** are staging-only reviewer login secrets. **PROBE_CREDENTIAL_A/B** authenticate two separate synthetic principals for automated transport checks. Rotate after review. Their only principals are the seeded synthetic accounts. Production has no reviewer sign-in route.

## Deployment

Check `pnpm --filter @sharedmind/api exec wrangler whoami`, verify the account ID, and confirm `docker version` can reach a daemon. Run this with a clean checkout and a populated pnpm lockfile.

```sh
pnpm install --frozen-lockfile
pnpm lint && pnpm typecheck && pnpm test && pnpm build
pnpm --filter @sharedmind/api exec wrangler d1 migrations apply DB --env staging --remote
pnpm --filter @sharedmind/api exec wrangler deploy --env staging
node scripts/check-endpoint.mjs staging
```

Use production for the environment after staging verification. Wrangler builds the container image, pushes it into the account’s registry, applies the Durable Object migration and connects the Worker to the environment's queue and cron. Inspect the terminal deployment result for both Worker and Container rollout. Static HTML and API deploy together. If rolling back Worker code, verify compatibility with applied D1 migrations and existing subscriptions first.

The [GitHub check](https://github.com/alliecatowo/sharedmind/actions/workflows/check.yml) validates the workspace and exercises desktop and mobile browsers. From the [deployment workflow](https://github.com/alliecatowo/sharedmind/actions/workflows/deploy.yml), select **Run workflow**, choose main and either staging or production. The job runs tests, builds the site, applies D1 migrations, deploys the Worker and Container, then checks the public endpoint. Run staging first.

The release workflow uses the encrypted Actions secret `CLOUDFLARE_API_TOKEN`. It is an account-owned token named **SharedMind GitHub deployments**, valid through December 1, 2027. Its six write permissions are Workers Scripts, Workers KV Storage, D1, Queues, Cloudchamber and Workers Containers on the credited account. Those permissions also apply to other resources of those types on the account. Rotate it in Cloudflare Account API Tokens and update the GitHub secret before expiry. The official **Cloudflare Workers and Pages** GitHub App is installed on the SharedMind repository only. Releases use the manual Actions workflow. [Cloudflare CI credentials](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/)

## Startup grant

Workers Paid is active on the account pinned in Wrangler. The account-specific award confirmation applies a 100% discount to the monthly Workers Paid base fee. Eligible metered usage, including the callback Containers, draws against the startup grant after included allowances. The dashboard showed $10,000 remaining on December 1, 2026, expiring November 19, 2027. The grant is account-wide. Cloudflare settles the actual charges and credits on its invoice. Search runs a local embedding model in a separate Cloudflare Container. Each environment caps callback transport at one lite Container.

## Synthetic reviewer and transport checks

Seed the two synthetic profiles only in the staging database. Their active relationship can be established through Invitations from two separate browser sessions. Reviewer sign-in is at /reviewer. Public shareable test instructions are in [the publishing guide](PUBLISHING.md); supply passwords through the portal’s secure reviewer field.

```sh
pnpm --filter @sharedmind/api exec wrangler d1 execute DB --env staging --remote --file ../../scripts/seed-reviewers.sql
```

The separate test Worker at sharedmind-protocol-receiver-staging.alliecatowo.workers.dev checks Standard Webhooks signatures and challenge replies. It has no database, no inference and no reply-submission capability. Set independent random CALLBACK_A and CALLBACK_B Standard Webhooks keys in that test Worker. The corresponding local credentials files are ignored by Git, owner-readable and reached through SHAREDMIND_REVIEW_SECRETS and SHAREDMIND_RECEIVER_SECRETS or the documented defaults in scripts/test-staging.py. Run `python3 scripts/test-staging.py` to exercise both OAuth grants, actual callbacks, queue delivery, approval and retrieval, refresh and disconnect. The protocol harness uses the separate probe identities PROBE_CREDENTIAL_A and PROBE_CREDENTIAL_B and never reauthorizes the two human reviewer accounts.

## Operations and privacy

Check /health and the two discovery documents after deployments. Use the staging Diagnostics view to distinguish a successful callback handshake from a webhook receipt and an agent response. The cron recovers missed enqueue attempts, expires old grants/challenges and removes data past its retention date. Store only redacted incident IDs or timestamps in issue reports. Support form tickets are encrypted in D1; the sender receives a reference. For a request involving disclosed content, account deletion removes SharedMind’s live records, while copies already delivered to ChatGPT may remain under the recipients’ accounts.

### Project and memory retrieval

Apply migration `0026_search_vectors.sql` before deploying the API. Staging and production each bind one basic Cloudflare Container as `SEARCH_EMBEDDINGS`. Its image includes pinned, checksum-verified BGE small English weights. The container has internet egress disabled, receives only the query and authorized text, and idles after two minutes. Each search can embed one query and up to eight source passages in one request. Each account can run 60 queries per minute per Cloudflare location. Up to 15 of these may run inference. Project-only readers share their sponsor’s budget. Missing, throttled or failed inference leaves whole-document keyword search available. [Container instance sizes](https://developers.cloudflare.com/containers/platform/limits/). [BGE model](https://huggingface.co/BAAI/bge-small-en-v1.5).

The API searches up to 100 entries inside the selected project, or up to 200 unexpired notes the owner explicitly enabled for their assistant. Every result carries an ID, version, excerpt and link. The response reports the number searched and the number covered by semantic ranking. Long entries index their beginning, end and middle first. The optional `partialSemanticCount` reports how many sources still have unindexed passages. Additional searches fill them within each request's budget. Search vectors are encrypted on the source row and invalidated on edit or loss of the memory’s assistant grant. Queries are never stored by the search service.

Run `python3 scripts/test-projects-staging.py` with the existing staging probe setup to verify the scoped reader, citations, and revocation. Its output includes the active search method and semantic candidate count. With the embedding container healthy, a populated staging fixture should report `hybrid` with one semantic source. The model is optimized for English.
