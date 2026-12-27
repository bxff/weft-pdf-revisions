import { Notice, setIcon, setTooltip, type TFile } from "obsidian";
import { PenColor, type Line } from "@weft/rm-format";
import { getStyleFn, penColorRgb, penToBrush } from "@weft/rm-ink/pure";
import { maxSamples, type Ink, type Sample } from "./ink";
import type { State } from "./session";
import type { Pages } from "./files";

function paint(ctx: CanvasRenderingContext2D, line: Line) {
  const brush = penToBrush(line.tool);
  if (!brush) return;
  const style = getStyleFn(brush);
  const rgb = penColorRgb(line.color);
  const points = line.points;
  for (let i = 0; i < points.length; i++) {
    const from = points[i], to = points[i + 1] ?? from;
    const s = style(rgb, from.width / 4, from.pressure / 255, from.speed / 4);
    ctx.strokeStyle = s.color;
    ctx.lineWidth = Math.max(0.2, s.width);
    ctx.globalAlpha = s.opacity;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    if (i + 2 === points.length) break;
  }
  ctx.globalAlpha = 1;
}

export function paintPage(paper: HTMLCanvasElement, page: Ink) {
  paper.width = page.width;
  paper.height = page.height;
  const ctx = paper.getContext("2d")!;
  ctx.translate(page.width / 2, 0);
  ctx.lineCap = "round";
  for (const line of page.lines) paint(ctx, line);
}

const messages: Record<State, string> = {
  loading: "Opening…", saved: "Saved locally", saving: "Saving…", copying: "Copying…",
  conflict: "File changed. Your ink is separate.", failed: "File unavailable or save interrupted.",
  unsupported: "This editor supports standalone v6 ink pages only.",
};

export function mount(host: HTMLElement, file: TFile, pages: Pages, open?: () => void) {
  const session = pages.get(file);
  const root = host.createDiv({ cls: "weft-page" });
  root.setAttribute("contenteditable", "false");
  const bar = root.createDiv({ cls: "weft-page-tools" });
  const title = bar.createSpan({ cls: "weft-page-title" });
  const button = (label: string, icon: string, click: () => void) => {
    const b = bar.createEl("button", { cls: "clickable-icon", attr: { type: "button", "aria-label": label } });
    setIcon(b, icon);
    setTooltip(b, label);
    b.onclick = click;
    return b;
  };
  let color = PenColor.BLACK;
  const black = button("Black pen", "pen-tool", () => choose(PenColor.BLACK));
  const blue = button("Blue pen", "pen-tool", () => choose(PenColor.BLUE));
  blue.addClass("weft-page-blue");
  function choose(next: PenColor) {
    color = next;
    black.setAttribute("aria-pressed", String(color === PenColor.BLACK));
    blue.setAttribute("aria-pressed", String(color === PenColor.BLUE));
  }
  choose(color);
  const undo = button("Undo last stroke", "undo-2", () => {
    try { session.undo(); }
    catch { new Notice("Could not undo that stroke. The file is unchanged."); }
  });
  const sync = button("Review Weft sync", "refresh-cw", () => pages.weft?.review(file));
  if (open) button("Open page", "expand", open);
  const paper = root.createEl("canvas", { attr: { "aria-label": "Handwriting" } });
  const ctx = paper.getContext("2d")!;
  const footer = root.createDiv({ cls: "weft-page-status" });
  const status = footer.createSpan({ attr: { role: "status" } });
  const retry = footer.createEl("button", { text: "Retry" });
  const copy = footer.createEl("button", { text: "Save a copy" });
  retry.onclick = () => { void session.retry(); };
  copy.onclick = () => { void session.saveCopy(); };
  let displayed: Ink | undefined;
  let active: { page: Ink; pointer: number; samples: Sample[]; color: PenColor } | undefined;

  function render() {
    const page = session.page;
    title.setText(file.basename);
    status.setText(messages[session.state]);
    copy.hidden = !session.dirty || !["failed", "conflict"].includes(session.state);
    retry.hidden = session.state !== "failed";
    sync.hidden = !pages.weft?.linked(file);
    sync.disabled = session.state !== "saved";
    undo.disabled = !session.canUndo;
    blue.disabled = black.disabled = !session.editable;
    paper.hidden = !page;
    if (displayed !== page || !session.editable) {
      active = undefined;
      displayed = page;
      if (!page) return;
      paintPage(paper, page);
    }
  }

  function cancel() {
    if (!active) return;
    active = displayed = undefined;
    render();
  }

  function sample(e: PointerEvent) {
    if (!active || e.pointerId !== active.pointer) return;
    if (active.samples.length >= maxSamples) {
      cancel();
      new Notice("Stroke too long. Try a shorter stroke.");
      return;
    }
    const { width, height } = active.page;
    const area = paper.getBoundingClientRect();
    if (!area.width || !area.height) return cancel();
    const x = width * Math.max(0, Math.min(1, (e.clientX - area.left) / area.width)) - width / 2;
    const y = height * Math.max(0, Math.min(1, (e.clientY - area.top) / area.height));
    const previous = active.samples.at(-1);
    if (previous && previous.x === x && previous.y === y) return;
    active.samples.push({ x, y, pressure: e.pressure || 0.5 });
    ctx.strokeStyle = active.color === PenColor.BLACK ? "black" : "#4e69c9";
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(previous?.x ?? x, previous?.y ?? y);
    ctx.lineTo(x, y);
    ctx.stroke();
  }

  paper.onpointerdown = e => {
    if (!session.editable || !displayed || active || e.button !== 0 || e.pointerType === "touch") return;
    e.preventDefault();
    paper.setPointerCapture(e.pointerId);
    active = { page: displayed, pointer: e.pointerId, samples: [], color };
    sample(e);
  };
  paper.onpointermove = sample;
  paper.onpointerup = e => {
    if (!active || e.pointerId !== active.pointer) return;
    sample(e);
    if (!active) return;
    const { page, samples, color } = active;
    active = undefined;
    try {
      if (session.stroke(page, samples, color)) return;
    } catch { /* Restore the last accepted page. */ }
    displayed = undefined;
    render();
    new Notice("Stroke not saved. Check the page and try again.");
  };
  paper.onpointercancel = paper.onlostpointercapture = e => {
    if (e.pointerId === active?.pointer) cancel();
  };
  for (const event of ["click", "dblclick", "mousedown", "pointerdown"]) {
    root.addEventListener(event, e => e.stopPropagation());
  }
  const unwatch = session.watch(render);
  return () => { unwatch(); root.remove(); };
}
