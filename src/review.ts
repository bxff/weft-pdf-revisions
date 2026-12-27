import {
  App,
  ButtonComponent,
  DropdownComponent,
  Modal,
  SearchComponent,
  Setting,
  TFile,
} from "obsidian";
import { PagePreview } from "./pages";
import { type Choice, destinations, markedPages, type Mark, suggest } from "./plan";
import {
  type Book,
  type Draft,
  type Page,
  ConnectionError,
  maxBytes,
  Relay,
  ReviewConflict,
} from "./relay";

interface Comparison extends Draft {
  pages: Page[];
  marked: Mark[];
  choices: Choice[];
  old: PagePreview;
  next: PagePreview;
}

function link(host: HTMLElement, text: string, href: string) {
  return host.createEl("a", { text, href, attr: { target: "_blank", rel: "noopener" } });
}

export class Review extends Modal {
  private readonly controller = new AbortController();
  private readonly relay: Relay;
  private previews?: AbortController;

  constructor(
    app: App,
    private readonly source: TFile,
    origin: string,
    private readonly key: string,
    private readonly reconnect: () => void,
    private readonly finished: () => void,
  ) {
    super(app);
    this.relay = new Relay(origin, this.controller.signal);
  }

  onOpen() {
    this.modalEl.addClass("weft-revision");
    this.setTitle(this.source.name);
    void this.load();
  }

  onClose() {
    this.controller.abort();
    this.previews?.abort();
    this.relay.close();
    this.contentEl.empty();
    this.finished();
  }

  private failure(error: unknown) {
    this.contentEl.querySelector('[role="alert"]')?.remove();
    this.contentEl.createEl("p", {
      text: error instanceof Error ? error.message : "Couldn’t open the review.",
      attr: { role: "alert" },
    });
  }

  private async load(selected = "") {
    this.previews?.abort();
    this.modalEl.removeClass("weft-revision-expanded");
    this.contentEl.setText("Opening your encrypted library…");
    try {
      const books = await this.relay.connect(this.key);
      if (this.controller.signal.aborted) return;
      this.contentEl.empty();
      if (books.some((book) => !book.unavailable)) {
        this.selectOriginal(books, selected);
        return;
      }
      this.contentEl.createEl("p", {
        text: books.length
          ? "These PDFs are on your tablet. Request sync in Weft, then refresh."
          : "Sync an annotated PDF to your Weft library, then refresh.",
      });
      link(this.contentEl, "Open Weft library", this.relay.link());
    } catch (error) {
      if (this.controller.signal.aborted) return;
      this.contentEl.empty();
      this.failure(error);
    }
    new Setting(this.contentEl)
      .addButton((button) => button.setButtonText("Change connection").onClick(this.reconnect))
      .addButton((button) => button.setButtonText("Refresh").onClick(() => this.load(selected)));
  }

  private selectOriginal(books: Book[], selected: string) {
    const row = new Setting(this.contentEl).setName("Annotated original");
    const search =
      books.length > 12
        ? new SearchComponent(row.controlEl).setPlaceholder("Find a PDF or folder")
        : undefined;
    search?.inputEl.setAttribute("aria-label", "Filter original PDFs");
    const picker = new DropdownComponent(row.controlEl);
    picker.selectEl.setAttribute("aria-label", "Original PDF in Weft");
    const list = (filter: string, current: string) => {
      const visible = books.filter((b) =>
        b.label.toLowerCase().includes(filter.trim().toLowerCase()),
      );
      picker.selectEl.empty();
      picker.addOption("", visible.length ? "Choose a PDF…" : "No matching PDFs");
      for (const book of visible) {
        picker.addOption(book.id, book.label + (book.unavailable ? " · Not syncing" : ""));
        if (book.unavailable) picker.selectEl.options[picker.selectEl.length - 1].disabled = true;
      }
      if (visible.some((book) => book.id === current && !book.unavailable))
        picker.setValue(current);
    };
    list("", selected);
    if (books.some((book) => book.unavailable)) {
      row.setDesc("Missing a PDF? ");
      link(row.descEl, "Request sync in Weft", this.relay.link());
      row.descEl.appendText(" and reopen this review.");
    }
    const action = new Setting(this.contentEl).setDesc(
      "Compare on this device. When you save, Weft encrypts the new PDF and its notes before syncing.",
    );
    const compare = new ButtonComponent(action.controlEl)
      .setCta()
      .setButtonText("Compare")
      .setDisabled(!picker.getValue());
    picker.onChange((value) => compare.setDisabled(!value));
    search?.onChange((value) => {
      list(value, picker.getValue());
      compare.setDisabled(!picker.getValue());
    });
    compare.onClick(async () => {
      const book = books.find((b) => b.id === picker.getValue());
      if (!book || book.unavailable || compare.buttonEl.disabled) return;
      search?.setDisabled(true);
      picker.setDisabled(true);
      this.contentEl.querySelector('[role="alert"]')?.remove();
      compare.setDisabled(true).setButtonText("Comparing…");
      const status = this.contentEl.createEl("p", { attr: { role: "status" } });
      status.setText("Opening the original…");
      this.previews = new AbortController();
      try {
        await this.compare(book, this.previews.signal, status);
      } catch (error) {
        this.previews.abort();
        if (this.controller.signal.aborted) return;
        status.remove();
        this.failure(error);
        if (error instanceof ReviewConflict || error instanceof ConnectionError) {
          action.settingEl.remove();
          const footer = this.contentEl.createDiv({ cls: "modal-button-container" });
          const recover = new ButtonComponent(footer).setCta();
          if (error instanceof ConnectionError)
            recover.setButtonText("Change connection").onClick(this.reconnect);
          else recover.setButtonText("Refresh originals").onClick(() => this.load(book.id));
          recover.buttonEl.focus();
          return;
        }
        compare.setButtonText("Compare").setDisabled(false);
        search?.setDisabled(false);
        picker.setDisabled(false);
      }
    });
  }

  private async compare(source: Book, signal: AbortSignal, status: HTMLElement) {
    const checkSize = (size: number) => {
      if (!size || size > maxBytes) throw new Error("Choose a nonempty PDF up to 128 MiB.");
    };
    checkSize(this.source.stat.size);
    const original = await this.relay.original(source);
    signal.throwIfAborted();
    const bytes = await this.app.vault.readBinary(this.source);
    checkSize(bytes.byteLength);
    // The File snapshots the selected draft before PDF.js takes the buffer.
    const file = new File([bytes], this.source.name, { type: "application/pdf" });
    const old = await PagePreview.open(original.bytes, signal);
    const marked = markedPages(original.pages);
    const compare = marked.some((page) => page.fileIndex !== null);
    const progress = (title: string) => (page: number, total: number) =>
      status.setText(title + " · Page " + page + " of " + total);
    const before = await old.inspect(compare, progress("Original"));
    const next = await PagePreview.open(new Uint8Array(bytes), signal);
    const after = await next.inspect(compare && !!before.keys.length, progress("New PDF"));
    signal.throwIfAborted();

    this.showReview({
      source,
      id: crypto.randomUUID(),
      revision: original.revision,
      file,
      count: after.count,
      landscape: after.landscape,
      pages: original.pages,
      marked,
      old,
      next,
      choices: suggest(original.pages, before.keys, after.keys),
    });
  }

  private showReview(review: Comparison) {
    const { source, file, choices } = review;
    const name = file.name.slice(0, -4).trim();
    const suggested = name && name !== source.name ? name : source.name + " (revised)";
    this.contentEl.empty();
    this.contentEl.createEl("p", {
      text:
        "Copy notes from “" + source.label + "”. The new PDF will be saved beside the original.",
    });
    const controls = this.contentEl.createEl("fieldset", { cls: "weft-revision-controls" });
    const nameRow = new Setting(controls).setName("New PDF name");
    const input = nameRow.controlEl.createEl("input", {
      type: "text",
      value: suggested.slice(0, 256),
      attr: { "aria-label": "New PDF name", maxlength: "256" },
    });
    const summary = controls.createDiv({ cls: "weft-revision-summary" });
    const status = summary.createSpan({ attr: { role: "status" } });
    const skip = new ButtonComponent(summary).setButtonText("Skip remaining pages");
    const pages = controls.createDiv({ cls: "weft-revision-comparison" });
    pages.hidden = true;
    const footer = this.contentEl.createDiv({ cls: "modal-button-container" });
    const change = new ButtonComponent(footer)
      .setButtonText("Change original")
      .onClick(() => this.load(source.id));
    const toggle = new ButtonComponent(footer);
    const button = new ButtonComponent(footer).setButtonText("Save new PDF").setCta();
    const update = () => {
      const pending = choices.filter((page) => page === undefined).length;
      const skipped = choices.filter((page) => page === null).length;
      const copying = choices.length - skipped - pending;
      status.setText(
        choices.length
          ? copying +
              " to copy · " +
              skipped +
              " skipped" +
              (pending ? " · " + pending + " to review" : "")
          : "No synced pages have notes to copy.",
      );
      skip.buttonEl.hidden = pending < 2;
      toggle.buttonEl.hidden = !choices.length;
      toggle.buttonEl.setAttribute("aria-expanded", String(!pages.hidden));
      toggle.setButtonText(!pages.hidden ? "Hide pages" : pending ? "Review pages" : "View pages");
      button.setDisabled(!!pending || !input.value.trim());
    };
    input.oninput = update;
    const expand = () => {
      pages.hidden = !pages.hidden;
      this.modalEl.toggleClass("weft-revision-expanded", !pages.hidden);
      if (!pages.hidden && !pages.hasChildNodes()) this.comparePages(pages, review, update);
      if (!pages.hidden) pages.querySelector("select")?.focus();
      update();
    };
    skip.onClick(() => {
      choices.forEach((value, i) => {
        if (value === undefined) choices[i] = null;
      });
      pages.empty();
      if (!pages.hidden) this.comparePages(pages, review, update);
      update();
    });
    toggle.onClick(expand);
    update();
    if (choices.includes(undefined)) expand();

    button.onClick(async () => {
      if (button.buttonEl.disabled) return;
      this.contentEl.querySelector('[role="alert"]')?.remove();
      controls.disabled = true;
      change.setDisabled(true);
      toggle.setDisabled(true);
      button.setDisabled(true).setButtonText("Saving…");
      try {
        const mapping = destinations(review.pages, choices, review.count);
        const url = await this.relay.save(review, input.value.trim(), mapping);
        if (this.controller.signal.aborted) return;
        this.previews?.abort();
        this.relay.close();
        this.modalEl.removeClass("weft-revision-expanded");
        this.contentEl.empty();
        this.contentEl.createEl("p", { text: "Saved “" + input.value.trim() + "” in Weft." });
        link(this.contentEl, "Open new PDF in Weft", url);
        new Setting(this.contentEl).addButton((done) =>
          done
            .setButtonText("Done")
            .setCta()
            .onClick(() => this.close()),
        );
      } catch (error) {
        if (this.controller.signal.aborted) return;
        this.failure(error);
        if (error instanceof ReviewConflict || error instanceof ConnectionError) {
          button.buttonEl.hidden = toggle.buttonEl.hidden = true;
          change.setDisabled(false).setButtonText("Compare again");
          if (error instanceof ConnectionError)
            new ButtonComponent(footer).setButtonText("Change connection").onClick(this.reconnect);
        } else {
          // A response can be lost after commit. Keep this exact draft,
          // mapping and destination ID for a safe retry.
          button.setButtonText("Retry save").setDisabled(false);
        }
      }
    });
  }

  private comparePages(host: HTMLElement, review: Comparison, update: () => void) {
    const { source, marked, choices, count, old, next } = review;
    host.createEl("p", {
      text: "Compare PDF backgrounds. Choose where to copy each page’s notes or skip them. Notes keep their position.",
    });
    const panels = host.createDiv({ cls: "weft-revision-pages" });
    const panel = (title: string) => {
      const box = panels.createDiv();
      const label = box.createEl("label");
      label.createSpan({ text: title });
      const picker = new DropdownComponent(label);
      return { box, picker, preview: box.createDiv({ cls: "weft-revision-preview" }) };
    };
    const from = panel("Original");
    const to = panel("New PDF");
    const reviewActions = host.createDiv({ cls: "weft-revision-summary" });
    const ink = link(reviewActions, "Open handwriting in Weft", this.relay.link(source.id));
    marked.forEach((_, i) => from.picker.addOption(String(i), ""));
    to.picker.addOption("", "Choose…").addOption("skip", "Skip");
    to.picker.selectEl.options[0].disabled = true;
    for (let i = 0; i < count; i++) to.picker.addOption(String(i), "Page " + (i + 1));
    const jump = new ButtonComponent(reviewActions).setButtonText("Next to review");
    let displayed = -1;
    const refresh = (index: number) => {
      from.picker.setValue(String(index));
      marked.forEach(({ position, fileIndex, name }, i) => {
        const target = choices[i];
        from.picker.selectEl.options[i].text =
          "Page " +
          (position + 1) +
          (name ? " · " + name : "") +
          (fileIndex === null ? " · inserted" : "") +
          (target === undefined
            ? " · review"
            : target === null
              ? " · skipped"
              : " → " + (target + 1));
      });
      const page = marked[index];
      ink.href = this.relay.link(source.id, page.id);
      if (index !== displayed) void old.show(from.preview, page.fileIndex);
      displayed = index;
      const target = choices[index];
      const used = new Set(choices);
      for (let i = 0; i < count; i++)
        to.picker.selectEl.options[i + 2].disabled = i !== target && used.has(i);
      to.picker.setValue(target === undefined ? "" : target === null ? "skip" : String(target));
      if (target == null) next.clear(to.preview);
      else void next.show(to.preview, target);
      jump.buttonEl.hidden = target === undefined || !choices.includes(undefined);
      update();
    };
    from.picker.onChange((value) => refresh(Number(value)));
    to.picker.onChange((value) => {
      const index = Number(from.picker.getValue());
      choices[index] = value === "skip" ? null : Number(value);
      refresh(index);
    });
    jump.onClick(() => refresh(choices.indexOf(undefined)));
    refresh(Math.max(0, choices.indexOf(undefined)));
  }
}
