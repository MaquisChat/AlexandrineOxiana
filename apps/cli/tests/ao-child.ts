/**
 * How a test of this package starts the command line as its own process (FR-1270). The only place in the tests
 * that names the entry point as a file to start; cli-spawn-secrets.test.ts holds the test files to it.
 *
 * The child gets tests/memory-secrets.mts before anything else of ours: its keys live in its own memory (or, when
 * the test sets AO_TEST_SECRET_STORE to "none", it is a computer without a password store), never in the
 * machine's real store. The preload stands in Node's arguments, not in NODE_OPTIONS: a test's own NODE_OPTIONS
 * would replace it, and the media worker the command line starts would inherit it.
 */
import { fileURLToPath } from "node:url";

/** The command line's entry point. */
export const AO_ENTRY = fileURLToPath(new URL("../src/index.ts", import.meta.url));
const MEMORY_SECRETS = new URL("./memory-secrets.mts", import.meta.url).href;

/**
 * Node's arguments for a spawned command line, up to and with the entry point; the command's own arguments
 * follow. `preloads` are `file:` hrefs of further modules to load first, in this order, after the memory store.
 */
export function aoNodeArgs(...preloads: string[]): string[] {
  return ["--import", "tsx", "--import", MEMORY_SECRETS, ...preloads.flatMap((p) => ["--import", p]), AO_ENTRY];
}
