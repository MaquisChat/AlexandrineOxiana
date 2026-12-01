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
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { MockAgent } from "undici";
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import type { Project } from "@ao/core";
import { buildPdf } from "../../../../../tests/fixtures/generate.mjs";
import { KeyRing } from "../../crypto/keys.js";
import type { Deps } from "../../deps.js";
import { shutdownExtractors } from "../../extract/index.js";
import { sourceReadsOutstandingUnder, sourceTest, type SourceClock, type SourceStep } from "../../fs/source-stop.js";
import { IndexHandle } from "../../index/db.js";
import { createIndexSink } from "../../index/sink.js";
import { createLibrary, type Library } from "../../library.js";
import { HttpClient } from "../../lookup/index.js";
import type { Repo } from "../../repo/repo.js";
import { projectDataKey } from "../../repo/repo.js";
import { openTestRepo } from "../../repo/testing.js";
import { pendingMarkers } from "../../repo/txn.js";
import { batchDirs, readJournal } from "./batch.js";
import { createBulkImport, folderAdapter, type BatchHandle, type BulkImport } from "./index.js";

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
function holdAt(step: SourceStep, path: string): { reached: Promise<void>; release: () => void; released: () => boolean } {
  let release!: () => void;
  let wasReleased = false;
  const gate = new Promise<void>((r) => (release = () => ((wasReleased = true), r())));
  let reach!: () => void;
  const reached = new Promise<void>((r) => (reach = r));
  sourceTest.before = async (st, p) => {
    seen.push([st, p]);
    if (st !== step || p !== path) return;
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

async function project(encrypted = false): Promise<Project> {
  const { project: p } = await repo.createProject({
    name: `P${Math.random().toString(36).slice(2, 7)}`,
    governanceYaml: encrypted ? ENC_GOV : GOV,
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

async function start(p: Project, dir: string): Promise<BatchHandle> {
  const h = await bulk.startBatch(p.id, folderAdapter(dir));
  runs.push(h);
  return h;
}

async function resume(p: Project, batchId: string): Promise<BatchHandle> {
  const h = await bulk.resumeBatch(p.id, batchId);
  runs.push(h);
  return h;
}

async function journalKeys(p: Project): Promise<string[]> {
  const [d] = await batchDirs(repo, p.id);
  return (await readJournal(repo, p.id, `imports/${d!.name}`)).map((l) => l.key);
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
