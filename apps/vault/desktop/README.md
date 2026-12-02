# SharedMind Vault for Mac

The native launcher opens the local encrypted vault in your browser. Its app bundle includes the Python runtime, SQLCipher, archive readers, and local web assets. The packaged app opens and imports without a separate Python, Node or uv installation. The installed app includes its on-device helpers. Generative suggestions and model-assisted bank questions require an available Apple Intelligence system model. Explicit image text recognition uses Apple Vision and does not require that generative model. Source installs also need the Swift command-line tools.

From a trusted repository checkout, build and open the app with:

```sh
pnpm vault:desktop
```

Building requires an Apple Silicon Mac, Xcode command-line tools, Python 3.12 or newer and uv. The default build lands in `dist/desktop/SharedMind Vault.app` within the checkout. Choose **Try the demo**, **Create vault**, or **Open vault**. For imports, set the source account label and select your files in the local picker. The passphrase goes to the bundled process through a private pipe. It is held in memory for the current operation. **End local session** closes the decrypted workspace. Closing the native app also ends its engine.

To check a file, choose **Open vault** and select **Verify a vault** in the workspace picker. Leave **Check original bytes and evidence** selected for a deep check. To make an encrypted copy, select **Back up a vault** and choose a new filename. The copy uses the Vault’s passphrase unless you choose and confirm a new one. Both operations show their results in the launcher. The final backup name appears only after verification finishes. **Cancel** discards a backup that is still in progress. Open a completed copy directly with **Open vault** and the passphrase chosen for that copy.

For Claude Code sessions, open **Import an export** and choose **Claude Code session (.jsonl)** in the local import window. Select each transcript file you want to archive. [Claude Code import guide](../CLAUDE_CODE.md)

The private prerelease uses a local ad-hoc signature. It has no Apple Developer ID or Apple notarization. Use the locally built app if your Mac requires a trusted development checkout. The command-line package remains available on supported Python platforms. Source distribution notices are inside the bundle’s Resources/ThirdPartyNotices folder.


## Build distributable downloads

Run `pnpm vault:package` from a committed checkout on an Apple silicon Mac. The command builds the Python wheel and signed Mac ZIP from the current Git commit, installs the wheel into a fresh environment, unpacks and checks the Mac signature, and runs the bundled image recognizer on fictional images. Find the downloads and their SHA-256 checksums under `dist/releases/vault-v<VERSION>/`. An existing release directory is preserved. To build another copy, supply a new output parent with `pnpm vault:package --out /path/to/new-folder`.

The downloads stay on your computer. The default signature is ad hoc. Check a distributed copy by running `shasum -a 256 -c SHA256SUMS` from the folder containing all three files.
