import { readdirSync, readFileSync } from "node:fs";
import * as fsPromises from "node:fs/promises";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Project, SourceFile } from "@ao/core";
import { addSource, makeKit, makeProject, PASS, scratchFile, type Kit } from "../export/test-kit.js";
import { destroyRaw } from "../retention.js";
import { getMeta, IndexHandle, setMeta } from "./db.js";
import * as rebuildModule from "./rebuild.js";
import { isIndexStale, openIndexChecked, rebuildIndex, rebuildSeams, rebuildIndexIfNeeded, type RebuildOptions } from "./rebuild.js";
import * as loads from "./load.js";
import * as changes from "./changes.js";
import { search } from "./search.js";
import { createIndexSink, indexUnlockedProject } from "./sink.js";

vi.mock(import("node:fs/promises"), async (original) => ({ ...await original() }));

let kit: Kit;
let handle: IndexHandle;
let sink: ReturnType<typeof createIndexSink>;
let project: Project;
let first: SourceFile;

beforeEach(async () => {
  kit = await makeKit("ao-rebuild-writes-");
  handle = new IndexHandle(kit.lib.root);
  sink = createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring });
  await kit.reopen({ index: sink });
  project = await makeProject(kit);
  first = await add("Originalone");
});

afterEach(async () => {
  delete rebuildSeams.renameFails;
  delete rebuildSeams.onOvertaken;
  delete rebuildSeams.onSwapSettled;
  vi.restoreAllMocks();
  handle.close();
  await kit.close();
});

const add = (title: string) => addSource(kit, project, { title });
const found = (text: string) => search(handle.db, { text }).items.map((s) => s.id);
const stampEdit = () => kit.repo.updateSource(project.id, first.source.id, { publisher: "Port" });
const indexedIds = () => (handle.db.prepare("SELECT id FROM sources ORDER BY id").all() as { id: string }[]).map((r) => r.id);
const diskIds = () => kit.repo.listSourceIds(project.id).sort();

async function run(before: () => Promise<unknown>, after: () => Promise<unknown> = stampEdit) {
  await makeProject(kit, undefined, true, "Reload witness");
  let refreshed = false;
  async function afterFirstSwap() {
    if (passes !== 1 || refreshed) return;
    refreshed = true;
    await after();
  }
  let passes = 0;
  const seams = {
    beforeRename: async () => { if (++passes === 1) await before(); },
    afterSwap: afterFirstSwap,
    // The baseline also enters the reload after the swap. This places the refresh there
    // when testing the original code, which had no afterSwap seam.
    reloadProject: async (...args: Parameters<typeof indexUnlockedProject>) => {
      await afterFirstSwap();
      return indexUnlockedProject(...args);
    },
  };
  await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, { force: true, rebuild: seams });
  return passes;
}

it("finds a source added after the walk when a later edit refreshes its stamp", async () => {
  const passes = await run(async () => {
    const sf = await raw(project, "Addedword");
    await textOf(project, sf, "Addedtext");
  });
  expect(found("Addedtext")).toHaveLength(1);
  expect(found("Addedword")).toHaveLength(1);
  expect(indexedIds()).toEqual(diskIds());
  expect(await isIndexStale(kit.lib.root, handle.db, kit.ring)).toBe(false);
  expect(passes).toBe(2);
});

it("removes a binned source after a later edit refreshes its stamp", async () => {
  const binned = await raw(project, "Binnedword");
  await textOf(project, binned, "Binnedtext");
  const passes = await run(() => kit.repo.deleteSource(project.id, binned.source.id));
  expect(found("Binnedword")).toEqual([]);
  expect(found("Binnedtext")).toEqual([]);
  expect(indexedIds()).toEqual(diskIds());
  expect(passes).toBe(2);
});

it("replaces the title changed after the walk", async () => {
  const changed = await add("Oldword");
  const passes = await run(() => kit.repo.updateSource(project.id, changed.source.id, {
    title: { variants: [{ kind: "original", lang: "en", value: "Newword" }] },
  }));
  expect(found("Oldword")).toEqual([]);
  expect(found("Newword")).toEqual([changed.source.id]);
  expect(passes).toBe(2);
});

it("repairs the addition even after a stamp refresh of every project", async () => {
  // FR-1109 (1): a real refresh. A sink write outside a governed change that names its project records that
  // project's stamp; a write that names none records no stamp since FR-897, so it would refresh nothing here.
  let atRefresh: unknown;
  let current: unknown;
  const passes = await run(() => add("Refreshword"), async () => {
    await sink.indexProject(project);
    // Read here, not after the run: a later pass or a later change may write to a change log.
    current = await changes.computeStamps(kit.lib.root, kit.ring);
    atRefresh = {
      mark: getMeta(handle.db, "needsRebuild"),
      kept: JSON.parse(getMeta(handle.db, "projectStamps") ?? "{}"),
      found: found("Refreshword").length,
    };
  });
  // Every kept stamp is current and the source is missing: only the mark can make the second pass.
  expect(current).toBeDefined();
  expect(atRefresh).toEqual({ mark: "stale", kept: current, found: 0 });
  expect(found("Refreshword")).toHaveLength(1);
  expect(indexedIds()).toEqual(diskIds());
  expect(passes).toBe(2);
});

it("leaves the third dirty pass marked until the next clean rebuild", async () => {
  let passes = 0;
  const rebuild: RebuildOptions = { beforeRename: async () => { await add("During" + ++passes); } };
  await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, { force: true, rebuild });
  expect(passes).toBe(3);
  expect(getMeta(handle.db, "needsRebuild")).toBe("stale");
  await stampEdit();
  await sink.indexProject(project);
  // FR-1109 (1): the kept stamps are current, so what follows holds by the mark alone.
  expect(JSON.parse(getMeta(handle.db, "projectStamps") ?? "{}")).toEqual(await changes.computeStamps(kit.lib.root, kit.ring));
  expect(getMeta(handle.db, "needsRebuild")).toBe("stale");
  expect(await isIndexStale(kit.lib.root, handle.db, kit.ring)).toBe(true);
  handle.close();
  const reopened = await openIndexChecked(kit.lib.root);
  expect(reopened.needsRebuild).toBe("marked");
  handle = reopened.handle;
  await rebuildIndexIfNeeded(handle, kit.ring, kit.lib);
  expect(indexedIds()).toEqual(diskIds());
  expect(getMeta(handle.db, "needsRebuild")).toBeUndefined();
});

const pass = (opts: RebuildOptions = {}) => rebuildIndex(handle, kit.ring, kit.lib, undefined, opts);
const row = () => ({
  id: first.source.id, projectId: project.id, sourceId: first.source.id, kind: "verification" as const,
  status: "pending" as const, payload: {}, createdAt: kit.clock.now.toISOString(),
});

it.each([
  ["indexSource", () => sink.indexSource(first)],
  ["removeSource", () => sink.removeSource("unknown")],
  ["indexProject", () => sink.indexProject(project)],
  ["indexLockedProject", () => sink.indexLockedProject!(project, [])],
  ["indexReviewItem", () => sink.indexReviewItem!(row())],
  ["projectUnlocked", () => sink.projectUnlocked!(project.id, async () => {})],
] as const)("%s makes a single CLI pass dirty", async (_name, write) => {
  const result = await pass({ beforeRename: async () => { await write(); } });
  expect(result.dirty).toBe(true);
  expect(getMeta(handle.db, "needsRebuild")).toBe("stale");
});

// FR-1109 (1): making a collection calls no sink method, so the one counted write is the stamp move at the change's
// end. The count is strict on purpose: if this change one day writes an index row, take another change here.
it("a change that writes no index row makes a single CLI pass dirty by its stamp move", async () => {
  const begun = handle.writesBegun;
  const result = await pass({ beforeRename: async () => {
    await kit.repo.createCollection(project.id, "Box");
    expect(handle.writesBegun).toBe(begun + 1);
  } });
  expect(kit.repo.indexErrors).toEqual([]);
  expect(result.dirty).toBe(true);
  expect(getMeta(handle.db, "needsRebuild")).toBe("stale");
});

it("a clean pass clears the mark and an edit after the swap stays in the new file", async () => {
  let passes = 0;
  const result = await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, { force: true, rebuild: {
    beforeRename: () => { passes++; },
    afterSwap: async () => {
      expect(getMeta(handle.db, "needsRebuild")).toBeUndefined();
      await add("Afterswapword");
    },
  } });
  expect(passes).toBe(1);
  expect(result?.dirty).toBe(false);
  expect(found("Afterswapword")).toHaveLength(1);
});

it("a sink write begun before the walk and finished before rename dirties the pass", async () => {
  const writing = sink.indexSource(first);
  expect(handle.writesActive).toBe(true);
  const result = await pass({ beforeRename: async () => { await writing; expect(handle.writesActive).toBe(false); } });
  expect(result.dirty).toBe(true);
  await rebuildIndexIfNeeded(handle, kit.ring, kit.lib);
  expect(indexedIds()).toEqual(diskIds());
});

it("counts the write before its first database step and releases it when the step throws", async () => {
  const start = handle.writesBegun;
  const seen: [number, boolean][] = [];
  const bad = { ...row(), get id(): string {
    seen.push([handle.writesBegun, handle.writesActive]);
    throw new Error("row refused");
  } };
  await expect(sink.indexReviewItem!(bad)).rejects.toThrow("row refused");
  expect(seen).toEqual([[start + 1, true]]);
  expect((await pass()).dirty).toBe(false);
});

it.each(["rename", "abort"] as const)("releases a waiting write after %s fails", async (failure) => {
  const signal = new AbortController();
  let settled = false;
  let writeError: unknown;
  rebuildSeams.renameFails = () => failure === "rename";
  await expect(pass({ signal: signal.signal, afterClose: () => {
    void Promise.resolve(sink.indexReviewItem!(row())).then(() => { settled = true; }, (e: unknown) => { writeError = e; settled = true; });
    if (failure === "abort") signal.abort(new Error("closing"));
  } })).rejects.toThrow(failure === "abort" ? "closing" : "simulated rename failure");
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(settled).toBe(true);
  expect(writeError).toBeUndefined();
  expect(handle.db.prepare("SELECT id FROM review_items WHERE id = ?").get(first.source.id)).toBeDefined();
});

it("marks the completed replacement before the rename and keeps the old marked file on failure", async () => {
  setMeta(handle.db, "witness", "old");
  rebuildSeams.renameFails = () => true;
  await expect(rebuildIndexIfNeeded(handle, kit.ring, kit.lib, { force: true, rebuild: { beforeRename: () => {
    const filename = readdirSync(kit.lib.root).find((f) => /^library\.sqlite\.rebuild-[^-]+.*(?<!-wal)(?<!-shm)$/.test(f))!;
    const db = new Database(join(kit.lib.root, filename), { readonly: true });
    try { expect(getMeta(db, "needsRebuild")).toBe("stale"); } finally { db.close(); }
  } } })).rejects.toThrow("simulated rename failure");
  expect(getMeta(handle.db, "witness")).toBe("old");
  expect(getMeta(handle.db, "needsRebuild")).toBe("forced");
});

it("an abort before the claim keeps the marked old file until a clean run", async () => {
  const signal = new AbortController();
  setMeta(handle.db, "witness", "old");
  await expect(rebuildIndexIfNeeded(handle, kit.ring, kit.lib, { force: true, signal: signal.signal,
    rebuild: { beforeRename: () => signal.abort(new Error("closing")) },
  })).rejects.toThrow("closing");
  expect(getMeta(handle.db, "witness")).toBe("old");
  expect(getMeta(handle.db, "needsRebuild")).toBe("forced");
  await rebuildIndexIfNeeded(handle, kit.ring, kit.lib);
  expect(getMeta(handle.db, "needsRebuild")).toBeUndefined();
});

it("marks a last pass whose stamp is stale even when no counted write dirtied it", async () => {
  let passes = 0;
  const result = await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, { force: true, rebuild: { afterSwap: () => {
    passes++;
    setMeta(handle.db, "projectStamps", "{}");
  } } });
  expect(passes).toBe(3);
  expect(result?.dirty).toBe(false);
  expect(getMeta(handle.db, "needsRebuild")).toBe("stale");
});

// FR-1109 (1): pass 1 is clean by count (its mark is deleted) and behind by stamp, pass 2 fails at its rename.
it("marks the old index again before a second pass, and it stays marked when that pass fails", async () => {
  let swaps = 0;
  await expect(rebuildIndexIfNeeded(handle, kit.ring, kit.lib, { force: true, rebuild: {
    beforeRename: () => { if (swaps === 1) rebuildSeams.renameFails = () => true; },
    afterSwap: () => {
      swaps++;
      setMeta(handle.db, "projectStamps", "{}");
      expect(getMeta(handle.db, "needsRebuild")).toBeUndefined();
    },
  } })).rejects.toThrow("simulated rename failure");
  expect(swaps).toBe(1);
  expect(getMeta(handle.db, "needsRebuild")).toBe("stale");
});

it("counts a write begun in the walk even when it completes before the swap", async () => {
  let writing: Promise<SourceFile> | undefined;
  const result = await rebuildIndex(handle, kit.ring, kit.lib, (done) => {
    if (done === 1 && !writing) writing = add("Midwalkword");
  }, { beforeRename: async () => { await writing; } });
  expect(result.dirty).toBe(true);
  await rebuildIndexIfNeeded(handle, kit.ring, kit.lib);
  expect(found("Midwalkword")).toHaveLength(1);
});

it.each(["tag", "collection"] as const)("removes a %s membership changed after the walk", async (kind) => {
  const target = await add("Membershipword");
  const entity = kind === "tag" ? await kit.repo.createTag(project.id, "tag") : await kit.repo.createCollection(project.id, "col");
  const key = kind === "tag" ? "tagIds" : "collectionIds";
  await kit.repo.setMembership(project.id, target.source.id, { [key]: [entity.id] });
  const query = kind === "tag" ? { tagIds: [entity.id] } : { collectionId: entity.id };
  expect(search(handle.db, query).total).toBe(1);
  await run(() => kit.repo.setMembership(project.id, target.source.id, { [key]: [] }));
  expect(search(handle.db, query).total).toBe(0);
});

it("a write during the closed connection lands in the reopened index", async () => {
  let write: Promise<unknown> | undefined;
  const result = await pass({ afterClose: () => { write = Promise.resolve(sink.indexProject({ ...project, name: "Updatedproject" })); } });
  await write;
  expect(result.dirty).toBe(true);
  expect(handle.db.prepare("SELECT name FROM projects WHERE id = ?").get(project.id)).toEqual({ name: "Updatedproject" });
  expect(kit.repo.indexErrors).toEqual([]);
});

async function raw(p: Project, title: string) {
  const path = await scratchFile(kit, "interview.mp3", title);
  return addSource(kit, p, { type: "interview", title, identifiable: false, files: [{ path, role: "original", handling: "copy" }] });
}
async function textOf(p: Project, sf: SourceFile, word: string) {
  const fromPath = await scratchFile(kit, "extract.txt", word);
  return kit.repo.addDerivedAsset(p.id, sf.source.id, {
    fromPath, kind: "ocr-text", tool: "test", ext: "txt",
    derivation: { parents: [sf.assets[0]!.id], operation: "ocr-text", provider: "test", ranAt: "local",
      params: {}, at: kit.clock.now.toISOString(), triggeredBy: "tester" },
  });
}

it("a shortened extraction removes the old word from full-text search", async () => {
  const sf = await raw(project, "Transcript");
  await textOf(project, sf, "Retainedword Vanishedword");
  expect(found("Vanishedword")).toEqual([sf.source.id]);
  await run(() => textOf(project, sf, "Retainedword"));
  expect(found("Vanishedword")).toEqual([]);
  expect(found("Retainedword")).toEqual([sf.source.id]);
});

it("a resolved review entry clears the source's review flag", async () => {
  const source = await kit.repo.createSource(project.id, {
    projectIds: [project.id], title: first.source.title, type: "webpage", creators: [], identifiers: {}, caseAttributes: {},
    availability: { status: "available" }, tagIds: [], participantIds: [], collectionIds: [],
  }, [], { provenance: first.source.provenance, reviewItem: { kind: "verification", fields: {}, reasons: ["Consent was withdrawn."] } });
  const entry = handle.db.prepare("SELECT id FROM review_items WHERE source_id = ?").get(source.source.id) as { id: string };
  await run(() => kit.repo.reviewedAfterWithdrawal(project.id, entry.id, "Checked"));
  expect(handle.db.prepare("SELECT status FROM review_items WHERE id = ?").get(entry.id)).toEqual({ status: "resolved" });
  expect(search(handle.db, {}).items.find((i) => i.id === source.source.id)?.needsReview).toBe(false);
});

it("an encrypted write at close is searchable once, and a lock clears its private words", async () => {
  const p = await makeProject(kit, undefined, true);
  const original = await raw(p, "Interview");
  const sf = await kit.repo.updateSource(p.id, original.source.id, { title: { variants: [{ kind: "original", lang: "en", value: "Previousprivateheading" }] } });
  await textOf(p, sf, "Hiddentext");
  let started!: () => void;
  const entered = new Promise<void>((resolve) => { started = resolve; });
  const indexSource = sink.indexSource.bind(sink);
  vi.spyOn(sink, "indexSource").mockImplementation((source, text) => {
    const write = indexSource(source, text);
    started();
    return write;
  });
  let write: Promise<unknown> | undefined;
  const result = await pass({ afterClose: () => {
    write = kit.repo.updateSource(p.id, sf.source.id, { title: { variants: [{ kind: "original", lang: "en", value: "Hiddenheading" }] } });
    return Promise.race([entered, write]).then(() => {});
  } });
  await write;
  expect(result.dirty).toBe(true);
  expect(found("Hiddenheading")).toEqual([sf.source.id]);
  expect(found("Hiddentext")).toEqual([sf.source.id]);
  expect(search(handle.db, { projectId: p.id }).total).toBe(1);
  kit.repo.lockProject(p.id);
  expect(found("Hiddenheading")).toEqual([]);
  expect(found("Hiddentext")).toEqual([]);
  expect(search(handle.db, { projectId: p.id }).items).toMatchObject([{ locked: true, title: "" }]);
  for (const name of readdirSync(kit.lib.root).filter((f) => f.startsWith("library.sqlite"))) {
    const bytes = readFileSync(join(kit.lib.root, name));
    for (const word of ["Hiddenheading", "Hiddentext", "Previousprivateheading"]) expect(bytes.includes(Buffer.from(word))).toBe(false);
  }
});

it.each(["beforeRename", "afterClose"] as const)("preserves the synchronous lock at %s", async (seam) => {
  const p = await makeProject(kit, undefined, true);
  const sf = await raw(p, "Lockedheading");
  await textOf(p, sf, "Lockedtext");
  let passes = 0;
  await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, { force: true, rebuild: { [seam]: () => {
    if (++passes === 1) kit.repo.lockProject(p.id);
  } } });
  expect(found("Lockedheading")).toEqual([]);
  expect(found("Lockedtext")).toEqual([]);
  expect(search(handle.db, { projectId: p.id }).items).toMatchObject([{ locked: true, title: "" }]);
  expect(passes).toBeGreaterThanOrEqual(2);
  expect(kit.repo.indexErrors.some((e) => e.op === "project.lock")).toBe(seam === "afterClose");
});

it("rebuilds after the unlock that loaded the previous connection", async () => {
  const p = await makeProject(kit, undefined, true);
  const sf = await raw(p, "Unlockedheading");
  await textOf(p, sf, "Unlockedtext");
  kit.repo.lockProject(p.id);
  expect(found("Unlockedtext")).toEqual([]);
  await run(() => kit.repo.unlockProject(p.id, PASS));
  expect(found("Unlockedtext")).toEqual([sf.source.id]);
});

it("checks cleanliness in the same turn as reopening", async () => {
  const reopen = handle.reopen.bind(handle);
  let queued: Promise<unknown> | undefined;
  vi.spyOn(handle, "reopen").mockImplementation(() => {
    const result = reopen();
    queueMicrotask(() => { queued = Promise.resolve(sink.indexReviewItem!(row())); });
    return result;
  });
  const result = await pass();
  await queued;
  expect(result.dirty).toBe(false);
  expect(getMeta(handle.db, "needsRebuild")).toBeUndefined();
});

it("a synchronous database step runs in the turn that admits it", async () => {
  const order: string[] = [];
  const work = handle.withLiveDb(() => { order.push("step"); });
  order.push("returned");
  await work;
  expect(order).toEqual(["step", "returned"]);
});

function latch() {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  return { held, release };
}

it("rechecks loaders admitted during the drain and leaves ordinary writes running", async () => {
  const firstLease = latch();
  const secondLease = latch();
  const atDrain = latch();
  const initial = handle.loadOnLiveDb(() => firstLease.held);
  const wait = handle.waitForLoaders.bind(handle);
  vi.spyOn(handle, "waitForLoaders").mockImplementation(() => {
    atDrain.release();
    return wait();
  });
  let admitted = false;
  let live = false;
  let liveAtClose = false;
  const rebuilding = pass({ afterClose: () => { liveAtClose = live; } });
  await Promise.race([atDrain.held, rebuilding]);
  const later = handle.loadOnLiveDb(async (db) => {
    admitted = true;
    await secondLease.held;
    live = db.open;
  });
  let wrote = false;
  const write = Promise.resolve(sink.indexReviewItem!(row())).then(() => { wrote = true; });
  firstLease.release();
  await new Promise<void>((resolve) => setImmediate(resolve));
  const beforeRelease = { admitted, wrote };
  secondLease.release();
  await Promise.all([initial, later, rebuilding, write]);
  expect(beforeRelease).toEqual({ admitted: true, wrote: true });
  expect(liveAtClose).toBe(true);
});

it.each(["close", "destruction"] as const)("a held unlock lease lets %s discard the pass", async (kind) => {
  const sf = await raw(project, "Interview");
  const lease = latch();
  const atDrain = latch();
  const committed = latch();
  const wait = handle.waitForLoaders.bind(handle);
  vi.spyOn(handle, "waitForLoaders").mockImplementation(() => {
    atDrain.release();
    return wait();
  });
  const admit = handle.loadOnLiveDb.bind(handle);
  vi.spyOn(handle, "loadOnLiveDb").mockImplementationOnce((load) => admit(async (db) => {
    await lease.held;
    return load(db);
  }));
  const load = sink.projectUnlocked!(project.id, async () => {});
  const controller = new AbortController();
  const rebuilding = pass({ signal: controller.signal }).catch((err: unknown) => err);
  await Promise.race([atDrain.held, rebuilding]);
  const stat = vi.spyOn(fsPromises, "lstat");
  rebuildSeams.onOvertaken = committed.release;
  let destruction: Promise<unknown> | undefined;
  try {
    if (kind === "close") controller.abort(new Error("library closed"));
    else {
      destruction = destroyRaw(kit.repo, project.id, [sf.assets[0]!.id], "tester", { includeDerived: true });
      await Promise.race([committed.held, destruction]);
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(stat.mock.calls.some(([path]) => String(path).includes("library.sqlite.rebuild-"))).toBe(true);
    if (kind === "close") expect(await rebuilding).toBe(controller.signal.reason);
    else {
      expect(await rebuilding).toHaveProperty("overtaken", true);
      await destruction;
      expect(kit.repo.indexErrors).toEqual([]);
    }
    expect(handle.isOpen).toBe(true);
  } finally {
    lease.release();
    await Promise.all([load, rebuilding, destruction]);
  }
});

it.each(["expired", "finished"] as const)("releases the retry at the right point when discard %s", async (discard) => {
  const sf = await raw(project, "Interview");
  const mark = rebuildModule.markRebuildsOvertaken;
  const committed = latch();
  rebuildSeams.onOvertaken = committed.release;
  let released = false;
  vi.spyOn(rebuildModule, "markRebuildsOvertaken").mockImplementation((root, retry) => {
    void retry?.then(() => { released = true; });
    return mark(root, retry);
  });
  let atHook: boolean | undefined;
  rebuildSeams.onSwapWait = () => { queueMicrotask(() => { atHook = released; }); };
  if (discard === "expired") rebuildSeams.discardWaitMs = 0;
  let destruction: Promise<unknown> | undefined;
  try {
    const result = await pass({ beforeRename: async () => {
      destruction = destroyRaw(kit.repo, project.id, [sf.assets[0]!.id], "tester", { includeDerived: true });
      await (discard === "expired" ? destruction : committed.held);
    } });
    await destruction;
    expect(result.overtaken).toBe(true);
    expect(atHook).toBe(discard === "expired");
    expect(released).toBe(true);
  } finally {
    delete rebuildSeams.onSwapWait;
    delete rebuildSeams.discardWaitMs;
  }
});

it("checks for a close after a loader wait resolves and before claiming the swap", async () => {
  const controller = new AbortController();
  const claim = vi.spyOn(handle, "claimSwap");
  const lease = latch();
  const load = handle.loadOnLiveDb(() => lease.held);
  await expect(pass({
    signal: controller.signal,
    beforeRename: (signal) => {
      const remove = signal.removeEventListener.bind(signal);
      vi.spyOn(signal, "removeEventListener").mockImplementation((...args) => {
        remove(...args);
        controller.abort(new Error("closed as the lease ended"));
      });
      setImmediate(lease.release);
    },
  })).rejects.toThrow("closed as the lease ended");
  await load;
  expect(claim).not.toHaveBeenCalled();
});

it("claims and closes in the turn that finds no pending loader", async () => {
  const order: string[] = [];
  const wait = handle.waitForLoaders.bind(handle);
  vi.spyOn(handle, "waitForLoaders").mockImplementation(() => {
    const pending = wait();
    if (!pending) queueMicrotask(() => { order.push("next turn"); });
    return pending;
  });
  const claim = handle.claimSwap.bind(handle);
  vi.spyOn(handle, "claimSwap").mockImplementation((gate) => { claim(gate); order.push("claim"); });
  await pass({ afterClose: () => { order.push("close"); } });
  expect(order).toEqual(["claim", "close", "next turn"]);
});

it.each(["beforeRename", "afterClose"] as const)("destruction at %s clears every index file before returning", async (seam) => {
  const sf = await raw(project, "Interview");
  const word = "Destructiononlyword";
  await textOf(project, sf, word);
  expect(found(word)).toEqual([sf.source.id]);
  let committed!: () => void;
  const commit = new Promise<void>((resolve) => { committed = resolve; });
  rebuildSeams.onOvertaken = committed;
  let destruction: Promise<void> | undefined;
  const atReturn: string[] = [];
  const start = async () => {
    if (destruction) return;
    destruction = destroyRaw(kit.repo, project.id, [sf.assets[0]!.id], "tester", { includeDerived: true }).then(() => {
      for (const name of readdirSync(kit.lib.root).filter((f) => f.startsWith("library.sqlite"))) {
        if (readFileSync(join(kit.lib.root, name)).includes(Buffer.from(word))) atReturn.push(name);
      }
    });
    await Promise.race([commit, destruction]);
  };
  await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, { force: true, rebuild: { [seam]: start } });
  await destruction;
  expect(atReturn).toEqual([]);
  expect(found(word)).toEqual([]);
  expect(kit.repo.indexErrors).toEqual([]);
});

it("remembers a counted database step completed inside the walk", async () => {
  let write: Promise<void> | undefined;
  const result = await rebuildIndex(handle, kit.ring, kit.lib, (done) => {
    if (done === 1) write = Promise.resolve(sink.indexReviewItem!(row()));
  }, { beforeRename: async () => { await write; expect(handle.writesActive).toBe(false); } });
  expect(write).toBeDefined();
  expect(result.dirty).toBe(true);
  expect(getMeta(handle.db, "needsRebuild")).toBe("stale");
});

it("does not put private text back after a lock during an admitted source read", async () => {
  const p = await makeProject(kit, undefined, true);
  const sf = await raw(p, "Privateheading");
  const read = loads.withAnnotations;
  vi.spyOn(loads, "withAnnotations").mockImplementationOnce(async (...args) => {
    const full = await read(...args);
    kit.repo.lockProject(p.id);
    return full;
  });
  await sink.indexSource(sf, "Privateword");
  expect(found("Privateword")).toEqual([]);
  expect(search(handle.db, { projectId: p.id }).items).toMatchObject([{ title: "", locked: true }]);
});

it("merges a project's stamp with another project's refresh that finished during its file read", async () => {
  const other = await makeProject(kit);
  const stamps = JSON.parse(getMeta(handle.db, "projectStamps")!);
  const expected = { ...stamps };
  stamps[project.id] = { mode: "changes", id: "old-a" };
  stamps[other.id] = { mode: "changes", id: "old-b" };
  setMeta(handle.db, "projectStamps", JSON.stringify(stamps));
  const read = changes.stampFor;
  vi.spyOn(changes, "stampFor").mockImplementationOnce(async (...args) => {
    const value = await read(...args);
    await sink.indexProject(other);
    return value;
  });
  await sink.indexProject(project);
  expect(JSON.parse(getMeta(handle.db, "projectStamps")!)).toEqual(expected);
});

it("checks cleanliness before synchronous work at gate settlement", async () => {
  let write: Promise<void> | undefined;
  rebuildSeams.onSwapSettled = () => {
    write = Promise.resolve(sink.indexReviewItem!(row()));
  };
  const result = await pass();
  await write;
  expect(write).toBeDefined();
  expect(result.dirty).toBe(false);
  expect(getMeta(handle.db, "needsRebuild")).toBeUndefined();
});

it("a failed committed destruction settles its notification to the discarded pass", async () => {
  const sf = await raw(project, "Interview");
  const mark = rebuildModule.markRebuildsOvertaken;
  let hooksFinished = false;
  vi.spyOn(rebuildModule, "markRebuildsOvertaken").mockImplementation((root, hooks) => {
    void hooks?.then(() => { hooksFinished = true; });
    return mark(root, hooks);
  });
  rebuildSeams.onOvertaken = () => { throw new Error("failed after commit"); };
  let failure: unknown;
  const result = await pass({ beforeRename: async () => {
    try { await destroyRaw(kit.repo, project.id, [sf.assets[0]!.id], "tester", { includeDerived: true }); }
    catch (err) { failure = err; }
  } });
  expect(result.overtaken).toBe(true);
  expect(failure).toBeInstanceOf(Error);
  expect(hooksFinished).toBe(true);
});

it("a close stops the retry while the specific destruction's re-index is still held", async () => {
  const controller = new AbortController();
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let reachedWait!: () => void;
  const waiting = new Promise<void>((resolve) => { reachedWait = resolve; });
  const then = held.then.bind(held);
  vi.spyOn(held, "then").mockImplementation((yes, no) => { reachedWait(); return then(yes, no); });
  let passes = 0;
  let settled = false;
  let failure: unknown;
  const run = rebuildIndexIfNeeded(handle, kit.ring, kit.lib, {
    force: true, signal: controller.signal, rebuild: { beforeRename: () => {
      if (++passes === 1) rebuildModule.markRebuildsOvertaken(kit.lib.root, held);
    } },
  }).then(() => { settled = true; }, (err: unknown) => { settled = true; failure = err; });
  await Promise.race([waiting, run]);
  controller.abort(new Error("closed during retry wait"));
  await new Promise<void>((resolve) => setImmediate(resolve));
  const stoppedWhileHeld = settled && failure === controller.signal.reason;
  release();
  await run;
  expect(stoppedWhileHeld).toBe(true);
  expect(passes).toBe(1);
});

it("a retry waits for each overtaking destruction only after signalling that the pass was discarded", async () => {
  const seen: boolean[] = [];
  let ended = false;
  const register = () => {
    let release!: () => void;
    const hooks = new Promise<void>((resolve) => { release = resolve; });
    const then = hooks.then.bind(hooks);
    vi.spyOn(hooks, "then").mockImplementation((yes, no) => {
      seen.push(ended);
      release();
      return then(yes, no);
    });
    const [discard] = rebuildModule.markRebuildsOvertaken(kit.lib.root, hooks);
    void discard!.then(() => { ended = true; });
  };
  let passes = 0;
  await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, { force: true, rebuild: { beforeRename: () => {
    if (++passes !== 1) return;
    register();
    register();
  } } });
  expect(seen).toEqual([true, true]);
  expect(passes).toBe(2);
});
