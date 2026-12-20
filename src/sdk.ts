import { init, Library, MemoryStorage } from "../.weft/device/revisions/client";
import wasm from "../.weft/device/target/revisions/weft_revisions_bg.wasm";

const ready = init({ module_or_path: wasm });

export async function openLibrary(key: string, origin: string, signal: AbortSignal) {
  await ready;
  signal.throwIfAborted();
  return Library.fromApiKey(key.trim(), origin, new MemoryStorage(), signal);
}
