import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { jobLauncherPath } from "../../../packages/library/src/resources.js";
import { instrument } from "./citation-smoke.mjs";

const smoke = join(import.meta.dirname, "smoke.mjs");

describe("packaged citation helper", () => {
  it("checks both the host and worker under Node permissions and catches missing restrictions", () => {
    const app = realpathSync(mkdtempSync(join(tmpdir(), "smoke 中 ")));
    const workers = join(app, "workers");
    try {
      mkdirSync(workers);
      mkdirSync(join(app, "node_modules", "citeproc"), { recursive: true });
      writeFileSync(join(app, "package.json"), "{}");
      writeFileSync(join(app, "node_modules", "citeproc", "index.js"), "");
      const host = join(workers, "helper-host.mjs");
      const worker = join(workers, "citation-sandbox-worker.mjs");
      const heap = join(workers, "heap.txt");
      writeFileSync(heap, "512");
      writeFileSync(host, `
        import { readFileSync } from "node:fs";
        import { Worker } from "node:worker_threads";
        new Worker(process.argv[3], {
          workerData: { citeprocFrom: process.argv[5] },
          resourceLimits: { maxOldGenerationSizeMb: Number(readFileSync("heap.txt", "utf8")) },
        });
      `);
      writeFileSync(worker, 'console.log("probe finished")');
      const restore = instrument(app, process.pid);
      const posix = process.platform === "linux" || process.platform === "darwin";
      const program = posix ? jobLauncherPath() : process.execPath;
      const prefix = posix ? ["--helper", String(process.pid), process.execPath] : [];
      const stdio = ["pipe", "pipe", "pipe"];
      if (posix) {
        // Supply the launcher status pipe and both descriptors checked by the smoke probe.
        stdio.push("pipe", ...Array(142).fill("ignore"));
        stdio[142] = stdio[145] = 1;
      }
      const run = (extra = []) => spawnSync(program, [
        ...prefix,
        "--permission", "--allow-fs-read=" + app, "--allow-worker", "--disable-warning=SecurityWarning",
        "--disallow-code-generation-from-strings", ...extra,
        host, "cite", worker, "512", join(app, "package.json"),
      ], {
        cwd: workers, stdio,
        env: { LANG: "C.UTF-8", TZ: "UTC", AO_HELPER_PARENT: String(process.pid), NODE_V8_COVERAGE: undefined },
        encoding: "utf8",
      });
      const good = run();
      expect(good.status, good.stderr).toBe(0);
      if (posix) expect(good.output[3]).toBe("");
      expect(good.stdout.trim()).toBe("probe finished");
      expect(run(["--allow-fs-write=" + app]).status).toBe(1);
      // A worker with the wrong limit, even though the host arguments are correct.
      writeFileSync(heap, "128");
      expect(run().status).toBe(1);
      restore();
      expect(run().status).toBe(0);
    } finally {
      rmSync(app, { recursive: true, force: true });
    }
  });

  it("checks the supplied artifact for the host without rebuilding or substituting a checkout build", () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "staged 中 ")));
    try {
      writeFileSync(join(dir, "service.mjs"), 'throw new Error("unexpected launch");');
      const run = spawnSync(process.execPath, [smoke, "--no-build", "--artifact", dir], { encoding: "utf8" });
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("workers/helper-host.mjs");
      expect(run.stdout).not.toContain("building");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects a missing artifact argument before looking for a local build", () => {
    const run = spawnSync(process.execPath, [smoke, "--no-build", "--artifact"], { encoding: "utf8" });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("--artifact");
  });

  it("includes the launcher and its builder in the Linux desktop job's path filter", () => {
    const ci = readFileSync(new URL("../../../.github/workflows/ci.yml", import.meta.url), "utf8");
    const filter = ci.match(/grep -E -q '([^']*apps\/desktop\/[^']*)'/)?.[1];
    expect(filter).toBeDefined();
    const pattern = new RegExp(filter);
    expect(pattern.test("packages/library/native/launch-job.c")).toBe(true);
    expect(pattern.test("scripts/build-job-launcher.mjs")).toBe(true);
    expect(pattern.test("scripts/build-job-launcher.mjs.bak")).toBe(false);
    expect(pattern.test("docs/example.md")).toBe(false);
  });
});
