import { execFileSync, spawnSync, type StdioOptions } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jobLauncherPath } from "./resources.js";

const linux = process.platform === "linux";
describe.runIf(linux || process.platform === "darwin")("POSIX job launcher", () => {
  const launcher = jobLauncherPath();
  let dir: string, probe: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "helper 中 "));
    probe = join(dir, "probe");
    execFileSync("/usr/bin/cc", [join(import.meta.dirname, "../tests/fixtures/helper-launch.c"), "-o", probe]);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  function probeStdio(status: "pipe" | "ignore") {
    const stdio: Exclude<StdioOptions, string> = Array(146).fill("ignore");
    stdio[0] = stdio[1] = stdio[2] = "pipe";
    stdio[3] = status;
    stdio[142] = stdio[145] = 1;
    return stdio;
  }

  function run(exe: string, args: string[]) {
    const p = spawnSync(exe, args, { stdio: probeStdio("pipe"), encoding: "utf8" });
    expect(p.error).toBeUndefined();
    expect(p.stderr).toBe("");
    expect(p.status).toBe(127);
    return p;
  }

  function checkHelper(exe: string) {
    const p = run(exe, ["--helper", String(process.pid), probe, "two words"]);
    expect(p.output[3]).toBe("");
    expect(p.stdout).toBe(`${p.pid} ${process.pid} 1 1 ${Number(linux)}\n`);
  }

  it("keeps the PID and pipes, closes other descriptors, zeroes both core limits and sets Linux parent death", () => {
    checkHelper(launcher);
  });

  it.runIf(linux)("closes high descriptors even without close_range", () => {
    const fallback = join(dir, "fallback");
    execFileSync("/usr/bin/cc", ["-I", join(import.meta.dirname, "../native"), "-x", "c", "-", "-o", fallback], {
      input: '#define _GNU_SOURCE\n#include <sys/syscall.h>\n#undef SYS_close_range\n#include "launch-job.c"\n',
    });
    checkHelper(fallback);
  });

  it("reports a wrong or malformed parent and exec failures only on fd 3, with no shell fallback", () => {
    const pid = String(process.pid);
    const text = join(dir, "no-shebang");
    writeFileSync(text, "echo unintended shell\n", { mode: 0o700 });
    for (const args of [
      [], [pid], [pid, "sh", "-c", "exit 0"], [pid, text], [pid, join(dir, "missing")],
      ...[String(process.pid + 1), "0", "", `+${pid}`, `0${pid}`, `${pid}.`, "9".repeat(64)].map(
        (id) => [id, probe, "two words"],
      ),
    ]) {
      const p = run(launcher, ["--helper", ...args]);
      expect(p.output[3]).toBe("!");
      expect(p.stdout).toBe("");
    }
  });

  it("detects inherited descriptors when the launcher is bypassed", () => {
    const leaked = spawnSync(probe, ["two words"], { stdio: probeStdio("ignore") });
    expect(leaked.status).toBe(3);
  });

  it("preserves the media command, limits, descriptors and ordinary exit code 127", () => {
    const direct = spawnSync(probe, ["--reference"], { stdio: probeStdio("ignore"), encoding: "utf8" });
    expect(direct.status).toBe(127);
    const p = run(launcher, [probe, "two words"]);
    expect(p.output[3]).toBe("");
    expect(p.stdout).toBe(direct.stdout.replace(String(direct.pid), String(p.pid)));
  });
});
