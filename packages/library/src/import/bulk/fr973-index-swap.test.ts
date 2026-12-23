/**
 * FR-973 (CI run #619): an index rebuild closes the index's connection and opens another under a running import. Every
 * duplicate check asks the connection the index has then, waits while the index is closed, and finds what the project
 * holds although the new index does not hold it yet. Each moment is placed by a seam of the rebuild or by the import's
 * own source, never by time.
 */
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MockAgent } from "undici";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, SourceDraft } from "@ao/core";
import { buildPdf } from "../../../../../tests/fixtures/generate.mjs";
import { KeyRing } from "../../crypto/keys.js";
import type { Deps } from "../../deps.js";
import { shutdownExtractors } from "../../extract/index.js";
import { IndexHandle } from "../../index/db.js";
import { rebuildIndex, rebuildIndexIfNeeded, type RebuildOptions } from "../../index/rebuild.js";
import { createIndexSink, indexUnlockedProject } from "../../index/sink.js";
import { createLibrary, type Library } from "../../library.js";
import { HttpClient } from "../../lookup/index.js";
import { projectReviewEntries, type Repo } from "../../repo/repo.js";
import { openTestRepo } from "../../repo/testing.js";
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
  repo = await openTestRepo(lib, ring, { scryptN: 2 ** 10, actor: "tester", index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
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
    await add(p, 1);
    const read = vi.spyOn(repo, "getSource"); // the loaded rows answer, not a second reading of every source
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
    expect(read).not.toHaveBeenCalled();
    expect(repo.listSourceIds(p.id)).toHaveLength(2);
  });

  it("an encrypted project: a check made the moment the swap ends, before the load has begun, waits too", async () => {
    const p = await project(true);
    await add(p, 1);
    const read = vi.spyOn(repo, "getSource");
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
    expect(read).not.toHaveBeenCalled();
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
