import { copyFile, mkdir } from "node:fs/promises";
import { build } from "esbuild";
import { options } from "../build.mjs";

const target = "dist/weft-pages";
await mkdir(target, { recursive: true });
await build({
  ...options,
  entryPoints: ["pages/main.ts"],
  external: ["obsidian", "@codemirror/view", "@codemirror/state"],
  outfile: target + "/main.js",
});
for (const file of ["manifest.json", "styles.css"]) {
  await copyFile("pages/" + file, target + "/" + file);
}
