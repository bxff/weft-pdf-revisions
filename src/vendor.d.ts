interface ImportMeta {
  env?: { WEFT_LEGACY_IMPORT?: string };
}
declare module "*.wasm" {
  const bytes: Uint8Array<ArrayBuffer>;
  export default bytes;
}
// Lazy web-app imports unavailable in the private library build.
declare module "*apps/web/src/lib/pdf-render";
declare module "*apps/web/src/lib/branches/template-image";
declare module "*apps/web/src/lib/branches/shape-guard";
