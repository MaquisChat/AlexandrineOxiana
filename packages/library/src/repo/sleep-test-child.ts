/** Test-only (after-sleep-real.test.ts): one real computer with real clocks and timers, which saves as fast as it can once told to. */
import type { Deps } from "../deps.js";
import { KeyRing } from "../crypto/keys.js";
import { openLibrary } from "../library.js";
import { importChange } from "./repo.js";
import { openTestRepo } from "./testing.js";

const [root, appConfigDir, id, pid] = process.argv.slice(2) as [string, string, string, string];
const STORE = { action: "store" as const, store: { identifiable: false, hasLocation: false } };
const say = (o: unknown) => process.stdout.write(`${JSON.stringify(o)}\n`);
const deps: Deps = { clock: () => new Date(), deviceId: `dev-${id}`, hostname: `host-${id}`, pid: process.pid, isPidAlive: () => true, appConfigDir, settleMs: 200 };

const lib = await openLibrary(root, deps, {});
const repo = await openTestRepo(lib, new KeyRing(), { tz: "UTC", actor: id, scryptN: 1024 });
say({ open: lib.mode });

const save = (what: string, lines: number) =>
  importChange(repo, pid, STORE, async (ops) => {
    for (let i = 0; i < lines; i++) await ops.tx.appendLine(`${repo.getProject(pid).folder}/Sources/lines.jsonl`, `${what}.${i}`);
    ops.tx.record("project", pid, { note: "" }, { note: what });
  }, { op: "test.note" });

async function told(word: string): Promise<void> {
  if (word === "one") say({ one: await save(`${id}-one`, 0).then(() => "saved", (e: Error) => e.name) });
  else if (word === "end") {
    await lib.close();
    say({ closed: id });
    process.exit(0);
  } else
    for (let n = 1; ; n++) {
      const refused = await save(`${id}${n}`, 5).then(() => undefined, (e: Error) => e.name);
      say(refused ? { refused, at: Date.now() } : { saved: n, at: Date.now() });
      if (refused) return;
      await new Promise((r) => setImmediate(r));
    }
}
process.stdin.on("data", (d) => void told(String(d).trim()));
