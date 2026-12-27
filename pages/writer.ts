import type { MemoryStorage, ScriptSession } from "../.weft/device/revisions/client";
import { fingerprint } from "./comparison";
import { preferences, type Connection } from "./links";
import { Changed } from "./remote";
import type { App } from "obsidian";

// A fresh SDK store on every send adds a new native author to the page.
// Keep only the current credential's sealed writer in this plugin instance.
// Reads (including recovery after an ambiguous response) always open cold.
export class PageWriter {
  private cached?: { scope: string; session: ScriptSession; busy: boolean };

  clear() { this.cached = undefined; }

  checkConnection(app: App, signal: AbortSignal, expected: Connection, key?: string) {
    // A superseded command must not clear its replacement's writer.
    signal.throwIfAborted();
    try {
      const saved = preferences(app);
      if (key && saved.origin === expected.origin && saved.secret === expected.secret &&
        app.secretStorage.getSecret(expected.secret) === key) return;
    } catch { /* An unreadable selection also ends the writer's lifetime. */ }
    this.clear();
    throw new Changed();
  }

  async use<T>(connection: Connection, key: string, document: string | undefined,
    check: () => void, request: (store?: MemoryStorage) => Promise<T>) {
    const scope = await fingerprint(new TextEncoder().encode(
      JSON.stringify([connection.origin, connection.secret, key])));
    const sdk = document && await Promise.all([
      import("../.weft/device/revisions/client"),
      import("../.weft/device/revisions/browser"),
    ]);
    check();
    if (this.cached?.scope !== scope) this.clear();
    if (!document || !sdk) return request();
    const [{ ScriptSession }, { LocalLog }] = sdk;
    const entry = this.cached ??= { scope, session: new ScriptSession(), busy: false };
    if (entry.busy) throw Error("A send is still completing");
    entry.busy = true;
    try {
      return await entry.session.use(document, async store => {
        const result = await request(store);
        // Exact-parent sends never enter the editor outbox. Even if that
        // contract changes, never pass a pending write to the next command.
        const { main, branches, damaged } = await LocalLog.outboxes(store);
        if (main.size || branches.size || damaged) {
          if (this.cached === entry) this.clear();
        } else LocalLog.dropScriptCache(store);
        return result;
      });
    } catch (error) {
      if (this.cached === entry) this.clear();
      throw error;
    } finally {
      entry.busy = false;
    }
  }
}
