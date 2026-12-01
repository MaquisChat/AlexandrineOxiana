/**
 * FR-780 (R715): a dropped file whose drive stops answering lets go when a stop is asked — the library's closing, the
 * project's lock (only an encrypted project's, R717), or the caller's own stop (`AttachOpts.stop`). Every read before
 * the governed change (the real path, the stat, the sniff, the hash, the metadata) is given up at once; the copy inside
 * the change through T1's stall rule (a manual clock stands for its 30 seconds). A second drop from a folder whose
 * earlier read is still outstanding is refused at once, reading nothing. A file that answers, however late, comes in as
 * before. Reads are held by the seam `sourceTest.before`; every hold is let go in `onTestFinished` and before
 * `afterEach` closes anything (R706).
 */
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { MockAgent } from "undici";
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { attachClosedSentence } from "@ao/shared";
import { buildPdf } from "../../../../tests/fixtures/generate.mjs";
import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { shutdownExtractors } from "../extract/index.js";
import { walk } from "../export/test-kit.js";
import { sourceReadsOutstandingUnder, sourceTest, type SourceClock, type SourceStep } from "../fs/source-stop.js";
import { createLibrary, type Library } from "../library.js";
import { HttpClient } from "../lookup/http.js";
import { ProjectLockedError } from "../repo/errors.js";
import { projectDataKey, type Repo } from "../repo/repo.js";
import { openTestRepo } from "../repo/testing.js";
import { pendingMarkers } from "../repo/txn.js";
import { ATTACH_REASONS, createAttach, type AttachOpts } from "./attach.js";
import { serialStore } from "./project-queue.js";

const GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
captureMethods: [manual_upload]
processing:
  metadata_lookup: []
`;
const NOT_ANSWERING = "The folder did not answer. Try again when it is reachable.";
const LOCKED = "The project is locked. Unlock it, then try again.";

let tmp: string;
let lib: Library;
let ring: KeyRing;
let repo: Repo;
let agent: MockAgent;
let clock: ReturnType<typeof manualClock>;
/** Every read the seam saw, in order (step and path). */
let seen: Array<[SourceStep, string]>;
/** Holds let go before `afterEach` closes anything (R706). */
const letGoBeforeClose: Array<() => void> = [];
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
  tmp = await realpath(await mkdtemp(join(tmpdir(), "ao-attach-abandon-")));
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  repo = await openTestRepo(lib, ring, { scryptN: 2 ** 10, actor: "tester" });
  agent = new MockAgent();
  agent.disableNetConnect();
  clock = manualClock();
  seen = [];
  holds.clear();
  sourceTest.clock = clock;
  sourceTest.before = async (step, path) => {
    seen.push([step, path]);
    const h = holds.get(`${step}\0${path}`);
    if (!h) return;
    h.reach();
    await h.gate;
  };
});
afterEach(async () => {
  for (const r of letGoBeforeClose.splice(0)) r();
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

async function project(encrypted = false) {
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

/** Every file under the library with its bytes' digest: equal snapshots mean nothing was written. */
async function snapshot(root: string): Promise<string[]> {
  const out: string[] = [];
  for (const rel of (await walk(root)).sort()) {
    let digest = "dir";
    try {
      digest = createHash("sha256").update(await readFile(join(root, rel))).digest("hex");
    } catch {
      // a folder
    }
    out.push(`${rel} ${digest}`);
  }
  return out;
}

const noTemp = (paths: string[]) => paths.filter((x) => /\.tmp-/.test(x));
const http = () => new HttpClient({ libraryRoot: lib.root, dispatcher: agent });
const attachWith = (extra: { closing?: AbortSignal } = {}) => createAttach({ repo, http: http(), ...extra });
const readsOf = (path: string) => seen.filter(([, p]) => p === path);

describe("a dropped file that stops answering lets go at a stop (FR-780)", () => {
  it.each(["stat", "sniff", "hash", "metadata"] as const)(
    "the library's closing while the %s is held answers cancelled with attachClosedSentence at once; nothing written; the project's store turn is free",
    async (step) => {
      const p = await project();
      const path = await put("paper.pdf", "A paper on tides");
      const before = await snapshot(lib.root);
      const hold = holdAt(step, path);
      const closing = new AbortController();
      const outcome = attachWith({ closing: closing.signal }).attachFiles(p.id, [path]);
      await within(hold.reached, 20_000, `the ${step} to reach the seam`);
      closing.abort();
      expect(await within(outcome, 10_000, "the attach to answer")).toEqual([{ path, outcome: "cancelled", reason: attachClosedSentence("paper.pdf") }]);
      expect(hold.released()).toBe(false);
      expect(await snapshot(lib.root)).toEqual(before);
      expect(await pendingMarkers(lib.root)).toBe(0);
      expect(repo.listSourceIds(p.id)).toEqual([]);
      // The project's store turn was let go: another turn runs while the read is still held.
      expect(await within(serialStore(repo, p.id, async () => 1), 10_000, "the next store turn")).toBe(1);
      expect(hold.released()).toBe(false);
    },
  );

  it("the library's closing while the copy is held: cancelled after the clock fires; no source, no marker, no temp file", async () => {
    const p = await project();
    const path = await put("paper.pdf", "A paper on the copy");
    const before = await snapshot(lib.root);
    const hold = holdAt("copy", path);
    const closing = new AbortController();
    const outcome = attachWith({ closing: closing.signal }).attachFiles(p.id, [path]);
    const s = settledFlag(outcome);
    await within(hold.reached, 20_000, "the copy to reach the seam");
    expect(clock.armed()).toBe(0); // no limit before a stop
    closing.abort();
    expect(clock.armed()).toBe(1);
    await turns();
    expect(s.settled).toBe(false); // a copy under way is waited for until its source has given nothing for the limit
    clock.fire();
    expect(await within(outcome, 10_000, "the attach to answer")).toEqual([{ path, outcome: "cancelled", reason: attachClosedSentence("paper.pdf") }]);
    expect(hold.released()).toBe(false);
    expect(repo.listSourceIds(p.id)).toEqual([]);
    expect(await pendingMarkers(lib.root)).toBe(0);
    expect(noTemp(await walk(lib.root))).toEqual([]);
    expect(await snapshot(lib.root)).toEqual(before);
  });

  it("an encrypted project locked while the hash is held: 'The project is locked. Unlock it, then try again.'; the key is wiped before release", async () => {
    const p = await project(true);
    const path = await put("paper.pdf", "A secret paper");
    const before = await snapshot(lib.root);
    const hold = holdAt("hash", path);
    const outcome = attachWith().attachFiles(p.id, [path]);
    await within(hold.reached, 20_000, "the hash to reach the seam");
    const ringKey = projectDataKey(repo, p.id)!.key;
    await within(repo.lockProject(p.id), 10_000, "the lock");
    expect(ringKey.every((x) => x === 0)).toBe(true);
    expect(() => projectDataKey(repo, p.id)).toThrow(ProjectLockedError);
    expect(await within(outcome, 10_000, "the attach to answer")).toEqual([{ path, outcome: "failed", reason: LOCKED }]);
    expect(ATTACH_REASONS.locked).toBe(LOCKED);
    expect(hold.released()).toBe(false);
    expect(await snapshot(lib.root)).toEqual(before);
  });

  it("R717: a lock asked of a project that is NOT encrypted while its drop's hash is held changes nothing: the drop goes on waiting until released, then comes in", async () => {
    const p = await project();
    const path = await put("paper.pdf", "A plain paper");
    const hold = holdAt("hash", path);
    const outcome = attachWith().attachFiles(p.id, [path]);
    const s = settledFlag(outcome);
    await within(hold.reached, 20_000, "the hash to reach the seam");
    await repo.lockProject(p.id);
    await turns();
    expect(s.settled).toBe(false);
    expect(clock.armed()).toBe(0);
    clock.fire();
    await turns();
    expect(s.settled).toBe(false);
    hold.release();
    const [r] = await within(outcome, 20_000, "the attach to answer");
    expect(["created", "needs-review"]).toContain(r!.outcome);
    expect(r!.reason).not.toBe(LOCKED);
    expect(repo.listSourceIds(p.id)).toHaveLength(1);
  });

  it("opts.stop while the sniff is held: { path, outcome: 'cancelled' } with no reason; the next path of the same call is not read", async () => {
    const p = await project();
    const first = await put("first.pdf", "The first paper");
    const second = await put("second.pdf", "The second paper");
    const before = await snapshot(lib.root);
    const hold = holdAt("sniff", first);
    const stop = new AbortController();
    const opts: AttachOpts = { stop: stop.signal };
    const outcome = attachWith().attachFiles(p.id, [first, second], opts);
    await within(hold.reached, 20_000, "the sniff to reach the seam");
    stop.abort(new Error("the caller's own stop"));
    const out = await within(outcome, 10_000, "the attach to answer");
    expect(out[0]).toEqual({ path: first, outcome: "cancelled" });
    expect(out[1]).toEqual({ path: second, outcome: "cancelled" });
    await turns();
    expect(readsOf(second)).toEqual([]);
    expect(hold.released()).toBe(false);
    expect(await snapshot(lib.root)).toEqual(before);
  });

  it("opts.stop while the file still waits for its project's store turn (held by another drop's read): cancelled at once with no reason; nothing of it is read", async () => {
    const p = await project();
    const other = await put("other.pdf", "A paper read with no stop", "Other");
    const mine = await put("mine.pdf", "A paper waiting its turn");
    const hold = holdAt("hash", other);
    const first = attachWith().attachFiles(p.id, [other]);
    await within(hold.reached, 20_000, "the other drop's hash to reach the seam");
    const stop = new AbortController();
    const waiting = attachWith().attachFiles(p.id, [mine], { stop: stop.signal });
    await turns();
    stop.abort();
    expect(await within(waiting, 10_000, "the waiting attach to answer")).toEqual([{ path: mine, outcome: "cancelled" }]);
    hold.release();
    const [r] = await within(first, 20_000, "the other drop");
    expect(["created", "needs-review"]).toContain(r!.outcome);
    await serialStore(repo, p.id, async () => undefined);
    expect(readsOf(mine)).toEqual([]);
    expect(repo.listSourceIds(p.id)).toHaveLength(1);
  });

  it("a second drop from a folder whose read was abandoned and is still held fails at once with 'The folder did not answer. Try again when it is reachable.' and reads nothing", async () => {
    const p = await project();
    const held = await put("held.pdf", "A paper that stops answering");
    const next = await put("next.pdf", "A paper beside it");
    const hold = holdAt("hash", held);
    const stop = new AbortController();
    const first = attachWith().attachFiles(p.id, [held], { stop: stop.signal });
    await within(hold.reached, 20_000, "the hash to reach the seam");
    stop.abort();
    expect(await within(first, 10_000, "the first attach")).toEqual([{ path: held, outcome: "cancelled" }]);
    const before = await snapshot(lib.root);
    expect(await within(attachWith().attachFiles(p.id, [next]), 10_000, "the second attach")).toEqual([{ path: next, outcome: "failed", reason: NOT_ANSWERING }]);
    expect(ATTACH_REASONS.notAnswering).toBe(NOT_ANSWERING);
    expect(readsOf(next)).toEqual([]);
    // The same folder reached through a link elsewhere: refused on its real path, before the file itself is read.
    const link = join(tmp, "Elsewhere", "link.pdf");
    await mkdir(dirname(link), { recursive: true });
    await symlink(next, link);
    expect(await within(attachWith().attachFiles(p.id, [link]), 10_000, "the attach through a link")).toEqual([{ path: link, outcome: "failed", reason: NOT_ANSWERING }]);
    expect(readsOf(next)).toEqual([]);
    expect(await snapshot(lib.root)).toEqual(before);
    // Once the held read has answered, the folder is read again.
    hold.release();
    await within(sourceReadsOutstandingUnder(dirname(held)) ?? Promise.resolve(), 10_000, "the held read to settle");
    const [r] = await within(attachWith().attachFiles(p.id, [next]), 20_000, "the third attach");
    expect(["created", "needs-review"]).toContain(r!.outcome);
  });

  it("a copy given up because another project was locked answers 'The folder did not answer. Try again when it is reachable.'", async () => {
    const a = await project();
    const b = await project(true);
    const path = await put("paper.pdf", "A paper of project A");
    const before = await snapshot(join(lib.root, repo.getProject(a.id).folder));
    const hold = holdAt("copy", path);
    const outcome = attachWith().attachFiles(a.id, [path]);
    await within(hold.reached, 20_000, "the copy to reach the seam");
    const locking = repo.lockProject(b.id);
    expect(clock.armed()).toBe(1);
    clock.fire();
    await within(locking, 10_000, "B's lock");
    expect(await within(outcome, 10_000, "the attach to answer")).toEqual([{ path, outcome: "failed", reason: NOT_ANSWERING }]);
    expect(hold.released()).toBe(false);
    expect(repo.listSourceIds(a.id)).toEqual([]);
    expect(await pendingMarkers(lib.root)).toBe(0);
    expect(await snapshot(join(lib.root, repo.getProject(a.id).folder))).toEqual(before);
  });

  it("a copy given up while its own encrypted project is locked too says it is locked, whichever lock came first", async () => {
    const a = await project(true);
    const b = await project(true);
    const path = await put("paper.pdf", "A paper of project A");
    const hold = holdAt("copy", path);
    const outcome = attachWith().attachFiles(a.id, [path]);
    await within(hold.reached, 20_000, "the copy to reach the seam");
    const lockingB = repo.lockProject(b.id); // B's lock asks the change to end first (its reason is kept)
    const lockingA = repo.lockProject(a.id);
    clock.fire();
    await within(Promise.all([lockingA, lockingB]), 10_000, "the locks");
    expect(await within(outcome, 10_000, "the attach to answer")).toEqual([{ path, outcome: "failed", reason: LOCKED }]);
    expect(repo.listSourceIds(a.id)).toEqual([]);
    expect(await pendingMarkers(lib.root)).toBe(0);
  });

  it("a read held and then released with no stop asked: created as before", async () => {
    const p = await project();
    const q = await project();
    const twin = await put("twin.pdf", "A paper that answers late", "Twin");
    const unheld = await attachWith().attachFiles(q.id, [twin]);
    const path = await put("late.pdf", "A paper that answers late");
    const hold = holdAt("hash", path);
    const outcome = attachWith().attachFiles(p.id, [path]);
    const s = settledFlag(outcome);
    await within(hold.reached, 20_000, "the hash to reach the seam");
    await turns();
    expect(s.settled).toBe(false);
    hold.release();
    const out = await within(outcome, 20_000, "the attach to answer");
    expect(["created", "needs-review"]).toContain(out[0]!.outcome);
    expect({ outcome: out[0]!.outcome, reason: out[0]!.reason }).toEqual({ outcome: unheld[0]!.outcome, reason: unheld[0]!.reason });
    expect(repo.listSourceIds(p.id)).toHaveLength(1);
    expect(clock.armed()).toBe(0);
  });

  it.skipIf(process.platform === "win32")("a metadata read abandoned and answered late leaves no open descriptor and no source", async () => {
    const p = await project();
    const path = await put("paper.pdf", "A paper whose metadata answers late");
    const fdCount = () => readdirSync("/dev/fd").length;
    const before = await snapshot(lib.root);
    const baseline = fdCount();
    const hold = holdAt("metadata", path);
    const stop = new AbortController();
    const outcome = attachWith().attachFiles(p.id, [path], { stop: stop.signal });
    await within(hold.reached, 20_000, "the metadata read to reach the seam");
    stop.abort();
    expect(await within(outcome, 10_000, "the attach to answer")).toEqual([{ path, outcome: "cancelled" }]);
    hold.release();
    await within(sourceReadsOutstandingUnder(dirname(path)) ?? Promise.resolve(), 20_000, "the late metadata read to settle");
    await turns();
    expect(fdCount()).toBe(baseline);
    expect(repo.listSourceIds(p.id)).toEqual([]);
    expect(await snapshot(lib.root)).toEqual(before);
  });
});
