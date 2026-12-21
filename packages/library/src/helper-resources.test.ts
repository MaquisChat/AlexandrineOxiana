import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";
import { BUNDLE_LAYOUT, bundleResolver, helperHostUrl, helperReadRoots, ResourceMissingError, sourceResolver } from "./resources.js";

const tmp = new Set<string>();
function folder(): string {
  const path = mkdtempSync(join(tmpdir(), "library 測試 "));
  tmp.add(path);
  return path;
}
afterEach(() => {
  for (const path of tmp) rmSync(path, { recursive: true, force: true });
  tmp.clear();
});

it("grants the source worker and the actual citeproc from core, including its real pnpm location", () => {
  const resolver = sourceResolver();
  expect(fileURLToPath(helperHostUrl("cite"))).toBe(join(import.meta.dirname, "helper-host.mjs"));
  const anchor = resolver.citeprocRequireFrom();
  const roots = helperReadRoots("cite");
  expect(roots).toContain(realpathSync(import.meta.dirname));
  expect(roots).toContain(dirname(createRequire(anchor).resolve("citeproc/package.json")));

  // Use real permission checks. A parent directory of either package could also expose the
  // repository, other packages, or core's entire CSL collection.
  const probe = spawnSync(process.execPath, [
    "--permission", ...roots.map((root) => "--allow-fs-read=" + root),
    "--input-type=module", "-e", `
      import { createRequire } from "node:module";
      import { readFileSync } from "node:fs";
      const [, anchor, worker, ...denied] = process.argv;
      if (typeof createRequire(anchor)("citeproc").Engine !== "function") process.exit(1);
      readFileSync(worker);
      for (const file of denied) {
        try { readFileSync(file); process.exit(2); }
        catch (e) { if (e.code !== "ERR_ACCESS_DENIED") process.exit(3); }
      }
    `, anchor, fileURLToPath(resolver.sandboxWorkerUrl()),
    join(resolver.cslBundleDir(), "styles.zip"), join(import.meta.dirname, "../../../package.json"),
  ], { env: { NODE_V8_COVERAGE: undefined } });
  expect(probe.status, probe.stderr?.toString()).toBe(0);
});

function processor(root: string): string {
  const dir = join(root, "node_modules", "citeproc");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ main: "index.js" }));
  writeFileSync(join(dir, "index.js"), "module.exports = {};");
  return dir;
}

it("confines a relocated bundle's grant and host to the service directory", () => {
  const root = folder();
  mkdirSync(join(root, "workers"));
  writeFileSync(join(root, "workers/helper-host.mjs"), "");
  processor(root);
  const resolver = bundleResolver(root, { libraryVersion: "1" });
  expect(BUNDLE_LAYOUT.helperHost).toBe("workers/helper-host.mjs");
  expect(fileURLToPath(resolver.helperHostUrl("cite"))).toBe(join(realpathSync(root), "workers/helper-host.mjs"));
  expect(resolver.helperReadRoots("cite")).toEqual([realpathSync(root)]);
});

it("keeps the two installation errors distinct and never falls back to an ancestor's processor", () => {
  const parent = folder();
  processor(parent);
  const root = join(parent, "service");
  const resolver = bundleResolver(root, { libraryVersion: "1" });
  const incomplete = join(root, "node_modules", "citeproc");
  mkdirSync(incomplete, { recursive: true });
  writeFileSync(join(incomplete, "package.json"), "{}");
  expect(() => resolver.helperHostUrl("cite")).toThrowError(new ResourceMissingError("the citation style sandbox"));
  expect(() => resolver.helperReadRoots("cite")).toThrowError(new ResourceMissingError("the citation processor (citeproc)"));
});

it("does not widen a relocated bundle's grant for an external linked processor", () => {
  const root = folder();
  mkdirSync(join(root, "node_modules"));
  symlinkSync(processor(folder()), join(root, "node_modules", "citeproc"), "junction");
  expect(() => bundleResolver(root, { libraryVersion: "1" }).helperReadRoots("cite")).toThrowError(new ResourceMissingError("the citation processor (citeproc)"));
});
