import { Notice, setIcon, setTooltip, type TFile } from "obsidian";
import { rasterizePaperProInk, supportsPaperProInk } from "../.weft/packages/rm-ink/src/paper-pro";
import type { Line } from "@weft/rm-format";
import { getStyleFn, penColorRgb, penToBrush } from "@weft/rm-ink/pure";
import type { Ink } from "./ink";
import { Studio } from "./studio";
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
  const scale = Math.min(1, 900 / page.height);
  const width = paper.width = Math.ceil(page.width * scale);
  const height = paper.height = Math.ceil(page.height * scale);
  const ctx = paper.getContext("2d")!;
  if (page.lines.every(line => line.points.length > 1 && supportsPaperProInk(line.tool, line.color))) {
    const data = rasterizePaperProInk(page.lines.map(line => ({ line })), { width, height, scale, x: width / 2, y: 0 });
    const image = ctx.createImageData(width, height);
    image.data.set(data);
    ctx.putImageData(image, 0, 0);
    return;
  }
  // Legacy pens and single-point strokes in comparison thumbnails only.
  ctx.scale(scale, scale);
  ctx.translate(page.width / 2, 0);
  ctx.lineCap = "round";
  for (const line of page.lines) paint(ctx, line);
}

const messages: Record<State, string> = {
  loading: "Opening…", saved: "Saved locally", saving: "Saving…", copying: "Copying…",
  conflict: "File changed. Your ink is separate.", failed: "File unavailable or save interrupted.",
  unsupported: "Unsupported page or missing editor data. Check your local copy.",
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
  let studio: Studio | undefined;
  let releasing = false;
  let reopened = false;
  const sync = button("Review Weft sync", "refresh-cw", () => {
    const current = studio;
    void current?.drain().then(ok => {
      if (ok && studio === current && current.settled) pages.weft?.review(file);
      else new Notice("Wait for local changes to finish saving.");
    });
  });
  if (open) button("Open page", "expand", open);
  const panel = root.createDiv({ cls: "weft-page-editor" });
  const footer = root.createDiv({ cls: "weft-page-status" });
  const status = footer.createSpan({ attr: { role: "status" } });
  const retry = footer.createEl("button", { text: "Retry" });
  const copy = footer.createEl("button", { text: "Save a copy" });
  function reset() {
    studio?.close();
    studio = undefined;
    render();
  }
  retry.onclick = () => {
    if (session.state === "failed") void session.retry();
    else if (studio?.canReopen || !studio?.busy) reset();
    else void studio.drain();
  };
  copy.onclick = () => {
    const fork = studio?.fork;
    if (fork) {
      copy.disabled = true;
      void pages.create("Recovered handwriting", fork.bytes, file.path, fork.canvas).then(saved => {
        new Notice("Saved " + saved.path);
        if (studio?.fork === fork) reset();
      }).catch(() => new Notice("Could not save that copy. Keep this view open."))
        .finally(() => { copy.disabled = false; });
    } else void session.saveCopy();
  };

  function render() {
    title.setText(file.basename);
    if (studio?.copied) {
      studio.close();
      studio = undefined;
    }
    if (session.page && !studio && !releasing) {
      const frame = panel.createEl("iframe", { attr: { title: "Weft editor" } });
      studio = new Studio(frame, session, pages.author, render, page => pages.preserve(page),
        reopened ? undefined : () => {
          reopened = true;
          reset();
        });
    }
    studio?.update();
    panel.hidden = !session.page;
    panel.inert = !session.editable || !!studio?.fork || !!studio?.error && !studio.ready;
    let message = messages[session.state];
    if (session.state === "saved" && studio) {
      message = studio.error || (studio.slow ? "Still opening Weft…" : !studio.ready ? "Opening Weft…" :
        studio.busy ? "Saving…" : !studio.settled ? "Refreshing…" : message);
    }
    status.setText(message);
    copy.hidden = !studio?.fork && !(session.dirty && ["failed", "conflict"].includes(session.state));
    retry.setText(studio?.canReopen ? "Reopen saved page" : "Retry");
    retry.hidden = session.state !== "failed" && (session.state !== "saved" ||
      !studio?.slow && !(studio?.error && !studio.fork));
    sync.hidden = !pages.weft?.linked(file);
    sync.disabled = !studio?.settled;
  }
  for (const event of ["click", "dblclick", "mousedown", "pointerdown"]) {
    root.addEventListener(event, e => e.stopPropagation());
  }
  const unwatch = session.watch(render);
  return async () => {
    releasing = true;
    const current = studio;
    try {
      if (current && !(await current.finish()) && studio === current) {
        new Notice("Weft could not confirm the last edit. Check recovery before continuing.");
      }
    } finally {
      unwatch();
      root.remove();
    }
  };
}
