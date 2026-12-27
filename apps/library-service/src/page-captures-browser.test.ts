import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi, type MockInstance } from "vitest";
import { checkBrowserBeforeStart, deviceDeps, pageWorkRoot } from "@ao/library";
import { fetchPage, PageFetchEnded } from "../../../packages/library/src/capture/page-fetch/fetch.js";
import { OPEN_GOV, PASS } from "../../../packages/library/src/export/test-kit.js";
import { createService } from "./server.js";

// Include renderers without profile arguments and ignore zombies, which hold no files.
// Never report unrelated command lines, even on a ps failure.
function liveProcesses(leader: number, work: string) {
  let ps: string;
  try {
    ps = execFileSync("/bin/ps", ["-Aww", "-o", "pid=,pgid=,stat=,command="], {
      encoding: "utf8", stdio: "pipe", timeout: 10_000, maxBuffer: 16 * 1024 * 1024,
    });
  } catch {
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

/**
 * The processes left, asked for up to 5 seconds. The kernel ends a killed group a little after the signal (FR-1179). The wait
 * holds this thread: the event loop has no turn, so nothing that the app does later can be what ended them.
 */
function leftAfterKill(leader: number, work: string): number[] {
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  const until = performance.now() + 5000;
  let { live } = liveProcesses(leader, work);
  while (live.length && performance.now() < until) {
    Atomics.wait(sleeper, 0, 0, 20);
    ({ live } = liveProcesses(leader, work));
  }
  return live;
}

describe.runIf(process.env.AO_PAGE_BROWSER_BIN && process.env.AO_TEST_PAGE_LOOPBACK === "1")("a pending page in a sealed project", () => {
  it.each(["lock", "close", "quit", "stop"])("%s removes the browser and its folder synchronously without publishing", async (action) => {
    const tmp = await mkdtemp(join(tmpdir(), "ao-capture-"));
    const token = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
    const deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
    const svc = await createService({ token, deps, worker: null, logLevel: "silent" });
    let kill: MockInstance<typeof process.kill> | undefined;
    const site = createServer(); // Observe the request, but never send headers or a body.
    try {
      const created = await svc.app.inject({
        method: "POST", url: "/libraries", headers: { authorization: "Bearer " + token },
        payload: { path: join(tmp, "Lib"), name: "Lib" },
      });
      expect(created.statusCode).toBe(200);
      const session = svc.state.requireSession();
      const { project } = await session.repo.createProject({
        name: "Sealed", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: PASS },
      });
      const slot = svc.state.pageCaptures;
      const workRoot = pageWorkRoot(deps.appConfigDir);
      const check = await checkBrowserBeforeStart(tmp, process.env);
      if (!check.ok) throw Error(check.code);

      site.listen(0, "127.0.0.1");
      await once(site, "listening");
      const address = site.address();
      if (!address || typeof address === "string") throw Error("Expected a local fixture");
      const url = "http://127.0.0.1:" + address.port + "/pending";
      const request = once(site, "request", { signal: AbortSignal.timeout(10_000) });
      const publish = vi.fn();
      let outcome!: Promise<PageFetchEnded>;
      const id = slot.start(session, project.id, (stop) => {
        // Return the expected failure as a result so publication would be observable.
        outcome = fetchPage(url, { found: check.found, workRoot, allowLoopback: true, stop }).then(
          () => { throw Error("Unexpected page response"); },
          (error) => {
            if (!(error instanceof PageFetchEnded)) throw error;
            return error;
          },
        );
        return outcome;
      }, publish);
      const [req] = await Promise.race([request, outcome.then(error => { throw error; })]);
      expect(req.url).toBe("/pending");
      slot.stop(id + "x");
      expect(slot.running()?.captureId).toBe(id);
      const names = readdirSync(workRoot);
      expect(names).toHaveLength(1);
      const work = join(workRoot, names[0]!);
      const leader = Number(readFileSync(join(work, "browser.pid"), "utf8"));
      const before = liveProcesses(leader, work);
      expect(before.ownsProfile).toBe(true);
      expect(before.live.length).toBeGreaterThan(1);

      kill = vi.spyOn(process, "kill"); // It still kills.
      const start = performance.now();
      const ending = action === "lock" ? session.repo.lockProject(project.id)
        : action === "close" ? svc.state.closeLibrary()
        : action === "quit" ? svc.close() : slot.stop(id);
      const called = performance.now() - start;
      // No await or event-loop turn between the call and these checks. The signal has gone to the whole group: without it the
      // browser would also end, a little later, because its pipe is closed.
      expect(kill.mock.calls).toContainEqual([-leader, "SIGKILL"]);
      expect(existsSync(work)).toBe(false);
      expect(slot.running()).toBeUndefined();
      expect(leftAfterKill(leader, work)).toEqual([]);
      const settling = performance.now();
      const [failure] = await Promise.all([outcome, ending]);
      expect(called + performance.now() - settling).toBeLessThan(1000);
      expect(failure.end).toBe(action === "lock" ? "locked" : action === "stop" ? "stopped" : "closed");
      expect(publish).not.toHaveBeenCalled();
    } finally {
      kill?.mockRestore();
      site.close();
      site.closeAllConnections();
      await svc.close();
      await rm(tmp, { recursive: true, force: true });
    }
  });
});
