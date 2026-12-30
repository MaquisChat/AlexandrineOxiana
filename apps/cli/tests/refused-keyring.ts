/**
 * The system keyring's native module (`@napi-rs/keyring`, which the library loads lazily when its OS backend is
 * used) replaced in Node's module cache by a stand-in that refuses and counts every use (FR-1270; as the
 * service's test set-up does, R297 e). Shared by this package's test set-up (tests/test-setup.ts) and by the
 * preload of a spawned command line (tests/memory-secrets.mts): once planted, the process cannot reach the
 * machine's real password store even when the library's OS backend is put back. The library turns the refusal
 * into its own "no store" error; the stand-in's text reaches nobody.
 */
import Module, { createRequire } from "node:module";

/** How often the system keyring was reached since the last reset (`globalThis.__aoKeyringReached`). */
export const keyringSeen = globalThis as { __aoKeyringReached?: number };

/** Plants the stand-in and sets the count to nought. */
export function plantRefusedKeyring(): void {
  keyringSeen.__aoKeyringReached = 0;
  // Resolved from the library, as the library resolves it (createRequire in secrets.ts).
  const fromLibrary = createRequire(new URL("../../../packages/library/package.json", import.meta.url));
  const keyringPath = fromLibrary.resolve("@napi-rs/keyring");
  class RefusedEntry {
    constructor() {
      keyringSeen.__aoKeyringReached = (keyringSeen.__aoKeyringReached ?? 0) + 1;
      throw new Error("The system password store is never used by a test of the command line.");
    }
  }
  const standIn = new Module(keyringPath);
  standIn.filename = keyringPath;
  standIn.loaded = true;
  standIn.exports = { AsyncEntry: RefusedEntry, Entry: RefusedEntry };
  fromLibrary.cache[keyringPath] = standIn;
}
