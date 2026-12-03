# Weft PDF Revisions

Carry handwritten review notes from a PDF in [Weft](https://github.com/bxff/weft) into a revised PDF from your Obsidian vault. Each saved revision is a separate document in Weft. Your original PDF and its handwriting stay available.

1. Open the revised PDF in Obsidian and run **Weft PDF Revisions: Carry handwriting into the current PDF**. You can also right-click a PDF in the file explorer and choose **Carry handwriting from Weft**.
2. On first use, choose your relay and select a Weft API key in Obsidian’s secret storage. Create the key in Weft under **Settings → Devices & API keys**.
3. Choose the annotated original and select **Compare**. Weft matches a page automatically only when its PDF fingerprint occurs exactly once in each version. Changed and duplicate pages start skipped.
4. Compare any skipped pages side by side. To carry a page’s notes, choose the destination and select **Carry to this page**. Notes keep their original positions. Select **Save new draft** to send the result to your Weft library and paired tablet.

Requires Obsidian 1.11.4 or later, a Weft account or self-hosted relay with the PDF revision API enabled for user keys, and a synced original. The relay and companion changes are tracked in [Weft #255](https://github.com/bxff/weft/pull/255) and [#256](https://github.com/bxff/weft/pull/256). Tablet-originated PDFs need a companion version that reports verified PDF page order. Each PDF can contain up to 650 pages and occupy up to 32 MiB.

The plugin reads the selected vault PDF and sends it to your chosen Weft relay when you compare and save. It retrieves the library, the original PDF for comparison, and the revision result. The hosted relay is subject to [Weft’s privacy notice](https://weft.page/privacy). Self-hosted installations use their own relay.

## Install from a release

Copy `manifest.json`, `main.js`, and `styles.css` from the [release](https://github.com/bxff/weft-pdf-revisions/releases/latest) into `.obsidian/plugins/weft-pdf-revisions/` in your vault. Enable **Weft PDF Revisions** in Community plugins.

## Build

Use Node.js 22.13+ and run `npm ci`, `npm test`, and `npm run build`.
