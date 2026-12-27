import type { App, TFile } from "obsidian";
import { isPageOverlay, type OverlayDocument } from "../.weft/packages/sync-engine/src/types";
import type { LocalOp } from "../.weft/packages/sync-engine/src/apply-ops";
import { decode, maxBytes, same, type Ink } from "./ink";
import { fingerprint } from "./comparison";

export type Addition = Extract<LocalOp, { type: "upsert-shape" }>;
export type CanvasData = { overlay: OverlayDocument; additions?: Addition[] };
const maxCanvas = 2 * maxBytes;
const key = "weft-pages:editor";
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function metadata(data: unknown): CanvasData {
  const row = data as Partial<CanvasData>;
  if (!row || !isPageOverlay(row.overlay) || row.overlay.shapes.length > 4096 ||
    (row.additions !== undefined && (!Array.isArray(row.additions) || row.additions.length > 256 ||
      !row.additions.every(op => op?.type === "upsert-shape")))) throw Error("Invalid editor data");
  return { overlay: row.overlay, additions: row.additions };
}

export function edited(previous: Ink, bytes: Uint8Array, overlay: unknown, additions: unknown): Ink {
  if (!(bytes instanceof Uint8Array)) throw Error("Invalid page");
  const page: Ink = decode(bytes, true);
  // Receipts are for exact replay at review time only. Dropping a receipt
  // must never prevent editing or lose a local shape.
  const prior = previous.canvas?.additions ?? [];
  const append = Array.isArray(additions) && prior.length + additions.length <= 256
    ? [...prior, ...additions] : undefined;
  let data = metadata({ overlay, additions: append });
  if (encoder.encode(JSON.stringify(data)).length > maxCanvas) data = { overlay: data.overlay };
  if (encoder.encode(JSON.stringify(data)).length > maxCanvas) throw Error("Editor data too large");
  page.canvas = data;
  return page;
}

type RecordRef = { id: string; native: string; digest: string };
const validRef = (r: RecordRef) => r && /^[a-f0-9-]{36}$/.test(r.id) &&
  /^[a-f0-9]{64}$/.test(r.native) && /^[a-f0-9]{64}$/.test(r.digest);

// An identical blank .rm can occur in many notebooks. Never key editable
// object data by the hash of the paper alone. Paths follow vault events.
export class CanvasStore {
  private records = new Map<string, RecordRef[]>();
  constructor(private app: App, private directory: string) {
    const data = app.loadLocalStorage(key);
    if (!data || typeof data !== "object") return;
    if (data.version !== 1 || !Array.isArray(data.entries)) throw Error("Invalid editor index");
    for (const [path, refs] of data.entries) {
      if (typeof path !== "string" || this.records.has(path) || !Array.isArray(refs) ||
        refs.length > 2 || !refs.every(validRef)) throw Error("Invalid editor reference");
      this.records.set(path, refs);
    }
  }

  private save(next: Map<string, RecordRef[]>) {
    this.app.saveLocalStorage(key, { version: 1, entries: [...next] });
    this.records = next;
  }

  move(from: string, to?: string) {
    const next = new Map(this.records);
    for (const [path, refs] of this.records) {
      if (path !== from && !path.startsWith(from + "/")) continue;
      next.delete(path);
      if (to) {
        const destination = to + path.slice(from.length);
        if (next.has(destination)) next.delete(destination);
        else if (/\.rm$/i.test(destination)) next.set(destination, refs);
      }
    }
    if (next.size !== this.records.size || to && [...next.keys()].some(p => !this.records.has(p))) this.save(next);
  }

  private path(ref: RecordRef) { return this.directory + "/" + ref.id + ".json"; }

  private async read(path: string) {
    const { adapter } = this.app.vault;
    const stat = await adapter.stat(path);
    if (!stat || stat.type !== "file" || stat.size > maxCanvas + 128) throw Error("Missing editor data");
    const bytes = new Uint8Array(await adapter.readBinary(path));
    if (bytes.length !== stat.size) throw Error("Editor data changed");
    return bytes;
  }

  async load(file: TFile, bytes: Uint8Array): Promise<Ink> {
    const page: Ink = decode(bytes, true);
    const native = await fingerprint(bytes);
    const ref = this.records.get(file.path)?.find(r => r.native === native);
    if (ref) {
      const data = await this.read(this.path(ref));
      if (await fingerprint(data) !== ref.digest) throw Error("Editor data changed");
      page.canvas = metadata(JSON.parse(decoder.decode(data)));
    }
    return page;
  }

  private async write(path: string, data: Uint8Array) {
    const { adapter } = this.app.vault;
    await adapter.writeBinary(path, data.slice().buffer);
    if (!same(await this.read(path), data)) throw Error("Editor write failed");
  }

  async prepare(file: TFile, page: Ink, previous: Uint8Array) {
    if (!page.canvas && !this.records.has(file.path)) return;
    const { adapter } = this.app.vault;
    const native = await fingerprint(page.bytes);
    const base = await fingerprint(previous);
    let ref: RecordRef | undefined;
    if (page.canvas) {
      const data = encoder.encode(JSON.stringify(metadata(page.canvas)));
      if (data.length > maxCanvas) throw Error("Editor data too large");
      if (!(await adapter.exists(this.directory))) {
        try { await adapter.mkdir(this.directory); }
        catch (error) { if (!(await adapter.exists(this.directory))) throw error; }
      }
      ref = { id: crypto.randomUUID(), native, digest: await fingerprint(data) };
      await this.write(this.path(ref), data);
    }
    if (this.app.vault.getFileByPath(file.path) !== file) throw Error("File replaced");
    const old = this.records.get(file.path) ?? [];
    const keep = old.filter(r => r.native === base && r.native !== native);
    const next = new Map(this.records);
    next.set(file.path, ref ? [ref, ...keep] : keep);
    this.save(next);
    for (const entry of old) {
      if (!keep.includes(entry)) await adapter.remove(this.path(entry)).catch(() => {});
    }
  }

  async stage(path: string, page: Ink) {
    if (!page.canvas) return;
    const data = { native: await fingerprint(page.bytes), canvas: metadata(page.canvas) };
    await this.write(path + ".json", encoder.encode(JSON.stringify(data)));
  }

  async snapshot(path: string, bytes: Uint8Array) {
    if (!(await this.app.vault.adapter.stat(path + ".json"))) return;
    const data = JSON.parse(decoder.decode(await this.read(path + ".json")));
    if (data.native !== await fingerprint(bytes)) throw Error("Mismatched recovery data");
    return metadata(data.canvas);
  }
}
