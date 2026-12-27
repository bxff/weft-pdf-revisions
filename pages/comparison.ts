import { PenColor, RmDocument, type Line } from "@weft/rm-format";
import { applyOps } from "../.weft/packages/sync-engine/src/apply-ops";
import type { Addition } from "./canvas";
import { visitBlockIds } from "../.weft/packages/rm-format/src/blocks";
import { decode, fineliner, maxSamples, same, type Ink } from "./ink";

export type Plan =
  | { kind: "equal" } | { kind: "receive" } | { kind: "conflict" }
  | { kind: "send"; strokes: Line[]; shapes?: Addition[] };

export async function fingerprint(bytes: Uint8Array) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes.slice()));
  return Array.from(digest, x => x.toString(16).padStart(2, "0")).join("");
}

// Replay precisely the edits supported by this client. A matching prefix of
// visible strokes alone would miss layer changes, erases and altered metadata.
function additions(remote: Ink, local: Ink, authorUuid: string) {
  if (remote.doc.layers().length !== 1) return;
  const suffix = local.doc.blocks.slice(remote.doc.blocks.length);
  if (!suffix.length || suffix.length > 256) return;
  const doc = remote.doc.forkForInkEdits();
  const strokes: Line[] = [];
  for (const block of suffix) {
    if (block.type !== "sceneLineItem") return;
    // Undo of a local addition reserves an ID but must never erase remote ink.
    if (block.line && (!block.line.points.length || block.line.points.length > maxSamples ||
      ![PenColor.BLACK, PenColor.BLUE].includes(block.line.color))) return;
    const samples = block.line?.points.map(p => ({ x: p.x, y: p.y, pressure: p.pressure / 255 })) ?? [];
    const source = fineliner(samples, block.line?.color ?? PenColor.BLACK);
    const { itemId } = doc.appendLine(source, { authorUuid, parentId: remote.layer });
    if (!block.line) doc.tombstone(itemId);
    else strokes.push(block.line);
  }
  if (same(local.bytes, doc.serialize()) &&
    local.lines.length === remote.lines.length + strokes.length) return strokes;
}

function overlay(page: Ink) {
  return page.canvas?.overlay ?? { shapes: [] };
}

// The pinned SDK's log/shapes.rs projects a BTreeMap keyed by shape ID.
// Only a replay of the committed response predicts this storage order.
// Native paint order, browserIndex and all ordered subparts still must match.
// The Rust overlay keeps props as RawValue because Weft hashes JSON.stringify(props).
function canonicalOverlay(page: Ink, project = false) {
  const data = overlay(page);
  const shapes = data.shapes.map(s => ({ ...s, props: JSON.stringify(s.props) }));
  if (project) shapes.sort((a, b) => a.shapeId < b.shapeId ? -1 : a.shapeId > b.shapeId ? 1 : 0);
  return JSON.stringify({ ...data, shapes }, (_, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
}

export function equalPage(a: Ink, b: Ink) {
  return same(a.bytes, b.bytes) && canonicalOverlay(a) === canonicalOverlay(b);
}

// Preserve the original fingerprint format for ink-only links. A metadata
// change (such as opacity) must also stop a receive from replacing a page.
export async function pageFingerprint(page: Ink) {
  const native = await fingerprint(page.bytes);
  const shapes = overlay(page);
  if (!shapes.shapes.length && !shapes.tombstones) return native;
  return fingerprint(new TextEncoder().encode(native + canonicalOverlay(page)));
}

// A receipt is a hint, never authority to overwrite a remote shape. Rebuild
// the full page, including shape metadata, from strictly new objects.
function replay(base: Ink, shapes: Addition[], authorUuid: string, clockFloor?: number): Ink {
  const doc = RmDocument.parse(base.bytes);
  const data = structuredClone(overlay(base));
  applyOps(doc, data, structuredClone(shapes), { authorUuid, clockFloor });
  return { ...decode(doc.serialize()), canvas: { overlay: data } };
}

function newShapes(base: Ink, local: Ink, author: string): Plan | undefined {
  const shapes = local.canvas?.additions;
  if (!shapes?.length || shapes.length > 256 || base.doc.layers().length !== 1 ||
    base.doc.rootTextBlock || local.doc.rootTextBlock) return;
  const ids = new Set([...overlay(base).shapes.map(s => s.shapeId), ...Object.keys(overlay(base).tombstones ?? {})]);
  try {
    for (const op of shapes) {
      if (op.type !== "upsert-shape" || !["draw-native", "geo", "highlight", "line", "arrow", "text"].includes(op.shape.kind) ||
        !op.shape.shapeId.startsWith("shape:") || ids.has(op.shape.shapeId) || op.expectedDetached ||
        op.onNewLayer || op.shape.parentId || op.inkChildren?.length || op.inkTargets?.length ||
        op.paint?.before || !op.parts.some(p => p.strokes.length)) return;
      ids.add(op.shape.shapeId);
    }
    const suffix = local.doc.blocks.slice(base.doc.blocks.length);
    if (!suffix.length || suffix.length > 256) return;
    const strokes: Line[] = [];
    for (const block of suffix) {
      if (block.type !== "sceneLineItem" || !block.line?.points.length || block.line.points.length > maxSamples) return;
      strokes.push(block.line);
    }
    if (base.lines.length + strokes.length !== local.lines.length ||
      !equalPage(replay(base, shapes, author), local) || !matchingInk(base, strokes, local)) return;
    return { kind: "send", strokes, shapes };
  } catch { return; }
}

export function confirmed(base: Ink, plan: Extract<Plan, { kind: "send" }>, result: Ink) {
  if (!matchingInk(base, plan.strokes, result)) return false;
  if (!plan.shapes) return canonicalOverlay(base) === canonicalOverlay(result);
  const first = result.doc.blocks.at(-plan.strokes.length);
  if (first?.type !== "sceneLineItem") return false;
  const author = result.doc.authorTable().get(first.itemId.part1);
  if (!author) return false;
  const expected = replay(base, plan.shapes, author, first.itemId.part2 - 1);
  return canonicalOverlay(expected, true) === canonicalOverlay(result);
}

export async function compare(base: string, local: Ink, remote: Ink, author: string): Promise<Plan> {
  if (equalPage(local, remote)) return { kind: "equal" };
  if (local.doc.rootTextBlock || remote.doc.rootTextBlock) return { kind: "conflict" };
  if (await pageFingerprint(local) === base) return { kind: "receive" };
  if (await pageFingerprint(remote) === base) {
    if (local.canvas || remote.canvas) return newShapes(remote, local, author) ?? { kind: "conflict" };
    const strokes = additions(remote, local, author);
    if (strokes) return strokes.length ? { kind: "send", strokes } : { kind: "receive" };
  }
  return { kind: "conflict" };
}

// On replay the SDK can renumber *all* author slots. Resolve each reference
// by UUID on a fresh parse, never on the blocks shared with the open page.
function sameAfterRenumbering(bytes: Uint8Array, result: Ink) {
  const replay = RmDocument.parse(bytes, { strictFraming: true });
  const tables = replay.blocks.filter(b => b.type === "authorIds");
  const actual = result.doc.blocks.filter(b => b.type === "authorIds");
  if (tables.length !== 1 || actual.length !== 1) return false;
  const from = tables[0].authors, to = actual[0].authors;
  const slots = new Map([...to].map(([slot, id]) => [id, slot]));
  if (from.has(0) || to.has(0) || from.size !== to.size || slots.size !== to.size ||
    new Set(from.values()).size !== from.size || [...from.values()].some(id => !slots.has(id))) return false;

  let resolved = true;
  visitBlockIds(replay.blocks, id => {
    if (id.part1 === 0) return;
    const uuid = from.get(id.part1);
    if (!uuid) { resolved = false; return; }
    Object.assign(id, { part1: slots.get(uuid) });
  });
  tables[0].authors = new Map(to);
  return resolved && same(replay.serialize(), result.bytes);
}

// Rebuild the confirmed page from the reviewed base. Only the SDK's author
// allocation and initial clock reservation are variable. This also compares
// hidden ink, IDs of prior strokes, tombstones and native layer metadata.
export function matchingInk(base: Ink, strokes: Line[], result: Ink) {
  if (!strokes.length) return false;
  const first = result.doc.blocks.at(-strokes.length);
  if (first?.type !== "sceneLineItem" || !first.line) return false;
  const authorUuid = result.doc.authorTable().get(first.itemId.part1);
  if (!authorUuid) return false;
  const doc = base.doc.forkForInkEdits();
  doc.reserveThrough(first.itemId.part2 - 1);
  doc.appendLines(strokes, { authorUuid, parentId: base.layer });
  const bytes = doc.serialize();
  return same(bytes, result.bytes) || sameAfterRenumbering(bytes, result);
}
