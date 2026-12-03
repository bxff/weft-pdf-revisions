# Weft PDF Revisions

Carry editable reMarkable handwriting into a revised PDF from your Obsidian vault.

Right-click the new PDF and choose **Carry handwriting from Weft**. Pick the synced original. Pages that match exactly once in both drafts carry automatically, even after a reorder. Click **Save new draft** to keep the matches. To carry notes onto a changed page, open **Review** and choose its destination first. The original stays in Weft.

**Setup.** Enable the [Obsidian plugin](https://community.obsidian.md/plugins/weft-pdf-revisions). Create a key in Weft’s **Settings → Devices & API keys** and select it with **Link…** on first use. Comparing and saving sends the selected PDF to your relay. [Privacy](https://weft.page/privacy)

Requires Obsidian 1.11.4+ and a relay with the [revision API](https://github.com/bxff/weft/pull/255) and [personal-key access](https://github.com/bxff/weft/pull/256). Each PDF can be up to 32 MiB and 650 pages.

[Screenshots](docs/walkthrough.md)
