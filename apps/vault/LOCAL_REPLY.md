# Reply from a local Vault bank

An incoming SharedMind request can be answered with one reviewed note from your local Vault. This works with a SharedMind website account and an accepted connection. The Mac app and CLI both search the selected bank locally.

## Use the Mac app

1. Copy the incoming conversation URL from the SharedMind website.
2. Open your local vault in review mode. Under **Review and banks**, enable editing for the account and inspect a named bank.
3. Open **Reply to a SharedMind exchange**, paste the URL and choose **Connect exchange**. Follow the authorization link to check the signed-in recipient and sender. Choose **Allow this exchange** and paste the one-use code into the vault.
4. Read the question and pick a note. You can search for another word within the same bank. Check the exact wording and choose **Send this wording for approval**. The vault sends that wording over HTTPS. SharedMind encrypts it for storage.
5. Open **SharedMind Approvals** to approve or decline. The sender sees the reply only after you approve it.

## Use the terminal

1. Open the incoming conversation on SharedMind and choose **Reply from a Vault on this computer**. Open **Use the terminal** and choose **Copy command**.
2. In your SharedMind checkout, run the copied command. It prompts for your bank name and Vault account label as literal text. The default Vault account label is `personal`. For example:

   ```sh
   pnpm vault reply "Fieldwork" --account Personal --exchange "https://sharedmind.alliecatowo.workers.dev/conversation/?id=<conversation-id>"
   ```

   Add `--vault /path/to/archive.smvault` before `reply` to select a different Vault. Add `--no-open` after `reply` to open the printed consent link yourself.

3. Unlock the Vault in the terminal. On the SharedMind consent page, verify the signed-in recipient and sender. Choose **Allow this exchange** and paste the one-use code into the terminal's hidden prompt.
4. Read the incoming question and choose a matching note. The terminal shows its exact wording with line breaks and other control characters escaped for display. Type `PROPOSE` to send that wording over HTTPS. SharedMind encrypts the draft before storing it for approval. Press Enter to cancel.
5. Open **Approvals** in SharedMind, verify the draft, and choose **Approve this exact reply**. The sender receives the exact wording as a normal SharedMind response. Use **Revoke local access and discard its pending reply** from the conversation's local-reply page to discard the draft while keeping the exchange open.

The local lookup reads only the selected bank. It uses word matches to shortlist up to eight reviewed notes for the owner to choose from. The host receives just the selected wording and an idempotency key. Bank names, candidate IDs, evidence, source transcripts, the rest of the bank, and the Vault passphrase stay local. The dedicated authorization grants access to the question and one pending draft for the selected exchange. It expires after at most ten minutes or when the site session or exchange expires. It does not modify existing assistant connections.

## When access changes

- **Before sending:** The terminal opens the connection, then briefly reserves the Vault for the final bank membership, wording, review revision, and source evidence checks and the request send. A local edit or removal that commits first blocks the upload. The Vault file needs to be writable for this reservation.
- **After sending:** The Vault releases its reservation before waiting for the receipt. If you edit or remove the note after sending starts, use the SharedMind page to revoke the hosted grant and discard the uploaded copy. Approval rechecks the grant, site session, active connection, exchange lifetime, and disclosure policy in the same transaction that releases the reply. The Vault sends no updates while offline. The pending draft also becomes unavailable when its hosted grant expires.
- **If another reply wins:** The exchange accepts one response path. A simultaneous native assistant proposal or owner action may complete first. Check the conversation and **Approvals** before retrying a terminal command with an unclear network outcome.

The browser displays the one-use code in the authenticated page. The CLI binds redemption to the proof it generated for this exchange using SHA-256. Credential values are submitted in the request body or authorization header. The grant is separate from the MCP OAuth installation.

## Synthetic verification

The foreground CLI loopback test uses the production broker and consent route handlers, local SQLite implementing the D1 binding, and a genuine terminal process reading a fictional SQLCipher bank. It verifies that neither preview nor proposal gives the sender the wording and that the sender receives the exact string after recipient approval. The API suite also checks expiry and connection, policy, account, revocation, and native-answer races. The Vault suite checks changed notes, changed review revisions, cancellation, origins, and write reservation order and release.

```sh
pnpm test:vault
SHAREDMIND_LOCAL_REPLY_E2E=1 pnpm --filter @sharedmind/api exec vitest run src/broker/local-reply.test.ts
```

On a staging release with migration `0010_local_reply.sql` applied, the optional staging smoke uses real TLS and the two dedicated staging protocol-probe accounts. It performs one exact-release trial and one revoke-before-release trial using temporary fictional archives. It cancels any unsettled test exchanges, restores any policy it temporarily changed, revokes a connection only if it created that connection, and signs out the new probe sessions. Released synthetic messages follow the ordinary staging retention settings. Supply the serving Worker version UUID and the existing private staging credential file. Coordinate exclusive use of the probe identities before running:

```sh
uv run --locked --project apps/vault python apps/vault/tests/staging_local_reply.py \
  --expected-worker-version STAGING_WORKER_VERSION_UUID \
  --credentials-file /path/to/staging-secrets.json
```
