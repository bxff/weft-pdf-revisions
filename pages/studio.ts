import gzip from "weft:editor";
import { edited } from "./canvas";
import type { Ink } from "./ink";
import type { Session } from "./session";

let documentSource: Promise<string> | undefined;
function html() {
  const stream = new Blob([gzip]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).text();
}

function snapshot(page: Ink) {
  return { revision: crypto.randomUUID(), bytes: page.bytes, overlay: page.canvas?.overlay ?? { shapes: [] } };
}

type Message = { type?: unknown; id?: unknown; ok?: unknown; revision?: unknown;
  parent?: unknown; bytes?: unknown; overlay?: unknown; additions?: unknown };

type Display = { page: Ink; revision: string };

// Each opaque-origin frame gets one private channel and one page. A frame
// never chooses a path, a library, a sync action or a recipient.
export class Studio {
  private channel = new MessageChannel();
  private port = this.channel.port1;
  private displayed?: Display;
  private refreshing?: Display;
  private saving?: Display;
  private draining = new Map<string, (ok: boolean) => void>();
  private starting?: ReturnType<typeof setTimeout>;
  private closed = false;
  slow = false;
  ready = false;
  busy = false;
  error = "";
  fork?: Ink;

  constructor(readonly frame: HTMLIFrameElement, private session: Session, author: string,
    private changed: () => void, private preserve: (page: Ink) => Promise<void>,
    replace?: () => void) {
    if (!WEFT_EDITOR_CONFIGURED) {
      this.error = "This build needs a tldraw license for desktop use.";
      return;
    }
    frame.setAttribute("sandbox", "allow-scripts");
    frame.setAttribute("referrerpolicy", "no-referrer");
    this.port.onmessage = event => this.receive(event.data);
    // A cold Electron renderer or background tab may load late. An elapsed
    // timer is not evidence that the SDK has rejected the page.
    this.starting = setTimeout(() => {
      if (!this.closed && !this.ready) { this.slow = true; this.changed(); }
    }, 30000);
    void (documentSource ??= html()).then(source => {
      if (this.closed) return;
      frame.onload = () => {
        const page = session.page;
        if (this.closed) return;
        // Splitting a pane can detach and reinsert this iframe. Its new
        // document has no port. Only reopen a fully saved, idle editor, and
        // only in a fresh frame built by the host from the bundled source.
        if (this.displayed) {
          const reopen = this.settled && !this.draining.size && frame.isConnected && replace;
          this.close();
          this.ready = false;
          if (reopen) return reopen();
          this.error = "The editor reloaded. Check the saved page. Recent input may be missing.";
          this.changed();
          return;
        }
        if (!page) return this.fail();
        const initial = snapshot(page);
        this.displayed = { page, revision: initial.revision };
        frame.contentWindow!.postMessage({ type: "weft:open", author, page: initial }, "*", [this.channel.port2]);
      };
      frame.srcdoc = source;
    }).catch(() => this.fail());
  }

  // A copy can be requested from any embed. Only the failed writer must
  // drop its suspended commit and reopen on the reloaded original.
  get copied() {
    return !this.closed && !!this.saving && this.session.state === "loading" && !this.session.page;
  }

  // The old document can no longer drain. A user may reopen the last
  // verified page once any staged write has been resolved.
  get canReopen() {
    return this.closed && !!this.error && !this.fork && this.session.state === "saved" && !this.session.dirty;
  }

  get settled() {
    return this.ready && !this.busy && !this.saving && !this.refreshing && !this.error &&
      this.displayed?.page === this.session.page && this.session.state === "saved";
  }

  private fail() {
    if (this.closed) return;
    clearTimeout(this.starting);
    this.ready = false;
    this.error = "Weft could not open this editor. Your last saved file is still available.";
    this.changed();
  }

  private receive(data: Message) {
    if (this.closed || !data || !this.displayed) return;
    switch (data.type) {
      case "ready":
        if (data.revision !== this.displayed.revision) return;
        clearTimeout(this.starting);
        this.slow = false;
        this.ready = true;
        break;
      case "displayed":
        if (data.revision !== this.refreshing?.revision) return;
        this.displayed = this.refreshing;
        this.refreshing = undefined;
        break;
      case "busy": this.busy = true; break;
      case "idle":
        if (data.revision !== this.displayed.revision || this.saving || this.fork) return;
        this.busy = false;
        break;
      case "save": void this.save(data); return;
      case "drained":
        if (typeof data.id === "string") this.draining.get(data.id)?.(data.ok === true);
        return;
      case "unsupported": this.error = "Images need extra files. This page cannot save images."; break;
      case "error": this.error ||= "Edit not saved. Check the page before closing."; break;
      case "failed": return this.fail();
      default: return;
    }
    this.changed();
  }

  private async save(data: Message) {
    const previous = this.displayed;
    if (!previous || this.saving || this.fork || data.parent !== previous.revision ||
      !this.ready || typeof data.id !== "string" || !/^[a-f0-9-]{36}$/.test(data.id) ||
      data.id === previous.revision) return this.fail();
    this.busy = true;
    let next;
    try {
      if (!(data.bytes instanceof Uint8Array)) throw Error("Invalid page");
      next = edited(previous.page, data.bytes, data.overlay, data.additions);
    }
    catch {
      this.error = "Unsupported page or edit. The file was left unchanged.";
      this.port.postMessage({ type: "result", id: data.id, ok: false });
      this.changed();
      return;
    }
    this.saving = { page: next, revision: data.id };
    this.changed();
    try { await this.session.accept(previous.page, next); }
    catch {
      // If this writer owns the staged page, Retry on the session completes
      // the very same commit. A different writer won otherwise.
      if (this.session.page !== next && this.saving) {
        this.saving = undefined;
        this.fork = next;
        this.error = "Another view changed this page. Save your version separately.";
        this.changed();
        try { await this.preserve(next); }
        catch { this.error = "Could not stage this copy. Keep the editor open."; }
      }
    }
    this.changed();
  }

  update() {
    if (this.closed || !this.ready || !this.displayed || this.fork) return;
    const page = this.session.page;
    if (this.session.state !== "saved" || !page) return;
    if (this.saving) {
      if (this.saving.page !== page) return;
      this.displayed = this.saving;
      this.saving = undefined;
      this.error = "";
      this.port.postMessage({ type: "result", id: this.displayed.revision, ok: true });
    }
    if (this.displayed.page !== page && !this.refreshing) {
      const next = snapshot(page);
      this.refreshing = { page, revision: next.revision };
      this.port.postMessage({ type: "refresh", page: next });
    }
  }

  drain() {
    if (!this.ready || this.closed || !this.frame.isConnected) return Promise.resolve(!this.busy);
    const id = crypto.randomUUID();
    return new Promise<boolean>(resolve => {
      const timer = setTimeout(() => finish(false), 3000);
      const finish = (ok: boolean) => {
        clearTimeout(timer);
        this.draining.delete(id);
        resolve(ok);
      };
      this.draining.set(id, finish);
      this.port.postMessage({ type: "drain", id });
    });
  }

  async finish() {
    // Another view may complete recovery while a navigation is draining.
    try { return await this.drain() || this.closed || !this.busy; }
    finally { this.close(); }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const resolve of this.draining.values()) resolve(false);
    clearTimeout(this.starting);
    this.port.postMessage({ type: "close" });
    this.port.close();
    this.frame.remove();
  }
}
