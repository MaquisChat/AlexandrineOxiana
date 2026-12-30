/**
 * FR-1270: no test of the command line ever reads the real password store in its own process. This package's test
 * set-up (tests/test-setup.ts, in vitest.config.ts) gives every test the library's in-memory store by default, and
 * watches the system keyring's module: reaching it fails the test. This file installs nothing itself.
 */
import { describe, expect, it } from "vitest";
import { SecretStoreUnavailableError, getSecret, setSecret } from "@ao/library";
import { _setSecretBackend } from "../../../packages/library/src/secrets.js";

const seen = globalThis as { __aoKeyringReached?: number };

describe("the command line's tests and the password store (FR-1270)", () => {
  it("a test file that installs no store gets the in-memory one", async () => {
    expect(await getSecret("zotero-api-key")).toBeNull();
    await setSecret("zotero-api-key", "zk-made-up-0001");
    expect(await getSecret("zotero-api-key")).toBe("zk-made-up-0001");
  });

  it("each test starts afresh: nothing kept from the test before", async () => {
    expect(await getSecret("zotero-api-key")).toBeNull();
  });

  it("the system keyring is never reached: its module is a stand-in that refuses and is counted (the set-up fails such a test)", async () => {
    expect(seen.__aoKeyringReached).toBe(0);
    _setSecretBackend(null); // the OS backend, as a careless test's restore() would leave it
    await expect(getSecret("zotero-api-key")).rejects.toThrow(SecretStoreUnavailableError);
    await expect(setSecret("zotero-api-key", "zk-made-up-0002")).rejects.toThrow(SecretStoreUnavailableError);
    expect(seen.__aoKeyringReached).toBe(2);
    // Cleared here, so that these deliberate reaches do not fail the test in the set-up's afterEach.
    seen.__aoKeyringReached = 0;
  });

  // The enforcing half, by its effect: this test's body cannot fail (it expects nothing), so it fails only when
  // the set-up's afterEach fails it; were that taken out, `fails` would turn the passing test red.
  it.fails("a test that reaches the system keyring and says nothing is failed by the set-up", async () => {
    _setSecretBackend(null);
    await getSecret("zotero-api-key").catch(() => undefined);
  });

  it("and the test after it starts clean: the count at nought, the in-memory store back", async () => {
    expect(seen.__aoKeyringReached).toBe(0);
    expect(await getSecret("zotero-api-key")).toBeNull();
  });
});
