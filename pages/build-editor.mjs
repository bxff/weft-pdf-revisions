import ts from "typescript";
import { execFileSync } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// The actual web editor and the private library SDK have independent pins.
// Never import files from a running site or a user's vault.
export const revision = "9e3c654dc6a8449cb9224b642b3bfd4dc9c8aade";

function inputs(root) {
  const paths = ["apps/web", "packages", "patches", "bun.lock", "package.json"];
  try {
    execFileSync("git", ["-C", root, "diff", "--quiet", revision, "--", ...paths]);
    const extra = execFileSync("git", ["-C", root, "ls-files", "--others", "--exclude-standard", "--", ...paths]);
    if (extra.length) throw Error();
  } catch {
    throw Error("Set WEFT_EDITOR_ROOT to a clean checkout of bxff/weft at " + revision + " with bun install --frozen-lockfile.");
  }
  return join(root, "apps/web");
}

// Keep Web Workers in the local bundle. Fail the build on a change to either
// worker entrypoint instead of silently emitting a network-dependent URL.
function packWorkers() {
  return {
    name: "weft-inline-workers",
    enforce: "pre",
    transform(code, id) {
      if (id.endsWith("/src/app.css")) return code.replaceAll("url('/fonts/", "url('../static/fonts/");
      if (!id.endsWith("/PaperProInk.tsx") && !id.endsWith("/paper-pro.worker.ts")) return;
      const worker = /new Worker\(new URL\('([./a-z-]+\.worker\.ts)', import.meta.url\),\s*\{\s*type:\s*'module'\s*\}\)/;
      const path = worker.exec(code)?.[1];
      if (!path) throw Error("Unexpected worker format in " + id);
      return "import WeftWorker from '" + path + "?worker&inline'\n" + code.replace(worker, "new WeftWorker()");
    },
  };
}

// Type-check the adapter in the same workspace that resolves its imports.
// Keep both the Weft checkout and its Svelte-generated files untouched.
function checkEntry(path, source) {
  const options = {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX, strict: true, skipLibCheck: true, noEmit: true, types: [],
  };
  const host = ts.createCompilerHost(options);
  const get = host.getSourceFile.bind(host);
  host.getSourceFile = (name, version, ...args) => name === path
    ? ts.createSourceFile(path, source, version, true, ts.ScriptKind.TSX)
    : get(name, version, ...args);
  const program = ts.createProgram([path], options, host);
  const entry = program.getSourceFile(path);
  if (!entry) throw Error("No editor entry");
  const errors = [...program.getSyntacticDiagnostics(entry), ...program.getSemanticDiagnostics(entry)];
  if (errors.length) throw Error(ts.formatDiagnostics(errors, {
    getCanonicalFileName: () => "pages/editor.tsx", getCurrentDirectory: process.cwd, getNewLine: () => "\n",
  }));
}

export async function bundleEditor(development) {
  const mode = development ? "development" : "production";
  process.env.NODE_ENV = mode;
  const web = inputs(resolve(process.env.WEFT_EDITOR_ROOT || ".weft-editor"));
  const entry = join(web, "src/lib/vault-entry.tsx");
  const content = await readFile("pages/editor.tsx", "utf8");
  checkEntry(entry, content);
  const dependency = path => import(pathToFileURL(join(web, "node_modules", path)));
  const { build } = await dependency("vite/dist/node/index.js");
  const { default: tailwind } = await dependency("@tailwindcss/vite/dist/index.mjs");
  const env = { PUBLIC_TLDRAW_LICENSE_KEY: process.env.WEFT_PAGES_TLDRAW_LICENSE_KEY || "" };
  const bundle = await build({
    root: web, mode, base: "./", publicDir: false, envDir: false, configFile: false, logLevel: "warn",
    define: { "process.env.NODE_ENV": JSON.stringify(mode) },
    esbuild: { jsx: "automatic", tsconfigRaw: JSON.stringify({ compilerOptions: {
      jsx: "react-jsx", target: "es2022", useDefineForClassFields: true,
    } }) },
    plugins: [packWorkers(), {
      name: "weft-vault-entry", enforce: "pre",
      resolveId(id) {
        if (id === entry) return id;
        if (id === "$env/dynamic/public") return "\0weft-public";
        if (id === "@tldraw/assets/icons/icon/0_merged.svg?url") return "\0weft-sprite";
        if (id.startsWith("/fonts/")) return join(web, "static", id);
      },
      async load(id) {
        if (id === entry) return content;
        if (id === "\0weft-public") return "export const env=" + JSON.stringify(env);
        if (id === "\0weft-sprite") {
          // Fragment references into the same sprite must survive CSS mask URLs.
          const svg = await readFile(join(web, "node_modules/@tldraw/assets/icons/icon/0_merged.svg"), "utf8");
          return 'export default URL.createObjectURL(new Blob([' + JSON.stringify(svg) + '],{type:"image/svg+xml"}))';
        }
      },
    }, tailwind()],
    worker: { format: "iife", plugins: () => [packWorkers()] },
    build: {
      minify: "esbuild", write: false, assetsInlineLimit: Infinity, cssCodeSplit: false,
      reportCompressedSize: false, target: "es2022", lib: { entry, name: "WeftVault", formats: ["iife"] },
      rollupOptions: {
        output: { inlineDynamicImports: true },
        onwarn(warning, warn) {
          if (warning.code === "MODULE_LEVEL_DIRECTIVE" && warning.message.includes("use client")) return;
          warn(warning);
        },
      },
    },
  });
  const outputs = [bundle].flat().flatMap(b => b.output);
  const script = outputs.find(f => f.type === "chunk")?.code;
  const css = outputs.find(f => f.fileName.endsWith(".css"))?.source;
  if (!script || !css || outputs.length !== 2) throw Error("Editor needs external assets");
  const licenses = join(web, "static/licenses");
  const notices = await Promise.all([join(web, "node_modules/tldraw/LICENSE.md"),
    ...(await readdir(licenses)).sort().map(name => join(licenses, name))].map(path => readFile(path, "utf8")));

  const policy = "default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'unsafe-inline'; " +
    "connect-src blob: data:; img-src data: blob:; font-src data: blob:; worker-src blob:; base-uri 'none'; form-action 'none'";
  const html = '<!doctype html><html><head><meta charset="utf-8">' +
    '<meta http-equiv="Content-Security-Policy" content="' + policy + '">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1"><style>' + css +
    '</style></head><body><div id="editor" class="wf-notebook" style="position:absolute;inset:0;"></div><script>' +
    script.replaceAll(/<\/script/gi, "<\\/script") + "</script></body></html>";
  return { html, notices: notices.join("\n\n") };
}
