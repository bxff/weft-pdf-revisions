import assert from "node:assert/strict";
import test from "node:test";
import {
  ConnectionError,
  describeError,
  maxBytes,
  pdfs,
  relayOrigin,
  ReviewConflict,
  webOrigin,
} from "../src/relay.ts";
import { destinations, markedPages, suggest } from "../src/plan.ts";

test("credentials are bound to a TLS origin or local loopback", () => {
  assert.equal(relayOrigin("https://weft.example/"), "https://weft.example");
  assert.equal(relayOrigin("http://127.0.0.1:5000"), "http://127.0.0.1:5000");
  assert.equal(webOrigin("https://api.weft.page"), "https://weft.page");
  assert.equal(webOrigin("https://weft.example"), "https://weft.example");
  assert.equal(maxBytes, 128 * 1024 * 1024);
  for (const url of [
    "http://weft.example",
    "https://u:p@weft.example",
    "file:///tmp/doc",
    "https://weft.example/path",
    "https://weft.example/?relay=test",
  ])
    assert.throws(() => relayOrigin(url));
});

test("the visible library distinguishes nested PDFs and identifies tablet-only originals", () => {
  const entry = (document, visibleName, parent, kind = "pdf") => ({
    document,
    metadata: { visibleName, parent },
    kind,
  });
  const books = pdfs([
    entry("notes", "Notes", "", "notebook"),
    entry("a", "Research", "", "folder"),
    entry("b", "Drafts", "a", "folder"),
    { ...entry("1", "Paper", "b"), availability: "tablet" },
    entry("2", "Paper", "b"),
    entry("3", "Paper", ""),
  ]);
  assert.deepEqual(
    books.map((b) => b.label),
    ["Paper", "Research / Drafts / Paper · 1", "Research / Drafts / Paper · 2"],
  );
  assert.deepEqual(
    books.map((b) => b.unavailable),
    [false, true, false],
  );
});

test("obsolete keys, access changes, capacity and stale sources have actionable recovery", () => {
  for (const error of [new Error("Invalid API key or relay"), { status: 401 }, { status: 403 }])
    assert.ok(describeError(error) instanceof ConnectionError);
  for (const error of [
    { status: 409 },
    { status: 412 },
    { status: 423 },
    new Error("Sync the original PDF before copying its notes"),
  ])
    assert.ok(describeError(error) instanceof ReviewConflict);
  assert.match(describeError({ status: 507 }).message, /space/);
  assert.doesNotMatch(describeError(new Error("private data")).message, /private data/);
});

const page = (fileIndex, marked = true) => ({ id: "page-" + fileIndex, fileIndex, marked });

test("match by PDF background and return choices in annotated notebook order", () => {
  const pages = [page(2), page(1, false), page(null), page(0)];
  assert.deepEqual(
    markedPages(pages).map((p) => p.position),
    [0, 2, 3],
  );
  assert.deepEqual(suggest(pages, ["a", "b", "c"], ["c", "new", "a"]), [0, undefined, 2]);
  assert.deepEqual(destinations(pages, [0, null, 2], 3), [0, null, null, 2]);
  assert.deepEqual(destinations(pages, [0, 1, 2], 3), [0, null, 1, 2]);
});

test("blank, repeated, changed, shared and unavailable backgrounds require a decision", () => {
  const pages = [page(0), page(1), page(2), page(3), page(4), page(5, false), page(4, false)];
  const old = [undefined, "twice", "shared", "changed", "reused", "twice"];
  const next = [undefined, "twice", "shared", "shared", "reused"];
  assert.deepEqual(suggest(pages, old, next), Array(5).fill(undefined));
  assert.deepEqual(suggest(pages, [], next), Array(5).fill(undefined));
});

test("unresolved, duplicate and invalid choices cannot be saved", () => {
  const pages = [page(0), page(1)];
  for (const choices of [[0, undefined], [0, 0], [null], [0, -1], [0, 1.5], [0, 2]])
    assert.throws(() => destinations(pages, choices, 2));
  assert.deepEqual(destinations(pages, [null, null], 2), [null, null]);
  assert.deepEqual(destinations([page(0, false)], [], 2), [null]);
});
