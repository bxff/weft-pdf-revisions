import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "./fixture.mjs";

const { PageWriter, Changed } = await fixture('export * from "./pages/writer"; export { Changed } from "./pages/remote";');
const config = { origin: "https://relay.example", secret: "test-key" };
const doc = crypto.randomUUID();
const scope = "a".repeat(32);
const bytes = new Uint8Array([1, 2, 3]);
const send = (writer, request, key = "value", selected = config) =>
  writer.use(selected, key, doc, () => {}, request);

test("reuse a successful writer across documents, discard bodies, always read independently", async () => {
  const writer = new PageWriter();
  const one = await send(writer, async store => {
    await store.set("page", bytes);
    await store.set("v3/native/" + scope, bytes);
    await store.set("v3/" + scope + "/writer", bytes);
    return store;
  });
  assert.equal(await one.get("page"), null);
  assert.deepEqual(await one.get("v3/native/" + scope), bytes);
  assert.deepEqual(await one.get("v3/" + scope + "/writer"), bytes);
  const read = await writer.use(config, "value", undefined, () => {}, async store => store);
  assert.equal(read, undefined);
  assert.equal(await send(writer, async store => store), one);
  assert.equal(await writer.use(config, "value", crypto.randomUUID(), () => {}, async store => store), one);
  writer.clear();
  assert.notEqual(await send(writer, async store => store), one);
});

test("key changes, a closed command or a failed send cannot transfer an old writer", async () => {
  for (const [key, selected] of [
    ["other", config], ["value", { ...config, origin: "https://other.example" }],
    ["value", { ...config, secret: "another-key" }],
  ]) {
    const writer = new PageWriter();
    const first = await send(writer, async store => store);
    await writer.use(selected, key, undefined, () => {}, async store => assert.equal(store, undefined));
    const next = await send(writer, async store => store);
    assert.notEqual(first, next);
    await assert.rejects(send(writer, async store => {
      assert.equal(store, next);
      throw Error("Dropped reply");
    }), /Dropped reply/);
    assert.notEqual(await send(writer, async store => store), next);
  }
  const writer = new PageWriter();
  let live = true;
  const request = writer.use(config, "value", doc, () => {
    if (!live) throw Error("Closed");
  }, async () => assert.fail("stale authorization reached SDK"));
  live = false;
  await assert.rejects(request, /Closed/);
});

test("ambiguous, pending or unreadable outboxes never carry over to the next send", async () => {
  for (const marker of ["f".repeat(128), ["f".repeat(128), "d".repeat(64)], null]) {
    const writer = new PageWriter();
    const prior = await send(writer, async store => {
      await store.set("v3/send/" + scope + "/packet", new TextEncoder().encode(JSON.stringify(marker)));
      return store;
    });
    const next = await send(writer, async store => store);
    assert.notEqual(next, prior);
    assert.deepEqual(await next.keys(""), []);
  }
});

test("an old send cannot overlap the same writer or clear a replacement connection", async () => {
  const writer = new PageWriter();
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const pending = send(writer, async store => {
    started.resolve(store);
    await finish.promise;
    throw Error("Previous request interrupted");
  });
  const previous = await started.promise;
  await assert.rejects(send(writer, async () => assert.fail("writer reused concurrently")), /still completing/);
  writer.clear();
  const replacement = await send(writer, async store => store, "replacement");
  assert.notEqual(replacement, previous);
  finish.resolve();
  await assert.rejects(pending, /interrupted/);
  assert.equal(await send(writer, async store => store, "replacement"), replacement);
});

test("an observed connection mismatch retires a prior writer even if the setting changes back", async () => {
  for (const changed of ["key", "name", "origin", "unreadable"]) {
    const writer = new PageWriter();
    const prior = await send(writer, async store => store);
    let valid = true;
    const app = {
      loadLocalStorage: () => valid ? config : {
        origin: changed === "origin" ? "https://elsewhere.example" : config.origin,
        secret: changed === "name" ? "other" : config.secret,
      },
      secretStorage: { getSecret: () => {
        if (!valid && changed === "unreadable") throw Error("Storage unavailable");
        return !valid && changed === "key" ? "changed" : "value";
      } },
    };
    const signal = new AbortController().signal;
    const check = () => writer.checkConnection(app, signal, config, "value");
    await assert.rejects(writer.use(config, "value", undefined, check, async store => {
      assert.equal(store, undefined);
      valid = false;
      check();
    }), Changed);
    valid = true;
    check();
    const next = await send(writer, async store => store);
    assert.notEqual(next, prior);
    assert.throws(() => writer.checkConnection(app, AbortSignal.abort(), config, "obsolete"),
      { name: "AbortError" });
    assert.equal(await send(writer, async store => store), next);
  }
});
