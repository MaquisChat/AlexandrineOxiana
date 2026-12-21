import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { auditEvents, makeKit, makeProject, type Kit } from "../export/test-kit.js";
import * as atomic from "../fs/atomic.js";
import * as repo from "../repo/repo.js";
import { ResourceMissingError } from "../resources.js";
import { addCustomStyle, bundleAvailable, CUSTOM_STYLE_MAX_BYTES } from "./custom-styles.js";
import { helperUsage, reserveHelperBytes } from "./sandbox-input.js";
import * as sandbox from "./sandbox.js";

function style(id: string, title = "Import") {
  return `<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0">
    <info><title>${title}</title><id>http://example.org/styles/${id}</id></info>
    <citation><layout><text variable="title"/></layout></citation>
  </style>`;
}

describe.skipIf(!bundleAvailable())("style import charges", () => {
  let kit: Kit;
  let projectId: string;

  beforeEach(async () => {
    kit = await makeKit("ao-style-charge-");
    projectId = (await makeProject(kit)).id;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await kit.close();
    expect(helperUsage()).toBe(0);
  });

  const add = (xml: string) => addCustomStyle(kit.repo, projectId, xml);
  const events = async () => (await auditEvents(kit, kit.repo.getProject(projectId))).filter((e) => e.action === "style.add");

  it("charges each call before it can wait behind a probe, through the last write and audit", async () => {
    let resume!: (s: string) => void;
    const blocked = new Promise<string>((resolve) => { resume = resolve; });
    const probe = vi.spyOn(sandbox, "renderInSandbox").mockReturnValueOnce(blocked).mockResolvedValue("Probe");
    let atWrite = 0;
    let atAudit = 0;
    const write = atomic.writeSmallFileAtomic;
    vi.spyOn(atomic, "writeSmallFileAtomic").mockImplementation((...args) => {
      if (args[0].endsWith(".csl")) atWrite = helperUsage();
      return write(...args);
    });
    const audit = repo.appendLibraryEvent;
    vi.spyOn(repo, "appendLibraryEvent").mockImplementation((...args) => {
      if (args[2] === "style.add") atAudit = helperUsage();
      return audit(...args);
    });
    const first = style("charge-first");
    const running = add(first);
    await vi.waitFor(() => expect(probe).toHaveBeenCalledOnce());
    const active = helperUsage();
    const charges: number[] = [];
    const queued = ["a", "b", "c"].map((id) => style(`charge-${id}`, "紙".repeat(300_000)));
    const calls = queued.map((xml) => {
      const before = helperUsage();
      const call = add(xml);
      charges.push(helperUsage() - before);
      return call;
    });
    resume("Probe");
    expect(await Promise.all([running, ...calls])).toEqual(["charge-first", "charge-a", "charge-b", "charge-c"]);
    queued.forEach((xml, i) => expect(charges[i]).toBeGreaterThanOrEqual(2 * xml.length + 4096));
    expect(active).toBeGreaterThanOrEqual(2 * first.length + 4096);
    expect(atWrite).toBeGreaterThanOrEqual(charges[2]!);
    expect(atAudit).toBeGreaterThanOrEqual(charges[2]!);
    expect(await events()).toHaveLength(4);
    expect(await readFile(join(kit.lib.root, "styles", "charge-c.csl"), "utf8")).toBe(queued[2]);
  });

  it("keeps validation first and can retry identical bytes after pressure without a file or success audit", async () => {
    const probe = vi.spyOn(sandbox, "renderInSandbox").mockResolvedValue("Probe");
    const xml = style("charge-retry");
    const release = reserveHelperBytes(384 * 1024 * 1024);
    try {
      await expect(add("")).rejects.toThrow("This file is not well-formed XML, so it is not a CSL style.");
      await expect(add("紙".repeat(CUSTOM_STYLE_MAX_BYTES / 2))).rejects.toThrow("This style file is larger than 1 MB, so it was not imported.");
      await expect(add(xml)).rejects.toMatchObject({
        name: "CustomStyleError",
        message: "This CSL style took too long or needed too much memory to render, so it cannot be used.",
      });
      expect(probe).not.toHaveBeenCalled();
      expect(existsSync(join(kit.lib.root, "styles", "charge-retry.csl"))).toBe(false);
      expect(await events()).toHaveLength(0);
      expect(helperUsage()).toBe(384 * 1024 * 1024);
    } finally {
      release();
    }
    expect(await add(xml)).toBe("charge-retry");
    expect(await events()).toHaveLength(1);
  });

  it.each(["probe", "write"])("keeps the charge until a failed %s and releases it for retry", async (step) => {
    const xml = style("charge-error");
    const probe = vi.spyOn(sandbox, "renderInSandbox").mockResolvedValue("Probe");
    const error = step === "probe" ? new ResourceMissingError("the citation style sandbox") : new Error("write failed");
    let held = 0;
    const fail = async (): Promise<never> => {
      held = helperUsage();
      throw error;
    };
    if (step === "probe") probe.mockImplementationOnce(fail);
    else vi.spyOn(atomic, "writeSmallFileAtomic").mockImplementationOnce(fail);
    await expect(add(xml)).rejects.toBe(error);
    expect(held).toBeGreaterThanOrEqual(2 * xml.length + 4096);
    expect(helperUsage()).toBe(0);
    expect(await events()).toHaveLength(0);
    expect(await add(xml)).toBe("charge-error");
  });
});
