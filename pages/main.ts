import {
  App, EditableFileView, FuzzySuggestModal, MarkdownRenderChild, Notice, Plugin, TFile,
  editorInfoField, editorLivePreviewField, type Editor, type MarkdownFileInfo, type WorkspaceLeaf,
} from "obsidian";
import { ViewPlugin } from "@codemirror/view";
import { isPage, Pages } from "./files";
import { blank } from "./ink";
import { mount } from "./view";
import { Links } from "./links";
import { PageWriter } from "./writer";
import { WeftDialog, type Intent } from "./dialog";

const viewType = "weft-pages";

class PageView extends EditableFileView {
  private release?: () => Promise<void>;
  constructor(leaf: WorkspaceLeaf, private pages: Pages) { super(leaf); }
  getViewType() { return viewType; }
  getIcon() { return "file-pen-line"; }
  async onLoadFile(file: TFile) {
    await this.release?.();
    this.contentEl.addClass("weft-page-file");
    this.release = mount(this.contentEl, file, this.pages);
  }
  async onUnloadFile() {
    await this.release?.();
    this.release = undefined;
  }
}

class Picker<T> extends FuzzySuggestModal<T> {
  constructor(app: App, private items: T[], private label: (item: T) => string,
    private pick: (item: T) => void) { super(app); }
  getItems() { return this.items; }
  getItemText(item: T) { return this.label(item); }
  onChooseItem(item: T) { this.pick(item); }
}

function resolve(app: App, el: HTMLElement, source: string) {
  const link = el.getAttribute("src");
  if (!link || !/\.rm$/i.test(link)) return;
  const file = app.metadataCache.getFirstLinkpathDest(link, source);
  if (file && isPage(file)) return file;
}

function attach(app: App, pages: Pages, host: HTMLElement, file: TFile) {
  host.addClass("weft-page-embed");
  const release = mount(host, file, pages,
    () => { void app.workspace.getLeaf("tab").openFile(file); });
  return () => {
    void release();
    host.removeClass("weft-page-embed");
  };
}

// Obsidian renders generic attachments itself in Live Preview. Enhance those widgets
// only, leaving source, links, other file types and CodeMirror's document alone.
function preview(app: App, pages: Pages) {
  return ViewPlugin.define(view => {
    const attached = new Map<HTMLElement, { file: TFile; release: () => void }>();
    const scan = () => {
      const source = view.state.field(editorInfoField, false)?.file;
      const live = view.state.field(editorLivePreviewField, false);
      for (const [el, entry] of attached) {
        if (!live || !source || !view.contentDOM.contains(el) || !el.querySelector(".weft-page") ||
          resolve(app, el, source.path) !== entry.file) {
          entry.release();
          attached.delete(el);
        }
      }
      if (!source || !live) return;
      for (const el of view.contentDOM.querySelectorAll<HTMLElement>(".internal-embed.file-embed.mod-generic.is-loaded[src]")) {
        if (attached.has(el)) continue;
        const file = resolve(app, el, source.path);
        if (file) attached.set(el, { file, release: attach(app, pages, el, file) });
      }
    };
    const observer = new MutationObserver(scan);
    observer.observe(view.contentDOM, { childList: true, subtree: true, attributes: true,
      attributeFilter: ["src", "class"] });
    scan();
    return {
      destroy() {
        observer.disconnect();
        for (const item of attached.values()) item.release();
        attached.clear();
      },
    };
  });
}

export default class WeftPages extends Plugin {
  private pages!: Pages;
  private dialog?: WeftDialog;
  private links = new Links(this.app);
  private writer = new PageWriter();

  private open(intent: Intent) {
    this.dialog?.close();
    this.dialog = new WeftDialog(this.app, this.pages, this.links, this.writer, intent);
    this.dialog.open();
  }

  onunload() {
    this.dialog?.close();
    this.writer.clear();
  }

  async onload() {
    const dir = this.manifest.dir ?? this.app.vault.configDir + "/plugins/" + this.manifest.id;
    const pages = this.pages = new Pages(this.app, dir + "/recovery",
      file => new Notice("Saved " + file.path),
      { linked: file => this.links.get(file.path) !== undefined, review: file => this.open({ file }) });
    this.registerView(viewType, leaf => new PageView(leaf, pages));
    this.registerExtensions(["rm"], viewType);
    this.registerEditorExtension(preview(this.app, pages));
    this.registerMarkdownPostProcessor((el, ctx) => {
      for (const embed of el.querySelectorAll<HTMLElement>(".internal-embed[src]")) {
        const file = resolve(this.app, embed, ctx.sourcePath);
        if (!file) continue;
        const host = el.ownerDocument.createElement("span");
        embed.replaceWith(host);
        const child = new MarkdownRenderChild(host);
        child.register(attach(this.app, pages, host, file));
        ctx.addChild(child);
      }
    });
    const changed = (file: unknown) => { if (file instanceof TFile) pages.changed(file); };
    this.registerEvent(this.app.vault.on("modify", changed));
    const moved = (from: string, to?: string) => {
      try { pages.canvas.move(from, to); }
      catch { new Notice("Could not update the path to Weft shape data."); }
      try { this.links.move(from, to); }
      catch { new Notice("Could not save Weft links. Local pages are still available."); }
    };
    this.registerEvent(this.app.vault.on("delete", file => { moved(file.path); changed(file); }));
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => { moved(oldPath, file.path); changed(file); }));

    this.addCommand({
      id: "import", name: "Insert a page from Weft",
      editorCallback: (editor, ctx) => {
        if (ctx.file) this.open({ note: ctx.file, insert: this.inserter(editor, ctx) });
      },
    });

    this.addCommand({
      id: "insert-new", name: "Insert new handwritten page",
      editorCallback: (editor, ctx) => {
        const insert = this.inserter(editor, ctx);
        void pages.create("Handwriting", blank(pages.author), ctx.file?.path)
          .then(insert).catch(() => new Notice("Could not create the page. Check your attachments folder."));
      },
    });
    this.addCommand({
      id: "embed", name: "Embed existing handwritten page",
      editorCallback: (editor, ctx) => {
        const picker = new Picker(this.app, this.app.vault.getFiles().filter(isPage),
          file => file.path, this.inserter(editor, ctx));
        picker.setPlaceholder("Search local .rm pages");
        picker.open();
      },
    });
    this.addCommand({
      id: "recover", name: "Recover interrupted handwriting as a new file",
      callback: () => { void this.recover().catch(() => new Notice("Could not read recovery files.")); },
    });
  }

  private inserter(editor: Editor, ctx: MarkdownFileInfo) {
    const source = ctx.file;
    return (file: TFile) => {
      if (!source || ctx.file !== source || this.app.workspace.getActiveFile() !== source ||
        !this.pages.current(file)) {
        new Notice("The note changed. Embed " + file.path + " when ready.");
        return;
      }
      const link = this.app.fileManager.generateMarkdownLink(file, source.path);
      const at = editor.getCursor("to");
      const start = at.ch ? "\n" : "";
      editor.replaceRange(start + (link.startsWith("!") ? "" : "!") + link + "\n", at);
      editor.setCursor({ line: at.line + (start ? 2 : 1), ch: 0 });
      editor.focus();
    };
  }

  private async recover() {
    const files = await this.pages.recovery();
    if (!files.length) { new Notice("No interrupted saves."); return; }
    const picker = new Picker(this.app, files, path => path.split("/").pop()!, path => {
      void this.pages.recover(path).then(file => this.app.workspace.getLeaf("tab").openFile(file))
        .catch(() => new Notice("Recovery was interrupted. Check the recovery folder."));
    });
    picker.setPlaceholder("Choose a snapshot to restore into a new file");
    picker.open();
  }
}
