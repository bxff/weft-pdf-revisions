import {
  RmDocument, Pen, PenColor, crdtId, crdtIdEquals, type CrdtId, type Group, type Line, type RmBlock,
} from "@weft/rm-format";
import type { CanvasData } from "./canvas";
import { requireTextLayout } from "../.weft/packages/sync-engine/src/page-text";
import { assertNoOpaqueRootText } from "@weft/rm-format";
import { polylineToPoints } from "@weft/rm-ink/pure";

export const maxBytes = 2 * 1024 * 1024;
export const maxSamples = 4096;
export interface Sample { x: number; y: number; pressure: number }

export function same(a: Uint8Array, b: Uint8Array) {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

function requireInk(condition: unknown): asserts condition {
  if (!condition) throw Error("Open a standalone v6 ink page without text or images.");
}

export function blank(author: string) {
  return RmDocument.empty(author).serialize();
}

// The codec preserves unknown fields and the palette has drawing fallbacks.
// Neither is evidence that this editor understands the original page.
const versions: Partial<Record<RmBlock["type"], number>> = {
  authorIds: 0, migrationInfo: 1, pageInfo: 1, sceneTree: 1, treeNode: 2,
  sceneInfo: 1, sceneGroupItem: 1, sceneLineItem: 2, sceneTombstoneItem: 1,
};
const pens = new Set([
  Pen.PAINTBRUSH_1, Pen.PENCIL_1, Pen.BALLPOINT_1, Pen.MARKER_1, Pen.FINELINER_1,
  Pen.HIGHLIGHTER_1, Pen.MECHANICAL_PENCIL_1, Pen.PAINTBRUSH_2, Pen.PENCIL_2,
  Pen.BALLPOINT_2, Pen.MECHANICAL_PENCIL_2, Pen.MARKER_2, Pen.FINELINER_2,
  Pen.HIGHLIGHTER_2, Pen.CALLIGRAPHY, Pen.SHADER,
]);

function supported(block: RmBlock, studio: boolean) {
  const max = studio && block.type === "rootText" ? 1 : versions[block.type];
  if (max === undefined || block.version.current > max || block.version.min > block.version.current ||
    block.headerExtension?.length || block.extraData.length ||
    ("extraValueData" in block && block.extraValueData.length)) return false;
  if (block.type === "sceneTombstoneItem" && block.__wireType !== undefined) return false;
  if (block.type === "sceneLineItem" && block.line) {
    const { tool, color } = block.line;
    return pens.has(tool) && color >= PenColor.BLACK && color <= PenColor.YELLOW_2;
  }
  return true;
}

// Only edit the subset we can faithfully expose. Opening a page never normalizes it.
export function decode(bytes: Uint8Array, studio = false) {
  requireInk(bytes.length > 0 && bytes.length <= maxBytes);
  const doc = RmDocument.parse(bytes, { strictFraming: true });
  requireInk(doc.blocks.length <= 8192 && doc.blocks.every(block => supported(block, studio)));
  if (studio) {
    assertNoOpaqueRootText(doc);
    requireTextLayout(doc);
  }
  requireInk(!doc.anchoredGroups().length && same(doc.serialize(), bytes));
  const scenes = doc.blocks.filter(b => b.type === "sceneInfo");
  requireInk(scenes.length <= 1);
  const info = scenes[0];
  const [width, height] = info?.paperSize ?? [1404, 1872];
  requireInk(width >= 320 && width <= 3000 && height >= 320 && height <= 4200);
  const layers = doc.layers().filter(layer => layer.visible);
  const layer = layers.find(l => info && crdtIdEquals(l.nodeId, info.currentLayer.value)) ?? layers[0];
  requireInk(layer);
  const lines: Line[] = [];
  const seen = new Set<Group>();
  let count = 0;
  function visit(group: Group, depth: number) {
    requireInk(depth <= 48 && !seen.has(group));
    seen.add(group);
    if (group.visible?.value === false) return;
    for (const [, item] of group.children.entries()) {
      if (item.kind === "group") {
        visit(item, depth + 1);
        continue;
      }
      requireInk(item.kind === "line");
      count += item.points.length;
      requireInk(count <= 90000 && item.points.every(p =>
        Math.abs(p.x) <= width / 2 && p.y >= 0 && p.y <= height && p.width <= 4096));
      lines.push(item);
    }
  }
  visit(doc.tree().root, 0);
  return { bytes, doc, width, height, layer: layer.nodeId, lines };
}

export type Ink = ReturnType<typeof decode> & { canvas?: CanvasData };

// Derive speed and direction from the exact float32 coordinates the file retains.
// A later sync review must be able to reproduce these samples without rounding drift.
export function fineliner(samples: Sample[], color: PenColor): Line {
  requireInk(samples.length <= maxSamples && (color === PenColor.BLACK || color === PenColor.BLUE));
  const coords = samples.map(p => ({ x: Math.fround(p.x), y: Math.fround(p.y) }));
  const points = polylineToPoints(coords, { width: 28 });
  points.forEach((p, i) => { p.pressure = Math.round(samples[i].pressure * 255); });
  return { kind: "line", tool: Pen.FINELINER_2, color, timestamp: crdtId(0, 0),
    moveId: null, startingLength: 0, thicknessScale: 1, points };
}

export function draw(page: Ink, samples: Sample[], color: PenColor, authorUuid: string) {
  requireInk(samples.length > 0 && samples.length <= maxSamples &&
    samples.every(p => Math.abs(p.x) <= page.width / 2 && p.y >= 0 && p.y <= page.height &&
      p.pressure >= 0 && p.pressure <= 1));
  const doc = page.doc.forkForInkEdits();
  const { itemId } = doc.appendLine(fineliner(samples, color), { authorUuid, parentId: page.layer });
  const next = decode(doc.serialize());
  requireInk(next.lines.length === page.lines.length + 1);
  return { next, itemId };
}

export function undo(page: Ink, id: CrdtId) {
  const doc = page.doc.forkForInkEdits();
  requireInk(doc.tombstone(id));
  const next = decode(doc.serialize());
  requireInk(next.lines.length + 1 === page.lines.length);
  return next;
}
