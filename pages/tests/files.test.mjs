import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixture.mjs";

const { Pages, blank, decode, PenColor } = await fixture(`
  export { Pages } from "./pages/files";
  export { blank, decode } from "./pages/ink";
  export { PenColor } from "@weft/rm-format";
`);

function fixtureVault() {
  const data = new Map();
  const files = new Map();
  const adapter = {
    async exists() { return true; },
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
  let author;
  const app = {
    vault,
    fileManager: { async getAvailablePathForAttachment(name) { return "Attachments/" + name; } },
    loadLocalStorage() { return author; },
    saveLocalStorage(_, value) { author = value; },
  };
  const pages = () => new Pages(app, ".config/plugins/weft-pages/recovery", () => {});
  return { app, files, data, adapter, pages };
}

const stroke = s => s.stroke(s.page, [{ x: -50, y: 20, pressure: 0.45 }], PenColor.BLACK);

test("renames retain one session, and deleting and reusing the same path cannot redirect a write", async () => {
  const { pages, files } = fixtureVault();
  const p = pages();
  assert.equal(p.author, pages().author);
  const file = await p.create("Draft", blank(p.author));
  const session = p.get(file);
  await session.refresh();
  files.delete(file.path);
  file.path = "Archive/Renamed.rm";
  files.set(file.path, file);
  assert.equal(p.get(file), session);
  stroke(session);
  await session.settled;
  assert.equal(decode(new Uint8Array(file.bytes)).lines.length, 1);
  const occupant = { ...file };
  stroke(session);
  files.set(file.path, occupant);
  await session.settled;
  assert.equal(session.state, "failed");
  assert.notEqual(p.get(occupant), session);
  assert.equal(decode(new Uint8Array(occupant.bytes)).lines.length, 1);
  const cold = pages();
  const [path] = await cold.recovery();
  assert.ok(path);
  const copy = await cold.recover(path);
  assert.equal(decode(new Uint8Array(copy.bytes)).lines.length, 2);
  assert.equal(occupant.bytes, file.bytes);
  assert.deepEqual(await cold.recovery(), []);
});

test("no recovery directory or corrupt/foreign entries never authorize restoring over an attachment", async () => {
  const { pages, data, adapter } = fixtureVault();
  const p = pages();
  assert.deepEqual(await p.recovery(), []);
  const file = await p.create("Example", blank(p.author));
  const original = file.bytes;
  const session = p.get(file);
  await session.refresh();
  adapter.writeBinary = async path => { data.set(path, new ArrayBuffer(4)); };
  stroke(session);
  await session.settled;
  assert.equal(session.state, "failed");
  assert.equal(file.bytes, original);
  const [path] = await p.recovery();
  await assert.rejects(p.recover(path));
  await assert.rejects(p.recover(file.path));
  await assert.rejects(p.recover(".config/plugins/weft-pages/recovery/../" + file.path));
  assert.equal(file.bytes, original);
  assert.equal(data.size, 1);
});

test("closing evicts clean sessions after pending work, without dropping drafts or a reattached view", async () => {
  const { app, pages, adapter } = fixtureVault();
  const p = pages();
  const file = await p.create("Note", blank(p.author));
  const session = p.get(file);
  const off = session.watch(() => {});
  await session.settled;
  const writing = Promise.withResolvers(), release = Promise.withResolvers();
  app.vault.modifyBinary = async (file, bytes) => {
    writing.resolve();
    await release.promise;
    file.bytes = bytes;
  };
  stroke(session);
  await writing.promise;
  off();
  const stop = p.get(file).watch(() => {});
  release.resolve();
  await session.settled;
  assert.equal(p.get(file), session);
  stop();
  await session.settled;
  let reads = 0;
  app.vault.readBinary = async file => { reads++; return file.bytes.slice(0); };
  p.changed(file);
  await session.settled;
  assert.equal(reads, 0);
  const next = p.get(file);
  assert.notEqual(next, session);
  const close = next.watch(() => {});
  await next.settled;
  assert.equal(next.page.lines.length, 1);
  assert.equal(next.canUndo, false);
  adapter.writeBinary = async () => { throw Error("full"); };
  stroke(next);
  close();
  await next.settled;
  assert.equal(next.state, "failed");
  assert.equal(p.get(file), next);
  assert.equal(next.page.lines.length, 2);
});
