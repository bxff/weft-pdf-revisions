export const hostedRelay = "https://api.weft.page";
export const maxBytes = 32 * 1024 * 1024;

export function relayOrigin(input: string): string {
  const url = new URL(input);
  const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  if (
    (url.protocol !== "https:" && !(loopback && url.protocol === "http:")) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  ) {
    throw new Error("Enter the HTTPS origin of your Weft relay. Localhost also supports HTTP.");
  }
  return url.origin;
}

export interface Book {
  id: string;
  name: string;
  pages: { id: string }[];
}
export interface Preview {
  matches: (number | null)[];
  pageCount: number;
  pageIds: string[];
  oldIndices: (number | null)[];
  oldSourceSha256: string;
  token: string;
  unavailable: boolean[];
}

export function checkPreview(plan: Preview, book: Book): void {
  const count = book.pages.length;
  if (
    !count ||
    !Number.isInteger(plan.pageCount) ||
    plan.pageCount < 1 ||
    plan.pageCount > 650 ||
    ![plan.token, plan.oldSourceSha256].every(
      (s) => typeof s === "string" && /^[0-9a-f]{64}$/.test(s),
    ) ||
    ![plan.pageIds, plan.matches, plan.oldIndices, plan.unavailable].every(
      (a) => Array.isArray(a) && a.length === count,
    ) ||
    !plan.pageIds.every((id, i) => id === book.pages[i].id) ||
    !plan.oldIndices.every((n) => n === null || (Number.isInteger(n) && n >= 0 && n < 650)) ||
    !plan.unavailable.every((b) => typeof b === "boolean") ||
    !plan.matches.every(
      (n, i) =>
        n === null ||
        (Number.isInteger(n) &&
          n >= 0 &&
          n < plan.pageCount &&
          !plan.unavailable[i] &&
          plan.oldIndices[i] !== null),
    ) ||
    new Set(plan.matches.filter((n) => n !== null)).size !==
      plan.matches.filter((n) => n !== null).length
  ) {
    throw new Error("The original page list or comparison changed. Reopen the review.");
  }
}

export class ReviewConflict extends Error {}

export class Relay {
  readonly origin: string;
  private readonly key: string;
  readonly signal: AbortSignal;

  constructor(origin: string, key: string, signal: AbortSignal) {
    this.origin = relayOrigin(origin);
    this.key = key;
    this.signal = signal;
  }

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    const response = await fetch(this.origin + "/api/documents" + path, {
      ...init,
      headers: { "x-api-key": this.key },
      signal: this.signal,
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => null);
      if (response.status === 401)
        throw new Error("Weft rejected the API key. Check the selected secret in settings.");
      if (response.status === 409)
        throw new ReviewConflict(detail?.error || "The source changed. Compare the drafts again.");
      if (response.status === 404 && typeof detail?.error !== "string")
        throw new Error(
          "The PDF or revision endpoint is unavailable. Check the original and the relay version.",
        );
      throw new Error(
        typeof detail?.error === "string" ? detail.error : "Weft returned HTTP " + response.status,
      );
    }
    return response;
  }

  async books(): Promise<Book[]> {
    const { documents } = await (await this.request("")).json();
    if (!Array.isArray(documents)) throw new Error("The relay returned an invalid library.");
    return documents.filter(
      (d) =>
        d?.type === "pdf" &&
        !d.deleted &&
        d.parent !== "trash" &&
        typeof d.id === "string" &&
        typeof d.name === "string" &&
        Array.isArray(d.pages) &&
        d.pages.length,
    );
  }

  async preview(book: Book, file: File): Promise<Preview> {
    const response = await this.request("/" + encodeURIComponent(book.id) + "/revision/preview", {
      method: "POST",
      body: file,
    });
    const plan: Preview = await response.json();
    checkPreview(plan, book);
    return plan;
  }

  async original(book: Book, plan: Preview): Promise<ArrayBuffer> {
    const response = await this.request("/" + encodeURIComponent(book.id) + "/file");
    if (
      response.status !== 200 ||
      response.headers.get("etag") !== '"' + plan.oldSourceSha256 + '"'
    ) {
      await response.body?.cancel();
      throw new Error("The original PDF changed. Compare the drafts again.");
    }
    return response.arrayBuffer();
  }

  async save(book: Book, file: File, plan: Preview, choices: (number | null)[]): Promise<string> {
    const params = new URLSearchParams({
      name: file.name.replace(/\.pdf$/i, "") || "Revised draft",
      token: plan.token,
    });
    const form = new FormData();
    form.set("pdf", file);
    form.set("choices", JSON.stringify(choices));
    const response = await this.request("/" + encodeURIComponent(book.id) + "/revision?" + params, {
      method: "POST",
      body: form,
    });
    const { id } = await response.json();
    if (typeof id !== "string" || !id || id === book.id)
      throw new Error("Weft did not confirm a new draft.");
    return id;
  }
}
