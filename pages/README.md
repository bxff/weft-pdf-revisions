# Weft Pages

A separate experimental desktop plugin for local reMarkable handwriting. One attachment can appear in several notes. Write inside any embed or open the file in a tab. The vault holds the actual `.rm` file. You can read and edit it without a connection or Weft account.

## Try it in a disposable vault

1. In a Markdown note, run **Weft Pages → Insert new handwritten page** from the command palette. Obsidian creates a unique file in your configured attachments folder. The command inserts a normal embed such as `![[Handwriting.rm]]`.
2. Move the cursor off the link in Live Preview, or switch to Reading view. Use a mouse or pen to write. Choose a black or blue fineliner, undo a recent stroke or open the attachment in a tab. Touch is reserved for navigation.
3. In another note, run **Embed existing handwritten page**. Pick the same attachment. Both views share the page, including changes still being saved. Markdown image syntax works too, for example `![Sketch](Handwriting.rm)`.
4. Wait for **Saved locally** before closing Obsidian. Move or rename attachments through Obsidian with automatic link updates enabled. If links are stale, choose the file again. Disabling the plugin leaves the attachments and normal links in the vault.

## Optional Weft sync

You can import an **existing notebook ink page**. In a note, run **Insert a page from Weft**. Select a Weft API key using Obsidian’s secret storage. If self-hosting, enter your relay’s HTTPS origin first (HTTP is allowed for loopback). Confirm the origin and then select the key for that relay. Choose a notebook and a page. Weft Pages creates an independent, editable `.rm` file in your vault and inserts an ordinary embed. Each remote page has one active attachment per vault on this device. Importing it again offers **Embed existing page**. That reuses the same local ink, including any unsent changes.

There is no background connection. Editing, undo and reopening use only the vault. **Saved locally** does not mean changes have reached Weft. To compare, select **Review Weft sync** on a linked page. Check the notebook path, page label, vault path and both previews.

| Review action | Effect |
| --- | --- |
| Done | No change. The files match. |
| Update local page | Apply the reviewed Weft version to the attachment. Available when the vault copy still matches the last shared version, or only undone local additions remain. |
| Send new strokes | Add the displayed number of new strokes to that Weft page. This writes to your library and can sync to its devices. The plugin requires the reviewed revision and adopts the confirmed native bytes. |
| Keep both | Leave the original in your vault and link a separate copy of the Weft page. The original becomes local only. Embed the new attachment separately if you want it in the note. No ink is sent. |

A send is limited to a single-layer page, at most 256 appended line records and ink that replays byte-for-byte from the last shared version with this device’s author ID. Only black and blue fineliner additions are sent. The plugin derives speed and direction again from the saved points. Before adopting a send result it reconstructs the entire returned file from the reviewed page, the strokes and the SDK’s assigned author and clock. When the SDK changes file-local author numbers it must still be possible to match every author by UUID and every native reference in the replayed file. Undo of an unsent stroke never sends an erase. There is no general merge, update of text, PDFs, overlays, or automatic upload of arbitrary files. After receiving or sending, undo history starts again on the new version.

### Reconnect and recover

- The link follows the relay, library, document and page IDs. Reopening a renamed or moved notebook does not depend on its title. A missing, excluded or unavailable notebook cannot be replaced by another with the same name.
- If access is revoked, select **Connection** and choose a replacement key for the same library and relay. If the page changed during review, start a fresh review. The plugin checks the visible directory and folder IDs again after reading ink. The server conditions a send on the reviewed notebook revision. Directory changes and notebook writes are separate operations, so a move or revocation racing an already issued request may be seen only afterward.
- If a response is lost, the send might already have succeeded. **Check again** reloads the two copies. When both differ from the shared file, use **Keep both**. Even visually identical ink can have different native author records. Never re-create an uncertain stroke to retry it.
- A change to the source attachment or a closed dialog can stop local adoption after a request has reached the server. Closing a dialog cannot recall a committed request. Check again before editing further.
- The key grants library read and edit access. Obsidian’s secret storage holds the key. Its name and relay stay in this vault’s device-local preferences. A synced plugin settings file cannot choose the relay. The same pinned SDK as PDF Revisions opens and closes a temporary encrypted library session for each explicit request. Reads always start fresh. Confirmed sends reuse the SDK’s in-memory writer and native counters for the selected credential so a new author is not added on every edit. A failed send, changed connection or plugin unload discards that writer. Reopening Obsidian or switching keys can introduce a new writer. Link IDs, file paths, a fingerprint of the shared file and the author ID live in Obsidian’s vault-specific local storage. They do not travel inside Markdown or the attachment. Moving files while the plugin is off can leave a stale path. Restore the attachment to its previous path before moving it again with the plugin enabled. Clearing local data or switching computers loses the link. In that case import a fresh copy from Weft and compare manually. The vault files remain readable offline.

## What can be edited

Use copies of standalone v6 ink pages up to 2 MiB. The editor draws visible strokes on white paper using Weft's pen styles. It adds strokes to the active visible layer, or the first visible layer if the active one is unavailable. Undo applies to strokes added in the open session. Older formats, root text, image or highlight references, anchored groups, unsupported geometry and pages that cannot round-trip through the pinned codec stay out of the editor. This is a bounded handwriting editor. It does not reproduce a document background, every tool, paper model or infinite canvas.

Reading view uses a Markdown postprocessor. Live Preview enhances Obsidian's rendered generic attachments inside each editor. That markup can change across Obsidian releases. If a card stops appearing, the file view is independent. Source mode keeps the Markdown link. The desktop prototype targets Obsidian 1.11.4 or newer and has been exercised with 1.16.2 on Linux ARM64. Mobile, physical pen hardware and tablet compatibility are unverified.

## Interrupted saves

A single writer per open file stages and checks the new bytes, checks the current file against its previous bytes, writes, then verifies the result. An observed outside change stops the write. **Save a copy** creates a new attachment and reloads the original. **Retry** checks the file again. If the volume cannot even stage the edit, keep the view open and restore writable storage before closing.

An interrupted write may leave a snapshot under the plugin's `recovery/` directory. Run **Recover interrupted handwriting as a new file** and choose its UTC timestamp. Recovery never selects an existing file to replace. Vault attachments and pending snapshots are **plaintext**. Any backup or sync service for that directory may copy them too. Removing the plugin directory can delete pending snapshots.

Obsidian offers no atomic compare-and-swap for binary files. A simultaneous external writer can still race the last check. Avoid editing the same attachment with another app while writing, and keep backups. A crash before staging completes can lose the latest input. There is no guarantee against power loss or storage corruption.

## Verification in a disposable vault

Use only synthetic data, a test relay with no connected devices and a throwaway key. Leave existing vaults and accounts closed.

1. Create a page in Live Preview. Open a second note beside it, embed the same attachment and draw a blue mark in one view. Undo in the other. Rename the file and its folder, then reopen both notes offline.
2. Simulate a write failure in a fixture. Restart the app before retrying. Recover a new attachment and compare the original file and recovered stroke counts independently.
3. Import a one-stroke notebook page. Disconnect the relay, edit, restart Obsidian and edit again. Move and rename the notebook on the relay, add a decoy with the old name, revoke the test key and reconnect with another key for the same library. Confirm the new path in the review, send once and read both notebooks in a fresh session. Only the selected page should have two more strokes. Compare the confirmed bytes with the vault attachment.
4. Change the remote page after opening a send review. Confirm that a stale send stops. Keep both versions, then interrupt a new send after the relay accepts its commit. Check again and verify the commit count does not increase. Confirm that both original files are still readable.

## Build independently

From the repository root, with the same prerequisites as [PDF Revisions](../README.md#build-from-source), run

```sh
npm ci
npm run sdk
npm run test:pages
npm run build:pages
```

Copy the contents of `dist/weft-pages/` into `.obsidian/plugins/weft-pages/` in a disposable vault and enable Weft Pages. The PDF Revisions plugin and its release workflow use different output files. The SDK build fetches pinned source and dependencies. It never signs into Weft or publishes artifacts.
