# Provider exports in the local Vault

Choose an export file and its provider explicitly. The importer stores the original bytes in the encrypted Vault and builds a separate search index from supported fields. Use an account label to distinguish source accounts. It makes no network calls to obtain additional content.

```sh
sharedmind-vault import ./claude-export.zip --provider claude --account "Personal Claude"
sharedmind-vault import ./MyActivity.json --provider gemini --account "Personal Gemini"
```

## Claude

The supported shape is a top-level JSON array of conversation objects with `chat_messages` arrays. For a ZIP, the importer looks for `conversations.json` and numbered variants. It recognizes the `human` and `assistant` senders and indexes typed text blocks, or the message text field when there is no content block array. The stored source still includes the original message object. Unknown content blocks and attachment references are reflected in the snapshot coverage. Anthropic's export instructions describe the available export contents, including their limits on original uploads. [Export your Claude data](https://support.claude.com/en/articles/9450526-export-your-claude-data)

The importer treats recorded message order as linear if it finds no contradictory branch cues. It preserves resolvable parent links on records with fork or order ambiguity. Those conversations have no selected branch in the index and contribute no automatic review candidates. Search can include alternate nodes on explicit request. Displayed system, tool, and unknown-role records require the hidden-content search option when their text is available. [Synthetic Claude layout](tests/fixtures/claude-export-v1.json)

## Gemini Apps activity

In Google Takeout, select **My Activity** and limit the included activity to **Gemini Apps**. Select its JSON format where available. The importer supports a top-level JSON array with Gemini Apps, Gemini, or Bard product labels and a title field. It can also read that JSON from its Gemini Apps activity folder in an export ZIP. The indexed text comes from the recorded activity title and the source keeps the original record. A logged prompt is searchable as an activity. It does not establish a conversation or produce an automatic review candidate. [Download Gemini Apps data](https://support.google.com/gemini/answer/16920332?hl=en) · [Synthetic activity layout](tests/fixtures/gemini-activity-v1.json)

By default, a recognized Takeout ZIP must contain a supported activity JSON member and stay within the Gemini Apps activity folder. The archive browser manifest and the activity folder's parent directories are accepted. The importer inspects the archive directory before accepting the source. Other products' files and activity entries with unrelated or mixed product labels are excluded from the search index.

Use this command only when you intend to retain all the original bytes of a mixed Takeout archive in the encrypted Vault:

```sh
sharedmind-vault import ./takeout.zip --provider gemini --allow-multi-product --account "Personal Gemini"
```

That opt-in includes unrelated members in the stored snapshot and in a whole-snapshot export. Check `snapshots` for counts of indexed activity, prompt titles, and skipped records or members. Unsupported layouts such as HTML activity, logged response HTML, and media remain outside the search index. A captured file can be recovered using `export`, or one exact regular ZIP member using `members` and `export-member`. [Choose data in Google Takeout](https://support.google.com/accounts/answer/3024190?hl=en)

## Source references and verification

Snapshots deduplicate by account, provider, and exact input SHA-256. Search evidence identifies the source snapshot, member name, and array offset. Claude messages retain their original provider IDs when present. Gemini creates one stable index item from each distinct activity record and records multiple source appearances if identical entries repeat. Reindexing uses the provider recorded on the snapshot.

The declared shapes have synthetic CLI coverage for raw byte recovery, search, omitted content, conservative roles, branch handling, scope checks, and provider-specific reindexing. Provider layouts and availability can vary. The tested results describe the fixture formats and the bytes supplied to the Vault.
