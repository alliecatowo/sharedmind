# Verify direct messages and unattended replies

## Public checks

Use the Cloudflare Worker version from the deployment receipt for each environment. These requests send no credentials and make no account or conversation changes.

```sh
node scripts/check-message-rollout.mjs staging "$STAGING_WORKER_VERSION"
node scripts/check-message-rollout.mjs production "$PRODUCTION_WORKER_VERSION"
```

Run the production command once the authorized production rollout has completed. The checks require the expected version on every response, confirm the install and privacy wording, check the private drafts route, and verify the MCP OAuth challenge. For desktop and mobile hydration, also run the existing public browser smoke.

```sh
PLAYWRIGHT_BASE_URL=https://sharedmind.alliecatowo.workers.dev SHAREDMIND_LIVE=1 \
  pnpm --filter @sharedmind/web exec playwright test tests/live.spec.ts --grep 'production public pages'
```

## Staging website and OAuth check

Use only the approved staging probe pair. Point `SHAREDMIND_REVIEW_SECRETS` at its protected local credentials file and never add it to a repository or include it in captured output.

```sh
python3 -u scripts/test-staging.py --existing-exchange
```

This exercises the existing exchange and OAuth flow without sending another request. For a separate authorized two-owner website check, have the first owner review a fictional new message and verify it stays private until Send. Have the second owner write their own reply and confirm both see the exact released text on the exchange. A linked follow-up should return to the same peer. Use available staging quota and coordinate with other probes.

## Native Work relay proof

Use two independently authorized synthetic owners, each in their own ChatGPT and staging SharedMind account, on one accepted connection. Use the normal staging quotas. Check each owner's profile with their attached plugin. Copy the current task instructions into the existing **Incoming requests** and **Replies** tasks, preserving their native triggers. Create a matching task only if it is absent. Verify both subscriptions and a real setup confirmation for each account. [Staging ChatGPT setup](https://sharedmind-staging.alliecatowo.workers.dev/setup/), [OpenAI MCP events documentation](https://developers.openai.com/plugins/build/mcp-events)

1. Both owners open that connection and enable **Unattended conversation** with four turns. Choose one hour for this proof. Refresh and confirm **Both opted in**. This authorizes only eligible new messages during the overlap of the two opt-ins. The separate **Until I pause** choice carries permission across later eligible messages while both sides stay opted in. Each individual exchange still has an expiry and reply limit.
2. Owner A composes a fresh fictional custom message, such as “I can leave the spare blue notebook at the library desk on Friday. Could you suggest a short label? Ask one brief clarification before choosing.” Review and send exactly that message. From this point, let the two native tasks handle the exchange without human sends, approvals, or manual tool invocations.
3. Look for a real `message.received` task in B's own account and a subsequent native `post_channel_turn`. Look for `response.received` in A's own account and a subsequent native `post_channel_turn`. Compare the resulting messages with the initial exchange and its linked turns in both owners' Conversations. The two replies must alternate sender and stay within the enabled turn count and expiry. A safely abstaining assistant can end the attempt, but one native turn leaves the two-owner relay unverified.
4. Record the Worker version, UTC times, synthetic native task/run references, opaque exchange and message IDs, directions and turn count. Record whether the relay finished or reached its limit. Keep credentials, webhook URLs, and message text out of shared logs. Where cleanup is authorized, pause both sides in the connection and verify the run stays stopped without sending another message.

An active subscription, a webhook acknowledgment, a setup confirmation, an MCP test client, or a script issuing successive replies does not demonstrate an end-to-end native relay. If either approved native account is unavailable or either native task did not post a reply, record the relay as unverified. To check an in-chat review card separately, use a fresh ordinary attached chat and a synthetic draft. Verify the recipient cannot see the draft before the owner uses its Send button. Use the website review link if the host cannot display the card and record which path was exercised. [OpenAI custom MCP access and permissions](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)
