import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "./fixture.mjs";

const { Pages, RmDocument, applyOps, blank, compare, confirmed, decode, edited, equalPage, pageFingerprint,
  polylineToPoints, createRootText } = await fixture('' +
  'export * from "./pages/files"; export * from "./pages/ink"; export * from "./pages/canvas";' +
  'export * from "./pages/comparison"; export { RmDocument, createRootText } from "@weft/rm-format";' +
  'export { applyOps } from "./.weft/packages/sync-engine/src/apply-ops";' +
  'export { polylineToPoints } from "@weft/rm-ink/pure";');

const author = crypto.randomUUID();
const empty = () => decode(blank(crypto.randomUUID()));
function stroke(x = 25, id = crypto.randomUUID()) {
  return {
    type: "upsert-shape",
    shape: {
      shapeId: "shape:" + id, kind: "draw-native", props: {}, x, y: 0, rotation: 0,
      version: { ts: x * 100, actor: author }, renderRevision: String(x),
    },
    parts: [{ partKey: "stroke:0", strokes: [{
      points: polylineToPoints([{ x, y: 20 }, { x, y: 100 }], { width: 40 }), color: "black",
    }] }],
  };
}

function append(page, ops, authorUuid = author, clockFloor) {
  const doc = RmDocument.parse(page.bytes);
  const overlay = structuredClone(page.canvas?.overlay ?? { shapes: [] });
  applyOps(doc, overlay, structuredClone(ops), { authorUuid, clockFloor });
  return edited(page, doc.serialize(), overlay, ops.every(op => op.type === "upsert-shape") ? ops : undefined);
}

test("real editor additions must reproduce the native file and editable overlay, including on confirmation", async () => {
  const base = empty(), id = await pageFingerprint(base);
  const a = stroke(20, "second"), b = stroke(30, "first");
  const local = append(append(base, [a]), [b]);
  const send = await compare(id, local, base, author);
  assert.equal(send.kind, "send");
  assert.deepEqual(send.shapes, [a, b]);
  const confirmedPage = append(base, send.shapes, crypto.randomUUID(), 1600);
  assert.equal(confirmed(base, send, confirmedPage), false);
  confirmedPage.canvas.overlay.shapes.reverse(); // SDK BTreeMap projection, opposite of drawing order.
  assert.equal(confirmed(base, send, confirmedPage), true);
  const encoded = JSON.parse(JSON.stringify(confirmedPage.canvas, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).reverse()) : v));
  const reordered = { ...confirmedPage, canvas: encoded };
  assert.equal(confirmed(base, send, reordered), true);
  assert.equal(await pageFingerprint(reordered), await pageFingerprint(confirmedPage));
  reordered.canvas.overlay.shapes.reverse();
  assert.equal(confirmed(base, send, reordered), false);
  reordered.canvas.overlay.shapes.reverse();
  reordered.canvas.overlay.shapes[0].rendered[0].items[0].clock++;
  assert.equal(confirmed(base, send, reordered), false);
  assert.equal(confirmed(base, send, decode(confirmedPage.bytes)), false);
  confirmedPage.canvas.overlay.shapes[0].x++;
  assert.equal(confirmed(base, send, confirmedPage), false);
  assert.equal((await compare(id, local, base, crypto.randomUUID())).kind, "conflict");
  const foreign = append(base, [stroke(100)]);
  assert.equal((await compare(id, local, foreign, author)).kind, "conflict");
  for (const alter of [
    c => { c.overlay.shapes.pop(); },
    c => { c.additions[0].shape.x++; },
    c => { c.additions[0].parts[0].strokes[0].points[1].x += 5; },
    c => { c.additions.push({ type: "remove-ink", items: [] }); },
    c => { c.additions.push(c.additions[0]); },
    c => { c.additions[0].inkTargets = [{}]; },
  ]) {
    const canvas = structuredClone(local.canvas);
    alter(canvas);
    assert.equal((await compare(id, { ...local, canvas }, base, author)).kind, "conflict");
  }
});

test("moves, erases, overlay-only changes and typed text cannot authorize a send or overwrite", async () => {
  const base = append(empty(), [stroke(10, "existing")]);
  delete base.canvas.additions;
  const id = await pageFingerprint(base);
  const moved = append(base, [stroke(20, "existing")]);
  const erased = append(base, [{ type: "remove-shape", shapeId: "shape:existing", version: { ts: 5000, actor: author } }]);
  const metadata = append(base, [{ type: "set-opacity", shapeId: "shape:existing",
    opacity: 0.5, version: { ts: 5000, actor: author } }]);
  assert.deepEqual(metadata.bytes, base.bytes);
  assert.notEqual(await pageFingerprint(metadata), id);
  assert.equal((await compare(id, base, metadata, author)).kind, "receive");
  for (const changed of [moved, erased, metadata]) {
    assert.equal((await compare(id, changed, base, author)).kind, "conflict");
  }
  const text = RmDocument.parse(base.bytes);
  createRootText(text);
  assert.equal((await compare(id, decode(text.serialize(), true), base, author)).kind, "conflict");
});

function fixtureVault() {
  const data = new Map();
  const files = new Map();
  const adapter = {
    async exists(path) { return data.has(path) || !path.endsWith(".json"); },
    async list() { return { files: [...data.keys()] }; },
    async stat(path) { return data.has(path) ? { type: "file", size: data.get(path).byteLength } : null; },
    async readBinary(path) { return data.get(path).slice(0); },
    async writeBinary(path, bytes) { data.set(path, bytes); },
    async remove(path) { data.delete(path); },
  };
  const vault = {
    adapter,
    getFileByPath: path => files.get(path) ?? null,
    async readBinary(file) { return file.bytes.slice(0); },
    async modifyBinary(file, bytes) { file.bytes = bytes; },
    async createBinary(path, bytes) {
      assert.ok(!files.has(path));
      const file = { path, extension: "rm", bytes, stat: { size: bytes.byteLength } };
      files.set(path, file);
      return file;
    },
  };
  const storage = new Map();
  const app = {
    vault,
    fileManager: { async getAvailablePathForAttachment(name) { return "Attachments/" + name; } },
    loadLocalStorage(name) { return structuredClone(storage.get(name)); },
    saveLocalStorage(name, value) { storage.set(name, structuredClone(value)); },
  };
  const pages = () => new Pages(app, ".config/plugins/weft-pages/recovery", () => {});
  return { app, files, data, adapter, pages };
}


test("two cold opens, a folder rename and an identical file keep object data on the right attachment", async () => {
  const { pages, files } = fixtureVault();
  const initial = pages();
  const file = await initial.create("First", empty().bytes);
  const s = initial.get(file);
  await s.refresh();
  const shape = append(s.page, [stroke()], initial.author);
  await s.accept(s.page, shape);
  const other = await initial.create("Other", shape.bytes);
  assert.equal((await pages().canvas.load(other, shape.bytes)).canvas, undefined);

  const cold = pages();
  const original = file.path;
  files.delete(original);
  file.path = "Moved/First.rm";
  files.set(file.path, file);
  cold.canvas.move("Attachments", "Moved");
  const session = pages().get(file);
  await session.refresh();
  assert.ok(equalPage(session.page, shape));
  assert.deepEqual(session.page.canvas.additions, shape.canvas.additions);
  const newVersion = append(session.page, [{ type: "set-opacity", shapeId: shape.canvas.overlay.shapes[0].shapeId,
    opacity: 0.4, version: { ts: 10000, actor: author } }]);
  assert.deepEqual(newVersion.bytes, shape.bytes);
  await session.accept(session.page, newVersion);
  const reopened = pages().get(file);
  await reopened.refresh();
  assert.ok(equalPage(reopened.page, newVersion));
  const moved = pages();
  moved.canvas.move(file.path);
  assert.equal((await pages().canvas.load(file, shape.bytes)).canvas, undefined);
});

test("a failed native write retains the old shape set and recoverable rich edits", async () => {
  const { pages, app } = fixtureVault();
  const p = pages(), first = append(empty(), [stroke()]);
  const file = await p.create("Test", first.bytes, undefined, first.canvas);
  const session = p.get(file);
  await session.refresh();
  const newer = append(session.page, [stroke(40)]);
  app.vault.modifyBinary = async () => { throw Error("Disk full"); };
  await assert.rejects(session.accept(session.page, newer));
  assert.equal(session.state, "failed");
  const cold = pages();
  const old = cold.get(file);
  await old.refresh();
  assert.ok(equalPage(old.page, first));
  const [path] = await cold.recovery();
  const copy = await cold.recover(path);
  const recovered = pages().get(copy);
  await recovered.refresh();
  assert.ok(equalPage(recovered.page, newer));
  assert.equal(recovered.page.canvas.overlay.shapes.length, 2);
  assert.deepEqual(await cold.recovery(), []);
  assert.deepEqual(await p.read(file), first.bytes);
});

test("a corrupt or substituted editor file never authorizes a silent overwrite", async () => {
  const { pages, data } = fixtureVault();
  const p = pages(), first = append(empty(), [stroke()]);
  const file = await p.create("Test", first.bytes, undefined, first.canvas);
  const [path] = data.keys();
  data.set(path, new TextEncoder().encode('{"overlay":{"shapes":[]}}').buffer);
  const fresh = pages().get(file);
  await fresh.refresh();
  assert.equal(fresh.state, "unsupported");
  assert.equal(fresh.page, undefined);
  assert.deepEqual(await p.read(file), first.bytes);
  assert.throws(() => edited(first, first.bytes, { shapes: [null] }));
  assert.throws(() => edited(first, first.bytes, { shapes: [], remote: "not accepted" }));
});

test("a native replacement while preparing an opacity change retains the entire draft", async () => {
  const { pages } = fixtureVault();
  const p = pages(), first = append(empty(), [stroke(20, "one")]);
  const file = await p.create("Opacity", first.bytes, undefined, first.canvas);
  const s = p.get(file);
  await s.refresh();
  const draft = append(s.page, [{ type: "set-opacity", shapeId: "shape:one", opacity: 0.5,
    version: { ts: 20200, actor: author } }]);
  assert.deepEqual(draft.bytes, first.bytes);
  const start = Promise.withResolvers(), release = Promise.withResolvers();
  const prepare = p.canvas.prepare.bind(p.canvas);
  p.canvas.prepare = async (...args) => {
    await prepare(...args);
    start.resolve();
    await release.promise;
  };
  const saving = s.accept(s.page, draft);
  await start.promise;
  const outside = empty();
  file.bytes = outside.bytes.slice().buffer;
  release.resolve();
  await assert.rejects(saving, /interrupted/);
  assert.equal(s.state, "conflict");
  assert.deepEqual(await p.read(file), outside.bytes);
  const cold = pages();
  const paths = await cold.recovery();
  assert.equal(paths.length, 1);
  const copy = await cold.recover(paths[0]);
  assert.ok(equalPage(await cold.canvas.load(copy, await cold.read(copy)), draft));
});
