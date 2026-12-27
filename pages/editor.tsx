// Bundled as a virtual entry in the pinned Weft web workspace. The sandbox
// has no Obsidian, vault, relay or secret APIs. A port represents one page.
import { createRoot } from "react-dom/client";
import { RmDocument } from "@weft/rm-format";
import { applyOps } from "../../../../packages/sync-engine/src/apply-ops";
import type { OverlayDocument } from "../../../../packages/sync-engine/src/types";
import type { NotebookPage, StudioController } from "./tldraw/controller";
import { TldrawApp } from "./tldraw/TldrawApp";
import "../app.css";

type Snapshot = { revision: string; bytes: Uint8Array; overlay: OverlayDocument };
function read({ revision, bytes, overlay }: Snapshot) {
  return { revision, doc: RmDocument.parse(bytes, { strictFraming: true }), overlay };
}

function open(port: MessagePort, initial: Snapshot, authorUuid: string) {
  let view = read(initial);
  let controller: StudioController | null = null;
  let pending: { id: string; finish: (ok: boolean) => void } | undefined;
  let waiting: Snapshot | undefined;
  let mounted = true;
  let ready = false;
  const send = (type: string, data = {}) => port.postMessage({ type, ...data });
  const failed = () => send("failed");

  function refresh() {
    if (!waiting || !mounted || !ready) return;
    const idle = controller?.idleNotebook;
    if (!idle || pending) return;
    try {
      const next = read(waiting);
      waiting = undefined;
      idle.refreshJournal(view.revision, next);
      view = next;
      send("displayed", { revision: view.revision });
    } catch { failed(); }
  }

  const notebook: NotebookPage = {
    current: () => mounted,
    asset: async name => name === "ink" ? view.doc.serialize() : undefined,
    journal: {
      ...view, authorUuid,
      async commit(parent, ops, photo) {
        if (pending || parent !== view.revision || !mounted) throw Error("Page changed");
        if (photo) {
          send("unsupported");
          throw Error("Images require separate assets");
        }
        const doc = RmDocument.parse(view.doc.serialize());
        const overlay = structuredClone(view.overlay);
        const result = applyOps(doc, overlay, ops, { authorUuid });
        const id = crypto.randomUUID();
        const ok = await new Promise<boolean>(finish => {
          pending = { id, finish };
          // Only additive edits need a replay receipt for optional sync.
          const additions = ops.every(op => op.type === "upsert-shape") ? ops : undefined;
          send("save", { parent, id, bytes: doc.serialize(), overlay, additions });
        });
        if (!ok) throw Error("Vault write not confirmed");
        view = { doc, overlay, revision: id };
        return { ...result, ...view };
      },
    },
    status: state => {
      if (typeof state === "object") send("error");
      else if (state === "saving") send("busy");
      else requestAnimationFrame(report);
    },
    pendingShapes: value => { if (value) send("busy"); else requestAnimationFrame(report); },
    editingText: value => { if (value) send("busy"); else requestAnimationFrame(report); },
    pointerReleased: () => requestAnimationFrame(report),
    ready: () => requestAnimationFrame(() => {
      if (!mounted || ready) return;
      if (!document.querySelector(".tl-canvas")) return failed();
      ready = true;
      send("ready", { revision: view.revision });
      refresh();
    }),
  };

  function report() {
    refresh();
    if (!pending && ready && controller?.idleNotebook) send("idle", { revision: view.revision });
  }

  async function flush(id?: string) {
    try {
      await controller?.saveBeforeNavigation();
      report();
      if (id) send("drained", { id, ok: ready && !pending && !controller?.hasUnsavedEdits });
    } catch {
      send("error");
      if (id) send("drained", { id, ok: false });
    }
  }

  const menu = document.createElement("div");
  menu.className = "wf-header-menu";
  Object.assign(menu.style, { position: "absolute", zIndex: 900, top: "6px", left: "6px" });
  document.body.append(menu);
  const root = createRoot(document.getElementById("editor")!);
  port.onmessage = ({ data }) => {
    if (data.type === "result" && pending && data.id === pending.id) {
      const { finish } = pending;
      pending = undefined;
      finish(data.ok);
    } else if (data.type === "refresh") {
      waiting = data.page;
      refresh();
    } else if (data.type === "drain") void flush(data.id);
    else if (data.type === "close") {
      mounted = false;
      root.unmount();
      port.close();
    }
  };
  window.addEventListener("blur", () => { if (controller?.hasUnsavedEdits) void flush(); });
  // Report an actual missing canvas. Unrelated font or media failures
  // should not invalidate a healthy editor or acknowledge a pending write.
  function checkCanvas() {
    if (mounted && ready && !document.querySelector(".tl-canvas")) failed();
  }
  window.addEventListener("error", checkCanvas);
  window.addEventListener("unhandledrejection", checkCanvas);
  root.render(<TldrawApp inline pageId={crypto.randomUUID()} notebook={notebook}
    onController={value => { controller = value; }} menuTarget={menu} failed={failed} />);
  // A mounted controller does not imply a usable canvas (including a
  // production build whose SDK license could not be verified).
  new MutationObserver((_, observer) => {
    if (mounted && ready && !document.querySelector(".tl-canvas")) { observer.disconnect(); failed(); }
  }).observe(document.getElementById("editor")!, { subtree: true, childList: true });
}

window.addEventListener("message", function start(event) {
  if (event.source !== parent || event.data?.type !== "weft:open" || event.ports.length !== 1) return;
  window.removeEventListener("message", start);
  try { open(event.ports[0]!, event.data.page, event.data.author); }
  catch { event.ports[0]!.postMessage({ type: "failed" }); }
});
