/**
 * Task 51 (R31): worker job records live in each project's job journal; the `jobs` table of
 * library.sqlite is a cache that a rebuild fills from the journals.
 */
import Database from "better-sqlite3";
import { readdirSync } from "node:fs";
import { appendFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KeyRing } from "./crypto/keys.js";
import type { Deps } from "./deps.js";
import { INDEX_FILE, IndexHandle, createIndexSink, getMeta, rebuildIndex, setMeta } from "./index/index.js";
import {
  JOBS_FILE, LIST_KINDS, MAX_FAILED_KEPT, MAX_SUCCEEDED_KEPT, SUCCEEDED_MAX_AGE_DAYS, appendJobRecords, assertNoSecrets, claimJobRecord, compactJobJournal,
  isListKind, isPending, journalPath, parseJobJournal, readJobJournal, refreshJobRows, syncJobRows, updateJobRecords, upgradeLegacyJobs, upsertJobRow, type JobRecord,
} from "./job-journal.js";
import { createLibrary, openLibrary, type Library } from "./library.js";
import type { Repo } from "./repo/index.js";
import { decryptBytes, encryptBytes } from "./repo/io.js";
import { migrationsUrl } from "./resources.js";
import { projectDataKey } from "./repo/repo.js";
import { openTestRepo } from "./repo/testing.js";
import { scanIncompleteLines } from "./repo/incomplete-lines.js";
import { WorkerClient, WorkerUnavailableError, publishSeams, type JobResult } from "./worker-client.js";
import { stubWorker as sharedStubWorker, type StubWorker } from "./worker-testing.js";
import { ownTempPlace, type OwnTempPlace } from "./working-copies-testing.js";

const TOKEN = "stub-token-0123456789";
const OPEN_GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
`;
const MARKER = "zebra-marker-7f3a9c";

let tmp: string;
/** A folder inside the library for the jobs' inputs and outputs. */
let files: string;
let lib: Library;
let ring: KeyRing;
let repo: Repo;
let handle: IndexHandle;
const closers: Array<() => Promise<void> | void> = [];

function deps(device = "dev-A"): Deps {
  return {
    clock: () => new Date(),
    deviceId: device,
    hostname: `host-${device}`,
    pid: process.pid,
    isPidAlive: () => true,
    appConfigDir: join(tmp, `config-${device}`),
    settleMs: 0,
    setInterval: () => ({}),
    clearInterval: () => {},
  };
}

const stubWorker = (onSubmit: Parameters<typeof sharedStubWorker>[0], opts: Parameters<typeof sharedStubWorker>[1] = {}) =>
  sharedStubWorker(onSubmit, { ...opts, token: TOKEN, closers });

/** A worker that writes the output file and finishes. */
const okWorker = () =>
  stubWorker(async (job) => {
    await mkdir(dirname(job.body.output), { recursive: true });
    await writeFile(job.body.output, "jpeg");
    return { status: "done", result: { output: job.body.output, meta: {} } };
  });

/** A worker address that refuses connections. */
async function downWorker(): Promise<StubWorker> {
  const w = await stubWorker(() => ({ status: "done" }));
  await closers.pop()!();
  return w;
}

const mkRepo = () => openTestRepo(lib, ring, { scryptN: 2 ** 10, actor: "tester", index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
const client = (worker: StubWorker) => new WorkerClient({ repo, worker, index: handle, pollMs: 5 });
const jobRows = () =>
  handle.db.prepare("SELECT id, project_id, kind, status, payload_json FROM jobs ORDER BY created_at, id").all() as Array<Record<string, string>>;

async function dropIndex(): Promise<void> {
  handle.close();
  for (const s of ["", "-wal", "-shm"]) await rm(join(lib.root, INDEX_FILE + s), { force: true });
  handle.reopen(); // the same handle: the repo's index sink keeps writing to it
}

async function indexBytes(): Promise<Buffer> {
  const parts: Buffer[] = [];
  for (const s of ["", "-wal", "-shm"]) parts.push(await readFile(join(lib.root, INDEX_FILE + s)).catch(() => Buffer.alloc(0)));
  return Buffer.concat(parts);
}

/** One finished job and one left pending (the worker was unreachable) in the project. */
async function finishedAndPending(projectId: string): Promise<{ done: string; pending: string; input: string; output: string }> {
  const input = join(files, "a.png");
  await writeFile(input, "png");
  const r = await client(await okWorker()).submit(projectId, { type: "image.proxy", input, output: join(files, "done.jpg"), params: { label: MARKER } });
  const output = join(files, "pending.jpg");
  await expect(client(await downWorker()).submit(projectId, { type: "image.proxy", input, output, params: { label: MARKER } })).rejects.toBeInstanceOf(
    WorkerUnavailableError,
  );
  const pending = jobRows().find((x) => x.status === "queued")!.id!;
  return { done: r.id, pending, input, output };
}

/** The test's own temporary place: its helper jobs' working copies lie there (decision 38 b). */
let temp: OwnTempPlace;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-job-journal-"));
  temp = ownTempPlace(tmp);
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  // Job inputs and outputs live in the library's work folder (R379: the journal stores no absolute
  // path; R400 b: a job writes only below `.tmp`).
  files = join(lib.root, ".tmp", "test-files");
  await mkdir(files, { recursive: true });
  handle = new IndexHandle(lib.root);
  repo = await mkRepo();
});

afterEach(async () => {
  publishSeams.afterFile = undefined;
  for (const c of closers.splice(0)) await c();
  handle.close();
  await lib.close();
  ring.clear();
  temp.restore();
  await rm(tmp, { recursive: true, force: true });
});

describe("job journal", () => {
  it("records every job in <Project>/jobs/journal.jsonl before its row; the newest line per id wins", async () => {
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    const { done, pending } = await finishedAndPending(project.id);
    const j = await readJobJournal(lib.root, project.folder, project.id, null);
    expect([...j.records.values()].map((r) => [r.id, r.status])).toEqual([
      [done, "done"],
      [pending, "queued"],
    ]);
    expect(j.records.get(done)!.job).toBeUndefined(); // a finished job keeps no paths
    expect(j.records.get(pending)!.job).toMatchObject({ type: "image.proxy", params: { label: MARKER } });
    // the cache row holds nothing but id, project, type, status and time
    expect(jobRows().map((r) => r.payload_json)).toEqual(["{}", "{}"]);
    expect((await indexBytes()).includes(MARKER)).toBe(false);
  });

  it("deleting library.sqlite loses nothing: rebuild restores the rows, the pending job is resubmitted, the finished one stays done", async () => {
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    const { done, pending, output } = await finishedAndPending(project.id);
    await dropIndex();
    expect(jobRows()).toEqual([]);
    await rebuildIndex(handle, ring, lib);
    expect(jobRows().map((r) => [r.id, r.status])).toEqual([
      [done, "done"],
      [pending, "queued"],
    ]);
    // resubmission works from the journal alone (a fresh, empty index too)
    await dropIndex();
    const w = await okWorker();
    const resumed = await client(w).resumePending();
    expect(resumed.map((r) => [r.id, r.error])).toEqual([[pending, undefined]]);
    expect(await readFile(output, "utf8")).toBe("jpeg");
    expect(w.jobs.size).toBe(1);
    expect(jobRows().map((r) => [r.id, r.status])).toEqual([
      [done, "done"],
      [pending, "done"],
    ]);
  });

  it("encrypted project, unlocked: lines are sealed, nothing of the job reaches library.sqlite, rebuild and resubmission work", async () => {
    const { project } = await repo.createProject({ name: "E", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "pw" } });
    const { done, pending } = await finishedAndPending(project.id);
    const raw = await readFile(journalPath(lib.root, project.folder));
    expect(raw.includes(MARKER)).toBe(false);
    expect(raw.includes("image.proxy")).toBe(false);
    expect((await indexBytes()).includes(MARKER)).toBe(false);
    await dropIndex();
    await rebuildIndex(handle, ring, lib);
    expect(jobRows().map((r) => [r.id, r.status, r.payload_json])).toEqual([
      [done, "done", "{}"],
      [pending, "queued", "{}"],
    ]);
    expect((await indexBytes()).includes(MARKER)).toBe(false);
    const resumed = await client(await okWorker()).resumePending();
    expect(resumed.map((r) => [r.id, r.error])).toEqual([[pending, undefined]]);
    expect((await indexBytes()).includes(MARKER)).toBe(false);
  });

  it("encrypted project that stays locked: its jobs are unknown to the index until it is unlocked, and nothing is lost", async () => {
    const { project } = await repo.createProject({ name: "E", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "pw" } });
    const { done, pending } = await finishedAndPending(project.id);
    repo.lockProject(project.id);
    await dropIndex();
    await rebuildIndex(handle, ring, lib);
    expect(jobRows()).toEqual([]); // sealed: neither ids nor statuses can be read
    const w = await okWorker();
    const c = client(w);
    expect(await c.resumePending()).toEqual([]); // nothing runs while locked
    expect(w.jobs.size).toBe(0);
    // the unlock loads the rows from the journal; the app then resubmits the project's pending job (R142)
    await repo.unlockProject(project.id, "pw");
    expect(jobRows().map((r) => [r.id, r.status])).toEqual([
      [done, "done"],
      [pending, "queued"],
    ]);
    await c.resumePending(project.id);
    expect(jobRows().map((r) => [r.id, r.status])).toEqual([
      [done, "done"],
      [pending, "done"],
    ]);
    expect(w.jobs.size).toBe(1);
    expect(await client(w).resumePending()).toEqual([]);
    expect(w.jobs.size).toBe(1);
  });

  it("an incomplete last line is ignored, trimmed at open, and the next append is whole", async () => {
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    const { done, pending } = await finishedAndPending(project.id);
    const path = journalPath(lib.root, project.folder);
    const before = await readFile(path);
    await appendFile(path, '{"v":1,"id":"torn","projectId":');
    const j = await readJobJournal(lib.root, project.folder, project.id, null);
    expect(j.torn).toBe(true);
    expect([...j.records.keys()]).toEqual([done, pending]);
    await dropIndex();
    await rebuildIndex(handle, ring, lib);
    expect(jobRows().map((r) => r.id)).toEqual([done, pending]);
    // the open finds and trims it (R28)
    const lines = await scanIncompleteLines(lib.root, project.folder, true);
    expect(lines.map((l) => [l.file, l.trimmed])).toEqual([[`${project.folder}/${JOBS_FILE}`, true]]);
    expect(await readFile(path)).toEqual(before);
    // an append after a torn line (left by a failed append) cuts it off first
    await appendFile(path, '{"v":1,"id":"torn2"');
    await expect(client(await okWorker()).resumePending()).resolves.toHaveLength(1);
    const after = await readJobJournal(lib.root, project.folder, project.id, null);
    expect(after.torn).toBe(false);
    expect(after.unreadable).toEqual([]);
    expect(after.records.get(pending)!.status).toBe("done");
  });

  it("a crash between the journal append and the row: the next launch repairs the row from the journal", async () => {
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    const { done, pending } = await finishedAndPending(project.id);
    const at = new Date().toISOString();
    // the journal says the pending job was cancelled, and knows a new queued job; the rows do not
    const p = (await readJobJournal(lib.root, project.folder, project.id, null)).records.get(pending)!;
    const cancelled: JobRecord = { v: 1, id: pending, projectId: project.id, kind: p.kind, status: "cancelled", createdAt: p.createdAt, updatedAt: at, error: "CANCELLED" };
    const fresh: JobRecord = { ...p, id: "job-after-crash", createdAt: at, updatedAt: at };
    await appendJobRecords(lib.root, project.folder, null, [cancelled, fresh]);
    expect(jobRows().map((r) => [r.id, r.status])).toEqual([
      [done, "done"],
      [pending, "queued"],
    ]);
    const w = await okWorker();
    const resumed = await client(w).resumePending();
    expect(resumed.map((r) => r.id)).toEqual(["job-after-crash"]); // the cancelled one is not run
    expect(jobRows().map((r) => [r.id, r.status])).toEqual([
      [done, "done"],
      [pending, "cancelled"],
      ["job-after-crash", "done"],
    ]);
  });

  it("compaction keeps the newest state of every job (and unreadable lines) and is atomic", async () => {
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "pw" } });
    const key = projectDataKey(repo, project.id);
    const at = "2026-11-11T10:00:00.000Z";
    const recs: JobRecord[] = [];
    for (let i = 0; i < 40; i++) {
      for (const status of ["queued", "running", i % 2 ? "done" : "failed"] as const) {
        recs.push({ v: 1, id: `j${i}`, projectId: project.id, kind: "pdf.ocr", status, createdAt: at, updatedAt: at, ...(status === "failed" ? { error: "X" } : {}) });
      }
    }
    await appendJobRecords(lib.root, project.folder, key, recs);
    await appendFile(journalPath(lib.root, project.folder), "foreign-line\n");
    const before = await readJobJournal(lib.root, project.folder, project.id, key);
    expect(before.lines).toBe(121);
    expect(await compactJobJournal(lib.root, project.folder, project.id, key, undefined, Date.parse(at))).toBe(true);
    const after = await readJobJournal(lib.root, project.folder, project.id, key);
    expect(after.lines).toBe(41);
    expect(after.unreadable).toEqual(["foreign-line"]);
    expect([...after.records.values()].sort((a, b) => a.id.localeCompare(b.id))).toEqual(
      [...before.records.values()].sort((a, b) => a.id.localeCompare(b.id)),
    );
    expect(await compactJobJournal(lib.root, project.folder, project.id, key, undefined, Date.parse(at))).toBe(false); // nothing to gain
  });

  it("a job parameter named like a secret is refused and nothing is recorded", async () => {
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    expect(() => assertNoSecrets({ cookiesFromBrowser: "firefox", quality: "best" })).not.toThrow();
    for (const params of [{ cookie: "sid=1" }, { nested: { apiKey: "k" } }, { Authorization: "Bearer x" }, { passphrase: "pw" }]) {
      await expect(client(await okWorker()).submit(project.id, { type: "image.proxy", input: join(files, "x"), output: join(files, "y.jpg"), params })).rejects.toBeInstanceOf(TypeError);
    }
    expect(jobRows()).toEqual([]);
    expect((await readJobJournal(lib.root, project.folder, project.id, null)).lines).toBe(0);
  });

  it("a read-only library writes neither journal nor row", async () => {
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    const { pending } = await finishedAndPending(project.id);
    const path = journalPath(lib.root, project.folder);
    const before = await readFile(path);
    const ro = await openLibrary(lib.root, deps("dev-B"));
    expect(ro.mode).toBe("read-only");
    try {
      const roRepo = await openTestRepo(ro, new KeyRing(), { scryptN: 2 ** 10, actor: "tester" });
      const w = await okWorker();
      const c = new WorkerClient({ repo: roRepo, worker: w, pollMs: 5 });
      expect(await c.resumePending()).toEqual([]);
      expect(w.jobs.size).toBe(0);
      expect(await readFile(path)).toEqual(before);
      expect(jobRows().find((r) => r.id === pending)!.status).toBe("queued");
    } finally {
      await ro.close();
    }
  });
});

describe("upgrade of a library made before the journal", () => {
  const tables = (db: Database.Database) =>
    (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((r) => r.name);

  /** Creates a schema-2 database holding job rows as an older version wrote them. */
  async function legacyIndex(rows: Array<[string, string, string, string, string]>): Promise<void> {
    handle.close();
    const path = join(lib.root, INDEX_FILE);
    for (const suffix of ["", "-wal", "-shm"]) await rm(path + suffix, { force: true });
    const db = new Database(path);
    try {
      db.pragma("journal_mode = WAL");
      db.pragma("secure_delete = ON");
      const dir = migrationsUrl();
      db.exec(await readFile(new URL("0001.sql", dir), "utf8"));
      setMeta(db, "schemaVersion", "1");
      db.exec(await readFile(new URL("0002.sql", dir), "utf8"));
      setMeta(db, "schemaVersion", "2");
      const insert = db.prepare("INSERT INTO jobs (id, project_id, kind, status, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?)");
      for (const [i, [id, pid, kind, status, payload]] of rows.entries()) {
        insert.run(id, pid, kind, status, payload, `2026-01-01T00:00:0${i}.000Z`);
      }
      expect(getMeta(db, "schemaVersion")).toBe("2");
      expect(tables(db)).toEqual(expect.arrayContaining(["import_batches", "annotation_text"]));
      expect(tables(db)).not.toContain("comment_text");
      expect(getMeta(db, "jobsLegacy")).toBeUndefined();
    } finally {
      db.close();
    }
    handle.reopen();
  }

  it("migration 0003 drops import_batches and marks existing job rows; a new database is not marked", async () => {
    // Every migration ran (0003 among them): the version is the newest migration's number, never pinned to one.
    const newest = Math.max(...readdirSync(migrationsUrl()).filter((f) => /^\d{4}\.sql$/.test(f)).map((f) => Number(f.slice(0, 4))));
    expect(newest).toBeGreaterThanOrEqual(3);
    expect(getMeta(handle.db, "schemaVersion")).toBe(String(newest));
    expect(tables(handle.db)).not.toContain("import_batches");
    expect(getMeta(handle.db, "jobsLegacy")).toBeUndefined();
    await legacyIndex([["old", "p", "pdf.ocr", "done", "{}"]]);
    expect(getMeta(handle.db, "schemaVersion")).toBe(String(newest)); // from 2, 0003 and every later one ran
    expect(tables(handle.db)).not.toContain("import_batches");
    expect(getMeta(handle.db, "jobsLegacy")).toBe("1");
    expect(handle.db.prepare("SELECT v FROM main.comment_text_config WHERE k = 'secure-delete'").get()).toEqual({ v: 1 });
  });

  it("writes legacy rows into the journals once (plain now, encrypted when unlocked), then survives deleting library.sqlite", async () => {
    const { project: plain } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    const { project: enc } = await repo.createProject({ name: "E", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "pw" } });
    const input = join(files, "a.png");
    await writeFile(input, "png");
    const job = (output: string) => ({ type: "image.proxy", input, output, params: { label: MARKER } });
    const k = projectDataKey(repo, enc.id)!;
    const sealed = JSON.stringify({ sealed: (await encryptBytes(k.key, k.keyId, JSON.stringify(job(join(files, "e.jpg"))))).toString("base64") });
    await legacyIndex([
      ["p-done", plain.id, "image.proxy", "done", "{}"],
      ["p-queued", plain.id, "image.proxy", "queued", JSON.stringify(job(join(files, "p.jpg")))],
      ["e-running", enc.id, "image.proxy", "running", sealed],
      ["gone", "no-such-project", "pdf.ocr", "queued", "{}"],
    ]);
    repo.lockProject(enc.id);

    // rebuild: the plain project's rows are written to its journal; the locked one's wait (kept)
    await rebuildIndex(handle, ring, lib);
    const pj = await readJobJournal(lib.root, plain.folder, plain.id, null);
    expect([...pj.records.values()].map((r) => [r.id, r.status])).toEqual([
      ["p-done", "done"],
      ["p-queued", "queued"],
    ]);
    expect(jobRows().map((r) => [r.id, r.status, r.payload_json])).toEqual([
      ["p-done", "done", "{}"],
      ["p-queued", "queued", "{}"],
      ["e-running", "running", sealed],
    ]);
    expect(getMeta(handle.db, "jobsLegacy")).toBe("1");
    // idempotent: running it again writes nothing twice
    await upgradeLegacyJobs(handle.db, lib.root, ring, async () => {});
    expect((await readJobJournal(lib.root, plain.folder, plain.id, null)).lines).toBe(2);

    await repo.unlockProject(enc.id, "pw");
    expect(getMeta(handle.db, "jobsLegacy")).toBeUndefined();
    const ej = await readJobJournal(lib.root, enc.folder, enc.id, projectDataKey(repo, enc.id));
    expect(ej.records.get("e-running")).toMatchObject({ status: "running", job: { output: ".tmp/test-files/e.jpg", params: { label: MARKER } } });
    expect(jobRows().map((r) => r.payload_json)).toEqual(["{}", "{}", "{}"]);

    await dropIndex();
    await rebuildIndex(handle, ring, lib);
    expect(jobRows().map((r) => [r.id, r.status])).toEqual([
      ["p-done", "done"],
      ["p-queued", "queued"],
      ["e-running", "running"],
    ]);
    const resumed = await client(await okWorker()).resumePending();
    expect(resumed.map((r) => [r.id, r.error]).sort()).toEqual([
      ["e-running", undefined],
      ["p-queued", undefined],
    ]);
  });
});

describe("R142: a lock while a job runs", () => {
  /** An encrypted project, an encrypted input, and the key (copied) to read outputs with. */
  async function encryptedJob() {
    const { project } = await repo.createProject({ name: "E", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "pw" } });
    const k = projectDataKey(repo, project.id)!;
    const key = { key: Uint8Array.from(k.key), keyId: k.keyId };
    const input = join(files, "a.png.enc");
    await writeFile(input, await encryptBytes(key.key, key.keyId, "png"));
    return { project, key, input };
  }
  const journalOf = async (project: { id: string; folder: string }) =>
    readJobJournal(lib.root, project.folder, project.id, projectDataKey(repo, project.id));

  it("a lock while the job runs (FR-825; it no longer finishes on the key it captured): it ends at once, nothing is published, its key is dropped, it is recorded cancelled-locked; without a finish step its line keeps no job, so the journal does not run it again (R850 (A): its queue does)", async () => {
    const { project, input } = await encryptedJob();
    const w = await stubWorker(
      async (job) => {
        await mkdir(dirname(job.body.output), { recursive: true });
        await writeFile(job.body.output, "jpeg");
        return { status: "done", result: { output: job.body.output, meta: {} } };
      },
      { pollsUntilDone: 3 },
    );
    const c = client(w);
    let heldWhileRunning = -1;
    const output = join(files, "out", "p.jpg");
    const err = await c
      .submit(project.id, {
        type: "image.proxy", input, inputEncrypted: true, output, params: {},
        onProgress: () => {
          if (heldWhileRunning === -1) heldWhileRunning = c.heldKeys;
          if (repo.isUnlocked(project.id)) repo.lockProject(project.id);
        },
      })
      .catch((e: unknown) => e);
    expect((err as Error).name).toBe("ProjectLockedError");
    expect(repo.isUnlocked(project.id)).toBe(false);
    expect(heldWhileRunning).toBe(1);
    expect(c.heldKeys).toBe(0); // dropped when the job ended
    expect(w.requests).toContain("POST /jobs/j1/cancel");
    // nothing published
    await expect(readFile(output)).rejects.toThrow();
    expect(jobRows().map((x) => [x.status, x.payload_json])).toEqual([["cancelled", '{"error":"PROJECT_LOCKED"}']]);
    // still locked: nothing runs at a launch; after the unlock nothing runs either (R850 (A): an image proxy has no
    // finish step; the proxy queue's own record in the source brings it back)
    const later = client(await okWorker());
    expect(await later.resumePending()).toEqual([]);
    await repo.unlockProject(project.id, "pw");
    expect(await later.resumePending(project.id)).toEqual([]);
    expect(await later.resumePending()).toEqual([]);
    expect(w.jobs.size).toBe(1);
    const j = await journalOf(project);
    expect([...j.records.values()].map((x) => [x.status, x.error, x.job !== undefined])).toEqual([["cancelled", "PROJECT_LOCKED", false]]);
  });

  it("a lock before the job runs: the worker job is cancelled, recorded cancelled-locked, and resubmitted once at unlock", async () => {
    const { project, input } = await encryptedJob();
    let first = true;
    const w = await stubWorker(async (job) => {
      if (first) {
        first = false;
        repo.lockProject(project.id); // the lock lands while the worker accepts the job
      }
      await mkdir(dirname(job.body.output), { recursive: true });
      await writeFile(job.body.output, "jpeg");
      return { status: "done", result: { output: job.body.output, meta: {} } };
    }, { pollsUntilDone: 3 });
    const c = client(w);
    // R850 (A): a job WITH a finish step keeps its job in the cancelled-locked line (R142's resubmission); one without
    // has its queue bring it back instead (the test above).
    const err = await c.submit(project.id, { type: "image.proxy", input, inputEncrypted: true, output: join(files, "o.jpg"), params: {}, finish: async () => {} }).catch((e: unknown) => e);
    expect((err as Error).name).toBe("ProjectLockedError");
    expect(w.requests).toContain("POST /jobs/j1/cancel");
    expect(c.heldKeys).toBe(0);
    expect(jobRows().map((x) => [x.status, x.payload_json])).toEqual([["cancelled", '{"error":"PROJECT_LOCKED"}']]);
    // still locked: nothing runs at a launch
    expect(await client(w).resumePending()).toEqual([]);
    await repo.unlockProject(project.id, "pw");
    await client(w).resumePending(project.id); // what the app runs at an unlock
    expect([...w.jobs.keys()]).toEqual(["j1", "j2"]); // resubmitted exactly once
    expect(jobRows().map((x) => x.status)).toEqual(["done"]);
    expect(await client(w).resumePending()).toEqual([]);
    expect(w.jobs.size).toBe(2);
    expect([...(await journalOf(project)).records.values()].map((x) => x.status)).toEqual(["done"]);
  });

  it("the captured key is dropped after a failure and after a cancellation", async () => {
    const { project, input } = await encryptedJob();
    const failing = client(await stubWorker(() => ({ status: "failed", error: { code: "UNSUPPORTED_INPUT", message: "no" } })));
    await expect(failing.submit(project.id, { type: "image.proxy", input, inputEncrypted: true, output: join(files, "f.jpg"), params: {} })).rejects.toThrow();
    expect(failing.heldKeys).toBe(0);
    const slow = client(await stubWorker(() => ({ status: "done", result: { output: "", meta: {} } }), { pollsUntilDone: 1000 }));
    const ac = new AbortController();
    await expect(
      slow.submit(project.id, { type: "image.proxy", input, inputEncrypted: true, output: join(files, "c.jpg"), params: {}, signal: ac.signal, onProgress: () => ac.abort() }),
    ).rejects.toThrow();
    expect(slow.heldKeys).toBe(0);
  });
});

describe("R142: the journal stays bounded", () => {
  const DAY = 86_400_000;
  const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
  const rec = (projectId: string, id: string, status: JobRecord["status"], msAgo: number, extra: Partial<JobRecord> = {}): JobRecord => ({
    v: 1, id, projectId, kind: "pdf.ocr", status, createdAt: iso(msAgo), updatedAt: iso(msAgo), ...(status === "failed" || status === "cancelled" ? { error: "X" } : {}), ...extra,
  });

  it("keeps succeeded jobs of the last 30 days up to 500, failed and cancelled up to 500, and every unfinished job", async () => {
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    const recs: JobRecord[] = [];
    for (let i = 0; i < 700; i++) recs.push(rec(project.id, `done-${i}`, "done", (i + 1) * 60_000)); // newest first
    for (let i = 0; i < 20; i++) recs.push(rec(project.id, `old-done-${i}`, "done", 40 * DAY));
    for (let i = 0; i < 499; i++) recs.push(rec(project.id, `failed-${i}`, i % 2 ? "failed" : "cancelled", (i + 1) * 60_000));
    recs.push(rec(project.id, "old-failed", "failed", 100 * DAY));
    recs.push(rec(project.id, "old-queued", "queued", 400 * DAY, { job: { type: "pdf.ocr", input: "/x", output: "/y", params: {} } }));
    recs.push(rec(project.id, "old-locked", "cancelled", 400 * DAY, { error: "PROJECT_LOCKED", job: { type: "pdf.ocr", input: "/x", output: "/y", params: {} } }));
    await appendJobRecords(lib.root, project.folder, null, recs);
    expect(await compactJobJournal(lib.root, project.folder, project.id, null)).toBe(true);
    const ids = [...(await readJobJournal(lib.root, project.folder, project.id, null)).records.keys()];
    const done = ids.filter((i) => i.startsWith("done-"));
    expect(done).toHaveLength(MAX_SUCCEEDED_KEPT);
    expect(new Set(done)).toEqual(new Set(Array.from({ length: 500 }, (_, i) => `done-${i}`))); // the most recent
    expect(ids.filter((i) => i.startsWith("old-done-"))).toEqual([]); // older than 30 days
    expect(ids.filter((i) => i.startsWith("failed-"))).toHaveLength(499);
    expect(ids).toContain("old-failed"); // failed: kept however old until retried, within the cap
    expect(ids).toContain("old-queued"); // unfinished: never dropped
    expect(ids).toContain("old-locked"); // waits for an unlock
    expect(SUCCEEDED_MAX_AGE_DAYS).toBe(30);
    // beyond the cap the oldest failed record goes
    await appendJobRecords(lib.root, project.folder, null, [rec(project.id, "new-failed", "failed", 0)]);
    await compactJobJournal(lib.root, project.folder, project.id, null, 0);
    const ids2 = [...(await readJobJournal(lib.root, project.folder, project.id, null)).records.keys()];
    expect(ids2.filter((i) => i.includes("failed"))).toHaveLength(MAX_FAILED_KEPT);
    expect(ids2).not.toContain("old-failed");
    expect(ids2).toContain("old-queued");
    // a retry supersedes the failed record; the record then follows the succeeded rules
    await appendJobRecords(lib.root, project.folder, null, [rec(project.id, "old-failed", "done", 0)]);
    await compactJobJournal(lib.root, project.folder, project.id, null, 0);
    expect((await readJobJournal(lib.root, project.folder, project.id, null)).records.get("old-failed")!.status).toBe("done");
  });

  it("20,000 finished jobs: the first launch compacts to the cap (rows too) and the next launch reads only that", async () => {
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "pw" } });
    const key = projectDataKey(repo, project.id);
    const recs: JobRecord[] = [];
    for (let i = 0; i < 20_000; i++) recs.push(rec(project.id, `j${i}`, "done", i * 1000));
    await appendJobRecords(lib.root, project.folder, key, recs);
    await rebuildIndex(handle, ring, lib);
    expect(jobRows()).toHaveLength(20_000);
    const c = client(await okWorker());
    let t = Date.now();
    await c.resumePending();
    const first = Date.now() - t;
    const after = await readJobJournal(lib.root, project.folder, project.id, key);
    expect(after.lines).toBe(MAX_SUCCEEDED_KEPT);
    expect(jobRows()).toHaveLength(MAX_SUCCEEDED_KEPT);
    t = Date.now();
    await c.resumePending();
    const second = Date.now() - t;
    expect(second).toBeLessThan(Math.max(first, 50)); // flat: no longer proportional to history
  }, 120_000);
});

describe("R142 fix round 2: a rerun happens once", () => {
  /**
   * An encrypted project with `n` jobs cancelled by a lock before they started (their journal
   * records, as the client writes them), left unlocked. `ms[i]` is how long job i takes.
   */
  async function lockCancelled(n: number) {
    const { project } = await repo.createProject({ name: "E", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "pw" } });
    const key = projectDataKey(repo, project.id);
    const input = join(files, "a.png");
    await writeFile(input, "png");
    const recs: JobRecord[] = [];
    for (let i = 0; i < n; i++) {
      const at = new Date(Date.now() - (n - i) * 1000).toISOString();
      recs.push({
        v: 1, id: `job-${i}`, projectId: project.id, kind: "image.proxy", status: "cancelled", error: "PROJECT_LOCKED", createdAt: at, updatedAt: at,
        job: { type: "image.proxy", input, output: join(files, `out-${i}`, "p.jpg"), params: { n: i } },
      });
    }
    await appendJobRecords(lib.root, project.folder, key, recs);
    return { project, key };
  }

  /**
   * A worker whose job i takes ms[i] (by its `n` param). `completed` lists the runs that were
   * carried through (a run the client cancelled, e.g. because of a lock before it started, does not count).
   */
  async function countingWorker(ms: number[]) {
    const w = await stubWorker(async (job) => {
      const i = Number(job.body.params.n);
      await new Promise((r) => setTimeout(r, ms[i] ?? 0));
      await mkdir(dirname(job.body.output), { recursive: true });
      await writeFile(job.body.output, "jpeg");
      return { status: "done", result: { output: job.body.output, meta: {} } };
    });
    const runs = () => [...w.jobs.values()].filter((j) => !j.cancelled).map((j) => Number(j.body.params.n));
    return { w, completed: { sort: () => runs().sort() } };
  }

  const statuses = async (project: { id: string; folder: string }) =>
    [...(await readJobJournal(lib.root, project.folder, project.id, projectDataKey(repo, project.id))).records.values()].map((r) => r.status);

  it("a launch and an unlock overlapping: each job runs once (jobs of different lengths)", async () => {
    const { project } = await lockCancelled(2);
    const { w, completed } = await countingWorker([120, 10]);
    await Promise.all([client(w).resumePending(), client(w).resumePending(project.id)]);
    expect(completed.sort()).toEqual([0, 1]);
    expect(w.jobs.size).toBe(2);
    expect(await statuses(project)).toEqual(["done", "done"]);
  });

  it("two unlocks at once (two resubmissions of the project, two clients): each job runs once", async () => {
    const { project } = await lockCancelled(3);
    const { w, completed } = await countingWorker([60, 5, 30]);
    const a = client(w);
    await Promise.all([a.resumePending(project.id), client(w).resumePending(project.id), a.resumePending(project.id)]);
    expect(completed.sort()).toEqual([0, 1, 2]);
    expect(await statuses(project)).toEqual(["done", "done", "done"]);
    // and later resubmissions find nothing to do
    await client(w).resumePending();
    expect(w.jobs.size).toBe(3);
  });

  /**
   * FR-970: a run the worker carried through is not a completed job: a lock that lands once the output is written has it
   * removed, and the job runs again. So the worker's replies are not counted; what is kept is (outputs, journal, finishes).
   */
  it.each([
    { at: "running", unlock: "at once" },
    { at: "running", unlock: "after the cut run ended" },
    { at: "published", unlock: "at once" },
    { at: "published", unlock: "after the cut run ended" },
  ] as const)("unlock, lock ($at), unlock ($unlock): one output, one done entry and one finish per job", async ({ at, unlock }) => {
    const { project } = await lockCancelled(2);
    const key = () => projectDataKey(repo, project.id)!.key; // read each time: a lock wipes the one held before
    const outputs = async (n: number) => (await readdir(join(files, `out-${n}`)).catch(() => [] as string[])).sort();
    const plain = async (path: string) => (await decryptBytes(key, await readFile(path))).toString("utf8");

    // The worker: each run writes its own text; the first run of job 0 is held while the lock lands ("running").
    const runs: Array<{ n: number; text: string; before: string[] }> = [];
    let started!: () => void;
    let release!: () => void;
    const running = new Promise<void>((r) => (started = r));
    const held = new Promise<void>((r) => (release = r));
    const w = await stubWorker(async (job) => {
      const n = Number(job.body.params.n);
      const text = `run ${runs.length + 1} of job ${n}`;
      runs.push({ n, text, before: await outputs(n) });
      if (at === "running" && runs.length === 1) {
        started();
        await held;
      }
      await mkdir(dirname(job.body.output), { recursive: true });
      await writeFile(job.body.output, text);
      return { status: "done", result: { output: job.body.output, meta: {} } };
    });

    // Every offer, the client's own after a cut run too, carries the finish step (R850 (A)), as the app's do.
    const finishes: Array<{ id: string; text: string }> = [];
    const prepare = () => ({ finish: async (r: JobResult) => void finishes.push({ id: r.id, text: await plain(r.files[0]!) }) });
    const offers: Array<ReturnType<WorkerClient["resumePending"]>> = [];
    const clients = [client(w), client(w)];
    const offer = (c: WorkerClient) => {
      const o = c.resumePending(project.id, { prepare });
      offers.push(o);
      return o;
    };
    for (const c of clients) c.setReoffer(() => void offer(c));

    let first!: ReturnType<typeof offer>;
    let atLock: string[] | undefined;
    if (at === "running") {
      first = offer(clients[0]!);
      await running;
      atLock = await outputs(0);
      void repo.lockProject(project.id); // FR-825: the running job is cut and sent back to wait
      release();
      if (unlock === "at once") await repo.unlockProject(project.id, "pw");
    } else {
      // The lock lands after the worker's reply, once the output is in place and before the job may finish.
      const locked = new Promise<void>((resolve, reject) => {
        publishSeams.afterFile = async () => {
          publishSeams.afterFile = undefined;
          try {
            atLock = await outputs(0);
            void repo.lockProject(project.id);
            if (unlock === "at once") await repo.unlockProject(project.id, "pw");
            resolve();
          } catch (err) {
            reject(err as Error);
          }
        };
      });
      first = offer(clients[0]!);
      await locked;
    }
    if (unlock !== "at once") {
      await first;
      expect(await outputs(0)).toEqual([]);
      expect(finishes).toEqual([]);
      await repo.unlockProject(project.id, "pw");
    }
    await offer(clients[1]!); // the second unlock's
    // Every offer has ended, those made by the clients meanwhile too; then one more finds nothing to do.
    const settled = async () => {
      for (let n = -1; n !== offers.length; ) {
        n = offers.length;
        await Promise.all(offers);
        for (const c of clients) await c.tailsEnded();
      }
    };
    await settled();
    const done = runs.length;
    expect(await offer(clients[1]!)).toEqual([]);
    await settled();
    expect(runs).toHaveLength(done);

    // The lock cut the first run of job 0: cancelled at the worker when it was running, taken back when it was published.
    expect(atLock).toHaveLength(at === "running" ? 0 : 1);
    expect(runs.map((r) => r.n).sort()).toEqual([0, 0, 1]);
    expect([...w.jobs.values()].filter((j) => j.body.params.n === 0).map((j) => j.cancelled)).toEqual([at === "running", false]);
    expect(runs.map((r) => r.before)).toEqual([[], [], []]); // no run found an earlier one's output

    // One surviving output per job, the last run's.
    const last = [0, 1].map((n) => runs.filter((r) => r.n === n).at(-1)!.text);
    for (const n of [0, 1]) {
      const kept = await outputs(n);
      expect(kept).toEqual(["p.jpg"]);
      expect(await plain(join(files, `out-${n}`, kept[0]!))).toBe(last[n]);
    }
    // One final done entry per job: its newest record, and no other done line.
    expect(await statuses(project)).toEqual(["done", "done"]);
    const lines = (await readFile(journalPath(lib.root, project.folder), "utf8")).split("\n").filter(Boolean);
    const entries = lines.flatMap((l) => [...parseJobJournal(`${l}\n`, project.id, key()).records.values()]);
    expect(entries.filter((r) => r.status === "done").map((r) => r.id).sort()).toEqual(["job-0", "job-1"]);
    // One finish per job, given the output that was kept.
    expect(finishes.sort((x, y) => x.id.localeCompare(y.id))).toEqual([0, 1].map((n) => ({ id: `job-${n}`, text: last[n] })));
  });

  it("a crash between the claim and the submission: the next launch runs the job exactly once", async () => {
    const { project, key } = await lockCancelled(1);
    const rec = (await readJobJournal(lib.root, project.folder, project.id, key)).records.get("job-0")!;
    // the claim is written ... and the process dies before submitting to the worker
    const { error: _e, ...base } = rec;
    expect(await claimJobRecord(lib.root, project.folder, key, rec, { ...base, status: "queued", updatedAt: new Date().toISOString(), attempt: "crashed-run" }, async () => {})).toBe(true);
    // a second claim on the record it was decided on is refused
    expect(await claimJobRecord(lib.root, project.folder, key, rec, { ...base, status: "queued", updatedAt: new Date().toISOString(), attempt: "other" }, async () => {})).toBe(false);
    const { w, completed } = await countingWorker([0]);
    await client(w).resumePending();
    await client(w).resumePending();
    expect(completed.sort()).toEqual([0]);
    expect(await statuses(project)).toEqual(["done"]);
  });
});

describe("R142 fix round 2: smaller points", () => {
  it("N-3: a lock that lands before the job starts decrypts nothing", async () => {
    const { project } = await repo.createProject({ name: "E", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "pw" } });
    // An "encrypted input" that cannot be read: decrypting it would fail the job instead.
    const input = join(files, "dir.png.enc");
    await mkdir(input);
    let armed = true;
    const index = {
      get db() {
        // read right after the `queued` line is appended: the lock lands there
        if (armed) {
          armed = false;
          repo.lockProject(project.id);
        }
        return handle.db;
      },
    };
    const w = await okWorker();
    const c = new WorkerClient({ repo, worker: w, index, pollMs: 5 });
    const err = await c.submit(project.id, { type: "image.proxy", input, inputEncrypted: true, output: join(files, "o.jpg"), params: {} }).catch((e: unknown) => e);
    expect((err as Error).name).toBe("ProjectLockedError");
    expect(w.requests).toEqual([]);
    expect(jobRows().map((r) => [r.status, r.payload_json])).toEqual([["cancelled", '{"error":"PROJECT_LOCKED"}']]);
  });

  it("N-4: compaction removes what a crash during an earlier compaction left, and nothing else", async () => {
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    const at = new Date().toISOString();
    await appendJobRecords(lib.root, project.folder, null, [{ v: 1, id: "a", projectId: project.id, kind: "pdf.ocr", status: "done", createdAt: at, updatedAt: at }]);
    const dir = dirname(journalPath(lib.root, project.folder));
    await writeFile(join(dir, "journal.jsonl.tmp-0123456789abcdef"), "half a journal");
    await writeFile(join(dir, "journal.jsonl.tmp-notours"), "x");
    await writeFile(join(dir, "other.jsonl.tmp-0123456789abcdef"), "x");
    await compactJobJournal(lib.root, project.folder, project.id, null);
    const { readdir } = await import("node:fs/promises");
    expect((await readdir(dir)).sort()).toEqual(["journal.jsonl", "journal.jsonl.tmp-notours", "other.jsonl.tmp-0123456789abcdef"]);
    expect([...(await readJobJournal(lib.root, project.folder, project.id, null)).records.keys()]).toEqual(["a"]);
  });

  it("M-4: a row written while the rows are being refreshed is neither removed nor overwritten by the older read", async () => {
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    const at = new Date().toISOString();
    const old: JobRecord = { v: 1, id: "old", projectId: project.id, kind: "pdf.ocr", status: "done", createdAt: at, updatedAt: at };
    await appendJobRecords(lib.root, project.folder, null, [old]);
    const fresh: JobRecord = { ...old, id: "fresh", status: "queued" };
    const finishedOld: JobRecord = { ...old, status: "failed", error: "X" };
    // the refresh starts first; a submit and a status change land while it runs
    await Promise.all([
      refreshJobRows(() => handle.db, lib.root, project.folder, project.id, null),
      (async () => {
        await appendJobRecords(lib.root, project.folder, null, [fresh, finishedOld]);
        upsertJobRow(handle.db, fresh);
        upsertJobRow(handle.db, finishedOld);
      })(),
    ]);
    expect(jobRows().map((r) => [r.id, r.status]).sort()).toEqual([
      ["fresh", "queued"],
      ["old", "failed"],
    ]);
  });
});

describe("list kinds", () => {
  const DAY = 86_400_000;
  const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
  const runData = (state: "downloading" | "paused" | "finished", failed = 0) => ({
    url: "https://www.youtube.com/@example", title: "Example", platform: "youtube" as const, options: {}, state, total: 2, done: 2 - failed, failed, startedBy: "desktop" as const,
  });
  const runRec = (projectId: string, id: string, status: JobRecord["status"], extra: Partial<JobRecord> = {}): JobRecord => ({
    v: 1, id, projectId, kind: "capture.run", status, createdAt: iso(100 * DAY), updatedAt: iso(100 * DAY), run: runData("finished"), ...extra,
  });
  const itemRec = (projectId: string, runId: string, index: number, status: JobRecord["status"] = "done"): JobRecord => ({
    v: 1, id: `${runId}/${index}`, projectId, kind: "capture.item", status, createdAt: iso(100 * DAY), updatedAt: iso(100 * DAY),
    item: { runId, index, postId: `post-${index}`, url: `https://www.youtube.com/watch?v=${index}` },
  });

  it("list records are never pending, never resubmitted and never cached as job rows", async () => {
    expect(LIST_KINDS).toEqual(["capture.run", "capture.item", "transcription.list", "transcription.entry"]);
    expect(LIST_KINDS.every(isListKind)).toBe(true);
    expect(isListKind("capture.download")).toBe(false);
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    const at = new Date().toISOString();
    const run: JobRecord = { v: 1, id: "run-1", projectId: project.id, kind: "capture.run", status: "running", createdAt: at, updatedAt: at, run: runData("downloading") };
    const entry: JobRecord = {
      v: 1, id: "entry-1", projectId: project.id, kind: "transcription.entry", status: "queued", createdAt: at, updatedAt: at, entry: { sourceId: "s1", model: "medium" },
    };
    await appendJobRecords(lib.root, project.folder, null, [run, entry]);
    expect(isPending(run)).toBe(false);
    expect(isPending(entry)).toBe(false);
    syncJobRows(handle.db, project.id, [run, entry]);
    upsertJobRow(handle.db, run);
    await refreshJobRows(() => handle.db, lib.root, project.folder, project.id, null);
    expect(jobRows()).toEqual([]);
    const w = await okWorker();
    expect(await client(w).resumePending()).toEqual([]);
    expect(w.jobs.size).toBe(0);
    // A rebuild of the index caches none of them either.
    await dropIndex();
    await rebuildIndex(handle, ring, lib);
    expect(jobRows()).toEqual([]);
  });

  it("compaction keeps a live run's items and drops a finished or discarded run's items", async () => {
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    const p = project.id;
    const recs: JobRecord[] = [
      runRec(p, "live", "queued", { run: runData("paused") }),
      itemRec(p, "live", 0), itemRec(p, "live", 1, "queued"),
      runRec(p, "with-failures", "queued", { run: runData("finished", 1) }),
      itemRec(p, "with-failures", 0), itemRec(p, "with-failures", 1, "failed"),
      runRec(p, "finished", "done", { updatedAt: iso(DAY), createdAt: iso(DAY) }),
      itemRec(p, "finished", 0), itemRec(p, "finished", 1),
      runRec(p, "discarded", "cancelled", { error: "DISCARDED", updatedAt: iso(DAY) }),
      itemRec(p, "discarded", 0, "failed"),
      itemRec(p, "gone", 0, "queued"), // its run's record is absent
      { v: 1, id: "transcription-list", projectId: p, kind: "transcription.list", status: "queued", createdAt: iso(400 * DAY), updatedAt: iso(400 * DAY), list: { state: "running", total: 0, done: 0, failed: 0 } },
      { v: 1, id: "old-entry", projectId: p, kind: "transcription.entry", status: "done", createdAt: iso(40 * DAY), updatedAt: iso(40 * DAY), entry: { sourceId: "s", model: "medium" } },
    ];
    await appendJobRecords(lib.root, project.folder, null, recs);
    expect(await compactJobJournal(lib.root, project.folder, p, null, 0)).toBe(true);
    const ids = [...(await readJobJournal(lib.root, project.folder, p, null)).records.keys()];
    expect(ids.sort()).toEqual(
      ["discarded", "finished", "live", "live/0", "live/1", "transcription-list", "with-failures", "with-failures/0", "with-failures/1"].sort(),
    );
  });

  it("cancelled transcription entries are dropped at compaction and never push out the worker's failed jobs (R672)", async () => {
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    const p = project.id;
    const recs: JobRecord[] = [];
    for (let i = 0; i < 120; i++) {
      recs.push({ v: 1, id: `ocr-${i}`, projectId: p, kind: "pdf.ocr", status: "failed", error: "WORKER_FAILED", createdAt: iso(2 * DAY + i * 1000), updatedAt: iso(2 * DAY + i * 1000) });
    }
    for (let i = 0; i < 400; i++) {
      recs.push({
        v: 1, id: `entry-${i}`, projectId: p, kind: "transcription.entry", status: "cancelled", error: "STOPPED", createdAt: iso(DAY), updatedAt: iso(DAY - i * 1000),
        entry: { sourceId: `s${i}`, model: "medium" },
      });
    }
    recs.push({ v: 1, id: "entry-done", projectId: p, kind: "transcription.entry", status: "done", createdAt: iso(DAY), updatedAt: iso(DAY), entry: { sourceId: "sd", model: "medium" } });
    await appendJobRecords(lib.root, project.folder, null, recs);
    expect(await compactJobJournal(lib.root, project.folder, p, null, 0)).toBe(true);
    const ids = [...(await readJobJournal(lib.root, project.folder, p, null)).records.keys()];
    expect(ids.filter((i) => i.startsWith("ocr-"))).toHaveLength(120);
    expect(ids.filter((i) => i.startsWith("entry-") && i !== "entry-done")).toEqual([]);
    expect(ids).toContain("entry-done");
  });

  it("updateJobRecords compacts a mostly superseded journal in its own turn (R672)", async () => {
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    const p = project.id;
    const at0 = Date.now();
    const expected = new Map<string, JobRecord>();
    const statuses: Array<JobRecord["status"]> = ["queued", "running", "done", "failed"];
    let largest = 0;
    for (let k = 0; k < 3000; k++) {
      const index = k % 500;
      const t = new Date(at0 + k).toISOString();
      const status = statuses[Math.floor(k / 500) % statuses.length]!;
      const item: JobRecord = {
        v: 1, id: `live/${index}`, projectId: p, kind: "capture.item", status, createdAt: new Date(at0).toISOString(), updatedAt: t,
        item: { runId: "live", index, postId: `post-${index}`, url: `https://www.youtube.com/watch?v=${index}` },
        ...(status === "failed" ? { error: "PRIVATE" } : {}),
      };
      const run: JobRecord = { v: 1, id: "live", projectId: p, kind: "capture.run", status: "running", createdAt: new Date(at0).toISOString(), updatedAt: t, run: { ...runData("downloading"), total: 500 } };
      const after = await updateJobRecords(lib.root, project.folder, p, null, () => [item, run], async () => {});
      expected.set(item.id, item);
      expected.set(run.id, run);
      expect(after.get(item.id)).toEqual(item);
      if (k % 25 === 24) largest = Math.max(largest, (await readJobJournal(lib.root, project.folder, p, null)).lines);
    }
    const back = await readJobJournal(lib.root, project.folder, p, null);
    expect(back.lines).toBeLessThan(2000);
    expect(largest).toBeLessThanOrEqual(2000);
    expect(back.records.size).toBe(501);
    for (const [id, r] of expected) expect(back.records.get(id)).toEqual(r);
  }, 120_000);

  it("updateJobRecords appends in the file's turn", async () => {
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "pw" } });
    const key = projectDataKey(repo, project.id);
    const bump = () =>
      updateJobRecords(lib.root, project.folder, project.id, key, (records) => {
        const at = new Date().toISOString();
        const cur = records.get("counter");
        const n = cur?.list?.total ?? 0;
        return [{ v: 1, id: "counter", projectId: project.id, kind: "transcription.list", status: "queued", createdAt: cur?.createdAt ?? at, updatedAt: at, list: { state: "running", total: n + 1, done: 0, failed: 0 } }];
      }, async () => {});
    const [a, b] = await Promise.all([bump(), bump()]);
    expect([a.get("counter")!.list!.total, b.get("counter")!.list!.total].sort()).toEqual([1, 2]);
    expect((await readJobJournal(lib.root, project.folder, project.id, key)).records.get("counter")!.list!.total).toBe(2);
  });
});
