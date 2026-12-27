import type { App, TFile } from "obsidian";
import { decode, maxBytes, same } from "./ink";
import { CanvasStore, type CanvasData } from "./canvas";
import type { Ink } from "./ink";
import { Session } from "./session";

export function isPage(file: TFile) {
  return file.extension.toLowerCase() === "rm";
}

export function authorId(app: App) {
  const name = "weft-pages:author";
  const saved: unknown = app.loadLocalStorage(name);
  if (typeof saved === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(saved)) return saved;
  const id = crypto.randomUUID();
  app.saveLocalStorage(name, id);
  return id;
}

export class Pages {
  private sessions = new WeakMap<TFile, Session>();
  readonly author: string;
  readonly canvas: CanvasStore;

  constructor(private app: App, private directory: string, private copied: (file: TFile) => void,
    readonly weft?: { linked: (file: TFile) => boolean; review: (file: TFile) => void }) {
    this.author = authorId(app);
    this.canvas = new CanvasStore(app, directory + "-editor");
  }

  current(file: TFile) {
    return isPage(file) && this.app.vault.getFileByPath(file.path) === file;
  }

  async read(file: TFile) {
    if (!this.current(file) || file.stat.size > maxBytes) throw Error("Page unavailable");
    const bytes = new Uint8Array(await this.app.vault.readBinary(file));
    if (!this.current(file) || bytes.length > maxBytes) throw Error("Page unavailable");
    return bytes;
  }

  async create(name: string, bytes: Uint8Array, sourcePath?: string, canvas?: CanvasData) {
    const page = decode(bytes, true);
    const path = await this.app.fileManager.getAvailablePathForAttachment(name + ".rm", sourcePath);
    const file = await this.app.vault.createBinary(path, bytes.slice().buffer);
    if (!same(await this.read(file), bytes)) throw Error("Copy not verified");
    if (canvas) await this.canvas.prepare(file, { ...page, canvas }, bytes);
    return file;
  }

  get(file: TFile) {
    let session = this.sessions.get(file);
    if (!session) {
      session = new Session({
        read: () => this.read(file),
        open: bytes => this.canvas.load(file, bytes),
        prepare: (page, base) => this.canvas.prepare(file, page, base),
        write: bytes => {
          if (!this.current(file)) throw Error("File replaced");
          return this.app.vault.modifyBinary(file, bytes.slice().buffer);
        },
        stage: (bytes, page) => this.stage(bytes, page),
        copy: async (bytes, page) => this.copied(await this.create("Recovered handwriting", bytes, file.path, page.canvas)),
      }, this.author, () => {
        if (this.sessions.get(file) === session) this.sessions.delete(file);
      });
      this.sessions.set(file, session);
    }
    return session;
  }

  changed(file: TFile) {
    const session = this.sessions.get(file);
    if (session?.visible) void session.refresh();
  }

  async preserve(page: Ink) {
    await this.stage(page.bytes, page);
  }

  // Never infer a target file from a recovery record. Restore only to new attachments.
  private async stage(bytes: Uint8Array, page: Ink) {
    const { adapter } = this.app.vault;
    if (!(await adapter.exists(this.directory))) {
      try { await adapter.mkdir(this.directory); }
      catch (error) { if (!(await adapter.exists(this.directory))) throw error; }
    }
    const name = new Date().toISOString().replace(/:/g, "-") + "-" + crypto.randomUUID() + ".rm";
    const path = this.directory + "/" + name;
    await this.canvas.stage(path, page);
    await adapter.writeBinary(path, bytes.slice().buffer);
    if (!same(await this.snapshot(path), bytes)) throw Error("Recovery write failed");
    return async () => {
      await adapter.remove(path);
      if (page.canvas) await adapter.remove(path + ".json");
    };
  }

  async recovery() {
    const { adapter } = this.app.vault;
    if (!(await adapter.exists(this.directory))) return [];
    return (await adapter.list(this.directory)).files
      .filter(path => this.validPath(path)).sort().reverse();
  }

  private validPath(path: string) {
    return path.startsWith(this.directory + "/") &&
      /^[\d.TZ-]{24}-[0-9a-f-]{36}\.rm$/.test(path.slice(this.directory.length + 1));
  }

  private async snapshot(path: string) {
    if (!this.validPath(path)) throw Error("Unknown recovery file");
    const { adapter } = this.app.vault;
    const stat = await adapter.stat(path);
    if (!stat || stat.type !== "file" || stat.size > maxBytes) throw Error("Invalid snapshot");
    return new Uint8Array(await adapter.readBinary(path));
  }

  async recover(path: string) {
    const bytes = await this.snapshot(path);
    const canvas = await this.canvas.snapshot(path, bytes);
    const copy = await this.create("Recovered handwriting", bytes, undefined, canvas);
    await this.app.vault.adapter.remove(path);
    if (canvas) await this.app.vault.adapter.remove(path + ".json").catch(() => {});
    return copy;
  }
}
