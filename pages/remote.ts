import type { Library } from "../.weft/device/revisions/client";
import { isPageOverlay } from "../.weft/packages/sync-engine/src/types";
import { decode, maxBytes, type Ink } from "./ink";
import { confirmed, equalPage, type Plan } from "./comparison";
import type { Source } from "./links";

export class Changed extends Error {}

export interface NotebookChoice { document: string; name: string; label: string; location: string }

export function notebooks(library: Library) {
  const rows = library.list(true);
  const folders = new Map(rows.filter(r => r.kind === "folder").map(r => [r.document, r.metadata]));
  const entries: NotebookChoice[] = [];
  for (const row of rows) {
    if (row.kind !== "notebook" || row.availability) continue;
    const name: string = row.metadata.visibleName;
    const path = [[row.document, name]];
    const seen = new Set<string>();
    let id = row.metadata.parent;
    while (folders.has(id) && !seen.has(id)) {
      seen.add(id);
      const folder = folders.get(id);
      path.unshift([id, folder.visibleName]);
      id = folder.parent;
    }
    if (id) continue; // A missing parent or cycle is not an unambiguous destination.
    entries.push({ document: row.document, name, label: path.map(p => p[1]).join(" / "),
      location: JSON.stringify(path) });
  }
  const seen = new Set<string>(), duplicate = new Set<string>();
  for (const { label } of entries) {
    if (seen.has(label)) duplicate.add(label);
    seen.add(label);
  }
  for (const item of entries) if (duplicate.has(item.label)) item.label += " · " + item.document;
  return entries.sort((a, b) => a.label.localeCompare(b.label));
}

type Notebook = Awaited<ReturnType<Library["open"]>>["book"];
type Identity = Omit<Source, "page">;

async function visit<T>(library: Library, target: Identity, signal: AbortSignal,
  action: (book: Notebook, tip: string, row: NotebookChoice, recheck: () => Promise<void>) => Promise<T>) {
  async function resolve() {
    signal.throwIfAborted();
    if (library.id !== target.library) throw new Changed();
    await library.refresh(signal);
    signal.throwIfAborted();
    const row = notebooks(library).find(row => row.document === target.document);
    if (!row || library.id !== target.library) throw new Changed();
    return row;
  }
  const row = await resolve();
  const { book, tip } = await library.open(row.document, "online", signal);
  // A folder move, trash or exclusion need not advance the notebook head.
  const recheck = async () => {
    const fresh = await resolve();
    if (fresh.location !== row.location || fresh.label !== row.label) throw new Changed();
  };
  try {
    signal.throwIfAborted();
    return await action(book, tip, row, recheck);
  } finally { book.close(); }
}

async function list(book: Notebook, tip: string, row: NotebookChoice) {
  const ids = await book.pages(tip);
  const names = await book.pageNames(tip, ids);
  return ids.map((page, i) => ({
    page, tip, location: row.location, notebook: row.label, number: i + 1,
    label: "Page " + (i + 1) + (names[page] ? " · " + names[page] : ""),
  }));
}

type Choice = Awaited<ReturnType<typeof list>>[number];

export function pageList(library: Library, target: Identity, signal: AbortSignal, selected: NotebookChoice) {
  return visit(library, target, signal, async (book, tip, row, recheck) => {
    if (row.location !== selected.location || row.label !== selected.label) throw new Changed();
    const pages = await list(book, tip, row);
    await recheck();
    return pages;
  });
}

async function native(book: Notebook, tip: string, page: string) {
  const bytes = await book.read(tip, page + "/ink");
  if (!bytes) throw Error("Unsupported");
  const ink: Ink = decode(bytes, true);
  const data = await book.read(tip, page + "/overlay");
  if (data) {
    if (data.byteLength > maxBytes) throw Error("Overlay too large");
    const overlay: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data));
    if (!isPageOverlay(overlay) || overlay.shapes.length > 4096) throw Error("Unsupported shape");
    ink.canvas = { overlay };
  }
  return ink;
}

export interface Snapshot { location: string; label: string; tip: string; ink: Ink }
type Confirmation = { selection: Choice } | { expected: Snapshot; plan: Plan; current: () => Promise<void> };

export function inspect(library: Library, source: Source, signal: AbortSignal, review?: Confirmation) {
  return visit(library, source, signal, async (book, tip, row, recheck): Promise<Snapshot> => {
    const page = (await list(book, tip, row)).find(row => row.page === source.page);
    if (!page) throw new Changed();
    const label = row.label + " / " + page.label;
    const { location } = row;
    const ink = await native(book, tip, source.page);
    await recheck();
    if (!review) return { label, location, tip, ink };
    if ("selection" in review) {
      const { selection } = review;
      if (selection.location !== location || selection.notebook !== row.label || selection.tip !== tip ||
        selection.page !== page.page || selection.label !== page.label) throw new Changed();
      return { label, location, tip, ink };
    }
    const { expected, plan, current } = review;
    if (tip !== expected.tip || location !== expected.location || label !== expected.label ||
      !equalPage(ink, expected.ink)) throw new Changed();
    await current();
    signal.throwIfAborted();
    if (plan.kind !== "send") return { label, location, tip, ink };
    // updateInk conditions the commit on this exact notebook head. It has no replay outbox.
    const { revision } = await book.updateInk(tip, source.page,
      plan.shapes ?? plan.strokes.map(line => ({ type: "paste-ink" as const, source: line })));
    const result = await native(book, revision, source.page);
    if (!confirmed(ink, plan, result)) throw new Changed();
    return { label, location, tip: revision, ink: result };
  });
}
