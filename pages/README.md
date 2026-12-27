# Weft Pages for Obsidian

Open a local reMarkable page in a tab or write on it inside a note. Both use Weft’s own [TldrawApp and StudioController](https://github.com/bxff/weft/tree/9e3c654dc6a8449cb9224b642b3bfd4dc9c8aade/apps/web/src/lib/tldraw). This experimental desktop plugin supplies a vault-backed page journal. It runs separately from PDF Revisions.

![A synthetic window-seat sketch in the real Weft editor inside an Obsidian note](obsidian.png)

## In a disposable vault

| I want to | How |
| --- | --- |
| Make a page | In a note run **Weft Pages → Insert new handwritten page**. Obsidian creates a real v6 `.rm` attachment and inserts a link. |
| Reuse it | Run **Embed existing handwritten page** or type `![[Handwriting.rm]]`. Standard Markdown such as `![Plan](Handwriting.rm)` works too. |
| Edit inside a note | Move the cursor off the link in Live Preview or switch to Reading view. Use the Weft tools. Click the expand icon for the full tab. Source mode keeps the link. |
| Work offline | Open a page already in the vault. You can draw, select, resize and undo without an account. Wait for **Saved locally** before closing. Other idle views refresh from that save. |
| Move the attachment | Rename or move it in Obsidian with the plugin enabled and link updates on. Multiple notes can point at the same file. |
| Add an existing Weft page | Run **Insert a page from Weft**. Confirm the relay, select a key in Obsidian secret storage, choose a notebook and page, then **Insert local page**. A second import offers to reuse the existing attachment. |

**Saved locally** describes the file in this vault. There is no background upload, library mirror or implicit reconnection. Only explicitly imported pages are available offline. PDF Revisions retains its separate PDF workflow.

## Review a linked page

Select **Review Weft sync** on a linked page. Check the current notebook path and page number, the vault path and both native ink previews. The previews are thumbnails. Native typed text and browser-only styling may be absent. The editor itself uses Weft’s full renderer.

| Action | Result |
| --- | --- |
| Done | Both versions match. |
| Update local page | Adopt the reviewed Weft version if the vault copy still matches its shared base. |
| Send new strokes | Append verified additions to that exact page at the reviewed revision. This can sync to connected devices. The editor adopts the confirmed native bytes and shape data. |
| Keep both | Leave the original and its embeds intact. Link a new attachment containing the current Weft version. No ink is sent. |

**Reconnect.** A renamed or moved notebook is resolved by relay, library, document and page IDs. If access was revoked, choose **Connection** and select a valid replacement key for the same library and relay. The key grants library read and edit access. HTTPS is required except on loopback. A missing page or a same-name replacement cannot inherit the link. Choosing a different server or library does not migrate it.

The plugin rechecks identity, path, revision and local bytes before a write. Weft conditions the commit on the reviewed revision. Renames and revocations can race an already issued request. Closing the dialog cannot recall a committed send. After an ambiguous failure choose **Check again**. An accepted stroke may have different author records on the server. If both copies diverged, use **Keep both**. There is no automatic retry of an uncertain send.

### Which edits travel?

- Existing native ink and supported Weft shapes can be imported. The plugin can send new freehand, geometry, highlight, line, arrow and text objects only when their native strokes and complete overlay replay exactly as independent additions on one layer. A review is bounded to 256 additions and 256 line records. Existing local black and blue fineliner additions from the first prototype still have a separate replay check.
- Editing existing ink, moving an object, erasing, native typed text, reordering, complex references and two-sided edits may require **Keep both**. No general merge or arbitrary file upload is implemented. A new local attachment is not automatically published as a notebook.
- The SDK can renumber native author slots and serialize object records by shape ID. Confirmation resolves slots by UUID and predicts the SDK’s stored shape order. It checks the native history, browser paint order, object properties, versions and part references. A different confirmed result stops adoption.

## Local data and recovery

The vault contains standard `.rm` ink. Weft keeps editable object metadata and limited replay information in the plugin’s `recovery-editor/` directory. These files are bound to the attachment path and native byte digest. The last version stays readable through an interrupted replacement. Opening a standalone file on another machine gives you its native content. Copying the `.rm` alone cannot move all browser editing semantics.

Obsidian’s vault-specific local storage holds the path index, shape digests, remote link IDs, shared version fingerprints, author ID, relay and secret name. The plugin never writes the secret itself into Markdown or these records. Losing local settings, changing computers, or moving files outside Obsidian can break these associations. Back up the vault and plugin data together. If an expected sidecar is corrupt, preserve the files and inspect a copy. If the remote link is lost, import a fresh copy and compare manually.

A writer stages a checked snapshot, verifies the previous bytes, prepares the editor data, writes the native file and checks it again. An observed outside change stops the write. **Retry** retries the local write. **Save a copy** preserves the draft separately. **Recover interrupted handwriting as a new file** restores an available snapshot from `recovery/` to a new attachment. If storage cannot stage an edit, keep the editor open while restoring free space.

Vault attachments, metadata and recovery files are **plaintext**. Backups and sync tools can copy them. Removing plugin data can delete drafts. Obsidian offers no atomic compare-and-swap for binary files. Avoid simultaneous external writers. A crash or the removal of an embed before staging can lose the newest input.

## Limits and verification

The journal accepts bounded standalone v6 pages up to 2 MiB and 4 MiB of editor metadata. It checks strict framing, layout, supported blocks, ink geometry and byte-for-byte codec round trips. Native text is local. Photos with separate files, anchored groups, PDF or EPUB backgrounds, older pages and some pen, layer and extra-field variants are outside this path. Some Weft toolbar actions require the web app or additional assets. An unsupported operation may remain unsaved. Live Preview relies on Obsidian’s rendered attachment markup and can change across releases. Mobile, tablet hardware and pressure from a physical pen are unverified.

The frame runs only the bundled editor in a sandbox with scripts enabled. It receives one page and a local author ID over a private message port. It receives no vault path, folder access, relay client, sync authority or key. The parent validates each save against the displayed page and owns all file operations. A compromised desktop plugin itself would still have Obsidian’s usual privileges.

Use synthetic pages and a throwaway relay with no connected devices for verification. Open the same attachment in two notes and edit in each. Rename both its file and folder. Restart offline and resize the same rectangle. Simulate an interrupted write and recover to a new file. Move a test notebook, add a decoy with its old name, revoke the key and reconnect. Check a stale review and drop a reply after a successful commit. Verify the exact target, original bytes and commit counts independently.

## Build

Use the [PDF Revisions prerequisites](../README.md#build-from-source), Bun and an independent checkout of the pinned Weft web editor. The existing private library SDK stays at its own revision. Run these from the repository root.

```sh
npm ci
npm run sdk
git clone --no-checkout https://github.com/bxff/weft.git .weft-editor
git -C .weft-editor checkout --detach 9e3c654dc6a8449cb9224b642b3bfd4dc9c8aade
(cd .weft-editor && bun install --frozen-lockfile)
npm run test:pages
npm run dev:pages
```

You can set `WEFT_EDITOR_ROOT` to a prepared checkout instead. Development outputs go in `dist/development/weft-pages/`. For internal testing copy its contents into `.obsidian/plugins/weft-pages/` in a throwaway desktop vault. Keep the SDK development notice. Do not redistribute this build.

`npm run build:pages` produces the separate production output in `dist/weft-pages/`. The editor is disabled without an explicitly supplied `WEFT_PAGES_TLDRAW_LICENSE_KEY`. Confirm [desktop coverage with tldraw](https://tldraw.dev/sdk-features/license-key) before use or distribution. A website key does not establish that coverage. The SDK performs its own checks. A successful build does not verify a production entitlement. No editor bundle, user keys or test accounts are included in the repository.
