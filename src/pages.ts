import { loadPdfJs } from "obsidian";
import { maxPages } from "./relay";

// Use Obsidian’s own PDF.js worker on desktop and mobile.
type Paint = { promise: Promise<void>; cancel(): void };
interface Page {
  view: number[];
  userUnit: number;
  rotate: number;
  getViewport(options: { scale: number }): { width: number; height: number };
  getTextContent(): Promise<{ items: { str?: string }[] }>;
  render(options: object): Paint;
  cleanup(): void;
}
interface LoadingTask {
  promise: Promise<{ numPages: number; getPage(number: number): Promise<Page> }>;
  destroy(): Promise<void>;
}
interface PdfLibrary {
  getDocument(options: { data: Uint8Array; isEvalSupported: false }): LoadingTask;
}

function viewport(page: Page, limit: number) {
  const { width, height } = page.getViewport({ scale: 1 });
  const scale = Math.min(2, limit / Math.max(width, height));
  if (!(width * scale >= 1 && height * scale >= 1)) throw new Error("Invalid PDF page size.");
  return page.getViewport({ scale });
}

export class PagePreview {
  private paint?: Paint;
  private generation = 0;
  private closed = false;

  private constructor(private readonly task: LoadingTask) {}

  static async open(bytes: Uint8Array, signal: AbortSignal) {
    const pdf = (await loadPdfJs()) as PdfLibrary;
    signal.throwIfAborted();
    const preview = new PagePreview(pdf.getDocument({ data: bytes, isEvalSupported: false }));
    signal.addEventListener("abort", () => preview.close(), { once: true });
    return preview;
  }

  private async draw(page: Page, limit: number) {
    const size = viewport(page, limit);
    const canvas = createFragment().createEl("canvas");
    canvas.width = Math.floor(size.width);
    canvas.height = Math.floor(size.height);
    const paint = page.render({ canvas, canvasContext: canvas.getContext("2d"), viewport: size });
    this.paint = paint;
    try {
      await paint.promise;
      return canvas;
    } finally {
      if (this.paint === paint) this.paint = undefined;
    }
  }

  // Compare the page geometry, extracted text and a small raster, as in
  // Weft’s web review. Keep only the hashes, never 650 rendered pages.
  private async fingerprint(page: Page) {
    const canvas = await this.draw(page, 320);
    try {
      const pixels = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
      if (new Uint32Array(pixels.data.buffer).every((pixel) => pixel === 0xffffffff)) return;
      const text = (await page.getTextContent()).items.map(({ str }) => str ?? "");
      const image = canvas.toDataURL();
      if (image === "data:,") throw new Error("Couldn’t draw the PDF preview.");
      const key = JSON.stringify([page.view, page.userUnit, page.rotate, text]) + image;
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
      return String(new Uint8Array(digest));
    } finally {
      canvas.width = 0;
    }
  }

  async inspect(compare: boolean, progress: (page: number, total: number) => void) {
    const pdf = await this.task.promise.catch(() => {
      throw new Error("Choose a readable PDF without a password.");
    });
    const count = pdf.numPages;
    if (!Number.isSafeInteger(count) || count < 1 || count > maxPages)
      throw new Error("Choose a PDF with 1 to 650 pages.");
    const keys: (string | undefined)[] = [];
    let landscape = false;
    for (let i = 0; i < count; i++) {
      if (this.closed) throw new Error("Review closed.");
      progress(i + 1, count);
      const page = await pdf.getPage(i + 1);
      try {
        const { width, height } = viewport(page, 8192);
        if (!i) landscape = width > height;
        if (compare) {
          try {
            keys.push(await this.fingerprint(page));
          } catch {
            // A missing preview could be a duplicate of any other page.
            // Fall back to manual review for the entire document.
            compare = false;
            keys.length = 0;
          }
        }
      } finally {
        page.cleanup();
      }
    }
    return { count, landscape, keys };
  }

  async show(host: HTMLElement, index: number | null) {
    const generation = ++this.generation;
    this.paint?.cancel();
    if (index === null) {
      host.setText("Inserted page without a PDF background.");
      return;
    }
    host.setText("Loading page…");
    try {
      const page = await (await this.task.promise).getPage(index + 1);
      if (generation !== this.generation) return;
      try {
        const canvas = await this.draw(page, 1100);
        if (generation !== this.generation) return;
        canvas.setAttribute("aria-label", "PDF page " + (index + 1));
        host.replaceChildren(canvas);
      } finally {
        // The canvas owns its pixels. Release the page's decoded images
        // and drawing instructions as soon as this render settles.
        page.cleanup();
      }
    } catch {
      if (generation === this.generation) host.setText("Couldn’t display the PDF page.");
    }
  }

  clear(host: HTMLElement) {
    this.generation++;
    this.paint?.cancel();
    host.empty();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.generation++;
    this.paint?.cancel();
    void this.task.destroy().catch(() => {});
  }
}
