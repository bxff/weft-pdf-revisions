# Review a revised PDF

1. Finish syncing the original in Weft. Open the new file in Obsidian and run **Carry handwriting into the current PDF** from the command palette. You can also use **Carry handwriting from Weft** in the PDF’s menu.
2. Choose the annotated original. Folder names help distinguish similar titles. In large libraries, type part of the folder or file name to filter the list.
3. Choose **Compare**. Only pages with synced annotations or page names need a destination. The plugin compares page previews, geometry and text. A changed or repeated background needs your decision.
4. In **Original**, choose a page. In **New PDF**, select the destination or **Skip**. To reuse a disabled destination, first skip the page that already points there. **Next to review** jumps to another undecided page. **Skip remaining pages** leaves all undecided notes on the original.
5. Check the count and name. Choose **Save new PDF**, then **Open new PDF in Weft**. Copied notes keep their positions. A change of paper size or layout can move them away from the text they describe.

## If the review stops

- **Key rejected** — Select **Change connection**. Unlock the same library and create an API key in **Settings → Devices and API keys**. Check that the chosen relay matches the key.
- **Original renamed or moved** — Choose **Refresh originals**. Check the new folder and name, then choose **Compare**. The picker keeps the same document selected by ID if it is still available. A different PDF at the old path needs a new selection.
- **Relay offline** — Reconnect and choose **Refresh** while opening the library or **Compare** if the picker is still open. A new review needs the current library listing.
- **Not syncing** — In Weft, choose **Request sync** with the tablet online. Wait for the original to return and reopen the review.
- **Original changed** — Choose **Compare again** and check the new matches before saving.
- **Save interrupted** — Keep the review open and choose **Retry save**. If you already closed it, look for the new PDF in Weft before starting over.

[Back to setup and build instructions](../README.md)
