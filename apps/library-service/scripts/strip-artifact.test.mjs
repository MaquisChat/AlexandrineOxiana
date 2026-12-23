import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { jobLauncherPath } from "../../../packages/library/src/resources.js";

function staged() {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "strip 中 ")));
  onTestFinished(() => rmSync(tmp, { recursive: true, force: true }));
  const app = join(tmp, "service");
  mkdirSync(join(app, "workers"), { recursive: true });
  writeFileSync(join(app, "service.mjs"), 'throw new Error("fixture reached service");');
  writeFileSync(join(app, "workers/helper-host.mjs"), 'process.stdout.write("bad hello");');
  writeFileSync(join(app, "build-info.json"), JSON.stringify({ packages: [], external: [], stubs: [], neverLoaded: [] }));
  if (process.platform === "linux" || process.platform === "darwin") {
    copyFileSync(jobLauncherPath(), join(app, "ao-job-launcher"));
  }
  const run = (...args) => spawnSync(process.execPath, [
    join(import.meta.dirname, "smoke.mjs"), "--artifact", app, ...args,
  ], { env: { ...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp }, encoding: "utf8" });
  return { app, run };
}

it("rejects a supplied service missing its cleaner before copying or building anything", () => {
  const { run } = staged();
  const result = run();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("workers/html-strip-worker.mjs");
  expect(result.stdout).not.toMatch(/building|copied to/);
});

it("checks the relocated cleaner before starting the service and restores the copy on failure", () => {
  const { app, run } = staged();
  writeFileSync(join(app, "workers/html-strip-worker.mjs"), "// fixture");
  const result = run();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("standalone HTML cleaner");
  expect(result.stdout).not.toContain("starting:");
  const copy = result.stdout.match(/^smoke: copied to (.+)$/m)?.[1];
  expect(copy).toBeTruthy();
  expect(copy).not.toBe(app);
  for (const name of ["helper-host.mjs", "html-strip-worker.mjs"]) {
    expect(readFileSync(join(copy, "workers", name), "utf8")).toBe(readFileSync(join(app, "workers", name), "utf8"));
  }
  const unguarded = run("--no-guard");
  expect(unguarded.stderr).toContain("fixture reached service");
});
