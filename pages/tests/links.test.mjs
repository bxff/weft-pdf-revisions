import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "./fixture.mjs";

const { blank, decode, draw, undo, Links, connection, preferences, compare, fingerprint, matchingInk,
  notebooks, inspect, pageList, Changed, Session } = await fixture(`
    export * from "./pages/ink";
    export * from "./pages/session";
    export * from "./pages/comparison";
    export * from "./pages/links";
    export * from "./pages/remote";
  `);

const author = crypto.randomUUID();
const source = {
  origin: "https://relay.example", library: "a".repeat(32),
  document: crypto.randomUUID(), page: crypto.randomUUID(),
};
const add = (page, owner = author, offset = 0) => draw(page, [
  { x: 352, y: 573 + offset, pressure: 0.3 }, { x: 30, y: 660 + offset, pressure: 0.5 },
], 6, owner);
const base = add(decode(blank(crypto.randomUUID())), crypto.randomUUID()).next;
const link = { ...source, base: await fingerprint(base.bytes) };
const path = "Folder/Local page.rm";

test("only a complete supported link can reconnect after a restart", () => {
  let data;
  const app = { loadLocalStorage: () => data, saveLocalStorage: (_, value) => { data = structuredClone(value); } };
  for (data of [undefined, {}, { version: 1 }, { version: 2, entries: [[path, link]] },
    { version: 1, entries: [[path, link], [path, link]] },
    { version: 1, entries: [[path, link], ["Twice.rm", { ...link, base: "0".repeat(64) }]] },
    ...[{ ...source }, { ...link, page: 0 }, { ...link, origin: "http://relay.example" },
      { ...link, key: "unexpected" }, { ...link, base: "old" }].map(row => ({ version: 1, entries: [[path, row]] }))]) {
    assert.equal(new Links(app).get(path), undefined);
  }
  const state = new Links(app);
  state.set(path, link);
  assert.deepEqual(new Links(app).get(path), link);
  state.move("Folder", "Shelves/Archive");
  state.move("Shelves/Archive/Local page.rm", "Shelves/B.rm");
  const fresh = new Links(app);
  assert.equal(fresh.get(path), undefined);
  assert.deepEqual(fresh.get("Shelves/B.rm"), link);
  fresh.move("Shelves");
  assert.equal(new Links(app).get("Shelves/B.rm"), undefined);
  assert.equal(connection({ origin: "http://bad.example", secret: "untrusted" }).secret, "");
  assert.equal(connection({ secret: "old" }).secret, "");
  assert.deepEqual(connection({ origin: source.origin, secret: "selected", key: "ignored" }),
    { origin: source.origin, secret: "selected" });
});

test("only additions from this device that completely reproduce the local file can be sent", async () => {
  const local = add(base);
  const second = add(local.next, author, 33);
  const third = add(second.next, author, 66);
  const page = undo(third.next, second.itemId);
  const plan = await compare(link.base, page, base, author);
  assert.equal(plan.kind, "send");
  assert.deepEqual(plan.strokes, [page.lines[1], page.lines[2]]);
  assert.equal((await compare(link.base, undo(local.next, local.itemId), base, author)).kind, "receive");
  assert.equal((await compare(link.base, base, local.next, author)).kind, "receive");
  assert.equal((await compare(link.base, page, page, author)).kind, "equal");
  assert.equal((await compare(link.base, page, base, crypto.randomUUID())).kind, "conflict");
  const changed = add(base, crypto.randomUUID(), 53).next;
  assert.equal((await compare(link.base, local.next, changed, author)).kind, "conflict");
  for (const mutate of [
    doc => { doc.blocks.find(b => b.line).line.color = 7; },
    doc => { doc.blocks.at(-1).line.points[0].width++; },
    doc => { doc.blocks.at(-1).line.points[0].speed = 65535; },
    doc => { doc.blocks.at(-1).line.points[1].speed++; },
    doc => { doc.blocks.at(-1).line.points[0].direction++; },
    doc => { doc.blocks.find(b => b.type === "treeNode").label.value = "Changed"; },
    doc => { doc.tombstone(doc.blocks.find(b => b.line).itemId); },
    doc => { doc.createLayer("Extra", { authorUuid: author }); },
  ]) {
    const d = decode(local.next.bytes).doc;
    mutate(d);
    const other = decode(d.serialize());
    assert.equal((await compare(link.base, other, base, author)).kind, "conflict", mutate.toString());
  }
  const stroke = [local.next.lines.at(-1)];
  assert.ok(matchingInk(base, stroke, add(base, crypto.randomUUID()).next));
  assert.ok(!matchingInk(base, stroke, changed));
  const doc = decode(base.bytes).doc;
  doc.reserveThrough(1700);
  doc.appendLines(plan.strokes, { authorUuid: crypto.randomUUID() });
  assert.ok(matchingInk(base, plan.strokes, decode(doc.serialize())));
  doc.blocks.find(b => b.type === "treeNode").label.value = "Unexpected";
  assert.ok(!matchingInk(base, plan.strokes, decode(doc.serialize())));
});

function remote() {
  const folder = crypto.randomUUID(), decoy = crypto.randomUUID();
  const rows = [
    { kind: "folder", document: folder, metadata: { visibleName: "Inbox" } },
    { kind: "pdf", document: crypto.randomUUID(), metadata: { visibleName: "Field book" } },
    { kind: "notebook", document: source.document, metadata: { visibleName: "Field book", parent: folder } },
    { kind: "notebook", document: decoy, metadata: { visibleName: "Field book", parent: folder } },
  ];
  const state = { ink: base, tip: "v1", updates: 0, closed: 0, lost: false, ids: [source.page] };
  const book = {
    pages: async () => state.ids,
    pageNames: async () => ({}),
    read: async (_, key) => key === source.page + "/ink" ? state.ink.bytes : undefined,
    close() { state.closed++; },
    async updateInk(tip, id, ops) {
      assert.equal(tip, state.tip);
      assert.equal(id, source.page);
      assert.equal(ops.length, 1);
      assert.equal(ops[0].type, "paste-ink");
      state.updates++;
      const doc = state.ink.doc.forkForInkEdits();
      doc.appendLine(ops[0].source, { authorUuid: crypto.randomUUID() });
      state.ink = decode(doc.serialize());
      state.tip = "v2";
      if (state.lost) throw Error("Response lost");
      return { revision: state.tip };
    },
  };
  const library = {
    id: source.library, list: () => rows, async refresh() {},
    async open(id) { assert.equal(id, source.document); return { book, tip: state.tip }; },
  };
  return { state, rows, library, book };
}

const signal = new AbortController().signal;

test("fresh title and page order come from IDs, stale reviews and credentials cannot redirect sends", async () => {
  const { library, rows, state } = remote();
  const choices = notebooks(library);
  assert.equal(choices.length, 2);
  assert.notEqual(choices[0].label, choices[1].label);
  const first = await inspect(library, source, signal);
  rows[0].metadata.visibleName = "Archive";
  rows[2].metadata.visibleName = "Journal";
  state.ids.unshift(crypto.randomUUID());
  const current = notebooks(library).find(row => row.document === source.document);
  assert.equal((await pageList(library, source, signal, current))[1].page, source.page);
  const expected = await inspect(library, source, signal);
  assert.equal(expected.label, "Archive / Journal / Page 2");
  const local = add(base).next;
  const review = { expected: first, plan: await compare(link.base, local, base, author), current() {} };
  await assert.rejects(inspect(library, source, signal, review), Changed);
  review.expected = expected;
  await assert.rejects(inspect(library, source, signal, {
    ...review, current() { throw new Changed(); },
  }), Changed);
  state.tip = "advanced";
  await assert.rejects(inspect(library, source, signal, review), Changed);
  await assert.rejects(inspect(library, { ...source, library: "b".repeat(32) }, signal), Changed);
  await assert.rejects(inspect(library, { ...source, page: crypto.randomUUID() }, signal), Changed);
  rows[2].availability = "tablet";
  await assert.rejects(inspect(library, source, signal), Changed);
  assert.equal(state.updates, 0);
  assert.equal(state.closed, 7);
});

test("an acknowledgement lost after commit cannot silently append the same ink a second time", async () => {
  const { library, state } = remote();
  const local = add(base).next;
  const expected = await inspect(library, source, signal);
  const review = { expected, plan: await compare(link.base, local, base, author), current() {} };
  state.lost = true;
  await assert.rejects(inspect(library, source, signal, review), /Response lost/);
  assert.equal(state.updates, 1);
  await assert.rejects(inspect(library, source, signal, review), Changed);
  const next = await inspect(library, source, signal);
  assert.equal((await compare(link.base, local, next.ink, author)).kind, "conflict");
  assert.equal(next.ink.lines.length, 2);
  assert.equal(state.updates, 1);
});

test("verified remote updates go through local recovery and never displace a newer stroke", async () => {
  const { library, state } = remote();
  const local = add(base).next;
  const expected = await inspect(library, source, signal);
  const plan = await compare(link.base, local, base, author);
  const result = await inspect(library, source, signal, { expected, plan, current() {} });
  assert.ok(matchingInk(base, plan.strokes, result.ink));
  assert.equal(state.updates, 1);
  let disk = local.bytes, snapshots = 0;
  const session = new Session({
    read: async () => disk,
    write: async bytes => { assert.equal(snapshots, 1); disk = bytes; },
    stage: async () => { snapshots++; return async () => { snapshots--; }; },
  }, author);
  await session.refresh();
  await session.accept(session.page, result.ink);
  assert.deepEqual(disk, result.ink.bytes);
  assert.equal(snapshots, 0);
  assert.equal(session.canUndo, false);
  const before = session.page;
  session.stroke(before, [{ x: 50, y: 10, pressure: 0.5 }], 0);
  await session.settled;
  await assert.rejects(session.accept(before, base), /changed/);
  assert.equal(decode(disk).lines.length, 3);
});

test("one remote identity has one active attachment, including across Keep both and restart", () => {
  const records = new Map();
  const app = { loadLocalStorage: key => records.get(key),
    saveLocalStorage: (key, data) => records.set(key, structuredClone(data)) };
  const selected = { origin: source.origin, secret: "key-name" };
  assert.deepEqual(preferences(app, selected), selected);
  const links = new Links(app);
  links.set(path, link);
  assert.equal(links.pathOf(source), path);
  assert.throws(() => links.set("Other.rm", { ...link, base: "a".repeat(64) }), /already linked/);
  assert.throws(() => links.set(path, { ...link, page: crypto.randomUUID() }), /already linked/);
  assert.throws(() => links.set("Other.rm", link, "Wrong.rm"), /already linked/);
  links.set("Other.rm", link, path);
  const after = new Links(app);
  assert.equal(after.get(path), undefined);
  assert.equal(after.pathOf(source), "Other.rm");
  assert.deepEqual(preferences(app), selected);
});

test("initial import pins the chosen path, notebook head, name, page ID and order", async () => {
  for (const change of ["folder", "name", "revision", "reorder", "title", "different page"]) {
    const { library, book, rows, state } = remote();
    const selected = notebooks(library).find(row => row.document === source.document);
    const [selection] = await pageList(library, source, signal, selected);
    assert.equal((await inspect(library, source, signal, { selection })).tip, "v1");
    const other = crypto.randomUUID();
    let target = source;
    if (change === "folder") {
      rows.push({ ...rows[0], document: other });
      rows[2].metadata.parent = other;
      await assert.rejects(pageList(library, target, signal, selected), Changed);
    }
    if (change === "name") rows[2].metadata.visibleName = "Changed";
    if (change === "revision") state.tip = "newer";
    if (change === "reorder") state.ids.unshift(other);
    if (change === "title") book.pageNames = async () => ({ [source.page]: "Changed" });
    if (change === "different page") {
      state.ids = [other];
      target = { ...source, page: other };
      book.read = async (_, name) => name.endsWith("/ink") ? base.bytes : undefined;
    }
    await assert.rejects(inspect(library, target, signal, { selection }), Changed, change);
    assert.equal(state.updates, 0);
  }
});

test("a changed or unavailable destination during native reads invalidates a pending send", async () => {
  for (const stage of ["same label", "ancestor", "open", "read", "refresh", "cycle", "orphan"]) {
    const { library, book, rows, state } = remote();
    const parent = crypto.randomUUID(), other = crypto.randomUUID();
    rows.push({ kind: "folder", document: parent, metadata: { visibleName: "Books" } });
    rows[0].metadata.parent = parent;
    const expected = await inspect(library, source, signal);
    const review = { expected, plan: await compare(link.base, add(base).next, base, author), current() {} };
    const hide = () => { library.list = () => []; };
    if (stage === "same label") {
      rows.push({ ...rows[0], document: other });
      rows[2].metadata.parent = other;
      assert.equal((await inspect(library, source, signal)).label, expected.label);
    }
    if (stage === "ancestor") {
      rows.push({ ...rows[4], document: other });
      rows[0].metadata.parent = other;
      assert.equal((await inspect(library, source, signal)).label, expected.label);
    }
    if (stage === "open") {
      const open = library.open;
      library.open = async (...args) => { hide(); return open(...args); };
    }
    if (stage === "read") {
      const read = book.read;
      book.read = async (...args) => { rows[2].availability = "tablet"; return read(...args); };
    }
    if (stage === "refresh") {
      let refreshes = 0;
      library.refresh = async () => { if (++refreshes === 2) hide(); };
    }
    if (stage === "cycle") rows[0].metadata.parent = rows[0].document;
    if (stage === "orphan") rows[0].metadata.parent = other;
    await assert.rejects(inspect(library, source, signal, review), Changed, stage);
    assert.equal(state.updates, 0);
  }
});

test("a non-integral pen path remains exactly reproducible across a file round trip", async () => {
  const samples = Array.from({ length: 1024 }, (_, i) => ({
    x: 581.374 + i / 55.177, y: 555.13 + Math.sin(i / 33.7), pressure: (i % 100) / 100,
  }));
  const local = draw(base, samples, 0, author).next;
  assert.equal((await compare(link.base, decode(local.bytes), base, author)).kind, "send");
});

test("commit replay accepts renumbered author slots only when every UUID and native reference agrees", async () => {
  // Reproduce a real two-stroke V3 commit. A newly allocated writer takes
  // slot one and every older author, including the migration stamp, shifts up.
  const local = add(add(base).next, author, 20).next;
  const { strokes } = await compare(link.base, local, base, author);
  const copy = decode(base.bytes).doc;
  const writer = crypto.randomUUID();
  copy.appendLines(strokes, { authorUuid: writer });
  const table = copy.blocks.find(b => b.type === "authorIds");
  assert.equal(table.authors.get(3), writer);
  table.authors = new Map([[1, writer], [2, table.authors.get(1)], [3, table.authors.get(2)]]);
  function rotate(value) {
    if (!value || typeof value !== "object") return;
    if ("part1" in value) {
      if (value.part1) value.part1 = value.part1 % 3 + 1;
      return;
    }
    for (const field of Object.values(value)) rotate(field);
  }
  // Parse before rotating so shared timestamp objects are independent.
  const shifted = decode(copy.serialize()).doc;
  rotate(shifted.blocks);
  const result = decode(shifted.serialize());
  const prior = base.bytes.slice(), saved = result.bytes.slice();
  assert.ok(matchingInk(base, strokes, result));
  for (const mutate of [
    doc => { doc.blocks.find(b => b.type === "migrationInfo").migrationId.part1 = 1; },
    doc => { doc.blocks.find(b => b.line).line.timestamp.part1 = 1; },
    doc => { doc.blocks.find(b => b.line).itemId.part2++; },
    doc => { doc.blocks.find(b => b.type === "treeNode").label.value = "Different"; },
    doc => { doc.blocks.find(b => b.type === "authorIds").authors.set(2, writer); },
    doc => { doc.blocks.find(b => b.type === "authorIds").authors.set(2, crypto.randomUUID()); },
  ]) {
    const doc = decode(saved).doc;
    mutate(doc);
    assert.ok(!matchingInk(base, strokes, decode(doc.serialize())), mutate.toString());
  }
  assert.deepEqual(base.doc.serialize(), prior);
  assert.deepEqual(result.doc.serialize(), saved);
});
