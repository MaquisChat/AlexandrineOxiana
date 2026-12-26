import { link, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Project, SourceFile, SourceType } from "@ao/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HelperBudget, helperUsage } from "../citation/sandbox-input.js";
import { DEID_GOV, PASS, auditEvents, makeKit, makeProject, plainOf, scratchFile, walk, type Kit } from "../export/test-kit.js";
import { sourceTest } from "../fs/source-stop.js";
import { createIndexSink, IndexHandle, search } from "../index/index.js";
import { LibraryClosedError, PolicyDeniedError, ProjectLockedError } from "../repo/errors.js";
import * as io from "../repo/io.js";
import { projectReviewEntries } from "../repo/repo.js";
import { pauseBetweenSourceFilesForTests } from "../repo/sources.js";
import { seams, SimulatedCrash } from "../repo/testing.js";
import { destroyRaw } from "../retention.js";
import { confirmField } from "../source-actions.js";
import { WorkerClient } from "../worker-client.js";
import { addPageText, pagesWithoutText } from "../index.js";
import { captureBrowserPage, startCaptureText, stripHtmlSnapshot } from "./browser-capture.js";
import { disposePageText, PAGE_TEXT_MAX_CHARS, pageTextIdle, pageTextJob, pageTextStats } from "./page-text.js";
import { holdPageTextWorkers, type HeldPageTextWorker } from "./page-text-testing.js";

const GOV = DEID_GOV.replace("downloader]", "downloader, browser_capture, page_fetch]");
const HTML = `<html><head><meta name="citation_title" content="Declaredqz">
<meta name="citation_author" content="Lima, Ana"><meta name="citation_publication_date" content="2019/03/04">
<meta property="og:site_name" content="Siteqz"></head><body><p>Tagolder unlistedbodyqz</p>
<img src="https://example.invalid/never"></body></html>`;
const title = (value: string) => ({ variants: [{ lang: "und", kind: "original" as const, value }] });
let kit: Kit;
let held: HeldPageTextWorker | undefined;
let handle: IndexHandle | undefined;
beforeEach(async () => { kit = await makeKit("ao-page-backfill-"); });
afterEach(async () => {
  pauseBetweenSourceFilesForTests(undefined);
  seams.crashAt = undefined;
  delete sourceTest.before;
  await held?.release();
  await kit.lib.close();
  await pageTextIdle(kit.repo);
  await vi.waitFor(() => expect(pageTextStats().occupied).toBe(0)); // a place outlives its job until its process has ended
  await held?.dispose();
  held = undefined;
  handle?.close();
  handle = undefined;
  vi.restoreAllMocks();
  await kit.close();
});

async function saved(p: Project, name = "Older", html = HTML, type: SourceType = "webpage", method: "browser_capture" | "page_fetch" | "manual_upload" = "browser_capture") {
  const path = await scratchFile(kit, "page.html", html);
  return kit.repo.createSource(p.id, {
    projectIds: [p.id], type, title: title(name), creators: [], identifiers: { url: "https://example.org/page" },
    caseAttributes: {}, availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [],
  }, html ? [{ path, role: "original", handling: "copy", kind: "html-snapshot", ext: "html", mime: "text/html" }] : [], {
    provenance: { captureMethod: method, capturedAt: kit.clock.now.toISOString(), tool: { name: "test", version: "1" },
      fileHashes: {}, legal: { status: "public" }, identifiable: true },
  });
}
const original = (sf: SourceFile) => join(kit.lib.root, sf.assets[0]!.path);
const derives = async (p: Project) => (await auditEvents(kit, p)).filter((e) => e.details?.op === "asset.derive");
const declared = (sf: SourceFile) => sf.fieldEvidence.filter((e) => e.source.provider === "page-declared");

it("only ordinary browser pages, in folder order, with one unambiguous snapshot", async () => {
  const p = await makeProject(kit, GOV);
  const z = await saved(p, "Zed");
  const a = await saved(p, "Able");
  const other = [await saved(p, "Post", HTML, "social-post"), await saved(p, "File", HTML, "webpage", "manual_upload"), await saved(p, "Missing", "")];
  const multi = await saved(p, "Two");
  await kit.repo.addOriginalAsset(p.id, multi.source.id, { label: "Second", fromPath: await scratchFile(kit, "two.html", HTML), kind: "html-snapshot", ext: "html" });
  for (const sf of [...other, multi]) expect(await addPageText(kit.repo, p.id, sf.source.id)).toBe("gone");
  expect(await pagesWithoutText(kit.repo, p.id)).toEqual([a.source.id, z.source.id]);
});

it.each(["browser_capture", "page_fetch"] as const)("%s retry makes text searchable, adds all declarations, preserves a confirmation and never submits or fetches", async (method) => {
  handle = new IndexHandle(kit.lib.root);
  await kit.reopen({ index: createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring }) });
  const p = await makeProject(kit, GOV);
  const { source: { id } } = await saved(p, "Older", HTML, "webpage", method);
  const before = await confirmField(kit.repo, p.id, id, "/title", title("My title"));
  const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error());
  const submit = vi.spyOn(WorkerClient.prototype, "submit").mockRejectedValue(new Error());
  expect((await Promise.all([addPageText(kit.repo, p.id, id), addPageText(kit.repo, p.id, id)])).sort()).toEqual(["added", "gone"]);
  expect(await addPageText(kit.repo, p.id, id)).toBe("gone");
  expect(await pagesWithoutText(kit.repo, p.id)).toEqual([]);
  const after = await kit.repo.getSource(p.id, id);
  expect(after.source).toEqual(before.source);
  expect(after.assets).toEqual([before.assets[0], expect.objectContaining({ kind: "page-text", derivation: expect.objectContaining({ parents: [before.assets[0]!.id], triggeredBy: "researcher" }) })]);
  expect(await readFile(original(before), "utf8")).toBe(HTML);
  expect(after.fieldEvidence.slice(0, before.fieldEvidence.length)).toEqual(before.fieldEvidence);
  expect(declared(after).map((e) => [e.field, e.quote])).toEqual([["/title", "Declaredqz"], ["/creators", "Lima, Ana"], ["/issued", "2019/03/04"], ["/container", "Siteqz"]]);
  expect(after.verification["/title"]).toEqual(before.verification["/title"]);
  expect(after.verification["/title"]?.status).toBe("user-confirmed");
  for (const e of declared(after)) expect(after.verification[e.field]).toBeDefined();
  expect(search(handle.db, { projectId: p.id, text: "unlistedbodyqz" }).items.map((i) => i.id)).toEqual([id]);
  expect(await derives(p)).toHaveLength(1);
  expect(JSON.stringify(await derives(p))).not.toMatch(/Declaredqz|unlistedbodyqz/);
  expect(fetch).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
});

it("no text, tampered bytes and a second name for the original do not write; repairing the bytes permits retry", async () => {
  const p = await makeProject(kit, GOV);
  const empty = await saved(p, "Image", "<title>Empty</title><img>");
  expect(await addPageText(kit.repo, p.id, empty.source.id)).toBe("no-text");
  const sf = await saved(p);
  const add = () => addPageText(kit.repo, p.id, sf.source.id);
  await writeFile(original(sf), HTML.replace("Declared", "HACKED!!"));
  expect(await add()).toBe("unreadable");
  await writeFile(original(sf), HTML);
  await link(original(sf), join(kit.tmp, "link"));
  expect(await add()).toBe("unreadable");
  expect(await derives(p)).toHaveLength(0);
  await rename(original(sf), join(kit.tmp, "old"));
  await writeFile(original(sf), HTML);
  expect(await add()).toBe("added");
});

it("replacing the snapshot during the write rolls back text, evidence, review and search until retry", async () => {
  handle = new IndexHandle(kit.lib.root);
  await kit.reopen({ index: createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring }) });
  const p = await makeProject(kit, GOV);
  const sf = await saved(p);
  const id = sf.source.id;
  const review = await projectReviewEntries(kit.repo, p.id);
  const changed = HTML.replace("Declared", "Tampered");
  const replacement = await scratchFile(kit, "replacement.html", changed);
  pauseBetweenSourceFilesForTests(async () => {
    await rename(replacement, original(sf));
  });
  expect(await addPageText(kit.repo, p.id, id)).toBe("unreadable");
  pauseBetweenSourceFilesForTests(undefined);
  expect(await readFile(original(sf), "utf8")).toBe(changed);
  expect(await kit.repo.getSource(p.id, id)).toEqual(sf);
  expect(await walk(join(kit.lib.root, sf.source.folder, "derived"))).toEqual([]);
  expect(await projectReviewEntries(kit.repo, p.id)).toEqual(review);
  expect(search(handle.db, { projectId: p.id, text: "unlistedbodyqz" }).items).toEqual([]);
  expect(await pagesWithoutText(kit.repo, p.id)).toEqual([id]);

  await writeFile(original(sf), HTML);
  expect(await addPageText(kit.repo, p.id, id)).toBe("added");
  expect(declared(await kit.repo.getSource(p.id, id))).toHaveLength(4);
  expect(search(handle.db, { projectId: p.id, text: "unlistedbodyqz" }).items.map((i) => i.id)).toEqual([id]);
  expect((await kit.repo.verifyAudit(p.id)).ok).toBe(true);
});

it("a corrupt record pointing to another source cannot borrow an original or a folder", async () => {
  const p = await makeProject(kit, GOV);
  const a = await saved(p);
  const b = await saved(p, "Other");
  const path = join(kit.lib.root, a.source.folder, "source.json");
  const started = pageTextStats().started;
  for (const folder of [a.source.folder, b.source.folder]) {
    await writeFile(path, JSON.stringify({ ...a, source: { ...a.source, folder }, assets: [{ ...a.assets[0], path: b.assets[0]!.path }] }));
    expect(await addPageText(kit.repo, p.id, a.source.id)).toBe("unreadable");
  }
  expect(pageTextStats().started).toBe(started);
  expect(await kit.repo.getSource(p.id, b.source.id)).toEqual(b);
});

it("a denial leaves no text or evidence, and is audited", async () => {
  const p = await makeProject(kit, GOV);
  const sf = await saved(p);
  await writeFile(join(kit.lib.root, p.folder, "governance.yaml"), GOV.replace("requireLegalBasis: false", "requireLegalBasis: true"));
  await expect(addPageText(kit.repo, p.id, sf.source.id)).rejects.toBeInstanceOf(PolicyDeniedError);
  expect(await kit.repo.getSource(p.id, sf.source.id)).toEqual(sf);
  expect((await derives(p)).map((e) => e.decision?.result)).toEqual(["deny"]);
});

for (const point of ["before-changes", "before-audit", "before-marker-delete"] as const) {
  it(`sealed text and evidence survive together or neither at ${point}`, async () => {
    const p = await makeProject(kit, GOV, true);
    const sf = await saved(p);
    const id = sf.source.id;
    seams.crashAt = point;
    await expect(addPageText(kit.repo, p.id, id)).rejects.toBeInstanceOf(SimulatedCrash);
    await kit.reopen();
    if (!kit.repo.isUnlocked(p.id)) await kit.repo.unlockProject(p.id, PASS);
    const kept = await kit.repo.getSource(p.id, id);
    const committed = point === "before-marker-delete";
    expect(kept.assets).toHaveLength(committed ? 2 : 1);
    expect(declared(kept)).toHaveLength(committed ? 4 : 0);
    expect(await addPageText(kit.repo, p.id, id)).toBe(committed ? "gone" : "added");
    const child = (await kit.repo.getSource(p.id, id)).assets[1]!;
    expect(child.encrypted).toBe(true);
    expect((await plainOf(kit, p, child.path)).toString()).toContain("unlistedbodyqz");
    for (const rel of await walk(kit.lib.root)) {
      const bytes = await readFile(join(kit.lib.root, rel)).catch(() => undefined);
      if (bytes) expect(bytes.toString(), rel).not.toMatch(/Declaredqz|unlistedbodyqz/);
    }
    expect((await kit.repo.verifyAudit(p.id)).ok).toBe(true);
  });
}

for (const action of ["lock", "close", "move", "edit", "destroy", "delete"] as const) {
  it(`rechecks after a concurrent ${action} during extraction`, async () => {
    const p = await makeProject(kit, GOV, action === "lock");
    const sf = await saved(p);
    const id = sf.source.id;
    held = await holdPageTextWorkers();
    const job = addPageText(kit.repo, p.id, id).catch((e: unknown) => e);
    await held.given("older:article");
    if (action === "lock") {
      await kit.repo.lockProject(p.id);
      await expect(pagesWithoutText(kit.repo, p.id)).rejects.toBeInstanceOf(ProjectLockedError);
      await kit.repo.unlockProject(p.id, PASS);
    }
    if (action === "close") await kit.lib.close();
    if (action === "move") await disposePageText(kit.repo);
    if (action === "destroy") await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester", { includeDerived: true });
    if (action === "delete") await kit.repo.deleteSource(p.id, id);
    if (action === "edit") {
      await kit.repo.updateSource(p.id, id, { issued: "2017", creators: [{ family: "Kept", role: "author" }] });
      await kit.repo.updateSource(p.id, id, { creators: [] });
    }
    await held.release();
    if (action === "edit") {
      expect(await job).toBe("added");
      expect((await kit.repo.getSource(p.id, id)).source).toMatchObject({ issued: "2017", creators: [] });
      return;
    }
    if (action === "lock") expect(await job).toBeInstanceOf(ProjectLockedError);
    else if (action === "move" || action === "close") expect(await job).toBeInstanceOf(LibraryClosedError);
    else expect(await job).toBe("gone");
    expect(await derives(p)).toHaveLength(0);
    if (action === "lock") expect(await pagesWithoutText(kit.repo, p.id)).toEqual([id]);
  });
}

it("FR-928: a press counts its page once while the text is made, and the text until it is stored", async () => {
  const p = await makeProject(kit, GOV);
  const sf = await saved(p);
  held = await holdPageTextWorkers();
  const job = addPageText(kit.repo, p.id, sf.source.id);
  await held.given("older:article");
  const place = 1024 * 1024 + 4 * PAGE_TEXT_MAX_CHARS;
  expect(helperUsage()).toBe(place + 2 * HTML.length);
  let storing: number | undefined;
  pauseBetweenSourceFilesForTests(async () => {
    await vi.waitFor(() => expect(pageTextStats().occupied).toBe(0));
    storing = helperUsage();
  });
  await held.release();
  expect(await job).toBe("added");
  expect(storing).toBe(2 * `Heldtextqh older ${"pad ".repeat(150)}`.length);
  expect(helperUsage()).toBe(0);
});

it.each(["press", "capture", "stopped press"])("FR-928: a page waits for shared helper memory and is never refused for it: %s", async (how) => {
  const p = await makeProject(kit, GOV);
  const sf = await saved(p);
  const other = new HelperBudget();
  const { started } = pageTextStats();
  other.charge(380 * 1024 * 1024);
  try {
    const stop = new AbortController();
    const job = how === "capture"
      ? startCaptureText(kit.repo, p.id, sf.source.id, HTML, kit.repo.lockStopOf(p.id), { created: sf })
      : addPageText(kit.repo, p.id, sf.source.id, stop.signal).catch((e: unknown) => e);
    await vi.waitFor(() => expect(pageTextStats()).toMatchObject({ active: 0, queued: 1, started }));
    if (how === "stopped press") {
      stop.abort();
      expect(await job).toBe(stop.signal.reason);
      expect(pageTextStats()).toMatchObject({ queued: 0, started });
      return;
    }
    other.release();
    const made = await job;
    if (how === "press") expect(made).toBe("added");
    expect(await derives(p)).toHaveLength(1);
  } finally {
    other.release();
  }
  await vi.waitFor(() => expect(helperUsage()).toBe(0));
});

it("a lock interrupts an outstanding read before any worker runs, even with immediate unlock", async () => {
  const p = await makeProject(kit, GOV, true);
  const sf = await saved(p);
  let start!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => { start = resolve; });
  const wait = new Promise<void>((resolve) => { release = resolve; });
  sourceTest.before = async (_, path) => { if (path === original(sf)) { start(); await wait; } };
  const count = pageTextStats().started;
  const job = addPageText(kit.repo, p.id, sf.source.id).catch((e: unknown) => e);
  await started;
  try {
    await kit.repo.lockProject(p.id);
    await kit.repo.unlockProject(p.id, PASS);
    expect(await job).toBeInstanceOf(ProjectLockedError);
  } finally { release(); }
  expect(pageTextStats().started).toBe(count);
  expect(await derives(p)).toHaveLength(0);
});

it.each(["unchanged", "retyped"] as const)("a press that wins a race with background capture leaves one child and one set of declarations (%s)", async (state) => {
  const p = await makeProject(kit, GOV, state === "retyped");
  const store = kit.repo.addDerivedText.bind(kit.repo);
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  const late = vi.spyOn(kit.repo, "addDerivedText").mockImplementation(async (...args) => {
    await waiting;
    return store(...args);
  });
  const { sourceId } = await captureBrowserPage(kit.repo, p.id, { url: "https://example.org", html: HTML, legalBasis: "research" });
  try {
    expect(await addPageText(kit.repo, p.id, sourceId)).toBe("added");
    if (state === "retyped") await kit.repo.updateSource(p.id, sourceId, { type: "social-post" });
  } finally { release(); }
  await pageTextIdle(kit.repo);
  expect(late).toHaveBeenCalledOnce();
  expect(await derives(p)).toHaveLength(1);
  const sf = await kit.repo.getSource(p.id, sourceId);
  expect(declared(sf)).toHaveLength(4);
  expect(sf.assets.filter((a) => a.kind === "page-text")).toHaveLength(1);
});

it("a lock and unlock during the background derivation's initial read still stop the write", async () => {
  const p = await makeProject(kit, GOV, true);
  const store = kit.repo.addDerivedText.bind(kit.repo);
  const read = io.readMaybe;
  let interrupted = false;
  vi.spyOn(kit.repo, "addDerivedText").mockImplementationOnce(async (...args) => {
    vi.spyOn(io, "readMaybe").mockImplementationOnce(async (path, signal) => {
      await kit.repo.lockProject(p.id);
      await kit.repo.unlockProject(p.id, PASS);
      interrupted = path.endsWith("source.json.enc");
      return read(path, signal);
    });
    return store(...args);
  });
  const { sourceId } = await captureBrowserPage(kit.repo, p.id, { url: "https://example.org", html: HTML, legalBasis: "research" });
  await pageTextIdle(kit.repo);
  expect(interrupted).toBe(true);
  expect(await derives(p)).toHaveLength(0);
  expect(await pagesWithoutText(kit.repo, p.id)).toEqual([sourceId]);
  expect(await addPageText(kit.repo, p.id, sourceId)).toBe("added");
});

it.each(["save", "abort"] as const)("FR-928 capture completion waits for its own derived write only (%s)", async (action) => {
  const p = await makeProject(kit, GOV);
  const created = await saved(p);
  const stop = new AbortController();
  let release!: () => void, releaseOther!: () => void, reached!: () => void;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  const other = new Promise<void>((resolve) => { releaseOther = resolve; });
  const ready = new Promise<void>((resolve) => { reached = resolve; });
  const store = kit.repo.addDerivedText.bind(kit.repo);
  const write = vi.spyOn(kit.repo, "addDerivedText").mockImplementationOnce(async (...args) => {
    reached();
    await waiting;
    return store(...args);
  });
  const unrelated = pageTextJob(kit.repo, undefined, () => other);
  try {
    const done = startCaptureText(kit.repo, p.id, created.source.id, HTML, stop.signal, { created });
    let settled = false;
    void done.then(() => { settled = true; });
    await Promise.race([ready, done]);
    expect(write).toHaveBeenCalledOnce();
    if (action === "abort") stop.abort();
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    release();
    const result = write.mock.results[0]!.value;
    if (action === "abort") await expect(result).rejects.toBe(stop.signal.reason);
    else await expect(result).resolves.toMatchObject({ kind: "page-text" });
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(true);
    await expect(done).resolves.toBeUndefined();
    expect(await derives(p)).toHaveLength(action === "save" ? 1 : 0);
  } finally {
    release();
    releaseOther();
    await unrelated;
  }
});

it("FR-928 capture completion resolves when the source has no snapshot", async () => {
  const p = await makeProject(kit, GOV);
  const created = await saved(p, "Missing", "");
  const before = pageTextStats().started;
  await expect(startCaptureText(kit.repo, p.id, created.source.id, HTML, kit.repo.lockStopOf(p.id), { created })).resolves.toBeUndefined();
  expect(pageTextStats().started).toBe(before);
});

it.each(["aborted", "closed", "threw"])("FR-928 page-text job completion resolves when %s", async (why) => {
  const run = vi.fn(() => { throw new Error("failed"); });
  if (why === "closed") await kit.lib.close();
  await expect(pageTextJob(kit.repo, why === "aborted" ? AbortSignal.abort() : undefined, run)).resolves.toBeUndefined();
  expect(run).toHaveBeenCalledTimes(why === "threw" ? 1 : 0);
});

async function pasted(p: Project) {
  const html = await stripHtmlSnapshot(HTML + "<script>unwantedqz</script>");
  const created = await saved(p, "Pasted", html, "webpage", "page_fetch");
  startCaptureText(kit.repo, p.id, created.source.id, html, kit.repo.lockStopOf(p.id), { created });
  return created;
}

it("page_fetch indexes the stripped snapshot once through the capture job", async () => {
  handle = new IndexHandle(kit.lib.root);
  await kit.reopen({ index: createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring }) });
  const p = await makeProject(kit, GOV);
  const { source: { id }, assets } = await pasted(p);
  await pageTextIdle(kit.repo);
  const sf = await kit.repo.getSource(p.id, id);
  expect(sf.assets.filter((a) => a.kind === "page-text")).toMatchObject([
    { derivation: { parents: [assets[0]!.id], triggeredBy: "capture" } },
  ]);
  expect(search(handle.db, { projectId: p.id, text: "unlistedbodyqz" }).items.map((i) => i.id)).toEqual([id]);
  expect(search(handle.db, { projectId: p.id, text: "unwantedqz" }).items).toEqual([]);
  expect(await addPageText(kit.repo, p.id, id)).toBe("gone");
});

it("page_fetch honors a queued retype after reading the old source record", async () => {
  const p = await makeProject(kit, GOV);
  const created = await saved(p, "Test", HTML, "webpage", "page_fetch");
  const { id, folder } = created.source;
  const sourcePath = join(kit.lib.root, folder, "source.json");
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  let reached!: (paused: boolean) => void;
  const ready = new Promise<boolean>((resolve) => { reached = resolve; });
  // Hold the retype's write turn while the capture job reads the old record.
  pauseBetweenSourceFilesForTests(async () => {
    reached(true);
    await waiting;
  });
  const edit = kit.repo.updateSource(p.id, id, { type: "social-post" });
  try {
    expect(await Promise.race([ready, edit.then(() => false)])).toBe(true);
    let markSeen!: () => void;
    const seen = new Promise<void>((resolve) => { markSeen = resolve; });
    const read = io.readMaybe;
    let capturedRead = false;
    vi.spyOn(io, "readMaybe").mockImplementation(async (path, signal) => {
      const bytes = await read(path, signal);
      if (path === sourcePath && bytes) {
        capturedRead = true;
        markSeen();
      }
      return bytes;
    });
    startCaptureText(kit.repo, p.id, id, HTML, kit.repo.lockStopOf(p.id), { created });
    await Promise.race([seen, pageTextIdle(kit.repo)]);
    expect(capturedRead).toBe(true);
  } finally {
    release();
    pauseBetweenSourceFilesForTests(undefined);
  }
  await edit;
  await pageTextIdle(kit.repo);
  const now = await kit.repo.getSource(p.id, id);
  expect(now.source.type).toBe("social-post");
  expect(now.assets).toHaveLength(1);
  expect(await derives(p)).toHaveLength(0);
});

it.each(["retry", "retype", "lock"] as const)("page_fetch rechecks before storing a late background result after %s", async (action) => {
  const p = await makeProject(kit, GOV, action === "lock");
  const store = kit.repo.addDerivedText.bind(kit.repo);
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  let reached!: () => void;
  const ready = new Promise<void>((resolve) => { reached = resolve; });
  const late = vi.spyOn(kit.repo, "addDerivedText").mockImplementationOnce(async (...args) => {
    reached();
    await waiting;
    return store(...args);
  });
  const { source: { id } } = await pasted(p);
  try {
    await Promise.race([ready, pageTextIdle(kit.repo)]);
    expect(late).toHaveBeenCalledOnce();
    if (action === "retry") expect(await addPageText(kit.repo, p.id, id)).toBe("added");
    if (action === "retype") await kit.repo.updateSource(p.id, id, { type: "social-post" });
    if (action === "lock") {
      await kit.repo.lockProject(p.id);
      await kit.repo.unlockProject(p.id, PASS);
    }
  } finally { release(); }
  await pageTextIdle(kit.repo);
  expect(await derives(p)).toHaveLength(action === "retry" ? 1 : 0);
  if (action === "lock") expect(await pagesWithoutText(kit.repo, p.id)).toEqual([id]);
});

it("a page that had moved inside itself is read later without its head's title, author and date (FR-1082)", async () => {
  const p = await makeProject(kit, GOV);
  const head = `<html><head><title>The second story</title><meta property="og:title" content="The first story"><meta name="author" content="Ana Lima"><meta name="dc.date" content="2019-03-04"></head><body><p>Words of the second story.</p></body></html>`;
  const path = await scratchFile(kit, "moved.html", head);
  const sf = await kit.repo.createSource(p.id, {
    projectIds: [p.id], type: "webpage", title: title("Moved"), creators: [], identifiers: { url: "https://example.org/page" },
    caseAttributes: {}, availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [],
  }, [{ path, role: "original", handling: "copy", kind: "html-snapshot", ext: "html", mime: "text/html" }], {
    provenance: { captureMethod: "browser_capture", capturedAt: kit.clock.now.toISOString(), tool: { name: "test", version: "1" },
      platformSnapshot: { movedInside: true }, fileHashes: {}, legal: { status: "public" }, identifiable: true },
  });
  expect(await addPageText(kit.repo, p.id, sf.source.id)).toBe("added");
  expect(declared(await kit.repo.getSource(p.id, sf.source.id)).map((e) => [e.field, e.value])).toEqual([["/title", "The second story"]]);
});
