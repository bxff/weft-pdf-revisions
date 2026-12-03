# A PDF revision, from setup to saved ink

These screenshots follow a three-page field guide through a four-page revision in Obsidian and Weft. The new draft adds an equipment list, moves two pages and changes a survey transect from eight metres to twelve.

## Connect Weft

In Weft, open **Settings → Devices & API keys** and create a personal API key. The first time you start a review in Obsidian, choose your relay and use **Link…** to select or create a named secret containing the key. You can change either setting later in [the plugin’s settings](screenshots/settings.png).

![Weft’s key creation field and Obsidian’s first-use connection dialog](screenshots/connect.png)

## Choose the annotated original

Open the new PDF in your vault and use the command palette, or right-click the file and choose **Carry handwriting from Weft**. Select the annotated PDF already in your Weft library and click **Compare**.

![The Obsidian command and the Weft original document picker](screenshots/choose.png)

## Follow a moved page

The survey overview moved from page 1 to page 4. Its fingerprint occurs exactly once in each PDF, so Weft selects that destination automatically.

![An exact match between page 1 of the original and page 4 of the revision](screenshots/match.png)

## Decide what carries onto a changed page

The transect grew by four metres. Select the revised page to compare the two layouts. Click **Carry to this page** to copy the ink at its original coordinates, or leave it skipped. The same choice is available for duplicates. [See the confirmed manual choice](screenshots/manual-carry.png).

![Old and new transect diagrams displayed side by side for a decision](screenshots/review.png)

## Open the saved draft

Click **Save new draft** and follow **Open new draft in Weft**. The blue circle and question mark below are native pen strokes on the revised transect. The original remains in [the Weft library beside the revision](screenshots/library.png).

![Obsidian’s save confirmation and the revised PDF with blue handwriting in the Weft editor](screenshots/result.png)

If the original changes during review, Weft asks you to compare again before saving. [See the expired review](screenshots/stale.png).

## Compatibility

Each PDF can contain up to 650 pages and occupy up to 32 MiB. Originals synced from a tablet need a companion version that reports verified PDF page order. The host must support PDF revisions with personal API keys. The screenshots use a local Weft relay with those changes installed.

To build the plugin locally, use Node.js 22.13+ and run `npm ci`, `npm test` and `npm run build`.
