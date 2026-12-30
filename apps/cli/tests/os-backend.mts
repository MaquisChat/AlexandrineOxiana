/**
 * Preloaded (`--import`) into a spawned command line by cli-spawn-secrets.test.ts (FR-1270), after the memory
 * preload, for one reading run only: the child's code puts the library's OS backend back, as a careless restore
 * would. With the keyring's stand-in planted (tests/refused-keyring.ts) the child still finds "no store". On this
 * machine a real keyring without a running store ends the same way, so the test is told how often the stand-in
 * was reached: the count, and nothing else, is written at the child's end to the file the test's own variable
 * AO_TEST_KEYRING_MARK names. The variable is read here only, never by the program.
 */
import { writeFileSync } from "node:fs";
import { _setSecretBackend } from "../../../packages/library/src/secrets.js";
import { keyringSeen } from "./refused-keyring.js";

const mark = process.env.AO_TEST_KEYRING_MARK;
if (mark === undefined) throw new Error("AO_TEST_KEYRING_MARK must name the file for the count.");
_setSecretBackend(null);
process.on("exit", () => writeFileSync(mark, String(keyringSeen.__aoKeyringReached ?? "not planted")));
