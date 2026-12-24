/**
 * The one place that finds the files the library and the service need besides their own code
 * (Task 37a): worker-thread scripts, SQL migrations, the citation style bundle, the citation
 * processor for the sandbox, the media worker's source folder (development only) and the
 * package's version.
 *
 * Two layouts:
 *   - source: running from the repository (tsx, Vitest). Paths are relative to this file, as they
 *     were in each caller before.
 *   - bundle: running from the folder `apps/library-service/scripts/build.mjs` produces. The build
 *     defines `__AO_BUNDLE__`; every path is then inside the folder that holds the bundled
 *     service (the folder of this code's `import.meta.url`), laid out as BUNDLE_LAYOUT says. The
 *     bundle never looks in a source tree or in a workspace's node_modules.
 *
 * A file missing from a built folder is a ResourceMissingError naming what is missing in plain
 * words, never the path (R96: an error can reach a client). The citation bundle is the exception:
 * its absence is reported by the caller as CslBundleMissingError, in both layouts, as before.
 *
 * Native modules (better-sqlite3, @napi-rs/keyring, @napi-rs/canvas) and the packages kept
 * outside the bundle are not resolved here: Node's own resolution finds them in the folder's
 * `node_modules/` (see the build script and ADR 0013).
 */
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** Set by the build (esbuild `define`); absent when running from source. */
declare const __AO_BUNDLE__: { libraryVersion: string } | undefined;

/** Where each resource sits inside a built folder (relative paths; the build script uses the same). */
export const BUNDLE_LAYOUT = {
  jobLauncher: "ao-job-launcher",
  helperHost: "workers/helper-host.mjs",
  sandboxWorker: "workers/citation-sandbox-worker.mjs",
  htmlStripWorker: "workers/html-strip-worker.mjs",
  pageTextWorker: "workers/page-text-worker.mjs",
  migrations: "migrations",
  csl: "csl",
} as const;

export class ResourceMissingError extends Error {
  constructor(what: string) {
    super(`The library service cannot start part of its work: ${what} is missing from the installation. Reinstall the app.`);
    this.name = "ResourceMissingError";
  }
}

export interface ResourceRoots {
  layout: "source" | "bundle";
  /** The folder resources are found under (source: the library package's src/). */
  root: string;
}

type HelperKind = "cite" | "strip" | "page";

export interface Resolver {
  roots(): ResourceRoots;
  helperHostUrl(kind: HelperKind): URL;
  helperReadRoots(kind: HelperKind): string[];
  /** The citation-style sandbox's worker script (citation/sandbox.ts). */
  sandboxWorkerUrl(): URL;
  /** The HTML snapshot cleaner's worker script, for the cleaner's process (helper-process.ts). */
  htmlStripWorkerUrl(): URL;
  /** The saved page's text worker script (capture/page-text.ts). */
  pageTextWorkerUrl(): URL;
  /** The folder of the index's SQL migrations, as a URL ending in "/" (index/db.ts). */
  migrationsUrl(): URL;
  /** The folder holding styles.zip and locales/ (citation/custom-styles.ts); not checked here. */
  cslBundleDir(): string;
  /** A file to `createRequire` from so that `require("citeproc")` finds the citation processor. */
  citeprocRequireFrom(): string;
  /** The media worker's source folder (its dev venv); undefined in a built folder. */
  mediaWorkerSourceDir(): string | undefined;
  jobLauncherPath(): string;
  libraryVersion(): string;
}

const PROCESSOR = "the citation processor (citeproc)";
export const CITATION_SANDBOX = "the citation style sandbox";
export const HTML_CLEANER = "the web page cleaner";
export const PAGE_TEXT_READER = "the saved page's text reader";

function helperName(kind: HelperKind): string {
  if (kind === "cite") return CITATION_SANDBOX;
  if (kind === "strip") return HTML_CLEANER;
  if (kind === "page") return PAGE_TEXT_READER;
  throw new TypeError();
}

// A missing file is an installation error. EACCES, EMFILE etc. are ordinary launch failures.
function required<T>(what: string, resolve: () => T): T {
  try {
    return resolve();
  } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "MODULE_NOT_FOUND") throw new ResourceMissingError(what);
    throw e;
  }
}

export function helperFile(path: string, what = CITATION_SANDBOX): string {
  return required(what, () => {
    const real = realpathSync(path);
    if (!statSync(real).isFile()) throw new ResourceMissingError(what);
    return real;
  });
}

// citeproc has no runtime dependencies. Node checks the package at its lookup location
// as well as the actual file, which pnpm may keep in a store outside the repository.
// Require the package under this anchor, even if Node could find another copy higher up.
function processorRoots(anchor: string, bundle?: string): string[] {
  return required(PROCESSOR, () => {
    const local = join(dirname(anchor), "node_modules", "citeproc");
    const actual = realpathSync(local);
    if (bundle && !actual.startsWith(bundle + sep)) throw new ResourceMissingError(PROCESSOR);
    const manifest = helperFile(join(local, "package.json"), PROCESSOR);
    const entry = helperFile(createRequire(anchor).resolve("citeproc"), PROCESSOR);
    if (!manifest.startsWith(actual + sep) || !entry.startsWith(actual + sep)) throw new ResourceMissingError(PROCESSOR);
    return actual === local ? [local] : [local, actual];
  });
}

// The pinned parse5 and entities have one runtime target per import. Check those
// exports before relying on require.resolve for ESM. A future conditional split
// needs another review. Resolve at the importers, never from the service's cwd.
function cleanerRoots(src: string): string[] {
  return required(HTML_CLEANER, () => {
    const roots = new Set([src]);
    const missing = () => new ResourceMissingError(HTML_CLEANER);
    const inside = (root: string, file: string) => {
      const path = helperFile(file, HTML_CLEANER);
      if (!path.startsWith(root + sep)) throw missing();
      return path;
    };
    function dependency(local: string, name: string, imports: [string, string][]) {
      const real = realpathSync(local);
      if (basename(real) !== name || basename(dirname(real)) !== "node_modules") throw missing();
      const manifest = inside(real, join(local, "package.json"));
      const pkg = JSON.parse(readFileSync(manifest, "utf8"));
      if (pkg?.name !== name) throw missing();
      for (const [caller, subpath] of imports) {
        const target = pkg.exports?.["." + subpath];
        if (typeof target?.default !== "string" || Object.keys(target).some(k => k !== "types" && k !== "default")) {
          throw missing();
        }
        const entry = inside(real, createRequire(caller).resolve(name + subpath));
        if (entry !== inside(real, join(real, target.default))) throw missing();
      }
      roots.add(local);
      roots.add(real);
      return real;
    }
    const parser = dependency(join(src, "../node_modules/parse5"), "parse5", [
      [inside(src, join(src, "capture/html-strip.mjs")), ""],
    ]);
    dependency(join(dirname(parser), "entities"), "entities", [
      [inside(parser, join(parser, "dist/tokenizer/index.js")), "/decode"],
      [inside(parser, join(parser, "dist/serializer/index.js")), "/escape"],
    ]);
    return [...roots];
  });
}

// The real folders of the two packages the page text worker imports, which stay outside the bundle too. Each must be
// found from `importer`, in the node_modules folder given and not in one higher up.
const PAGE_PACKAGES = ["jsdom", "@mozilla/readability"];
function pagePackages(modules: string, importer: string): string[] {
  return PAGE_PACKAGES.map((name) => {
    const real = realpathSync(join(modules, name)); // First, as Node remembers a copy it finds elsewhere.
    const entry = helperFile(createRequire(importer).resolve(name), PAGE_TEXT_READER);
    if (!entry.startsWith(real + sep)) throw new ResourceMissingError(PAGE_TEXT_READER);
    return real;
  });
}

// jsdom loads some 45 packages. Node checks each at its lookup location as well as the actual folder, so both are
// granted, one package at a time and never the store. Follow the installed manifests, as the packages' exports differ
// in kind. pnpm keeps what a package needs, its required peers included, in the node_modules folder it lies in itself.
// An optional peer that is absent (canvas, the ws add-ons) is one that its package does without.
function pageRoots(src: string): string[] {
  return required(PAGE_TEXT_READER, () => {
    const roots = new Set([src]);
    const seen = new Set<string>();
    const visit = (modules: string, name: string) => {
      const local = join(modules, name);
      const real = realpathSync(local);
      roots.add(local);
      roots.add(real);
      if (seen.has(real)) return;
      seen.add(real);
      const pkg = JSON.parse(readFileSync(helperFile(join(real, "package.json"), PAGE_TEXT_READER), "utf8"));
      if (pkg?.name !== name || !real.endsWith(sep + join("node_modules", name))) throw new ResourceMissingError(PAGE_TEXT_READER);
      const beside = real.slice(0, -join(sep, name).length);
      const peers = Object.keys(pkg.peerDependencies ?? {}).filter((peer) => !pkg.peerDependenciesMeta?.[peer]?.optional);
      for (const needed of [...Object.keys(pkg.dependencies ?? {}), ...peers]) visit(beside, needed);
    };
    const modules = join(src, "../node_modules");
    pagePackages(modules, join(src, "capture/page-text-dom.mjs"));
    for (const name of PAGE_PACKAGES) visit(modules, name);
    return [...roots];
  });
}

/** Resources found relative to this source file (the repository). */
export function sourceResolver(moduleUrl = import.meta.url): Resolver {
  const here = (rel: string) => new URL(rel, moduleUrl);
  const corePackageJson = () => createRequire(moduleUrl).resolve("@ao/core/package.json");
  const anchor = () => required(PROCESSOR, () => {
    const local = helperFile(fileURLToPath(here("../node_modules/@ao/core/package.json")), PROCESSOR);
    if (local !== realpathSync(corePackageJson())) throw new ResourceMissingError(PROCESSOR);
    return local;
  });
  let version: string | undefined;
  let page: string[] | undefined; // Only a complete list is kept.
  return {
    roots: () => ({ layout: "source", root: fileURLToPath(here("./")).replace(/[\\/]$/, "") }),
    helperHostUrl: (kind) => pathToFileURL(helperFile(fileURLToPath(here("./helper-host.mjs")), helperName(kind))),
    helperReadRoots: (kind) => {
      const src = required(helperName(kind), () => realpathSync(here("./")));
      if (kind === "page") return [...(page ??= pageRoots(src))];
      return kind === "strip" ? cleanerRoots(src) : [src, ...processorRoots(anchor())];
    },
    sandboxWorkerUrl: () => here("./citation/sandbox-worker.mjs"),
    htmlStripWorkerUrl: () => here("./capture/html-strip-worker.mjs"),
    pageTextWorkerUrl: () => here("./capture/page-text-worker.mjs"),
    migrationsUrl: () => here("./index/migrations/"),
    cslBundleDir: () => join(dirname(corePackageJson()), "csl"),
    citeprocRequireFrom: anchor,
    jobLauncherPath: () => fileURLToPath(here("../build/" + BUNDLE_LAYOUT.jobLauncher)),
    mediaWorkerSourceDir: () => fileURLToPath(here("../../../services/media-worker/")).replace(/[\\/]$/, ""),
    libraryVersion: () => (version ??= (JSON.parse(readFileSync(here("../package.json"), "utf8")) as { version: string }).version),
  };
}

/** Resources found inside a built folder `root` (the folder of the bundled service). */
export function bundleResolver(root: string, info: { libraryVersion: string }): Resolver {
  const need = (rel: string, what: string): string => {
    const p = join(root, rel);
    if (!existsSync(p)) throw new ResourceMissingError(what);
    return p;
  };
  return {
    roots: () => ({ layout: "bundle", root }),
    helperHostUrl: (kind) => pathToFileURL(helperFile(join(root, BUNDLE_LAYOUT.helperHost), helperName(kind))),
    helperReadRoots: (kind) => {
      const real = required(helperName(kind), () => realpathSync(root));
      // The bundle inlines parse5 and entities into the cleaner.
      if (kind === "cite") processorRoots(join(real, "package.json"), real);
      if (kind === "page") {
        required(PAGE_TEXT_READER, () => {
          const found = pagePackages(join(real, "node_modules"), join(real, BUNDLE_LAYOUT.pageTextWorker));
          if (found.some((path) => !path.startsWith(real + sep))) throw new ResourceMissingError(PAGE_TEXT_READER);
        });
      }
      return [real];
    },
    sandboxWorkerUrl: () => pathToFileURL(helperFile(join(root, BUNDLE_LAYOUT.sandboxWorker))),
    htmlStripWorkerUrl: () => pathToFileURL(need(BUNDLE_LAYOUT.htmlStripWorker, HTML_CLEANER)),
    pageTextWorkerUrl: () => pathToFileURL(need(BUNDLE_LAYOUT.pageTextWorker, PAGE_TEXT_READER)),
    migrationsUrl: () => pathToFileURL(need(BUNDLE_LAYOUT.migrations, "the index database's set-up files") + "/"),
    cslBundleDir: () => join(root, BUNDLE_LAYOUT.csl),
    citeprocRequireFrom: () => {
      helperFile(join(root, "node_modules", "citeproc", "package.json"), PROCESSOR);
      // A file directly in the folder: require("citeproc") from it finds <root>/node_modules/citeproc
      // (checked just above), before Node would look anywhere else.
      return join(root, "package.json");
    },
    jobLauncherPath: () => join(root, BUNDLE_LAYOUT.jobLauncher),
    mediaWorkerSourceDir: () => undefined,
    libraryVersion: () => info.libraryVersion,
  };
}

let current: Resolver | undefined;
function resolver(): Resolver {
  if (current) return current;
  current =
    typeof __AO_BUNDLE__ !== "undefined" && __AO_BUNDLE__
      ? bundleResolver(dirname(fileURLToPath(import.meta.url)), __AO_BUNDLE__)
      : sourceResolver();
  return current;
}

/**
 * Test seam (R47): replaces the resolver, only while NODE_ENV is "test"; `undefined` restores the
 * real one. Lets a test simulate a damaged installation.
 */
export function useResolverForTests(r: Resolver | undefined): void {
  if (process.env.NODE_ENV !== "test") throw new Error("useResolverForTests is only available in tests (NODE_ENV=test).");
  current = r;
}

export const resourceRoots =(): ResourceRoots => resolver().roots();
export const helperHostUrl = (kind: HelperKind): URL => resolver().helperHostUrl(kind);
export const helperReadRoots = (kind: HelperKind): string[] => resolver().helperReadRoots(kind);
export const sandboxWorkerUrl = (): URL => resolver().sandboxWorkerUrl();
export const htmlStripWorkerUrl = (): URL => resolver().htmlStripWorkerUrl();
export const pageTextWorkerUrl = (): URL => resolver().pageTextWorkerUrl();
export const migrationsUrl = (): URL => resolver().migrationsUrl();
export const cslBundleDir = (): string => resolver().cslBundleDir();
export const citeprocRequireFrom = (): string => resolver().citeprocRequireFrom();
export const mediaWorkerSourceDir = (): string | undefined => resolver().mediaWorkerSourceDir();
export const libraryVersion = (): string => resolver().libraryVersion();
export const jobLauncherPath = (): string => resolver().jobLauncherPath();
