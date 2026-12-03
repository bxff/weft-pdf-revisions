# Weft PDF Revisions

Keep your editable reMarkable handwriting when someone sends a new PDF. Open the revision in Obsidian. Weft carries notes onto unchanged pages, even when those pages move. You decide what to carry onto rewritten pages.

![Comparing the original eight-metre transect with the revised twelve-metre transect in Obsidian](docs/screenshots/review.png)

## Set up and use

1. Enable [Weft PDF Revisions in Obsidian](https://community.obsidian.md/plugins/weft-pdf-revisions). Sync the annotated original to Weft and put the revised PDF in your vault.
2. Right-click the revised PDF and choose **Carry handwriting from Weft**. On first use, select your relay. Create a key in Weft under **Settings → Devices & API keys**, then use **Link…** to store or select it in Obsidian.
3. Choose the original and click **Compare**. Exact, unique matches carry automatically. Changed and duplicate pages start skipped. Choose a destination for any notes you want to carry, then click **Save new draft**. Both drafts stay in your Weft library.

[See the setup and review in screenshots →](docs/walkthrough.md)

Requires Obsidian 1.11.4+ and a Weft relay running the [revision API](https://github.com/bxff/weft/pull/255) with [API-key access](https://github.com/bxff/weft/pull/256). Comparing and saving sends the selected PDF to your relay. [Compatibility and limits](docs/walkthrough.md#compatibility) · [Hosted relay privacy](https://weft.page/privacy)
