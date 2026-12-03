import { App, Modal, Setting, TFile } from "obsidian";
import { PagePreview } from "./pages";
import { type Book, hostedRelay, maxBytes, type Preview, Relay, ReviewConflict } from "./relay";

export class Review extends Modal {
  private readonly controller = new AbortController();
  private readonly relay: Relay;
  private originalPage?: PagePreview;
  private revisedPage?: PagePreview;
  private busy = false;

  constructor(
    app: App,
    private readonly source: TFile,
    origin: string,
    key: string,
    private readonly finished: () => void,
  ) {
    super(app);
    this.relay = new Relay(origin, key, this.controller.signal);
  }

  onOpen() {
    this.modalEl.addClass("weft-revision");
    this.setTitle(this.source.name);
    this.contentEl.setText("Loading PDFs from Weft…");
    void this.selectOriginal().catch((error) => this.failure(error));
  }

  onClose() {
    this.controller.abort();
    this.originalPage?.close();
    this.revisedPage?.close();
    this.contentEl.empty();
    this.finished();
  }

  private failure(error: unknown) {
    this.contentEl.querySelector('[role="alert"]')?.remove();
    if (!this.controller.signal.aborted)
      this.contentEl.createEl("p", {
        text: error instanceof Error ? error.message : String(error),
        attr: { role: "alert" },
      });
  }

  private async selectOriginal() {
    const books = await this.relay.books();
    if (this.controller.signal.aborted) return;
    this.contentEl.empty();
    if (!books.length) {
      this.contentEl.setText(
        "Sync the annotated PDF to your Weft library, then reopen this review.",
      );
      return;
    }
    const names = new Set<string>();
    const duplicates = new Set<string>();
    for (const book of books) {
      if (names.has(book.name)) duplicates.add(book.name);
      names.add(book.name);
    }
    const row = new Setting(this.contentEl).setName("Annotated original");
    const select = row.controlEl.createEl("select", {
      attr: { "aria-label": "Original PDF in Weft" },
    });
    select.createEl("option", { text: "Choose the annotated PDF…", value: "" });
    for (const book of books.sort((a, b) => a.name.localeCompare(b.name))) {
      const suffix = duplicates.has(book.name) ? " · " + book.id : "";
      select.createEl("option", {
        value: book.id,
        text: book.name + " (" + book.pages.length + " pages)" + suffix,
      });
    }
    new Setting(this.contentEl)
      .setDesc(
        "Send " +
          this.source.name +
          " to " +
          this.relay.origin +
          " to compare it with the selected original.",
      )
      .addButton((button) => {
        button.setButtonText("Compare").setCta().setDisabled(true);
        select.onchange = () => button.setDisabled(!select.value);
        button.onClick(async () => {
          const book = books.find((d) => d.id === select.value);
          if (!book || this.busy) return;
          this.busy = true;
          select.disabled = true;
          button.setDisabled(true).setButtonText("Comparing…");
          try {
            if (this.source.stat.size > maxBytes)
              throw new Error("Weft supports PDFs up to 32 MiB.");
            const bytes = await this.app.vault.readBinary(this.source);
            if (bytes.byteLength > maxBytes) throw new Error("Weft supports PDFs up to 32 MiB.");
            const file = new File([bytes], this.source.name, { type: "application/pdf" });
            const plan = await this.relay.preview(book, file);
            this.busy = false;
            if (!this.controller.signal.aborted) this.showReview(book, file, plan);
          } catch (error) {
            this.failure(error);
            button.setButtonText("Compare").setDisabled(false);
            select.disabled = false;
          } finally {
            this.busy = false;
          }
        });
      });
  }

  private showReview(book: Book, file: File, plan: Preview) {
    const choices = [...plan.matches];
    const web = this.relay.origin === hostedRelay ? "https://weft.page" : this.relay.origin;
    const unmatched = choices.filter((page) => page === null).length;
    const matched = choices.length - unmatched;
    this.contentEl.empty();
    const summary = this.contentEl.createDiv({ cls: "weft-revision-summary" });
    summary.createSpan({
      text: matched + " of " + choices.length + " pages matched in " + book.name + ".",
    });
    const count = summary.createSpan({ attr: { role: "status" } });
    const updateCount = () => {
      const skipped = choices.filter((page) => page === null).length;
      count.setText(
        skipped
          ? skipped + (skipped === 1 ? " page will be skipped." : " pages will be skipped.")
          : "All pages will carry.",
      );
    };
    updateCount();

    const pages = this.contentEl.createEl("fieldset", {
      cls: "weft-revision-comparison",
      attr: { "aria-label": "Compare PDF pages" },
    });
    pages.hidden = true;
    const footer = this.contentEl.createDiv({ cls: "modal-button-container" });
    const toggle = footer.createEl("button", {
      text:
        unmatched === 0
          ? "View matched pages"
          : "Review " + unmatched + (unmatched === 1 ? " unmatched page" : " unmatched pages"),
      attr: { "aria-expanded": "false" },
    });
    const openLabel = toggle.textContent;
    toggle.onclick = () => {
      pages.hidden = !pages.hidden;
      this.modalEl.toggleClass("weft-revision-expanded", !pages.hidden);
      toggle.setAttribute("aria-expanded", String(!pages.hidden));
      toggle.setText(pages.hidden ? openLabel : "Hide pages");
      if (!pages.hidden && !pages.hasChildNodes())
        this.comparePages(pages, book, file, plan, choices, web, updateCount);
      if (!pages.hidden) pages.querySelector("select")?.focus();
    };
    const button = footer.createEl("button", { text: "Save new draft", cls: "mod-cta" });
    button.onclick = async () => {
      if (this.busy) return;
      this.busy = true;
      pages.disabled = toggle.disabled = button.disabled = true;
      button.setText("Saving…");
      try {
        const id = await this.relay.save(book, file, plan, choices);
        if (this.controller.signal.aborted) return;
        this.modalEl.removeClass("weft-revision-expanded");
        this.contentEl.empty();
        this.contentEl.createEl("p", { text: "Saved " + file.name + " in Weft." });
        this.originalPage?.close();
        this.revisedPage?.close();
        const link = this.contentEl.createEl("a", {
          text: "Open Weft library",
          href: web + "/library",
          attr: { target: "_blank", rel: "noopener" },
        });
        // The save receipt contains the document ID; the editor also needs a page ID.
        void this.relay
          .books()
          .then((books) => {
            const page = books.find((b) => b.id === id)?.pages[0];
            if (page && !this.controller.signal.aborted) {
              link.href =
                web + "/app/" + encodeURIComponent(id) + "/" + encodeURIComponent(page.id);
              link.setText("Open new draft in Weft");
            }
          })
          .catch(() => {});
        new Setting(this.contentEl).addButton((done) =>
          done.setButtonText("Done").onClick(() => this.close()),
        );
      } catch (error) {
        if (this.controller.signal.aborted) return;
        this.failure(error);
        this.busy = false;
        if (error instanceof ReviewConflict) {
          button.setText("Review expired");
          this.contentEl.createEl("button", { text: "Compare again" }).onclick = () => {
            this.originalPage?.close();
            this.revisedPage?.close();
            this.modalEl.removeClass("weft-revision-expanded");
            this.contentEl.setText("Loading PDFs from Weft…");
            void this.selectOriginal().catch((reason) => this.failure(reason));
          };
          return;
        }
        pages.disabled = toggle.disabled = button.disabled = false;
        button.setText("Save new draft");
      }
    };
  }

  private comparePages(
    host: HTMLElement,
    book: Book,
    file: File,
    plan: Preview,
    choices: (number | null)[],
    web: string,
    updateCount: () => void,
  ) {
    const panels = host.createDiv({ cls: "weft-revision-pages" });
    const panel = (title: string) => {
      const box = panels.createDiv();
      const label = box.createEl("label");
      label.createSpan({ text: title });
      const select = label.createEl("select");
      return { box, select, preview: box.createDiv({ cls: "weft-revision-preview" }) };
    };
    const old = panel("Original");
    const next = panel("Revision");
    const inkLink = old.box.createEl("a", {
      text: "Open handwriting in Weft ↗",
      attr: { target: "_blank", rel: "noopener" },
    });
    for (let i = 0; i < choices.length; i++) old.select.createEl("option", { value: String(i) });
    next.select.createEl("option", { value: "", text: "Choose a page…" });
    for (let i = 0; i < plan.pageCount; i++)
      next.select.createEl("option", { value: String(i), text: "Page " + (i + 1) });
    this.originalPage = new PagePreview(() => this.relay.original(book, plan));
    this.revisedPage = new PagePreview(() => file.arrayBuffer());
    const action = host.createDiv({ cls: "weft-revision-choice" });
    const status = action.createSpan({ attr: { role: "status" } });
    const carry = action.createEl("button", { text: "Carry to this page" });
    const skip = action.createEl("button", { text: "Skip page" });
    let rendered = false;
    let generation = 0;
    const refresh = () => {
      const i = old.select.selectedIndex;
      const target = next.select.value === "" ? null : Number(next.select.value);
      const assigned = choices[i];
      const occupied = target !== null && choices.some((n, j) => n === target && j !== i);
      const exact = plan.matches[i];
      const available = !plan.unavailable[i] && !occupied && (exact === null || exact === target);
      carry.hidden = target === null || assigned === target || !available;
      carry.disabled = !rendered || carry.hidden;
      skip.hidden = assigned === null;
      if (plan.unavailable[i])
        status.setText("Sync the original to make this page’s handwriting available.");
      else if (occupied) status.setText("Another page already uses this destination.");
      else if (assigned !== null)
        status.setText("Notes will carry to page " + (assigned + 1) + ".");
      else if (exact !== null && target !== exact)
        status.setText("This page matches page " + (exact + 1) + ".");
      else status.setText("Page " + (i + 1) + " is skipped.");
      choices.forEach((n, index) => {
        old.select.options[index].text =
          "Page " + (index + 1) + (n === null ? " · skipped" : " → " + (n + 1));
      });
      updateCount();
    };
    const paint = async () => {
      const current = ++generation;
      const i = old.select.selectedIndex;
      const target = next.select.value;
      inkLink.href =
        web + "/app/" + encodeURIComponent(book.id) + "/" + encodeURIComponent(book.pages[i].id);
      rendered = false;
      refresh();
      const [a, b] = await Promise.all([
        this.originalPage!.show(old.preview, plan.oldIndices[i]),
        target === ""
          ? this.revisedPage!.clear(next.preview)
          : this.revisedPage!.show(next.preview, Number(target)),
      ]);
      if (this.controller.signal.aborted || current !== generation) return;
      rendered = (a || plan.oldIndices[i] === null) && b;
      refresh();
    };
    old.select.onchange = () => {
      const i = old.select.selectedIndex;
      const initial = choices[i] ?? plan.matches[i];
      next.select.value = initial === null ? "" : String(initial);
      void paint();
    };
    next.select.onchange = () => void paint();
    carry.onclick = () => {
      choices[old.select.selectedIndex] = Number(next.select.value);
      refresh();
    };
    skip.onclick = () => {
      choices[old.select.selectedIndex] = null;
      refresh();
    };
    old.select.selectedIndex = Math.max(0, choices.indexOf(null));
    old.select.dispatchEvent(new Event("change"));
  }
}
