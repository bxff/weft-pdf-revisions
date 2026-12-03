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
    this.setTitle("Carry handwriting into " + this.source.name);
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
    const select = this.contentEl.createEl("select", {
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
      .setName("Compare PDF pages")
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
    const unmatched = choices.filter((n) => n === null).length;
    const web = this.relay.origin === hostedRelay ? "https://weft.page" : this.relay.origin;
    this.contentEl.empty();
    this.contentEl.createEl("p", {
      text:
        choices.length -
        unmatched +
        " of " +
        choices.length +
        " original pages have an exact, unique match. Unmatched pages start skipped.",
    });
    this.originalPage = new PagePreview(() => this.relay.original(book, plan));
    this.revisedPage = new PagePreview(() => file.arrayBuffer());
    const panels = this.contentEl.createDiv({ cls: "weft-revision-pages" });
    const panel = (title: string) => {
      const box = panels.createDiv();
      box.createEl("strong", { text: title });
      const select = box.createEl("select", { attr: { "aria-label": title } });
      return { box, select, preview: box.createDiv({ cls: "weft-revision-preview" }) };
    };
    const old = panel("Original · " + book.name);
    const next = panel("Revision · " + file.name);
    const inkLink = old.box.createEl("a", {
      text: "Open original with handwriting",
      attr: { target: "_blank", rel: "noopener" },
    });
    for (let i = 0; i < choices.length; i++) old.select.createEl("option", { value: String(i) });
    for (let i = 0; i < plan.pageCount; i++)
      next.select.createEl("option", { value: String(i), text: "Page " + (i + 1) });
    const updateLabels = () =>
      choices.forEach((target, i) => {
        old.select.options[i].text =
          "Page " + (i + 1) + (target === null ? " · skipped" : " → page " + (target + 1));
      });
    const initial = choices.indexOf(null);
    old.select.selectedIndex = Math.max(initial, 0);
    const action = new Setting(this.contentEl);
    const footer = new Setting(this.contentEl);
    let rendered = false;
    let renderGeneration = 0;
    const carry = action.controlEl.createEl("button", { text: "Carry to this page" });
    const skip = action.controlEl.createEl("button", { text: "Skip" });
    const refresh = () => {
      const i = old.select.selectedIndex,
        target = next.select.selectedIndex;
      const occupied = choices.some((n, j) => n === target && i !== j);
      const exact = plan.matches[i];
      carry.disabled =
        this.busy ||
        plan.unavailable[i] ||
        occupied ||
        choices[i] === target ||
        (exact !== null && exact !== target) ||
        !rendered;
      skip.disabled = this.busy || choices[i] === null;
      action.setName(
        plan.unavailable[i]
          ? "Native notes unavailable"
          : exact === null
            ? "Review this page"
            : "Exact match",
      );
      action.setDesc(
        plan.unavailable[i]
          ? "Sync the original and compare again to carry these notes."
          : occupied
            ? "Another original page already uses this destination."
            : exact === null
              ? "Compare both pages before copying notes at their original positions."
              : "These notes can carry to page " + (exact + 1) + ".",
      );
      footer
        .setName(
          "Carry " + choices.filter((n) => n !== null).length + " of " + choices.length + " pages",
        )
        .setDesc("Save a separate draft in Weft. The original keeps its handwriting.");
      updateLabels();
    };
    const paint = async () => {
      const gen = ++renderGeneration;
      rendered = false;
      const i = old.select.selectedIndex;
      inkLink.href =
        web + "/app/" + encodeURIComponent(book.id) + "/" + encodeURIComponent(book.pages[i].id);
      refresh();
      const [a, b] = await Promise.all([
        this.originalPage!.show(old.preview, plan.oldIndices[i]),
        this.revisedPage!.show(next.preview, next.select.selectedIndex),
      ]);
      if (this.controller.signal.aborted || gen !== renderGeneration) return;
      rendered = (a || plan.oldIndices[i] === null) && b;
      refresh();
    };
    const selectOld = () => {
      const i = old.select.selectedIndex;
      const free = Array.from(next.select.options).findIndex((_, j) => !choices.includes(j));
      next.select.selectedIndex = choices[i] ?? plan.matches[i] ?? Math.max(0, free);
      void paint();
    };
    old.select.onchange = selectOld;
    next.select.onchange = () => void paint();
    carry.onclick = () => {
      choices[old.select.selectedIndex] = next.select.selectedIndex;
      refresh();
    };
    skip.onclick = () => {
      choices[old.select.selectedIndex] = null;
      refresh();
    };
    footer.addButton((button) =>
      button
        .setButtonText("Save new draft")
        .setCta()
        .onClick(async () => {
          if (this.busy) return;
          this.busy = true;
          old.select.disabled = next.select.disabled = true;
          button.setDisabled(true).setButtonText("Saving…");
          refresh();
          try {
            const id = await this.relay.save(book, file, plan, choices);
            if (this.controller.signal.aborted) return;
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
              button.setButtonText("Review expired");
              this.contentEl.createEl("button", { text: "Compare again" }).onclick = () => {
                this.originalPage?.close();
                this.revisedPage?.close();
                this.contentEl.setText("Loading PDFs from Weft…");
                void this.selectOriginal().catch((reason) => this.failure(reason));
              };
              return;
            }
            old.select.disabled = next.select.disabled = false;
            button.setDisabled(false).setButtonText("Save new draft");
            refresh();
          }
        }),
    );
    selectOld();
  }
}
