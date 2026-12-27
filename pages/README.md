# Weft Pages

A separate experimental desktop plugin for local reMarkable handwriting. One attachment can appear in several notes. Write inside any embed or open the file in a tab. The vault holds the actual `.rm` file. You can read and edit it without a connection or Weft account.

## Try it in a disposable vault

1. In a Markdown note, run **Weft Pages → Insert new handwritten page** from the command palette. Obsidian creates a unique file in your configured attachments folder. The command inserts a normal embed such as `![[Handwriting.rm]]`.
2. Move the cursor off the link in Live Preview, or switch to Reading view. Use a mouse or pen to write. Choose a black or blue fineliner, undo a recent stroke or open the attachment in a tab. Touch is reserved for navigation.
3. In another note, run **Embed existing handwritten page**. Pick the same attachment. Both views share the page, including changes still being saved. Markdown image syntax works too, for example `![Sketch](Handwriting.rm)`.
4. Wait for **Saved locally** before closing Obsidian. Move or rename attachments through Obsidian with automatic link updates enabled. If links are stale, choose the file again. Disabling the plugin leaves the attachments and normal links in the vault.

## What can be edited

Use copies of standalone v6 ink pages up to 2 MiB. The editor draws visible strokes on white paper using Weft's pen styles. It adds strokes to the active visible layer, or the first visible layer if the active one is unavailable. Undo applies to strokes added in the open session. Older formats, root text, image or highlight references, anchored groups, unsupported geometry and pages that cannot round-trip through the pinned codec stay out of the editor. This is a bounded handwriting editor. It does not reproduce a document background, every tool, paper model or infinite canvas.

Reading view uses a Markdown postprocessor. Live Preview enhances Obsidian's rendered generic attachments inside each editor. That markup can change across Obsidian releases. If a card stops appearing, the file view is independent. Source mode keeps the Markdown link. The desktop prototype targets Obsidian 1.11.4 or newer and has been exercised with 1.16.2 on Linux ARM64. Mobile, physical pen hardware and tablet compatibility are unverified.

## Interrupted saves

A single writer per open file stages and checks the new bytes, checks the current file against its previous bytes, writes, then verifies the result. An observed outside change stops the write. **Save a copy** creates a new attachment and reloads the original. **Retry** checks the file again. If the volume cannot even stage the edit, keep the view open and restore writable storage before closing.

An interrupted write may leave a snapshot under the plugin's `recovery/` directory. Run **Recover interrupted handwriting as a new file** and choose its UTC timestamp. Recovery never selects an existing file to replace. Vault attachments and pending snapshots are **plaintext**. Any backup or sync service for that directory may copy them too. Removing the plugin directory can delete pending snapshots.

Obsidian offers no atomic compare-and-swap for binary files. A simultaneous external writer can still race the last check. Avoid editing the same attachment with another app while writing, and keep backups. A crash before staging completes can lose the latest input. There is no guarantee against power loss or storage corruption.

## Build independently

From the repository root, with the same prerequisites as [PDF Revisions](../README.md#build-from-source), run

```sh
npm ci
npm run sdk
npm run test:pages
npm run build:pages
```

Copy the contents of `dist/weft-pages/` into `.obsidian/plugins/weft-pages/` in a disposable vault and enable Weft Pages. The PDF Revisions plugin and its release workflow use different output files. No installation, cloud connection or release runs as part of the build.
