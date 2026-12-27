import { PenColor, RmDocument, type Line } from "@weft/rm-format";
import { visitBlockIds } from "../.weft/packages/rm-format/src/blocks";
import { fineliner, maxSamples, same, type Ink } from "./ink";

export type Plan =
  | { kind: "equal" } | { kind: "receive" } | { kind: "conflict" }
  | { kind: "send"; strokes: Line[] };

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

export async function compare(base: string, local: Ink, remote: Ink, author: string): Promise<Plan> {
  if (same(local.bytes, remote.bytes)) return { kind: "equal" };
  if (await fingerprint(local.bytes) === base) return { kind: "receive" };
  if (await fingerprint(remote.bytes) === base) {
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
