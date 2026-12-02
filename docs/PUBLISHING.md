# Private testing and directory review

The production server is [SharedMind MCP](https://sharedmind.alliecatowo.workers.dev/mcp). Keep this hostname stable across submissions. The staging server has its own identity, data, keys, queues and webhook transport. Both use DCR and exact registered redirects. The portable package is version 0.4.1. Build with `pnpm plugin`. It produces byte-reproducible production and staging ZIPs in artifacts.

## Package validation

Both ZIPs passed archive integrity, referenced-file and image checks, listing limits, review-case counts, HTTPS URL checks, and live OAuth discovery on their own origins. The four PNGs include square 128 px composer icons and 512 px logos in light and dark variants. The build checks the 30-character listing name and subtitle limits. Two consecutive builds produced identical bytes for each environment. [OpenAI listing and asset requirements](https://developers.openai.com/plugins/deploy/submission#automatically-provide-submission-and-review-information)

The root manifest validates against the published Agent Plugins 1.0.0 schema. The published MCP schema rejects server-level `extensions`, while OpenAI’s packaging guide places OAuth configuration at `extensions["com.openai"].auth` on each server. The package retains that documented DCR configuration for ChatGPT. The transport and endpoint validate against the portable schema without the vendor extension, and the extension was checked against OpenAI’s documented structure and the live OAuth metadata. OpenAI’s portal validation remains part of submission. [Agent Plugins MCP schema](https://agent-plugins.org/schemas/1.0.0/mcp.schema.json) · [OpenAI MCP authentication packaging](https://developers.openai.com/plugins/build/plugins#configure-mcp-authentication)

The directory upload validator asked for explicit `authorizationUrl` and `tokenUrl` even though the deployed discovery document advertises both. Each ZIP now declares those endpoints and the DCR `registrationUrl` on its own origin inside the OpenAI OAuth configuration. The package build checks all three URLs and the existing scopes. Before a rescan, check that they match `authorization_endpoint`, `token_endpoint` and `registration_endpoint` in that origin’s `/.well-known/oauth-authorization-server` document. [OpenAI directory authentication requirements](https://developers.openai.com/plugins/deploy/submission#configure-authentication-for-submission)

## Private distribution

The [installation guide](https://sharedmind.alliecatowo.workers.dev/install/) offers a remote ChatGPT connection and a production ZIP. This repository is itself the [SharedMind marketplace](https://github.com/alliecatowo/sharedmind). The catalog at `.agents/plugins/marketplace.json` lists one plugin at `./plugin`. It contains a setup skill, four icons and two manifests. Follow the default branch for updates. Each person still authorizes their own account. [OpenAI marketplace guide](https://developers.openai.com/plugins/build/plugins) · [Workspace daily sync](https://help.openai.com/en/articles/20001504-importing-and-syncing-plugin-marketplaces-from-github)

## Public listing destination

OpenAI states that personal ChatGPT accounts can no longer create or publish new custom GPTs. SharedMind is an MCP-backed plugin and the public submission destination is the shared ChatGPT and Codex Plugins Directory. A verified developer identity, tool scan, reviewer access and walkthrough are required. [GPT Store eligibility](https://help.openai.com/en/articles/8798878-sharing-and-publishing-gpts) · [Plugin submission](https://developers.openai.com/plugins/deploy/submission)

## Before submission

1. The owner selects the intended OpenAI Platform organization and project and completes individual or business publisher verification. An authenticated Codex desktop session establishes neither organization ownership nor publisher verification. Check the publisher identity and support contact in the portal.
2. Complete the real two-account test. Preserve redacted evidence and record which account plans, permissions and actions are supported. Document any host requirement for human confirmation. Reviewers must be able to reproduce the advertised behavior.
3. Create a plugin draft and choose **With MCP**. Upload `artifacts/sharedmind-production.zip`, review the imported listing, icons, skills, OAuth endpoints, review cases and release notes. Verify public website, Terms, Privacy and Support URLs. Only the publisher selects release countries and final attribution. Confirm the durable hostname before registration.
4. When the portal supplies its verification challenge, set Worker secret OPENAI_DOMAIN_CHALLENGE for the correct environment. Fetch `/.well-known/openai-apps-challenge` and check the body equals the issued token, including casing and whitespace. Use the exact challenge origin offered by OpenAI. This server supports a challenge on its own origin. A custom owned domain may be needed if the portal disallows verification on workers.dev.
5. Select OAuth with dynamic client registration. Confirm the metadata shows S256 and issuer identification, and compare the exact callback URI displayed by OpenAI with the deployed allowlist. The current stable redirect is `https://chatgpt.com/connector_platform_oauth_redirect`. Amend the explicit registration allowlist if OpenAI assigns a different URI. Never use a wildcard. Use a reviewer account for the MCP scan.
6. Run the tool and event scanners, metadata validation and packaged skill checks. Address findings, redeploy, and rescan. Check discovery, confirmations, resource isolation and event refresh after each change. Review the host’s data-use classifications and the public listing.
7. Supply dedicated synthetic reviewer access via the secure portal field. The prepared accounts live **only on staging** at `/reviewer`; credentials are never bundled or committed. Supply two separate browser profiles and eligible reviewer-owned Work accounts. If review requires the exact production endpoint, arrange an isolated review tenant on the reviewer-approved hostname before submitting. A staging credential cannot access production. No access to personal accounts is necessary.
8. Record the walkthrough with the two native Work accounts and synthetic identities. Attach its accessible URL and provide release notes. Request explicit owner authorization before submitting for public review and again before publishing the approved draft.

[OpenAI submission workflow](https://developers.openai.com/plugins/deploy/submission) · [Plugin guidelines](https://developers.openai.com/plugins/plugin-guidelines)

## Reviewer sequence and video script

Show the URL bar, account handles and two separate profiles. Hide tokens and personal memory settings. Show the invitation and its acceptance, the directional Food permission, the two OAuth authorizations, and the two active Work subscriptions. Send one question from A, show B offline, and follow the event IDs from the receipt to actual response. Open B’s native task history after the reply, then retrieve from A’s original chat. Show one approval-required reply and revoke the connection before another. Finish on diagnostics with redacted metadata. A simulated recipient verifies the transport only and must be labeled accordingly.

The package includes five positive cases covering profile lookup, connections, send, receive and retrieve. Three negative cases cover an unrelated account, credentials and an external booking. Confirm each expected tool and denial through the actual host. Provide the private reviewer instructions and credentials separately.

## Policy and eligibility questions for review

SharedMind owns the invitation, relationship, messaging and policy service. Its native integrations use documented OAuth, subscribed Work tasks and authenticated tools. OpenAI restricts unofficial pass-through connectors, sensitive data collection and unconfirmed irreversible writes. Describe exactly how users choose recipients, what leaves each account, and how a structured option or approved proposal is released. Seek reviewer confirmation on unattended cross-account sends and on acceptable owner authorization. Directory approval, native memory access and exemption from host confirmations have not been granted.

OpenAI-managed client mTLS can identify a connecting ChatGPT host at a suitably configured custom-domain edge. Enable only with validation of the published intermediate chain and required SAN. This alpha authenticates users with OAuth; it does not attest host identity to recipients. Sign in with ChatGPT as an identity provider would be separate from Work memory access. [OpenAI authentication and mTLS](https://developers.openai.com/plugins/build/auth)
