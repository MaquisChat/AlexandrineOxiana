/**
 * FR-893: what the index sink writes while a rebuild pass runs is never lost at the pass's swap and then taken for
 * current. A full pass walks the project folders into a new file and swaps it over `library.sqlite`; the sink writes
 * into the live file meanwhile. The new file goes in marked "stale", and the mark is removed only by a pass during
 * which no sink write began (the handle's write ledger); sink writes wait at the swap's gate while the connection is
 * closed. Each moment is placed with the rebuild's own seams (`onProgress`, `beforeRename`, `afterClose`, `afterSwap`,
 * `rebuildSeams.renameFails`, `rebuildSeams.onSwapSettled`): no sleep, no load, no timing bound.
 */
import Database from "better-sqlite3";
import { readFileSync, readdirSync } from "node:fs";
import { utimes } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Project, SourceDraft, SourceFile } from "@ao/core";
import { OPEN_GOV, PASS, addSource, makeKit, makeProject, scratchFile, type Kit } from "../export/test-kit.js";
import type { ReviewItemRow } from "../repo/review.js";
import type { IndexSink } from "../repo/state.js";
import { destroyRaw } from "../retention.js";
import { confirmField } from "../source-actions.js";
import { INDEX_FILE, IndexHandle, getMeta } from "./db.js";
import { isIndexStale, openIndexChecked, rebuildIndex, rebuildIndexIfNeeded, rebuildSeams, type RebuildOptions, type RebuildResult } from "./rebuild.js";
import { search } from "./search.js";
import { createIndexSink } from "./sink.js";

let kit: Kit;
let handle: IndexHandle;
/** The sink over `handle`; the repository writes through it (see `capture`). */
let sink: IndexSink;
/** While set, the repository's `indexSource` calls are handed to it instead of the sink (test 18). */
let capture: ((sf: SourceFile) => void) | undefined;

beforeEach(async () => {
  kit = await makeKit("ao-fr893w-");
  handle = new IndexHandle(kit.lib.root);
  sink = createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring });
  capture = undefined;
  const s = sink;
  await kit.reopen({
    index: {
      ...s,
      indexSource: (sf, text) => {
        if (capture) return void capture(sf);
        return s.indexSource(sf, text);
      },
    },
  });
});
afterEach(async () => {
  for (const k of Object.keys(rebuildSeams)) delete (rebuildSeams as Record<string, unknown>)[k];
  try {
    handle.close();
  } catch {
    // already closed
  }
  await kit.close();
});

const GOV = `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
  deidentifiedExportsOnly: true
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
retention:
  rawDataDestroyAfter: 2026-12-01
captureMethods: [manual_upload]
`;

const mt = (value: string) => ({ variants: [{ lang: "en", kind: "original" as const, value }] });
const found = (text: string) => search(handle.db, { text }).items.map((i) => i.id);
const listed = (projectId: string, q: { tagIds?: string[]; collectionId?: string } = {}) =>
  search(handle.db, { projectId, limit: 1000, ...q }).items.map((i) => i.id).sort();
const onDisk = (projectId: string) => [...kit.repo.listSourceIds(projectId)].sort();
const stale = () => isIndexStale(kit.lib.root, handle.db, kit.ring);
const mark = () => getMeta(handle.db, "needsRebuild");
const errorsSaid = () => kit.repo.indexErrors.map((e) => `${e.op}: ${String((e.error as Error)?.message ?? e.error)}`);
/** Waits, one turn of the event loop at a time, until `cond` holds (a condition, never a time bound). */
async function until(cond: () => boolean): Promise<void> {
  while (!cond()) await new Promise<void>((r) => setImmediate(r));
}
const turn = () => new Promise<void>((r) => setImmediate(r));
/** Which of `words` stand in any library.sqlite* file of the library (UTF-8 bytes). */
function inFiles(words: string[]): string[] {
  const hits: string[] = [];
  for (const f of readdirSync(kit.lib.root)) {
    if (!f.startsWith(INDEX_FILE)) continue;
    let raw: Buffer;
    try {
      raw = readFileSync(join(kit.lib.root, f));
    } catch {
      continue;
    }
    for (const w of words) if (raw.includes(Buffer.from(w, "utf8"))) hits.push(`${f}:${w}`);
  }
  return hits;
}
/** A promise's outcome, readable at once: undefined while it is pending. */
function watch(p: Promise<unknown>): { readonly state: "resolved" | "rejected" | undefined; readonly reason: unknown } {
  const w: { state: "resolved" | "rejected" | undefined; reason: unknown } = { state: undefined, reason: undefined };
  p.then(
    () => void (w.state = "resolved"),
    (e: unknown) => {
      w.state = "rejected";
      w.reason = e;
    },
  );
  return w;
}

async function rawSource(p: Project, title: string): Promise<SourceFile> {
  const f = await scratchFile(kit, "interview.mp3", `RAW audio bytes ${Math.random()}`);
  return addSource(kit, p, { type: "interview", title, identifiable: true, files: [{ path: f, role: "original", handling: "copy" }] });
}
async function withText(p: Project, sf: SourceFile, body: string) {
  const f = await scratchFile(kit, "d.txt", body);
  return kit.repo.addDerivedAsset(p.id, sf.source.id, {
    fromPath: f, kind: "ocr-text", tool: "test", ext: "txt",
    derivation: { parents: [sf.assets[0]!.id], operation: "ocr-text", provider: "test", ranAt: "local", params: {}, at: kit.clock.now.toISOString(), triggeredBy: "tester" },
  });
}
const retitle = (p: Project, sf: SourceFile, title: string) => kit.repo.updateSource(p.id, sf.source.id, { title: mt(title) });
const edit = (p: Project, sf: SourceFile, publisher: string) => kit.repo.updateSource(p.id, sf.source.id, { publisher });
const reviewRow = (projectId: string, id = "rv-1"): ReviewItemRow => ({ id, projectId, kind: "verification", status: "pending", payload: {}, createdAt: kit.clock.now.toISOString() });

/** A plain project with two sources, each with a title word and a text word of its own. */
async function plain() {
  const P = await makeProject(kit, GOV, false, "Plain");
  const s1 = await rawSource(P, "Alpha zzalphatitle");
  await withText(P, s1, "zzalphaword stays");
  const s2 = await rawSource(P, "Beta zzbetatitle");
  await withText(P, s2, "zzbetaword only here");
  expect(found("zzbetaword")).toEqual([s2.source.id]);
  return { P, s1, s2 };
}
/** An encrypted project, unlocked, with one source whose title and text words are its own. */
async function secret(gov = GOV) {
  const E = await makeProject(kit, gov, true, "Secret");
  const sec = await rawSource(E, "Secret zzsecrettitle");
  await withText(E, sec, "zzsecretword only here");
  expect(found("zzsecretword")).toEqual([sec.source.id]);
  return { E, sec };
}

interface Placed {
  /** Pass `n` (1-based) at `beforeRename`. */
  atRename?: (n: number, signal: AbortSignal) => Promise<void>;
  /** Pass `n` at `afterClose` (the live connection is closed, the swap claimed). */
  atClose?: (n: number) => Promise<void>;
  /** Pass `n` at `afterSwap` (the new file in place, the swap settled). */
  atSwap?: (n: number) => Promise<void>;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

/** The seams of `placed` as a pass's options; `count.renames` counts the passes that reached their rename. */
function seamsOf(placed: Placed, count: { renames: number; closes: number; swaps: number }): RebuildOptions {
  return {
    beforeRename: async (signal) => {
      count.renames++;
      await placed.atRename?.(count.renames, signal);
    },
    afterClose: async () => {
      count.closes++;
      await placed.atClose?.(count.closes);
    },
    afterSwap: async () => {
      count.swaps++;
      await placed.atSwap?.(count.swaps);
    },
  };
}

/** A `rebuildIndexIfNeeded` (forced unless said) with the moments placed; `passes` counts the passes that reached their rename. */
async function rebuildWith(placed: Placed = {}, force = true): Promise<{ result: RebuildResult | undefined; passes: number }> {
  const count = { renames: 0, closes: 0, swaps: 0 };
  const result = await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, {
    force,
    rebuild: seamsOf(placed, count),
    ...(placed.onProgress ? { onProgress: placed.onProgress } : {}),
    ...(placed.signal ? { signal: placed.signal } : {}),
  });
  return { result, passes: count.renames };
}

describe("FR-893: a sink write between the walk and the swap is not lost", () => {
  it("T1 added in the window: the source is listed and found; another pass ran; the index is current at the end", async () => {
    const { P, s1 } = await plain();
    let added: SourceFile | undefined;
    const { passes } = await rebuildWith({
      atRename: async (n) => {
        if (n !== 1) return;
        added = await rawSource(P, "Added zzaddtitle");
        await withText(P, added, "zzaddword here");
      },
      atSwap: async (n) => {
        if (n === 1) await edit(P, s1, "after the swap");
      },
    });
    expect(found("zzaddtitle")).toEqual([added!.source.id]);
    expect(found("zzaddword")).toEqual([added!.source.id]);
    expect(listed(P.id)).toEqual(onDisk(P.id));
    expect(passes).toBe(2);
    expect(await stale()).toBe(false);
    expect(mark()).toBeUndefined();
    expect(errorsSaid()).toEqual([]);
  });

  it("T2 added during the walk (after the first source was read): listed at the end", async () => {
    const { P } = await plain();
    let pending: Promise<SourceFile> | undefined;
    const { passes } = await rebuildWith({
      onProgress: (done) => {
        if (done === 1 && !pending) pending = rawSource(P, "Added mid-walk zzmidtitle");
      },
      atRename: async (n) => {
        if (n === 1) await pending;
      },
    });
    const added = await pending!;
    expect(found("zzmidtitle")).toEqual([added.source.id]);
    expect(listed(P.id)).toEqual(onDisk(P.id));
    expect(passes).toBe(2);
  });

  it("T2b a sink write begun during the walk (inside the first pass's walk, ended before its rename) makes the pass dirty", async () => {
    await plain();
    let pending: Promise<void> | undefined;
    const r = await rebuildIndex(handle, kit.ring, kit.lib, (done) => {
      if (done === 1 && !pending) pending = Promise.resolve(sink.removeSource("unknown-id"));
    }, { beforeRename: async () => void (await pending) });
    expect(pending).toBeDefined();
    expect(r.dirty).toBe(true);
    expect(mark()).toBe("stale");
  });

  it("T3 deleted (to the bin) in the window: neither its title nor its text word is found, and it is not listed", async () => {
    const { P, s1, s2 } = await plain();
    const { passes } = await rebuildWith({
      atRename: async (n) => {
        if (n === 1) await kit.repo.deleteSource(P.id, s2.source.id);
      },
      atSwap: async (n) => {
        if (n === 1) await edit(P, s1, "after the swap");
      },
    });
    expect(onDisk(P.id)).not.toContain(s2.source.id);
    expect(found("zzbetaword")).toEqual([]);
    expect(found("zzbetatitle")).toEqual([]);
    expect(listed(P.id)).toEqual(onDisk(P.id));
    expect(passes).toBe(2);
    expect(await stale()).toBe(false);
  });

  it("T4a rewritten in the window (a title edit): the new title is found and the old one is not", async () => {
    const { P, s1, s2 } = await plain();
    await rebuildWith({
      atRename: async (n) => {
        if (n === 1) await retitle(P, s2, "Renamed zznewtitle");
      },
      atSwap: async (n) => {
        if (n === 1) await edit(P, s1, "after the swap");
      },
    });
    expect(found("zznewtitle")).toEqual([s2.source.id]);
    expect(found("zzbetatitle")).toEqual([]);
    expect(await stale()).toBe(false);
  });

  it("T4b rewritten in the window (its text replaced by a shorter one): the word only the old text had is not found", async () => {
    const { P, s1, s2 } = await plain();
    await rebuildWith({
      atRename: async (n) => {
        if (n !== 1) return;
        kit.clock.now = new Date(kit.clock.now.getTime() + 60_000); // the newer text is the one indexed
        await withText(P, s2, "zzbetashort");
      },
      atSwap: async (n) => {
        if (n === 1) await edit(P, s1, "after the swap");
      },
    });
    expect(found("zzbetashort")).toEqual([s2.source.id]);
    expect(found("zzbetaword")).toEqual([]);
    expect(await stale()).toBe(false);
  });

  it("T4c rewritten in the window (a tag taken off): a list by that tag no longer holds it", async () => {
    const { P, s1, s2 } = await plain();
    const tag = await kit.repo.createTag(P.id, "to read");
    await kit.repo.updateSource(P.id, s2.source.id, { tagIds: [tag.id] });
    expect(listed(P.id, { tagIds: [tag.id] })).toEqual([s2.source.id]);
    await rebuildWith({
      atRename: async (n) => {
        if (n === 1) await kit.repo.updateSource(P.id, s2.source.id, { tagIds: [] });
      },
      atSwap: async (n) => {
        if (n === 1) await edit(P, s1, "after the swap");
      },
    });
    expect(listed(P.id, { tagIds: [tag.id] })).toEqual([]);
    expect(await stale()).toBe(false);
  });

  it("T4d rewritten in the window (taken out of a collection): a list of that collection no longer holds it", async () => {
    const { P, s1, s2 } = await plain();
    const col = await kit.repo.createCollection(P.id, "Shelf");
    await kit.repo.updateSource(P.id, s2.source.id, { collectionIds: [col.id] });
    expect(listed(P.id, { collectionId: col.id })).toEqual([s2.source.id]);
    await rebuildWith({
      atRename: async (n) => {
        if (n === 1) await kit.repo.updateSource(P.id, s2.source.id, { collectionIds: [] });
      },
      atSwap: async (n) => {
        if (n === 1) await edit(P, s1, "after the swap");
      },
    });
    expect(listed(P.id, { collectionId: col.id })).toEqual([]);
    expect(await stale()).toBe(false);
  });

  it("T4e a review item resolved in the window: no pending row is left for it (the list's 'needs review' reads these rows)", async () => {
    const R = await makeProject(kit, OPEN_GOV, false, "Review");
    const other = await addSource(kit, R, { title: "Other one" });
    const at = kit.clock.now.toISOString();
    const page = { kind: "page-dom" as const };
    const platform = { kind: "platform-json" as const };
    const draft: SourceDraft = {
      projectIds: [], type: "webpage", title: mt("Rivers and Memory"), creators: [], identifiers: {}, caseAttributes: {},
      availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [],
    };
    const sf = await kit.repo.createSource(R.id, draft, [], {
      provenance: { captureMethod: "manual_upload", capturedAt: at, tool: { name: "t", version: "1" }, fileHashes: {}, legal: { status: "public" }, identifiable: false },
      fieldEvidence: [
        { field: "/title", value: "Rivers and Memory", source: page, at },
        { field: "/title", value: "Rivers and Memories", source: platform, at },
      ],
      verification: {
        "/title": { status: "conflict", checks: ["sources-agree"], current: "Rivers and Memory", values: [{ value: "Rivers and Memory", source: page }, { value: "Rivers and Memories", source: platform }] },
      },
      reviewItem: { fields: { "/title": "conflict" }, reasons: ["The page and the platform disagree."], cause: { kind: "capture-conflict" } },
    });
    const pendingOf = () =>
      (handle.db.prepare("SELECT COUNT(*) AS n FROM review_items WHERE project_id = ? AND source_id = ? AND status = 'pending'").get(R.id, sf.source.id) as { n: number }).n;
    expect(pendingOf()).toBe(1);
    await rebuildWith({
      atRename: async (n) => {
        if (n === 1) await confirmField(kit.repo, R.id, sf.source.id, "/title", mt("Rivers and Memory"));
      },
      atSwap: async (n) => {
        if (n === 1) await kit.repo.updateSource(R.id, other.source.id, { publisher: "after the swap" });
      },
    });
    expect(pendingOf()).toBe(0);
    expect(await stale()).toBe(false);
  });

  it("T5 an edit whose sink write meets the closed moment waits at the gate and lands in the new file; no index error; the pass is dirty", async () => {
    const { P, s1 } = await plain();
    let w: ReturnType<typeof watch> | undefined;
    let edited: Promise<unknown> | undefined;
    let heldAtGate = false;
    const { passes } = await rebuildWith({
      atClose: async (n) => {
        if (n !== 1) return;
        edited = retitle(P, s1, "Edited zzeditedtitle");
        w = watch(edited);
        await until(() => handle.gateWaiters > 0 || w!.state !== undefined);
        heldAtGate = handle.gateWaiters > 0 && w.state === undefined;
      },
      atSwap: async (n) => {
        if (n === 1) await edited;
      },
    });
    expect(heldAtGate).toBe(true);
    expect(w!.state).toBe("resolved");
    expect(errorsSaid()).toEqual([]);
    expect(found("zzeditedtitle")).toEqual([s1.source.id]);
    expect(found("zzalphatitle")).toEqual([]);
    expect(passes).toBe(2); // the write began during pass 1: its file stayed marked
    expect(mark()).toBeUndefined();
    expect(await stale()).toBe(false);
  });

  it("T5b a write whose gate check passes in the turn just before the swap is claimed runs its step at once, on the connection then open", async () => {
    await plain();
    let w: ReturnType<typeof watch> | undefined;
    // `beforeRename` returns at once; the write is started in the microtask queued before the rebuild resumes, so
    // the rebuild claims the swap and closes the connection in the very next microtask.
    const r = await rebuildIndex(handle, kit.ring, kit.lib, undefined, {
      beforeRename: () => {
        queueMicrotask(() => void (w = watch(Promise.resolve(sink.indexReviewItem!(reviewRow("p-none"))))));
      },
    });
    await turn();
    expect(w?.state).toBe("resolved");
    expect(r.dirty).toBe(true);
    expect(mark()).toBe("stale");
  });

  it("T6 the all-projects stamp refresh (a removal of a row the index does not hold) after the swap does not hide the loss", async () => {
    const { P } = await plain();
    let added: SourceFile | undefined;
    const { passes } = await rebuildWith({
      atRename: async (n) => {
        if (n === 1) added = await rawSource(P, "Added zzaddtitle");
      },
      atSwap: async (n) => {
        if (n === 1) await sink.removeSource("unknown-id");
      },
    });
    expect(listed(P.id)).toContain(added!.source.id);
    expect(listed(P.id)).toEqual(onDisk(P.id));
    expect(passes).toBe(2);
  });

  it("T7 and T8 the pass limit: a write in every pass leaves the mark; no later stamp refresh clears it; the next open says 'marked' and its rebuild lists every file and clears it", async () => {
    const { P, s1 } = await plain();
    const { passes, result } = await rebuildWith({
      atRename: async (n) => void (await rawSource(P, `Added in pass ${n}`)),
      atSwap: async () => void (await sink.removeSource("unknown-id")),
    });
    expect(passes).toBe(3);
    expect(result?.dirty).toBe(true);
    expect(mark()).toBe("stale");
    expect(await stale()).toBe(true);
    expect(listed(P.id)).not.toEqual(onDisk(P.id)); // the third pass's write is not in its file: the mark says so
    // T7: an edit in the project and an all-projects stamp refresh afterwards: the mark stays.
    await edit(P, s1, "later");
    await sink.removeSource("unknown-id");
    expect(mark()).toBe("stale");
    expect(await stale()).toBe(true);
    // T8: the next open.
    handle.close();
    const c = await openIndexChecked(kit.lib.root);
    handle = c.handle;
    expect(c.needsRebuild).toBe("marked");
    await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, { force: true });
    expect(listed(P.id)).toEqual(onDisk(P.id));
    expect(mark()).toBeUndefined();
    expect(await stale()).toBe(false);
  });

  it("D-6 the last pass allowed is clean but still stale (a locked project's manifest changed in every pass, outside the sink): the index is left marked", async () => {
    await plain();
    const L = await makeProject(kit, GOV, true, "Locked");
    await rawSource(L, "Locked one");
    await kit.repo.lockProject(L.id);
    const manifest = join(kit.lib.root, kit.repo.getProject(L.id).folder, "manifest.json");
    const { passes, result } = await rebuildWith({
      atRename: async (n) => {
        const t = new Date(Date.UTC(2026, 0, 1) + n * 1000 * 1000);
        await utimes(manifest, t, t);
      },
    });
    expect(passes).toBe(3);
    expect(result?.dirty).toBeUndefined(); // no sink write: the pass itself removed its file's mark
    expect(mark()).toBe("stale"); // ...and the loop's end put it back
    await sink.removeSource("unknown-id"); // refreshes every project's stamp
    expect(mark()).toBe("stale");
    expect(await stale()).toBe(true);
  });

  it("T9 a clean pass (after a sink write that threw): the mark is removed after one pass", async () => {
    await plain();
    await expect(Promise.resolve().then(() => sink.indexProject(undefined as unknown as Project))).rejects.toThrow();
    expect(handle.active).toBe(0); // the write that threw is not counted as running
    const { passes, result } = await rebuildWith();
    expect(passes).toBe(1);
    expect(result?.dirty).toBeUndefined();
    expect(mark()).toBeUndefined();
    expect(await stale()).toBe(false);
  });

  it("T9b a write still running when the new file is opened makes the pass dirty", async () => {
    await plain();
    handle.beginWrite(); // begun before the pass, not ended
    try {
      const r = await rebuildIndex(handle, kit.ring, kit.lib);
      expect(r.dirty).toBe(true);
      expect(mark()).toBe("stale");
    } finally {
      handle.endWrite();
    }
    const r = await rebuildIndex(handle, kit.ring, kit.lib);
    expect(r.dirty).toBeUndefined();
    expect(mark()).toBeUndefined();
  });

  it("T10 a write after the swap only: one pass, the index right", async () => {
    const { P, s1 } = await plain();
    const { passes, result } = await rebuildWith({
      atSwap: async (n) => {
        if (n === 1) await retitle(P, s1, "Edited zzeditedtitle");
      },
    });
    expect(passes).toBe(1);
    expect(result?.dirty).toBeUndefined();
    expect(found("zzeditedtitle")).toEqual([s1.source.id]);
    expect(mark()).toBeUndefined();
    expect(await stale()).toBe(false);
  });

  it("T10b a write begun as the swap settles (after the new file was opened and checked) does not make the pass dirty", async () => {
    await plain();
    let w: ReturnType<typeof watch> | undefined;
    rebuildSeams.onSwapSettled = () => {
      w ??= watch(Promise.resolve(sink.indexReviewItem!(reviewRow("p-none"))));
    };
    const r = await rebuildIndex(handle, kit.ring, kit.lib);
    await turn();
    expect(w?.state).toBe("resolved");
    expect(r.dirty).toBeUndefined();
    expect(mark()).toBeUndefined();
  });

  it("T11 a crash after the rename leaves a marked index: the new file is marked 'stale' before its rename; a failed rename leaves the old one marked", async () => {
    const { P } = await plain();
    const seen: Array<string | undefined> = [];
    await rebuildIndex(handle, kit.ring, kit.lib, undefined, {
      beforeRename: () => {
        const tmp = readdirSync(kit.lib.root).find((f) => f.startsWith(`${INDEX_FILE}.rebuild-`) && !/-(wal|shm|journal)$/.test(f))!;
        const peek = new Database(join(kit.lib.root, tmp), { readonly: true });
        try {
          seen.push((peek.prepare("SELECT value FROM meta WHERE key = 'needsRebuild'").get() as { value: string } | undefined)?.value);
        } finally {
          peek.close();
        }
      },
    });
    expect(seen).toEqual(["stale"]);
    rebuildSeams.renameFails = () => true;
    await rawSource(P, "Made before the failed rename");
    await expect(rebuildIndexIfNeeded(handle, kit.ring, kit.lib, { force: true })).rejects.toThrow("simulated rename failure");
    expect(mark()).toBe("forced");
    expect(await stale()).toBe(true);
  });

  it("T12 an abort at the rename: the old file stays, marked; a later check repairs it", async () => {
    const { P } = await plain();
    const ac = new AbortController();
    let added: SourceFile | undefined;
    await expect(rebuildWith({
      signal: ac.signal,
      atRename: async () => {
        added = await rawSource(P, "Added zzaddtitle");
        ac.abort();
      },
    })).rejects.toThrow(/abort/i);
    expect(mark()).toBe("forced");
    const r = await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, {});
    expect(r).toBeDefined();
    expect(found("zzaddtitle")).toEqual([added!.source.id]);
    expect(listed(P.id)).toEqual(onDisk(P.id));
    expect(mark()).toBeUndefined();
  });

  for (const at of ["beforeRename", "afterClose"] as const) {
    it(`T13 a lock at ${at} (neighbour, R30/R868): the locked project's title and text are found nowhere; its rows are manifest rows`, async () => {
      const { P, s1 } = await plain();
      const { E, sec } = await secret();
      const lock = async (n: number) => {
        if (n === 1) await kit.repo.lockProject(E.id);
      };
      const { passes } = await rebuildWith({
        ...(at === "beforeRename" ? { atRename: lock } : { atClose: lock }),
        atSwap: async (n) => {
          if (n === 1) await edit(P, s1, "after the swap");
        },
      });
      expect(kit.repo.isUnlocked(E.id)).toBe(false);
      expect(found("zzsecrettitle")).toEqual([]);
      expect(found("zzsecretword")).toEqual([]);
      const rows = search(handle.db, { projectId: E.id }).items;
      expect(rows.map((r) => [r.id, r.title, r.locked])).toEqual([[sec.source.id, "", true]]);
      // The text word is in no file. The title word is not checked in the bytes: it stands in the source's folder name,
      // which the index keeps for a locked project too (the known R30 exception).
      expect(inFiles(["zzsecretword"])).toEqual([]);
      expect(passes).toBeGreaterThanOrEqual(2);
      // The lock's purge is unchanged (ruling D-3): at the closed moment it records its index error, as before.
      for (const e of errorsSaid()) expect(e).toMatch(/^project\.lock: /);
      if (at === "beforeRename") expect(errorsSaid()).toEqual([]);
      expect(await stale()).toBe(false);
    });
  }

  it("T14a a destruction at beforeRename overtakes the pass (neighbour, R871/R880): its word is in no file and not found", async () => {
    const { P, s1, s2 } = await plain();
    let pending: Promise<unknown> | undefined;
    await rebuildWith({
      atRename: async (n, signal) => {
        if (n !== 1) return;
        pending = destroyRaw(kit.repo, P.id, [s2.assets[0]!.id], "tester", { includeDerived: true });
        await Promise.race([pending, new Promise<void>((res) => (signal.aborted ? res() : signal.addEventListener("abort", () => res(), { once: true })))]);
      },
      atSwap: async (n) => {
        if (n === 1) await edit(P, s1, "after the swap");
      },
    });
    await pending;
    expect(found("zzbetaword")).toEqual([]);
    expect(inFiles(["zzbetaword"])).toEqual([]);
    expect(errorsSaid()).toEqual([]);
    expect(await stale()).toBe(false);
  });

  it("T14b a destruction committing while the swap is claimed (neighbour, R871 3): its re-index lands in the new file; the word is in no file", async () => {
    const { P, s1, s2 } = await plain();
    let committed!: () => void;
    const commit = new Promise<void>((res) => (committed = res));
    rebuildSeams.onOvertaken = () => committed();
    let pending: Promise<unknown> | undefined;
    const { passes } = await rebuildWith({
      atClose: async (n) => {
        if (n !== 1) return;
        pending = destroyRaw(kit.repo, P.id, [s2.assets[0]!.id], "tester", { includeDerived: true });
        await commit;
      },
      atSwap: async (n) => {
        if (n === 1) await edit(P, s1, "after the swap");
      },
    });
    await pending;
    expect(passes).toBe(1); // its writes begin after the swap settled, into the new file: the pass is clean
    expect(found("zzbetaword")).toEqual([]);
    expect(inFiles(["zzbetaword"])).toEqual([]);
    expect(errorsSaid()).toEqual([]);
    expect(await stale()).toBe(false);
  });

  it("T15 an unlock in the window: afterwards its text is found", async () => {
    await plain();
    const { E, sec } = await secret();
    await kit.repo.lockProject(E.id);
    expect(found("zzsecretword")).toEqual([]);
    const { passes } = await rebuildWith({
      atRename: async (n) => {
        if (n === 1) await kit.repo.unlockProject(E.id, PASS);
      },
    });
    expect(found("zzsecretword")).toEqual([sec.source.id]);
    expect(found("zzsecrettitle")).toEqual([sec.source.id]);
    expect(passes).toBe(2);
    expect(await stale()).toBe(false);
  });

  it("T16 a lone pass (the command line's rebuild-index) with a write in its window leaves the index marked", async () => {
    const { P } = await plain();
    const r = await rebuildIndex(handle, kit.ring, kit.lib, undefined, {
      beforeRename: async () => void (await rawSource(P, "Added zzaddtitle")),
    });
    expect(r.dirty).toBe(true);
    expect(mark()).toBe("stale");
    expect(await stale()).toBe(true);
    await sink.removeSource("unknown-id");
    expect(await stale()).toBe(true);
  });

  const failures = [
    ["the rename fails", () => void (rebuildSeams.renameFails = () => true), undefined],
    ["the afterClose seam throws after the claim", () => undefined, new Error("failed after the claim")],
    ["the library's signal is aborted after the claim", () => undefined, "abort"],
  ] as const;
  for (const [what, arm, how] of failures) {
    it(`T17 the gate is always released: ${what}; a write held at the gate settles`, async () => {
      const { P } = await plain();
      arm();
      const ac = new AbortController();
      let w: ReturnType<typeof watch> | undefined;
      let heldAtGate = false;
      const done = rebuildIndexIfNeeded(handle, kit.ring, kit.lib, {
        force: true,
        signal: ac.signal,
        rebuild: {
          afterClose: async () => {
            if (w) return;
            w = watch(Promise.resolve(sink.indexReviewItem!(reviewRow(P.id))));
            await turn();
            heldAtGate = handle.gateWaiters === 1 && w.state === undefined;
            if (how instanceof Error) throw how;
            if (how === "abort") ac.abort();
          },
        },
      });
      const outcome = await done.then(() => "resolved", (e: Error) => e.message);
      await turn();
      expect(heldAtGate).toBe(true);
      expect(outcome).not.toBe("resolved");
      expect(w?.state).toBe("resolved");
      expect(handle.swapping).toBeUndefined();
      expect(handle.active).toBe(0);
    });
  }

  it("T18 a sink write begun before the pass and ending during it: the index holds the true state at the end", async () => {
    const { P, s2 } = await plain();
    let held: SourceFile | undefined;
    capture = (sf) => void (held = sf);
    await retitle(P, s2, "Renamed zznewtitle"); // on disk; its index write held back
    capture = undefined;
    expect(found("zzbetatitle")).toEqual([s2.source.id]);
    const before = handle.writes;
    const w = Promise.resolve(sink.indexSource(held!));
    expect(handle.writes).toBe(before + 1); // begun before the pass starts
    const r = rebuildWith();
    await w;
    await r;
    expect(found("zznewtitle")).toEqual([s2.source.id]);
    expect(found("zzbetatitle")).toEqual([]);
    expect(listed(P.id)).toEqual(onDisk(P.id));
    expect(await stale()).toBe(false);
  });

  it("T19 a gated write to an unlocked encrypted project at the closed moment: its source is there once and its text found; after a lock nothing of it is found or in the file", async () => {
    await plain();
    const { E, sec } = await secret();
    let added: Promise<unknown> | undefined;
    let w: ReturnType<typeof watch> | undefined;
    let heldAtGate = false;
    await rebuildWith({
      atClose: async (n) => {
        if (n !== 1) return;
        added = withText(E, sec, "zzsecretnewword");
        w = watch(added);
        await until(() => handle.gateWaiters > 0 || w!.state !== undefined);
        heldAtGate = handle.gateWaiters > 0 && w.state === undefined;
      },
      atSwap: async (n) => {
        if (n === 1) await added;
      },
    });
    expect(heldAtGate).toBe(true);
    expect(w!.state).toBe("resolved");
    expect(errorsSaid()).toEqual([]);
    expect(search(handle.db, { projectId: E.id }).items.filter((i) => i.id === sec.source.id)).toHaveLength(1);
    expect(found("zzsecretnewword")).toEqual([sec.source.id]);
    await kit.repo.lockProject(E.id);
    for (const word of ["zzsecretnewword", "zzsecretword", "zzsecrettitle"]) expect(found(word)).toEqual([]);
    handle.scrubLog();
    // Text words in no file; the title word stands in the folder name (the known R30 exception), so it is checked by search above.
    expect(inFiles(["zzsecretnewword", "zzsecretword"])).toEqual([]);
  });

  const methods: Array<[string, (c: { P: Project; s1: SourceFile }) => Promise<unknown>]> = [
    ["indexSource", ({ s1 }) => Promise.resolve(sink.indexSource(s1))],
    ["removeSource", () => Promise.resolve(sink.removeSource("unknown-id"))],
    ["indexProject", ({ P }) => Promise.resolve(sink.indexProject(P))],
    ["indexLockedProject", ({ P }) => Promise.resolve(sink.indexLockedProject!(P, []))],
    ["indexReviewItem", ({ P }) => Promise.resolve(sink.indexReviewItem!(reviewRow(P.id)))],
    ["projectUnlocked", ({ P }) => Promise.resolve(sink.projectUnlocked!(P.id))],
  ];
  for (const [name, call] of methods) {
    it(`T20 ${name}, called at beforeRename, makes the pass dirty`, async () => {
      const c = await plain();
      const before = handle.writes;
      const r = await rebuildIndex(handle, kit.ring, kit.lib, undefined, { beforeRename: async () => void (await call(c)) });
      expect(handle.writes).toBe(before + 1);
      expect(r.dirty).toBe(true);
      expect(mark()).toBe("stale");
    });
  }
});
