/**
 * FR-973 (CI run #619): an index rebuild closes the index's connection and opens another under a running import. Every
 * duplicate check asks the connection the index has then, waits while the index is closed, and finds what the project
 * holds although the new index does not hold it yet. Each moment is placed by a seam of the rebuild or by the import's
 * own source, never by time.
 */
import { copyFile, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MockAgent } from "undici";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findDuplicate, type Project, type SourceDraft } from "@ao/core";
import { buildPdf } from "../../../../../tests/fixtures/generate.mjs";
import { KeyRing } from "../../crypto/keys.js";
import type { Deps } from "../../deps.js";
import { shutdownExtractors } from "../../extract/index.js";
import { IndexHandle } from "../../index/db.js";
import { rebuildIndex, rebuildIndexIfNeeded, rebuildSeams, type RebuildOptions } from "../../index/rebuild.js";
import { createIndexSink, indexUnlockedProject } from "../../index/sink.js";
import { createLibrary, type Library } from "../../library.js";
import { HttpClient } from "../../lookup/index.js";
import { projectReviewEntries, type Repo } from "../../repo/repo.js";
import type { IndexSink } from "../../repo/state.js";
import { openTestRepo } from "../../repo/testing.js";
import { destroyRaw } from "../../retention.js";
import { BatchDedupe } from "./dedupe.js";
import { createBulkImport, type BulkImport, type ImportSourceAdapter, type ScanItem } from "./index.js";

const GOV = (atRest: string) => `identifiability:
  containsIdentifiable: false
encryption:
  atRest: ${atRest}
captureMethods: [manual_upload, refman_import, zotero_import]
processing:
  metadata_lookup: []
`;

let tmp: string;
let lib: Library;
let ring: KeyRing;
let repo: Repo;
let handle: IndexHandle;
let sink: IndexSink;
let agent: MockAgent;
let bulk: BulkImport;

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

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr973-"));
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  handle = new IndexHandle(lib.root);
  sink = createIndexSink(handle, { root: lib.root, keyRing: ring });
  repo = await openTestRepo(lib, ring, { scryptN: 2 ** 10, actor: "tester", index: sink });
  agent = new MockAgent();
  agent.disableNetConnect();
  bulk = createBulkImport({ repo, http: new HttpClient({ libraryRoot: lib.root, dispatcher: agent, sleep: async () => {}, maxRetries: 0 }), index: handle });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await agent.close();
  handle.close();
  await lib.close();
  ring.clear();
  await rm(tmp, { recursive: true, force: true });
});
afterAll(() => shutdownExtractors());

const project = async (encrypted = false): Promise<Project> =>
  (await repo.createProject({ name: encrypted ? "Sealed" : "Plain", governanceYaml: GOV(encrypted ? "required" : "optional"), encryption: encrypted ? { enabled: true, passphrase: "pw" } : { enabled: false } })).project;

/** A moment held open until `open` is called. */
function latch(): { held: Promise<void>; open: () => void } {
  let open!: () => void;
  const held = new Promise<void>((r) => (open = r));
  return { held, open };
}

const doi = (n: number) => `10.5555/fr973.${n}`;
const record = (n: number): ScanItem => ({
  key: `item-${n}`,
  files: [],
  referenceMetadata: { type: "article-journal", title: { variants: [{ lang: "en", kind: "original", value: `Harbour record number ${n}` }] }, identifiers: { doi: doi(n) } },
});
/** An import whose source runs `steps[n]` before it gives item n. */
const source = (count: number, steps: Record<number, () => unknown> = {}): ImportSourceAdapter => ({
  kind: "csl-json",
  location: "synthetic",
  async *scan(): AsyncGenerator<ScanItem> {
    for (let n = 1; n <= count; n++) {
      await steps[n]?.();
      yield record(n);
    }
  },
});
const draft = (n: number, more: Partial<SourceDraft> = {}): SourceDraft => ({
  projectIds: [],
  type: "article-journal",
  title: { variants: [{ lang: "en", kind: "original", value: `Harbour record number ${n}` }] },
  creators: [],
  identifiers: { doi: doi(n) },
  caseAttributes: {},
  availability: { status: "available" },
  collectionIds: [],
  tagIds: [],
  participantIds: [],
  ...more,
});
const provenance = () => ({
  captureMethod: "manual_upload" as const,
  capturedAt: new Date().toISOString(),
  tool: { name: "test", version: "0" },
  fileHashes: {},
  legal: { status: "unknown" as const },
  identifiable: false,
});
const add = (p: Project, n: number, more: Partial<SourceDraft> = {}) => repo.createSource(p.id, draft(n, more), [], { provenance: provenance() });

/** The next wait of a duplicate check on the index (everything stored so far has been indexed). */
function asked(): Promise<void> {
  return new Promise((resolve) => {
    const live = handle.withLiveDb.bind(handle);
    const spy = vi.spyOn(handle, "withLiveDb").mockImplementation((step) => {
      spy.mockRestore();
      resolve();
      return live(step);
    });
  });
}

/** Starts a rebuild and returns once the index is closed; `open` ends the closed moment, `done` is the rebuild's end. */
async function closedIndex(opts: RebuildOptions = {}): Promise<{ open: () => void; done: Promise<unknown> }> {
  const gate = latch();
  const reached = latch();
  const done = rebuildIndex(handle, ring, lib, undefined, { ...opts, afterClose: () => (reached.open(), gate.held) });
  await reached.held;
  expect(handle.isOpen).toBe(false);
  return { open: gate.open, done };
}

describe("FR-973: an import and a rebuild of the index", () => {
  it("a rebuild between two items: later items are still checked and stored, none fails", async () => {
    const p = await project();
    await add(p, 3);
    const h = await bulk.startBatch(p.id, source(4, { 2: () => rebuildIndex(handle, ring, lib) }), { duplicates: "skip" });
    const r = await h.done;
    expect(r).toMatchObject({ state: "finished", counts: { needsReview: 3, duplicates: 1, failed: 0 } });
    expect(repo.listSourceIds(p.id)).toHaveLength(4);
  });

  it("the index closed for longer: the check waits until it is open again", async () => {
    const p = await project();
    await add(p, 2);
    const reached = latch();
    let swap!: Awaited<ReturnType<typeof closedIndex>>;
    let waiting!: Promise<void>;
    let ended = false;
    const h = await bulk.startBatch(p.id, source(3, { 2: async () => { swap = await closedIndex(); waiting = asked(); reached.open(); } }), { duplicates: "skip" });
    void h.done.then(() => (ended = true));
    await reached.held;
    await Promise.race([waiting, h.done]);
    await new Promise((r) => setImmediate(r));
    expect(ended).toBe(false);
    swap.open();
    await swap.done;
    expect(await h.done).toMatchObject({ state: "finished", counts: { needsReview: 2, duplicates: 1, failed: 0 } });
  });

  it("a dry run counts through a rebuild as without one", async () => {
    const p = await project();
    await add(p, 1);
    await add(p, 3);
    const s = await bulk.dryRun(p.id, source(4, { 3: () => rebuildIndex(handle, ring, lib) }));
    expect(s).toMatchObject({ items: 4, likelyDuplicates: 2 });
  });

  it("an encrypted project whose rows are still being loaded again: the check waits for them and finds the source", async () => {
    const p = await project(true);
    const other = await project();
    const match = (await add(p, 1)).source.id;
    await add(p, 5);
    const read = vi.spyOn(repo, "getSourceRecordWithAssets"); // the loaded rows answer, not a second reading of every source
    const load = latch();
    const loading = latch();
    const rebuilt = rebuildIndex(handle, ring, lib, undefined, {
      reloadProject: async (...a) => {
        loading.open();
        await load.held;
        return indexUnlockedProject(...a);
      },
    });
    await loading.held;
    // Another project's import, not encrypted, is not held up by that load.
    expect(await (await bulk.startBatch(other.id, source(1))).done).toMatchObject({ state: "finished", counts: { needsReview: 1 } });
    const waiting = asked();
    const h = await bulk.startBatch(p.id, source(2), { duplicates: "skip" });
    await waiting;
    load.open();
    expect(await h.done).toMatchObject({ state: "finished", counts: { needsReview: 1, duplicates: 1, failed: 0 } });
    await rebuilt;
    expect(new Set(read.mock.calls.map(([, id]) => id))).toEqual(new Set([match])); // the match alone is confirmed
    expect(repo.listSourceIds(p.id)).toHaveLength(3);
  });

  it("an encrypted project: a check made the moment the swap ends, before the load has begun, waits too", async () => {
    const p = await project(true);
    const match = (await add(p, 1)).source.id;
    await add(p, 5);
    const read = vi.spyOn(repo, "getSourceRecordWithAssets");
    const go = latch();
    let h!: Awaited<ReturnType<BulkImport["startBatch"]>>;
    await rebuildIndex(handle, ring, lib, undefined, {
      afterSwap: async () => {
        const waiting = asked();
        h = await bulk.startBatch(p.id, source(1), { duplicates: "skip" });
        await waiting;
        go.open();
      },
    });
    await go.held;
    expect(await h.done).toMatchObject({ state: "finished", counts: { needsReview: 0, duplicates: 1, failed: 0 } });
    expect(new Set(read.mock.calls.map(([, id]) => id))).toEqual(new Set([match]));
  });

  it("a source written while the pass ran is found in the new index's first moment, by DOI, by file and by title", async () => {
    const p = await project();
    const pdf = join(tmp, "written.pdf");
    await writeFile(pdf, await buildPdf({ title: "Tide tables of the northern harbour", author: "Ana Souza", lines: ["One."] }));
    const person = { creators: [{ family: "Souza", given: "Ana", role: "author" }], issued: "2019" } as unknown as Partial<SourceDraft>;
    let r!: Awaited<Awaited<ReturnType<BulkImport["startBatch"]>>["done"]>;
    let titled = "";
    let passes = 0;
    await rebuildIndexIfNeeded(handle, ring, lib, {
      force: true,
      rebuild: {
        beforeRename: async () => {
          if (++passes > 1) return;
          await add(p, 1);
          await repo.createSource(p.id, draft(2, { identifiers: {} }), [{ path: pdf }] as never, { provenance: provenance() });
          titled = (await add(p, 3, { ...person, identifiers: {} })).source.id;
        },
        afterSwap: async () => {
          if (passes > 1) return;
          const adapter: ImportSourceAdapter = {
            kind: "csl-json",
            location: "synthetic",
            async *scan(): AsyncGenerator<ScanItem> {
              yield record(1);
              yield { key: "file", files: [{ path: pdf }] } as ScanItem;
              yield { key: "title", files: [], referenceMetadata: { type: "article-journal", title: { variants: [{ lang: "en", kind: "original", value: "Harbour record number 3" }] }, ...person } } as ScanItem;
            },
          };
          r = await (await bulk.startBatch(p.id, adapter, { duplicates: "skip" })).done;
        },
      },
    });
    expect(passes).toBeGreaterThan(1);
    expect(r).toMatchObject({ state: "finished", counts: { created: 0, duplicates: 2, needsReview: 1, failed: 0 } });
    expect((await projectReviewEntries(repo, p.id)).map((e) => e.duplicateOf?.sourceId)).toEqual([titled]);
  });

  for (const how of ["cancel", "suspend"] as const)
    it(`${how} while the check waits: its item is let go, and the resumed import loses nothing and brings nothing in twice`, async () => {
      const p = await project();
      const at = latch();
      let swap!: Awaited<ReturnType<typeof closedIndex>>;
      let waiting!: Promise<void>;
      const h = await bulk.startBatch(p.id, source(4, { 3: async () => { swap = await closedIndex(); waiting = asked(); at.open(); } }));
      await at.held;
      await Promise.race([waiting, h.done]);
      if (how === "cancel") h.cancel();
      else void h.suspend();
      // The batch's own end is stored through the index's writer, which waits for the swap as before: the item is let go first.
      swap.open();
      await swap.done;
      const r = await h.done;
      expect(r).toMatchObject({ state: how === "cancel" ? "cancelled" : "paused", counts: { failed: 0 } });
      expect(r.counts.needsReview).toBeLessThan(3);
      const again = await (await bulk.resumeBatch(p.id, h.batchId, source(4))).done;
      expect(again).toMatchObject({ state: "finished", counts: { needsReview: 4, failed: 0 } });
      expect(repo.listSourceIds(p.id)).toHaveLength(4);
    });

  for (const how of ["cancel", "suspend", "lock"] as const)
    it(`${how} while the check waits for an encrypted project's load: the import ends before the load does`, async () => {
      const p = await project(true);
      const load = latch();
      const loading = latch();
      const rebuilt = rebuildIndex(handle, ring, lib, undefined, { reloadProject: async (...a) => (loading.open(), await load.held, indexUnlockedProject(...a)) });
      await loading.held;
      const waiting = asked();
      const h = await bulk.startBatch(p.id, source(2));
      await waiting;
      if (how === "cancel") h.cancel();
      else if (how === "suspend") void h.suspend();
      else await repo.lockProject(p.id);
      const r = await h.done; // the load is still held
      expect(r).toMatchObject({ state: { cancel: "cancelled", suspend: "paused", lock: "failed" }[how], counts: { needsReview: 0, failed: 0 } });
      load.open();
      await rebuilt;
      if (how === "lock") await repo.unlockProject(p.id, "pw");
      expect(await (await bulk.resumeBatch(p.id, h.batchId, source(2))).done).toMatchObject({ state: "finished", counts: { needsReview: 2, failed: 0 } });
    });

  it("a swap that fails and leaves the index closed: the batch is left paused, resumable, with no item failed", async () => {
    const p = await project();
    const h = await bulk.startBatch(p.id, source(3, { 2: () => handle.close() }));
    expect(await h.done).toMatchObject({ state: "paused", counts: { failed: 0 } });
    handle.reopen();
    expect(await (await bulk.resumeBatch(p.id, h.batchId, source(3))).done).toMatchObject({ state: "finished", counts: { needsReview: 3, failed: 0 } });
    expect(repo.listSourceIds(p.id)).toHaveLength(3);
  });

  it("a stored Zotero file is still known after a rebuild, and while the index is closed", async () => {
    const p = await project();
    await mkdir(join(tmp, "z"));
    const pdf = join(tmp, "z", "f.pdf");
    await writeFile(pdf, await buildPdf({ title: "Stored once", author: "Ana Souza", lines: ["One."] }));
    const { createHash } = await import("node:crypto");
    const { readFile } = await import("node:fs/promises");
    const sha256 = createHash("sha256").update(await readFile(pdf)).digest("hex");
    const known: unknown[] = [];
    const zotero = (second: boolean): ImportSourceAdapter => ({
      kind: "zotero-web",
      location: "users/42",
      incremental: true,
      async *scan(_signal, ctx): AsyncGenerator<ScanItem> {
        if (second) {
          const ask = async () => known.push(await ctx!.fileKnown!("users/42/ITEM0001", "ATT00001", 1));
          await ask();
          await rebuildIndex(handle, ring, lib);
          await ask();
          const swap = await closedIndex();
          const answer = ask();
          swap.open();
          await Promise.all([answer, swap.done]);
          return;
        }
        yield { ...record(1), files: [{ path: pdf }], version: { id: "users/42/ITEM0001", version: "1", parts: { ATT00001: { v: 1, sha256 } } } } as unknown as ScanItem;
      },
    });
    expect(await (await bulk.startBatch(p.id, zotero(false))).done).toMatchObject({ state: "finished", counts: { failed: 0 } });
    expect((await (await bulk.startBatch(p.id, zotero(true))).done).state).toBe("finished");
    expect(known).toEqual([{ sha256 }, { sha256 }, { sha256 }]);
  });
});

const person = { creators: [{ family: "Souza", given: "Ana", role: "author" }], issued: "2019" } as unknown as Partial<SourceDraft>;
/** Record n by its title, first creator and year only. */
const titled = (n: number): ScanItem =>
  ({ key: `titled-${n}`, files: [], referenceMetadata: { type: "article-journal", title: { variants: [{ lang: "en", kind: "original", value: `Harbour record number ${n}` }] }, ...person } }) as unknown as ScanItem;
/** An import of these items; a function among them runs before the next item is given. */
const steps = (...all: Array<ScanItem | (() => unknown)>): ImportSourceAdapter => ({
  kind: "csl-json",
  location: "synthetic",
  async *scan(): AsyncGenerator<ScanItem> {
    for (const s of all) {
      if (typeof s === "function") await s();
      else yield s;
    }
  },
});
const skipping = async (p: Project, ...all: Parameters<typeof steps>) => (await bulk.startBatch(p.id, steps(...all), { duplicates: "skip" })).done;
async function pdfFile(): Promise<string> {
  const pdf = join(tmp, "tides.pdf");
  await writeFile(pdf, await buildPdf({ title: "Tide tables of the northern harbour", author: "Ana Souza", lines: ["One."] }));
  return pdf;
}
/** An item with its own copy of the file (a batch takes one path once). */
async function fileItem(key: string, path: string): Promise<ScanItem> {
  const own = join(tmp, `${key}.pdf`);
  await copyFile(path, own);
  return { key, files: [{ path: own }] } as ScanItem;
}
const withFile = (p: Project, path: string) => repo.createSource(p.id, draft(9, { identifiers: {} }), [{ path }] as never, { provenance: provenance() });
const destroyFiles = async (p: Project, id: string) => {
  const sf = await repo.getSource(p.id, id);
  await destroyRaw(repo, p.id, sf.assets.filter((a) => a.role === "original").map((a) => a.id), "tester");
};
/** One rebuild pass whose index lacks what `write` writes; an encrypted project's rows are not loaded again. */
const passWith = (write: () => Promise<unknown>) =>
  rebuildIndex(handle, ring, lib, undefined, { beforeRename: async () => void (await write()), reloadProject: async () => ({ indexed: 0, errors: [] }) });

describe("FR-973: a running import when the index is swapped for one that lacks a source written during the pass", () => {
  // The first item given again stores the queue before the swap: the check of the last item is then the only one made.
  it("finds it by DOI, from its record alone", async () => {
    const p = await project();
    const full = vi.spyOn(repo, "getSource");
    const r = await skipping(p, record(1), { ...record(1), key: "again" }, () => passWith(() => add(p, 2)), record(2));
    expect(r).toMatchObject({ state: "finished", counts: { needsReview: 1, duplicates: 2, failed: 0 } });
    expect(full).not.toHaveBeenCalled();
    expect(repo.listSourceIds(p.id)).toHaveLength(2);
  });

  it("finds it by title", async () => {
    const p = await project();
    let id = "";
    const r = await skipping(p, titled(1), () => passWith(async () => (id = (await add(p, 2, { ...person, identifiers: {} })).source.id)), titled(2));
    expect(r).toMatchObject({ state: "finished", counts: { needsReview: 2, failed: 0 } });
    expect((await projectReviewEntries(repo, p.id)).map((e) => e.duplicateOf?.sourceId).filter(Boolean)).toEqual([id]);
  });
});

for (const encrypted of [false, true])
  describe(`FR-973: a destroyed file is not "already here" (${encrypted ? "encrypted" : "plain"} project)`, () => {
    it("the index lacks the source: its record is read by the index's rule", async () => {
      const p = await project(encrypted);
      const pdf = await pdfFile();
      await destroyFiles(p, (await withFile(p, pdf)).source.id);
      handle.close();
      await rm(join(lib.root, "library.sqlite"));
      handle.reopen();
      expect(await skipping(p, await fileItem("again", pdf))).toMatchObject({ state: "finished", counts: { needsReview: 1, duplicates: 0, failed: 0 } });
    });

    it("the file is destroyed after the running import read the source", async () => {
      const p = await project(encrypted);
      const pdf = await pdfFile();
      let id = "";
      const r = await skipping(
        p,
        record(1),
        () => passWith(async () => (id = (await withFile(p, pdf)).source.id)),
        await fileItem("before", pdf),
        () => destroyFiles(p, id),
        await fileItem("after", pdf),
      );
      expect(r).toMatchObject({ state: "finished", counts: { needsReview: 2, duplicates: 1, failed: 0 } });
    });

    it("the file of a source the batch itself created is destroyed", async () => {
      const p = await project(encrypted);
      const pdf = await pdfFile();
      const r = await skipping(p, await fileItem("first", pdf), await fileItem("same", pdf), () => destroyFiles(p, repo.listSourceIds(p.id)[0]!), await fileItem("after", pdf));
      expect(r).toMatchObject({ state: "finished", counts: { needsReview: 2, duplicates: 1, failed: 0 } });
    });

    it("the destruction commits while the index is closed", async () => {
      const p = await project(encrypted);
      const pdf = await pdfFile();
      const id = (await withFile(p, pdf)).source.id;
      let ended!: Promise<unknown>;
      const r = await skipping(
        p,
        record(1),
        async () => {
          const swap = await closedIndex();
          ended = Promise.all([swap.done, destroyFiles(p, id)]);
          await vi.waitFor(async () => expect((await repo.getSourceRecordWithAssets(p.id, id)).assets.find((a) => a.role === "original")?.status).toBe("destroyed"));
          void asked().then(swap.open);
        },
        await fileItem("after", pdf),
      );
      expect(r).toMatchObject({ state: "finished", counts: { needsReview: 2, duplicates: 0, failed: 0 } });
      await ended;
    });

    it("the destruction has committed and its re-index has not begun", async () => {
      const p = await project(encrypted);
      const pdf = await pdfFile();
      const id = (await withFile(p, pdf)).source.id;
      let ended!: Promise<unknown>;
      const r = await skipping(
        p,
        record(1),
        { ...record(1), key: "again" }, // stores the queue
        async () => {
          const write = latch();
          const committed = latch();
          const index = sink.indexSource.bind(sink);
          vi.spyOn(sink, "indexSource").mockImplementationOnce(async (...a) => (committed.open(), await write.held, index(...a)));
          ended = destroyFiles(p, id);
          await committed.held;
          void asked().then(write.open);
        },
        await fileItem("after", pdf),
      );
      expect(r).toMatchObject({ state: "finished", counts: { needsReview: 2, duplicates: 1, failed: 0 } });
      await ended;
    });
  });

describe("FR-973: keys that change while an import runs", () => {
  for (const encrypted of [false, true])
    it(`a DOI changed while the index is closed is found by the new one (${encrypted ? "encrypted" : "plain"} project)`, async () => {
      const p = await project(encrypted);
      const id = (await add(p, 2)).source.id;
      let ended!: Promise<unknown>;
      const r = await skipping(
        p,
        record(1),
        { ...record(1), key: "again" },
        async () => {
          const swap = await closedIndex();
          const write = vi.spyOn(sink, "indexSource");
          ended = Promise.all([swap.done, repo.updateSource(p.id, id, { identifiers: { doi: doi(3) } })]);
          await vi.waitFor(() => expect(write).toHaveBeenCalled());
          void asked().then(swap.open);
        },
        record(3),
      );
      expect(r).toMatchObject({ state: "finished", counts: { needsReview: 1, duplicates: 2, failed: 0 } });
      await ended;
      expect(repo.listSourceIds(p.id)).toHaveLength(2);
    });

  it("a DOI changed while the index is closed by a swap that then fails is found by the new one", async () => {
    const p = await project();
    const id = (await add(p, 2)).source.id;
    let ended!: Promise<unknown>;
    rebuildSeams.renameFails = () => true;
    try {
      const r = await skipping(
        p,
        record(1),
        async () => {
          const swap = await closedIndex();
          const write = vi.spyOn(sink, "indexSource");
          ended = Promise.all([expect(swap.done).rejects.toThrow("simulated rename failure"), repo.updateSource(p.id, id, { identifiers: { doi: doi(3) } })]);
          await vi.waitFor(() => expect(write).toHaveBeenCalled());
          void asked().then(swap.open);
        },
        record(3),
      );
      expect(r).toMatchObject({ state: "finished", counts: { needsReview: 1, duplicates: 1, failed: 0 } });
      await ended;
    } finally {
      delete rebuildSeams.renameFails;
    }
  });

  it("a DOI changed during a pass whose first reopen fails is found by the new one", async () => {
    const p = await project();
    const id = (await add(p, 2)).source.id;
    vi.spyOn(handle, "reopen").mockImplementationOnce(() => {
      throw new Error("reopen refused");
    });
    await expect(passWith(() => repo.updateSource(p.id, id, { identifiers: { doi: doi(3) } }))).rejects.toThrow("reopen refused");
    expect(handle.isOpen).toBe(true);
    expect(await skipping(p, record(3))).toMatchObject({ state: "finished", counts: { needsReview: 0, duplicates: 1, failed: 0 } });
  });

  it("a DOI corrected since the titles were read never decides a merge, also beside another exact match", async () => {
    const p = await project();
    const isbn = "9780306406157";
    const corrected = (await add(p, 5, person)).source.id;
    const right = (await add(p, 6, { identifiers: { isbn: [isbn] } })).source.id;
    const item = { ...titled(5), referenceMetadata: { ...titled(5).referenceMetadata, identifiers: { doi: doi(5), isbn: [isbn] } } } as ScanItem;
    const adapter = steps(titled(1), () => repo.updateSource(p.id, corrected, { identifiers: { doi: doi(77) } }), item);
    expect(await (await bulk.startBatch(p.id, adapter, { duplicates: "merge" })).done).toMatchObject({ state: "finished", counts: { merged: 1, failed: 0 } });
    expect((await repo.getSourceRecord(p.id, corrected)).identifiers).toEqual({ doi: doi(77) });
    expect((await repo.getSourceRecord(p.id, right)).identifiers).toMatchObject({ doi: doi(5), isbn: [isbn] });
  });

  for (const encrypted of [false, true])
    it(`an ISBN stored with other white space is confirmed by the index's own rule (${encrypted ? "encrypted" : "plain"} project)`, async () => {
      const p = await project(encrypted);
      const isbn = (value: string) => ({ identifiers: { isbn: [value] } });
      await add(p, 1, isbn("978\u00a00\u00a0306\u00a040615\u00a07"));
      const item = { ...record(1), referenceMetadata: { ...record(1).referenceMetadata, ...isbn("9780306406157") } } as ScanItem;
      expect(await skipping(p, item)).toMatchObject({ state: "finished", counts: { needsReview: 0, duplicates: 1, failed: 0 } });
      expect(repo.listSourceIds(p.id)).toHaveLength(1);
    });

  it("many items with one ISBN, creator and year: each reads a few records, not every earlier one", async () => {
    const p = await project();
    const n = 30;
    const words = ["Harbour", "Lantern", "Quarry", "Meadow", "Turbine", "Saffron"];
    const chapter = (i: number) => {
      const value = `${words[i % 6]} ${words[(i * 5 + 1) % 6]} chapter ${"abcdefghijklmnopqrstuvwxyzABCD"[i]!.repeat(12)}`;
      return { key: `chapter-${i}`, files: [], referenceMetadata: { type: "chapter", title: { variants: [{ lang: "en", kind: "original", value }] }, ...person, identifiers: { isbn: ["9780306406157"] } } } as unknown as ScanItem;
    };
    const read = vi.spyOn(repo, "getSourceRecordWithAssets");
    const r = await (await bulk.startBatch(p.id, steps(...Array.from({ length: n }, (_, i) => chapter(i))), { duplicates: "keep-both" })).done;
    expect(r).toMatchObject({ state: "finished", counts: { duplicates: 0, failed: 0 } });
    expect(repo.listSourceIds(p.id)).toHaveLength(n);
    expect(read.mock.calls.length).toBeLessThanOrEqual(5 * n);
  });

  it("a key is settled only by an entry that is kept whole: a stale DOI behind one with a stale ISBN decides nothing", async () => {
    const p = await project();
    const isbns = ["9780306406157", "9781861972712"];
    const both = { ...person, identifiers: { doi: doi(1), isbn: [isbns[0]!] } };
    const first = (await add(p, 1, both)).source.id;
    const second = (await add(p, 1, both)).source.id;
    const third = (await add(p, 1, { ...person, identifiers: { doi: doi(1) } })).source.id;
    const dedupe = new BatchDedupe(
      handle,
      { id: p.id, encrypted: false, has: (s) => repo.listSourceIds(p.id).includes(s), ids: () => repo.listSourceIds(p.id), read: (s) => repo.getSourceRecordWithAssets(p.id, s) },
      (wait) => wait,
    );
    const key = { sha256s: [], doi: doi(1), isbns: [isbns[0]!], title: "Harbour record number 1", firstCreatorFamily: "Souza", year: "2019" };
    await dedupe.candidates(key); // the titles are read
    await repo.updateSource(p.id, first, { identifiers: { doi: doi(1), isbn: [isbns[1]!] } });
    await repo.updateSource(p.id, second, { identifiers: { doi: doi(8), isbn: [isbns[0]!] } });
    await repo.updateSource(p.id, third, { identifiers: { doi: doi(9) } });
    dedupe.addPending("pending:1", key); // another queued item with these keys, which a check before storing leaves out
    const stored = (await dedupe.candidates(key)).filter((e) => e.sourceId !== "pending:1");
    expect(findDuplicate(key, stored)).toMatchObject({ sourceId: first, reason: "fuzzy" });
  });

  it("a source added with other white space in its ISBN is matched by it, not a later one whose ISBN is stale", async () => {
    const p = await project();
    const clean = "9780306406157";
    const dedupe = new BatchDedupe(
      handle,
      { id: p.id, encrypted: false, has: (s) => repo.listSourceIds(p.id).includes(s), ids: () => repo.listSourceIds(p.id), read: (s) => repo.getSourceRecordWithAssets(p.id, s) },
      (wait) => wait,
    );
    const key = { sha256s: [], isbns: [clean], title: "Harbour record number 1", firstCreatorFamily: "Souza", year: "2019" };
    await dedupe.candidates(key); // the titles are read
    const right = await add(p, 1, { ...person, identifiers: { isbn: ["978\u00a00\u00a0306\u00a040615\u00a07"] } });
    const stale = await add(p, 1, { ...person, identifiers: { isbn: [clean] } });
    for (const { source: s } of [right, stale]) dedupe.add(await repo.getSourceRecordWithAssets(p.id, s.id));
    await repo.updateSource(p.id, stale.source.id, { identifiers: { isbn: ["9781861972712"] } });
    dedupe.addPending("pending:1", key); // another queued item, which a check before storing leaves out
    const stored = (await dedupe.candidates(key)).filter((e) => e.sourceId !== "pending:1");
    expect(findDuplicate(key, stored)).toMatchObject({ sourceId: right.source.id, reason: "same-isbn" });
  });

  it("a source the batch created whose record cannot be read keeps its keys: the same item is not brought in again", async () => {
    const p = await project();
    const unreadable = () => {
      const [id] = repo.listSourceIds(p.id);
      const read = repo.getSourceRecordWithAssets.bind(repo);
      vi.spyOn(repo, "getSourceRecordWithAssets").mockImplementation((project, s) => (s === id ? Promise.reject(new Error("unreadable")) : read(project, s)));
    };
    const r = await skipping(p, record(1), { ...record(1), key: "stored" }, unreadable, { ...record(1), key: "again" });
    expect(r).toMatchObject({ state: "finished", counts: { needsReview: 1, duplicates: 2, failed: 0 } });
    expect(repo.listSourceIds(p.id)).toHaveLength(1);
  });

  it("the DOI of a source the batch created is corrected: its old DOI no longer matches", async () => {
    const p = await project();
    const item = (key: string) => ({ ...titled(1), key, referenceMetadata: { ...titled(1).referenceMetadata, identifiers: { doi: doi(1) } } }) as ScanItem;
    const r = await skipping(p, item("first"), item("same"), () => repo.updateSource(p.id, repo.listSourceIds(p.id)[0]!, { identifiers: { doi: doi(7) } }), item("after"));
    expect(r).toMatchObject({ state: "finished", counts: { needsReview: 2, duplicates: 1, failed: 0 } });
  });

  for (const running of [true, false])
    it(`an indexed source's DOI is changed during the pass: ${running ? "a running import" : "an import started after the swap"} goes by the new one`, async () => {
      const p = await project();
      const id = (await add(p, 2)).source.id;
      const pass = () => passWith(() => repo.updateSource(p.id, id, { identifiers: { doi: doi(3) } }));
      if (!running) await pass();
      const r = await skipping(p, record(1), ...(running ? [pass] : []), record(3), record(2));
      expect(r).toMatchObject({ state: "finished", counts: { needsReview: 2, duplicates: 1, failed: 0 } });
      const dois = await Promise.all(repo.listSourceIds(p.id).map(async (s) => (await repo.getSourceRecord(p.id, s)).identifiers.doi));
      expect(dois.sort()).toEqual([doi(1), doi(2), doi(3)]);
    });

  for (const running of [true, false])
    it(`an indexed source's title is changed during the pass: ${running ? "a running import" : "an import started after the swap"} finds it by the new one`, async () => {
      const p = await project();
      const id = (await add(p, 8, { ...person, identifiers: {} })).source.id;
      const pass = () => passWith(() => repo.updateSource(p.id, id, { title: { variants: [{ lang: "en", kind: "original", value: "Tide tables of the northern coast" }] } }));
      if (!running) await pass();
      const item = { ...titled(3), referenceMetadata: { ...titled(3).referenceMetadata, title: { variants: [{ lang: "en", kind: "original", value: "Tide tables of the northern coast" }] } } } as ScanItem;
      const r = await skipping(p, ...(running ? [titled(1), pass] : []), item);
      expect(r).toMatchObject({ state: "finished", counts: { failed: 0 } });
      expect((await projectReviewEntries(repo, p.id)).at(-1)?.duplicateOf?.sourceId).toBe(id);
    });

  it("a queued item that is not stored leaves the keys of a source known only from its files", async () => {
    const p = await project();
    let id = "";
    await passWith(async () => (id = (await add(p, 1)).source.id));
    const dedupe = new BatchDedupe(
      handle,
      { id: p.id, encrypted: false, has: (s) => repo.listSourceIds(p.id).includes(s), ids: () => repo.listSourceIds(p.id), read: (s) => repo.getSourceRecordWithAssets(p.id, s) },
      (wait) => wait,
    );
    const key = { sha256s: [], doi: doi(1) };
    const found = async () => (await dedupe.candidates(key)).map((e) => e.sourceId);
    expect(await found()).toEqual([id]);
    dedupe.addPending("pending:1", key);
    expect(await found()).toEqual(["pending:1"]);
    dedupe.dropPending(["pending:1"]);
    expect(await found()).toEqual([id]);
  });
});
