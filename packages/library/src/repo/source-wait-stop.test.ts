/**
 * FR-783 (R735): a change that waits on a silent source can be ended on request. `stopSourceWait(id)` asks the RUNNING
 * turn to end, by the lock's own mechanism (`askRunningTurnToEnd`), with the reason SourceWaitStoppedError, and only when
 * `id` is that turn's wait: a stale id stops nothing. Round 19's rule is unchanged (no give-up without a stop, never
 * before SOURCE_STALL_MS without an answer); since ruling 1 (a) the limit is counted from the file's LAST ANSWER, so a
 * stop asked after a long silence lets the file go at once (a 0-ms timer). Each caller then takes its existing path:
 * attach answers with the folder sentence, Bulk Import stops the batch resumable with R715's sentence, a watched folder
 * goes on watching and says it is not answering.
 *
 * The copy is held at the seam `sourceTest.before`; the silence runs on a virtual `sourceTest.waitClock`, the stall
 * limit on a manual `sourceTest.clock` that records the time each timer was armed for. Every hold is released in
 * `onTestFinished` and before `afterEach` stops or closes anything (R706).
 */
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { newId, type Project } from "@ao/core";
import { MockAgent } from "undici";
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { buildPdf } from "../../../../tests/fixtures/generate.mjs";
import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { walk } from "../export/test-kit.js";
import { shutdownExtractors } from "../extract/index.js";
import { SOURCE_STALL_MS, SourceAbandonedError, SourceWaitStoppedError, sourceReadsOutstandingUnder, sourceTest, withSourceStop, type SourceClock, type SourceStep, type WaitClock } from "../fs/source-stop.js";
import { createAttach } from "../import/attach.js";
import { createBulkImport, folderAdapter, type BatchHandle, type BulkImport } from "../import/bulk/index.js";
import { WATCH_REASONS, watchFolder, withProvider, type FolderWatch, type WatchEvent } from "../import/watch.js";
import { IndexHandle } from "../index/db.js";
import { createIndexSink } from "../index/sink.js";
import { createLibrary, type Library } from "../library.js";
import { HttpClient } from "../lookup/index.js";
import { projectDataKey, type Repo } from "./repo.js";
import type { SourceWait } from "./state.js";
import { openTestRepo } from "./testing.js";
import { pendingMarkers } from "./txn.js";

const GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
captureMethods: [manual_upload]
processing:
  metadata_lookup: []
`;
const STORE = { action: "store" as const, store: { identifiable: false, hasLocation: false } };
const NOT_ANSWERING = "The folder did not answer. Try again when it is reachable.";
const FOLDER_SENTENCE = "The import stopped because a folder it imports from did not answer; wait until that folder can be reached, then resume the batch to continue.";
const WATCH_NOT_ANSWERING = withProvider(WATCH_REASONS.notAnswering, null);

/** A clock whose armed timers run only on `fire()`; `lastMs` is the time the latest timer was armed for. */
function manualClock(): SourceClock & { fire(): void; armed(): number; lastMs(): number | undefined } {
  const timers = new Map<number, () => void>();
  let n = 0;
  let last: number | undefined;
  return {
    setTimeout(fn, ms) {
      timers.set(++n, fn);
      last = ms;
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
    lastMs: () => last,
  };
}

/** A wait clock with virtual time: `advance(ms)` moves `now()` and runs every timer whose time has come, in order. */
function virtualWaitClock(): WaitClock & { advance(ms: number): void } {
  let now = 0;
  let n = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    setTimeout(fn, ms) {
      timers.set(++n, { at: now + ms, fn });
      return n;
    },
    clearTimeout(h) {
      timers.delete(h as number);
    },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = Math.max(now, due[1].at);
        due[1].fn();
      }
      now = end;
    },
  };
}

let tmp: string;
let lib: Library;
let ring: KeyRing;
let repo: Repo;
let handle: IndexHandle;
let agent: MockAgent;
let http: HttpClient;
let clock: ReturnType<typeof manualClock>;
let wclock: ReturnType<typeof virtualWaitClock>;
let calls: Array<[SourceWait | undefined, "given-up" | undefined]>;
/** Every read the seam saw, in order. */
let seen: Array<[SourceStep, string]>;
/** step + "\0" + path → the gate a read of that file at that step waits on. */
const holds = new Map<string, { reach: () => void; gate: Promise<void> }>();
/** Holds let go before `afterEach` stops or closes anything (R706). */
const letGoBeforeClose: Array<() => void> = [];
const runs: BatchHandle[] = [];
const watches: FolderWatch[] = [];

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
  tmp = await realpath(await mkdtemp(join(tmpdir(), "ao-source-wait-stop-")));
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  handle = new IndexHandle(lib.root);
  repo = await openTestRepo(lib, ring, { scryptN: 2 ** 10, actor: "tester", index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
  agent = new MockAgent();
  agent.disableNetConnect();
  http = new HttpClient({ libraryRoot: lib.root, dispatcher: agent, sleep: async () => {}, maxRetries: 0 });
  clock = manualClock();
  wclock = virtualWaitClock();
  sourceTest.clock = clock;
  sourceTest.waitClock = wclock;
  seen = [];
  holds.clear();
  sourceTest.before = async (step, path) => {
    seen.push([step, path]);
    const h = holds.get(`${step}\0${path}`);
    if (!h) return;
    h.reach();
    await h.gate;
  };
  calls = [];
  const off = repo.onSourceWait((w, ended) => calls.push([w, ended]));
  onTestFinished(off);
});
afterEach(async () => {
  for (const r of letGoBeforeClose.splice(0)) r();
  for (const h of runs.splice(0)) {
    h.cancel();
    await within(h.done.catch(() => undefined), 30_000, "a test's run to end");
  }
  await Promise.all(watches.splice(0).map((w) => w.stop()));
  await within(sourceReadsOutstandingUnder(tmp) ?? Promise.resolve(), 30_000, "the abandoned reads to settle");
  sourceTest.before = undefined;
  sourceTest.clock = undefined;
  sourceTest.waitClock = undefined;
  await agent.close();
  handle.close();
  await lib.close();
  ring.clear();
  await rm(tmp, { recursive: true, force: true });
});
afterAll(async () => {
  await shutdownExtractors();
});

/** Holds the read of `path` at `step`: `reached` once it waits there; `release` lets it go (also at the test's end). */
function holdAt(step: SourceStep, path: string): { reached: Promise<void>; release: () => void; released: () => boolean } {
  let release!: () => void;
  let wasReleased = false;
  const gate = new Promise<void>((r) => (release = () => ((wasReleased = true), r())));
  let reach!: () => void;
  const reached = new Promise<void>((r) => (reach = r));
  holds.set(`${step}\0${path}`, { reach, gate });
  onTestFinished(() => release());
  letGoBeforeClose.push(() => release());
  return { reached, release: () => release(), released: () => wasReleased };
}

/** Rejects (a failure bound only) if `p` does not settle within `ms`. */
async function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([p, new Promise<never>((_, rej) => (t = setTimeout(() => rej(new Error(`${what} did not happen within ${ms} ms`)), ms)))]);
  } finally {
    clearTimeout(t);
  }
}

async function until(cond: () => boolean | Promise<boolean>, what: string, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

const turns = async (n = 3) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};
const errOf = (p: Promise<unknown>) =>
  p.then(
    () => "resolved" as const,
    (e: unknown) => e,
  );
const settledFlag = (p: Promise<unknown>) => {
  const s = { settled: false };
  p.then(
    () => (s.settled = true),
    () => (s.settled = true),
  );
  return s;
};
const noTemp = (paths: string[]) => paths.filter((x) => /\.tmp-/u.test(x));
const lastCall = () => calls[calls.length - 1];

async function project(encrypted = false): Promise<Project> {
  return (
    await repo.createProject({
      name: `P${Math.random().toString(36).slice(2, 7)}`,
      governanceYaml: GOV,
      encryption: encrypted ? { enabled: true, passphrase: "a long passphrase" } : { enabled: false },
    })
  ).project;
}

async function put(name: string, title: string, folder = "Share"): Promise<string> {
  const p = join(tmp, folder, name);
  await mkdir(dirname(p), { recursive: true });
  await writeFile(p, await buildPdf({ title, author: "Ana Souza", lines: [`${title}.`] }));
  return p;
}

/** The project's audit lines (an unencrypted project's are plain JSON). */
async function auditCount(p: Project): Promise<number> {
  const dir = join(lib.root, repo.getProject(p.id).folder, "audit");
  let n = 0;
  for (const f of await readdir(dir)) n += (await readFile(join(dir, f), "utf8")).split("\n").filter((l) => l.trim()).length;
  return n;
}

/** A change of `p` that copies `file` into the project; its copy is held at the seam. */
function heldCopyChange(p: Project, file: string, name = "copied.bin"): { change: Promise<unknown>; hold: ReturnType<typeof holdAt> } {
  const hold = holdAt("copy", file);
  const change = errOf(repo.mutate(p.id, STORE, (tx) => tx.copyFile(file, `${repo.getProject(p.id).folder}/${name}`)));
  return { change, hold };
}

describe("a change that waits on a silent source can be stopped (FR-783)", () => {
  it("stopSourceWait(id) after 31 s of silence: the change rejects SourceAbandonedError with a SourceWaitStoppedError reason once the stall clock fires its 0-ms timer; no temporary file, no marker, no new audit line; the hold is not yet released; the next turn runs", async () => {
    const p = await project();
    const file = await put("paper.pdf", "A paper that went quiet");
    const audit = await auditCount(p);
    const { change, hold } = heldCopyChange(p, file);
    await within(hold.reached, 10_000, "the copy to reach the seam");
    wclock.advance(31_000);
    const wait = repo.sourceWait();
    expect(wait).toMatchObject({ projectId: p.id, path: file, stopping: false });
    expect(clock.armed()).toBe(0);
    expect(repo.stopSourceWait(wait!.id)).toBe(true);
    expect(clock.armed()).toBe(1);
    expect(clock.lastMs()).toBe(0); // counted from the last answer (ruling 1 a): 31 s are already past
    expect(repo.sourceWait()).toMatchObject({ id: wait!.id, stopping: true });
    clock.fire();
    const err = await within(change, 10_000, "the change to end");
    expect(err).toBeInstanceOf(SourceAbandonedError);
    expect((err as SourceAbandonedError).reason).toBeInstanceOf(SourceWaitStoppedError);
    expect((err as SourceAbandonedError).reason).toMatchObject({ name: "SourceWaitStoppedError", message: "Waiting for a file was stopped." });
    expect(hold.released()).toBe(false);
    expect(noTemp(await walk(lib.root))).toEqual([]);
    expect(await pendingMarkers(lib.root)).toBe(0);
    expect(await auditCount(p)).toBe(audit);
    expect(lastCall()).toEqual([undefined, "given-up"]);
    expect(repo.sourceWait()).toBeUndefined();
    expect(await within(repo.mutate(p.id, STORE, async () => "next"), 10_000, "the next turn")).toBe("next");
    expect(hold.released()).toBe(false);
  });

  it("after 10 s of silence: the timer armed is the remaining 20 000 ms", async () => {
    const p = await project();
    const file = await put("paper.pdf", "A paper quiet for ten seconds");
    const ctl = new AbortController();
    const hold = holdAt("copy", file);
    const change = errOf(withSourceStop(ctl.signal, () => repo.mutate(p.id, STORE, (tx) => tx.copyFile(file, `${repo.getProject(p.id).folder}/c.bin`))));
    await within(hold.reached, 10_000, "the copy to reach the seam");
    wclock.advance(10_000);
    expect(repo.sourceWait()).toBeUndefined(); // not yet 30 s
    ctl.abort(new Error("the caller's own stop"));
    expect(clock.armed()).toBe(1);
    expect(clock.lastMs()).toBe(20_000);
    clock.fire();
    expect(await within(change, 10_000, "the change")).toBeInstanceOf(SourceAbandonedError);
  });

  it("a stale id (that turn has ended and the next one waits) answers false and arms nothing", async () => {
    const p = await project();
    const file = await put("paper.pdf", "The first paper");
    const { change, hold } = heldCopyChange(p, file);
    await within(hold.reached, 10_000, "the first copy to reach the seam");
    wclock.advance(SOURCE_STALL_MS);
    const stale = repo.sourceWait()!.id;
    // The next turn is queued behind it, then runs once the first ends: its own copy is silent and reports its own wait.
    const second = await put("second.pdf", "The second paper");
    const nextHold = holdAt("copy", second);
    let nextStop: AbortSignal | undefined;
    const next = errOf(
      repo.mutate(p.id, STORE, (tx) => {
        nextStop = tx.sourceStop();
        return tx.copyFile(second, `${repo.getProject(p.id).folder}/second.bin`);
      }),
    );
    hold.release();
    expect(await within(change, 10_000, "the first change")).not.toBeInstanceOf(Error);
    await within(nextHold.reached, 10_000, "the next turn's copy to reach the seam");
    wclock.advance(SOURCE_STALL_MS);
    const own = repo.sourceWait();
    expect(own).toMatchObject({ projectId: p.id, path: second, stopping: false });
    expect(own!.id).not.toBe(stale);
    expect(repo.stopSourceWait(stale)).toBe(false);
    expect(nextStop).toBeDefined();
    expect(nextStop!.aborted).toBe(false);
    expect(clock.armed()).toBe(0);
    expect(repo.sourceWait()).toMatchObject({ id: own!.id, stopping: false });
    expect(repo.stopSourceWait("no-such-wait")).toBe(false);
    expect(nextStop!.aborted).toBe(false);
    // Its own id ends it.
    expect(repo.stopSourceWait(own!.id)).toBe(true);
    expect(nextStop!.aborted).toBe(true);
    expect(clock.armed()).toBe(1);
    clock.fire();
    const err = await within(next, 10_000, "the next change to end");
    expect(err).toBeInstanceOf(SourceAbandonedError);
    expect((err as SourceAbandonedError).reason).toBeInstanceOf(SourceWaitStoppedError);
    expect(nextHold.released()).toBe(false);
  });

  it("a lock with a key while a wait is reported: re-emitted with stopping true; on give-up, ended 'given-up'", async () => {
    const p = await project(true);
    const file = await put("paper.pdf", "A secret paper");
    const { change, hold } = heldCopyChange(p, file);
    await within(hold.reached, 10_000, "the copy to reach the seam");
    wclock.advance(SOURCE_STALL_MS);
    const wait = repo.sourceWait()!;
    expect(wait.stopping).toBe(false);
    const key = projectDataKey(repo, p.id)!.key;
    const locking = repo.lockProject(p.id);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual([{ ...wait, stopping: true }, undefined]);
    expect(clock.lastMs()).toBe(0);
    clock.fire();
    await within(locking, 10_000, "the lock");
    expect(key.every((b) => b === 0)).toBe(true);
    expect(lastCall()).toEqual([undefined, "given-up"]);
    expect(await change).toBeInstanceOf(SourceAbandonedError);
    expect(hold.released()).toBe(false);
  });

  it("a lock of a project that is not encrypted: stopping stays false (R717)", async () => {
    const p = await project();
    const file = await put("paper.pdf", "A plain paper");
    const { change, hold } = heldCopyChange(p, file);
    await within(hold.reached, 10_000, "the copy to reach the seam");
    wclock.advance(SOURCE_STALL_MS);
    const locking = repo.lockProject(p.id); // waits for the change in progress (R379), arming nothing (R717)
    await turns();
    expect(calls).toHaveLength(1);
    expect(repo.sourceWait()).toMatchObject({ stopping: false });
    expect(clock.armed()).toBe(0);
    hold.release();
    expect(await within(change, 10_000, "the change")).not.toBeInstanceOf(Error);
    await within(locking, 10_000, "the lock");
    expect(lastCall()).toEqual([undefined, undefined]);
  });

  it("the library's close: the listener's last call is undefined before close() resolves", async () => {
    const p = await project();
    const file = await put("paper.pdf", "A paper at the close");
    const { change, hold } = heldCopyChange(p, file);
    await within(hold.reached, 10_000, "the copy to reach the seam");
    wclock.advance(SOURCE_STALL_MS);
    const wait = repo.sourceWait()!;
    const closing = lib.close();
    let atClose: typeof calls | undefined;
    void closing.then(() => (atClose = [...calls]));
    expect(lastCall()).toEqual([{ ...wait, stopping: true }, undefined]);
    clock.fire();
    await within(closing, 10_000, "the close");
    expect(atClose![atClose!.length - 1]![0]).toBeUndefined();
    expect(repo.sourceWait()).toBeUndefined();
    expect(await change).toBeInstanceOf(SourceAbandonedError);
    expect(hold.released()).toBe(false);
  });

  it("attach: a copy given up by stopSourceWait answers failed 'The folder did not answer. Try again when it is reachable.'", async () => {
    const p = await project();
    const path = await put("paper.pdf", "A dropped paper that went quiet");
    const hold = holdAt("copy", path);
    const outcome = createAttach({ repo, http }).attachFiles(p.id, [path]);
    const s = settledFlag(outcome);
    await within(hold.reached, 20_000, "the copy to reach the seam");
    wclock.advance(SOURCE_STALL_MS);
    const wait = repo.sourceWait()!;
    expect(wait).toMatchObject({ projectId: p.id, path, stopping: false });
    expect(repo.stopSourceWait(wait.id)).toBe(true);
    await turns();
    expect(s.settled).toBe(false);
    clock.fire();
    expect(await within(outcome, 10_000, "the attach to answer")).toEqual([{ path, outcome: "failed", reason: NOT_ANSWERING }]);
    expect(repo.listSourceIds(p.id)).toEqual([]);
    expect(await pendingMarkers(lib.root)).toBe(0);
    expect(hold.released()).toBe(false);
  });

  it("Bulk Import: a group copy given up by stopSourceWait stops the batch with the R715 sentence; the seam saw exactly one copy per file", async () => {
    const debugNotes: string[] = [];
    const bulk: BulkImport = createBulkImport({ repo, http, index: handle, debug: (n) => debugNotes.push(n) });
    const p = await project();
    const dir = join(tmp, "Papers");
    await mkdir(dir, { recursive: true });
    const files: string[] = [];
    for (const [i, name] of ["000-alpha.pdf", "001-beta.pdf", "002-gamma.pdf"].entries()) {
      const f = join(dir, name);
      await writeFile(f, await buildPdf({ title: `Paper ${name}`, author: "Ana Souza", lines: [`Paper ${i}.`], extra: String(i) }));
      files.push(f);
    }
    const hold = holdAt("copy", files[0]!);
    const h = await bulk.startBatch(p.id, folderAdapter(dir));
    runs.push(h);
    await within(hold.reached, 30_000, "the group's copy to be held");
    wclock.advance(SOURCE_STALL_MS);
    const wait = repo.sourceWait()!;
    expect(wait).toMatchObject({ projectId: p.id, path: files[0], stopping: false });
    expect(repo.stopSourceWait(wait.id)).toBe(true);
    clock.fire();
    const r = await within(h.done, 30_000, "the batch to stop");
    expect(r.state).toBe("failed");
    expect(r.counts.failed).toBe(0);
    expect((await bulk.batchReport(p.id, h.batchId)).notes).toContain(FOLDER_SENTENCE);
    const copies = (f: string) => seen.filter(([s, x]) => s === "copy" && x === f).length;
    expect(copies(files[0]!)).toBe(1);
    for (const f of files) expect(copies(f)).toBeLessThanOrEqual(1);
    expect(debugNotes.filter((n) => /item by item/u.test(n))).toEqual([]);
    expect(repo.listSourceIds(p.id)).toEqual([]);
    expect(hold.released()).toBe(false);
  }, 60_000);

  it("watched folder: a copy given up by stopSourceWait leaves the watch not answering, and the file comes in once the read is released", async () => {
    const p = await project();
    const inbox = join(tmp, "Inbox");
    await mkdir(inbox);
    const events: WatchEvent[] = [];
    const w = watchFolder(
      { repo, http, lib, onEvent: (e) => events.push(e), stabilityMs: 200, pollMs: 50, registerFlushMs: 100, watchEvents: false, rescanMs: 200 },
      p.id,
      inbox,
      {},
      newId(),
    );
    watches.push(w);
    await w.ready;
    const file = join(inbox, "paper.pdf");
    const hold = holdAt("copy", file);
    await writeFile(file, await buildPdf({ title: "A watched paper that went quiet", lines: ["Quiet."] }));
    await within(hold.reached, 20_000, "the import's copy to reach the seam");
    wclock.advance(SOURCE_STALL_MS);
    const wait = repo.sourceWait()!;
    expect(wait).toMatchObject({ projectId: p.id, path: file, stopping: false });
    expect(repo.stopSourceWait(wait.id)).toBe(true);
    clock.fire();
    await until(() => w.status().reason === WATCH_NOT_ANSWERING, "the watch to say the folder is not answering");
    expect(w.status()).toMatchObject({ state: "unreachable", reason: WATCH_NOT_ANSWERING });
    expect(repo.listSourceIds(p.id)).toEqual([]);
    hold.release();
    await until(() => events.some((e) => e.kind === "imported" && e.file === "paper.pdf"), "the file to come in");
    expect(w.status().state).toBe("watching");
    expect(repo.listSourceIds(p.id)).toHaveLength(1);
  }, 60_000);
});
