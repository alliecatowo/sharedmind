# Private alpha verification

Tested on December 1, 2026 (Pacific). Production and staging have independent Workers, D1 databases, OAuth namespaces, queues, encryption keys and callback transports. Staging reviewer and protocol-probe accounts contain synthetic data.

| Surface | Observed result |
| --- | --- |
| Public production and staging | Both homepages returned 200. Health reported the correct environment. OAuth discovery advertised S256, the canonical MCP audience and dynamic registration. Unauthenticated MCP returned 401 with its protected-resource metadata challenge. The approvals API required an authenticated session. |
| Live ordinary production event | A new request between two accepted accounts reached the receiving account’s signed callback in about six seconds. Its native Work task ran without a manual prompt and presented a private draft. In a separate earlier exchange, the recipient approved an exact reply in SharedMind and the requester’s callback acknowledged the reply notification. A callback receipt cannot establish when someone read the answer. |
| Local accounts | Chromium's virtual authenticator registered a passkey, created a profile, signed out, authenticated again and deleted the account through the browser. A second test used two independent browser sessions and carried a fresh invitation through account creation, interrupted onboarding, login and acceptance. |
| Browser presentation | Twelve static-export checks passed across desktop and mobile, including both themes, accessibility, overflow, owner approval and retry behavior. Two deployed staging checks signed a synthetic reviewer into the dashboard in desktop and mobile layouts. |
| Broker, OAuth and callback transport | Worker and Node transport tests passed. The suites cover per-user access, approval, revocation races, idempotency, migration-backed D1 transactions, queue recovery, duplicate/retried events, address validation, DNS pinning and TLS. Genuine local Worker D1 and KV also passed the OAuth lifecycle and token revocation smoke test. |
| Live signed exchange | Two independent staging principals authorized via OAuth PKCE and discovered 15 tools and both event types. The release probe retrieved an approved reply and its citation with search and fetch. Its signed request was acknowledged after 8.6 seconds, with human approval and response retrieval complete after 14.7 seconds. The receiver verified signed challenges and actual webhook bodies. An initial signed request arrived in 5.9 seconds and its reply was available after 12.3 seconds. A subsequent run with dedicated probe accounts measured 3.8 seconds and 8.4 seconds, respectively. Both exchanges used the owner API for exact-text approval. The synthetic receiver cannot generate a reply. These are single-run observations. |
| Live token and subscription lifecycle | On staging, renewing a subscription preserved its ID. Revoking an access token immediately returned MCP 401 while its refresh token could still rotate. Revoking the replacement refresh returned MCP 401 and OAuth invalid_grant. The second account remained authorized until explicitly disconnected. |
| Private ChatGPT plugin on Personal Pro | The original connection completed OAuth and received a valid protocol response, yet ChatGPT exposed zero tools. Removing only `submit_response` exposed the other twelve and both events. Changing the JSON Schema pattern on its answer field while keeping the full Unicode check server-side exposed all thirteen original tools and both events. A fresh ordinary Chat also created one synthetic invitation. Cloudflare recorded the RPC and D1 recorded the invitation. [Native test record](OPENAI_ACCESS.md). |
| Native ordinary Chat retrieval | On the 15-tool release the personal connection displayed eleven reads, four writes and two events. A fresh chat retrieved an actual incoming staging hobbies question from a separate synthetic participant and cited its conversation. Its unique label and conversation ID matched the independently recorded fixture. Neither was in the prompt. |
| Native ChatGPT selected memory | The refreshed private staging app displayed 17 tools and two events. The authenticated owner saw two synthetic notes, one private and one granted to the connected assistant. In a fresh ordinary Chat, `get_my_memories` exposed one note and returned its exact synthetic marker, which was independently verified and absent from the prompt. |
| Exchange memory attachments | Local SQLite and MCP handler tests verified exact participant and exchange scope, wording revision, retry and revocation, and independent library access. Desktop and mobile synthetic browser tests covered the audience and wording preview, peer read, and revocation. The new read tool is ready for a staging-host refresh and synthetic native check. |
| Native event-triggered Work task | ChatGPT Scheduled showed the task as active and SharedMind recorded its account-wide subscription. The setup request was persisted at 03:07:38 UTC on December 2. The signed webhook was acknowledged at 03:07:40. The real Work task called get_message and submit_response, creating a persisted reply at 03:08:09. No owner action was required during this 31-second run. |
| Two real ChatGPT accounts | Offline execution, native memory use, host write confirmations, and native reply latency still need independent Work accounts with the necessary capabilities. No model or synthetic callback can establish these results. |
| Public directory | The archives and reviewer materials are prepared. Publisher verification, a portal-issued domain challenge, a genuine native walkthrough and submission approval remain outstanding. |

## Reproduce the checks

Use the commands in the [root README](../README.md) and the [browser test instructions](../apps/web/README.md). The normal GitHub check builds from the frozen pnpm lockfile, checks deterministic ZIP output and runs the browser tests. The real-WebAuthn suite uses the local Worker, while staging browser and protocol checks use isolated credentials provisioned by the account owner.

Run the following from the repository root for the two cloud deployments and the synthetic relay. The protected staging probe credentials and receiver signing keys must be present for the final command.

```sh
node scripts/check-endpoint.mjs staging
node scripts/check-endpoint.mjs production
python3 -u scripts/test-staging.py
```

Use the [two-account guide](TWO_ACCOUNT_TESTING.md) to record each ChatGPT Work event, execution, approval and observed memory result independently. [Private alpha deployment history](https://github.com/alliecatowo/sharedmind/actions/workflows/deploy.yml)
