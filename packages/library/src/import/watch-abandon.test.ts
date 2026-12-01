/**
 * FR-780 (R715): a watched folder's stop no longer waits on a file that stopped answering. Each running watch has its own
 * stop, aborted by `stop()`, and gives it to the attaches it makes (its import and the researcher's bring-in): a read of
 * the file before its governed change is let go at once, a copy inside the change once its source has given nothing for
 * SOURCE_STALL_MS (a manual clock stands for it). An import let go is looked at again at the next start; a bring-in let go
 * rejects WatchStoppedError. A folder with a read still outstanding starts "not answering" at the next watch and issues no
 * call until the read settles, as the folder gate does. A folder that answers, however slowly, is unchanged.
 *
 * Reads are held by the seam `sourceTest.before`; every hold is let go in `onTestFinished` and at the start of `afterEach`,
 * before any watch is stopped or the library closed (R706, the FR-776 shape).
 */
import { createHash } from "node:crypto";
import fsp, { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newId, type Project } from "@ao/core";
import { MockAgent } from "undici";
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { buildPdf, tinyPng } from "../../../../tests/fixtures/generate.mjs";
import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { walk } from "../export/test-kit.js";
import { shutdownExtractors } from "../extract/index.js";
import { SOURCE_STALL_MS, sourceReadsOutstandingUnder, sourceTest, type SourceClock, type SourceStep } from "../fs/source-stop.js";
import { createLibrary, type Library } from "../library.js";
import { HttpClient } from "../lookup/index.js";
import { ProjectLockedError } from "../repo/errors.js";
import { projectDataKey, type Repo } from "../repo/repo.js";
import { openTestRepo } from "../repo/testing.js";
import { pendingMarkers } from "../repo/txn.js";
import {
  WATCH_FS_TIMEOUT_MS,
  WATCH_REASONS,
  WatchStoppedError,
  addWatchedFolder,
  bringInNewVersion,
  folderCallOutstanding,
  noteFolderCallOutstanding,
  watchFolder,
  withProvider,
  type FolderWatch,
  type WatchDeps,
  type WatchEvent,
  type WatchFs,
} from "./watch.js";

const GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
captureMethods: [manual_upload]
processing:
  metadata_lookup: []
`;
/** Files are found by the rescan (no file-system events), quickly. */
const W = { stabilityMs: 200, pollMs: 50, registerFlushMs: 100, watchEvents: false, rescanMs: 200 } as const;
const NOT_ANSWERING = withProvider(WATCH_REASONS.notAnswering, null);

let tmp: string;
let lib: Library;
let ring: KeyRing;
let repo: Repo;
let agent: MockAgent;
let http: HttpClient;
let inbox: string;
let clock: ReturnType<typeof manualClock>;
const watches: FolderWatch[] = [];
/** Holds let go at the start of `afterEach`, before a watch is stopped or the library closed (R706). */
const letGoBeforeStop: Array<() => void> = [];
/** step + "\0" + path → the gate a read of that file at that step waits on. */
const holds = new Map<string, { reach: () => void; gate: Promise<void> }>();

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

beforeEach(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "ao-watch-abandon-")));
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  repo = await openTestRepo(lib, ring, { scryptN: 2 ** 10, actor: "tester" });
  agent = new MockAgent();
  agent.disableNetConnect();
  http = new HttpClient({ libraryRoot: lib.root, dispatcher: agent });
  inbox = join(tmp, "Inbox");
  await mkdir(inbox);
  clock = manualClock();
  holds.clear();
  sourceTest.clock = clock;
  sourceTest.before = async (step, path) => {
    const h = holds.get(`${step}\0${path}`);
    if (!h) return;
    h.reach();
    await h.gate;
  };
});
afterEach(async () => {
  for (const letGo of letGoBeforeStop.splice(0)) letGo();
  await Promise.all(watches.splice(0).map((w) => w.stop()));
  await sourceReadsOutstandingUnder(tmp);
  sourceTest.before = undefined;
  sourceTest.clock = undefined;
  await agent.close();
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
  letGoBeforeStop.push(() => release());
  return { reached, release: () => release(), released: () => wasReleased };
}

/** `p`, or a failure after `ms` (the test's own limit: a broken product fails at once, a pass never depends on it). */
async function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_r, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: no answer within ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([p, late]);
  } finally {
    clearTimeout(timer);
  }
}

async function until(cond: () => boolean | Promise<boolean>, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}
const turns = async (n = 5) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};
const settledFlag = (p: Promise<unknown>) => {
  const s = { settled: false };
  p.then(
    () => (s.settled = true),
    () => (s.settled = true),
  );
  return s;
};
const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

async function project(encrypted = false): Promise<Project> {
  return (
    await repo.createProject({
      name: `P${Math.random().toString(36).slice(2, 7)}`,
      governanceYaml: GOV,
      encryption: encrypted ? { enabled: true, passphrase: "pw" } : { enabled: false },
    })
  ).project;
}

function start(p: Project, watchId: string, extra: Partial<WatchDeps> = {}): { w: FolderWatch; events: WatchEvent[] } {
  const events: WatchEvent[] = [];
  const w = watchFolder({ repo, http, lib, onEvent: (e) => events.push(e), ...W, ...extra }, p.id, inbox, {}, watchId);
  watches.push(w);
  return { w, events };
}

/** Every file of the project's folder with its bytes' digest: equal snapshots mean nothing was written there. */
async function snapshot(p: Project): Promise<string[]> {
  const root = join(lib.root, p.folder);
  const out: string[] = [];
  for (const rel of (await walk(root)).sort()) {
    let digest = "dir";
    try {
      digest = sha256(await readFile(join(root, rel)));
    } catch {
      // a folder
    }
    out.push(`${rel} ${digest}`);
  }
  return out;
}
const noTemp = async () => (await walk(lib.root)).filter((x) => /\.tmp-/u.test(x));

/** The folder's calls a watch makes, counted (each still made for real). */
function countingFs(): { fs: Partial<WatchFs>; calls: string[] } {
  const calls: string[] = [];
  const fs: Partial<WatchFs> = {
    lstat: (q) => (calls.push(`lstat ${q}`), fsp.lstat(q, { bigint: true })),
    readdir: (q) => (calls.push(`readdir ${q}`), fsp.readdir(q, { withFileTypes: true })),
    stat: (q) => (calls.push(`stat ${q}`), fsp.stat(q)),
    realpath: (q) => (calls.push(`realpath ${q}`), fsp.realpath(q)),
    open: (q, flags) => (calls.push(`open ${q}`), fsp.open(q, flags)),
  };
  return { fs, calls };
}

describe("a watched folder whose file stops answering (FR-780)", () => {
  it("FR-780 (R715 8): the folder gate's limit and the stall limit of a source read are one number", () => {
    expect(WATCH_FS_TIMEOUT_MS).toBe(SOURCE_STALL_MS);
    expect(WATCH_FS_TIMEOUT_MS).toBe(30_000);
  });

  it.each(["stat", "sniff", "hash", "metadata"] as const)(
    "FR-780: a stop while the watch's import holds the %s returns before the read is released; nothing written; the file is not in the register; the next watch brings it in once",
    async (step) => {
      const p = await project();
      const wid = newId();
      const { w, events } = start(p, wid);
      await w.ready;
      const file = join(inbox, "paper.pdf");
      const hold = holdAt(step, file);
      try {
        const before = await snapshot(p);
        await writeFile(file, await buildPdf({ title: "A paper on a drive that stops", lines: ["Stops."] }));
        await within(hold.reached, 20_000, `the import's ${step} to reach the seam`);
        await within(w.stop(), 10_000, "the stop");
        expect(hold.released()).toBe(false);
        expect(clock.armed()).toBe(0);
        expect(await snapshot(p)).toEqual(before);
        expect(repo.listSourceIds(p.id)).toEqual([]);
        expect([...(await repo.watchRegister(p.id, wid)).keys()]).toEqual([]);
        expect(events.filter((e) => e.kind === "imported" || e.kind === "failed")).toEqual([]);
        expect(w.problems({ offset: 0, limit: 10 }).total).toBe(0);
        expect(await pendingMarkers(lib.root)).toBe(0);
        hold.release();
        await within(sourceReadsOutstandingUnder(inbox) ?? Promise.resolve(), 10_000, "the read to settle");
        await until(() => !folderCallOutstanding(inbox), 10_000);
        const again = start(p, wid);
        await again.w.ready;
        await until(async () => (await repo.watchRegister(p.id, wid)).get("paper.pdf")?.state === "in-library");
        await new Promise((r) => setTimeout(r, 600)); // further rescans
        expect(again.events.filter((e) => e.kind === "imported" && e.file === "paper.pdf")).toHaveLength(1);
        expect(repo.listSourceIds(p.id)).toHaveLength(1);
      } finally {
        hold.release();
      }
    },
    60_000,
  );

  it("FR-780: a stop while the import's copy is held returns once the clock fires; no source, no marker", async () => {
    const p = await project();
    const wid = newId();
    const { w } = start(p, wid);
    await w.ready;
    const file = join(inbox, "paper.pdf");
    const hold = holdAt("copy", file);
    try {
      await writeFile(file, await buildPdf({ title: "A paper whose copy stops", lines: ["Stops in the copy."] }));
      await within(hold.reached, 20_000, "the import's copy to reach the seam");
      const stopping = w.stop();
      const s = settledFlag(stopping);
      await turns();
      // A copy inside the change is waited for (R247 d, R379) until its source has given nothing for the limit.
      expect(s.settled).toBe(false);
      expect(clock.armed()).toBeGreaterThan(0);
      clock.fire();
      await within(stopping, 10_000, "the stop after the clock fired");
      expect(hold.released()).toBe(false);
      expect(repo.listSourceIds(p.id)).toEqual([]);
      expect(await pendingMarkers(lib.root)).toBe(0);
      expect(await noTemp()).toEqual([]);
      expect([...(await repo.watchRegister(p.id, wid)).keys()]).toEqual([]);
      // Its folder counts as not answering until the copy's read settles.
      expect(folderCallOutstanding(inbox)).toBe(true);
      hold.release();
      await within(sourceReadsOutstandingUnder(inbox) ?? Promise.resolve(), 10_000, "the read to settle");
      await until(() => !folderCallOutstanding(inbox), 10_000);
    } finally {
      hold.release();
    }
  }, 40_000);

  it("FR-780 (R725 1): a copy given up by the stop whose read answers during the take-back is still given up: no problem, no event, not in the register; the next watch brings it in once", async () => {
    const p = await project();
    const wid = newId();
    const { w, events } = start(p, wid);
    await w.ready;
    const file = join(inbox, "paper.pdf");
    const hold = holdAt("copy", file);
    try {
      await writeFile(file, await buildPdf({ title: "A paper that answers just too late", lines: ["Late."] }));
      await within(hold.reached, 20_000, "the import's copy to reach the seam");
      const stopping = w.stop();
      await turns();
      clock.fire();
      // The late answer comes at once: it settles while the change is being taken back, before the watch looks.
      hold.release();
      await within(stopping, 10_000, "the stop after the clock fired");
      expect(events.filter((e) => e.kind === "imported" || e.kind === "failed")).toEqual([]);
      expect(w.problems({ offset: 0, limit: 10 }).total).toBe(0);
      expect(w.status().counts.didNotComeIn).toBe(0);
      expect(repo.listSourceIds(p.id)).toEqual([]);
      expect([...(await repo.watchRegister(p.id, wid)).keys()]).toEqual([]);
      expect(await pendingMarkers(lib.root)).toBe(0);
      expect(await noTemp()).toEqual([]);
      await until(() => !folderCallOutstanding(inbox), 10_000);
      const again = start(p, wid);
      await again.w.ready;
      await until(async () => (await repo.watchRegister(p.id, wid)).get("paper.pdf")?.state === "in-library");
      await new Promise((r) => setTimeout(r, 600)); // further rescans
      expect(again.events.filter((e) => e.kind === "imported" && e.file === "paper.pdf")).toHaveLength(1);
      expect(again.events.filter((e) => e.kind === "failed")).toEqual([]);
      expect(repo.listSourceIds(p.id)).toHaveLength(1);
    } finally {
      hold.release();
    }
  }, 60_000);

  it("FR-780 (R725 2): a stop that records a read let go keeps a call already recorded for the folder: the folder stays not answering until both have settled", async () => {
    const p = await project();
    const wid = newId();
    const { w } = start(p, wid);
    await w.ready;
    const file = join(inbox, "paper.pdf");
    const hold = holdAt("hash", file);
    let letGoCall!: () => void;
    const call = new Promise<void>((r) => (letGoCall = r));
    onTestFinished(() => letGoCall());
    letGoBeforeStop.push(() => letGoCall());
    try {
      await writeFile(file, await buildPdf({ title: "A paper on a folder already in doubt", lines: ["Doubt."] }));
      await within(hold.reached, 20_000, "the import's hash to reach the seam");
      // A call on the folder that its caller stopped waiting for (the service's own check of a chosen folder, R234 I-A).
      noteFolderCallOutstanding(inbox, call);
      await within(w.stop(), 10_000, "the stop");
      expect(folderCallOutstanding(inbox)).toBe(true);
      hold.release();
      await within(sourceReadsOutstandingUnder(inbox) ?? Promise.resolve(), 10_000, "the read to settle");
      await turns();
      // The read has settled; the other call has not: nothing may be issued on the folder yet.
      expect(folderCallOutstanding(inbox)).toBe(true);
      const counted = countingFs();
      const next = start(p, wid, { fs: counted.fs });
      await next.w.ready;
      expect(next.w.status()).toMatchObject({ state: "unreachable", reason: NOT_ANSWERING });
      expect(counted.calls).toEqual([]);
      letGoCall();
      await until(() => !folderCallOutstanding(inbox), 10_000);
      await until(() => next.events.some((e) => e.kind === "imported" && e.file === "paper.pdf"));
      expect(repo.listSourceIds(p.id)).toHaveLength(1);
    } finally {
      hold.release();
      letGoCall();
    }
  }, 60_000);

  it("FR-780: a stop while a bring-in's metadata read is held: the bring-in rejects WatchStoppedError; the stop returns; the register line and the source are as they were, and the bring-in works after a restart", async () => {
    const p = await project();
    const wid = (await addWatchedFolder({ repo, lib }, p.id, inbox)).id;
    const { w, events } = start(p, wid);
    await w.ready;
    // An image: its location metadata is read before the change (a PDF's is not).
    const file = join(inbox, "photo.png");
    const v1 = tinyPng();
    await writeFile(file, v1);
    await until(() => events.some((e) => e.kind === "imported" && e.file === "photo.png"));
    await until(async () => (await repo.watchRegister(p.id, wid)).get("photo.png")?.state === "in-library");
    const sid = (await repo.watchRegister(p.id, wid)).get("photo.png")!.sourceId;
    const v2 = Buffer.concat([tinyPng(), Buffer.from("a second version")]);
    await writeFile(file, v2);
    await until(async () => (await repo.watchRegister(p.id, wid)).get("photo.png")?.state === "changed");
    const lineBefore = (await repo.watchRegister(p.id, wid)).get("photo.png");
    const sourceBefore = await repo.getSource(p.id, sid);
    expect(sourceBefore.assets.filter((a) => a.role === "original").map((a) => a.sha256)).toEqual([sha256(v1)]);
    const hold = holdAt("metadata", file);
    try {
      const before = await snapshot(p);
      const bringing = bringInNewVersion({ repo, http, lib, stabilityMs: 200 }, p.id, wid, "photo.png");
      bringing.catch(() => {});
      await within(hold.reached, 20_000, "the bring-in's metadata read to reach the seam");
      const stopping = w.stop();
      await expect(within(bringing, 10_000, "the bring-in")).rejects.toBeInstanceOf(WatchStoppedError);
      await within(stopping, 10_000, "the stop");
      expect(hold.released()).toBe(false);
      expect((await repo.watchRegister(p.id, wid)).get("photo.png")).toEqual(lineBefore);
      expect(await repo.getSource(p.id, sid)).toEqual(sourceBefore);
      expect(await snapshot(p)).toEqual(before);
      expect(await pendingMarkers(lib.root)).toBe(0);

      // Once the read has answered, the same act after a restart brings the new version in.
      hold.release();
      await until(() => !folderCallOutstanding(inbox), 10_000);
      const again = start(p, wid);
      await again.w.ready;
      expect(await within(bringInNewVersion({ repo, http, lib, stabilityMs: 200 }, p.id, wid, "photo.png"), 20_000, "the bring-in again")).toMatchObject({ outcome: "attached", sourceId: sid });
      expect((await repo.getSource(p.id, sid)).assets.filter((a) => a.role === "original").map((a) => a.sha256)).toEqual([sha256(v1), sha256(v2)]);
      expect((await repo.watchRegister(p.id, wid)).get("photo.png")).toMatchObject({ state: "in-library", sha256: sha256(v2), size: v2.length });
    } finally {
      hold.release();
    }
  }, 60_000);

  it("FR-780: a new watch of the folder while the abandoned read is outstanding starts with WATCH_REASONS.notAnswering and makes no call; after release it scans and imports the file once", async () => {
    const p = await project();
    const wid = newId();
    const first = start(p, wid);
    await first.w.ready;
    const file = join(inbox, "paper.pdf");
    const hold = holdAt("hash", file);
    try {
      await writeFile(file, await buildPdf({ title: "A paper that answers late", lines: ["Late."] }));
      await within(hold.reached, 20_000, "the import's hash to reach the seam");
      await within(first.w.stop(), 10_000, "the stop");
      expect(folderCallOutstanding(inbox)).toBe(true);

      const counted = countingFs();
      const { w, events } = start(p, wid, { fs: counted.fs });
      await w.ready;
      expect(w.status()).toMatchObject({ state: "unreachable", reason: NOT_ANSWERING });
      await new Promise((r) => setTimeout(r, 300)); // several polls
      expect(w.status()).toMatchObject({ state: "unreachable", reason: NOT_ANSWERING });
      expect(counted.calls).toEqual([]);
      expect(repo.listSourceIds(p.id)).toEqual([]);

      hold.release();
      await until(() => events.some((e) => e.kind === "imported" && e.file === "paper.pdf"));
      await until(async () => (await repo.watchRegister(p.id, wid)).get("paper.pdf")?.state === "in-library");
      expect(w.status().state).toBe("watching");
      await new Promise((r) => setTimeout(r, 600)); // further rescans
      expect(events.filter((e) => e.kind === "imported" && e.file === "paper.pdf")).toHaveLength(1);
      expect(repo.listSourceIds(p.id)).toHaveLength(1);
    } finally {
      hold.release();
    }
  }, 60_000);

  it("FR-780: an encrypted project locked while the watch's hash is held: the key is wiped at once, the status says WATCH_REASONS.locked, and the file comes in after the unlock", async () => {
    const p = await project(true);
    const wid = newId();
    const { w, events } = start(p, wid);
    await w.ready;
    const file = join(inbox, "paper.pdf");
    const hold = holdAt("hash", file);
    try {
      await writeFile(file, await buildPdf({ title: "A secret paper on a drive that stops", lines: ["Secret."] }));
      await within(hold.reached, 20_000, "the import's hash to reach the seam");
      const ringKey = projectDataKey(repo, p.id)!.key;
      await within(repo.lockProject(p.id), 10_000, "the lock");
      expect(ringKey.every((x) => x === 0)).toBe(true);
      expect(() => projectDataKey(repo, p.id)).toThrow(ProjectLockedError);
      await until(() => w.status().reason === WATCH_REASONS.locked, 10_000);
      expect(w.status().state).toBe("locked");
      expect(hold.released()).toBe(false);
      expect(repo.listSourceIds(p.id)).toEqual([]);

      await repo.unlockProject(p.id, "pw");
      // The read let go at the lock has not answered yet: its folder is not read again meanwhile; the watch says so.
      await until(() => w.status().reason === NOT_ANSWERING, 10_000);
      expect(repo.listSourceIds(p.id)).toEqual([]);
      hold.release();
      await until(() => events.some((e) => e.kind === "imported" && e.file === "paper.pdf"));
      await until(async () => (await repo.watchRegister(p.id, wid)).get("paper.pdf")?.state === "in-library");
      expect(repo.listSourceIds(p.id)).toHaveLength(1);
      expect(w.status().counts.didNotComeIn).toBe(0);
      expect(w.problems({ offset: 0, limit: 10 }).total).toBe(0);
    } finally {
      hold.release();
    }
  }, 60_000);

  it("FR-780 (R717): a lock asked of a project that is NOT encrypted while the watch's hash is held changes nothing: the import goes on after release", async () => {
    const p = await project();
    const wid = newId();
    const { w, events } = start(p, wid);
    await w.ready;
    const file = join(inbox, "paper.pdf");
    const hold = holdAt("hash", file);
    try {
      await writeFile(file, await buildPdf({ title: "A plain paper", lines: ["Plain."] }));
      await within(hold.reached, 20_000, "the import's hash to reach the seam");
      await repo.lockProject(p.id);
      await turns();
      expect(clock.armed()).toBe(0);
      expect(w.status().state).toBe("watching");
      hold.release();
      await until(() => events.some((e) => e.kind === "imported" && e.file === "paper.pdf"));
      expect(repo.listSourceIds(p.id)).toHaveLength(1);
    } finally {
      hold.release();
    }
  }, 40_000);

  it("FR-780: a folder that answers slowly is not let go: a hash held and then released with no stop comes in as before", async () => {
    const p = await project();
    const wid = newId();
    const { w, events } = start(p, wid);
    await w.ready;
    const file = join(inbox, "paper.pdf");
    const hold = holdAt("hash", file);
    try {
      await writeFile(file, await buildPdf({ title: "A slow paper", lines: ["Slow."] }));
      await within(hold.reached, 20_000, "the import's hash to reach the seam");
      await new Promise((r) => setTimeout(r, 300));
      expect(w.status().state).toBe("watching");
      expect(clock.armed()).toBe(0);
      hold.release();
      await until(() => events.some((e) => e.kind === "imported" && e.file === "paper.pdf"));
      expect(folderCallOutstanding(inbox)).toBe(false);
      expect(repo.listSourceIds(p.id)).toHaveLength(1);
    } finally {
      hold.release();
    }
  }, 40_000);
});
