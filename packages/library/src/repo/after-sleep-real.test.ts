/**
 * FR-1151, a check by hand: two real programs with real clocks; one stands still (SIGSTOP) for more than two minutes
 * while the other takes the library over. It takes over four minutes, so it runs only when asked: AO_TEST_REAL_SLEEP=1.
 */
import { spawn } from "node:child_process";
import { join } from "node:path";
import { verifyChain, type AuditEvent } from "@ao/core";
import { expect, it } from "vitest";
import { OPEN_GOV, makeKit, makeProject } from "../export/test-kit.js";
import { AuditStore } from "./audit-store.js";

type Said = Record<string, unknown>;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function computer(root: string, tmp: string, id: string, pid: string) {
  const child = spawn(process.execPath, ["--import", "tsx", join(import.meta.dirname, "sleep-test-child.ts"), root, join(tmp, `cfg-${id}`), id, pid], { stdio: ["pipe", "pipe", "inherit"] });
  const out: Said[] = [];
  let rest = "";
  child.stdout.on("data", (d) => {
    const lines = (rest + String(d)).split("\n");
    rest = lines.pop()!;
    for (const l of lines) out.push(JSON.parse(l) as Said);
  });
  const until = async (word: string): Promise<Said> => {
    for (;;) {
      const o = out.find((x) => word in x);
      if (o) return o;
      await wait(20);
    }
  };
  return { child, out, until, say: (word: string) => child.stdin.write(`${word}\n`) };
}

it.runIf(process.env.AO_TEST_REAL_SLEEP === "1").each([["still has it open", false], ["closed it again", true]])("a program that stood still, and another that %s: nothing is saved after waking", async (_name, closed) => {
  const kit = await makeKit("ao-1151r-", { clock: () => new Date() } as never);
  const p = await makeProject(kit, OPEN_GOV, false, "P1");
  const root = kit.lib.root;
  await kit.lib.close();
  const A = computer(root, kit.tmp, "A", p.id);
  let B: typeof A | undefined;
  try {
    await A.until("open");
    A.say("go");
    await A.until("saved");
    A.child.kill("SIGSTOP");
    await wait(125_000);
    B = computer(root, kit.tmp, "B", p.id);
    expect(await B.until("open")).toEqual({ open: "read-write" });
    B.say("one");
    expect(await B.until("one")).toEqual({ one: "saved" });
    if (closed) {
      B.say("end");
      await B.until("closed");
    }
    const woke = Date.now();
    A.child.kill("SIGCONT");
    const refused = await A.until("refused");
    const events = (await AuditStore.read(join(root, p.folder, "audit"))).filter((e): e is AuditEvent => e !== null);
    expect([A.out.filter((x) => x.saved !== undefined && Number(x.at) > woke), refused.refused]).toEqual([[], "ReadOnlyLibraryError"]);
    expect([verifyChain(events).ok, new Set(events.map((e) => e.seq)).size]).toEqual([true, events.length]);
  } finally {
    A.child.kill("SIGKILL");
    B?.child.kill("SIGKILL");
  }
}, 200_000);
