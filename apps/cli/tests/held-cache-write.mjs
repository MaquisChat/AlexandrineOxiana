/**
 * Preloaded (`--import`) into a spawned `ao` by lookup-cache-close.test.ts. Every metadata lookup is answered here
 * (no result; no host is reached) and the first lookup cache file is held at its final rename until the test says
 * "release"; the test is told "held", then whether the library's lock was there just before and just after the rename.
 */
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import { MockAgent, setGlobalDispatcher } from "../../../packages/library/node_modules/undici/index.js";

const agent = new MockAgent();
agent.disableNetConnect();
agent.get(/.*/).intercept({ path: () => true, method: () => true }).reply(200, { results: [] }).persist();
setGlobalDispatcher(agent);

const lookups = join(process.env.AO_LIBRARY, ".cache", "lookups");
const lock = join(process.env.AO_LIBRARY, ".lock");
const rename = fs.rename;
let held = false;
fs.rename = async (from, to) => {
  if (held || dirname(String(to)) !== lookups) return rename(from, to);
  held = true;
  const released = new Promise((r) => process.once("message", r));
  process.send("held");
  await released;
  const before = existsSync(lock);
  await rename(from, to);
  process.send({ before, after: existsSync(lock) });
};
syncBuiltinESMExports();
