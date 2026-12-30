/**
 * FR-1299: the start and the end of a bulk import's batch are read from the repository's clock, as the governed change
 * that saves the record, its audit entries and each stored source's capture instant already are. In the app the two
 * clocks are the same one; only a repository opened with a set clock (a test) could see a record that said the real time.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MockAgent } from "undici";
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { buildPdf } from "../../../../../tests/fixtures/generate.mjs";
import { KeyRing } from "../../crypto/keys.js";
import type { Deps } from "../../deps.js";
import { shutdownExtractors } from "../../extract/index.js";
import { IndexHandle } from "../../index/db.js";
import { createIndexSink } from "../../index/sink.js";
import { createLibrary, type Library } from "../../library.js";
import { HttpClient } from "../../lookup/index.js";
import type { Repo } from "../../repo/repo.js";
import { openTestRepo } from "../../repo/testing.js";
import { findBatch } from "./batch.js";
import { createBulkImport, folderAdapter, type BulkImport } from "./index.js";

/** No lookups: nothing is asked of the network. */
const GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
captureMethods: [manual_upload]
processing:
  metadata_lookup: []
`;
const PASS = "correct horse battery staple";

let tmp: string;
let lib: Library;
let ring: KeyRing;
let repo: Repo;
let handle: IndexHandle;
let agent: MockAgent;
let bulk: BulkImport;

/** Far from today, with milliseconds that are not zero: the real time cannot pass for either by chance. */
const T1 = "2031-03-04T05:06:07.890Z";
const T2 = "2031-03-05T09:10:11.123Z";
/** The repository's clock, which the test owns. It only moves forward. */
let now: string;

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
  tmp = await mkdtemp(join(tmpdir(), "ao-bulk-batch-clock-"));
  now = T1;
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  handle = new IndexHandle(lib.root);
  repo = await openTestRepo(lib, ring, { scryptN: 2 ** 10, actor: "tester", clock: () => new Date(now), index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
  agent = new MockAgent();
  agent.disableNetConnect();
  bulk = createBulkImport({ repo, http: new HttpClient({ libraryRoot: lib.root, dispatcher: agent }), index: handle });
});
afterEach(async () => {
  await agent.close();
  handle.close();
  await lib.close();
  ring.clear();
  await rm(tmp, { recursive: true, force: true });
});
afterAll(async () => {
  await shutdownExtractors();
});

async function threePdfs(): Promise<string> {
  const dir = join(tmp, "Papers");
  await mkdir(dir, { recursive: true });
  for (const [name, title] of [
    ["alpha.pdf", "Harbour ledgers of the northern coast"],
    ["beta.pdf", "Salt works and their keepers"],
    ["gamma.pdf", "Nets, boats and the tide-line"],
  ] as const) {
    await writeFile(join(dir, name), await buildPdf({ title, author: "Ana Souza", lines: [`${title}.`] }));
  }
  return dir;
}

/** A batch paused after its first item, its run then let go (as a lock or a close lets it go): paused on disk, no run. */
async function pausedOnDisk(pid: string): Promise<string> {
  const h = await bulk.startBatch(pid, folderAdapter(await threePdfs()));
  h.pause();
  // The run checks for a pause after each item: it saves "paused" after its first and waits; a suspend lets it go.
  const listed = async () => (await bulk.listBatches(pid)).find((b) => b.batchId === h.batchId);
  const saved = new Promise<void>((resolve) => {
    const orig = repo.mutate.bind(repo);
    const own = Object.hasOwn(repo, "mutate");
    const restore = () => {
      if (own) (repo as { mutate: unknown }).mutate = orig;
      else delete (repo as { mutate?: unknown }).mutate;
    };
    onTestFinished(restore);
    (repo as { mutate: unknown }).mutate = (...a: Parameters<Repo["mutate"]>) => {
      const p = orig(...a);
      if (a[3]?.op === "import.batch.save") void p.then(async () => {
        if ((await findBatch(repo, pid, h.batchId))?.state === "paused") {
          restore();
          resolve();
        }
      }, () => {});
      return p;
    };
  });
  await saved;
  expect((await h.suspend()).state).toBe("paused");
  expect((await listed())?.state).toBe("paused");
  return h.batchId;
}

const auditOf = async (pid: string) => (await repo.readAudit(pid, { limit: 1000 })).events;
const project = async () => (await repo.createProject({ name: "Study", governanceYaml: GOV, encryption: { enabled: false } })).project;

describe("FR-1299: a batch's start and end come from the repository's clock", () => {
  it("a whole run: the record's start and end are the set instant", async () => {
    const p = await project();
    const h = await bulk.startBatch(p.id, folderAdapter(await threePdfs()));
    expect((await h.done).state).toBe("finished");
    const rec = (await findBatch(repo, p.id, h.batchId))!;
    expect(rec.startedAt).toBe(T1);
    expect(rec.finishedAt).toBe(T1);
  });

  it("the list, the report and the stored report carry the same two strings, milliseconds kept", async () => {
    const p = await project();
    const h = await bulk.startBatch(p.id, folderAdapter(await threePdfs()));
    await h.done;
    const listed = (await bulk.listBatches(p.id)).find((b) => b.batchId === h.batchId)!;
    expect([listed.startedAt, listed.finishedAt]).toEqual([T1, T1]);
    const report = await bulk.batchReport(p.id, h.batchId);
    expect([report.startedAt, report.finishedAt]).toEqual([T1, T1]);
    const md = await readFile(join(lib.root, p.folder, "imports", "batch-0001", "report.md"), "utf8");
    expect(md).toContain(`Started ${T1}, finished ${T1}.`);
  });

  it("a resumed batch keeps its start and takes its end when it ends", async () => {
    const p = await project();
    const batchId = await pausedOnDisk(p.id);
    const paused = (await findBatch(repo, p.id, batchId))!;
    expect(paused.startedAt).toBe(T1);
    expect(paused.finishedAt).toBeUndefined();
    now = T2;
    const h = await bulk.resumeBatch(p.id, batchId);
    expect((await h.done).state).toBe("finished");
    const rec = (await findBatch(repo, p.id, batchId))!;
    expect(rec.startedAt).toBe(T1);
    expect(rec.finishedAt).toBe(T2);
  });

  it("one run: the end is read when the run ends, not when it is made", async () => {
    const p = await project();
    const h = await bulk.startBatch(p.id, folderAdapter(await threePdfs()));
    // The run exists and its record is saved; the clock moves on while it works.
    now = T2;
    expect((await h.done).state).toBe("finished");
    const rec = (await findBatch(repo, p.id, h.batchId))!;
    expect(rec.startedAt).toBe(T1);
    expect(rec.finishedAt).toBe(T2);
  });

  it("a saved batch cancelled from its record takes its end from the repository's clock", async () => {
    const p = await project();
    const batchId = await pausedOnDisk(p.id);
    now = T2;
    expect((await bulk.cancelSavedBatch(p.id, batchId)).state).toBe("cancelled");
    const rec = (await findBatch(repo, p.id, batchId))!;
    expect(rec.startedAt).toBe(T1);
    expect(rec.finishedAt).toBe(T2);
  });

  // A guard, not a repair: the audit entries were always the repository's clock. With the record they make one clock.
  it("the batch's audit entries carry the same instant as its record", async () => {
    const p = await project();
    const h = await bulk.startBatch(p.id, folderAdapter(await threePdfs()));
    await h.done;
    const rec = (await findBatch(repo, p.id, h.batchId))!;
    const imports = (await auditOf(p.id)).filter((e) => e.action.startsWith("import."));
    expect(imports.map((e) => e.action)).toContain("import.batch");
    expect(new Set(imports.map((e) => e.at))).toEqual(new Set([rec.startedAt]));
    expect(rec.startedAt).toBe(T1);
  });
});
