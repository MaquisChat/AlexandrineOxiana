import { AsyncResource } from "node:async_hooks";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CslBundleMissingError, UnknownStyleError, toCslItem, type CslItem } from "@ao/core";
import * as styles from "../citation/custom-styles.js";
import { addCustomStyle, bundleAvailable, CustomStyleError } from "../citation/custom-styles.js";
import { helperUsage, reserveHelperBytes, type HelperBudget } from "../citation/sandbox-input.js";
import type { SandboxRequest } from "../citation/sandbox.js";
import * as atomic from "../fs/atomic.js";
import { whileOpen } from "../library.js";
import { LibraryClosedError, PolicyDeniedError, RecoveryPendingError } from "../repo/errors.js";
import * as io from "../repo/io.js";
import * as repo from "../repo/repo.js";
import { citeSources, exportBibliography } from "./bibliography.js";
import { CitationConsumer } from "./citation-consumer.js";
import { addSource, auditEvents, DEID_GOV, makeKit, makeProject, PSEUDO_GOV, type Kit } from "./test-kit.js";

// The pool transfers the exact decoded size before releasing its own reservation.
const render = vi.hoisted(() => vi.fn<(req: SandboxRequest, consumer?: HelperBudget) => Promise<string>>());
vi.mock("../citation/sandbox.js", async (original) => ({
  ...(await original<typeof import("../citation/sandbox.js")>()),
  renderInSandbox: render,
  renderForConsumer: render,
}));

const xml = `<style xmlns="http://purl.org/net/xbiblio/csl" version="1.0">
  <info><title>Budget</title><id>http://example.org/fixture-consumer</id></info>
  <citation><layout><text variable="title"/></layout></citation>
</style>`;
const MiB = 1024 * 1024;
const slow = new CustomStyleError("This CSL style took too long or needed too much memory to render, so it cannot be used.");
let kit: Kit;
let body: string;
let items: CslItem[];
let atRender: number;
let atWrite: number;
let atAudit: number;

beforeEach(async () => {
  kit = await makeKit("ao-bib-budget-");
  body = "bibliography";
  items = [];
  atRender = atWrite = atAudit = 0;
  render.mockImplementation(async (req, consumer) => {
    if (req.kind === "probe") return "probe";
    items = req.items;
    atRender = helperUsage();
    consumer?.grow(body.length * 2);
    return body;
  });
  const write = atomic.writeFileAtomic;
  vi.spyOn(atomic, "writeFileAtomic").mockImplementation((...args) => {
    if (args[0].includes("bibliography - ")) atWrite = helperUsage();
    return write(...args);
  });
  const core = kit.repo["core"];
  const audit = core.auditNow.bind(core);
  vi.spyOn(core, "auditNow").mockImplementation(async (state, event) => {
    await audit(state, event);
    if (event.action.startsWith("export.")) atAudit = helperUsage();
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await kit.close();
  expect(helperUsage()).toBe(0);
});

describe.skipIf(!bundleAvailable())("imported citation consumers", () => {
  it("charges the original request before selection and the first read, even for a tag or collection scan", async () => {
    const p = await makeProject(kit);
    const tag = await kit.repo.createTag(p.id, "target");
    const collection = await kit.repo.createCollection(p.id, "target");
    const a = await addSource(kit, p, { title: "A", tagIds: [tag.id], collectionIds: [collection.id] });
    const id = await addCustomStyle(kit.repo, p.id, xml);
    const opts = { requestBytes: 2 * MiB };
    const seen: number[] = [];
    const get = kit.repo.getSource.bind(kit.repo);
    vi.spyOn(kit.repo, "getSource").mockImplementation((...args) => {
      seen.push(helperUsage());
      return get(...args);
    });
    const cite = citeSources(kit.repo, p.id, [{ sourceId: a.source.id }], id, "text", opts);
    seen.push(helperUsage());
    await cite;
    for (const selection of [{ sourceIds: [a.source.id] }, { tagId: tag.id }, { collectionId: collection.id }]) {
      const bib = exportBibliography(kit.repo, p.id, selection, id, "text", undefined, opts);
      seen.push(helperUsage());
      await bib;
    }
    expect(Math.min(...seen)).toBeGreaterThanOrEqual(opts.requestBytes);
  });

  it("keeps a padded family name charged when CSL retains only its trimmed slice", async () => {
    const p = await makeProject(kit);
    const a = await addSource(kit, p, { title: "A" });
    const id = await addCustomStyle(kit.repo, p.id, xml);
    const family = " ".repeat(128 * 1024) + "An invented surname";
    a.source.creators = [{ family, role: "author" }];
    vi.spyOn(kit.repo, "getSource").mockResolvedValue(a);
    await exportBibliography(kit.repo, p.id, { sourceIds: [a.source.id] }, id, "text");
    expect(items[0]?.author).toEqual([{ family: family.trim() }]);
    expect(atRender).toBeGreaterThanOrEqual(family.length * 2);
  });

  it("keeps each repeated citation's locator, order and charge after one source decision", async () => {
    const p = await makeProject(kit);
    const a = await addSource(kit, p, { title: "A" });
    const id = await addCustomStyle(kit.repo, p.id, xml);
    const sourceId = a.source.id;
    const publisher = "字".repeat(64 * 1024);
    a.source.publisher = publisher;
    vi.spyOn(kit.repo, "getSource").mockResolvedValue(a);
    const auth = vi.spyOn(repo, "authorizeProcessing");
    const refs = [9, 3, 6].map((page) => ({
      sourceId,
      anchor: { kind: "pdf" as const, id: "11111111-1111-4111-8111-11111111111" + page, assetId: sourceId, page, rects: [{ x: 0, y: 0, w: 1, h: 1 }] },
    }));
    expect(await citeSources(kit.repo, p.id, refs, id, "text")).toBe(body);
    expect(auth).toHaveBeenCalledTimes(1);
    expect(items).toHaveLength(3);
    expect(render.mock.lastCall?.[0].cites).toEqual(["9", "3", "6"].map((locator) => ({ id: sourceId, label: "page", locator })));
    expect(atRender).toBeGreaterThanOrEqual((1 + refs.length) * 2 * publisher.length);
    expect((await auditEvents(kit, p)).filter((e) => e.action === "export.citation")).toMatchObject([
      { details: { exported: 3, withheld: 0 } },
    ]);
  });

  describe.each(["cite", "bibliography"])("%s under pressure", (op) => {
    const run = (pid: string, sourceIds: string[], style: string) => op === "cite"
      ? citeSources(kit.repo, pid, sourceIds.map((sourceId) => ({ sourceId })), style, "text")
      : exportBibliography(kit.repo, pid, { sourceIds }, style, "text");

    it("keeps the original source decisions if the caller edits its selection during a read", async () => {
      const p = await makeProject(kit);
      const a = await addSource(kit, p, { title: "A" });
      const b = await addSource(kit, p, { title: "B" });
      const id = await addCustomStyle(kit.repo, p.id, xml);
      b.source.participantIds = ["participant"];
      const sourceIds = [a.source.id, b.source.id];
      const refs = sourceIds.map((sourceId) => ({ sourceId }));
      const get = vi.spyOn(kit.repo, "getSource").mockImplementation(async (_, sid) => {
        sourceIds[1] = a.source.id;
        refs[1]!.sourceId = a.source.id;
        return sid === a.source.id ? a : b;
      });
      const release = reserveHelperBytes(384 * MiB);
      try {
        const work = op === "cite"
          ? citeSources(kit.repo, p.id, refs, id, "text")
          : exportBibliography(kit.repo, p.id, { sourceIds }, id, "text");
        await expect(work).rejects.toMatchObject({ reason: "no-list" });
        expect(get.mock.calls).toEqual([[p.id, a.source.id], [p.id, b.source.id]]);
      } finally {
        release();
      }
    });

    it.each([
      ["imported", "duplicate"], ["missing-style", "duplicate"], ["apa", "duplicate"],
      ["imported", "last"], ["missing-style", "last"], ["apa", "last"],
    ])("keeps the original participant for a large %s request when the %s ID changes", async (style, edit) => {
      const p = await makeProject(kit);
      const a = await addSource(kit, p, { title: "A" });
      const b = await addSource(kit, p, { title: "B" });
      const id = style === "imported" ? await addCustomStyle(kit.repo, p.id, xml) : style;
      b.source.participantIds = ["participant"];
      const sourceIds = Array<string>(op === "cite" ? 4097 : 100_001).fill(a.source.id);
      sourceIds[sourceIds.length - 1] = b.source.id;
      const refs = op === "cite" ? sourceIds.map((sourceId) => ({ sourceId })) : [];
      const get = vi.spyOn(kit.repo, "getSource").mockImplementation(async (_, sid) => {
        if (sid === a.source.id) {
          const index = edit === "duplicate" ? 1 : sourceIds.length - 1;
          const replacement = edit === "duplicate" ? b.source.id : a.source.id;
          if (op === "cite") refs[index]!.sourceId = replacement;
          else sourceIds[index] = replacement;
          return a;
        }
        return b;
      });
      const auth = vi.spyOn(repo, "authorizeProcessing");
      // The refusal must precede even bundled rendering. Avoid formatting thousands of duplicate locators on failure.
      const cite = vi.spyOn(styles, "renderCitationIn").mockResolvedValue("A");
      const release = reserveHelperBytes(384 * MiB);
      try {
        const work = op === "cite"
          ? citeSources(kit.repo, p.id, refs, id, "text")
          : exportBibliography(kit.repo, p.id, { sourceIds }, id, "text");
        await expect.soft(work).rejects.toMatchObject({ reason: "no-list" });
        expect.soft(get.mock.calls).toEqual([[p.id, a.source.id], [p.id, b.source.id]]);
        expect.soft(auth).toHaveBeenCalledTimes(2);
        expect.soft(cite.mock.calls.length).toBe(0);
        expect(helperUsage()).toBe(384 * MiB);
      } finally {
        release();
      }
      expect.soft(await readdir(join(kit.lib.root, "Exports"))).toEqual([]);
      expect((await auditEvents(kit, p)).filter((e) => e.action.startsWith("export"))).toEqual([]);
    });

    it("checks each distinct source once for direct API input larger than the route permits", async () => {
      const p = await makeProject(kit);
      const a = await addSource(kit, p, { title: "A" });
      const b = await addSource(kit, p, { title: "B" });
      const c = await addSource(kit, p, { title: "C" });
      const id = await addCustomStyle(kit.repo, p.id, xml);
      c.source.participantIds = ["participant"];
      const ids = Array<string>(op === "cite" ? 8194 : 100_002).fill(a.source.id);
      ids[1] = ids[4097] = b.source.id;
      ids[ids.length - 1] = c.source.id;
      const get = vi.spyOn(kit.repo, "getSource").mockImplementation(async (_, sid) => sid === a.source.id ? a : sid === b.source.id ? b : c);
      const auth = vi.spyOn(repo, "authorizeProcessing");
      const release = reserveHelperBytes(384 * MiB);
      try {
        await expect(run(p.id, ids, id)).rejects.toMatchObject({ reason: "no-list" });
        expect(get.mock.calls).toEqual([[p.id, a.source.id], [p.id, b.source.id], [p.id, c.source.id]]);
        expect(auth).toHaveBeenCalledTimes(3);
        expect(helperUsage()).toBe(384 * MiB);
      } finally {
        release();
      }
    });

    it.each(["no-list", "no-code"])("preserves a later %s ahead of missing styles and render pressure", async (reason) => {
      const encrypted = reason === "no-code";
      const p = await makeProject(kit, encrypted ? PSEUDO_GOV : undefined, encrypted);
      const a = await addSource(kit, p, { title: "A" });
      const b = await addSource(kit, p, { title: "B", identifiable: encrypted });
      const id = await addCustomStyle(kit.repo, p.id, xml);
      b.source.participantIds = ["participant"];
      b.source.creators = [{ family: "Uncoded", role: "author" }];
      vi.spyOn(kit.repo, "getSource").mockImplementation(async (_, sid) => sid === a.source.id ? a : b);
      const ids = [a.source.id, a.source.id, b.source.id];
      const auth = vi.spyOn(repo, "authorizeProcessing");
      for (const style of [id, "missing-style"]) {
        await expect(run(p.id, ids, style)).rejects.toMatchObject({ reason });
        const release = reserveHelperBytes(384 * MiB);
        try {
          await expect(run(p.id, ids, style)).rejects.toMatchObject({ reason });
          expect(helperUsage()).toBe(384 * MiB);
        } finally {
          release();
        }
      }
      expect(auth).toHaveBeenCalledTimes(8);
      expect(ids).toEqual([a.source.id, a.source.id, b.source.id]);
      expect(atRender).toBe(0);
      expect(atAudit).toBe(0);
      expect(await readdir(join(kit.lib.root, "Exports"))).toEqual([]);
    });

    it("audits a later denial once even after a participant error and a failed reservation", async () => {
      const p = await makeProject(kit);
      const a = await addSource(kit, p, { title: "A" });
      const b = await addSource(kit, p, { title: "B" });
      const id = await addCustomStyle(kit.repo, p.id, xml);
      a.source.participantIds = ["participant"];
      vi.spyOn(kit.repo, "getSource").mockImplementation(async (_, sid) => {
        if (sid === a.source.id) return a;
        await writeFile(join(kit.lib.root, p.folder, "governance.yaml"), "identifiability: [not, a, mapping]\n");
        return b;
      });
      const release = reserveHelperBytes(384 * MiB);
      try {
        await expect(run(p.id, [a.source.id, b.source.id], id)).rejects.toBeInstanceOf(PolicyDeniedError);
      } finally {
        release();
      }
      const events = (await auditEvents(kit, p)).filter((e) => e.action.startsWith("export"));
      expect(events).toMatchObject([{ action: "export", entity: { id: b.source.id }, decision: { result: "deny" } }]);
      expect(await readdir(join(kit.lib.root, "Exports"))).toEqual([]);
    });

    it("preserves a participant error from an admitted source if the next record cannot fit", async () => {
      const p = await makeProject(kit);
      const a = await addSource(kit, p, { title: "A" });
      const b = await addSource(kit, p, { title: "B" });
      const id = await addCustomStyle(kit.repo, p.id, xml);
      a.source.participantIds = ["participant"];
      b.source.publisher = "文".repeat(MiB);
      vi.spyOn(kit.repo, "getSource").mockImplementation(async (_, sid) => sid === a.source.id ? a : b);
      const release = reserveHelperBytes(383 * MiB);
      try {
        await expect(run(p.id, [a.source.id, b.source.id], id)).rejects.toMatchObject({ reason: "no-list" });
        expect(helperUsage()).toBe(383 * MiB);
      } finally {
        release();
      }
    });

    it("still refuses an otherwise permitted import or unknown style without rendering or auditing", async () => {
      const p = await makeProject(kit);
      const a = await addSource(kit, p, { title: "A" });
      const id = await addCustomStyle(kit.repo, p.id, xml);
      const release = reserveHelperBytes(384 * MiB);
      try {
        await expect(run(p.id, [a.source.id], id)).rejects.toThrow(slow);
        await expect(run(p.id, [a.source.id], "missing-style")).rejects.toBeInstanceOf(UnknownStyleError);
        expect(helperUsage()).toBe(384 * MiB);
      } finally {
        release();
      }
      expect(atRender).toBe(0);
      expect((await auditEvents(kit, p)).filter((e) => e.action.startsWith("export"))).toEqual([]);
      expect(await readdir(join(kit.lib.root, "Exports"))).toEqual([]);
    });
  });

  it.each(["close during render", "session ended in queue", "recovery pending in queue"])("FR-962: releases a refused bibliography without creating its folder (%s)", async (stop) => {
    const p = await makeProject(kit);
    const a = await addSource(kit, p, { title: "A" });
    const id = await addCustomStyle(kit.repo, p.id, xml);
    const dir = join(kit.tmp, "external");
    const core = kit.repo["core"];
    const session = new AbortController();
    const original = styles.renderBibliographyIn;
    vi.spyOn(styles, "renderBibliographyIn").mockImplementation(async (...args) => {
      expect(core.inRunningTurn()).toBe(false);
      const result = await original(...args);
      if (stop === "close during render") {
        await kit.lib.close();
      } else {
        // Intervene after submission, before the real queue's first microtask starts this turn.
        const serial = core.serial.bind(core);
        vi.spyOn(core, "serial").mockImplementationOnce((run) => {
          const queued = serial(run);
          if (stop === "session ended in queue") session.abort();
          else core.state(p.id).recoveryPending = true;
          return queued;
        });
      }
      return result;
    });
    const work = whileOpen(kit.lib, session.signal, () => exportBibliography(kit.repo, p.id, { sourceIds: [a.source.id] }, id, "text", dir));
    await expect(work).rejects.toBeInstanceOf(stop === "recovery pending in queue" ? RecoveryPendingError : LibraryClosedError);
    expect(atRender).toBeGreaterThan(0);
    expect(helperUsage()).toBe(0);
    expect((await auditEvents(kit, p)).filter((e) => e.action === "export.bibliography")).toEqual([]);
    expect(atWrite).toBe(0);
    await expect(readdir(dir)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("FR-962: close waits for an admitted publication and its charged audit before releasing the library", async () => {
    const p = await makeProject(kit);
    const a = await addSource(kit, p, { title: "A" });
    const id = await addCustomStyle(kit.repo, p.id, xml);
    const dir = join(kit.lib.root, "Exports");
    let closing: Promise<void> | undefined;
    let chargedAtAudit = 0;
    // Close from the test's context, outside the save's running turn.
    const close = AsyncResource.bind(() => kit.lib.close({ beforeRelease: () => { chargedAtAudit = atAudit; } }));
    const list = io.namesIn;
    vi.spyOn(io, "namesIn").mockImplementation(async (folder) => {
      const names = await list(folder);
      if (folder === dir) closing = close();
      return names;
    });
    const result = await exportBibliography(kit.repo, p.id, { sourceIds: [a.source.id] }, id, "text");
    expect(closing).toBeDefined();
    await closing;
    expect(chargedAtAudit).toBeGreaterThanOrEqual(2 * result.content.length);
    expect(await readFile(result.path!, "utf8")).toBe(result.content);
    expect((await auditEvents(kit, p)).filter((e) => e.action === "export.bibliography")).toHaveLength(1);
  });

  it("charges the first source before loading the second, the file before writing and the result through audit", async () => {
    const p = await makeProject(kit);
    const a = await addSource(kit, p, { title: "A" });
    const b = await addSource(kit, p, { title: "B" });
    const id = await addCustomStyle(kit.repo, p.id, xml);
    const large = "書".repeat(128 * 1024);
    let second = 0;
    const get = kit.repo.getSource.bind(kit.repo);
    vi.spyOn(kit.repo, "getSource").mockImplementation(async (pid, sid) => {
      if (sid === b.source.id) second = helperUsage();
      const sf = await get(pid, sid);
      if (sid === a.source.id) sf.source.publisher = large;
      return sf;
    });
    body = "題".repeat(512 * 1024);
    const result = await exportBibliography(kit.repo, p.id, { sourceIds: [a.source.id, b.source.id] }, id, "text");
    expect(second).toBeGreaterThanOrEqual(large.length * 2);
    expect(atRender).toBeGreaterThanOrEqual(large.length * 2);
    expect(atWrite).toBeGreaterThanOrEqual(2 * result.content.length + Buffer.byteLength(result.content));
    expect(atAudit).toBeGreaterThanOrEqual(2 * result.content.length);
    expect(await readFile(result.path!, "utf8")).toBe(result.content);
  });

  it("preserves the fields read by toCslItem including media, creator codes and title replacement", async () => {
    const p = await makeProject(kit, PSEUDO_GOV, true);
    const sf = await addSource(kit, p, {
      title: "A paper by Maria Cocina", type: "social-post", creators: [{ literal: "Maria Cocina", role: "uploader" }],
      identifiers: { doi: "10.1000/demo", isbn: ["isbn"], issn: "issn" }, container: "Review", issued: "2000", identifiable: true,
    });
    const id = await addCustomStyle(kit.repo, p.id, xml);
    Object.assign(sf.source, { volume: "I", number: "2", page: "3", edition: "first", publisherPlace: "Bath", accessed: "2020-01-02T00:00:00Z" });
    sf.assets = [{ role: "original", kind: "other", mime: "VIDEO/mp4" } as typeof sf.assets[number]];
    vi.spyOn(kit.repo, "getSource").mockResolvedValue(sf);
    await citeSources(kit.repo, p.id, [{ sourceId: sf.source.id }], id, "html");
    const expected = toCslItem(sf, { citationLanguage: "en", translatedTitles: "off", script: "original", requireParticipantCodes: true, pseudonyms: new Map([["Maria Cocina", "P-001"]]) });
    expect(items).toEqual([expected]);
    expect(items[0]).toMatchObject({ author: [{ literal: "P-001" }], title: "A paper by P-001", genre: "Video" });
    expect(atAudit).toBeGreaterThanOrEqual(body.length * 2);
  });

  it("keeps the RTF line bytes, whitespace and notes without an array entry per line", async () => {
    const p = await makeProject(kit, DEID_GOV);
    const a = await addSource(kit, p, { title: "Allowed" });
    const b = await addSource(kit, p, { title: "Withheld", identifiable: true });
    const id = await addCustomStyle(kit.repo, p.id, xml);
    const long = "亞".repeat(75_000);
    body = `  \n\uFEFF\n\u2000\n\tWord\r\n\n \ud800 \n${"a\n".repeat(120_000)}${long}\n`;
    const split = String.prototype.split;
    const guard = vi.spyOn(String.prototype, "split").mockImplementation(function (this: string, sep: unknown, limit?: number) {
      if (sep === "\n" && this.valueOf() === body) throw new Error("unbounded RTF split");
      return Reflect.apply(split, this, [sep, limit]);
    });
    const result = await exportBibliography(kit.repo, p.id, { sourceIds: [a.source.id, b.source.id] }, id, "rtf");
    guard.mockRestore();
    const expected = String.raw`{\rtf1\ansi\uc1\deff0{\fonttbl{\f0 Times New Roman;}}\f0\fs24` +
      `\n\tWord\r\\par\n \ud800 \\par\n${"a\\par\n".repeat(120_000)}${long}\\par\n1 source withheld by project policy\\par\n}\n`;
    expect(result.content).toBe(expected);
    expect((await readFile(result.path!)).equals(Buffer.from(expected))).toBe(true);
  });

  it("does not retain a wide RTF body in RegExp.input after a formatting refusal", async () => {
    const p = await makeProject(kit);
    const a = await addSource(kit, p, { title: "A" });
    const id = await addCustomStyle(kit.repo, p.id, xml);
    // The decoded body fits in the remaining MiB, but its formatted copy does not.
    body = "a".repeat(400_000) + "Ā";
    const format = vi.spyOn(CitationConsumer.prototype, "format");
    const release = reserveHelperBytes(383 * MiB);
    let failure: unknown;
    try {
      await exportBibliography(kit.repo, p.id, { sourceIds: [a.source.id] }, id, "rtf");
    } catch (error) {
      failure = error;
    } finally {
      release();
    }
    // Capture before a matcher can replace the last successful regex subject.
    const retained = RegExp.input === body;
    expect(format).toHaveBeenCalledTimes(1);
    expect(format.mock.calls[0]![0]).toBeGreaterThan(4 * body.length);
    expect(failure).toEqual(slow);
    expect(helperUsage()).toBe(0);
    expect(retained).toBe(false);
  });

  it("rejects pressure before a file or success audit and an ordinary export works again", async () => {
    const p = await makeProject(kit);
    const a = await addSource(kit, p, { title: "A" });
    const id = await addCustomStyle(kit.repo, p.id, xml);
    const selection = { sourceIds: [a.source.id] };
    const release = reserveHelperBytes(383 * MiB);
    body = "a\n".repeat(200_000);
    try {
      await expect(exportBibliography(kit.repo, p.id, selection, id, "rtf").then(() => undefined)).rejects.toThrow(slow);
      expect(await readdir(join(kit.lib.root, "Exports"))).toEqual([]);
      expect((await auditEvents(kit, p)).filter((e) => e.action === "export.bibliography")).toEqual([]);
      expect(helperUsage()).toBe(383 * MiB);
    } finally {
      release();
    }
    body = "ok";
    expect((await exportBibliography(kit.repo, p.id, selection, id, "text")).content).toBe("ok\n");
  });

  it("omits a closed response's JSON copy but keeps the decoded result, document and file write charged", async () => {
    const p = await makeProject(kit);
    const a = await addSource(kit, p, { title: "A" });
    const id = await addCustomStyle(kit.repo, p.id, xml);
    const opts = { responseDone: Promise.resolve() };
    body = "\u0000".repeat(12 * MiB);
    const other = 272 * MiB;
    const release = reserveHelperBytes(other);
    try {
      const result = await exportBibliography(kit.repo, p.id, { sourceIds: [a.source.id] }, id, "text", undefined, opts);
      expect(result.content).toBe(body + "\n");
      const retained = other + 2 * (body.length + result.content.length);
      expect(atWrite).toBeGreaterThanOrEqual(retained + Buffer.byteLength(result.content));
      expect(atAudit).toBeGreaterThanOrEqual(retained);
      expect(helperUsage()).toBe(other);
      expect(await citeSources(kit.repo, p.id, [{ sourceId: a.source.id }], id, "text", opts)).toBe(body);
      expect(atAudit).toBeGreaterThanOrEqual(other + 2 * body.length);
      expect(helperUsage()).toBe(other);
    } finally {
      release();
    }
  });

  it("checking whether a style is bundled never masks the existing participant refusal", async () => {
    const p = await makeProject(kit);
    const a = await addSource(kit, p, { title: "A" });
    a.source.participantIds = ["participant"];
    vi.spyOn(kit.repo, "getSource").mockResolvedValue(a);
    vi.spyOn(styles, "bundledCslLoader").mockImplementation(() => { throw new CslBundleMissingError(); });
    await expect(citeSources(kit.repo, p.id, [{ sourceId: a.source.id }], "apa", "text")).rejects.toMatchObject({ reason: "no-list" });
  });

  it("does not charge a bundled style, its imported alias or an all-withheld result", async () => {
    const p = await makeProject(kit, DEID_GOV);
    const a = await addSource(kit, p, { title: "A" });
    const b = await addSource(kit, p, { title: "Withheld", identifiable: true });
    const dependent = xml.replace("</info>", '<link rel="independent-parent" href="http://www.zotero.org/styles/apa"/></info>');
    const id = await addCustomStyle(kit.repo, p.id, dependent);
    const release = reserveHelperBytes(384 * MiB);
    try {
      const cite = (style: string, sourceId: string) => citeSources(kit.repo, p.id, [{ sourceId }], style, "text");
      expect(await cite(id, a.source.id)).toBe(await cite("apa", a.source.id));
      const bib = (style: string, sourceIds: string[]) => exportBibliography(kit.repo, p.id, { sourceIds }, style, "text");
      expect((await bib(id, [a.source.id])).content).toBe((await bib("apa", [a.source.id])).content);
      const loader = vi.spyOn(styles, "libraryCslLoader");
      expect(await cite("absent", b.source.id)).toBe("[1 source withheld by project policy]");
      expect(await citeSources(kit.repo, p.id, [], "absent", "text")).toBe("");
      expect((await bib("absent", [b.source.id])).withheld).toBe(1);
      expect((await bib("absent", [])).withheld).toBe(0);
      expect(loader).not.toHaveBeenCalled();
    } finally {
      release();
    }
  });
});
