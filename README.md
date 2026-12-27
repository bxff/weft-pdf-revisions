# Weft PDF Revisions

Select a revised PDF in your Obsidian vault. Weft copies editable reMarkable handwriting, text and images from an encrypted library and saves a new PDF beside the original. Both the original and the file in your vault stay unchanged.

Edit the copied notes in Weft. The plugin compares PDF backgrounds in Obsidian and links to the handwriting in Weft. It does not embed editable `.rm` pages in Markdown or keep an offline copy of your Weft library. A PDF already in the vault remains available locally. Opening a review and saving the new draft require a connection to the relay.

**Upgrading from 1.1.0 or earlier?** Install 1.2.0 or later before linking a current Weft key. Older builds send the whole key to the retired API. If you already used a current key there, revoke it in Weft and create another.

## Connect once

1. Unlock [Weft](https://weft.page/library). In [Settings → Devices and API keys](https://weft.page/settings#devices), name the integration, choose **Create API key** and copy the key.
2. In Obsidian, open the revised PDF’s menu and choose **Carry handwriting from Weft**. If you self-host Weft, enter your relay’s HTTPS origin and choose **Apply** first.
3. If Obsidian warns that secrets are stored without encryption, set up your system’s secret store before linking a key. Choose **Link…** to store the key in Obsidian’s secret storage, then choose **Continue**. The key grants read and edit access. Create a replacement after changing your library key.

The plugin stores the relay address and the secret’s name in its settings. The Weft SDK opens your library in memory and sends only the authorization part of the key to your relay. It compares the PDFs on this device and encrypts the new draft before syncing. [Weft privacy](https://weft.page/privacy)

## Revise a PDF

Select the synced original and choose **Compare**. A unique match in both PDFs can carry notes even if the page moved. Open **View pages** to check the matches. For changed, blank, inserted or repeated pages, choose a destination or **Skip**. Each new page can receive notes from one original page.

The preview shows the PDF backgrounds. Choose **Open handwriting in Weft** to inspect the annotations. Check the new name and choose **Save new PDF**. If the response is interrupted, choose **Retry save** in the same review to avoid making a second copy.

Requires Obsidian 1.11.4+ and Weft’s encrypted V3 relay. Each PDF can have up to 650 pages and be up to 128 MiB, without a password. [Review and troubleshooting](docs/walkthrough.md)

## Build from source

Use Node.js 22.18+, Git, Rust with rustup and a POSIX shell. Run these commands from the plugin directory.

```sh
npm ci
npm run sdk
npm test
npm run test:sdk
npm run build
```

The SDK step checks out the pinned [Weft browser SDK](https://github.com/bxff/weft/tree/06a08deb570e779c1f75cb238ad57f4175d4b4d4/device/revisions) under `.weft/` and builds its WebAssembly bindings. The plugin bundles them in `main.js`. Copy `main.js`, `manifest.json` and `styles.css` together into the vault’s `.obsidian/plugins/weft-pdf-revisions/` directory and enable **Weft PDF Revisions**.
