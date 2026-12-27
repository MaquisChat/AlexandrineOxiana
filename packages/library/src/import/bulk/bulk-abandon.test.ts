/**
 * FR-780 (R715): a Bulk Import whose file's drive stops answering lets go of it when a stop is asked. Before the governed
 * change (stat, realpath, sniff, hash, sidecars and metadata, revalidate) a cancel or the project's lock lets go AT ONCE;
 * inside the change (a group's copies, the merge hash) the stall rule of T1 applies: a cancel, a lock, the library's
 * close or a suspend arms it, and the copy is given up once its source has given nothing for SOURCE_STALL_MS. A file
 * given up is never retried item by item; a batch resumed while an earlier read of its folder is still outstanding stops
 * at once with its own sentence (ruling 5). Reads are held by the seam `sourceTest.before`; the stall limit runs on a
 * manual clock; every hold is let go before `afterEach` closes anything (R706).
 */
import { getEventListeners } from "node:events";
import { mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { MockAgent } from "undici";
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { ImportOptionsInput, Project } from "@ao/core";
import { buildCameraTiff, buildPdf, buildZip, tinyPng } from "../../../../../tests/fixtures/generate.mjs";
import { buildCalibreLibrary } from "../../../tests/fixtures/refman/calibre.mjs";
import { buildZoteroFixture } from "../../../tests/fixtures/zotero/build-fixture.mjs";
import { KeyRing } from "../../crypto/keys.js";
import type { Deps } from "../../deps.js";
import { shutdownExtractors } from "../../extract/index.js";
import { SourceFolderNotAnsweringError, noteAbandonedRead, sourceFolderOutstanding, sourceReadsOutstandingUnder, sourceTest, type SourceClock, type SourceStep } from "../../fs/source-stop.js";
import { IndexHandle } from "../../index/db.js";
import { createIndexSink } from "../../index/sink.js";
import { createLibrary, type Library } from "../../library.js";
import { HttpClient } from "../../lookup/index.js";
import type { Repo } from "../../repo/repo.js";
import { projectDataKey } from "../../repo/repo.js";
import { openTestRepo } from "../../repo/testing.js";
import { pendingMarkers } from "../../repo/txn.js";
import { rememberApprovedFolders } from "../approved-folders.js";
import { calibreAdapter } from "../calibre.js";
import { deviceAdapter } from "../device.js";
import { referenceMetadata, risAdapter } from "../refman.js";
import { zoteroLocalAdapter } from "../zotero-local.js";
import { batchDirs, readJournal } from "./batch.js";
import { createBulkImport, folderAdapter, zipAdapter, type BatchHandle, type BulkImport, type ImportSourceAdapter, type ScanItem } from "./index.js";
import { bulkRunTest } from "./run.js";
import { folderListing } from "./scan-read.js";
import { ownTempPlace, type OwnTempPlace } from "../../working-copies-testing.js";

/**
 * R724 I2: the real file-system calls this process makes (the library's own modules; a dependency that opens a file
 * itself is not seen), recorded while `fsCalls.on` — every call passes through unchanged.
 */
const fsCalls = vi.hoisted(() => ({ on: false, made: [] as string[] }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const out: Record<string, unknown> = { ...real };
  for (const name of ["access", "lstat", "open", "opendir", "readFile", "readdir", "realpath", "stat"] as const) {
    const fn = real[name] as (...a: unknown[]) => unknown;
    out[name] = (...a: unknown[]) => {
      if (fsCalls.on) fsCalls.made.push(`${name} ${String(a[0])}`);
      return fn(...a);
    };
  }
  return { ...out, default: out };
});

const PASS = "pw";
const GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
captureMethods: [manual_upload]
processing:
  metadata_lookup: []
`;
const ENC_GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: required
captureMethods: [manual_upload]
processing:
  metadata_lookup: []
`;
const FOLDER_SENTENCE = "The import stopped because a folder it imports from did not answer; wait until that folder can be reached, then resume the batch to continue.";

/** A clock whose armed timers run only on `fire()`. */
function manualClock(): SourceClock & { fire(): void; armed(): number } {
  const timers = new Map<number, () => void>();
  let n = 0;
  return {
    setTimeout(fn) {
      timers.set(++n, fn);
      return n;
    },
    clearTimeout(h) {
      timers.delete(h as number);
    },
    fire() {
      const fns = [...timers.values()];
      timers.clear();
      for (const f of fns) f();
    },
    armed: () => timers.size,
  };
}

let tmp: string;
/** FR-826: the test's own temporary place; the app's private folder, where an encrypted project's work folders lie, is made in it. */
let temp: OwnTempPlace;
let lib: Library;
let ring: KeyRing;
let repo: Repo;
let handle: IndexHandle;
let agent: MockAgent;
let bulk: BulkImport;
let clock: ReturnType<typeof manualClock>;
let debugNotes: string[];
/** Every step the seam saw, in order. */
let seen: Array<[SourceStep, string]>;
/** Holds let go before `afterEach` closes anything (R706: a close must never wait on a test's own hold). */
const letGoBeforeClose: Array<() => void> = [];
/** Runs started by a test, ended (cancelled and awaited) before the library is closed. */
const runs: BatchHandle[] = [];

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
  tmp = await realpath(await mkdtemp(join(tmpdir(), "ao-bulk-abandon-")));
  temp = ownTempPlace(tmp);
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  handle = new IndexHandle(lib.root);
  repo = await openTestRepo(lib, ring, { scryptN: 2 ** 10, actor: "tester", index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
  agent = new MockAgent();
  agent.disableNetConnect();
  debugNotes = [];
  bulk = createBulkImport({ repo, http: new HttpClient({ libraryRoot: lib.root, dispatcher: agent, sleep: async () => {}, maxRetries: 0 }), index: handle, debug: (n) => debugNotes.push(n) });
  clock = manualClock();
  sourceTest.clock = clock;
  seen = [];
  sourceTest.before = async (step, path) => {
    seen.push([step, path]);
  };
});
afterEach(async () => {
  for (const r of letGoBeforeClose.splice(0)) r();
  for (const h of runs.splice(0)) {
    h.cancel();
    await within(h.done.catch(() => undefined), 30_000, "a test's run to end");
  }
  await within(sourceReadsOutstandingUnder(tmp) ?? Promise.resolve(), 30_000, "the abandoned reads to settle");
  sourceTest.before = undefined;
  sourceTest.clock = undefined;
  await agent.close();
  handle.close();
  await lib.close();
  ring.clear();
  temp.restore();
  await rm(tmp, { recursive: true, force: true });
});
afterAll(async () => {
  await shutdownExtractors();
});

/** Rejects (a failure bound only) if `p` does not settle within `ms`. */
async function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([p, new Promise<never>((_, rej) => (t = setTimeout(() => rej(new Error(`${what} did not happen within ${ms} ms`)), ms)))]);
  } finally {
    clearTimeout(t);
  }
}

/**
 * Holds `step` of `path` at the seam (every other step only recorded): `reached` resolves once the read waits there;
 * `release` lets it go (also when the test ends, and before `afterEach` closes the library).
 */
function holdAt(step: SourceStep, path: string, nth = 1): { reached: Promise<void>; release: () => void; released: () => boolean } {
  let release!: () => void;
  let wasReleased = false;
  const gate = new Promise<void>((r) => (release = () => ((wasReleased = true), r())));
  let reach!: () => void;
  const reached = new Promise<void>((r) => (reach = r));
  let n = 0;
  sourceTest.before = async (st, p) => {
    seen.push([st, p]);
    if (st !== step || p !== path || ++n !== nth) return;
    reach();
    await gate;
  };
  onTestFinished(() => release());
  letGoBeforeClose.push(() => release());
  return { reached, release: () => release(), released: () => wasReleased };
}

const turns = async (n = 3) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

async function project(encrypted = false, gov?: string): Promise<Project> {
  const { project: p } = await repo.createProject({
    name: `P${Math.random().toString(36).slice(2, 7)}`,
    governanceYaml: gov ?? (encrypted ? ENC_GOV : GOV),
    encryption: encrypted ? { enabled: true, passphrase: PASS } : { enabled: false },
  });
  return p;
}

const TITLES = ["Harbour ledgers of the northern coast", "Salt works and their keepers", "Nets, boats and the tide-line"];

/** A folder of PDFs (alpha, beta, gamma, … in name order); returns the folder and the files' real paths. */
async function pdfFolder(n = 3, name = "Papers"): Promise<{ dir: string; files: string[] }> {
  const dir = join(tmp, name);
  await mkdir(dir, { recursive: true });
  const files: string[] = [];
  for (let i = 0; i < n; i++) {
    const title = TITLES[i] ?? `Paper number ${i}`;
    const file = join(dir, `${String(i).padStart(3, "0")}-${i < 3 ? ["alpha", "beta", "gamma"][i] : "paper"}.pdf`);
    await writeFile(file, await buildPdf({ title, author: "Ana Souza", lines: [`${title}.`], extra: String(i) }));
    files.push(file);
  }
  return { dir, files };
}

async function start(p: Project, dir: string | ImportSourceAdapter, options?: ImportOptionsInput): Promise<BatchHandle> {
  const h = await bulk.startBatch(p.id, typeof dir === "string" ? folderAdapter(dir) : dir, options);
  runs.push(h);
  return h;
}

async function resume(p: Project, batchId: string, adapter?: ImportSourceAdapter): Promise<BatchHandle> {
  const h = await bulk.resumeBatch(p.id, batchId, adapter);
  runs.push(h);
  return h;
}

async function journalKeys(p: Project): Promise<string[]> {
  const [d] = await batchDirs(repo, p.id);
  return (await readJournal(repo, p.id, `imports/${d!.name}`)).map((l) => l.key);
}

/** The item the run has said it is on (its latest progress event), if any: none while a read is still the scan's. */
async function runOn(h: BatchHandle): Promise<string | undefined> {
  const next = h.progress[Symbol.asyncIterator]().next();
  const r = await Promise.race([next, turns(1).then(() => undefined)]);
  return r && !r.done ? r.value.current : undefined;
}

const copiesOf = (path: string) => seen.filter(([s, p]) => s === "copy" && p === path).length;
const titlesOf = async (p: Project) => (await Promise.all(repo.listSourceIds(p.id).map(async (id) => (await repo.getSource(p.id, id)).source.title.variants[0]!.value))).sort();

describe("Bulk Import lets go of a file that stops answering (FR-780)", () => {
  it("cancel while an item's hash is held: the batch ends cancelled at once, before release; the item has no journal line; a resume after release imports it once", async () => {
    const p = await project();
    const { dir, files } = await pdfFolder();
    const hold = holdAt("hash", files[0]!);
    const h = await start(p, dir);
    await within(hold.reached, 30_000, "the hash to be held");
    h.cancel();
    const r = await within(h.done, 30_000, "the cancelled batch to end");
    expect(r.state).toBe("cancelled");
    expect(hold.released()).toBe(false);
    expect(await journalKeys(p)).not.toContain("000-alpha.pdf");
    expect(repo.listSourceIds(p.id)).toEqual([]);

    hold.release();
    await within(sourceReadsOutstandingUnder(dir) ?? Promise.resolve(), 30_000, "the abandoned hash to settle");
    const again = await within((await resume(p, h.batchId)).done, 60_000, "the resumed batch");
    expect(again.state).toBe("finished");
    expect(again.counts.failed).toBe(0);
    expect(again.counts.created + again.counts.needsReview).toBe(3);
    expect(repo.listSourceIds(p.id)).toHaveLength(3);
    const keys = await journalKeys(p);
    expect(keys.filter((k) => k === "000-alpha.pdf")).toHaveLength(1);
    expect([...new Set(keys)].sort()).toEqual(["000-alpha.pdf", "001-beta.pdf", "002-gamma.pdf"]);
  }, 120_000);

  it("a lock while a group's copy is held: once the clock fires the batch stops with 'The project was locked during the import; unlock it and resume the batch.'", async () => {
    const p = await project(true);
    const { dir, files } = await pdfFolder();
    const hold = holdAt("copy", files[0]!);
    const h = await start(p, dir);
    await within(hold.reached, 30_000, "the group's copy to be held");
    const key = projectDataKey(repo, p.id)!.key;
    expect(clock.armed()).toBe(0); // no limit before a stop
    const locking = repo.lockProject(p.id);
    expect(clock.armed()).toBe(1);
    clock.fire();
    await within(locking, 30_000, "the lock");
    expect(key.every((b) => b === 0)).toBe(true); // the key is wiped ...
    expect(hold.released()).toBe(false); // ... before the read is released
    const r = await within(h.done, 30_000, "the batch to stop");
    // The lock's path (state "failed", no unexpected error): ProjectLockedError, not an item's failure.
    expect(r.state).toBe("failed");
    expect(r.counts.failed).toBe(0);
    // Exactly one copy per file: the group was not stored again item by item.
    expect(copiesOf(files[0]!)).toBe(1);
    for (const f of files) expect(copiesOf(f)).toBeLessThanOrEqual(1);
    expect(debugNotes.filter((n) => /item by item/u.test(n))).toEqual([]);
    // It stopped on the lock itself (the run's note is the lock's; its record cannot be saved while locked, R706).
    expect(debugNotes.filter((n) => n.startsWith("bulk import stopped:")).map((n) => n.split("\n")[0])).toEqual(["bulk import stopped: kind=ProjectLockedError class=ProjectLockedError"]);
    expect(await pendingMarkers(lib.root)).toBe(0);
    expect(hold.released()).toBe(false);

    hold.release();
    await within(sourceReadsOutstandingUnder(dir) ?? Promise.resolve(), 30_000, "the abandoned copy to settle");
    await repo.unlockProject(p.id, PASS);
    expect(repo.listSourceIds(p.id)).toEqual([]);
    const report = await bulk.batchReport(p.id, h.batchId);
    // The record could not be saved under the lock (R706, R708): shown interrupted, with no other stopping note.
    expect(report.state).toBe("interrupted");
    expect(report.notes.filter((n) => n.startsWith("The import stopped"))).toEqual([]);
    expect(report.notes).not.toContain(FOLDER_SENTENCE);
    const again = await within((await resume(p, h.batchId)).done, 60_000, "the resumed batch");
    expect(again.state).toBe("finished");
    expect(repo.listSourceIds(p.id)).toHaveLength(3);
  }, 120_000);

  it("suspend while a copy is held: after the clock fires the batch is paused and resumable; the held item has no line", async () => {
    const p = await project();
    const { dir, files } = await pdfFolder();
    const hold = holdAt("copy", files[0]!);
    const h = await start(p, dir);
    await within(hold.reached, 30_000, "the copy to be held");
    expect(clock.armed()).toBe(0);
    const suspended = h.suspend();
    expect(clock.armed()).toBe(1);
    await turns();
    clock.fire();
    const r = await within(suspended, 30_000, "the suspend");
    expect(r.state).toBe("paused");
    expect(r.counts.failed).toBe(0);
    expect(hold.released()).toBe(false);
    expect(await journalKeys(p)).toEqual([]);
    expect(repo.listSourceIds(p.id)).toEqual([]);
    expect(await pendingMarkers(lib.root)).toBe(0);
    expect((await bulk.listBatches(p.id))[0]).toMatchObject({ batchId: h.batchId, state: "paused" });
    expect(copiesOf(files[0]!)).toBe(1);

    hold.release();
    await within(sourceReadsOutstandingUnder(dir) ?? Promise.resolve(), 30_000, "the abandoned copy to settle");
    const again = await within((await resume(p, h.batchId)).done, 60_000, "the resumed batch");
    expect(again.state).toBe("finished");
    expect(again.counts.created + again.counts.needsReview).toBe(3);
    expect((await journalKeys(p)).sort()).toEqual(["000-alpha.pdf", "001-beta.pdf", "002-gamma.pdf"]);
  }, 120_000);

  it("a resume while an earlier read of its folder is outstanding stops at once with 'The import stopped because a folder it imports from did not answer; wait until that folder can be reached, then resume the batch to continue.' and reads nothing", async () => {
    const p = await project();
    const { dir, files } = await pdfFolder();
    const hold = holdAt("hash", files[0]!);
    const h = await start(p, dir);
    await within(hold.reached, 30_000, "the hash to be held");
    h.cancel();
    expect((await within(h.done, 30_000, "the cancel")).state).toBe("cancelled");
    expect(sourceReadsOutstandingUnder(dir)).toBeDefined();

    seen = [];
    const r = await within((await resume(p, h.batchId)).done, 30_000, "the resumed batch to stop");
    expect(seen.filter(([, x]) => x.startsWith(`${dir}${sep}`))).toEqual([]); // nothing of the folder was read
    expect(hold.released()).toBe(false);
    expect(r.state).toBe("failed");
    expect(r.counts.failed).toBe(0);
    const report = await bulk.batchReport(p.id, h.batchId);
    expect(report.notes).toContain(FOLDER_SENTENCE);
    expect(repo.listSourceIds(p.id)).toEqual([]);
    expect(await journalKeys(p)).toEqual([]);

    // Once the folder answers, the batch resumes; the sentence goes (it is a stopping note) and each item comes in once.
    hold.release();
    await within(sourceReadsOutstandingUnder(dir) ?? Promise.resolve(), 30_000, "the abandoned hash to settle");
    const again = await within((await resume(p, h.batchId)).done, 60_000, "the batch resumed again");
    expect(again.state).toBe("finished");
    expect(again.counts.created + again.counts.needsReview).toBe(3);
    expect((await bulk.batchReport(p.id, h.batchId)).notes).not.toContain(FOLDER_SENTENCE);
  }, 120_000);

  it("reads held, then released with no stop: the same counts and sources as an unheld run", async () => {
    const plain = await project();
    const held = await project();
    const { dir, files } = await pdfFolder();
    const unheld = await within((await start(plain, dir)).done, 60_000, "the unheld run");

    // Every read of the first file is delayed a few turns, and its metadata is held until released by hand.
    let releaseMeta!: () => void;
    const metaGate = new Promise<void>((r) => (releaseMeta = r));
    let reachMeta!: () => void;
    const metaReached = new Promise<void>((r) => (reachMeta = r));
    onTestFinished(() => releaseMeta());
    letGoBeforeClose.push(() => releaseMeta());
    sourceTest.before = async (step, path) => {
      seen.push([step, path]);
      if (path !== files[0]) return;
      await turns(5);
      if (step === "metadata") {
        reachMeta();
        await metaGate;
      }
    };
    const h = await start(held, dir);
    await within(metaReached, 30_000, "the metadata to be held");
    await turns(10);
    releaseMeta();
    const r = await within(h.done, 60_000, "the held run");
    expect(r.state).toBe(unheld.state);
    expect(r.counts).toEqual(unheld.counts);
    expect(await titlesOf(held)).toEqual(await titlesOf(plain));
    expect(clock.armed()).toBe(0);
    for (const step of ["stat", "realpath", "sniff", "hash", "metadata", "copy"] as const) expect(seen.some(([s, x]) => s === step && x === files[0])).toBe(true);
  }, 120_000);

  it("a 200-item run leaves no abort listener behind on the project's lock stop", async () => {
    const p = await project();
    const { dir } = await pdfFolder(200, "Many");
    const lockStop = repo.lockStopOf(p.id);
    const before = getEventListeners(lockStop, "abort").length;
    const r = await within((await start(p, dir)).done, 110_000, "the 200-item run");
    expect(r.state).toBe("finished");
    expect(r.counts.created + r.counts.needsReview).toBe(200);
    expect(repo.lockStopOf(p.id)).toBe(lockStop);
    expect(getEventListeners(lockStop, "abort").length).toBe(before);
    // R724 M3: every read before the change listens on the run's composite stop (the cancel and the lock), not on the
    // lock stop itself: none is left there either.
    expect(bulkRunTest.atOnce).toBeDefined();
    expect(getEventListeners(bulkRunTest.atOnce!, "abort").length).toBe(0);
  }, 120_000);

  it("a lock asked of a project that is not encrypted lets go of nothing: a held read goes on and the batch finishes (R717)", async () => {
    const p = await project();
    const { dir, files } = await pdfFolder();
    const hold = holdAt("hash", files[0]!);
    const h = await start(p, dir);
    await within(hold.reached, 30_000, "the hash to be held");
    await repo.lockProject(p.id).catch(() => undefined);
    await turns();
    expect(clock.armed()).toBe(0);
    hold.release();
    const r = await within(h.done, 60_000, "the batch");
    expect(r.state).toBe("finished");
    expect(r.counts.created + r.counts.needsReview).toBe(3);
  }, 120_000);
});

/**
 * R721: a cancel still stores the group already in hand (it takes effect between items); a read that STARTS after it,
 * for that group (revalidate's), runs under the stall rule: it is given up only once it has given no answer for
 * SOURCE_STALL_MS. The lock lets go of it at once. (That the group is stored when its reads answer is the existing
 * "cancel after 7 items, resumeBatch …" test of bulk.test.ts, not repeated here.)
 */
describe("a cancel and the group in hand (R721)", () => {
  /** alpha and beta in the folder, gamma in a sub-folder (scanned last): its abandoned read does not mark alpha's folder. */
  async function twoFolders(): Promise<{ dir: string; alpha: string; gamma: string }> {
    const { dir, files } = await pdfFolder(2);
    await mkdir(join(dir, "zz"));
    const gamma = join(dir, "zz", "gamma.pdf");
    await writeFile(gamma, await buildPdf({ title: TITLES[2]!, author: "Ana Souza", lines: [`${TITLES[2]!}.`], extra: "2" }));
    return { dir, alpha: files[0]!, gamma };
  }
  const KEYS = ["000-alpha.pdf", "001-beta.pdf", "zz/gamma.pdf"];

  /**
   * Starts a batch over three files; alpha and beta are queued in the group, and the cancel comes while gamma's stat is
   * held (that read, under way, is let go at once). The run then stores the group in hand: from the cancel on, the
   * first read of alpha (that store's revalidate) is held at the seam.
   */
  async function cancelWithRevalidateHeld(p: Project, dir: string, alpha: string, gamma: string) {
    let release!: () => void;
    let wasReleased = false;
    const gate = new Promise<void>((r) => (release = () => ((wasReleased = true), r())));
    let reach!: (step: SourceStep) => void;
    const reached = new Promise<SourceStep>((r) => (reach = r));
    let releaseGamma!: () => void;
    const gammaGate = new Promise<void>((r) => (releaseGamma = r));
    let reachGamma!: () => void;
    const gammaReached = new Promise<void>((r) => (reachGamma = r));
    let afterCancel = false;
    let holding = false;
    onTestFinished(() => (release(), releaseGamma()));
    letGoBeforeClose.push(() => (release(), releaseGamma()));
    sourceTest.before = async (step, path) => {
      seen.push([step, path]);
      if (!afterCancel && step === "stat" && path === gamma) {
        reachGamma();
        await gammaGate;
        return;
      }
      if (!afterCancel || holding || path !== alpha) return;
      holding = true;
      reach(step);
      await gate;
    };
    const h = await start(p, dir);
    await within(gammaReached, 30_000, "gamma's stat to be held");
    afterCancel = true;
    h.cancel();
    const step = await within(reached, 30_000, "the revalidate read to be held");
    return { h, step, release: () => (release(), releaseGamma()), released: () => wasReleased };
  }

  it("cancel, then the group in hand's revalidate read is held: after the clock fires the batch ends cancelled; no source, no journal line for the item; a resume after release imports it once", async () => {
    const p = await project();
    const { dir, alpha, gamma } = await twoFolders();
    const held = await cancelWithRevalidateHeld(p, dir, alpha, gamma);
    expect(held.step).toBe("realpath");
    const done = { settled: false };
    void held.h.done.then(() => (done.settled = true));
    await turns(5);
    expect(done.settled).toBe(false); // started, and waited for: not let go at once
    expect(clock.armed()).toBe(1);
    clock.fire();
    const r = await within(held.h.done, 30_000, "the cancelled batch to end");
    expect(r.state).toBe("cancelled");
    expect(r.counts.failed).toBe(0);
    expect(held.released()).toBe(false);
    expect(repo.listSourceIds(p.id)).toEqual([]);
    expect(await journalKeys(p)).toEqual([]);
    expect(await pendingMarkers(lib.root)).toBe(0);

    held.release();
    await within(sourceReadsOutstandingUnder(dir) ?? Promise.resolve(), 30_000, "the abandoned read to settle");
    const again = await within((await resume(p, held.h.batchId)).done, 60_000, "the resumed batch");
    expect(again.state).toBe("finished");
    expect(again.counts.failed).toBe(0);
    expect(again.counts.created + again.counts.needsReview).toBe(3);
    const keys = await journalKeys(p);
    expect(keys.filter((k) => k === "000-alpha.pdf")).toHaveLength(1);
    expect([...new Set(keys)].sort()).toEqual(KEYS);
  }, 120_000);

  it("a lock while a revalidate read started after a cancel is held: let go at once", async () => {
    const p = await project(true);
    const { dir, alpha, gamma } = await twoFolders();
    const held = await cancelWithRevalidateHeld(p, dir, alpha, gamma);
    const key = projectDataKey(repo, p.id)!.key;
    await within(repo.lockProject(p.id), 30_000, "the lock");
    expect(key.every((b) => b === 0)).toBe(true);
    // No clock fired: the lock let the read go at once.
    const r = await within(held.h.done, 30_000, "the batch to stop at the lock");
    expect(held.released()).toBe(false);
    // The cancel came first: the batch ends cancelled (the store of the group in hand was let go by the lock, nothing kept).
    expect(r.state).toBe("cancelled");
    expect(r.counts.failed).toBe(0);
    expect(await pendingMarkers(lib.root)).toBe(0);

    held.release();
    await within(sourceReadsOutstandingUnder(dir) ?? Promise.resolve(), 30_000, "the abandoned read to settle");
    await repo.unlockProject(p.id, PASS);
    expect(repo.listSourceIds(p.id)).toEqual([]);
    expect(await journalKeys(p)).toEqual([]);
  }, 120_000);
});

/**
 * R724 I1: the adapters' own scans read each file (the folder walk's listing, lstat and type sniff; the RIS and Zotero
 * desktop adapters' `checkFiles`; Calibre's `realpath` of each book file) before the run sees the item. Each such read
 * goes through `abandonable` with the scan's signal: a cancel lets go of it at once, the batch ends `cancelled`
 * (resumable) before the read is released, and nothing is stored; the project's lock ends it with the lock's own path.
 */
describe("the adapters' scans let go of a held read at a cancel or the lock (R724 I1)", () => {
  const ADAPTER_GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
captureMethods: [manual_upload, refman_import, calibre_import, zotero_import, device_import]
sharing:
  locationMetadata: keep
processing:
  metadata_lookup: []
`;

  interface Made {
    adapter: ImportSourceAdapter;
    /** The scan's read that is held: step, path, and which occurrence of that step on that path. */
    held: [SourceStep, string, number];
    /** Every file of the source lies under it. */
    under: string;
    options?: ImportOptionsInput;
    /** How many items the source has (each imported once), when the case knows it. */
    items?: number;
  }

  const risOf = (files: string[]) =>
    files.map((f, i) => `TY  - JOUR\nTI  - ${TITLES[i] ?? `Paper number ${i}`}\nAU  - Souza, Ana\nPY  - 2020\nL1  - ${f.slice(f.lastIndexOf(sep) + 1)}\nER  - \n`).join("");

  /** R727: a device folder of three PNG photos of the same size (so the scan's duplicate check hashes each). */
  async function deviceFolder(): Promise<{ dir: string; files: string[] }> {
    const dir = join(tmp, "Camera");
    await mkdir(dir);
    const files: string[] = [];
    for (const [i, n] of ["IMG_0001", "IMG_0002", "IMG_0003"].entries()) {
      const f = join(dir, `${n}.png`);
      await writeFile(f, Buffer.concat([tinyPng(), Buffer.from(`photo ${i}`)]));
      files.push(f);
    }
    return { dir, files };
  }
  const device = (step: SourceStep, nth: number, which: "listing" | "file") => async (): Promise<Made> => {
    const { dir, files } = await deviceFolder();
    return { adapter: deviceAdapter(dir), held: [step, which === "listing" ? folderListing(dir) : files[0]!, nth], under: dir, items: 3 };
  };

  const cases: Array<[string, () => Promise<Made>]> = [
    [
      "the run's realpath of the batch's roots (the outside-folder check, before the scan)",
      async () => {
        const { dir } = await pdfFolder();
        return { adapter: folderAdapter(dir), held: ["realpath", folderListing(dir), 1], under: dir, items: 3 };
      },
    ],
    [
      "the ZIP adapter's count of its archive (R729 N2)",
      async () => {
        const dir = join(tmp, "Zips");
        await mkdir(dir);
        const zip = join(dir, "papers.zip");
        await writeFile(zip, buildZip(await Promise.all(TITLES.map(async (t, i) => ({ name: `${i}.pdf`, data: await buildPdf({ title: t, author: "Ana Souza", lines: [`${t}.`] }) })))));
        return { adapter: zipAdapter(zip), held: ["open", zip, 1], under: dir, items: 3 };
      },
    ],
    ["the device adapter's listing of the folder", device("stat", 1, "listing")],
    ["the device adapter's lstat of a photo", device("stat", 1, "file")],
    ["the device adapter's hash of a photo (its duplicate check)", device("hash", 1, "file")],
    ["the device adapter's metadata read of a photo (exiftool)", device("metadata", 1, "file")],
    ["the device adapter's type sniff of a photo", device("sniff", 1, "file")],
    [
      "the folder walk's listing of the folder",
      async () => {
        const { dir } = await pdfFolder();
        // The first listing is the count's (R392); the second is the walk's.
        return { adapter: folderAdapter(dir), held: ["stat", folderListing(dir), 2], under: dir, items: 3 };
      },
    ],
    [
      "the folder walk's lstat of a file",
      async () => {
        const { dir, files } = await pdfFolder();
        return { adapter: folderAdapter(dir), held: ["stat", files[0]!, 1], under: dir, items: 3 };
      },
    ],
    [
      "the folder walk's type sniff of a file",
      async () => {
        const { dir, files } = await pdfFolder();
        return { adapter: folderAdapter(dir), held: ["sniff", files[0]!, 1], under: dir, items: 3 };
      },
    ],
    [
      "the RIS adapter's stat of a linked file",
      async () => {
        const { dir, files } = await pdfFolder();
        const ris = join(dir, "export.ris");
        await writeFile(ris, risOf(files));
        return { adapter: risAdapter(ris), held: ["stat", files[0]!, 1], under: dir, items: 3 };
      },
    ],
    [
      "the RIS adapter's type sniff of a linked file",
      async () => {
        const { dir, files } = await pdfFolder();
        const ris = join(dir, "export.ris");
        await writeFile(ris, risOf(files));
        return { adapter: risAdapter(ris), held: ["sniff", files[0]!, 1], under: dir, items: 3 };
      },
    ],
    [
      "the RIS adapter's read of its export file",
      async () => {
        const { dir, files } = await pdfFolder();
        const ris = join(dir, "export.ris");
        await writeFile(ris, risOf(files));
        return { adapter: risAdapter(ris), held: ["open", ris, 1], under: dir, items: 3 };
      },
    ],
    [
      "the Calibre adapter's copy of its metadata.db",
      async () => {
        const pdf = await buildPdf({ title: "Feeding the City", author: "Ngozi Okafor", lines: ["Feeding the City."] });
        const c = buildCalibreLibrary(join(tmp, "Calibre Library"), { pdf, epub: await buildPdf({ title: "Feeding the City", extra: "epub" }) });
        return { adapter: calibreAdapter(c.dir), held: ["open", c.db, 1], under: c.dir };
      },
    ],
    [
      "the Calibre adapter's realpath of a book file",
      async () => {
        const pdf = await buildPdf({ title: "Feeding the City", author: "Ngozi Okafor", lines: ["Feeding the City."] });
        const c = buildCalibreLibrary(join(tmp, "Calibre Library"), { pdf, epub: await buildPdf({ title: "Feeding the City", extra: "epub" }) });
        return { adapter: calibreAdapter(c.dir), held: ["realpath", c.okaforPdf, 1], under: c.dir };
      },
    ],
    [
      "the Zotero desktop adapter's stat of a stored attachment",
      async () => {
        const linkedDir = join(tmp, "Elsewhere");
        const fx = buildZoteroFixture(join(tmp, "Zotero"), {
          pdf: await buildPdf({ extra: "okafor zotero" }),
          linkedPdf: await buildPdf({ extra: "adebayo linked" }),
          trashedPdf: await buildPdf({ extra: "trashed" }),
          linkedDir,
        });
        return { adapter: zoteroLocalAdapter(fx.dir), held: ["stat", fx.storagePdf, 1], under: tmp, options: { approveOutside: { folders: [linkedDir] } }, items: 5 };
      },
    ],
    [
      "the Zotero desktop adapter's copy of its zotero.sqlite",
      async () => {
        const linkedDir = join(tmp, "Elsewhere");
        const fx = buildZoteroFixture(join(tmp, "Zotero"), {
          pdf: await buildPdf({ extra: "okafor zotero" }),
          linkedPdf: await buildPdf({ extra: "adebayo linked" }),
          trashedPdf: await buildPdf({ extra: "trashed" }),
          linkedDir,
        });
        return { adapter: zoteroLocalAdapter(fx.dir), held: ["open", fx.db, 1], under: tmp, options: { approveOutside: { folders: [linkedDir] } }, items: 5 };
      },
    ],
    [
      "the Zotero desktop adapter's type sniff of a stored attachment",
      async () => {
        const linkedDir = join(tmp, "Elsewhere");
        const fx = buildZoteroFixture(join(tmp, "Zotero"), {
          pdf: await buildPdf({ extra: "okafor zotero" }),
          linkedPdf: await buildPdf({ extra: "adebayo linked" }),
          trashedPdf: await buildPdf({ extra: "trashed" }),
          linkedDir,
        });
        return { adapter: zoteroLocalAdapter(fx.dir), held: ["sniff", fx.storagePdf, 1], under: tmp, options: { approveOutside: { folders: [linkedDir] } }, items: 5 };
      },
    ],
  ];

  it.each(cases)("cancel while %s is held: the batch ends cancelled before the read is released; nothing stored; a resume after release imports each item once", async (_name, make) => {
    const p = await project(false, ADAPTER_GOV);
    const m = await make();
    const hold = holdAt(...m.held);
    const h = await start(p, m.adapter, m.options);
    await within(hold.reached, 30_000, "the scan's read to be held");
    expect(await runOn(h)).toBeUndefined(); // the read is the scan's: the run has not been handed the item yet
    h.cancel();
    const r = await within(h.done, 30_000, "the cancelled batch to end");
    expect(r.state).toBe("cancelled");
    expect(r.counts.failed).toBe(0);
    expect(hold.released()).toBe(false);
    expect(clock.armed()).toBe(0);
    expect(repo.listSourceIds(p.id)).toEqual([]);
    expect(await journalKeys(p)).toEqual([]);
    expect(await pendingMarkers(lib.root)).toBe(0);

    hold.release();
    await within(sourceReadsOutstandingUnder(m.under) ?? Promise.resolve(), 30_000, "the abandoned read to settle");
    const again = await within((await resume(p, h.batchId)).done, 60_000, "the resumed batch");
    expect(again.state).toBe("finished");
    expect(again.counts.failed).toBe(0);
    const keys = await journalKeys(p);
    expect(new Set(keys).size).toBe(keys.length); // each item once
    const stored = again.counts.created + again.counts.needsReview;
    expect(stored).toBeGreaterThan(0);
    expect(repo.listSourceIds(p.id)).toHaveLength(stored);
    if (m.items !== undefined) expect(stored).toBe(m.items);
  }, 120_000);

  it("the project's lock while the folder walk's lstat is held: the batch stops on the lock before the read is released; the key is wiped; nothing stored", async () => {
    const p = await project(true);
    const { dir, files } = await pdfFolder();
    const hold = holdAt("stat", files[0]!, 1);
    const h = await start(p, dir);
    await within(hold.reached, 30_000, "the walk's lstat to be held");
    expect(await runOn(h)).toBeUndefined(); // the walk's read, not the run's
    const key = projectDataKey(repo, p.id)!.key;
    await within(repo.lockProject(p.id), 30_000, "the lock");
    expect(key.every((b) => b === 0)).toBe(true);
    const r = await within(h.done, 30_000, "the batch to stop at the lock");
    expect(hold.released()).toBe(false);
    expect(clock.armed()).toBe(0);
    expect(r.state).toBe("failed");
    expect(r.counts.failed).toBe(0);
    // The lock's own path (its note cannot be saved while the project is locked, R706).
    expect(debugNotes.filter((n) => n.startsWith("bulk import stopped:")).map((n) => n.split("\n")[0])).toEqual(["bulk import stopped: kind=ProjectLockedError class=ProjectLockedError"]);
    expect(await pendingMarkers(lib.root)).toBe(0);

    hold.release();
    await within(sourceReadsOutstandingUnder(dir) ?? Promise.resolve(), 30_000, "the abandoned read to settle");
    await repo.unlockProject(p.id, PASS);
    expect(repo.listSourceIds(p.id)).toEqual([]);
    const again = await within((await resume(p, h.batchId)).done, 60_000, "the resumed batch");
    expect(again.state).toBe("finished");
    expect(again.counts.created + again.counts.needsReview).toBe(3);
  }, 120_000);
});

/**
 * R724 I2: a resumed batch whose folder has a read still outstanding touches NOTHING of that folder (on a stalled drive
 * its listing or the open of the very file would hang before any check could stop it): it stops at once with ruling 5's
 * sentence, resumable. Counted on the real file-system calls, not on the seam.
 */
describe("a resume does not touch a folder with an outstanding read (R724 I2)", () => {
  it("a resume while the folder's hash is outstanding makes no file-system call under the folder and stops with the sentence; after the read settles, a resume imports everything once", async () => {
    const p = await project();
    const { dir, files } = await pdfFolder();
    const hold = holdAt("hash", files[0]!);
    const h = await start(p, dir);
    await within(hold.reached, 30_000, "the hash to be held");
    h.cancel();
    expect((await within(h.done, 30_000, "the cancel")).state).toBe("cancelled");
    expect(sourceReadsOutstandingUnder(dir)).toBeDefined();

    fsCalls.made = [];
    fsCalls.on = true;
    let r;
    try {
      r = await within((await resume(p, h.batchId)).done, 30_000, "the resumed batch to stop");
    } finally {
      fsCalls.on = false;
    }
    const underDir = fsCalls.made.filter((c) => c.slice(c.indexOf(" ") + 1) === dir || c.slice(c.indexOf(" ") + 1).startsWith(`${dir}${sep}`));
    expect(underDir).toEqual([]);
    expect(fsCalls.made.length).toBeGreaterThan(0); // the instrument saw the library's own calls
    expect(hold.released()).toBe(false);
    expect(r.state).toBe("failed");
    expect(r.counts.failed).toBe(0);
    expect((await bulk.batchReport(p.id, h.batchId)).notes).toContain(FOLDER_SENTENCE);
    expect(repo.listSourceIds(p.id)).toEqual([]);

    hold.release();
    await within(sourceReadsOutstandingUnder(dir) ?? Promise.resolve(), 30_000, "the abandoned hash to settle");
    const again = await within((await resume(p, h.batchId)).done, 60_000, "the batch resumed again");
    expect(again.state).toBe("finished");
    expect(again.counts.created + again.counts.needsReview).toBe(3);
    const keys = await journalKeys(p);
    expect([...keys].sort()).toEqual(["000-alpha.pdf", "001-beta.pdf", "002-gamma.pdf"]);
    expect((await bulk.batchReport(p.id, h.batchId)).notes).not.toContain(FOLDER_SENTENCE);
  }, 120_000);
});

/**
 * R727 (2): a fresh start, and a dry run, of a folder with a read still outstanding touch nothing of it: refused with
 * SourceFolderNotAnsweringError before any read; no batch is made, no journal written.
 */
describe("a start or a dry run does not touch a folder with an outstanding read (R727)", () => {
  /** A batch of project `p` cancelled while alpha's hash is held: the folder has an outstanding read. */
  async function stuckFolder(p: Project) {
    const { dir, files } = await pdfFolder();
    const hold = holdAt("hash", files[0]!);
    const h = await start(p, dir);
    await within(hold.reached, 30_000, "the hash to be held");
    h.cancel();
    expect((await within(h.done, 30_000, "the cancel")).state).toBe("cancelled");
    expect(sourceReadsOutstandingUnder(dir)).toBeDefined();
    return { dir, hold };
  }
  const callsUnder = (dir: string) =>
    fsCalls.made.filter((c) => {
      const at = c.slice(c.indexOf(" ") + 1);
      return at === dir || at.startsWith(`${dir}${sep}`);
    });

  it.each([["a new batch", "start"], ["a dry run", "dry"]] as const)("%s of the folder while its read is outstanding is refused with SourceFolderNotAnsweringError, with no file-system call under the folder and nothing made; once it answers, it imports", async (_name, how) => {
    const p = await project();
    const { dir, hold } = await stuckFolder(p);
    const q = await project();
    fsCalls.made = [];
    fsCalls.on = true;
    let err: unknown;
    try {
      err = await (how === "start" ? bulk.startBatch(q.id, folderAdapter(dir)) : bulk.dryRun(q.id, folderAdapter(dir))).then(
        () => undefined,
        (e: unknown) => e,
      );
    } finally {
      fsCalls.on = false;
    }
    expect(err).toBeInstanceOf(SourceFolderNotAnsweringError);
    expect(callsUnder(dir)).toEqual([]);
    expect(await bulk.listBatches(q.id)).toEqual([]);
    expect(repo.listSourceIds(q.id)).toEqual([]);
    expect(hold.released()).toBe(false);

    hold.release();
    await within(sourceReadsOutstandingUnder(dir) ?? Promise.resolve(), 30_000, "the abandoned hash to settle");
    // Once it answers, the same call reads the folder (the instrument sees those calls) and imports.
    fsCalls.made = [];
    fsCalls.on = true;
    try {
      if (how === "dry") expect((await bulk.dryRun(q.id, folderAdapter(dir))).items).toBe(3);
      else {
        const r = await within((await start(q, dir)).done, 60_000, "the new batch");
        expect(r.state).toBe("finished");
        expect(r.counts.created + r.counts.needsReview).toBe(3);
      }
    } finally {
      fsCalls.on = false;
    }
    expect(callsUnder(dir).length).toBeGreaterThan(0);
  }, 120_000);
});

/**
 * R724 I3: a suspend the service withdraws (`handle.resume()`, a library move that was refused) leaves nothing armed:
 * a copy already in flight keeps the stop it started with until it ends, but every copy that starts after the
 * withdrawal runs with no stop, so a file that is merely silent (a cloud file still being fetched) is never cut.
 */
describe("a suspend that is withdrawn leaves nothing armed (R724 I3)", () => {
  it("a copy held, suspend, the suspend withdrawn, the copy released, the next file's copy held: no limit is armed, firing the clock changes nothing, and the batch finishes", async () => {
    const p = await project();
    const { dir, files } = await pdfFolder();
    const gates = new Map<string, { reach: () => void; reached: Promise<void>; release: () => void; gate: Promise<void> }>();
    for (const f of [files[0]!, files[1]!]) {
      let reach!: () => void;
      const reached = new Promise<void>((r) => (reach = r));
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      gates.set(f, { reach, reached, release, gate });
      onTestFinished(() => release());
      letGoBeforeClose.push(() => release());
    }
    sourceTest.before = async (step, path) => {
      seen.push([step, path]);
      const g = step === "copy" ? gates.get(path) : undefined;
      if (!g) return;
      g.reach();
      await g.gate;
    };
    const h = await start(p, dir);
    await within(gates.get(files[0]!)!.reached, 30_000, "alpha's copy to be held");
    expect(clock.armed()).toBe(0);
    void h.suspend();
    expect(clock.armed()).toBe(1); // the suspend arms alpha's copy
    h.resume(); // the service withdraws the suspend (state.ts quiesce, a refused move)
    gates.get(files[0]!)!.release(); // alpha answers: its copy ends, its limit with it
    await within(gates.get(files[1]!)!.reached, 30_000, "beta's copy to be held");
    expect(clock.armed()).toBe(0); // nothing armed: nobody is asking for a stop
    const settled = { done: false };
    void h.done.then(() => (settled.done = true));
    clock.fire();
    await turns(5);
    expect(settled.done).toBe(false); // the batch is still running, beta's copy still waited for
    gates.get(files[1]!)!.release();
    const r = await within(h.done, 60_000, "the batch");
    expect(r.state).toBe("finished");
    expect(r.counts.failed).toBe(0);
    expect(r.counts.created + r.counts.needsReview).toBe(3);
    expect(copiesOf(files[1]!)).toBe(1);
  }, 120_000);
});

/** R724 M1–M5: the reads around the run's own, each pinned by what happens. */
describe("the reads of the run, each pinned (R724 M1–M5)", () => {
  it("M1: a folder that stops answering after its items were queued: the group's store reads none of them and the batch stops with the sentence; a resume once it answers imports each once", async () => {
    const p = await project();
    const { dir, files } = await pdfFolder(2);
    await mkdir(join(dir, "zz"));
    const gamma = join(dir, "zz", "gamma.pdf");
    await writeFile(gamma, await buildPdf({ title: TITLES[2]!, author: "Ana Souza", lines: [`${TITLES[2]!}.`], extra: "2" }));
    // alpha and beta are queued in the group; the walk's lstat of gamma (in a sub-folder) is held meanwhile.
    const hold = holdAt("stat", gamma, 1);
    const h = await start(p, dir);
    await within(hold.reached, 30_000, "gamma's lstat to be held");
    // An earlier read of the folder alpha and beta are in was given up and has not answered.
    let answer!: () => void;
    const probe = new Promise<void>((r) => (answer = r));
    onTestFinished(() => answer());
    letGoBeforeClose.push(() => answer());
    noteAbandonedRead(join(dir, "elsewhere.pdf"), probe);
    seen = [];
    hold.release();
    const r = await within(h.done, 30_000, "the batch to stop");
    // The group's store checked the folder before reading: no read of alpha or beta was started.
    expect(seen.filter(([, x]) => x === files[0] || x === files[1])).toEqual([]);
    expect(r.state).toBe("failed");
    expect(r.counts.failed).toBe(0);
    expect((await bulk.batchReport(p.id, h.batchId)).notes).toContain(FOLDER_SENTENCE);
    expect(repo.listSourceIds(p.id)).toEqual([]);

    answer();
    await within(sourceReadsOutstandingUnder(dir) ?? Promise.resolve(), 30_000, "the folder to answer");
    const again = await within((await resume(p, h.batchId)).done, 60_000, "the resumed batch");
    expect(again.state).toBe("finished");
    expect(again.counts.created + again.counts.needsReview).toBe(3);
    expect((await journalKeys(p)).sort()).toEqual(["000-alpha.pdf", "001-beta.pdf", "zz/gamma.pdf"]);
  }, 120_000);

  /** M2: each read of `prepareFiles` and `importItem` before the change, held, then cancelled. */
  const steps: Array<[string, SourceStep, number, boolean]> = [
    // [name, step, occurrence on the held file (the walk's own lstat and sniff come first), the file is a photo]
    ["the stat", "stat", 2, false],
    ["the realpath", "realpath", 1, false],
    ["the in-library check", "realpath", 2, false],
    ["the type sniff", "sniff", 2, false],
    ["the metadata (sidecars and resolveItem)", "metadata", 1, false],
    ["planProxies' location read", "metadata", 1, true],
  ];
  /** Photos with a location are stored as they are here (no encryption needed). */
  const KEEP_LOCATION_GOV = `${GOV}sharing:
  locationMetadata: keep
`;
  it.each(steps)("M2: cancel while %s is held: the batch ends cancelled before the read is released, no limit armed; a resume imports everything once", async (_name, step, nth, photo) => {
    const p = await project(false, KEEP_LOCATION_GOV);
    const { dir, files } = await pdfFolder();
    let held = files[0]!;
    if (photo) {
      held = join(dir, "000-photo.tif");
      await buildCameraTiff(held);
    }
    const hold = holdAt(step, held, nth);
    const h = await start(p, dir);
    await within(hold.reached, 30_000, "the read to be held");
    // The read is the run's, for this item (not a later read of the file, e.g. the group's store).
    expect(await runOn(h)).toBe(held.slice(dir.length + 1));
    h.cancel();
    const r = await within(h.done, 30_000, "the cancelled batch to end");
    expect(r.state).toBe("cancelled");
    expect(hold.released()).toBe(false);
    expect(clock.armed()).toBe(0);
    expect(repo.listSourceIds(p.id)).toEqual([]);
    expect(await journalKeys(p)).toEqual([]);

    hold.release();
    await within(sourceReadsOutstandingUnder(dir) ?? Promise.resolve(), 30_000, "the abandoned read to settle");
    const again = await within((await resume(p, h.batchId)).done, 60_000, "the resumed batch");
    expect(again.state).toBe("finished");
    expect(again.counts.failed).toBe(0);
    const keys = await journalKeys(p);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toHaveLength(photo ? 4 : 3);
    expect(again.counts.created + again.counts.needsReview).toBe(repo.listSourceIds(p.id).length);
  }, 120_000);

  it("M4: the metadata read is outstanding under the folder the file was FOUND in as well as its real one (a link)", async () => {
    const p = await project();
    const { dir: realDir, files } = await pdfFolder(1, "Real");
    const found = join(tmp, "Found");
    await mkdir(found);
    const link = join(found, "linked.pdf");
    await symlink(files[0]!, link);
    const hold = holdAt("metadata", files[0]!, 1);
    const h = await start(p, found, { approveOutside: { folders: [realDir] } });
    await within(hold.reached, 30_000, "the metadata to be held");
    h.cancel();
    expect((await within(h.done, 30_000, "the cancel")).state).toBe("cancelled");
    expect(sourceFolderOutstanding(join(realDir, "other.pdf"))).toBe(true);
    expect(sourceFolderOutstanding(join(found, "other.pdf"))).toBe(true); // its sidecars are read there
    hold.release();
    await within(sourceReadsOutstandingUnder(tmp) ?? Promise.resolve(), 30_000, "the abandoned read to settle");
    expect(sourceFolderOutstanding(join(found, "other.pdf"))).toBe(false);
  }, 120_000);

  it("M4: planProxies' read is outstanding under the folder of every photo it reads, and a later item in the second folder is refused", async () => {
    const p = await project(false, KEEP_LOCATION_GOV);
    const media = join(tmp, "Media");
    const a = join(media, "A");
    const b = join(media, "B");
    await mkdir(a, { recursive: true });
    await mkdir(b);
    const one = join(a, "one.tif");
    const two = join(b, "two.tif");
    await buildCameraTiff(one);
    await buildCameraTiff(two);
    const later = join(b, "later.pdf");
    await writeFile(later, await buildPdf({ title: TITLES[0]!, author: "Ana Souza", lines: ["x."] }));
    // Adapters with no roots of their own (the run's check of the batch's folders does not apply): the per-file check does.
    // The later batch names another folder as its own (R727 refuses a START whose own folder has a read outstanding).
    const other = join(tmp, "Other");
    await mkdir(other);
    const adapterOf = (items: ScanItem[], location = media): ImportSourceAdapter => ({
      kind: "folder",
      location,
      async *scan(signal) {
        for (const it of items) {
          signal.throwIfAborted();
          yield it;
        }
      },
    });
    const hold = holdAt("metadata", one, 1);
    const h = await start(p, adapterOf([{ key: "pair", files: [{ path: one, mime: "image/tiff", bytes: 1 }, { path: two, mime: "image/tiff", bytes: 1 }] }]));
    await within(hold.reached, 30_000, "planProxies' read to be held");
    h.cancel();
    expect((await within(h.done, 30_000, "the cancel")).state).toBe("cancelled");
    expect(sourceFolderOutstanding(join(b, "x.tif"))).toBe(true);
    // A later item in B (the second photo's folder), while the read is still outstanding: refused before it is read.
    seen = [];
    const h2 = await start(p, adapterOf([{ key: "later", files: [{ path: later, mime: "application/pdf", bytes: 1 }] }], other));
    const r = await within(h2.done, 30_000, "the later batch to stop");
    expect(r.state).toBe("failed");
    expect(seen.filter(([, x]) => x.startsWith(`${b}${sep}`))).toEqual([]);
    expect((await bulk.batchReport(p.id, h2.batchId)).notes).toContain(FOLDER_SENTENCE);
    hold.release();
    await within(sourceReadsOutstandingUnder(tmp) ?? Promise.resolve(), 30_000, "the abandoned read to settle");
    expect(sourceFolderOutstanding(join(b, "x.tif"))).toBe(false);
  }, 120_000);

  it("R729 M3: the run's realpath of a root held and given up: only that root is outstanding, not an approved folder whose realpath answered", async () => {
    const p = await project();
    const { dir } = await pdfFolder();
    const approved = join(tmp, "Approved");
    await mkdir(approved);
    await rememberApprovedFolders(lib, [approved]);
    const hold = holdAt("realpath", folderListing(dir), 1);
    const h = await start(p, dir);
    await within(hold.reached, 30_000, "the roots' realpath to be held");
    h.cancel();
    expect((await within(h.done, 30_000, "the cancel")).state).toBe("cancelled");
    expect(sourceFolderOutstanding(join(dir, "other.pdf"))).toBe(true);
    expect(sourceReadsOutstandingUnder(approved)).toBeUndefined();
    hold.release();
    await within(sourceReadsOutstandingUnder(tmp) ?? Promise.resolve(), 30_000, "the abandoned read to settle");
  }, 120_000);

  /** M5: two batches; the second's item has the same DOI as the first's source, so it is merged: its file is added in the change. */
  async function mergeSetup(link: boolean) {
    const p = await project();
    const dir = join(tmp, "Merge");
    await mkdir(dir);
    const first = join(dir, "first.pdf");
    const second = join(dir, "second.pdf");
    await writeFile(first, await buildPdf({ title: TITLES[0]!, author: "Ana Souza", lines: ["first."], extra: "first" }));
    await writeFile(second, await buildPdf({ title: TITLES[0]!, author: "Ana Souza", lines: ["second."], extra: "second" }));
    const meta = referenceMetadata({ type: "article-journal", title: TITLES[0]!, doi: "10.5555/ao.fr780.1", issued: "2020" });
    const adapterOf = (key: string, path: string): ImportSourceAdapter => ({
      kind: "folder",
      location: dir,
      roots: [dir],
      async *scan() {
        yield { key, files: [{ path, mime: "application/pdf", bytes: 1 }], referenceMetadata: meta };
      },
    });
    const r1 = await within((await start(p, adapterOf("first", first))).done, 60_000, "the first batch");
    expect(r1.counts.created + r1.counts.needsReview).toBe(1);
    const [sourceId] = repo.listSourceIds(p.id);
    const adapter = adapterOf("second", second);
    // The merge's read inside the change: the hash (the second hash of the file; the first is before the change), or
    // for a link, the linked file's stat (the second stat).
    const hold = link ? holdAt("stat", second, 2) : holdAt("hash", second, 2);
    const h = await start(p, adapter, { duplicates: "merge", ...(link ? { fileHandling: "link" as const } : {}) });
    await within(hold.reached, 30_000, "the merge's read to be held");
    const originals = async () => (await repo.getSource(p.id, sourceId!)).assets.filter((x) => x.role === "original").length;
    return { p, h, hold, adapter, originals, dir };
  }

  it.each([
    ["the merge hash (addFiles)", false],
    ["linkedAsset's stat of a linked file", true],
  ])("M5: %s held inside the change, then a cancel: the limit is armed, and the read that answers after the stop finishes the merge", async (_name, link) => {
    const m = await mergeSetup(link);
    expect(clock.armed()).toBe(0);
    m.h.cancel();
    expect(clock.armed()).toBe(1);
    const settled = { done: false };
    void m.h.done.then(() => (settled.done = true));
    await turns(5);
    expect(settled.done).toBe(false); // inside the change: not let go at once
    m.hold.release();
    const r = await within(m.h.done, 60_000, "the batch");
    expect(r.state).toBe("cancelled");
    expect(r.counts.merged).toBe(1);
    expect(await m.originals()).toBe(2);
    expect(clock.armed()).toBe(0);
  }, 120_000);

  it.each([
    ["the merge hash (addFiles)", false],
    ["linkedAsset's stat of a linked file", true],
  ])("M5: %s held inside the change, then a cancel: given up once the clock fires; nothing added, no marker; a resume after release merges once", async (_name, link) => {
    const m = await mergeSetup(link);
    m.h.cancel();
    expect(clock.armed()).toBe(1);
    clock.fire();
    const r = await within(m.h.done, 30_000, "the batch to end");
    expect(r.state).toBe("cancelled");
    expect(r.counts.failed).toBe(0);
    expect(m.hold.released()).toBe(false);
    expect(await m.originals()).toBe(1);
    expect(await pendingMarkers(lib.root)).toBe(0);

    m.hold.release();
    await within(sourceReadsOutstandingUnder(m.dir) ?? Promise.resolve(), 30_000, "the abandoned read to settle");
    const again = await within((await resume(m.p, m.h.batchId, m.adapter)).done, 60_000, "the resumed batch");
    expect(again.state).toBe("finished");
    expect(again.counts.merged).toBe(1);
    expect(await m.originals()).toBe(2);
  }, 120_000);
});

/**
 * R729 N1: a reference-manager export links files anywhere on the Mac. A linked file outside the batch's own folders
 * whose read was given up and is still outstanding is not read again by a resume (its scan's stat would be a second
 * stuck read on the same dead folder): the batch stops with ruling 5's sentence, resumable.
 */
describe("a file linked from outside the batch's folders is not read again while its read is outstanding (R729 N1)", () => {
  const REFMAN_GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
captureMethods: [manual_upload, refman_import]
processing:
  metadata_lookup: []
`;

  it("a RIS batch whose linked file outside the export's folder is held, cancelled, then resumed while the read is outstanding: the batch stops with the sentence and that file is not read again; after it settles a resume imports each item once", async () => {
    const p = await project(false, REFMAN_GOV);
    const { dir: elsewhere, files } = await pdfFolder(3, "Elsewhere");
    const exportDir = join(tmp, "Export");
    await mkdir(exportDir);
    const ris = join(exportDir, "export.ris");
    await writeFile(ris, files.map((f, i) => `TY  - JOUR\nTI  - ${TITLES[i]}\nAU  - Souza, Ana\nPY  - 2020\nL1  - ${f}\nER  - \n`).join(""));
    const hold = holdAt("stat", files[0]!, 1);
    const h = await start(p, risAdapter(ris), { approveOutside: { folders: [elsewhere] } });
    await within(hold.reached, 30_000, "the scan's stat of the linked file to be held");
    expect(await runOn(h)).toBeUndefined(); // the scan's stat (checkFiles), not the run's
    h.cancel();
    expect((await within(h.done, 30_000, "the cancel")).state).toBe("cancelled");
    expect(sourceFolderOutstanding(files[0]!)).toBe(true);

    seen = [];
    fsCalls.made = [];
    fsCalls.on = true;
    let r;
    try {
      r = await within((await resume(p, h.batchId)).done, 30_000, "the resumed batch to stop");
    } finally {
      fsCalls.on = false;
    }
    expect(seen.filter(([, x]) => x.startsWith(`${elsewhere}${sep}`))).toEqual([]); // no second read at the seam
    expect(fsCalls.made.filter((c) => c.slice(c.indexOf(" ") + 1).startsWith(`${elsewhere}${sep}`))).toEqual([]); // nor a real call
    expect(hold.released()).toBe(false);
    expect(r.state).toBe("failed");
    expect(r.counts.failed).toBe(0);
    expect((await bulk.batchReport(p.id, h.batchId)).notes).toContain(FOLDER_SENTENCE);
    expect(repo.listSourceIds(p.id)).toEqual([]);
    expect(await journalKeys(p)).toEqual([]);

    hold.release();
    await within(sourceReadsOutstandingUnder(elsewhere) ?? Promise.resolve(), 30_000, "the abandoned stat to settle");
    const again = await within((await resume(p, h.batchId)).done, 60_000, "the batch resumed again");
    expect(again.state).toBe("finished");
    expect(again.counts.failed).toBe(0);
    expect(again.counts.created + again.counts.needsReview).toBe(3);
    expect(repo.listSourceIds(p.id)).toHaveLength(3);
    const keys = await journalKeys(p);
    expect(new Set(keys).size).toBe(3);
    expect(keys).toHaveLength(3);
    expect((await bulk.batchReport(p.id, h.batchId)).notes).not.toContain(FOLDER_SENTENCE);
  }, 120_000);
});

/**
 * R729 N2: unpacking a ZIP (yauzl, into the batch's work folder) is one scan read, let go at once at a cancel or the
 * project's lock. When the abandoned unpacking answers late, or fails late, whatever it wrote into the work folder is
 * removed, and nothing of it reaches the library.
 */
describe("unpacking a ZIP lets go at a cancel or the lock (R729 N2)", () => {
  async function zipOf(n: number): Promise<string> {
    const dir = join(tmp, "Zips");
    await mkdir(dir, { recursive: true });
    const zip = join(dir, "papers.zip");
    const entries = await Promise.all(Array.from({ length: n }, async (_, i) => ({ name: `${i}.pdf`, data: await buildPdf({ title: TITLES[i]!, author: "Ana Souza", lines: [`${TITLES[i]}.`] }) })));
    await writeFile(zip, buildZip(entries));
    return zip;
  }
  /** What this batch has in the library's work folder (`<Library>/.tmp/batch-<id>…`) and, FR-826, in the app's private folder (an encrypted project's). */
  const workLeft = async (batchId: string) =>
    [...(await readdir(join(lib.root, ".tmp")).catch(() => [] as string[])), ...(await readdir(temp.copies()).catch(() => [] as string[]))].filter((n) => n.startsWith(`batch-${batchId}`));

  it.each([
    ["three PDFs", 3],
    ["an empty archive (its late unpacking answers)", 0],
  ])("cancel while a ZIP batch's unpacking of %s is held: the batch ends cancelled before release; after release nothing of the batch is left in the work folder; a resume imports each entry once", async (_name, n) => {
    const p = await project();
    const zip = await zipOf(n);
    const hold = holdAt("open", zip, 2); // the first "open" is the count's
    const h = await start(p, zipAdapter(zip));
    await within(hold.reached, 30_000, "the unpacking to be held");
    expect(await runOn(h)).toBeUndefined();
    h.cancel();
    const r = await within(h.done, 30_000, "the cancelled batch to end");
    expect(r.state).toBe("cancelled");
    expect(r.counts.failed).toBe(0);
    expect(hold.released()).toBe(false);
    expect(clock.armed()).toBe(0);
    expect(repo.listSourceIds(p.id)).toEqual([]);
    expect(await journalKeys(p)).toEqual([]);

    hold.release();
    await within(sourceReadsOutstandingUnder(dirname(zip)) ?? Promise.resolve(), 30_000, "the abandoned unpacking to settle");
    expect(await workLeft(h.batchId)).toEqual([]);
    expect(repo.listSourceIds(p.id)).toEqual([]);
    const again = await within((await resume(p, h.batchId)).done, 60_000, "the resumed batch");
    expect(again.state).toBe("finished");
    expect(again.counts.failed).toBe(0);
    expect(again.counts.created + again.counts.needsReview).toBe(n);
    expect(repo.listSourceIds(p.id)).toHaveLength(n);
    const keys = await journalKeys(p);
    expect(keys).toHaveLength(n);
    expect(new Set(keys).size).toBe(n);
    expect(await workLeft(h.batchId)).toEqual([]);
  }, 120_000);

  it("the project's lock while a ZIP batch's unpacking is held (encrypted project): the batch stops on the lock before release; the key is wiped; nothing stored; after release nothing is left in the work folder; a resume after the unlock imports each entry once", async () => {
    const p = await project(true);
    const zip = await zipOf(3);
    const hold = holdAt("open", zip, 2);
    const h = await start(p, zipAdapter(zip));
    await within(hold.reached, 30_000, "the unpacking to be held");
    const key = projectDataKey(repo, p.id)!.key;
    await within(repo.lockProject(p.id), 30_000, "the lock");
    expect(key.every((b) => b === 0)).toBe(true);
    const r = await within(h.done, 30_000, "the batch to stop at the lock");
    expect(hold.released()).toBe(false);
    expect(clock.armed()).toBe(0);
    expect(r.state).toBe("failed");
    expect(r.counts.failed).toBe(0);
    // The lock's own path (its note cannot be saved while the project is locked, R706), never "unreadable".
    expect(debugNotes.filter((x) => x.startsWith("bulk import stopped:")).map((x) => x.split("\n")[0])).toEqual(["bulk import stopped: kind=ProjectLockedError class=ProjectLockedError"]);
    expect(await pendingMarkers(lib.root)).toBe(0);

    hold.release();
    await within(sourceReadsOutstandingUnder(dirname(zip)) ?? Promise.resolve(), 30_000, "the abandoned unpacking to settle");
    expect(await workLeft(h.batchId)).toEqual([]);
    await repo.unlockProject(p.id, PASS);
    expect(repo.listSourceIds(p.id)).toEqual([]);
    const again = await within((await resume(p, h.batchId)).done, 60_000, "the resumed batch");
    expect(again.state).toBe("finished");
    expect(again.counts.failed).toBe(0);
    expect(again.counts.created + again.counts.needsReview).toBe(3);
    const keys = await journalKeys(p);
    expect(new Set(keys).size).toBe(3);
    expect(keys).toHaveLength(3);
  }, 120_000);
});
