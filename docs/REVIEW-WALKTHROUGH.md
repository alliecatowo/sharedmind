# Reviewer walkthrough provenance

The [reviewer walkthrough](https://sharedmind.alliecatowo.workers.dev/review/walkthrough/) opens with an observed ChatGPT Work update after a teammate edited a project. A separate film follows two Codex sessions across an edit. Three captures then show a decision in the plugin workspace and link to the interactive sample. A captioned messaging recording, transcript, two native ChatGPT stills and test receipts follow.

## Project workspace stills

The first three images show the actual `open_project_workspace` card from the 0.7 release candidate at `35cf9dd`. Chromium rendered the registered HTML resource inside an `allow-scripts` sandbox using its MCP Apps bridge. Each call reached the local OAuth-protected MCP worker with separate fictional editor and owner grants and an in-memory SQLite binding. The images are cropped, lossless WebP captures.

- **Search.** At revision 3, Ellis searched for “footbridge.” Keyword retrieval returned Maya’s version 1 route decision with its source link.
- **Review.** Ellis prepared the decision “Print the guide on waterproof paper.” The card displayed the project, owner, audience and exact wording.
- **Publication.** Clicking Add to project reached the private publish tool. It returned revision 4. A fresh read as the owner returned both entries with the original authors and complete wording.

The public Tideway sample uses the same fictional setting. It opens independently of the MCP fixture. For the project card regression flows, use the OAuth-backed project handoff test and the desktop/mobile cases in `apps/web/tests/mcp-project-workspace.spec.ts`.

## Recording

The 116-second, silent H.264 recording contains fourteen edited local browser segments with assertion-verified still holds followed by two clearly labeled native ChatGPT stills. It is approximately 1.13 MiB, 1280 × 1036, with the MP4 index at the front for progressive playback. Captions are printed into the recording and supplied separately as WebVTT. There is no autoplay, external media embed, analytics, or sign-in requirement on the page.

The local capture was made on December 2, 2026 UTC from a checkout based on `7d0dd7c` (the 0.4.1 OAuth packaging correction). Its messaging interface and broker are the released 0.4.0 implementation. Package 0.4.2 adds the recording URL, changes the directory category to Communication, and updates factual contact copy; it does not introduce new messaging semantics.

### Local browser segments, 00:00–01:38

Fictional Alice and Fictional Bob have separate browser sessions, separate dynamically registered S256 OAuth clients, an accepted connection, and an isolated loopback TLS Worker with local D1. The random fixture sessions and encryption key exist only for that run. The recording excludes login, browser chrome, storage state, and protocol headers. All sample wording concerns a fictional blue notebook.

The real MCP and website endpoints perform these operations:

1. `get_profile` and `list_connections` identify Alice and her accepted connection.
2. `send_message` creates a private draft. Bob has no conversation before Alice chooses **Send this exact message** on the website.
3. `list_inbox`, `get_message`, and `get_receiving_agent_instructions` let the scripted recipient inspect the released request and its rules.
4. `propose_response` returns `awaiting_approval`. Alice still sees only the original message. Bob separately chooses **Approve this exact reply** on the website.
5. `list_conversations` and `get_conversation` retrieve the exact released reply; Alice refreshes to read it.
6. Alice and Bob independently opt into four automatic turns for one hour. Alice's one-sided opt-in is inactive. A new owner-confirmed message starts a run only after both are enabled.
7. Two scripted `post_channel_turn` calls alternate, the second with `finish: true`. The first call's exact retry returns the same receipt. The website shows two of four turns used and a finished run with its linked follow-up.
8. A third turn is rejected with `channel_inactive`; Alice pauses her side and the channel becomes inactive.

Each segment retains a short real browser action and then holds the completed screenshot captured after the assertions passed. The assembler decodes every held frame and compares it against that screenshot, rejecting an average grayscale error above 1/255; this prevents a navigation/loading screen from being held beneath a completed-step caption. The sanitized JSON is generated from checked results, not hand-authored fake receipts. It omits disposable IDs and credentials, retains fictional wording and bounded states, and records assertions against the persisted database: sequences 0, 1, 2, with only the final step marked finished; three `message.received` and two `response.received` records across the ordinary and unattended examples.

**Host boundary:** a scripted authenticated MCP client supplies these assistant turns. It is not ChatGPT. The fixture does not execute native background tasks or remote event callbacks; queued delivery indicators remain visible. The recording verifies website/broker behavior, not natural-language tool selection, negative-prompt policy behavior, or two autonomous native ChatGPT hosts.

### Native cutaways, 01:38–01:56

The release tester captured two public-safe crops exported from an actual ordinary ChatGPT staging session on the same date. Only dedicated fictional reviewer identities and sample wording remain. The PNG pixels are unchanged from the supplied crops; the video scales and letterboxes them. They are not reconstructed chat screens.

- `native-reviewed-exchange-and-draft.png`: the actual host displays the previously released fictional answer **Pinecone Ledger** and a new **pending** map-club draft from reviewer-alder to reviewer-birch. The native session also checked its profile and accepted connection, as observed by the release tester; that tool activity is not shown in this crop.
- `native-approval-card.png`: the actual sandboxed **Review private messages** card displays the exact recipient and sample text, with **Send this wording** and **Keep private** controls. The release tester selected **Keep private** for this new example. The image does not show a send, and the new map-club draft was not sent. The earlier released answer is a separate exchange.

These stills establish that this staging session rendered those outputs and the review card. They do not show unattended execution or a second independent native host. Any outstanding native/platform review cases remain separate from this evidence. Directory approval is not implied.

## Reproduction

Use only an isolated checkout and fictional fixtures. No staging or production account is needed for the local capture.

```sh
pnpm install --frozen-lockfile
pnpm --filter @sharedmind/web build
pnpm --filter @sharedmind/web exec playwright install chromium
python3 scripts/record-review-walkthrough.py --output /tmp/sharedmind-review-recording
python3 scripts/assemble-review-walkthrough.py /tmp/sharedmind-review-recording \
  --output /tmp/sharedmind-review-media --ffmpeg /path/to/ffmpeg
```

The recorder creates an empty disposable D1 database, applies repository migrations, seeds only its two fictional local sessions, then deletes that database and its key on exit. Browser requests are restricted to the loopback origin. Native stills are not generated or imitated by the script. To include the two already approved release-tester crops, copy the public PNGs into the recording folder and provide a `native-stills.json` list with `image`, `title`, and `caption` fields; the assembler visibly marks these as native staging stills. Otherwise it produces only the fourteen synthetic browser chapters. Raw local footage and temporary cut timings stay outside the repository; publish only the reviewed output assets.

The assembler needs ffmpeg with libx264 and drawtext. Its default font path is macOS Arial; use `--font` on other platforms. Run `pnpm --filter @sharedmind/web test:browser tests/review-walkthrough.spec.ts` against the static build to verify desktop/mobile playback, captions, provenance, account-free access, no writes or external requests, dark theme and accessibility.

## Asset checksums

| Asset | SHA-256 |
| --- | --- |
| `sharedmind-messaging.mp4` | `ce3c23eb90d7a74f5cf2a8686a22c2a2f4a5a007ca86476c4894aca443396de3` |
| `sharedmind-messaging.webm` | `2beca15804452ccc1fe3205bcc6e00d59c102d2c549e12030013b0dd24419c0c` |
| `sharedmind-messaging-receipts.json` | `c762ddb0fda3619746596207f34be365254c180916369333fb600667765ca200` |
| `native-reviewed-exchange-and-draft.png` | `d551f41ea1ad91dc5c77f66074e36fd21744456eb19fc4ad537296258ea9fc91` |
| `native-approval-card.png` | `ccc43f5b73124ceb7a8d11cdd366673a1cf635b5a4c85de14a09d0a645d7fc03` |

The plugin's `extensions.com.openai.review.demo_recording_url` points at the public page. This is a supported review field in the [official submission reference](https://developers.openai.com/plugins/deploy/submission#configure-onboarding-review-and-publication). The [submission error reference](https://developers.openai.com/plugins/deploy/submission-errors) explicitly lists **Communication** as a supported category. Hosting the URL does not by itself complete the required test cases, reviewer access, tool scan, or publication review.
