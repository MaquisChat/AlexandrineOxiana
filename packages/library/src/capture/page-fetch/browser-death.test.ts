import { execFileSync, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it } from "vitest";
import { momentOf } from "../../working-copies.js";
import { pageWorkRoot, sweepPageWork } from "./work.js";

// Renderers may lack the profile argument. Include the whole detached group,
// ignoring zombies (no live process or open descriptors). Never log command lines.
function liveBrowserProcesses(leader: number, work: string) {
  let ps: string;
  try {
    ps = execFileSync("/bin/ps", ["-Aww", "-o", "pid=,pgid=,stat=,command="], {
      encoding: "utf8", maxBuffer: 16 * 1024 * 1024, stdio: "pipe",
    });
  } catch {
    // execFileSync errors can include partial output from unrelated processes.
    throw Error("Could not inspect browser processes");
  }
  const live: number[] = [];
  let ownsProfile = false;
  for (const line of ps.split("\n")) {
    const fields = /^\s*(\d+)\s+(\d+)\s+(\S+)/.exec(line);
    if (!fields || fields[3]!.startsWith("Z")) continue;
    const pid = Number(fields[1]);
    const inGroup = Number(fields[2]) === leader;
    if (pid === leader && inGroup && line.includes("--user-data-dir=" + join(work, "profile"))) ownsProfile = true;
    if (pid === leader || inGroup || line.includes(work)) live.push(pid);
  }
  return { live, ownsProfile };
}

it.runIf(process.env.AO_PAGE_BROWSER_BIN && process.env.AO_TEST_PAGE_LOOPBACK === "1")(
  "SIGKILL of the service closes the browser pipe before a keyless startup sweep removes the work folder",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "ao-service-death-"));
    const root = pageWorkRoot(dir);
    const service = fork(new URL("./browser-death.fixture.ts", import.meta.url), [dir], { execArgv: ["--import", "tsx"] });
    const exited = once(service, "exit");
    try {
      const [leader] = await Promise.race([
        once(service, "message"),
        exited.then(() => { throw Error("Service exited before the fixture loaded"); }),
      ]);
      expect(leader).toBeGreaterThan(1);
      const names = readdirSync(root);
      expect(names).toHaveLength(1);
      expect(names[0]).toMatch(new RegExp("^" + service.pid + "-"));
      const work = join(root, names[0]!);
      expect(readFileSync(join(work, "browser.pid"), "utf8")).toBe(String(leader));
      // What a sweep knows as the app's own, also without the marker (FR-999): Chromium adds nothing beside it.
      expect(readdirSync(work).sort()).toEqual([".ao-page-work", "browser.pid", "home", "profile", "started", "tmp"]);
      expect(readFileSync(join(work, "started"), "utf8")).toBe(await momentOf(service.pid!));
      const unmarked = join(root, service.pid + "-" + randomUUID());
      mkdirSync(unmarked, { mode: 0o700 });
      const keep = join(unmarked, "keep");
      writeFileSync(keep, "unrelated");
      const before = liveBrowserProcesses(leader, work);
      expect(before.ownsProfile).toBe(true);
      expect(before.live.length).toBeGreaterThan(1);

      const start = performance.now();
      expect(service.kill("SIGKILL")).toBe(true);
      expect(await exited).toEqual([null, "SIGKILL"]);
      let remaining = liveBrowserProcesses(leader, work).live;
      while (remaining.length && performance.now() - start < 5000) {
        await delay(25);
        remaining = liveBrowserProcesses(leader, work).live;
      }
      expect(remaining).toEqual([]);
      expect(performance.now() - start).toBeLessThan(5000);

      expect(readFileSync(join(work, ".ao-page-work"), "utf8")).toBe(work);
      const sweep = await sweepPageWork(root);
      expect(existsSync(work)).toBe(false);
      expect(sweep).toEqual({ removed: 1, killed: 0 });
      expect(readFileSync(keep, "utf8")).toBe("unrelated");
    } finally {
      if (service.connected) service.disconnect();
      await exited;
      await sweepPageWork(root);
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
