import { test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { fixture } from "./fixture.mjs";

const { Session, Studio, blank, draw } = await fixture('' +
  'export { Studio } from "./pages/studio"; export { Session } from "./pages/session";' +
  'export { blank, draw } from "./pages/ink";', {
  define: { WEFT_EDITOR_CONFIGURED: "true" },
  plugins: [{
    name: "frame",
    setup(plugin) {
      plugin.onResolve({ filter: /^weft:editor$/ }, () => ({ path: "fake", namespace: "test-frame" }));
      plugin.onLoad({ filter: /.*/, namespace: "test-frame" }, () => ({
        loader: "binary", contents: gzipSync("<html></html>"),
      }));
    },
  }],
});

async function open(t) {
  const author = crypto.randomUUID();
  const io = {
    file: blank(author), writes: 0, fail: false, preserved: [],
    async read() { return this.file.slice(); },
    async write(bytes) {
      if (this.fail) throw Error("Full disk");
      this.writes++;
      this.file = bytes.slice();
    },
    async stage() { return async () => {}; },
    async copy(bytes) { this.copyOf = bytes.slice(); },
  };
  const session = new Session(io, author);
  await session.refresh();
  async function mount(replace) {
    const opened = Promise.withResolvers();
    const attributes = {};
    const frame = {
      opened: 0, isConnected: true, remove() { this.isConnected = false; },
      setAttribute(k, v) { attributes[k] = v; },
      set srcdoc(source) { assert.equal(source, "<html></html>"); this.onload(); },
      contentWindow: { postMessage(payload, origin, [port]) { frame.opened++; opened.resolve({ payload, origin, port }); } },
    };
    const studio = new Studio(frame, session, author, () => studio.update(), async page => io.preserved.push(page), replace);
    const release = session.watch(() => {
      if (studio.copied) studio.close();
      else if (frame.isConnected) studio.update();
    });
    const { payload, origin, port } = await opened.promise;
    t.after(() => { release(); studio.close(); port.close(); });
    assert.equal(attributes.sandbox, "allow-scripts");
    assert.equal(attributes.referrerpolicy, "no-referrer");
    assert.equal(origin, "*"); // The document has an opaque origin.
    assert.deepEqual(Object.keys(payload).sort(), ["author", "page", "type"]);
    assert.deepEqual(Object.keys(payload.page).sort(), ["bytes", "overlay", "revision"]);
    const messages = [];
    port.onmessage = ({ data }) => messages.push(data);
    const send = data => port.postMessage(data);
    send({ type: "ready", revision: payload.page.revision });
    await until(() => studio.settled);
    return { send, messages, studio, frame, revision: payload.page.revision };
  }
  const edit = (view, x) => ({
    type: "save", parent: view.revision, id: crypto.randomUUID(), overlay: { shapes: [] },
    bytes: draw(session.page, [{ x, y: 30, pressure: 0.5 }], 0, author).next.bytes,
  });
  return { io, session, mount, edit };
}

async function until(predicate) {
  for (let i = 0; i < 250; i++) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 4));
  }
  assert.fail("Timed out");
}

test("a private channel acknowledges the writer after verification and refreshes other views", async t => {
  const { mount, edit, io } = await open(t);
  const a = await mount(), b = await mount();
  const change = edit(a, 20), stale = edit(b, 10);
  a.send(change);
  await until(() => a.messages.length && b.messages.length);
  assert.deepEqual(a.messages[0], { type: "result", id: change.id, ok: true });
  assert.equal(b.messages[0].type, "refresh");
  assert.deepEqual(b.messages[0].page.bytes, change.bytes);
  assert.equal(b.studio.settled, false);
  b.send(stale);
  await until(() => io.preserved.length === 1);
  assert.deepEqual(io.preserved[0].bytes, stale.bytes);
  assert.deepEqual(io.file, change.bytes);
  assert.equal(io.writes, 1);
});

test("a staged edit stays pending through a failed disk write and receives a single acknowledgement on retry", async t => {
  const { mount, edit, io, session } = await open(t);
  const a = await mount();
  const change = edit(a, 45);
  io.fail = true;
  a.send(change);
  await until(() => session.state === "failed");
  assert.equal(a.messages.length, 0);
  assert.equal(io.writes, 0);
  assert.equal(a.studio.settled, false);
  io.fail = false;
  await session.retry();
  await until(() => a.messages.length === 1);
  assert.deepEqual(a.messages[0], { type: "result", id: change.id, ok: true });
  assert.deepEqual(io.file, change.bytes);
  assert.equal(io.writes, 1);
});

test("invalid, stale or closed messages cannot address anything outside the assigned page", async t => {
  const { mount, edit, io } = await open(t);
  const a = await mount();
  a.send({ type: "sync", path: "Elsewhere.rm" });
  a.send({ ...edit(a, 1), bytes: new Uint8Array(3) });
  await until(() => a.messages.length === 1);
  assert.equal(a.messages[0].ok, false);
  a.send({ ...edit(a, 30), parent: crypto.randomUUID() });
  await until(() => !a.studio.ready);
  const b = await mount();
  b.studio.close();
  b.send(edit(b, 90));
  await new Promise(resolve => setTimeout(resolve, 18));
  assert.equal(io.writes, 0);
});

test("saving a failed draft from a sibling releases its writer and allows a fresh edit", async t => {
  const { mount, edit, io, session } = await open(t);
  const a = await mount(), b = await mount();
  const initial = io.file, proposed = edit(a, 22);
  io.fail = true;
  a.send(proposed);
  await until(() => session.state === "failed");
  assert.equal(a.frame.isConnected, true);
  const closing = a.studio.finish();
  await until(() => a.messages.some(m => m.type === "drain"));
  await session.saveCopy();
  assert.equal(await closing, true);
  await session.settled;
  assert.equal(a.frame.isConnected, false);
  assert.equal(b.frame.isConnected, true);
  assert.deepEqual(io.copyOf, proposed.bytes);
  assert.deepEqual(io.file, initial);
  await until(() => b.messages.some(m => m.type === "refresh"));
  b.send({ type: "displayed", revision: b.messages.at(-1).page.revision });
  await until(() => b.studio.settled);
  const reopened = await mount();
  const next = edit(reopened, 80);
  io.fail = false;
  reopened.send(next);
  await until(() => reopened.messages.some(m => m.type === "result" && m.ok));
  assert.deepEqual(io.file, next.bytes);
  assert.equal(session.state, "saved");
});

test("moving a saved embed can request a fresh frame but never reuses its channel", async t => {
  const { mount, io } = await open(t);
  let replacements = 0;
  const replace = () => { replacements++; };
  const a = await mount(replace);
  a.frame.onload();
  assert.equal(replacements, 1);
  assert.equal(a.frame.opened, 1);
  assert.equal(a.frame.isConnected, false);
  a.frame.onload();
  assert.equal(replacements, 1);
  assert.equal(io.writes, 0);

  const b = await mount(replace);
  b.send({ type: "busy" });
  await until(() => b.studio.busy);
  b.frame.onload();
  assert.equal(replacements, 1);
  assert.equal(b.frame.opened, 1);
  assert.equal(b.studio.ready, false);
  assert.ok(b.studio.error);
  assert.equal(b.frame.isConnected, false);
  assert.equal(b.studio.canReopen, true);
  b.send({ type: "ready", revision: b.revision });
  b.send({ type: "idle", revision: b.revision });
  const c = await mount();
  assert.equal(c.studio.settled, true);
  assert.equal(b.studio.ready, false);
  assert.equal(b.studio.busy, true);
  assert.equal(io.writes, 0);
});

test("an iframe reload retires the port but leaves an interrupted write recoverable", async t => {
  const { mount, io, session, edit } = await open(t);
  const a = await mount(() => assert.fail("automatic reopening with a pending edit"));
  const change = edit(a, 73);
  io.fail = true;
  a.send(change);
  await until(() => session.state === "failed");
  a.frame.onload();
  assert.equal(a.studio.canReopen, false);
  assert.equal(session.dirty, true);
  io.fail = false;
  await session.retry();
  assert.equal(a.studio.canReopen, true);
  assert.deepEqual(io.file, change.bytes);
  const sibling = await mount();
  const newer = edit(sibling, 81);
  sibling.send(newer);
  await until(() => sibling.messages.length === 1);
  assert.equal(a.studio.canReopen, true);
  const b = await mount();
  assert.equal(b.studio.settled, true);
  assert.deepEqual(io.file, newer.bytes);
  assert.equal(io.writes, 2);
});
