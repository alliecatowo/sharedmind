# Local Markdown notes

The local encrypted Vault accepts an explicitly chosen UTF-8 `.md` file or a ZIP of Markdown notes, including ordinary Obsidian notes. It never scans a folder, opens an Obsidian database, follows an archive symlink, downloads an embed, or contacts a provider. Obsidian documents its [plain Markdown storage](https://help.obsidian.md/Files+and+folders/How+Obsidian+stores+data) and [Markdown/Wikilink embeds](https://help.obsidian.md/Linking+notes+and+files/Embed+files); this adapter reads the text literally, without running a renderer, plugin, YAML parser, or code block.

Use the installed local command with a new or existing encrypted Vault:

```sh
sharedmind-vault --vault ./notes.smvault init
sharedmind-vault --vault ./notes.smvault import-ui --account Notes
```

In the import window, choose **Markdown / Obsidian notes**, then use **Source files** to select the exact `.md` file or notes ZIP. Nothing is captured until you press **Import**. The whole selected ZIP is retained locally, including private attachments and settings; choose a ZIP containing only what you intend to keep. The picker accepts up to eight files of 256 MiB each. Large sources can use the CLI:

```sh
sharedmind-vault --vault ./notes.smvault import ./chosen.md --provider markdown --account Notes
sharedmind-vault --vault ./notes.smvault import ./chosen-notes.zip --provider markdown --account Notes
sharedmind-vault --vault ./notes.smvault search jasmine --provider markdown --role note --account Notes
sharedmind-vault --vault ./notes.smvault browse --review
```

Each note has a **note** speaker, even if it contains “I prefer…” or an `author` field. The automatic English user-statement compiler does not turn a note into an owner statement. To curate wording, open a note’s source evidence, enable local editing for the selected account, and propose an exact passage. It starts pending with its note role and source fingerprint. Keeping wording and adding it to a named bank remain separate explicit actions.

## Identity and original recovery

A note’s identity is its safe logical path: the basename of a standalone file, or its path inside the ZIP. Unicode paths use NFC normalization; original path spelling stays in source metadata. Renaming or moving a note is a new path identity. No ownership or dates are inferred from filenames, YAML frontmatter, or ZIP timestamps.

Editing one note creates a new version for that path while unchanged notes reuse their prior versions. Historical evidence remains readable; current bank entries based on a superseded source are revoked and require fresh review. The evidence digest includes the path and note object, so identical text at different paths has distinct references. The original-byte SHA-256 is recorded separately. Byte-identical standalone files with different names are preserved distinctly; repeated identical ZIPs deduplicate even if the ZIP filename changes.

Recover a whole original with `export SNAPSHOT NEW_PATH`, or inspect `members SNAPSHOT` and recover a selected regular attachment with `export-member SNAPSHOT MEMBER NEW_PATH`. These commands require a new destination and never extract a tree or write to a ZIP-supplied path.

## Indexing policy and coverage

The original selected file is always captured before indexing supported notes. Each indexed note is limited to **8 MiB**; the existing total uncompressed indexing budget also applies (4 GiB by default in the CLI, 256 MiB in the picker). Notes beyond a limit, invalid UTF-8, unsupported ZIP compression/encryption, and other unreadable members remain in the encrypted original and are counted explicitly. An invalid source type or a ZIP with no `.md` members is rejected before capture.

ZIP paths with traversal components, absolute or drive paths, backslashes, control/format characters, or excessive length are excluded from indexing. All members involved in a casefold or NFC alias collision are excluded. Symlink/device entries and `.obsidian`, `.git`, `.trash`, and `__MACOSX` contents are excluded. Non-Markdown files are retained but not parsed or embedded. Notes keep literal frontmatter, Markdown, HTML, and code text; these are never executed.

Simple inline Markdown embeds and Obsidian `![[...]]` embeds are recorded as reference metadata. Relative Markdown paths are resolved lexically within the chosen archive; references outside it and external URLs are not followed. Metadata parsing examines at most 1,000 embed markers per note, including malformed markers, with bounded token lengths and explicit omitted counts; the entire original note text remains available. Attachment coverage describes archive inventory, not parsed attachment contents or OCR.

Reports contain complete aggregate member-status counts and up to 200 member diagnostics, followed by an explicit omitted count. Original ZIP inventory and recovery remain complete. This source adds schema version 4 for distinct standalone-file identity. Normal writable opening upgrades prior Vaults transactionally; ordinary older read-only opening asks for an upgrade. The recovery path may open prior schemas read-only without migration; unknown future schemas are refused.
