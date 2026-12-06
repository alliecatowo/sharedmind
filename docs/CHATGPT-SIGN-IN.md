# Sign in with ChatGPT on SharedMind

The website can optionally use OpenAI as an identity provider. A new owner chooses a SharedMind username and selects **Continue with ChatGPT**. An existing owner can sign in with their passkey, then select **Link ChatGPT sign-in** in Settings within five minutes. Future ChatGPT sign-ins return to that explicitly linked account. A passkey owner can remove the link in Settings and end SharedMind browser sessions opened with ChatGPT. An owner with only a ChatGPT sign-in can close their SharedMind account in Settings.

A signed-in owner can also open **Settings → Passkeys → Add a passkey** on a new device or security key. Sign in within the previous five minutes using a registered passkey or a linked website sign-in provider. The new passkey opens the same account on the hostname where it was enrolled.

## Publisher configuration

As of December 2026, OpenAI offers website identity sign-in to selected partners. Request a website OAuth client through the publisher’s existing OpenAI contact or the [official client request](https://developers.openai.com/siwc/request-client-id). The provider typically issues an `oaiapp_` client ID and specifies the token-endpoint authentication method. Register each exact callback, such as `https://sharedmind-staging.alliecatowo.workers.dev/api/auth/chatgpt/callback` for staging and `https://sharedmind.alliecatowo.workers.dev/api/auth/chatgpt/callback` for production. Use the deployed origin for a custom domain. Separate clients per environment keep their publisher setup and identity mapping independent. [Website integration](https://developers.openai.com/siwc/website)

| Worker setting | Value |
| --- | --- |
| `OPENAI_SIWC_CLIENT_ID` | The OpenAI-issued website client ID for this environment |
| `OPENAI_SIWC_TOKEN_AUTH` | The issued method: `none`, `client_secret_basic`, or `client_secret_post` |
| `OPENAI_SIWC_CLIENT_SECRET` | Worker secret for a confidential client using either `client_secret_*` method |
| `OPENAI_SIWC_IDENTITY_SCOPES` | Defaults to `openid`. Use `openid profile email` if the provisioned client requires the identity scopes shown in OpenAI's examples. |
| `OPENAI_SIWC_ENABLED` | `true` after client registration and the corresponding callback are ready |

Apply migration `0013_chatgpt_sign_in.sql` before testing the option. First test real consent on the provider-approved staging hostname with a designated test identity. Verify onboarding, returning sign-in, link, unlink, and logout before enabling production. `GET /api/auth/chatgpt/status` reports the option only for an explicitly enabled and complete configuration. Leave `OPENAI_SIWC_ENABLED` unset to keep passkey-only sign-in. [OpenAI discovery metadata](https://auth.openai.com/.well-known/openid-configuration)

Website sign-in uses an inbound identity client from OpenAI. The existing plugin registration, domain verification challenge, and broker OAuth are separate. The open-source ChatGPT plan usage flow grants separate API scopes for local tools. [Sign in with ChatGPT quickstart](https://developers.openai.com/siwc/quickstart)

## Identity and sessions

The backend discovers endpoints at the pinned OpenAI HTTPS issuer, binds the start and callback using an expiring browser cookie and one-use state, exchanges the code with S256 PKCE, and verifies the ID token signature, issuer, audience, expiration, issuance time and nonce. The authorization requests `openid` by default because the website needs only a verified account identifier. OpenAI's guide shows `openid profile email` for identity-only sign-in. Confirm the accepted scope with the provisioned client during staging and select the broader identity scopes explicitly only if required. SharedMind keeps the verified issuer, client, and hashed subject, and tracks which first-party sessions used that identity. This mapping goes away on account deletion. SharedMind uses its own revocable website session cookie and discards the ID token, access token, refresh token, email, name, and picture. [Website integration](https://developers.openai.com/siwc/website)

Local tests use signed synthetic tokens and a disposable database. OpenAI partner provisioning and a live consent round trip remain to be verified. SharedMind supports first-party logout and unlinking. OpenAI’s optional automatic account-security notifications require separate publisher configuration and a verified backchannel implementation. [Account security notifications](https://developers.openai.com/siwc/account-security-notification)


## GitHub website sign-in

A separate GitHub App supports sign-up, sign-in and deliberate account linking. Register the deployed origins with the callback path `/api/auth/github/callback`, disable webhooks, and leave repository and account permissions empty. Set Worker secrets `GITHUB_SIGNIN_CLIENT_ID` and `GITHUB_SIGNIN_CLIENT_SECRET` for each environment. The website offers the option when both are set.

The OAuth code flow uses browser-bound one-time state and S256 PKCE. SharedMind reads the authenticated numeric GitHub user ID, stores a provider-scoped hash, and discards the token. An existing passkey owner can link a GitHub identity in Settings after a fresh passkey sign-in. Changing a GitHub username or email has no effect on the mapping. Removing the linked identity ends its SharedMind sessions.

[GitHub web authorization flow](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app)
