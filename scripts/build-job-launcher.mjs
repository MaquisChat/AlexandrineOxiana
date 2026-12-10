// Source installs and service bundles each build a launcher with the host toolchain.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform === "linux" || process.platform === "darwin") {
  const library = fileURLToPath(new URL("../packages/library/", import.meta.url));
  const out = resolve(process.argv[2] ?? join(library, "build"));
  mkdirSync(out, { recursive: true });
  const temp = mkdtempSync(join(out, ".ao-job-launcher-"));
  const binary = join(temp, "ao-job-launcher");
  try {
    const arch = process.platform === "darwin" ? ["-arch", process.arch === "x64" ? "x86_64" : process.arch] : [];
    execFileSync("/usr/bin/cc", [...arch, "-O2", join(library, "native/launch-job.c"), "-o", binary], {
      env: { ...process.env, TMPDIR: temp }, stdio: "inherit",
    });
    chmodSync(binary, 0o755);
    renameSync(binary, join(out, "ao-job-launcher"));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
