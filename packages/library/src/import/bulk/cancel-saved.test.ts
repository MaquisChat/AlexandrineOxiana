/**
 * R716 (I1): a batch paused or interrupted on disk with no run in memory (after a lock and unlock of its project, after a
 * close and reopen of the library) is cancelled from its saved record: one governed, audited change (the batch's own
 * record save, then its report and the `import.batch` audit event, as a run's end writes them), ending in the state a
 * running batch's cancel leaves. A batch in any other state, one running in this process, an unknown one and a locked
 * project's are refused, and nothing is written.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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
import { BOOKKEEPING, findBatch, writeBatchRecord } from "./batch.js";
import { BatchRefusedError, createBulkImport, folderAdapter, type BulkImport } from "./index.js";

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
  tmp = await mkdtemp(join(tmpdir(), "ao-bulk-cancel-saved-"));
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  handle = new IndexHandle(lib.root);
  repo = await openTestRepo(lib, ring, { scryptN: 2 ** 10, actor: "tester", index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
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

describe("cancelSavedBatch (R716 I1)", () => {
  it("cancels a paused batch with no run from its record: one governed save of the record, its report, the audit event", async () => {
    const { project: p } = await repo.createProject({ name: "Study", governanceYaml: GOV, encryption: { enabled: false } });
    const batchId = await pausedOnDisk(p.id);
    const before = (await findBatch(repo, p.id, batchId))!;
    expect(before.counts.created + before.counts.needsReview).toBe(1);
    const auditBefore = (await auditOf(p.id)).length;

    const changes: Array<{ req: unknown; op: unknown }> = [];
    const orig = repo.mutate.bind(repo);
    (repo as { mutate: unknown }).mutate = (...a: Parameters<Repo["mutate"]>) => {
      changes.push({ req: a[1], op: a[3]?.op });
      return orig(...a);
    };
    onTestFinished(() => void delete (repo as { mutate?: unknown }).mutate);
    const r = await bulk.cancelSavedBatch(p.id, batchId);
    delete (repo as { mutate?: unknown }).mutate;

    expect(r).toEqual({ batchId, state: "cancelled", counts: expect.objectContaining({ failed: 0 }) });
    expect(r.counts.created + r.counts.needsReview).toBe(1);
    // Governed: through the library's governed change (the batch's bookkeeping request), the record first, then the report.
    expect(changes).toEqual([
      { req: BOOKKEEPING, op: "import.batch.save" },
      { req: BOOKKEEPING, op: "import.report" },
    ]);
    const after = (await findBatch(repo, p.id, batchId))!;
    expect(after.state).toBe("cancelled");
    expect(typeof after.finishedAt).toBe("string");
    expect(after.counts).toEqual(before.counts);
    expect((await bulk.listBatches(p.id)).find((b) => b.batchId === batchId)?.state).toBe("cancelled");
    expect((await bulk.batchReport(p.id, batchId)).state).toBe("cancelled");
    // Audited: the batch's end, as a run's end records it (counts only).
    const events = await auditOf(p.id);
    expect(events.length).toBeGreaterThan(auditBefore);
    expect(events.find((e) => e.action === "import.batch")?.details).toMatchObject({ batchId, state: "cancelled" });
    // Nothing more was imported.
    expect(repo.listSourceIds(p.id)).toHaveLength(1);
  }, 60_000);

  it("cancels an interrupted batch (running on disk, no run in this process) the same way", async () => {
    const { project: p } = await repo.createProject({ name: "Study", governanceYaml: GOV, encryption: { enabled: false } });
    const batchId = await pausedOnDisk(p.id);
    // As a crash leaves it: the record still says "running".
    const rec = (await findBatch(repo, p.id, batchId))!;
    rec.state = "running";
    await repo.mutate(p.id, BOOKKEEPING, (tx) => writeBatchRecord(tx, repo.getProject(p.id).folder, rec), { op: "test.crash" });
    expect((await bulk.listBatches(p.id)).find((b) => b.batchId === batchId)?.state).toBe("interrupted");
    expect((await bulk.cancelSavedBatch(p.id, batchId)).state).toBe("cancelled");
    expect((await findBatch(repo, p.id, batchId))!.state).toBe("cancelled");
  }, 60_000);

  it("refuses a batch in any other state, an unknown batch, one running in this process and a locked project's; nothing is written", async () => {
    const { project: p } = await repo.createProject({ name: "Study", governanceYaml: GOV, encryption: { enabled: false } });
    const folder = await threePdfs();
    const refusal = async (batchId: string) => {
      const audit = (await auditOf(p.id)).length;
      const rec = await findBatch(repo, p.id, batchId);
      const err = await bulk.cancelSavedBatch(p.id, batchId).then(() => undefined, (e: unknown) => e);
      expect(await findBatch(repo, p.id, batchId)).toEqual(rec);
      expect((await auditOf(p.id)).length).toBe(audit);
      return err as BatchRefusedError;
    };

    // Finished.
    const done = await bulk.startBatch(p.id, folderAdapter(folder));
    expect((await done.done).state).toBe("finished");
    expect(await refusal(done.batchId)).toMatchObject({ name: "BatchRefusedError", kind: "finished", reason: "This import has already finished." });
    // Undone.
    await bulk.undoBatch(p.id, done.batchId);
    expect(await refusal(done.batchId)).toMatchObject({ name: "BatchRefusedError", kind: "finished", reason: "This import has already finished." });
    // Already cancelled (by its own run): not running, in the route's own sentence (a state conflict, 409).
    const c = await bulk.startBatch(p.id, folderAdapter(folder));
    c.cancel();
    expect((await c.done).state).toBe("cancelled");
    expect(await refusal(c.batchId)).toMatchObject({ name: "BatchRefusedError", kind: "running", reason: "This import is not running." });
    // Running in this process: its own run is the one to cancel.
    const running = await bulk.startBatch(p.id, folderAdapter(folder));
    running.pause();
    const err = await bulk.cancelSavedBatch(p.id, running.batchId).then(() => undefined, (e: unknown) => e);
    expect(err).toMatchObject({ name: "BatchRefusedError", kind: "running", reason: "This import is already running." });
    running.cancel();
    expect((await running.done).state).toBe("cancelled");
    // Unknown.
    await expect(bulk.cancelSavedBatch(p.id, "no-such-batch")).rejects.toMatchObject({ name: "NotFoundError" });
  }, 60_000);

  it("refuses a locked project's batch with the locked refusal, and writes nothing into it; unlocked again, it cancels", async () => {
    const { project: p } = await repo.createProject({ name: "Sealed", governanceYaml: GOV, encryption: { enabled: true, passphrase: PASS } });
    const batchId = await pausedOnDisk(p.id);
    await repo.lockProject(p.id);
    await expect(bulk.cancelSavedBatch(p.id, batchId)).rejects.toMatchObject({ name: "BatchRefusedError", kind: "locked", reason: "The project is locked. Unlock it, then try again." });
    await repo.unlockProject(p.id, PASS);
    expect((await findBatch(repo, p.id, batchId))!.state).toBe("paused");
    expect((await bulk.cancelSavedBatch(p.id, batchId)).state).toBe("cancelled");
    expect((await findBatch(repo, p.id, batchId))!.state).toBe("cancelled");
  }, 60_000);
});
