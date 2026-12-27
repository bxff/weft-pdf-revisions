import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixture.mjs";

const { RmDocument, createRootText, PenColor, Session, blank, decode, draw, maxBytes, maxSamples } =
  await fixture(`
    export { RmDocument, createRootText, PenColor } from "@weft/rm-format";
    export * from "./pages/ink";
    export * from "./pages/session";
  `);

const author = crypto.randomUUID();
const samples = [{ x: -123, y: 182, pressure: 0.3 }, { x: 80, y: 198, pressure: 0.7 }];
const original = () => draw(decode(blank(author)), samples, PenColor.BLACK, author).next.bytes;

function setup(initial = original()) {
  const io = {
    file: initial, snapshots: new Set(), copies: [], writes: 0,
    async read() { return this.file.slice(); },
    async write(bytes) { this.file = bytes.slice(); this.writes++; },
    async stage(bytes) {
      const entry = bytes.slice();
      this.snapshots.add(entry);
      return async () => { this.snapshots.delete(entry); };
    },
    async copy(bytes) { this.copies.push(bytes.slice()); },
  };
  const session = new Session(io, crypto.randomUUID());
  const stroke = () => session.stroke(session.page, samples, PenColor.BLUE);
  return { io, session, stroke };
}

test("a pre-plugin file opens byte-for-byte, broadcasts new strokes and undoes only local additions", async () => {
  const initial = original();
  const { session, io, stroke } = setup(initial);
  const a = [], b = [];
  const off = session.watch(() => a.push(session.page?.lines.length));
  session.watch(() => b.push(session.page?.lines.length));
  await session.settled;
  assert.equal(io.writes, 0);
  assert.deepEqual(session.page.bytes, initial);
  assert.equal(session.canUndo, false);
  const old = session.page;
  assert.equal(stroke(), true);
  assert.equal(a.at(-1), 2);
  assert.equal(b.at(-1), 2);
  assert.equal(session.stroke(old, samples, PenColor.RED), false);
  await session.settled;
  assert.equal(session.state, "saved");
  assert.equal(io.snapshots.size, 0);
  const reopened = decode(io.file);
  assert.deepEqual(reopened.lines[0], old.lines[0]);
  assert.equal(reopened.lines[1].color, PenColor.BLUE);
  assert.deepEqual(reopened.lines[1].points.map(p => p.pressure), [77, 179]);
  assert.equal(reopened.doc.authorTable().size, 2);
  off();
  session.undo();
  await session.settled;
  assert.deepEqual(decode(io.file).lines, old.lines);
  assert.equal(session.canUndo, false);
  assert.equal(a.at(-1), 2);
  assert.equal(b.at(-1), 1);
});

test("old, partial, unrenderable and oversized files are never rewritten", async () => {
  const old = original();
  const text = RmDocument.empty(author);
  createRootText(text);
  const legacy = new TextEncoder().encode("reMarkable .lines file, version=5          ");
  for (const bytes of [new Uint8Array(), legacy, old.slice(0, -1), text.serialize(), new Uint8Array(maxBytes + 1)]) {
    const { session, io, stroke } = setup(bytes);
    await session.refresh();
    assert.equal(session.state, "unsupported");
    assert.equal(stroke(), false);
    assert.equal(io.writes, 0);
    assert.equal(io.file, bytes);
  }
  const page = decode(old);
  for (const points of [[], Array(maxSamples + 1).fill(samples[0]), ...[
    { x: NaN }, { y: 5000 }, { pressure: -1 }, { pressure: Infinity },
  ].map(props => [{ ...samples[0], ...props }])]) {
    assert.throws(() => draw(page, points, PenColor.BLACK, author));
  }
  assert.deepEqual(page.doc.serialize(), old);
});

test("in-flight strokes serialize, including delayed modify notifications", async () => {
  const { io, session, stroke } = setup(blank(author));
  await session.refresh();
  const writing = Promise.withResolvers();
  const release = Promise.withResolvers();
  let active = 0;
  io.write = async bytes => {
    assert.equal(++active, 1);
    assert.equal(io.snapshots.size, 1);
    writing.resolve();
    await release.promise;
    io.file = bytes;
    void session.refresh();
    active--;
  };
  stroke();
  await writing.promise;
  stroke();
  stroke();
  release.resolve();
  await session.settled;
  await session.settled;
  assert.equal(decode(io.file).lines.length, 3);
  assert.equal(session.state, "saved");
  assert.equal(io.snapshots.size, 0);
});

test("a clean external change reloads and a dirty conflict keeps both versions", async () => {
  const { io, session, stroke } = setup();
  await session.refresh();
  io.file = blank(author);
  await session.refresh();
  assert.equal(session.page.lines.length, 0);
  const external = original();
  io.file = external;
  stroke();
  await session.settled;
  assert.equal(session.state, "conflict");
  assert.equal(io.writes, 0);
  assert.equal(io.snapshots.size, 1);
  assert.equal(stroke(), false);
  assert.equal(io.file, external);
  await session.saveCopy();
  await session.settled;
  assert.equal(decode(io.copies[0]).lines[0].color, PenColor.BLUE);
  assert.equal(session.page.lines[0].color, PenColor.BLACK);
  assert.equal(io.snapshots.size, 0);
});

test("interrupted writes, missing files and corrupt readback retain recoverable ink", async () => {
  for (const fault of ["missing", "write", "partial", "lost acknowledgement"]) {
    const { io, session, stroke } = setup();
    await session.refresh();
    const read = io.read;
    if (fault === "missing") io.read = async () => { throw Error("removed"); };
    io.write = async b => {
      if (fault === "partial") { io.file = b.slice(0, -2); return; }
      if (fault === "lost acknowledgement") io.file = b;
      throw Error("interrupted");
    };
    stroke();
    await session.settled;
    assert.equal(session.state, "failed");
    assert.equal(decode([...io.snapshots][0]).lines.length, 2);
    io.read = read;
    if (fault === "lost acknowledgement") {
      await session.retry();
      assert.equal(session.state, "saved");
      assert.equal(io.snapshots.size, 0);
      continue;
    }
    const before = io.file;
    await session.saveCopy();
    await session.settled;
    assert.equal(decode(io.copies[0]).lines.length, 2);
    assert.equal(io.file, before);
  }
});

test("failed staging never writes the original and a failed copy remains available", async () => {
  const { io, session, stroke } = setup();
  await session.refresh();
  const stage = io.stage;
  io.stage = io.copy = async () => { throw Error("full"); };
  stroke();
  await session.settled;
  assert.equal(session.state, "failed");
  assert.equal(io.writes, 0);
  await session.saveCopy();
  assert.equal(session.state, "failed");
  assert.equal(session.page.lines.length, 2);
  io.stage = stage;
  await session.retry();
  assert.equal(io.writes, 1);
  assert.equal(decode(io.file).lines.length, 2);
});

test("a newer draft survives failure of the preceding save", async () => {
  const { io, session, stroke } = setup();
  await session.refresh();
  const waiting = Promise.withResolvers();
  const started = Promise.withResolvers();
  io.write = async () => { started.resolve(); await waiting.promise; throw Error("interrupted"); };
  stroke();
  await started.promise;
  stroke();
  waiting.resolve();
  await session.settled;
  assert.equal(session.state, "failed");
  assert.equal(io.snapshots.size, 1);
  assert.equal(decode([...io.snapshots][0]).lines.length, 3);
});

test("a failed refresh cannot cancel the pending recovery snapshot for a new stroke", async () => {
  const { io, session, stroke } = setup();
  await session.refresh();
  const original = io.file;
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  io.read = async () => { started.resolve(); return pending.promise; };
  void session.refresh();
  await started.promise;
  assert.equal(stroke(), true);
  pending.reject(Error("file deleted"));
  await session.settled;
  assert.equal(session.state, "failed");
  assert.equal(io.file, original);
  assert.equal(io.writes, 0);
  assert.equal(io.snapshots.size, 1);
  assert.equal(decode([...io.snapshots][0]).lines.length, 2);
});

test("future fields, scene text, duplicate scene settings and unknown pen styles stay read-only", async () => {
  for (const change of [
    (_, b) => { b.line.tool = 10; },
    (_, b) => { b.line.tool = 20; },
    (_, b) => { b.line.color = 88; },
    (_, b) => { b.version.current = 99; },
    (_, b) => { b.extraValueData = Uint8Array.of(255); },
    (_, b) => { b.type = "sceneTombstoneItem"; b.__wireType = 6; delete b.line; },
    (doc, b) => {
      const scene = {
        type: "sceneInfo", version: { min: 0, current: 1 }, extraData: new Uint8Array(),
        currentLayer: { timestamp: b.itemId, value: b.parentId }, backgroundVisible: null,
        rootDocumentVisible: null, paperSize: [1404, 1872],
      };
      doc.blocks.push(scene, { ...scene, paperSize: [1872, 1404] });
    },
  ]) {
    const doc = RmDocument.parse(original());
    change(doc, doc.blocks.find(b => b.type === "sceneLineItem"));
    const bytes = doc.serialize();
    assert.deepEqual(RmDocument.parse(bytes).serialize(), bytes);
    const { session, stroke, io } = setup(bytes);
    await session.refresh();
    assert.equal(session.state, "unsupported", change.toString());
    assert.equal(stroke(), false);
    assert.equal(io.writes, 0);
  }
});
