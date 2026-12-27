import { Modal, Notice, SecretComponent, Setting, type App, type TFile } from "obsidian";
import type { Library } from "../.weft/device/revisions/client";
import { relayOrigin } from "../src/relay";
import { compare, pageFingerprint, type Plan } from "./comparison";
import { same, type Ink } from "./ink";
import { preferences, type Connection, type Links, type Link, type Source } from "./links";
import { Changed, inspect, notebooks, pageList, type NotebookChoice, type Snapshot } from "./remote";
import type { Pages } from "./files";
import type { PageWriter } from "./writer";
import { paintPage } from "./view";

export type Intent = { file: TFile } | { note: TFile; insert: (file: TFile) => void };
type Request = (library: Library, signal: AbortSignal, check: () => void) => Promise<void>;

export class WeftDialog extends Modal {
  private controller = new AbortController();
  private config!: Connection;
  private credential?: string;

  constructor(app: App, private pages: Pages, private links: Links,
    private writer: PageWriter, private intent: Intent) {
    super(app);
    this.modalEl.addClass("weft-pages-dialog");
  }

  onOpen() {
    this.config = preferences(this.app);
    this.start();
  }

  onClose() {
    this.controller.abort();
    this.credential = undefined;
    this.contentEl.empty();
  }

  private start() {
    this.credential = this.config.secret ? this.app.secretStorage.getSecret(this.config.secret) ?? undefined : undefined;
    if (!this.credential) return this.setup();
    if ("file" in this.intent) {
      const { file } = this.intent;
      const link = this.links.get(file.path);
      if (!link) { new Notice("This file has no Weft link."); this.close(); return; }
      if (this.config.origin !== link.origin) return this.setup("This attachment belongs to " + link.origin + ".");
      this.review(file, link);
    } else {
      this.request(async library => {
        const items = notebooks(library), id = library.id;
        this.select("Notebook", items, item => this.choose({
          origin: this.config.origin, library: id, document: item.document,
        }, item));
      });
    }
  }

  private show(title: string, description?: string) {
    this.setTitle(title);
    this.contentEl.empty();
    if (description) this.contentEl.createEl("p", { text: description });
  }

  private actions(label: string, click: () => void) {
    const row = new Setting(this.contentEl);
    row.addButton(b => b.setButtonText("Connection").onClick(() => this.setup()));
    row.addButton(b => b.setButtonText(label).setCta().onClick(click));
  }

  private setup(hint = "") {
    this.writer.clear();
    this.credential = undefined;
    this.show("Connect to Weft", (hint ? hint + " " : "") +
      "Select a read and edit key in Obsidian’s secret storage. This device remembers the relay and secret name.");
    let { origin, secret } = this.config;
    new Setting(this.contentEl).setName("Relay").addText(t => t.setValue(origin).onChange(x => { origin = x.trim(); }));
    const setting = new Setting(this.contentEl).setName("Weft API key");
    new SecretComponent(this.app, setting.controlEl).setValue(secret).onChange(id => { secret = id ?? ""; });
    new Setting(this.contentEl).addButton(b => b.setButtonText("Continue").setCta().onClick(() => {
      try {
        origin = relayOrigin(origin);
        if (this.config.origin !== origin) {
          this.config = { origin, secret: "" };
          this.setup("Relay changed. Select a key for " + origin + ".");
          return;
        }
        if (!secret || !this.app.secretStorage.getSecret(secret)) {
          new Notice("Select a Weft key for this relay.");
          return;
        }
        this.config = preferences(this.app, { origin, secret });
        if (this.config.origin !== origin || this.config.secret !== secret) throw new Changed();
        if (!this.controller.signal.aborted) this.start();
      } catch { new Notice("Check the relay address and your secret storage."); }
    }));
  }

  private async request(work: Request, sendTo?: string) {
    if (this.controller.signal.aborted) return;
    this.controller.abort();
    this.controller = new AbortController();
    const { signal } = this.controller;
    const config = this.config;
    const check = () => this.writer.checkConnection(this.app, signal, config, this.credential);
    this.show("Checking Weft…", "Your vault copy stays available offline.");
    try {
      const { openLibrary } = await import("../src/sdk");
      check();
      await this.writer.use(config, this.credential!, sendTo, check, async store => {
        const library = await openLibrary(this.credential!, config.origin, signal, store);
        try {
          check();
          await work(library, signal, check);
        } finally { library.close(); }
      });
    } catch (error) {
      if (signal.aborted) return;
      const status = (error as { status?: number } | null)?.status;
      const denied = status === 401 || status === 403 ||
        (error instanceof Error && error.message === "Invalid API key or relay");
      if (denied) this.writer.clear();
      this.show(denied ? "Reconnect to Weft" : "Check this page again", denied
        ? "Select a new key in Connection. Your local handwriting is still available."
        : error instanceof Changed
          ? "The page, its revision or the connection changed. Review the current copies before continuing."
          : "Check the relay, key and page format. A previous send may have reached Weft. Check again before sending anything.");
      this.actions("Check again", () => this.start());
    }
  }

  private select<T extends { label: string }>(name: string, items: T[], choose: (item: T) => void, notebook?: string) {
    this.show("Insert from Weft", "A readable copy of the page will be stored in your vault. Writing in it stays local until you review a sync.");
    if (notebook) this.contentEl.createEl("p", { text: notebook });
    if (!items.length) {
      this.contentEl.createEl("p", { text: "No available " + name.toLowerCase() + "s." });
      this.actions("Check again", () => this.start());
      return;
    }
    const select = this.contentEl.createEl("select", { attr: { "aria-label": name } });
    for (const item of items) select.createEl("option", { text: item.label });
    this.actions(name === "Notebook" ? "Choose page" : "Insert local page",
      () => choose(items[select.selectedIndex]));
  }

  private choose(target: Omit<Source, "page">, selected: NotebookChoice) {
    this.request(async (library, signal, check) => {
      const items = await pageList(library, target, signal, selected);
      check();
      this.select("Page", items, item => {
        const source = { ...target, page: item.page };
        this.request(async (library, signal, check) => {
          const { ink } = await inspect(library, source, signal, { selection: item });
          const base = await pageFingerprint(ink);
          check();
          const intent = this.intent;
          if (!("note" in intent) || this.app.workspace.getActiveFile() !== intent.note) throw new Changed();
          const linked = this.links.pathOf(source);
          if (linked) {
            const existing = this.app.vault.getFileByPath(linked);
            if (!existing) {
              this.show("Linked attachment missing", "Restore " + linked + " to reconnect this page.");
              this.actions("Done", () => this.close());
              return;
            }
            this.show("Already in your vault", "Embed " + linked + " again. Use Review Weft sync on the page to compare changes.");
            this.actions("Embed existing page", () => {
              this.close();
              if (this.links.pathOf(source) === existing.path) intent.insert(existing);
            });
            return;
          }
          const title = selected.name.replace(/[^\p{L}\p{N} _-]/gu, " ").trim().slice(0, 64) || "Weft";
          const file = await this.pages.create(title + " " + item.number, ink.bytes, intent.note.path, ink.canvas);
          check();
          this.links.set(file.path, { ...source, base });
          this.close();
          intent.insert(file);
        });
      }, selected.label);
    });
  }

  private review(file: TFile, link: Link) {
    const session = this.pages.get(file);
    this.request(async (library, signal, check) => {
      await session.refresh();
      const local = session.page;
      if (!local || session.state !== "saved") throw new Changed();
      const remote = await inspect(library, link, signal);
      const plan = await compare(link.base, local, remote.ink, this.pages.author);
      check();
      this.guard(file, link, local);
      this.show(remote.label, file.path);
      const pair = this.contentEl.createDiv({ cls: "weft-comparison" });
      for (const [name, ink] of [["Vault", local], ["Weft", remote.ink]] as const) {
        const panel = pair.createDiv();
        const count = ink.lines.length;
        panel.createDiv({ text: name + " · " + count + (count === 1 ? " stroke" : " strokes") });
        paintPage(panel.createEl("canvas", { attr: { "aria-label": name + " preview" } }), ink);
      }
      if (local.canvas || remote.ink.canvas || local.doc.rootTextBlock || remote.ink.doc.rootTextBlock) {
        this.contentEl.createEl("p", { text: "Previews show native ink. Weft shape data is stored separately. Native typed text is not shown." });
      }
      if (plan.kind === "equal") {
        const base = await pageFingerprint(local);
        check();
        this.guard(file, link, local);
        if (link.base !== base) this.links.set(file.path, { ...link, base });
        this.contentEl.createEl("p", { text: "The copies match." });
        this.actions("Done", () => this.close());
        return;
      }
      const message = plan.kind === "conflict"
        ? "These copies cannot be combined safely. Keep your original in the vault and link a new copy of the Weft page. Nothing will be sent."
        : plan.kind === "receive"
          ? "Update this attachment and its embeds from Weft. No local strokes need to be sent."
          : "Add " + plan.strokes.length + " new " + (plan.strokes.length === 1 ? "stroke" : "strokes") +
            (plan.shapes ? " and their editable shapes" : "") + " to this Weft notebook. This can sync to your connected devices.";
      this.contentEl.createEl("p", { text: message });
      this.actions(plan.kind === "conflict" ? "Keep both" : plan.kind === "send" ? "Send new strokes" : "Update local page",
        () => this.apply(file, link, local, remote, plan));
    });
  }

  private guard(file: TFile, link: Link, local: Ink) {
    const session = this.pages.get(file);
    if (!this.pages.current(file) || this.links.get(file.path) !== link ||
      !session.visible || session.state !== "saved" || session.page !== local) throw new Changed();
  }

  private apply(file: TFile, link: Link, local: Ink, expected: Snapshot, plan: Plan) {
    this.request(async (library, signal, check) => {
      const current = () => { check(); this.guard(file, link, local); };
      current();
      const updated = await inspect(library, link, signal, { plan, expected,
        current: async () => {
          if (!same(await this.pages.read(file), local.bytes)) throw new Changed();
          current();
        },
      });
      const base = await pageFingerprint(updated.ink);
      current();
      if (plan.kind === "conflict") {
        const copy = await this.pages.create(file.basename.replace(/ \(Weft\)(?: \d+)?$/, "") + " (Weft)", updated.ink.bytes, file.path, updated.ink.canvas);
        current();
        this.links.set(copy.path, { ...link, base }, file.path);
        this.pages.changed(file);
        new Notice("Linked " + copy.path + ". The original remains local.");
        this.close();
        void this.app.workspace.getLeaf("tab").openFile(copy);
        return;
      }
      const session = this.pages.get(file);
      await session.accept(local, updated.ink);
      check();
      this.guard(file, link, updated.ink);
      this.links.set(file.path, { ...link, base });
      new Notice(plan.kind === "send" ? "New strokes saved in Weft." : "Local page updated.");
      this.close();
    }, plan.kind === "send" ? link.document : undefined);
  }
}
