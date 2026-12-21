import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const smoke = join(import.meta.dirname, "smoke.mjs");

describe("packaged citation helper", () => {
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
