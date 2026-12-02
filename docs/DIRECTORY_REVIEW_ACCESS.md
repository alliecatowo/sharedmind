# Production directory review access

The exact production MCP endpoint is the normal OAuth server. Its public login continues to use passkeys. Directory review has a separately enabled sign-in at `/reviewer` with a dedicated browser cookie. The route is available only in production with the review flag, two distinct credentials, and the existing authentication rate limiter. Directory demo accounts use the hosted inbox, OAuth and approval flows. Local Vault pairing is unavailable for the demo cohort. Staging continues to use its existing reviewer and probe accounts.

## Configure the demo

1. Apply migration `0017_directory_review.sql` with the reviewed Worker release. Keep the review login off until the isolated fixture is needed.
2. Set `DIRECTORY_REVIEW_PASSWORD_A` and `DIRECTORY_REVIEW_PASSWORD_B` through Worker secret management. Generate independent random 32-byte values encoded as unpadded base64url. The resulting passwords have 43 characters. Set `DIRECTORY_REVIEW_ENABLED` to `1` for the production Worker when the reviewer window starts. Manage all three values through deployment controls.
3. Use the production `/reviewer` URL in a clean browser profile. Use `directory-review-alder` with A and `directory-review-birch` with B. The first successful sign-in creates both synthetic accounts, their accepted connection, and the prepared exchanges. Use Alder as the primary reviewer. Alder has an unanswered incoming Food request from Birch, an earlier private draft that belongs to Birch, and a released answer to Alder’s latest seeded outgoing question. The transaction aborts on a fixture collision. Later logins keep the existing review data. Start the first sign-in when the review needs the sample.
4. Open the production MCP connection and complete its normal OAuth consent. The exact portal callback is authorized in production. In a clean browser, the portal authorization offers standard passkey sign-in and account creation. Open the **Directory reviewer sign-in** option to use a demo account and return to the same authorization request. Direct `/reviewer` opens the reviewer form. Use separate browser profiles for the two synthetic identities. [OAuth configuration](https://developers.openai.com/plugins/build/auth)
5. Run the tool scan with a managed reviewer, then verify a fictional exchange in both profiles. Check exact draft preview, explicit release, and the recipient’s inbox. An invitation crossing between a reviewer and a normal account must fail in either direction. Keep the accounts available through subsequent reviews. Supply the private credentials and sign-in instructions only in the portal’s Review details field. [OpenAI reviewer requirements](https://developers.openai.com/plugins/deploy/submission#complete-review-information)

Set the flag to `0` to close the review route and suspend reviewer sessions, OAuth, and queued callbacks. Rotate at least one password before re-enabling to invalidate credentials issued under the earlier configuration. This leaves the fixture data and normal accounts in place. Keep the verification token separate from the reviewer credentials. The Worker serves the portal’s domain challenge when `OPENAI_DOMAIN_CHALLENGE` is configured.

## Repeat an aged or completed case

The seeded Food request is answerable for 24 hours from the first successful reviewer login. The deadline uses server UTC time and runs across calendar days. The seeded released answer remains available for up to 90 days, subject to the account’s retention setting.

- For a fresh incoming Food case, sign into Birch in its own profile. Compose a custom Food request to Alder asking which fruit travels well in a fictional picnic lunchbox, then send it as Birch. Open Alder’s inbox and save a new private response draft. Review that draft in Alder before release.
- For a fresh reply-retrieval case, send a fictional question from Alder. In Birch’s profile, open the exact incoming exchange and send a fictional answer. Return to Alder and retrieve that released answer.

Logging in again or rotating credentials preserves existing review activity and its expiry times.

## Local verification

Run `pnpm --filter @sharedmind/api exec vitest run src/oauth.test.ts`. The directory suite exercises real provider registration and S256 consent, isolated cookie handling, encrypted fixture provisioning, normal and reviewer relationship rules, and expiry of access after credential rotation. The local test uses fictional accounts and in-memory storage.
