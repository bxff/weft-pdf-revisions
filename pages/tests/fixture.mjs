import { build } from "esbuild";
import { options } from "../../build.mjs";

export async function fixture(contents, overrides = {}) {
  const { outputFiles } = await build({
    ...options, ...overrides, write: false, entryPoints: [], format: "esm",
    stdin: { contents, resolveDir: process.cwd() },
  });
  return import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));
}
