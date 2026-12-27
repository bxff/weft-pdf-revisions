import type { CrdtId, PenColor } from "@weft/rm-format";
import { decode, draw, same, undo, type Ink, type Sample } from "./ink";

export interface PageIO {
  read(): Promise<Uint8Array>;
  write(bytes: Uint8Array): Promise<void>;
  open?(bytes: Uint8Array): Promise<Ink>;
  prepare?(page: Ink, previous: Uint8Array): Promise<void>;
  stage(bytes: Uint8Array, page: Ink): Promise<() => Promise<void>>;
  copy(bytes: Uint8Array, page: Ink): Promise<void>;
}

export type State = "loading" | "saved" | "saving" | "unsupported" | "conflict" | "failed" | "copying";

// One model per TFile, independent of names, editors and the lifetime of any one embed.
export class Session {
  page?: Ink;
  state: State = "loading";
  private base?: Uint8Array;
  private history: CrdtId[] = [];
  private listeners = new Set<() => void>();
  private queue = Promise.resolve();
  private staged?: () => Promise<void>;

  constructor(private io: PageIO, private author: string, private dispose?: () => void) {}

  get visible() { return this.listeners.size > 0; }
  get editable() { return this.state === "saved" || this.state === "saving"; }
  get canUndo() { return this.editable && this.history.length > 0; }
  get dirty() { return !!this.page && this.page.bytes !== this.base; }
  get settled() { return this.queue; }

  watch(render: () => void) {
    if (!this.listeners.size) void this.refresh();
    this.listeners.add(render);
    render();
    return () => {
      if (this.listeners.delete(render) && !this.visible) void this.releaseWhenIdle();
    };
  }

  private async releaseWhenIdle() {
    // A save can queue its own change notification while finishing.
    let tail;
    do {
      tail = this.queue;
      await tail;
    } while (this.queue !== tail);
    if (!this.visible && !this.dirty) this.dispose?.();
  }

  private show(state: State) {
    this.state = state;
    for (const listener of this.listeners) listener();
  }

  private run(action: () => Promise<void>) {
    this.queue = this.queue.then(action).catch(() => this.show("failed"));
    return this.queue;
  }

  refresh() {
    return this.run(async () => {
      if (this.dirty) return;
      const bytes = await this.io.read().catch(() => undefined);
      // A stroke may have arrived even if this read failed. Let its queued
      // writer stage the new ink and perform its own fresh comparison.
      if (this.dirty) return;
      if (!bytes) {
        this.show("failed");
        return;
      }
      if (!this.base || !same(this.base, bytes)) {
        this.history = [];
        this.base = this.page = undefined;
        try {
          this.page = this.io.open ? await this.io.open(bytes) : decode(bytes);
          this.base = bytes;
        } catch {
          this.show("unsupported");
          return;
        }
      }
      this.show("saved");
    });
  }

  stroke(start: Ink, samples: Sample[], color: PenColor) {
    if (!this.editable || this.page !== start) return false;
    const { next, itemId } = draw(start, samples, color, this.author);
    this.history.push(itemId);
    this.change(next);
    return true;
  }

  undo() {
    if (!this.canUndo || !this.page) return;
    const next = undo(this.page, this.history.at(-1)!);
    this.history.pop();
    this.change(next);
  }

  async accept(expected: Ink, next: Ink) {
    if (this.state !== "saved" || this.page !== expected) throw Error("Page changed");
    this.history = [];
    this.change(next);
    await this.settled;
    if (this.page !== next || this.dirty || this.state !== "saved") throw Error("Update interrupted");
  }

  private change(next: Ink) {
    this.page = next;
    this.show("saving");
    void this.run(() => this.flush());
  }

  private async stage(page: Ink) {
    const previous = this.staged;
    this.staged = await this.io.stage(page.bytes, page);
    await previous?.().catch(() => {});
  }

  private async flush() {
    if (this.state !== "saving" || !this.dirty || !this.page || !this.base) return;
    const page = this.page;
    const { bytes } = page;
    try {
      await this.stage(page);
      const disk = await this.io.read();
      if (!same(disk, bytes) && !same(disk, this.base)) {
        this.show("conflict");
        return;
      }
      // Publish a verified sidecar before new native bytes can be observed.
      // The previous hash remains readable until the replacement succeeds.
      await this.io.prepare?.(page, this.base);
      if (this.io.prepare && !same(await this.io.read(), disk)) {
        this.show("conflict");
        return;
      }
      if (!same(disk, bytes)) {
        await this.io.write(bytes);
        if (!same(await this.io.read(), bytes)) throw Error("Write verification failed");
      }
      this.base = bytes;
      await this.staged?.().catch(() => {});
      this.staged = undefined;
      if (!this.dirty) this.show("saved");
    } catch {
      this.show("failed");
    } finally {
      // A later stroke may have arrived while this write was in flight.
      if (!this.editable && this.page.bytes !== bytes) await this.stage(this.page);
    }
  }

  retry() {
    if (this.state !== "failed") return;
    if (!this.dirty) return this.refresh();
    this.show("saving");
    return this.run(() => this.flush());
  }

  saveCopy() {
    if (!this.dirty || (this.state !== "conflict" && this.state !== "failed")) return;
    this.show("copying");
    return this.run(async () => {
      await this.io.copy(this.page!.bytes, this.page!);
      await this.staged?.().catch(() => {});
      this.staged = undefined;
      this.page = this.base = undefined;
      this.history = [];
      this.show("loading");
      void this.refresh();
    });
  }
}
