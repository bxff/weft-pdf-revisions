import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";
import { options } from "../build.mjs";
import { bundleEditor } from "./build-editor.mjs";

const development = process.argv.includes("--development");
const target = development ? "dist/development/weft-pages" : "dist/weft-pages";
const { html, notices } = await bundleEditor(development);
const manifest = JSON.parse(await readFile("pages/manifest.json", "utf8"));
if (development) manifest.name += " (development)";
if (!development && !process.env.WEFT_PAGES_TLDRAW_LICENSE_KEY) {
  console.warn("Missing tldraw desktop license. This build can be checked, but its editor will stay disabled.");
}
await mkdir(target, { recursive: true });
await build({
  ...options,
  entryPoints: ["pages/main.ts"],
  external: ["obsidian", "@codemirror/view", "@codemirror/state"],
  plugins: [...options.plugins, {
    name: "local-weft-editor",
    setup(plugin) {
      plugin.onResolve({ filter: /^weft:editor$/ }, () => ({ path: "canvas", namespace: "weft-editor" }));
      plugin.onLoad({ filter: /.*/, namespace: "weft-editor" }, () => ({
        loader: "binary", contents: gzipSync(html),
      }));
    },
  }],
  define: { ...options.define, WEFT_EDITOR_CONFIGURED: String(development || !!process.env.WEFT_PAGES_TLDRAW_LICENSE_KEY) },
  outfile: target + "/main.js",
});
await copyFile("pages/styles.css", target + "/styles.css");
await writeFile(target + "/manifest.json", JSON.stringify(manifest, null, 2) + "\n");
await writeFile(target + "/THIRD-PARTY-NOTICES.txt", notices);
