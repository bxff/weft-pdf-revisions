import { loadPdfJs } from "obsidian";

// Obsidian supplies the PDF.js worker matching its own viewer.
type Paint = { promise: Promise<void>; cancel(): void };
interface Page {
  getViewport(options: { scale: number }): { width: number; height: number };
  render(options: object): Paint;
}
interface LoadingTask {
  promise: Promise<{ getPage(number: number): Promise<Page> }>;
  destroy(): Promise<void>;
}

interface PdfLibrary {
  getDocument(options: { data: ArrayBuffer; isEvalSupported: false }): LoadingTask;
}

export class PagePreview {
  private task?: LoadingTask;
  private document?: Promise<Awaited<LoadingTask["promise"]>>;
  private paint?: Paint;
  private generation = 0;
  private closed = false;
  constructor(private readonly bytes: () => Promise<ArrayBuffer>) {}

  private async load() {
    const [pdf, data] = await Promise.all([loadPdfJs() as Promise<PdfLibrary>, this.bytes()]);
    if (this.closed) throw new Error("Review closed.");
    this.task = pdf.getDocument({ data, isEvalSupported: false });
    return this.task.promise;
  }

  async show(host: HTMLElement, index: number | null): Promise<boolean> {
    const generation = ++this.generation;
    this.paint?.cancel();
    host.empty();
    if (index === null) {
      host.setText("This notebook page has no PDF background.");
      return false;
    }
    host.setText("Loading page…");
    try {
      this.document ??= this.load();
      const page = await (await this.document).getPage(index + 1);
      if (generation !== this.generation) return false;
      const size = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: 1100 / Math.max(size.width, size.height) });
      const canvas = createFragment().createEl("canvas");
      canvas.width = Math.max(1, Math.ceil(viewport.width));
      canvas.height = Math.max(1, Math.ceil(viewport.height));
      canvas.setAttribute("aria-label", "PDF page " + (index + 1));
      this.paint = page.render({ canvas, canvasContext: canvas.getContext("2d"), viewport });
      await this.paint.promise;
      if (generation !== this.generation) return false;
      host.replaceChildren(canvas);
      return true;
    } catch (error) {
      if (generation === this.generation)
        host.setText(error instanceof Error ? error.message : "Could not display the PDF page.");
      return false;
    }
  }

  clear(host: HTMLElement): false {
    this.generation++;
    this.paint?.cancel();
    host.empty();
    return false;
  }

  close() {
    this.closed = true;
    this.generation++;
    this.paint?.cancel();
    void this.task?.destroy().catch(() => {});
  }
}
