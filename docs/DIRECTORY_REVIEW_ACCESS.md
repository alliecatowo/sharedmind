# Production directory review access

The exact production MCP endpoint is the normal OAuth server. Its public login continues to use passkeys. Directory review has a separately enabled sign-in at `/reviewer` with a dedicated browser cookie. The route is available only in production with the review flag, two distinct credentials, and the existing authentication rate limiter. Staging continues to use its existing reviewer and probe accounts.

## Configure the demo

1. Apply migration `0017_directory_review.sql` with the reviewed Worker release. Keep the review login off until the isolated fixture is needed.
2. Set `DIRECTORY_REVIEW_PASSWORD_A` and `DIRECTORY_REVIEW_PASSWORD_B` through Worker secret management. Generate independent random 32-byte values encoded as unpadded base64url. The resulting passwords have 43 characters. Set `DIRECTORY_REVIEW_ENABLED` to `1` for the production Worker when the reviewer window starts. Manage all three values through deployment controls.
3. Use the production `/reviewer` URL in a clean browser profile. Use `directory-review-alder` with A and `directory-review-birch` with B. The first successful sign-in creates both synthetic accounts, their accepted connection, one released exchange, and one private pending reply. The transaction aborts on a fixture collision. Later logins keep the existing review data. The seeded request for a pending reply expires after 24 hours. A reviewer can start a fresh exchange with the same prepared pair. The seeded conversation retention is 90 days.
4. Open the production MCP connection and complete its normal OAuth consent. The exact portal callback is authorized in production. A new portal authorization can route directly through the review login and resume the same authorization request afterward. The normal passkey link on that page uses the same safe return path. Use separate browser profiles for the two synthetic identities. [OAuth configuration](https://developers.openai.com/plugins/build/auth)
5. Run the tool scan with a managed reviewer, then verify a fictional exchange in both profiles. Check exact draft preview, explicit release, and the recipient’s inbox. An invitation crossing between a reviewer and a normal account must fail in either direction. Keep the accounts available through subsequent reviews. Supply the private credentials and sign-in instructions only in the portal’s Review details field. [OpenAI reviewer requirements](https://developers.openai.com/plugins/deploy/submission#complete-review-information)

Set the flag to `0` to close the review route and suspend reviewer sessions, OAuth, and queued callbacks. Rotate at least one password before re-enabling to invalidate credentials issued under the earlier configuration. This leaves the fixture data and normal accounts in place. Keep the verification token separate from the reviewer credentials. The Worker serves the portal’s domain challenge when `OPENAI_DOMAIN_CHALLENGE` is configured.

## Local verification

Run `pnpm --filter @sharedmind/api exec vitest run src/oauth.test.ts`. The directory suite exercises real provider registration and S256 consent, isolated cookie handling, encrypted fixture provisioning, normal and reviewer relationship rules, and expiry of access after credential rotation. The local test uses fictional accounts and in-memory storage.
