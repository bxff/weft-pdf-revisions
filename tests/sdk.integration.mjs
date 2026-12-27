import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { options } from "../build.mjs";

// Exercise the same inlined WASM and SDK as the Obsidian bundle. The fixture
// is a syntactically valid local key with no actual relay or account.
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "weft-revisions-"));
  const outfile = join(dir, "relay.mjs");
  try {
    await build({
      ...options,
      entryPoints: [],
      format: "esm",
      outfile,
      stdin: {
        resolveDir: process.cwd(),
        contents: `
          export { Library } from "./.weft/device/revisions/client";
          export { Relay, ConnectionError, ReviewConflict } from "./src/relay";
          import init, { create_api_key } from "./.weft/device/target/revisions/weft_revisions.js";
          import wasm from "./.weft/device/target/revisions/weft_revisions_bg.wasm";
          await init({ module_or_path: wasm });
          export { create_api_key };
        `,
      },
    });
    return await import(pathToFileURL(outfile).href);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const { Relay, ConnectionError, ReviewConflict, Library, create_api_key } = await fixture();
const origin = "https://weft.example";
const library = "a".repeat(32);
const file = JSON.stringify({
  version: 2,
  relay: origin,
  library,
  key: "b".repeat(64),
  revision: "c".repeat(64),
});
const authorization = "chs_" + "d".repeat(64);
const key = create_api_key(new TextEncoder().encode(file), origin, authorization);

test("the plugin rejects old and wrong-relay keys locally", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.error());
  const { signal } = new AbortController();
  await assert.rejects(new Relay(origin, signal).connect(authorization), ConnectionError);
  await assert.rejects(new Relay("https://other.example", signal).connect(key), ConnectionError);
  assert.equal(fetch.mock.callCount(), 0);
});

test("only the authorization token leaves the device when opening a library", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 401 }));
  const relay = new Relay(origin, new AbortController().signal);
  await assert.rejects(relay.connect(key), ConnectionError);
  assert.equal(fetch.mock.callCount(), 1);
  const [url, init] = fetch.mock.calls[0].arguments;
  assert.equal(String(url), origin + "/api/encrypted/v3/" + library + "/inventory");
  assert.deepEqual([...init.headers], [["authorization", "Bearer " + authorization]]);
  assert.equal(init.body, undefined);
  assert.equal(init.credentials, "omit");
  assert.equal(init.redirect, "error");
});

test("closing while the library opens cancels the request", async (t) => {
  const stop = new AbortController();
  let signal;
  t.mock.method(globalThis, "fetch", async (_, init) => {
    signal = init.signal;
    stop.abort();
    signal.throwIfAborted();
  });
  const relay = new Relay(origin, stop.signal);
  await assert.rejects(relay.connect(key));
  assert.equal(signal.aborted, true);
});

test("retry preserves the pinned source, reviewed file, destination and library link", async (t) => {
  const source = {
    kind: "pdf",
    document: crypto.randomUUID(),
    metadata: { visibleName: "First", parent: crypto.randomUUID() },
  };
  const revision = "e".repeat(64);
  const pages = [{ id: crypto.randomUUID(), marked: true, fileIndex: 0 }];
  const close = t.mock.fn();
  const read = t.mock.fn(async () => new Uint8Array([1, 2, 3]));
  const book = { close, read, pdfPages: async () => pages };
  let lost = true;
  const save = t.mock.fn(async (_name, _parent, id) => {
    if (lost) {
      lost = false;
      throw new TypeError("Response interrupted");
    }
    return id;
  });
  const session = {
    id: library,
    list: (visible) => (visible ? [source] : []),
    open: async () => ({ book, tip: revision }),
    refresh: t.mock.fn(async () => {}),
    importPdf: save,
    close: t.mock.fn(),
  };
  t.mock.method(Library, "fromApiKey", async () => session);
  const relay = new Relay(origin, new AbortController().signal);
  const [original] = await relay.connect(key);
  const draft = {
    source: original,
    revision: (await relay.original(original)).revision,
    id: crypto.randomUUID(),
    file: new File(["fixture"], "Second.pdf"),
    count: 2,
    landscape: true,
  };
  assert.deepEqual(read.mock.calls[0].arguments, [revision, "pdf"]);
  assert.equal(close.mock.callCount(), 1);
  await assert.rejects(
    relay.save(draft, "Second", [1]),
    /may already have saved.*Keep this review open.*Retry save/,
  );
  const url = await relay.save(draft, "Second", [1]);
  assert.equal(url, origin + "/library#" + library + "/app/" + draft.id);
  assert.equal(save.mock.callCount(), 2);
  for (const call of save.mock.calls) {
    assert.equal(call.arguments[3], draft.file);
    assert.deepEqual(call.arguments, [
      "Second",
      source.metadata.parent,
      draft.id,
      draft.file,
      2,
      true,
      { source: source.document, revision, destinations: [1] },
    ]);
  }
  relay.close();
  assert.equal(session.close.mock.callCount(), 1);
});

// The SDK can open a newer notebook while the picker still has an old directory.
function movingLibrary(t) {
  const first = crypto.randomUUID();
  const second = crypto.randomUUID();
  const folder = (document, visibleName) => ({
    kind: "folder",
    document,
    metadata: { visibleName, parent: "" },
  });
  const entry = {
    kind: "pdf",
    document: crypto.randomUUID(),
    metadata: { visibleName: "Original", parent: first },
  };
  const initial = [folder(first, "Inbox"), folder(second, "Archive"), entry];
  const revision = "e".repeat(64);
  const page = { id: crypto.randomUUID(), marked: true, fileIndex: 0 };
  const book = {
    close: t.mock.fn(),
    read: t.mock.fn(async () => new Uint8Array([1])),
    pdfPages: t.mock.fn(async () => [page]),
  };
  let visible = initial;
  const session = {
    id: library,
    list: (visibleOnly) => (visibleOnly ? visible : initial),
    open: t.mock.fn(async () => ({ book, tip: revision })),
    refresh: t.mock.fn(async () => {}),
    close: t.mock.fn(),
  };
  t.mock.method(Library, "fromApiKey", async () => session);
  const relay = new Relay(origin, new AbortController().signal);
  t.after(() => relay.close());
  return {
    second,
    entry,
    initial,
    book,
    page,
    session,
    relay,
    setVisible(rows) {
      visible = rows;
    },
  };
}

test("recheck the location after opening and recover the original by ID, never by path", async (t) => {
  const { second, entry, initial, book, page, session, relay, setVisible } = movingLibrary(t);
  const [selected] = await relay.connect(key);
  const replacement = { ...entry, document: crypto.randomUUID() };
  const moved = { ...entry, metadata: { visibleName: "Renamed", parent: second } };
  session.refresh.mock.mockImplementation(async () => {
    if (session.open.mock.callCount()) setVisible([...initial.slice(0, 2), replacement, moved]);
  });
  await assert.rejects(relay.original(selected), ReviewConflict);
  assert.equal(book.close.mock.callCount(), 1);
  assert.equal(book.pdfPages.mock.callCount(), 0);
  assert.equal(book.read.mock.callCount(), 0);

  const books = await relay.connect(key);
  const current = books.find((item) => item.id === selected.id);
  assert.equal(current.label, "Archive / Renamed");
  assert.equal(books.find((item) => item.label === selected.label).id, replacement.document);
  const original = await relay.original(current);
  assert.equal(original.pages[0].id, page.id);
  assert.equal(
    relay.link(current.id, page.id),
    origin + "/library#" + library + "/app/" + entry.document + "/" + page.id,
  );
  assert.deepEqual(
    session.open.mock.calls.map(({ arguments: args }) => args[0]),
    [entry.document, entry.document],
  );
  assert.equal(book.close.mock.callCount(), 2);
});

test("reject unavailable, replaced and relabeled selections before fetching previews", async (t) => {
  const { second, entry, initial, book, session, relay, setVisible } = movingLibrary(t);
  const [selected] = await relay.connect(key);
  const [inbox, archive] = initial;
  const moved = { ...entry, metadata: { ...entry.metadata, parent: second } };
  const cases = [
    [inbox, archive],
    [inbox, archive, { ...entry, document: crypto.randomUUID() }],
    [inbox, archive, { ...entry, kind: "notebook" }],
    [inbox, archive, { ...entry, availability: "tablet" }],
    [inbox, archive, { ...entry, metadata: { ...entry.metadata, visibleName: "Renamed" } }],
    [{ ...inbox, metadata: { ...inbox.metadata, visibleName: "New folder" } }, archive, entry],
    // Different parent IDs can render as the same path.
    [inbox, { ...archive, metadata: inbox.metadata }, moved],
  ];
  for (const rows of cases) {
    session.refresh.mock.mockImplementation(async () => setVisible(rows));
    await assert.rejects(relay.original(selected), ReviewConflict);
  }
  assert.equal(book.close.mock.callCount(), cases.length);
  assert.equal(book.read.mock.callCount(), 0);
  assert.equal(book.pdfPages.mock.callCount(), 0);
});

test("a failed location check releases the book and allows a fresh check", async (t) => {
  const { book, session, relay } = movingLibrary(t);
  const [selected] = await relay.connect(key);
  session.refresh.mock.mockImplementationOnce(async () => {
    throw { status: 401 };
  });
  await assert.rejects(relay.original(selected), ConnectionError);
  session.refresh.mock.mockImplementationOnce(async () => {
    throw new TypeError("offline");
  });
  await assert.rejects(relay.original(selected), /reach or verify/);
  assert.equal(book.close.mock.callCount(), 2);
  assert.equal(book.read.mock.callCount(), 0);
  await relay.original(selected);
  assert.equal(book.close.mock.callCount(), 3);
  assert.equal(book.read.mock.callCount(), 1);
});

test("a listed PDF with missing data requires a new review before reading it", async (t) => {
  const { book, page, relay } = movingLibrary(t);
  const [selected] = await relay.connect(key);
  book.pdfPages.mock.mockImplementationOnce(async () => {
    throw new Error("Missing PDF");
  });
  await assert.rejects(relay.original(selected), ReviewConflict);
  assert.equal(book.close.mock.callCount(), 1);
  assert.equal(book.read.mock.callCount(), 0);

  const [current] = await relay.connect(key);
  assert.deepEqual((await relay.original(current)).pages, [page]);
  assert.equal(book.close.mock.callCount(), 2);
  assert.equal(book.read.mock.callCount(), 1);
});
