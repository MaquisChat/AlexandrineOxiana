/**
 * Preloaded (`--import`) into every command line a test of this package starts (tests/ao-child.ts, FR-1270): the
 * child never reaches the machine's real password store.
 *
 *  - The system keyring's native module is replaced by a stand-in that refuses (tests/refused-keyring.ts), so even
 *    with the library's OS backend put back the child finds "no store".
 *  - The child's keys live in its own memory and are gone with it. When the test's own variable
 *    AO_TEST_SECRET_STORE is exactly "none", the child is a computer without a password store instead. Any other
 *    value ends the child at once: it never runs with a store nobody chose. Some tests hand the runner's whole
 *    environment on, so a shell that sets the variable to something else makes their children end so; that is
 *    meant. The variable is read here only, never by the program.
 *
 * No key is written here, and nothing goes to disk or to the child's output.
 */
import { useMemorySecrets, useNoSecretStore } from "../../../packages/library/src/secrets-testing.js";
import { plantRefusedKeyring } from "./refused-keyring.js";

plantRefusedKeyring();
const store = process.env.AO_TEST_SECRET_STORE;
if (store === undefined) useMemorySecrets();
else if (store === "none") useNoSecretStore();
else throw new Error("AO_TEST_SECRET_STORE may only be unset or “none”.");
