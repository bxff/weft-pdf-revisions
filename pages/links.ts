import type { App } from "obsidian";
import { hostedRelay, relayOrigin } from "../src/relay";

export interface Connection { origin: string; secret: string }
export interface Source { origin: string; library: string; document: string; page: string }
export interface Link extends Source { base: string }
const key = "weft-pages:links";
const preference = "weft-pages:connection";
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

export function connection(value: unknown): Connection {
  const input = value as Partial<Connection> | null;
  if (typeof input?.origin === "string" && typeof input.secret === "string") {
    try { return { origin: relayOrigin(input.origin), secret: input.secret }; }
    catch { /* Never transfer a key selection from a malformed origin. */ }
  }
  return { origin: hostedRelay, secret: "" };
}

// Keep the selected relay and secret name together, local to this vault and
// device. A synced plugin settings file must not silently choose where a key goes.
export function preferences(app: App, next?: Connection) {
  if (next) app.saveLocalStorage(preference, next);
  return connection(app.loadLocalStorage(preference));
}

function identity({ origin, library, document, page }: Source) {
  return JSON.stringify([origin, library, document, page]);
}

function valid(value: unknown): value is Link {
  if (!value || typeof value !== "object") return false;
  const row = value as Link;
  return Object.keys(row).sort().join() === "base,document,library,origin,page" &&
    typeof row.origin === "string" && relayOrigin(row.origin) === row.origin &&
    typeof row.library === "string" && /^[a-f0-9]{32}$/.test(row.library) &&
    typeof row.document === "string" && uuid.test(row.document) &&
    typeof row.page === "string" && uuid.test(row.page) &&
    typeof row.base === "string" && /^[a-f0-9]{64}$/.test(row.base);
}

function load(app: App) {
  const links = new Map<string, Link>();
  try {
    const data = app.loadLocalStorage(key);
    if (data?.version !== 1 || !Array.isArray(data.entries)) return links;
    const seen = new Set<string>();
    for (const entry of data.entries) {
      if (!Array.isArray(entry) || entry.length !== 2) throw Error();
      const [path, link] = entry;
      if (typeof path !== "string" || !/\.rm$/i.test(path) || links.has(path) || !valid(link)) throw Error();
      const id = identity(link);
      if (seen.has(id)) throw Error();
      seen.add(id);
      links.set(path, link);
    }
    return links;
  } catch { return new Map<string, Link>(); }
}

// A vault path finds only local metadata. Every remote request still checks the
// selected relay, library, document and page. Nothing here is a credential.
export class Links {
  private links: Map<string, Link>;
  constructor(private app: App) { this.links = load(app); }
  get(path: string) { return this.links.get(path); }

  pathOf(source: Source) {
    const id = identity(source);
    for (const [path, link] of this.links) if (identity(link) === id) return path;
  }

  private save(next: Map<string, Link>) {
    try {
      this.app.saveLocalStorage(key, { version: 1, entries: [...next] });
      this.links = next;
    } catch {
      this.links.clear();
      throw Error("Could not store page links");
    }
  }

  set(path: string, link: Link, previous = path) {
    if (!valid(link) || !/\.rm$/i.test(path)) throw Error("Invalid page link");
    const linked = this.pathOf(link);
    if ((linked !== undefined && linked !== previous) || (this.links.has(path) && path !== linked) ||
      (previous !== path && linked !== previous)) throw Error("Page already linked");
    const next = new Map(this.links);
    next.delete(previous);
    next.set(path, link);
    this.save(next);
  }

  move(oldPath: string, newPath?: string) {
    const next = new Map(this.links);
    let changed = false;
    for (const [path, link] of this.links) {
      if (path !== oldPath && !path.startsWith(oldPath + "/")) continue;
      next.delete(path);
      changed = true;
      if (newPath) {
        const to = newPath + path.slice(oldPath.length);
        if (next.has(to)) next.delete(to);
        else if (/\.rm$/i.test(to)) next.set(to, link);
      }
    }
    if (changed) this.save(next);
  }
}
