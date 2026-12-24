import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, expect, it } from "vitest";
import { articleText } from "./capture/page-text-dom.mjs";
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

const missingPage = new ResourceMissingError("the saved page's text reader");

it("grants just source and jsdom's and Readability's own packages for page text", () => {
  const src = realpathSync(import.meta.dirname);
  expect(fileURLToPath(helperHostUrl("page"))).toBe(join(src, "helper-host.mjs"));
  const [first, ...packages] = helperReadRoots("page");
  expect(first).toBe(src);
  const names = new Set(packages.map((root) => {
    const { name } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { name: string };
    // One package folder each: never a node_modules folder, a scope or the store.
    expect(root.endsWith(join("node_modules", name))).toBe(true);
    return name;
  }));
  for (const name of ["jsdom", "@mozilla/readability", "parse5", "entities", "@csstools/css-tokenizer"]) expect(names).toContain(name);
  for (const name of ["canvas", "@noble/hashes", "bufferutil", "better-sqlite3", "undici"]) expect(names).not.toContain(name);
  const mime = packages.filter((root) => root.endsWith(join("node_modules", "whatwg-mimetype"))).map((root) => realpathSync(root));
  expect(new Set(mime).size).toBe(2);

  // Real permission checks, with the same text as here, where nothing is withheld.
  const page = `<title>t</title>
    <article class="post"><h1 style="color: oklch(50% .1 20)">見出し</h1>${"<p>A sentence of the article, with some length &amp; 測試.</p>".repeat(40)}</article>`;
  const post = `<!doctype html><html><head><link rel="canonical" href="https://www.instagram.com/p/x/">
    <style>p:not(.a) > b { color: color-mix(in srgb, red, #0f0 calc(10% * 2)) }</style></head><body><main><article>
    <div><a href="/p/x/"><time datetime="2026-01-01">1</time></a></div>
    <ul class="_a9z6"><li><div class="_a9zr"><h1 class="_ap3a">Caption 測試</h1></div></li></ul></article></main></body></html>`;
  const limits = { minChars: 500, maxChars: 1_000_000 };
  const probe = spawnSync(process.execPath, [
    "--permission", ...[src, ...packages].map((root) => "--allow-fs-read=" + root),
    "--input-type=module", "-e", `
      import { readFileSync } from "node:fs";
      const [, module, denied, page, post, limits] = process.argv;
      const { articleText, socialPostText } = await import(module);
      const { maxChars } = JSON.parse(limits);
      try { readFileSync(denied); process.exit(2); }
      catch (e) { if (e.code !== "ERR_ACCESS_DENIED") process.exit(3); }
      console.log(JSON.stringify([articleText(page, JSON.parse(limits)), socialPostText(post, "x", maxChars)]));
    `, pathToFileURL(join(src, "capture/page-text-dom.mjs")).href, join(src, "../package.json"), page, post, JSON.stringify(limits),
  ], { env: { NODE_V8_COVERAGE: undefined }, encoding: "utf8" });
  expect(probe.status, probe.stderr).toBe(0);
  const text = articleText(page, limits);
  expect(text).toContain("測試");
  expect(JSON.parse(probe.stdout)).toEqual([text, "Caption 測試"]);
});

/** jsdom and Readability with a few packages, linked from a store elsewhere. */
function pageFixture() {
  const root = realpathSync(folder());
  const store = realpathSync(folder());
  const src = join(root, "library/src");
  const expected = new Set([src]);
  mkdirSync(join(src, "capture"), { recursive: true });
  writeFileSync(join(src, "capture/page-text-dom.mjs"), "");
  const add = (id: string, name: string, manifest: object = {}) => {
    const dir = join(store, id, "node_modules", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name, main: "index.js", ...manifest }));
    writeFileSync(join(dir, "index.js"), "");
    expected.add(dir);
    return dir;
  };
  const link = (target: string, path: string) => {
    mkdirSync(dirname(path), { recursive: true });
    symlinkSync(target, path, "junction");
    expected.add(path);
  };
  const jsdom = add("jsdom", "jsdom", { dependencies: { a: "1", "@s/b": "1" }, peerDependencies: { canvas: "3" }, peerDependenciesMeta: { canvas: { optional: true } } });
  // An ESM-only package, back to the first, and one that names its peer.
  const a = add("a", "a", { dependencies: { "@s/b": "2" }, exports: { ".": { import: "./index.js" } } });
  const b = add("b", "@s/b", { dependencies: { a: "1" }, peerDependencies: { c: "1" } });
  const b2 = add("b2", "@s/b");
  const c = add("c", "c");
  const readability = add("readability", "@mozilla/readability");
  link(jsdom, join(root, "library/node_modules/jsdom"));
  link(readability, join(root, "library/node_modules/@mozilla/readability"));
  link(a, join(store, "jsdom/node_modules/a"));
  link(b, join(store, "jsdom/node_modules/@s/b"));
  link(b2, join(store, "a/node_modules/@s/b"));
  link(a, join(store, "b/node_modules/a"));
  link(c, join(store, "b/node_modules/c"));
  return { root, store, expected, resolver: sourceResolver(pathToFileURL(join(src, "resources.ts")).href) };
}

it("follows page text's packages through a separate store, both versions and required peers", () => {
  const { resolver, expected } = pageFixture();
  const roots = resolver.helperReadRoots("page");
  expect(new Set(roots)).toEqual(expected);
  expect(roots).toHaveLength(expected.size);
});

it.each([
  "library/node_modules/jsdom", "library/node_modules/@mozilla/readability",
  "jsdom/node_modules/a", "b/node_modules/c", "a/node_modules/a/package.json", "jsdom/node_modules/jsdom/index.js",
])("refuses page text without %s, and looks again once it is back", (path) => {
  const { root, store, expected, resolver } = pageFixture();
  const gone = join(path.startsWith("library") ? root : store, path);
  const kept = gone + ".kept";
  renameSync(gone, kept);
  expect(() => resolver.helperReadRoots("page")).toThrowError(missingPage);
  renameSync(kept, gone);
  expect(new Set(resolver.helperReadRoots("page"))).toEqual(expected);
});

it.each(["library/node_modules/jsdom", "library/node_modules/@mozilla/readability", "jsdom/node_modules/a", "b/node_modules/c"])(
  "never takes a copy higher up for %s", (path) => {
    const { root, store, resolver } = pageFixture();
    const base = path.startsWith("library") ? root : store;
    rmSync(join(base, path));
    const name = path.split("node_modules/")[1]!;
    const above = join(base, "node_modules", name);
    mkdirSync(above, { recursive: true });
    writeFileSync(join(above, "package.json"), JSON.stringify({ name }));
    writeFileSync(join(above, "index.js"), "");
    expect(() => resolver.helperReadRoots("page")).toThrowError(missingPage);
  },
);

it("finds page text's packages once, and hands out a list of its own each time", () => {
  const { root, expected, resolver } = pageFixture();
  resolver.helperReadRoots("page").length = 0;
  rmSync(join(root, "library/node_modules/jsdom"));
  expect(new Set(resolver.helperReadRoots("page"))).toEqual(expected);
});

it("confines a relocated bundle's page text to the service directory, with its own jsdom and Readability", () => {
  const parent = folder();
  const root = join(parent, "service");
  mkdirSync(join(root, "workers"), { recursive: true });
  const r = bundleResolver(root, { libraryVersion: "1" });
  expect(() => r.helperHostUrl("page")).toThrowError(missingPage);
  expect(() => r.pageTextWorkerUrl()).toThrowError(missingPage);
  writeFileSync(join(root, BUNDLE_LAYOUT.helperHost), "");
  expect(fileURLToPath(r.helperHostUrl("page"))).toBe(join(realpathSync(root), BUNDLE_LAYOUT.helperHost));
  const install = (base: string, name: string) => {
    const dir = join(base, "node_modules", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name }));
    writeFileSync(join(dir, "index.js"), "");
    return dir;
  };
  install(root, "@mozilla/readability");
  expect(() => r.helperReadRoots("page")).toThrowError(missingPage);
  install(root, "jsdom");
  expect(r.helperReadRoots("page")).toEqual([realpathSync(root)]);

  // Neither a copy higher up nor one that a link leads to outside the folder.
  const other = join(parent, "other");
  install(other, "@mozilla/readability");
  install(parent, "jsdom");
  expect(() => bundleResolver(other, { libraryVersion: "1" }).helperReadRoots("page")).toThrowError(missingPage);
  const linked = join(parent, "linked");
  install(linked, "@mozilla/readability");
  symlinkSync(install(folder(), "jsdom"), join(linked, "node_modules/jsdom"), "junction");
  expect(() => bundleResolver(linked, { libraryVersion: "1" }).helperReadRoots("page")).toThrowError(missingPage);
});
