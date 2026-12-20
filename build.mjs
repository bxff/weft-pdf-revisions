import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

export const options = {
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: ["obsidian"],
  platform: "browser",
  format: "cjs",
  target: "es2022",
  tsconfig: "tsconfig.json",
  outfile: "main.js",
  banner: { js: "/* " + readFileSync(".weft/LICENSE", "utf8") + "*/" },
  // wasm-bindgen receives the bytes explicitly. Never request a URL or
  // migrate an older account as a side effect of opening the picker.
  loader: { ".wasm": "binary" },
  define: { "import.meta.url": "undefined", "import.meta.env.WEFT_LEGACY_IMPORT": '"0"' },
  plugins: [
    {
      name: "private-library",
      setup(plugin) {
        // Sharing loads Web-only canvas validators. A plugin session only
        // opens private library documents. Fail closed on any sharing request.
        plugin.onResolve({ filter: /^\.\.\/\.\.\/apps\/web\/src\/lib\// }, ({ path }) => ({
          path,
          namespace: "web-only",
        }));
        plugin.onLoad({ filter: /.*/, namespace: "web-only" }, () => ({
          contents: 'throw Error("Sharing requires the Weft web app.");',
        }));
      },
    },
  ],
};

if (process.argv[1] === fileURLToPath(import.meta.url)) await build(options);
