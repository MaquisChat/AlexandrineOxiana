import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { jobLauncherPath } from "../../../packages/library/src/resources.js";
import { instrument } from "./citation-smoke.mjs";

const smoke = join(import.meta.dirname, "smoke.mjs");

const posix = process.platform === "linux" || process.platform === "darwin";
function fixtureStdio() {
  const stdio = ["pipe", "pipe", "pipe"];
  if (posix) {
    // Supply the launcher status pipe and both descriptors checked by the smoke probe.
    stdio.push("pipe", ...Array(142).fill("ignore"));
    stdio[142] = stdio[145] = 1;
  }
  return stdio;
}

const workerOf = { cite: "citation-sandbox-worker.mjs", strip: "html-strip-worker.mjs", page: "page-text-worker.mjs" };
const noCode = "--disallow-code-generation-from-strings";

describe("packaged helpers", () => {
  it.each(["cite", "strip", "page"])("checks the %s host and worker under Node permissions and catches missing restrictions", (kind) => {
    const cite = kind === "cite";
    const app = realpathSync(mkdtempSync(join(tmpdir(), "smoke 中 ")));
    const workers = join(app, "workers");
    try {
      mkdirSync(workers);
      if (cite) {
        mkdirSync(join(app, "node_modules", "citeproc"), { recursive: true });
        writeFileSync(join(app, "package.json"), "{}");
        writeFileSync(join(app, "node_modules", "citeproc", "index.js"), "");
      }
      if (kind === "page") {
        for (const name of ["jsdom", "@mozilla/readability"]) {
          mkdirSync(join(app, "node_modules", name), { recursive: true });
          writeFileSync(join(app, "node_modules", name, "index.js"), "");
        }
      }
      const host = join(workers, "helper-host.mjs");
      const worker = join(workers, workerOf[kind]);
      const heap = join(workers, "heap.txt");
      writeFileSync(heap, "512");
      const input = join(workers, "input.json");
      const given = {
        cite: { styleXml: "fixture", citeprocFrom: join(app, "package.json") }, strip: { html: "fixture" }, page: undefined,
      };
      writeFileSync(input, JSON.stringify({ workerData: given[kind] }));
      writeFileSync(host, `
        import { readFileSync } from "node:fs";
        import { Worker } from "node:worker_threads";
        new Worker(process.argv[3], {
          ...JSON.parse(readFileSync("input.json", "utf8")),
          resourceLimits: { maxOldGenerationSizeMb: Number(readFileSync("heap.txt", "utf8")) },
        });
      `);
      writeFileSync(worker, 'console.log("probe finished")');
      const restore = instrument(app, process.pid, kind);
      const program = posix ? jobLauncherPath() : process.execPath;
      const prefix = posix ? ["--helper", String(process.pid), process.execPath] : [];
      const stdio = fixtureStdio();
      const own = kind === "page" ? [] : [noCode];
      const run = (extra = [], mode = kind, code = own) => spawnSync(program, [
        ...prefix,
        "--permission", "--allow-fs-read=" + app, "--allow-worker", "--disable-warning=SecurityWarning",
        ...code, ...extra,
        host, mode, worker, "512", ...(cite ? [join(app, "package.json")] : []),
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
      expect(run([], "other").status).toBe(1);
      // The flag against generated code is for every kind but page.
      expect(run([], kind, kind === "page" ? [noCode] : []).status).toBe(1);
      // A worker with the wrong limit, even though the host arguments are correct.
      writeFileSync(heap, "128");
      expect(run().status).toBe(1);
      writeFileSync(heap, "512");
      const wrong = {
        cite: { citeprocFrom: join(app, "package.json") }, strip: { html: "fixture", citeprocFrom: "unexpected" },
        page: { html: "given before it loaded" },
      };
      writeFileSync(input, JSON.stringify({ workerData: wrong[kind] }));
      expect(run().status).toBe(1);
      writeFileSync(input, JSON.stringify({ workerData: given[kind] }));
      expect(run().status).toBe(0);
      if (kind === "page") {
        // A package missing from the folder is not made good from outside it.
        rmSync(join(app, "node_modules", "jsdom"), { recursive: true });
        expect(run().status).toBe(1);
      }
      restore();
      expect(run().status).toBe(0);
    } finally {
      rmSync(app, { recursive: true, force: true });
    }
  });

  it("rejects an unknown instrument kind without editing the disposable host", () => {
    const app = realpathSync(mkdtempSync(join(tmpdir(), "kind ")));
    try {
      const workers = join(app, "workers");
      mkdirSync(workers);
      const host = join(workers, "helper-host.mjs");
      writeFileSync(host, "original");
      writeFileSync(join(workers, "citation-sandbox-worker.mjs"), "");
      writeFileSync(join(workers, "html-strip-worker.mjs"), "");
      writeFileSync(join(workers, "page-text-worker.mjs"), "");
      expect(() => instrument(app, process.pid, "other")).toThrow();
      expect(readFileSync(host, "utf8")).toBe("original");
    } finally {
      rmSync(app, { recursive: true, force: true });
    }
  });

  it("separates observed PIDs and refuses mixed, unknown or overprivileged launches", () => {
    const app = realpathSync(mkdtempSync(join(tmpdir(), "observe 中 ")));
    const report = join(app, "pids");
    try {
      // Isolate the preloader's global spawn replacement and its inherited descriptors.
      const fixture = `
        import assert from "node:assert/strict";
        import childProcess from "node:child_process";
        import { join } from "node:path";
        import { observeCitations } from ${JSON.stringify(new URL("./citation-smoke.mjs", import.meta.url).href)};
        const [, app, report] = process.argv;
        let pid = 40;
        childProcess.spawn = () => ({pid: ++pid});
        observeCitations(app, report);
        const posix = ${posix};
        const file = posix ? join(app, "ao-job-launcher") : process.execPath;
        const cwd = join(app, "workers");
        const opts = {
          cwd, windowsHide: true, shell: false, detached: false,
          stdio: Array(posix ? 4 : 3).fill("pipe"),
          env: { LANG: "C.UTF-8", TZ: "UTC", AO_HELPER_PARENT: String(process.pid), NODE_V8_COVERAGE: undefined },
        };
        const flags = [
          ...(posix ? ["--helper", String(process.pid), process.execPath] : []),
          "--permission", "--allow-fs-read=" + app, "--allow-worker", "--disable-warning=SecurityWarning",
        ];
        const noCode = "--disallow-code-generation-from-strings";
        const host = join(cwd, "helper-host.mjs");
        const anchor = join(app, "package.json");
        const citation = join(cwd, "citation-sandbox-worker.mjs");
        const cleaner = join(cwd, "html-strip-worker.mjs");
        const reader = join(cwd, "page-text-worker.mjs");
        const cite = [host, "cite", citation, "512", anchor];
        const strip = [host, "strip", cleaner, "512"];
        const page = [host, "page", reader, "512"];
        for (const args of [[noCode, ...cite], [noCode, ...strip], page]) childProcess.spawn(file, [...flags, ...args], opts);
        for (const bad of [
          cite, strip, [noCode, ...page], ["--allow-child-process", ...page], [...page, anchor],
          [host, "page", cleaner, "512"], [host, "page", reader, "256"], [host, "strip", reader, "512"],
        ]) assert.throws(() => childProcess.spawn(file, [...flags, ...bad], opts));
        for (const bad of [
          [host, "other", cleaner, "512"], [host, "cite", cleaner, "512", anchor],
          [host, "strip", citation, "512"], [host, "strip", cleaner, "256"],
          [...strip, anchor], cite.slice(0, -1), ["--allow-child-process", ...strip],
        ]) assert.throws(() => childProcess.spawn(file, [...flags, noCode, ...bad], opts));
        assert.equal(pid, 43);
      `;
      const run = spawnSync(process.execPath, ["--input-type=module", "-e", fixture, app, report], {
        stdio: fixtureStdio(), encoding: "utf8",
      });
      expect(run.status, run.stderr).toBe(0);
      expect(readFileSync(report, "utf8")).toBe("41\n");
      expect(readFileSync(report + ".strip", "utf8")).toBe("42\n");
      expect(readFileSync(report + ".page", "utf8")).toBe("43\n");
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
