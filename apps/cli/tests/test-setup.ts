/**
 * This package's test set-up (FR-1270), run before every test file (vitest.config.ts `setupFiles`): no test of
 * the command line ever reads or writes the real password store in its own process. As the service's (R297 e).
 *
 *  - Every test starts with the library's in-memory secret store (its own test seam, `useMemorySecrets`), and gets
 *    it back after each test whatever the test did; a test that needs "no store available", or a store with a key,
 *    sets that itself.
 *  - The system keyring's native module is replaced by a stand-in that refuses and counts every use
 *    (refused-keyring.ts). A test during which the OS backend was reached fails, so a key saved on a developer's
 *    computer can never be read or replaced by a test.
 *
 * A command line a test starts as its own process is not covered here: it gets its store from ao-child.ts.
 */
import { afterEach, beforeEach } from "vitest";
import { useMemorySecrets } from "../../../packages/library/src/secrets-testing.js";
import { keyringSeen, plantRefusedKeyring } from "./refused-keyring.js";

plantRefusedKeyring();

beforeEach(() => {
  useMemorySecrets();
});

// Registered first, so it runs after the test file's own afterEach hooks (which may restore the OS backend).
afterEach(() => {
  const reached = keyringSeen.__aoKeyringReached ?? 0;
  keyringSeen.__aoKeyringReached = 0;
  useMemorySecrets();
  if (reached > 0) throw new Error(`This test reached the system password store (${reached} time(s)); tests use the in-memory store.`);
});
