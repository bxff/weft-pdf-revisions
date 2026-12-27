import type { Library } from "../.weft/device/revisions/client";

export const hostedRelay = "https://api.weft.page";
export const maxBytes = 128 * 1024 * 1024;
export const maxPages = 650;

export function relayOrigin(input: string): string {
  const url = new URL(input);
  const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  if (
    (url.protocol !== "https:" && !(loopback && url.protocol === "http:")) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  ) {
    throw new Error("Enter the HTTPS origin of your Weft relay. Localhost also supports HTTP.");
  }
  return url.origin;
}

export function webOrigin(origin: string) {
  return origin === hostedRelay ? "https://weft.page" : origin;
}

export interface Book {
  id: string;
  name: string;
  parent: string;
  label: string;
  unavailable: boolean;
}

export interface Page {
  id: string;
  fileIndex: number | null;
  marked: boolean;
  name?: string;
}

export interface Original {
  revision: string;
  pages: Page[];
  bytes: Uint8Array;
}

export interface Draft {
  source: Book;
  revision: string;
  id: string;
  file: File;
  count: number;
  landscape: boolean;
}

// Use folder paths first. Only show IDs for duplicate names in the same folder.
export function pdfs(entries: ReturnType<Library["list"]>): Book[] {
  const folders = new Map(
    entries.filter((e) => e.kind === "folder").map((e) => [e.document, e.metadata]),
  );
  const counts = new Map<string, number>();
  const books = entries
    .filter((e) => e.kind === "pdf")
    .map((entry) => {
      const name: string = entry.metadata.visibleName;
      const parent: string = entry.metadata.parent || "";
      const path = [name];
      const seen = new Set<string>();
      let id = parent;
      while (folders.has(id) && !seen.has(id)) {
        seen.add(id);
        const folder = folders.get(id);
        path.unshift(folder.visibleName);
        id = folder.parent;
      }
      const label = path.join(" / ");
      counts.set(label, (counts.get(label) ?? 0) + 1);
      return { id: entry.document, name, parent, label, unavailable: !!entry.availability };
    });
  for (const book of books) {
    if (counts.get(book.label)! > 1) book.label += " · " + book.id;
  }
  return books.sort((a, b) => a.label.localeCompare(b.label));
}

export class ReviewConflict extends Error {}
export class ConnectionError extends Error {}

export function describeError(error: unknown, operation: "open" | "save" = "open"): Error {
  const status = (error as { status?: number } | null)?.status;
  const message = error instanceof Error ? error.message : "";
  if (status === 401 || status === 403 || message === "Invalid API key or relay")
    return new ConnectionError(
      "Check the relay and select a new API key from your unlocked Weft library.",
    );
  if (status === 426) return new Error("Update Weft and this plugin before continuing.");
  if (status === 423)
    return new ReviewConflict("Request sync for the original in Weft, then compare again.");
  if (operation === "open" && message === "Missing PDF")
    return new ReviewConflict("Sync the original PDF in Weft, then refresh the list.");
  if (message === "Missing folder" || message === "Unknown notebook")
    return new ReviewConflict(
      "The original or its folder is no longer available. Choose the original again.",
    );
  if (
    status === 409 ||
    status === 412 ||
    message === "Sync the original PDF before copying its notes"
  )
    return new ReviewConflict("The original changed. Sync it and compare again.");
  if (status === 507) return new Error("Free up space in Weft and retry the save.");
  if (operation === "save")
    return new Error(
      "Weft may already have saved this PDF. Keep this review open and choose Retry save when connected to avoid a duplicate.",
    );
  return new Error("Couldn’t reach or verify the Weft library. Check your connection and API key.");
}

export class Relay {
  private library?: Library;
  readonly origin: string;
  readonly signal: AbortSignal;

  constructor(origin: string, signal: AbortSignal) {
    this.origin = relayOrigin(origin);
    this.signal = signal;
  }

  async connect(key: string): Promise<Book[]> {
    this.close();
    // Defer decoding the bundled WASM until the first review.
    const { openLibrary } = await import("./sdk");
    this.signal.throwIfAborted();
    try {
      const library = await openLibrary(key, this.origin, this.signal);
      if (this.signal.aborted) {
        library.close();
        this.signal.throwIfAborted();
      }
      this.library = library;
      return pdfs(library.list(true));
    } catch (error) {
      throw describeError(error);
    }
  }

  close() {
    this.library?.close();
    this.library = undefined;
  }

  link(id?: string, page?: string) {
    const url = webOrigin(this.origin) + "/library";
    if (!id || !this.library) return url;
    return (
      url +
      "#" +
      this.library.id +
      "/app/" +
      encodeURIComponent(id) +
      (page ? "/" + encodeURIComponent(page) : "")
    );
  }

  private get session() {
    if (!this.library) throw new Error("Reopen the review to connect to Weft.");
    return this.library;
  }

  async original(source: Book): Promise<Original> {
    const session = this.session;
    const { book, tip } = await session.open(source.id, "online", this.signal).catch((error) => {
      throw describeError(error);
    });
    try {
      // Opening can see a newer notebook than the picker. Check the directory
      // after pinning its revision so we never pair it with an old destination.
      await session.refresh(this.signal);
      const current = pdfs(session.list(true)).find((item) => item.id === source.id);
      if (
        !current ||
        current.unavailable ||
        current.parent !== source.parent ||
        current.name !== source.name ||
        current.label !== source.label
      )
        throw new ReviewConflict(
          "The original or its location changed. Refresh the list and check your selection.",
        );
      const pages = await book.pdfPages(tip);
      const bytes = await book.read(tip, "pdf");
      if (!bytes?.length || bytes.length > maxBytes)
        throw new ReviewConflict(
          "Sync the original PDF in Weft before comparing. It must be at most 128 MiB.",
        );
      return { revision: tip, pages, bytes };
    } catch (error) {
      throw error instanceof ReviewConflict ? error : describeError(error);
    } finally {
      book.close();
    }
  }

  async save(draft: Draft, name: string, destinations: (number | null)[]) {
    const { source, revision, id, file, count, landscape } = draft;
    try {
      const saved = await this.session.importPdf(name, source.parent, id, file, count, landscape, {
        source: source.id,
        revision,
        destinations,
      });
      return this.link(saved);
    } catch (error) {
      throw describeError(error, "save");
    }
  }
}
