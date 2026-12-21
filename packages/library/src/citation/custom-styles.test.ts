import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { CustomStyleSandboxError, renderBibliography, type CslItem, type Project } from "@ao/core";
import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { createLibrary, type Library } from "../library.js";
import { PolicyDeniedError } from "../repo/errors.js";
import type { Repo } from "../repo/repo.js";
import { openTestRepo } from "../repo/testing.js";
import {
  CUSTOM_STYLE_MAX_BYTES,
  CustomStyleError,
  addCustomStyle,
  bundleAvailable,
  libraryCslLoader,
  listCustomStyles,
  listStyles,
  MAX_MACRO_EXPANSIONS,
  bundledCslLoader,
  macroExpansions,
  renderBibliographyIn,
  renderCitationIn,
} from "./custom-styles.js";
import { SandboxError, configureSandbox, renderInSandbox, sandboxStats, shutdownSandbox, type SandboxRequest } from "./sandbox.js";
import { ResourceMissingError, sourceResolver, useResolverForTests } from "../resources.js";

const HAVE_BUNDLE = bundleAvailable();
if (!HAVE_BUNDLE && process.env.CI === "true") throw new Error("CSL bundle missing: run `pnpm fetch-csl` (scripts/fetch-csl.mjs)");

const FAST = 2 ** 10;
let tmp: string;
let lib: Library;
let ring: KeyRing;
let repo: Repo;

const deps = (): Deps => ({
  clock: () => new Date(),
  deviceId: "dev-A",
  hostname: "host-A",
  pid: process.pid,
  isPidAlive: () => true,
  appConfigDir: join(tmp, "config"),
  settleMs: 0,
  setInterval: () => ({}),
  clearInterval: () => {},
});

const GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
captureMethods: [manual_upload]
`;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-styles-"));
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  repo = await openTestRepo(lib, ring, { scryptN: FAST, actor: "tester" });
});

afterEach(async () => {
  await lib.close();
  ring.clear();
  await rm(tmp, { recursive: true, force: true });
});

async function project(): Promise<Project> {
  return (await repo.createProject({ name: `P${Math.random().toString(36).slice(2, 7)}`, governanceYaml: GOV, encryption: { enabled: false } })).project;
}

const auditOf = async (p: Project) =>
  (await Promise.all((await readdir(join(lib.root, p.folder, "audit"))).map((f) => readFile(join(lib.root, p.folder, "audit", f), "utf8")))).join("");

const stylesDir = () => join(lib.root, "styles");
const filesIn = async (dir: string) => (existsSync(dir) ? (await readdir(dir)).sort() : []);

function style(opts: { id?: string; title?: string; body?: string; ns?: string; root?: string; prologue?: string } = {}): string {
  const id = opts.id ?? "http://www.zotero.org/styles/my-lab-style";
  const root = opts.root ?? "style";
  return `${opts.prologue ?? '<?xml version="1.0" encoding="utf-8"?>'}
<${root} xmlns="${opts.ns ?? "http://purl.org/net/xbiblio/csl"}" class="in-text" version="1.0" default-locale="en-US">
  <info>
    <title>${opts.title ?? "My Lab Style"}</title>
    <id>${id}</id>
    <updated>2026-11-01T00:00:00+00:00</updated>
  </info>
  ${
    opts.body ??
    `<citation><layout prefix="[" suffix="]" delimiter="; "><names variable="author"><name form="short"/></names><date variable="issued" prefix=" "><date-part name="year"/></date></layout></citation>
  <bibliography><layout><names variable="author" suffix=". "><name/></names><text variable="title" font-style="italic"/></layout></bibliography>`
  }
</${root}>
`;
}

// addCustomStyle needs the bundle (to keep ids clear of bundled styles and to load the style once).
describe.skipIf(!HAVE_BUNDLE)("addCustomStyle", () => {
  it("stores a valid CSL style in <Library>/styles/ (0600), audited, and lists and renders it", async () => {
    const p = await project();
    const id = await addCustomStyle(repo, p.id, style());
    expect(id).toBe("my-lab-style");
    const path = join(stylesDir(), "my-lab-style.csl");
    expect(await readFile(path, "utf8")).toBe(style());
    if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(await filesIn(stylesDir())).toEqual(["my-lab-style.csl"]);
    const audit = await auditOf(p);
    expect(audit).toMatch(/"action":"style\.add".*"styleId":"my-lab-style"/u);
    expect(audit).not.toContain("My Lab Style"); // id and hash only

    const found = await listStyles(lib, "my lab style");
    expect(found.filter((s) => s.custom)).toEqual([{ id: "my-lab-style", title: "My Lab Style", custom: true }]);
    const all = await listStyles(lib);
    expect(all.some((s) => s.id === "apa" && !s.custom)).toBe(true);
    expect(all.some((s) => s.id === "my-lab-style" && s.custom)).toBe(true);
    const item: CslItem = { id: "x", type: "book", title: "Lab notes", author: [{ family: "Diaz", given: "Rosa" }], issued: { "date-parts": [[2020]] } };
    expect(await renderBibliographyIn(lib, [item], "my-lab-style", "text")).toBe("Rosa Diaz. Lab notes");
    // R88 I3: never in-process.
    const loader = await libraryCslLoader(lib);
    expect(() => renderBibliography([item], "my-lab-style", "text", "en-US", loader)).toThrow(CustomStyleSandboxError);
  });

  it.each([
    ["a DOCTYPE", style({ prologue: '<?xml version="1.0"?>\n<!DOCTYPE style [<!ENTITY x "y">]>' }), /DOCTYPE/],
    ["an ENTITY in a comment-free body", style({ body: '<!ENTITY lol "lol"><citation><layout><text value="x"/></layout></citation>' }), /DOCTYPE|ENTITY/],
    ["a non-CSL root", style({ root: "html" }), /not a CSL style/],
    ["a root <style> outside the CSL namespace", style({ ns: "http://example.org/not-csl" }), /not a CSL style/],
    ["no namespace at all", style().replace(' xmlns="http://purl.org/net/xbiblio/csl"', ""), /not a CSL style/],
    ["text that is not XML", "this is not xml <style", /not a CSL style|not well-formed/],
    ["a style without an id", style().replace(/<id>.*<\/id>/, ""), /id/],
    ["a style without a title", style().replace(/<title>.*<\/title>/, ""), /title/],
    ["an independent style without a citation", style({ body: "<bibliography><layout><text variable=\"title\"/></layout></bibliography>" }), /citation/],
    ["an independent style citeproc cannot render (unknown macro)", style({ body: '<citation><layout><text macro="nope"/></layout></citation>' }), /cannot be used/],
    ["an independent style citeproc cannot load (bad text-case)", style({ body: '<citation><layout><text variable="title" text-case="bogus"/></layout></citation>' }), /cannot be used/],
  ])("refuses %s, writing nothing", async (_name, xml, reason) => {
    const p = await project();
    const err = await addCustomStyle(repo, p.id, xml).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CustomStyleError);
    expect((err as Error).message).toMatch(reason);
    expect(await filesIn(stylesDir())).toEqual([]);
    expect(await auditOf(p)).not.toContain('"action":"style.add"');
  });

  it("refuses a style over 1 MB (bytes, not characters)", async () => {
    const p = await project();
    const pad = "é".repeat(Math.ceil(CUSTOM_STYLE_MAX_BYTES / 2)); // 2 bytes each: over the cap, under it in characters
    expect(pad.length).toBeLessThan(CUSTOM_STYLE_MAX_BYTES);
    await expect(addCustomStyle(repo, p.id, style({ title: pad }))).rejects.toThrow(/1 MB/);
    expect(await filesIn(stylesDir())).toEqual([]);
  });

  it("refuses a dependent style whose parent is unknown, accepts one whose parent is bundled", async () => {
    const p = await project();
    const dep = (parent: string) =>
      `<?xml version="1.0" encoding="utf-8"?>
<style xmlns="http://purl.org/net/xbiblio/csl" version="1.0" default-locale="en-US">
  <info>
    <title>Journal of Lab Studies</title>
    <id>http://www.zotero.org/styles/journal-of-lab-studies</id>
    <link href="http://www.zotero.org/styles/${parent}" rel="independent-parent"/>
  </info>
</style>
`;
    await expect(addCustomStyle(repo, p.id, dep("no-such-parent-style"))).rejects.toThrow(/parent/);
    expect(await addCustomStyle(repo, p.id, dep("apa"))).toBe("journal-of-lab-studies");
    const item: CslItem = { id: "x", type: "book", title: "Lab notes", author: [{ family: "Diaz", given: "Rosa" }], issued: { "date-parts": [[2020]] } };
    expect(await renderBibliographyIn(lib, [item], "journal-of-lab-studies", "text")).toBe("Diaz, R. (2020). Lab notes.");
  });

  it("never overwrites a bundled style; same id twice gets a suffix; the same bytes again are not duplicated", async () => {
    const p = await project();
    const apaLike = style({ id: "http://www.zotero.org/styles/apa", title: "My APA" });
    expect(await addCustomStyle(repo, p.id, apaLike)).toBe("custom-apa");
    expect(await addCustomStyle(repo, p.id, apaLike)).toBe("custom-apa"); // identical: the existing one
    // R88 minor: the same bytes again are still governed and audited, though nothing is written.
    expect((await auditOf(p)).match(/"action":"style\.add"/gu)).toHaveLength(2);
    expect(await auditOf(p)).toMatch(/"styleId":"custom-apa".*"unchanged":true/u);
    const other = style({ id: "http://www.zotero.org/styles/apa", title: "My other APA" });
    expect(await addCustomStyle(repo, p.id, other)).toBe("custom-apa-2");
    expect(await filesIn(stylesDir())).toEqual(["custom-apa-2.csl", "custom-apa.csl"]);
    // The bundled APA is still the bundled one.
    const apa = (await listStyles(lib)).filter((s) => s.id === "apa");
    expect(apa).toHaveLength(1);
    expect(apa[0]!.custom).toBeUndefined();
    const item: CslItem = { id: "x", type: "book", title: "Lab notes", author: [{ family: "Diaz", given: "Rosa" }], issued: { "date-parts": [[2020]] } };
    expect(await renderBibliographyIn(lib, [item], "apa", "text")).toBe("Diaz, R. (2020). Lab notes.");
    expect(await renderBibliographyIn(lib, [item], "custom-apa", "text")).toBe("Rosa Diaz. Lab notes");
  });

  it("a file placed in styles/ by hand with a taken name is not overwritten", async () => {
    const p = await project();
    await import("node:fs/promises").then((fs) => fs.mkdir(stylesDir(), { recursive: true }));
    await writeFile(join(stylesDir(), "my-lab-style.csl"), "hand-made");
    expect(await addCustomStyle(repo, p.id, style())).toBe("my-lab-style-2");
    expect(await readFile(join(stylesDir(), "my-lab-style.csl"), "utf8")).toBe("hand-made");
  });

  it("a governance denial refuses the import (audited) and writes nothing", async () => {
    const p = await project();
    await writeFile(join(lib.root, p.folder, "governance.yaml"), "identifiability: [not, valid\n");
    await expect(addCustomStyle(repo, p.id, style())).rejects.toBeInstanceOf(PolicyDeniedError);
    expect(await filesIn(stylesDir())).toEqual([]);
    expect(await auditOf(p)).toMatch(/"action":"store".*"result":"deny"/u);
  });

  it("R88 minor: the same bytes again are refused when the project's rules refuse the import", async () => {
    const p = await project();
    expect(await addCustomStyle(repo, p.id, style())).toBe("my-lab-style");
    await writeFile(join(lib.root, p.folder, "governance.yaml"), "identifiability: [not, valid\n");
    await expect(addCustomStyle(repo, p.id, style())).rejects.toBeInstanceOf(PolicyDeniedError);
  });

  it("R88 minor: marks are removed before the id is made (Café Ñandú → cafe-nandu)", async () => {
    const p = await project();
    expect(await addCustomStyle(repo, p.id, style({ id: "http://www.zotero.org/styles/Estilo Café Ñandú", title: "Estilo" }))).toBe("estilo-cafe-nandu");
  });
});

/** A style whose macros call each other `fan` times per level, `depth` levels deep: fan^depth expansions. */
function fanOut(depth: number, fan = 2): string {
  const macros: string[] = [];
  for (let i = 0; i < depth; i++) {
    macros.push(`<macro name="m${i}"><group>${Array.from({ length: fan }, () => `<text macro="m${i + 1}"/>`).join("")}</group></macro>`);
  }
  macros.push(`<macro name="m${depth}"><text variable="title"/></macro>`);
  return style({ id: `http://www.zotero.org/styles/fan-${depth}`, body: `${macros.join("\n")}<citation><layout><text macro="m0"/></layout></citation><bibliography><layout><text macro="m0"/></layout></bibliography>` });
}

/** NODE_OPTIONS without its process-wide heap setting (FR-740): a `--max-old-space-size` there
 *  overrides the heap cap the sandbox gives its worker; every other option is kept. */
function withoutHeapSetting(nodeOptions: string | undefined): string {
  return (nodeOptions ?? "").replace(/(^|\s)--max[-_]old[-_]space[-_]size(=|\s+)\S+/g, "").trim();
}

interface ChildRun {
  /** How the first render ended: "rendered", or the SandboxError's name and reason. */
  first: "rendered" | { name: string; reason?: string };
  /** The second render's output: the process can render again after the first. */
  again: string;
  /** The child's own heap limit and options, to show which setting it ran under. */
  heapLimitMb: number;
  execArgv: string[];
  nodeOptions: string;
}

/**
 * Runs two renders in the sandbox of a CHILD Node process started with `execArgv` and this
 * process's environment with the heap setting removed from NODE_OPTIONS (FR-740): first `first`
 * with `opts`, then `again` with the defaults. So the outcome depends on the setting given here,
 * never on the machine's NODE_OPTIONS.
 */
async function sandboxInChild(execArgv: string[], first: SandboxRequest, opts: { maxHeapMb?: number; timeoutMs?: number }, again: SandboxRequest): Promise<ChildRun> {
  const dir = await mkdtemp(join(tmpdir(), "ao-sandbox-child-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const input = join(dir, "input.json");
  await writeFile(input, JSON.stringify({ first, opts, again }));
  const script = join(dir, "child.mjs");
  await writeFile(
    script,
    `import { readFileSync } from "node:fs";
import { getHeapStatistics } from "node:v8";
import { renderInSandbox, shutdownSandbox } from ${JSON.stringify(new URL("./sandbox.ts", import.meta.url).href)};
const { first, opts, again } = JSON.parse(readFileSync(process.argv[2], "utf8"));
const out = { heapLimitMb: getHeapStatistics().heap_size_limit / 2 ** 20, execArgv: process.execArgv, nodeOptions: process.env.NODE_OPTIONS ?? "" };
try {
  await renderInSandbox(first, opts);
  out.first = "rendered";
} catch (e) {
  out.first = { name: e.name, reason: e.reason };
}
out.again = await renderInSandbox(again);
await shutdownSandbox();
console.log("AO_CHILD " + JSON.stringify(out));
`,
  );
  const child = spawn(process.execPath, [...execArgv, "--import", "tsx", script, input], {
    cwd: fileURLToPath(new URL("../..", import.meta.url)),
    env: { ...process.env, NODE_OPTIONS: withoutHeapSetting(process.env.NODE_OPTIONS) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  onTestFinished(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
  child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
  const code = await new Promise<number | null>((resolve) => child.once("exit", (c) => resolve(c)));
  const line = stdout.split("\n").find((l) => l.startsWith("AO_CHILD "));
  if (code !== 0 || !line) throw new Error(`the child process ended with ${code}: ${stderr.slice(-2000)}`);
  return JSON.parse(line.slice("AO_CHILD ".length)) as ChildRun;
}

describe("withoutHeapSetting", () => {
  it("removes only the process-wide heap setting from NODE_OPTIONS", () => {
    expect(withoutHeapSetting("--use-openssl-ca --max-old-space-size=8192")).toBe("--use-openssl-ca");
    expect(withoutHeapSetting("--max_old_space_size 8192 --trace-warnings")).toBe("--trace-warnings");
    expect(withoutHeapSetting("--use-openssl-ca")).toBe("--use-openssl-ca");
    expect(withoutHeapSetting(undefined)).toBe("");
  });
});

describe.skipIf(!HAVE_BUNDLE)("R88 I3: imported styles cannot block or exhaust the process", () => {
  it("counts macro expansions with a memoised walk", () => {
    expect(macroExpansions(fanOut(3))).toBe(2 * (1 + 2 + 4 + 8));
    expect(macroExpansions(fanOut(25))).toBeGreaterThan(MAX_MACRO_EXPANSIONS);
    expect(macroExpansions(style({ body: '<macro name="a"><text macro="a"/></macro><citation><layout><text macro="a"/></layout></citation>' }))).toBe(Number.POSITIVE_INFINITY);
  });

  it("an N=25 fan-out style is refused quickly, and the process carries on", async () => {
    const p = await project();
    const t = performance.now();
    await expect(addCustomStyle(repo, p.id, fanOut(25))).rejects.toThrow(/too complex/u);
    expect(performance.now() - t).toBeLessThan(3000);
    expect(await addCustomStyle(repo, p.id, style())).toBe("my-lab-style");
  });

  it("R89: every bundled independent style is under the macro cap (the cap is only a backstop)", () => {
    const loader = bundledCslLoader();
    const over: Array<[string, number]> = [];
    let n = 0;
    for (const s of loader.styles()) {
      if (s.parent !== undefined) continue;
      n++;
      const v = macroExpansions(loader.styleXml(s.id)!);
      if (!(v <= MAX_MACRO_EXPANSIONS)) over.push([s.id, v]);
    }
    expect(n).toBeGreaterThan(2000);
    expect(over).toEqual([]);
  }, 180_000);

  it("a damaged installation (no sandbox worker script) is reported as such, not as the researcher's style being unusable", async () => {
    const p = await project();
    useResolverForTests({
      ...sourceResolver(),
      sandboxWorkerUrl: () => {
        throw new ResourceMissingError("the citation style sandbox");
      },
    });
    try {
      // A style no warm sandbox worker holds yet, so a worker must be started.
      const fresh = style({ id: "http://www.zotero.org/styles/damaged-install", title: "Damaged Install" });
      const err = await addCustomStyle(repo, p.id, fresh).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ResourceMissingError);
      expect(await filesIn(stylesDir())).toEqual([]);
    } finally {
      useResolverForTests(undefined);
    }
  });

  it("an N=21 style passes the static cap but is refused by the render timeout", async () => {
    const p = await project();
    expect(macroExpansions(fanOut(21))).toBeLessThan(MAX_MACRO_EXPANSIONS * 10);
    await expect(addCustomStyle(repo, p.id, fanOut(21))).rejects.toBeInstanceOf(CustomStyleError);
    expect(await filesIn(stylesDir())).toEqual([]);
  });

  it("the sandbox stops a render that runs too long, or needs too much memory, without harming this process", async () => {
    const ok = { styleXml: style(), locales: {}, lang: "en-US", format: "text" as const, kind: "bibliography" as const, items: [{ id: "x", type: "book", title: "T" }] };
    // A render that always takes far longer than its 1 ms budget (a fan-out the static cap would
    // refuse), so the outcome never depends on machine load: the timeout fires first.
    await expect(renderInSandbox({ ...ok, styleXml: fanOut(22) }, { timeoutMs: 1 })).rejects.toMatchObject({ name: "SandboxError", reason: "timeout" });
    // A heap cap: a style that builds ever longer output runs out of its (here 16 MB) heap. In a
    // child process without a process-wide heap setting, which would override the cap (FR-740).
    const big = { ...ok, styleXml: fanOut(18), items: [{ id: "x", type: "book", title: "T".repeat(1000) }] };
    const withLocale = { ...ok, locales: { "en-US": bundledCslLoader().localeXml("en-US")! } };
    const capped = await sandboxInChild([], big, { maxHeapMb: 16, timeoutMs: 15_000 }, withLocale);
    expect(capped.first).toEqual({ name: "SandboxError", reason: "resources" });
    expect(capped.again).toBe("T");
    // A fan-out the static cap would refuse, run directly: the timeout ends it.
    const t = performance.now();
    await expect(renderInSandbox({ ...ok, styleXml: fanOut(22) }, { timeoutMs: 2000 })).rejects.toBeInstanceOf(SandboxError);
    expect(performance.now() - t).toBeLessThan(5000);
  }, 20_000);

  it("under the app's own setting (the service's 512 MB ceiling) a render that needs too much memory ends only its worker, and the process renders again (FR-740)", async () => {
    const ok = { styleXml: style(), locales: {}, lang: "en-US", format: "text" as const, kind: "bibliography" as const, items: [{ id: "x", type: "book", title: "T" }] };
    const big = { ...ok, styleXml: fanOut(18), items: [{ id: "x", type: "book", title: "T".repeat(1000) }] };
    // As the desktop shell starts the service (src-tauri/src/service.rs): the sandbox's own cap
    // (256 MB) is overridden, so each worker's real cap is 512 MB. A generous time limit, so that the
    // memory cap, not the clock, ends the render.
    const withLocale = { ...ok, locales: { "en-US": bundledCslLoader().localeXml("en-US")! } };
    const r = await sandboxInChild(["--max-old-space-size=512"], big, { timeoutMs: 90_000 }, withLocale);
    expect(r.execArgv).toContain("--max-old-space-size=512");
    expect(r.nodeOptions).not.toMatch(/max[-_]old[-_]space[-_]size/);
    expect(r.heapLimitMb).toBeGreaterThanOrEqual(512);
    expect(r.heapLimitMb).toBeLessThan(1024);
    expect(r.first).toEqual({ name: "SandboxError", reason: "resources" });
    expect(r.again).toBe("T");
  }, 150_000);

  it("renders citations with a custom style in the sandbox, locators cleaned", async () => {
    const p = await project();
    await addCustomStyle(repo, p.id, style());
    const item: CslItem = { id: "x", type: "book", title: "Lab notes", author: [{ family: "Diaz", given: "Rosa" }], issued: { "date-parts": [[2020]] } };
    expect(await renderCitationIn(lib, [{ item }], "my-lab-style", "text")).toBe("[Diaz 2020]");
    expect(await renderCitationIn(lib, [{ item, locator: "<i>3</i>", label: "page" }], "apa", "html")).toBe("(Diaz, 2020, p. 3)");
  });

  it("listCustomStyles probe-renders hand-dropped files in the sandbox and skips those that fail", async () => {
    await import("node:fs/promises").then((fs) => fs.mkdir(stylesDir(), { recursive: true }));
    await writeFile(join(stylesDir(), "dropped-fan.csl"), fanOut(25));
    await writeFile(join(stylesDir(), "dropped-ok.csl"), style({ id: "http://www.zotero.org/styles/dropped-ok", title: "Dropped OK" }));
    expect((await listCustomStyles(lib)).map((s) => s.id)).toEqual(["dropped-ok"]);
  });
});

describe.skipIf(!HAVE_BUNDLE)("R89: the sandbox pool", () => {
  const item = (i: number): CslItem => ({ id: `x${i}`, type: "book", title: `Lab notes ${i}`, author: [{ family: "Diaz", given: "Rosa" }], issued: { "date-parts": [[2020]] } });
  /** The bundled APA under another id: a realistic (heavy) imported style. */
  const apaCopy = () => bundledCslLoader().styleXml("apa")!.replace(/<id>[^<]*<\/id>/u, "<id>http://www.zotero.org/styles/apa-copy</id>").replace(/<title>[^<]*<\/title>/u, "<title>APA copy</title>");

  afterEach(async () => {
    await shutdownSandbox();
    configureSandbox({});
  });

  it("10 parallel renders with an imported APA copy all succeed, with at most 2 workers at once", async () => {
    const p = await project();
    expect(await addCustomStyle(repo, p.id, apaCopy())).toBe("apa-copy");
    await addCustomStyle(repo, p.id, style());
    const before = sandboxStats();
    const outs = await Promise.all(
      Array.from({ length: 10 }, (_, i) => renderBibliographyIn(lib, [item(i)], i % 3 === 0 ? "my-lab-style" : "apa-copy", "text")),
    );
    outs.forEach((o, i) => expect(o).toContain(`Lab notes ${i}`));
    expect(sandboxStats().peakWorkers).toBeLessThanOrEqual(2);
    expect(sandboxStats().spawned - before.spawned).toBeLessThanOrEqual(4);
  }, 60_000);

  it("keeps a warm worker per style: the second render reuses it (one spawn, much faster)", async () => {
    const p = await project();
    await addCustomStyle(repo, p.id, apaCopy());
    await shutdownSandbox();
    const s0 = sandboxStats().spawned;
    let t = performance.now();
    await renderBibliographyIn(lib, [item(1)], "apa-copy", "text");
    const first = performance.now() - t;
    t = performance.now();
    expect(await renderBibliographyIn(lib, [item(2)], "apa-copy", "text")).toContain("Lab notes 2");
    const second = performance.now() - t;
    expect(sandboxStats().spawned - s0).toBe(1);
    expect(second).toBeLessThan(first / 2);
    // A fresh engine state each time: the first item is not in the second bibliography.
    expect(await renderBibliographyIn(lib, [item(3)], "apa-copy", "text")).not.toContain("Lab notes 2");
  }, 60_000);

  function direct(lang = "en-US"): SandboxRequest {
    const loader = bundledCslLoader();
    return {
      styleXml: style(),
      lang,
      locales: { "en-US": loader.localeXml("en-US")!, "fr-FR": loader.localeXml("fr-FR")! },
      kind: "bibliography",
      format: "text",
      items: [item(1)],
    };
  }

  it("includes cold resource resolution in the startup deadline", async () => {
    await shutdownSandbox();
    const request = direct();
    const source = sourceResolver();
    let clock = 0;
    const now = vi.spyOn(performance, "now").mockImplementation(() => clock);
    useResolverForTests({
      ...source,
      sandboxWorkerUrl() {
        clock += 10_001;
        return source.sandboxWorkerUrl();
      },
    });
    try {
      await expect(renderInSandbox(request)).rejects.toMatchObject({
        name: "SandboxError",
        message: "The citation style took too long to load.",
        reason: "timeout",
      });
    } finally {
      now.mockRestore();
      useResolverForTests(undefined);
    }
  });

  it("rotates after a minute despite language changes and replaces a same-ID author in every format", async () => {
    await shutdownSandbox();
    const before = sandboxStats().spawned;
    let clock = 0;
    const now = vi.spyOn(performance, "now").mockImplementation(() => clock);
    try {
      await expect(renderInSandbox(direct())).resolves.toBe("Rosa Diaz. Lab notes 1");
      const edited = { ...item(1), title: "Revised", author: [{ literal: "P-706" }] };
      for (const format of ["text", "html", "rtf"] as const) {
        clock += 9_000;
        for (const lang of ["fr-FR", "en-US"]) {
          const out = await renderInSandbox({ ...direct(lang), items: [edited], format });
          expect(out).toContain("P-706");
          expect(out).toContain("Revised");
          expect(out).not.toMatch(/Rosa|Diaz|Lab notes/);
        }
      }
      expect(sandboxStats().spawned - before).toBe(1);
      clock = 60_000; // No clock timer has fired. Acquisition must still check the original age.
      await expect(renderInSandbox(direct("fr-FR"))).resolves.toBe("Rosa Diaz. Lab notes 1");
      expect(sandboxStats().spawned - before).toBe(2);
    } finally {
      now.mockRestore();
    }
  });

  it("uses the submitted style and names even across equal-length edits while queued", async () => {
    configureSandbox({ maxWorkers: 1 });
    const request = direct();
    const other = renderInSandbox({ ...direct(), styleXml: style({ title: "Temporary" }) });
    const queued = renderInSandbox(request);
    request.styleXml = request.styleXml.replace('variable="title"', 'variable="issue"');
    request.items[0]!.author![0]!.family = "TEST";
    await expect(Promise.all([other, queued])).resolves.toEqual(["Rosa Diaz. Lab notes 1", "Rosa Diaz. Lab notes 1"]);
  });

  it("terminates an idle worker", async () => {
    configureSandbox({ idleMs: 200 });
    const p = await project();
    await addCustomStyle(repo, p.id, style());
    await renderBibliographyIn(lib, [item(1)], "my-lab-style", "text");
    expect(sandboxStats().live).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 600));
    expect(sandboxStats().live).toBe(0);
  });

  it("a timeout is never remembered: after a forced timeout the next try succeeds", async () => {
    await import("node:fs/promises").then((fs) => fs.mkdir(stylesDir(), { recursive: true }));
    // Bytes no earlier test has probed (verdicts are remembered by sha256).
    await writeFile(join(stylesDir(), "dropped-ok.csl"), style({ id: "http://www.zotero.org/styles/dropped-ok", title: `Dropped OK ${Date.now()}` }));
    async function expireRender(kind: SandboxRequest["kind"], check: () => Promise<void>): Promise<void> {
      const postMessage = Worker.prototype.postMessage;
      const withheld: SandboxRequest["kind"][] = [];
      // Let the worker prepare. Withhold the render request so no reply can beat the real deadline.
      const spy = vi.spyOn(Worker.prototype, "postMessage").mockImplementation(function (this: Worker, message, transferList) {
        if (message.type === "render") {
          withheld.push(message.kind);
          return;
        }
        postMessage.call(this, message, transferList);
      });
      configureSandbox({ renderTimeoutMs: 1 });
      try {
        await check();
        expect(withheld).toEqual([kind]);
      } finally {
        spy.mockRestore();
        configureSandbox({});
      }
    }

    await expireRender("probe", async () => {
      expect((await listCustomStyles(lib)).map((s) => s.id)).toEqual([]);
    });
    expect((await listCustomStyles(lib)).map((s) => s.id)).toEqual(["dropped-ok"]);
    // A render that timed out does not poison the worker either.
    await expireRender("bibliography", async () => {
      const rendered = renderBibliographyIn(lib, [item(1)], "dropped-ok", "text");
      await expect(rendered).rejects.toBeInstanceOf(CustomStyleError);
      await expect(rendered).rejects.toThrow("took too long");
    });
    expect(await renderBibliographyIn(lib, [item(1)], "dropped-ok", "text")).toBe("Rosa Diaz. Lab notes 1");
  }, 60_000);
});

