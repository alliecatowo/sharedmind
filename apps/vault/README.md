# SharedMind Local Vault

Keep the original export on your computer, find the turn behind a memory, and choose the wording an assistant can read. This is a separate desktop tool in the SharedMind repository. The hosted memory library works with an ordinary account in the browser.

## Try a notebook in your browser

Open the [vault guide](https://sharedmind.alliecatowo.workers.dev/vault/) and choose **Try in this browser**. Review a fictional conversation, select a passage, edit it alongside the original, and download the selected titles and text as JSON. **Choose another file** accepts supported small exports on this device. Closing the dialog clears its state. The downloadable notes can be imported as neutral JSON into the hosted library.

## Open the Mac app

Open **SharedMind Vault** and choose **Try the demo** to explore fictional conversations, or **Create vault** to choose a new encrypted file. The Mac app includes its runtime and opens the local workspace in your browser. Build it from this checkout with `pnpm vault:desktop`. [Mac and CLI downloads](https://github.com/alliecatowo/sharedmind/releases/tag/vault-v0.6.0) · [Mac launcher](desktop/README.md) · [Guided file import](IMPORT_UI.md)

## Try the fictional notebook

The demo opens the Tideway transcript beside the source list. Select **Inspect turn** to see its archive record. **Back to transcript** returns to the same turn. Use **Search filters** to include alternate branches, hidden turns or a historical import.

From the repository root, run:

```sh
pnpm vault:demo
```

The demo requires `uv` on your PATH. The first run installs the locked Python dependencies. A browser opens on this computer, showing two fictional conversations. Search **footbridge**, open the original turn, then select **Review and banks**. The Fieldwork bank contains one deliberately kept project decision. Other suggestions are waiting for review. Closing the terminal process with Ctrl-C removes the temporary demo vault.

## Ask about one shared project on your Mac

In a SharedMind project, open **Connect another agent**, choose **Other MCP client**, and create a read-only project key. On a Mac with Apple Intelligence enabled, its model available and the Swift command-line tools installed, download the [0.6.0 Python wheel](https://github.com/alliecatowo/sharedmind/releases/download/vault-v0.6.0/sharedmind_vault-0.6.0-py3-none-any.whl) and the [release checksums](https://github.com/alliecatowo/sharedmind/releases/download/vault-v0.6.0/SHA256SUMS). In the download folder, compare the first command’s digest with the wheel’s line in SHA256SUMS. Then install with uv and run the reader.

```sh
shasum -a 256 sharedmind_vault-0.6.0-py3-none-any.whl
uv tool install --python 3.14 ./sharedmind_vault-0.6.0-py3-none-any.whl
sharedmind-vault project ask
```

If uv reports that its executable directory is missing from PATH, run `uv tool update-shell` and open a new terminal. From a source checkout with pnpm and uv, the same command is `pnpm vault project ask`.

Paste the key at the hidden prompt and enter a question such as “Where should the print proofs be delivered?” The command fetches the current project handoff, asks Apple's model to choose a supporting passage locally, then rereads the source before returning it. Its JSON result includes the exact passage, original author, latest editor, entry version, project revision, and source link. An unsupported question returns `insufficient_evidence`. Opening the source link requires website access to the project.

The question stays on the Mac. The Vault keeps the key and project contents in process memory. SharedMind records the project reader’s last read time and revision. The command examines recent entries first, up to six pages, 32 entries, or 32,000 characters. The coverage counts tell you how much of the project it examined. A changed project or revoked key requires a fresh request with current access.

For a staging project, add `--environment staging`. A script can supply the key through a secret-managed `SHAREDMIND_PROJECT_TOKEN` environment variable and a question on stdin. A positional question is convenient for fictional data and can appear in shell history. Each run works independently of your local archive and its passphrase.

## Bring your own export

```sh
pnpm vault init
pnpm vault import ~/Downloads/chatgpt-export.zip --account personal
pnpm vault snapshots
pnpm vault search "field notebook"
pnpm vault compile --all
pnpm vault browse --review
```

Choose a strong passphrase in the terminal. The default file is `~/.sharedmind-vault/personal.smvault`. To choose another file, insert `--vault /path/to/file.smvault` **before** the command. Each label separates a source account inside this owner-unlocked file. Anyone who unlocks the whole vault can read every label. Use a different encrypted file and passphrase for a separate owner.

SQLCipher protects the original file, index, candidate ledger and banks together. The source export you downloaded and any JSON or ZIP you later export have their original plaintext format. Keep the passphrase for each backup. The app has no recovery key. For scripted runs, the explicit `--passphrase-stdin` option reads a line from standard input. Supply that line from a secret store. Avoid putting a personal passphrase in a command, environment file, or assistant configuration.

A tool or third party that receives released wording can retain a copy. On this Mac or another device with the repository, `pnpm vault --help` lists every operation. After dependencies are installed, `uv run --offline --frozen --project apps/vault sharedmind-vault …` runs from the local cache.

### Verify and back up a Vault

```sh
pnpm vault verify
pnpm vault verify --deep
pnpm vault backup /existing/private/folder/notebook-backup.smvault --new-passphrase
pnpm vault --vault /existing/private/folder/notebook-backup.smvault verify --deep
```

`verify` checks SQLCipher page authentication, SQLite structure and foreign keys, required schema and search document records, source block layout, and review and bank records. `--deep` also streams every captured original, including empty files, and compares byte counts and SHA-256. It checks evidence offsets and fingerprints against indexed turns, bank wording hashes, and on-device suggestion receipt references and totals. The JSON report gives counts and fixed issue codes. A failed check exits with status 1. Verification opens the Vault read-only and never repairs the file. [SQLCipher integrity documentation](https://www.zetetic.net/sqlcipher/sqlcipher-api/#cipher_integrity_check)

`backup` takes a consistent snapshot of the live Vault and deeply verifies a separately encrypted copy before publishing it as one owner-only file. Choose a new filename in an existing directory on a filesystem that supports hard links. If a writer keeps the database busy, retry once writes settle. The copy includes the originals, indexes, review history and banks. Subsequent edits or deletions in either file are independent. Open a backup directly with `--vault PATH` and its passphrase. Both recovery commands also support older Vault schemas without upgrading the source. [SQLite Online Backup API](https://www.sqlite.org/backup.html)

With `--new-passphrase`, the terminal prompts twice for the backup passphrase. Without that option, the same passphrase opens both files. Automation can opt into `backup PATH --new-passphrase-stdin`. Supply the new passphrase and its confirmation on two lines, following the source passphrase line if you also used the global `--passphrase-stdin` option. Supply them through a private pipe from a secret store.

## What an import captures

| Source | Capture and retrieval |
| --- | --- |
| ChatGPT | Choose the ZIP or a conversations JSON array. The exact input, archived files, parent/child links, alternate branches, roles, timestamps and raw mapping nodes are retained when present. |
| Claude.ai | Add `--provider claude` to import a supported conversation export. The index recognizes human/assistant text and records structural limitations. Ambiguous branch selection is excluded from automatic proposals. |
| Claude Code | Add `--provider claude-code` for an explicitly selected session `.jsonl`. The full file stays encrypted. Supported turns are searchable with UUID, parent, and line provenance. Session text is browse-only. [Claude Code import guide](CLAUDE_CODE.md) |
| Gemini Apps | Add `--provider gemini` for supported Google Takeout activity JSON or a Gemini-only ZIP. Activity entries are searchable historical records. They carry the activity role and do not enter the preference compiler. A mixed-product Takeout ZIP requires explicit `--allow-multi-product` to retain the whole input locally. Only supported Gemini activity is indexed. |

Inspect the coverage report after each import. It records parsed members, mapping issues, attachment references, and unsupported or skipped input. An unknown file retained as bytes can still be recovered. Importing identical bytes with the same provider and account reuses the snapshot. New exports can add versions of the same conversation. The most recently imported version supplies the default search and review view. Older versions retain their source references until their last snapshot is forgotten.

```sh
pnpm vault conversations --limit 20
pnpm vault conversation 1
pnpm vault search "footbridge" --include-alternates
pnpm vault members 1 --query field
pnpm vault export-member 1 assets/field-log.txt ./field-log-copy.txt
pnpm vault export 1 ./recovered-export.zip
```

Snapshot and version numbers above are examples. Commands report the numbers from your vault. Search uses terms from visible turns on the active branch. Include hidden/system turns with `--include-hidden`. Use the returned `smvault:v1/…` ref with `pnpm vault show 'REF'` to open the stored node and its original file location. Restoring a snapshot verifies its SHA-256 and requires a new destination. Reindex a retained snapshot with `pnpm vault reindex 1 --index-mib 4096`. Forget one snapshot with `pnpm vault forget 1 --confirm-snapshot 1`. This removes local records that no surviving snapshot references. Copied files and backups have independent lifetimes.

#In the local workspace, open **Source archive → Search filters** to combine an exact phrase, date range, speaker, provider and earlier import. The date range uses the recorded UTC message date. **Archive as of import** uses the conversation versions available by that import in your selected account. Open a result to see the exact turn and its archive locations.

## Compare imports and re-review wording

Open a current conversation in the local viewer and select **Compare imports**. The report compares it with the most recently captured distinct version from the same source account and provider. It counts added, removed, and changed turns, and marks text, speaker, and branch changes separately. The archive’s visibility filters control which excerpts appear.

```sh
pnpm vault changes CURRENT_VERSION
pnpm vault carry-forward CURRENT_VERSION PRIOR_CANDIDATE_ID
pnpm vault carry-forward CURRENT_VERSION PRIOR_CANDIDATE_ID --confirm PREVIEW_VALUE
```

Choose an earlier kept review to preview its original quote, the corresponding passage in the new import, and the wording you would carry forward. Confirmation requires an unchanged source turn, speaker, visible active branch, and ancestry. A mismatch calls for a fresh review. A successful confirmation saves a linked kept review in the new version, and adding it to a bank is a separate action. Confirmation values are specific to the previewed versions and review. If either changes, open a fresh preview.

## Inspect text in one archived image

In `pnpm vault browse`, open **Archive attachments · inspect image text**, choose a snapshot and list its members. Select one PNG or JPEG, then choose **Recognize text on this Mac**. The installed Mac app uses its bundled Apple Vision helper; running from source also requires the Swift command-line tools. Nothing scans your folders or contacts a service. The same read-only operation is available as `pnpm vault ocr SNAPSHOT 'exact/member.png' --account personal`.

Images are limited to 8 MiB, 6,000 pixels per side, and 12 megapixels. Recognition has a 30-second runtime limit and returns at most 500 lines / 30,000 Unicode characters; over-limit results are rejected rather than silently shortened. Animated images, ambiguous paths, special ZIP entries and unsupported formats are rejected. Source images pass directly from the encrypted archive to the local recognizer in memory, without extracting plaintext image files. A source checkout may first compile the fixed helper, with a separate 90-second compilation limit.

The inspector shows the exact account, snapshot digest, member name and central-directory index, image SHA-256, recognized lines, confidence and normalized bounding boxes. These are **attachment transcriptions**, not authoritative human statements. Compare the wording against the image: recognition can misread letters or omit text. Results exist only in the current page or command output. **Clear image and transcription**, changing accounts, or closing the page discards the browser result. This release does not save OCR transcripts, make them searchable, create review proposals, or put them in banks—even when on-device suggestion discovery is enabled. Existing sources, backups and grants are unchanged.

Synthetic acceptance exercises generated PNG/JPEG text against the actual Apple Vision engine on macOS, plus source ownership, integrity, size, timeout, read-only backup/reopen and desktop/mobile browser checks. No real archives are used. Final two-person testing is still deferred.

The helper uses Apple's [text recognition request](https://developer.apple.com/documentation/vision/vnrecognizetextrequest) with [language correction disabled](https://developer.apple.com/documentation/vision/vnrecognizetextrequest/useslanguagecorrection), retaining its recognized strings and observation geometry rather than rewriting the transcript.

## Review, correct and release

`pnpm vault browse` opens a read-only source browser on a random loopback port. `browse --review` additionally allows local decisions after you select and confirm an account. The one-time link opens a local session. Keep it private and stop the foreground process when finished.

`pnpm vault compile --all` runs repeatable English extraction rules over current conversations. It proposes explicit preferences, instructions, and project decisions, records a reason for each turn, and flags possible corrections. The compiler can miss implicit, multilingual or ambiguous material. Every proposal starts pending. Inspect its exact quote and original turn, then keep, rewrite, dismiss or reopen it. A bank holds the exact version of the wording you explicitly add. Changing a kept item's wording or decision invalidates its existing bank membership. Updated source versions also require another review before bank disclosure.

```sh
pnpm vault candidates
pnpm vault show CANDIDATE_ID
pnpm vault review CANDIDATE_ID kept --title "Tea preference" --text-file ./reviewed-wording.txt
pnpm vault bank create Travel
pnpm vault bank add Travel CANDIDATE_ID
pnpm vault bank show Travel
pnpm vault bank export Travel ./travel-memories.json
```

Choose **Memories → Import → JSON** in the hosted app to preview the exported wording. Select the individual entries to save. Their opaque evidence IDs let you find the original quote locally with `pnpm vault show CANDIDATE_ID --account personal`. The hosted app receives each selected note and the opaque ID. Private transcripts, account labels and the bank’s source filenames stay on this computer during that transfer. Notes saved online start private. You can grant assistant or connection access afterward. **Export my memories** downloads your own live hosted notes with source references. Exporting or importing creates an independent copy.

For an assistant operating directly against one local bank, use its read-only MCP connection. The owner binds the session to a bank at launch. Tool calls can read current approved wording in that bank. [Bank MCP setup](BANK_MCP.md)

To use one local bank note to answer an incoming SharedMind exchange, prepare a draft in the terminal and approve its exact wording on the website. [Reply from a local Vault bank](LOCAL_REPLY.md)

Read the extraction rules and synthetic evaluation before using memory recall as a quality measure. [Compiler and provenance](EVIDENCE.md) · [Measured archive evaluation](evaluation/README.md)

## Keep a passage the compiler missed

Choose a visible turn on the active branch of a current source. `excerpt` accepts a stable source ref and two Unicode character offsets. The first offset is included and the last is excluded. This works with any language. A selection from an assistant reply retains the assistant role. Saving a selection creates a pending proposal for your review.

```sh
pnpm vault excerpt 'SOURCE_REF' 0 25
pnpm vault review CANDIDATE_ID kept --title "Route" --text-file ./route.txt
pnpm vault history CANDIDATE_ID
```

Every review records the wording, decision and revision for the local owner. If a later source changes a fact, review and keep the replacement, then explicitly link the correction to the earlier memory:

```sh
pnpm vault correct EARLIER_ID REPLACEMENT_ID --effective-on 2026-01-07
```

The action withdraws the old memory from its banks immediately and records the relationship in both histories. The replacement keeps its own grants, so choose its bank separately. The effective date records when the owner says the fact changed. Audit time records when the decision was made in the vault. Unrelated exports and text already read by another assistant retain their original contents.

## Find a historical turn

```sh
pnpm vault search "field notebook" --from-date 2022-01-01 --through-date 2022-12-31 --role user
pnpm vault search "blue bridge" --match phrase --provider chatgpt --at-snapshot 1
```

Dates select the original turn’s UTC calendar date. A date range excludes turns without a usable timestamp. An optional snapshot selects which retained conversation versions were known at the time of that import. Hidden and alternate controls still apply. Use `--match any` for a ranked union of words, `phrase` for adjacent tokens, or the default `all` for messages containing every term.

Run `pnpm vault coverage` to see how many retained input bytes, current source nodes and compiled turns belong to the selected account. It also reports reasons for skipped turns, proposal decisions and distinct banked memories. `pnpm vault coverage --reason no_supported_pattern` locates visible text the rules skipped. Use `--reason uncompiled` to locate new versions. Hidden and alternate turns have references, with their excerpts omitted from the coverage list.

## Find additional passages with the on-device model

In the Mac workspace, open **Review and banks**, enable editing for the selected account, then open **Find passages across conversations**. Pick specific current conversations, or explicitly choose the current conversations in this account. Set a budget of up to 20 conversations and 120 owner turns. **Preview suggestion pass** counts the planned turns before any model use. **Start this pass** checks up to five turns at a time. A pass checks current visible turns written by the owner, skips turns that already have a proposal or a completed pass result, and applies the same first-person and wording checks as single-conversation suggestions.

Use **Pause after this batch** to stop sending work to the Mac model. Closing or switching away from the local review session stops the next batch. A batch already in progress may finish. After reopening the Vault and enabling editing in the same account, **Resume saved pass** picks up from the last committed batch. **Cancel remaining turns** keeps already committed suggestions. If a batch fails, its turns stay queued for retry. Individual turns the model could not process remain eligible for a later pass. A changed or removed source version is skipped, and a new version needs a fresh preview. The Vault stores progress counts and outcome references alongside its encrypted data. Suggestions appear under **Candidate previews** for review. Bank membership and sharing still require an explicit owner action.

On a supported Mac, choose one current conversation from `pnpm vault conversations`, then run `pnpm vault suggest 1 --account personal` with its version number. This reads up to 15 turns and shows the source reference and outcome for each. Repeat to continue from the saved position. Use `--limit 30` for a larger batch or `--report` to inspect previous decisions without running the model. Add `--offset 10` to read the next ten saved batches.

The model sees only bounded visible, active user messages with supported first-person wording. Each message starts a new on-device session. It can select one exact sentence, label it, or abstain. The vault verifies the source range and fingerprints, then adds the suggestion to the pending review list. Keeping, editing and granting the note to a bank are separate owner actions. The label is a suggestion and can be wrong. Run the ordinary English compiler for its recognized patterns. You can manually select passages in any language.

The current admission rules recognize some English, French, Spanish and Japanese forms. Long, quoted, ambiguous and unsupported cases appear in the coverage report. Read the [fictional model trial](evaluation/proposals/README.md) for exact recall, false proposals and examples.

For English paraphrases in one reviewed bank, choose **English paraphrase matching (Apple Intelligence)** in the local bank workspace or use `pnpm vault bank ask Fieldwork "What keeps the diary legible when wet?" --engine apple-semantic`. This option needs the Apple English sentence embedding and an available Apple Intelligence model. It scans up to 1,500 approved notes and 3 million characters per bank. It returns approved wording or abstains. Use **Inspect reviewed source** to check the saved wording against the underlying passage. [Measured recall and mistakes](evaluation/semantic/README.md)


## Test a memory against its source

In **Source archive**, open a turn, select a passage and choose **Use selection in a recall question**. Add a question, enter the accepted short answer and include a second question the assistant should decline to answer. **Download questions only** produces a packet for the assistants you choose. **Save private answer key** writes a separate plaintext file containing the answers and evidence, suitable for repeating the experiment locally.

Under **Compare answers**, open the assistants’ response files or choose **Include answers from a local memory bank**. Keyword matching takes the first result. On a supported Mac, Apple on-device selection can also abstain. SharedMind passes each question to the selected method without the key, then checks an in-memory viewer-session receipt and verifies current bank membership, wording and archived sources before scoring. The report identifies the actual local method and lets you inspect the full saved wording it scored. It separates correct answers, unsupported answers, abstentions and citations. Short answer variants and equivalent paraphrases may need human review. The installed wheel also includes `sharedmind-interview` for the same file format. [Interview file format and scoring](evaluation/interview/README.md)
