import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DOMParser } from "@xmldom/xmldom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import { createLibrary, type Library } from "../library.js";
import { openTestRepo } from "../repo/testing.js";
import { ResourceMissingError, sourceResolver, useResolverForTests } from "../resources.js";
import { addCustomStyle, bundleAvailable, listCustomStyles, renderBibliographyIn, renderCitationIn } from "./custom-styles.js";
import * as sandbox from "./sandbox.js";

const unusable = "This CSL style cannot be used: the citation processor could not load it.";
const tooSlow = "This CSL style took too long or needed too much memory to render, so it cannot be used.";
const tooComplex = "This CSL style is too complex to render (its macros call each other too many times), so it was not imported.";
const missing = "The library service cannot start part of its work: the citation style sandbox is missing from the installation. Reinstall the app.";

function style(id: string, citation = '<text variable="title"/>', macros = "") {
  return `<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0">
    <info><title>Test style</title><id>http://example.org/styles/${id}</id></info>
    ${macros}
    <citation><layout>${citation}</layout></citation>
    <bibliography><layout><text variable="title"/></layout></bibliography>
  </style>`;
}

const haveBundle = bundleAvailable();
if (!haveBundle && process.env.CI === "true") throw new Error("CSL bundle missing: run `pnpm fetch-csl` (scripts/fetch-csl.mjs)");

describe.skipIf(!haveBundle)("FR-961: custom style probe verdicts", () => {
  let dir: string;
  let lib: Library;
  let ring: KeyRing;
  let path: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ao-style-cache-"));
    ring = new KeyRing();
    lib = await createLibrary(join(dir, "Lib"), "Lib", {
      clock: () => new Date(), deviceId: "dev-A", hostname: "host-A", pid: process.pid,
      isPidAlive: () => true, appConfigDir: join(dir, "config"), settleMs: 0,
    });
    await mkdir(join(lib.root, "styles"), { recursive: true });
    path = join(lib.root, "styles", "cache-test.csl");
  });

  afterEach(async () => {
    useResolverForTests(undefined);
    vi.restoreAllMocks();
    await sandbox.shutdownSandbox();
    await lib.close();
    ring.clear();
    await rm(dir, { recursive: true, force: true });
  });

  async function refusedImport(xml: string, message: string, name = "CustomStyleError") {
    const repo = await openTestRepo(lib, ring, { scryptN: 1024, actor: "tester" });
    const { project } = await repo.createProject({
      name: "Test", encryption: { enabled: false },
      governanceYaml: `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
captureMethods: [manual_upload]
`,
    });
    await expect(addCustomStyle(repo, project.id, xml)).rejects.toMatchObject({ name, message });
    expect(await readdir(join(lib.root, "styles"))).toEqual([]);
    const audit = join(lib.root, project.folder, "audit");
    for (const file of await readdir(audit)) {
      expect(await readFile(join(audit, file), "utf8")).not.toContain('"action":"style.add"');
    }
  }

  const ids = async () => (await listCustomStyles(lib)).map((s) => s.id);

  it("reports a missing worker on import, then lists identical XML after the installation is repaired", async () => {
    const xml = style("repair");
    const sandboxWorkerUrl = vi.fn(() => { throw new ResourceMissingError("the citation style sandbox"); });
    useResolverForTests({ ...sourceResolver(), sandboxWorkerUrl });
    await refusedImport(xml, missing, "ResourceMissingError");
    sandboxWorkerUrl.mockClear();
    await writeFile(path, xml);
    expect(await ids()).toEqual([]);
    expect(sandboxWorkerUrl).toHaveBeenCalled();
    useResolverForTests(undefined);
    expect(await ids()).toEqual(["cache-test"]);
    expect(await readFile(path, "utf8")).toBe(xml);
  });

  it.each([
    ["error", unusable],
    ["resources", tooSlow],
    ["timeout", tooSlow],
  ] as const)("retries %s on listing while preserving direct import and resolved render outcomes", async (reason, message) => {
    const xml = style(reason);
    const failure = new sandbox.SandboxError("CSL STYLE ERROR", reason); // Only probe output counts.
    const render = vi.spyOn(sandbox, "renderInSandbox").mockRejectedValue(failure);
    await refusedImport(xml, message);
    await writeFile(path, xml);
    expect(await ids()).toEqual([]);
    render.mockResolvedValueOnce("Probe");
    expect(await ids()).toEqual(["cache-test"]);
    const item = { id: "1", type: "book", title: "Notes" };
    const expected = { name: "CustomStyleError", message };
    await expect(renderCitationIn(lib, [{ item }], "cache-test", "text")).rejects.toMatchObject(expected);
    await expect(renderBibliographyIn(lib, [item], "cache-test", "text")).rejects.toMatchObject(expected);
    expect(render.mock.calls.map(([req]) => req.kind)).toEqual(["probe", "probe", "probe", "citation", "bibliography"]);
  });

  it("retries an unexpected probe exception even if its message matches a known refusal", async () => {
    await writeFile(path, style("exception"));
    vi.spyOn(sandbox, "renderInSandbox").mockRejectedValueOnce(new Error(tooComplex)).mockResolvedValue("Probe");
    expect(await ids()).toEqual([]);
    expect(await ids()).toEqual(["cache-test"]);
  });

  it("remembers a style error in the probe output and rechecks changed XML under the same id", async () => {
    const xml = style("marker");
    const render = vi.spyOn(sandbox, "renderInSandbox").mockResolvedValue("Probe\n[CSL STYLE ERROR: missing title]");
    await refusedImport(xml, unusable);
    await writeFile(path, xml);
    expect(await ids()).toEqual([]);
    render.mockResolvedValue("Probe");
    expect(await ids()).toEqual([]);
    expect(render).toHaveBeenCalledTimes(2);
    await writeFile(path, xml + "\n");
    expect(await ids()).toEqual(["cache-test"]);
    expect(await ids()).toEqual(["cache-test"]);
    expect(render).toHaveBeenCalledTimes(3);
  });

  it("remembers a static macro refusal without entering the sandbox", async () => {
    const xml = style("recursive", '<text macro="loop"/>', '<macro name="loop"><text macro="loop"/></macro>');
    const render = vi.spyOn(sandbox, "renderInSandbox").mockResolvedValue("Probe");
    await refusedImport(xml, tooComplex);
    await writeFile(path, xml);
    const parse = vi.spyOn(DOMParser.prototype, "parseFromString");
    expect(await ids()).toEqual([]);
    expect(parse).toHaveBeenCalledTimes(2); // Inspection plus macro walk.
    parse.mockClear();
    expect(await ids()).toEqual([]);
    expect(parse).toHaveBeenCalledTimes(1); // Inspection only.
    expect(render).not.toHaveBeenCalled();
  });
});
