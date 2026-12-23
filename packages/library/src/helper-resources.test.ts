import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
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

const missingCleaner = new ResourceMissingError("the web page cleaner");

it("grants just source and the two local and real parser packages for ESM cleanup", () => {
  const src = realpathSync(import.meta.dirname);
  expect(fileURLToPath(helperHostUrl("strip"))).toBe(join(src, "helper-host.mjs"));
  const parser = join(src, "../node_modules/parse5");
  const entities = join(dirname(realpathSync(parser)), "entities");
  const roots = helperReadRoots("strip");
  expect(new Set(roots)).toEqual(new Set([src, parser, realpathSync(parser), entities, realpathSync(entities)]));
  const probe = spawnSync(process.execPath, [
    "--permission", ...roots.map((root) => "--allow-fs-read=" + root),
    "--input-type=module", "-e", `
      const { stripHtml } = await import(process.argv[1]);
      if (!stripHtml("<p>&lt;&amp;測試</p>").includes("<p>&lt;&amp;測試</p>")) process.exit(1);
    `, pathToFileURL(join(src, "capture/html-strip.mjs")).href,
  ], { env: { NODE_V8_COVERAGE: undefined } });
  expect(probe.status, probe.stderr?.toString()).toBe(0);
});

it("uses a relocated bundled cleaner without citeproc or external parser packages", () => {
  const root = folder();
  const r = bundleResolver(root, { libraryVersion: "1" });
  expect(() => r.helperHostUrl("strip")).toThrowError(missingCleaner);
  mkdirSync(join(root, "workers"));
  writeFileSync(join(root, BUNDLE_LAYOUT.helperHost), "");
  expect(fileURLToPath(r.helperHostUrl("strip"))).toBe(join(realpathSync(root), BUNDLE_LAYOUT.helperHost));
  expect(r.helperReadRoots("strip")).toEqual([realpathSync(root)]);
  expect(() => r.htmlStripWorkerUrl()).toThrowError(missingCleaner);
});

it("rejects unknown helper kinds in both layouts", () => {
  const bad = "other" as "strip";
  for (const resolver of [sourceResolver(), bundleResolver(folder(), { libraryVersion: "1" })]) {
    expect(() => resolver.helperHostUrl(bad)).toThrow(TypeError);
    expect(() => resolver.helperReadRoots(bad)).toThrow(TypeError);
  }
});

function parserFixture(fault: string) {
  const root = realpathSync(folder());
  const src = join(root, "library/src");
  const local = join(root, "library/node_modules/parse5");
  const store = realpathSync(folder());
  const parser = join(store, "parser/node_modules/parse5");
  const entities = join(store, "other/node_modules/entities");
  const sibling = join(dirname(parser), "entities");
  const file = (name: string, content = "") => {
    mkdirSync(dirname(name), { recursive: true });
    writeFileSync(name, content);
  };
  file(join(src, "capture/html-strip.mjs"));
  file(join(parser, "package.json"), JSON.stringify({ name: "parse5", exports: { ".": { default: "./dist/index.js" } } }));
  for (const entry of ["index.js", "tokenizer/index.js", "serializer/index.js"]) file(join(parser, "dist", entry));
  mkdirSync(dirname(local), { recursive: true });
  mkdirSync(join(root, "node_modules"));
  symlinkSync(parser, fault === "ancestor parser" ? join(root, "node_modules/parse5") : local, "junction");
  file(join(entities, "package.json"), JSON.stringify({ name: "entities", exports: {
    "./decode": { default: "./dist/decode.js" },
    "./escape": fault === "missing export" ? undefined :
      fault === "different ESM" ? { import: "./absent.js", default: "./dist/escape.js" } : { default: "./dist/escape.js" },
  } }));
  if (fault !== "missing decode") file(join(entities, "dist/decode.js"));
  if (fault !== "missing escape") file(join(entities, "dist/escape.js"));
  mkdirSync(join(store, "node_modules"));
  symlinkSync(entities, fault === "ancestor entities" ? join(store, "node_modules/entities") : sibling, "junction");
  const resolver = sourceResolver(pathToFileURL(join(src, "resources.ts")).href);
  return { resolver, expected: [src, local, parser, sibling, entities] };
}

it("limits grants to package folders even with a separate pnpm store", () => {
  const { resolver, expected } = parserFixture("complete");
  expect(new Set(resolver.helperReadRoots("strip"))).toEqual(new Set(expected));
});

it.each(["ancestor parser", "ancestor entities", "missing decode", "missing escape", "missing export", "different ESM"])(
  "refuses an incomplete local parser installation (%s)", (fault) => {
    const { resolver } = parserFixture(fault);
    expect(() => resolver.helperReadRoots("strip")).toThrowError(missingCleaner);
  },
);
