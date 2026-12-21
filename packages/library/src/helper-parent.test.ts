import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const standin = fileURLToPath(new URL("../tests/fixtures/helper/parent.mjs", import.meta.url));

// A Linux subreaper (or init) adopts these children when their parent exits. Do
// not mistake a zombie awaiting collection for a process still doing work.
function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    if (process.platform === "linux") {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      return stat[stat.lastIndexOf(")") + 2] !== "Z";
    }
    return true;
  } catch (error) {
    return !["ENOENT", "ESRCH"].includes((error as NodeJS.ErrnoException).code ?? "");
  }
}

it.skipIf(process.platform === "win32").each([
  "clean", "forced", "natural", "startup", "loading", "input", "output", "idle",
])("reaps helpers when the service ends during %s", async (phase) => {
  const run = spawnSync(process.execPath, ["--import", "tsx", standin, phase], {
    env: { NODE_ENV: "test", NODE_V8_COVERAGE: undefined },
    encoding: "utf8", timeout: 20_000, killSignal: "SIGKILL",
  });
  const pids = Array.from(run.stdout.matchAll(/^PID (\d+)$/gm), (match) => Number(match[1]));
  const service = phase === "clean" || phase === "forced";
  try {
    expect(run.error).toBeUndefined();
    expect(run.stderr).toBe("");
    expect(pids).toHaveLength(service ? 2 : 1);
    expect(run.stdout).toContain("reached " + phase + "\n");
    if (phase === "clean" || phase === "natural") expect(run.status).toBe(0);
    else expect(run.signal).toBe("SIGKILL"); // the stand-in, not a requirement on its children
    if (service || phase === "natural") {
      // The stand-in throws on the first kill in the service cases. The second
      // must still be attempted. These observations happen in the exit turn.
      for (const pid of pids) expect(run.stdout).toContain("kill " + pid + "\n");
      expect(run.stdout).toContain("admission closed\n");
    } else {
      expect(run.stdout).not.toContain("kill ");
    }
    if (phase === "input" && running(pids[0]!)) {
      // A stopped reader may need resuming to observe EOF on a non-Linux host.
      try { process.kill(pids[0]!, "SIGCONT"); } catch { /* already gone */ }
    }
    const until = Date.now() + 5_000;
    while (pids.some(running) && Date.now() < until) await sleep(20);
    expect(pids.filter(running)).toEqual([]);
  } finally {
    for (const pid of pids) if (running(pid)) {
      try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
    }
  }
});
