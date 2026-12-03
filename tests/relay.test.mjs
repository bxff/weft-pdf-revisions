import assert from "node:assert/strict";
import test from "node:test";
import { checkPreview, relayOrigin } from "../src/relay.ts";

test("credentials are bound to a TLS origin or local loopback", () => {
  assert.equal(relayOrigin("https://weft.example/"), "https://weft.example");
  assert.equal(relayOrigin("http://127.0.0.1:5000"), "http://127.0.0.1:5000");
  for (const url of [
    "http://weft.example",
    "https://u:p@weft.example",
    "file:///tmp/doc",
    "https://weft.example/path",
  ])
    assert.throws(() => relayOrigin(url));
});

test("review indices have to describe the selected original before saving", () => {
  const book = { pages: [{ id: "a" }, { id: "b" }] };
  const plan = {
    token: "a".repeat(64),
    oldSourceSha256: "b".repeat(64),
    matches: [2, 0],
    oldIndices: [0, 1],
    pageIds: ["a", "b"],
    unavailable: [false, false],
    pageCount: 3,
  };
  checkPreview(plan, book);
  for (const change of [
    { matches: [0, 0] },
    { pageIds: ["b", "a"] },
    { unavailable: [true, false] },
    { oldIndices: [null, 1] },
    { matches: [3, 0] },
    { unavailable: [] },
    { token: "" },
  ])
    assert.throws(() => checkPreview({ ...plan, ...change }, book));
  checkPreview(
    { ...plan, matches: [null, 0], oldIndices: [null, 1], unavailable: [true, false] },
    book,
  );
});

test("save sends the reviewed file, token and explicit choices and preserves the receipt on retry", async (t) => {
  const { Relay } = await import("../src/relay.ts");
  const relay = new Relay("https://weft.example", "test-key", new AbortController().signal);
  const file = new File(["draft bytes"], "Review & notes.PDF");
  const token = "c".repeat(64);
  const book = { id: "original" };
  const fetch = t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(input);
    assert.equal(url.origin, "https://weft.example");
    assert.equal(url.pathname, "/api/documents/original/revision");
    assert.equal(url.searchParams.get("token"), token);
    assert.equal(url.searchParams.get("name"), "Review & notes");
    assert.equal(init.headers["x-api-key"], "test-key");
    assert.equal(init.redirect, "error");
    assert.equal(init.credentials, "omit");
    assert.equal(init.body.get("choices"), "[2,null,0]");
    assert.equal(await init.body.get("pdf").text(), "draft bytes");
    return Response.json({ id: "new-draft" });
  });
  for (let i = 0; i < 2; i++)
    assert.equal(await relay.save(book, file, { token }, [2, null, 0]), "new-draft");
  assert.equal(fetch.mock.callCount(), 2);
});

test("review refuses an original that has changed since preview", async (t) => {
  const { Relay } = await import("../src/relay.ts");
  const relay = new Relay("https://weft.example", "test-key", new AbortController().signal);
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response("another PDF", { headers: { etag: '"other"' } }),
  );
  await assert.rejects(
    relay.original({ id: "old" }, { oldSourceSha256: "reviewed" }),
    /original PDF changed/,
  );
});
