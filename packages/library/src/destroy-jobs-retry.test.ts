/**
 * FR-837 (Ruling R892; design FR837R892, Ruling R928): a work folder a destruction set aside, whose overwrite fails, is
 * not left to the next sweep's plain removal. An owner in this process holds its name and tries again (2 s, 10 s, 60 s
 * and 300 s; shortened here through `retrySeams.delaysMs`), and ends at the project's lock (removed at once), at the
 * library's close (bounded), or after the last try with a bounded plain removal. With it, FR-834 S14: a left job's
 * telling is bounded on both paths.
 *
 * Unit level: real folders under a temporary `.tmp`, jobs made with `enterJob`, and `beginDestruction`, `coverPlan`,
 * `endJobsOn` and `endDestruction` called directly. Hard links made beforehand (outside `.tmp`) show what was overwritten.
 */
import { randomUUID } from "node:crypto";
import { existsSync, linkSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { link, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { beginDestruction, coverPlan, endDestruction, endJobsOn, enterJob, removeStaleEntry, retrySeams, setAsideAndHold } from "./destroy-jobs.js";
import { shredPath, shredSeams } from "./fs/shred.js";
import { activeTemp, heldTemp, isStaleWorkDir } from "./tmp-registry.js";

// `renameSync` is wrapped (pass-through unless a test sets the hook), as in fr834-destroy-ends-jobs.test.ts: a folder
// whose rename is refused is left in place.
const hooks = vi.hoisted(() => ({
  /** `renameSync` fails with EPERM for a source path this matches. */
  renameFails: undefined as undefined | ((from: string) => boolean),
}));
vi.mock("node:fs", async (orig) => {
  const real = await orig<typeof import("node:fs")>();
  const renameSync = ((from: unknown, to: unknown) => {
    if (hooks.renameFails?.(String(from))) throw Object.assign(new Error("EPERM: operation not permitted, rename"), { code: "EPERM" });
    return real.renameSync(from as string, to as string);
  }) as typeof real.renameSync;
  return { ...real, default: { ...real, renameSync }, renameSync };
});

let root: string;
let tmpd: string;
const stops: AbortController[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ao-fr837-retry-"));
  tmpd = join(root, ".tmp");
  await mkdir(tmpd);
  retrySeams.delaysMs = [50, 50, 50, 50];
});
afterEach(async () => {
  // Every owner a test left ends at its lock (synchronously), before the folder goes.
  for (const s of stops.splice(0)) s.abort();
  shredSeams.failFor = undefined;
  retrySeams.delaysMs = undefined;
  retrySeams.rm = undefined;
  hooks.renameFails = undefined;
  await rm(root, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Waits until `fn` holds or `ms` has passed (never throws: the assertions after it say what was wrong). */
async function settleWithin(ms: number, fn: () => boolean | Promise<boolean>): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end && !(await fn())) await sleep(5);
}

interface Linked {
  name: string;
  link: string;
  bytes: Buffer;
}

/** Hard links (outside `.tmp`) to each file now directly in `dir`: an overwrite in place shows through them, an unlink does not. */
async function linksTo(dir: string): Promise<Linked[]> {
  const into = join(root, "links", randomUUID());
  await mkdir(into, { recursive: true });
  const out: Linked[] = [];
  for (const name of readdirSync(dir).sort()) {
    const l = join(into, name);
    await link(join(dir, name), l);
    out.push({ name, link: l, bytes: await readFile(l) });
  }
  return out;
}

const zeros = async (l: Linked) => {
  const b = await readFile(l.link);
  return b.length === l.bytes.length && b.length > 0 && b.every((x) => x === 0);
};
const plain = async (l: Linked) => (await readFile(l.link)).equals(l.bytes);

/**
 * Another folder is put under the name `at` (what was there is renamed away), with one file of someone else's words;
 * returns a hard link to that file. Synchronous, so that it can run inside a seam.
 */
function swapInSync(at: string): Linked {
  renameSync(at, join(root, `moved-away-${randomUUID()}`));
  mkdirSync(at);
  const bytes = Buffer.from("someone else's words");
  writeFileSync(join(at, "theirs.txt"), bytes);
  const into = join(root, "links", randomUUID());
  mkdirSync(into, { recursive: true });
  const l = join(into, "theirs.txt");
  linkSync(join(at, "theirs.txt"), l);
  return { name: "theirs.txt", link: l, bytes };
}
const swapIn = async (at: string) => swapInSync(at);

/** Counts the calls of `failFor` per path and refuses those `refuse` says to (the n-th call for that path, from 1). */
function failing(refuse: (path: string, n: number) => boolean) {
  const calls = new Map<string, number>();
  shredSeams.failFor = (path) => {
    const n = (calls.get(path) ?? 0) + 1;
    calls.set(path, n);
    return refuse(path, n);
  };
  return (path: string) => calls.get(path) ?? 0;
}

interface Opts {
  /** The project's lock stop (default: a fresh one, aborted after the test). */
  lockStop?: AbortSignal;
  closed?: () => boolean;
  boundMs?: number;
  destroyed?: boolean;
}

/**
 * A queue item's work folder with the given files, cut by a destruction of its input: set aside, the item ends, and the
 * destruction returns (`endDestruction`). Returns where the folder was set aside, the links, and what the owner got.
 */
async function cutAndEnd(files: Record<string, string>, opts: Opts = {}) {
  const id = randomUUID();
  const folder = join(tmpd, `worker-ocr-${id}`);
  await mkdir(folder);
  for (const [n, body] of Object.entries(files)) await writeFile(join(folder, n), body);
  const links = await linksTo(folder);
  const input = join(root, `in-${id}.pdf`);
  await writeFile(input, "input bytes");
  const h = enterItem(input, folder);
  const stop = new AbortController();
  stops.push(stop);
  const drains: Array<() => Promise<void>> = [];
  const lockStop = opts.lockStop ?? stop.signal;
  const ends = { lockStop, closed: opts.closed ?? (() => false), watchClose: (drain: () => Promise<void>) => void drains.push(drain), boundMs: opts.boundMs ?? 300 };
  const d = beginDestruction(root, "p1", ends);
  coverPlan(d, [{ sourceId: "s1", assetId: id, path: `in-${id}.pdf` }]);
  await endJobsOn(d, 20);
  const aside = join(tmpd, readdirSync(tmpd).find((n) => n.startsWith(`worker-ocr-${id}-`))!);
  h.leave();
  await endDestruction(d, opts.destroyed ?? true, opts.boundMs ?? 300);
  return { aside, folder, links, drains, stop, h };
}

function enterItem(input: string, folder: string) {
  const h = enterJob({ root, projectId: "p1", input, folder });
  if (!h) throw new Error("refused");
  activeTemp.add(basename(folder));
  return h;
}

describe("FR-837 (R892): the owner of a set-aside folder whose overwrite failed", () => {
  it("R2. carry on past one file: three files, the first in readdir order always refused; when endDestruction returns the other two read zeros and are gone, the refused one is still there", async () => {
    const order = ["a.txt", "b.txt", "c.txt"];
    let first: string | undefined;
    failing((path) => {
      first ??= basename(path);
      return basename(path) === first;
    });
    const { aside, links } = await cutAndEnd(Object.fromEntries(order.map((n) => [n, `plain words of ${n}`])));
    expect(first).toBeDefined();
    const others = links.filter((l) => l.name !== first);
    expect(others).toHaveLength(2);
    for (const l of others) {
      expect(await zeros(l), l.name).toBe(true);
      expect(existsSync(join(aside, l.name)), l.name).toBe(false);
    }
    expect(existsSync(join(aside, first!))).toBe(true);
  });

  it("R3. the name is held while the owner tries: isStaleWorkDir is false, and a sweep removes nothing of it", async () => {
    retrySeams.delaysMs = [5_000, 5_000, 5_000, 5_000];
    failing((path) => basename(path) === "a.txt");
    const { aside, links } = await cutAndEnd({ "a.txt": "plain A", "b.txt": "plain B" });
    expect(isStaleWorkDir(basename(aside))).toBe(false);
    // A sweep (as the opening's and the worker client's): every stale entry of `.tmp` goes through removeStaleEntry.
    for (const n of readdirSync(tmpd)) if (isStaleWorkDir(n)) await removeStaleEntry(join(tmpd, n));
    expect(existsSync(aside)).toBe(true);
    expect(await plain(links.find((l) => l.name === "a.txt")!)).toBe(true);
    expect(retrySeams.held()).toEqual([aside]);
  });

  it("R4. the top swapped under the set-aside name: nothing of the new folder is touched, and the name is let go", async () => {
    failing((path, n) => basename(path) === "a.txt" && n === 1);
    const { aside } = await cutAndEnd({ "a.txt": "plain A" });
    expect(retrySeams.held()).toEqual([aside]);
    await rename(aside, join(root, "moved-away"));
    await mkdir(aside);
    await writeFile(join(aside, "theirs.txt"), "someone else's words");
    const [theirs] = await linksTo(aside);
    await settleWithin(1_000, () => retrySeams.held().length === 0);
    await sleep(100);
    expect(await plain(theirs!)).toBe(true);
    expect((await stat(aside)).isDirectory()).toBe(true);
    expect(existsSync(join(aside, "theirs.txt"))).toBe(true);
    expect(retrySeams.held()).toEqual([]);
    expect(activeTemp.has(basename(aside))).toBe(false);
  });

  it("R4b. a child replaced during a try (the try meets another file) is tried again, not abandoned: the new file reads zeros and the folder goes", async () => {
    const lateDir = join(root, "late");
    await mkdir(lateDir);
    const fresh = join(lateDir, "fresh.txt");
    await writeFile(fresh, "a late write of the worker, plain");
    const [late] = await linksTo(lateDir);
    failing((path, n) => {
      if (basename(path) !== "a.txt") return false;
      if (n === 1) return true;
      // The second try: after its lstat of a.txt and before its open, another file is renamed in (the open meets it).
      if (n === 2) renameSync(fresh, path);
      return false;
    });
    const { aside } = await cutAndEnd({ "a.txt": "plain A", "b.txt": "plain B" });
    expect(retrySeams.held()).toEqual([aside]);
    await settleWithin(1_000, async () => retrySeams.held().length === 0 && !existsSync(aside));
    expect(await zeros(late!)).toBe(true);
    expect(existsSync(aside)).toBe(false);
    expect(retrySeams.held()).toEqual([]);
  });

  it("R5. never overwritable: one try and four more, then a plain removal; the others read zeros, the refused one keeps its bytes, the name is let go", async () => {
    const count = failing((path) => basename(path) === "a.txt");
    const { aside, links } = await cutAndEnd({ "a.txt": "plain A", "b.txt": "plain B" });
    const refused = join(aside, "a.txt");
    expect(retrySeams.held()).toEqual([aside]);
    await settleWithin(2_000, () => retrySeams.held().length === 0);
    await sleep(250);
    expect(count(refused)).toBe(5);
    expect(existsSync(aside)).toBe(false);
    expect(await zeros(links.find((l) => l.name === "b.txt")!)).toBe(true);
    expect(await plain(links.find((l) => l.name === "a.txt")!)).toBe(true);
    expect(activeTemp.has(basename(aside))).toBe(false);
    expect(retrySeams.held()).toEqual([]);
  });

  it("R6b. the project's lock stop already aborted at the failure: the folder is removed at once", async () => {
    retrySeams.delaysMs = [5_000, 5_000, 5_000, 5_000];
    failing((path, n) => basename(path) === "a.txt" && n === 1);
    const { aside } = await cutAndEnd({ "a.txt": "plain A" }, { lockStop: AbortSignal.abort() });
    expect(existsSync(aside)).toBe(false);
    expect(retrySeams.held()).toEqual([]);
    expect(activeTemp.has(basename(aside))).toBe(false);
  });

  it("R6c. a lock during a try in flight ends the owner once: no timer is left, nothing is tried after, the folder is gone", async () => {
    let stop: AbortController | undefined;
    const count = failing((path, n) => {
      if (basename(path) !== "a.txt") return false;
      // The second try, in flight: the project is locked under it (its stop aborted), then this try fails.
      if (n === 2) stop!.abort();
      return true;
    });
    stop = new AbortController();
    stops.push(stop);
    // The job's end step frees the queue folder's held name (its one `heldTemp.delete` of that name): a spy counts its runs.
    const frees = vi.spyOn(heldTemp, "delete");
    onTestFinished(() => frees.mockRestore());
    const { aside, h, folder } = await cutAndEnd({ "a.txt": "plain A", "b.txt": "plain B" }, { lockStop: stop.signal });
    expect(retrySeams.held()).toEqual([aside]);
    await settleWithin(1_000, () => count(join(aside, "a.txt")) >= 2);
    await sleep(300);
    // Two tries, and one more ask from inside the lock: FR-828 Part 0's lock end opens the file through the guarded open
    // (which asks the same seam, refused here, so it is only deleted). Nothing after the lock.
    expect(count(join(aside, "a.txt"))).toBe(3);
    expect(retrySeams.timersRef()).toEqual([]);
    expect(retrySeams.held()).toEqual([]);
    expect(existsSync(aside)).toBe(false);
    expect(activeTemp.has(basename(aside))).toBe(false);
    let shredded = false;
    await Promise.race([h.shredded.then(() => void (shredded = true)), sleep(50)]);
    expect(shredded).toBe(true);
    // The end step ran exactly once.
    expect(frees.mock.calls.filter(([name]) => name === basename(folder))).toHaveLength(1);
  });

  it("R7b. a failure after the library's close has begun: removed at once, the name let go", async () => {
    retrySeams.delaysMs = [5_000, 5_000, 5_000, 5_000];
    failing((path, n) => basename(path) === "a.txt" && n === 1);
    const { aside } = await cutAndEnd({ "a.txt": "plain A" }, { closed: () => true });
    // At once: well before the first try again (5 s). The name is let go a moment after the removal has ended
    // (`endAtClose`: removal, then `settle`), so the wait is for both (FR-955: on a busy machine the check of the name
    // could come between the two).
    await settleWithin(2_000, () => !existsSync(aside) && !activeTemp.has(basename(aside)));
    expect(existsSync(aside)).toBe(false);
    expect(activeTemp.has(basename(aside))).toBe(false);
    expect(retrySeams.held()).toEqual([]);
  });

  it("R7c. the close's drain, whose removal hangs (a drive gone): it resolves within its bound, and the name is let go", async () => {
    retrySeams.delaysMs = [5_000, 5_000, 5_000, 5_000];
    failing((path) => basename(path) === "a.txt");
    const B = 300;
    const { aside, drains } = await cutAndEnd({ "a.txt": "plain A" }, { boundMs: B });
    expect(drains).toHaveLength(1);
    retrySeams.rm = () => new Promise<void>(() => {});
    const t0 = Date.now();
    const out = await Promise.race([drains[0]!().then(() => "drained"), sleep(B + 500).then(() => "hung")]);
    expect(out).toBe("drained");
    expect(Date.now() - t0).toBeLessThan(B + 500);
    expect(activeTemp.has(basename(aside))).toBe(false);
    expect(retrySeams.held()).toEqual([]);
  });

  it("M1. a lock after the library's close has begun (its drain is under way): the folder is removed when the lock has answered, nothing is left at the set-aside path, and the drain still ends", async () => {
    retrySeams.delaysMs = [5_000, 5_000, 5_000, 5_000];
    failing((path) => basename(path) === "a.txt");
    const { aside, drains, stop } = await cutAndEnd({ "a.txt": "plain A", "b.txt": "plain B" });
    expect(retrySeams.held()).toEqual([aside]);
    expect(drains).toHaveLength(1);
    // The close's drain begins (it marks the folder ended and waits), then the project is locked: no await between.
    const draining = drains[0]!();
    stop.abort();
    const atLock = existsSync(aside);
    await draining;
    expect(atLock).toBe(false);
    expect(existsSync(aside)).toBe(false);
    expect(retrySeams.held()).toEqual([]);
    expect(activeTemp.has(basename(aside))).toBe(false);
  });

  it("I1. the top swapped under the set-aside name while the timer waits, then the lock: nothing of the new folder is touched, and the name is let go", async () => {
    retrySeams.delaysMs = [5_000, 5_000, 5_000, 5_000];
    failing((path, n) => basename(path) === "a.txt" && n === 1);
    const { aside, stop } = await cutAndEnd({ "a.txt": "plain A" });
    expect(retrySeams.held()).toEqual([aside]);
    const theirs = await swapIn(aside);
    stop.abort();
    expect(existsSync(aside) && lstatSync(aside).isDirectory()).toBe(true);
    expect(existsSync(join(aside, "theirs.txt"))).toBe(true);
    expect(await plain(theirs)).toBe(true);
    expect(retrySeams.held()).toEqual([]);
    expect(activeTemp.has(basename(aside))).toBe(false);
  });

  it("I2a. the top swapped under the set-aside name during the last try: the plain removal after it touches nothing of the new folder, and the name is let go", async () => {
    let theirs: Linked | undefined;
    const count = failing((path, n) => {
      if (basename(path) !== "a.txt") return false;
      // The fifth call is the last try (one try and four more): the top is swapped in under it, then this try fails.
      if (n === 5) theirs = swapInSync(dirname(path));
      return true;
    });
    const { aside } = await cutAndEnd({ "a.txt": "plain A" });
    expect(retrySeams.held()).toEqual([aside]);
    await settleWithin(2_000, () => retrySeams.held().length === 0);
    await sleep(100);
    expect(count(join(aside, "a.txt"))).toBe(5);
    expect(theirs).toBeDefined();
    expect(existsSync(aside) && lstatSync(aside).isDirectory()).toBe(true);
    expect(existsSync(join(aside, "theirs.txt"))).toBe(true);
    expect(await plain(theirs!)).toBe(true);
    expect(retrySeams.held()).toEqual([]);
    expect(activeTemp.has(basename(aside))).toBe(false);
  });

  it("I2b. the top swapped under the set-aside name before the close's drain: the drain's removal touches nothing of the new folder, and the name is let go", async () => {
    retrySeams.delaysMs = [5_000, 5_000, 5_000, 5_000];
    failing((path) => basename(path) === "a.txt");
    const { aside, drains } = await cutAndEnd({ "a.txt": "plain A" });
    expect(retrySeams.held()).toEqual([aside]);
    const theirs = await swapIn(aside);
    await drains[0]!();
    expect(existsSync(aside) && lstatSync(aside).isDirectory()).toBe(true);
    expect(existsSync(join(aside, "theirs.txt"))).toBe(true);
    expect(await plain(theirs)).toBe(true);
    expect(retrySeams.held()).toEqual([]);
    expect(activeTemp.has(basename(aside))).toBe(false);
  });

  it("I7. a folder left in place (its rename refused), locked while its timer waits: when the lock has answered the folder is gone, the place is the empty file and its name held", async () => {
    retrySeams.delaysMs = [5_000, 5_000, 5_000, 5_000];
    failing((path) => basename(path) === "a.txt");
    // A worker job (no queue folder) whose work folder `worker-<id>` cannot be moved aside: it is left in place.
    const id = randomUUID();
    const place = join(tmpd, `worker-${id}`);
    mkdirSync(place);
    writeFileSync(join(place, "a.txt"), "plain A");
    writeFileSync(join(place, "b.txt"), "plain B");
    const input = join(root, `in-${id}.mp3`);
    writeFileSync(input, "input");
    hooks.renameFails = (from) => from === place;
    const h = enterJob({ root, projectId: "p1", input })!;
    // As the worker client does at the cut.
    h.signal.addEventListener("abort", () => {
      const a = setAsideAndHold(place);
      if (a !== undefined) h.setAside(a);
    });
    const stop = new AbortController();
    stops.push(stop);
    const d = beginDestruction(root, "p1", { lockStop: stop.signal, closed: () => false, watchClose: () => {}, boundMs: 300 });
    coverPlan(d, [{ sourceId: "s1", assetId: id, path: `in-${id}.mp3` }]);
    await endJobsOn(d, 20);
    h.leave();
    await endDestruction(d, true, 300);
    const isEmptyFile = () => {
      const st = lstatSync(place, { throwIfNoEntry: false });
      return st !== undefined && st.isFile() && st.size === 0;
    };
    expect(retrySeams.held()).toEqual([place]);
    expect(lstatSync(place).isDirectory()).toBe(true);
    stop.abort();
    expect(isEmptyFile()).toBe(true);
    await sleep(200);
    expect(isEmptyFile()).toBe(true);
    expect(heldTemp.has(basename(place))).toBe(true);
    expect(retrySeams.held()).toEqual([]);
  });

  it("M5. nothing is at the set-aside path when it is set aside (removed before its identity is taken): the name is let go and the end step runs", async () => {
    const input = join(root, "in-m5.mp3");
    await writeFile(input, "input");
    const h = enterJob({ root, projectId: "p1", input })!;
    const aside = join(tmpd, `worker-${randomUUID()}-${randomUUID()}`);
    await mkdir(aside);
    // As the worker client does at the cut (setAsideAndHold, then setAside), with the folder removed in between.
    h.signal.addEventListener("abort", () => {
      activeTemp.add(basename(aside));
      rmSync(aside, { recursive: true, force: true });
      h.setAside(aside);
    });
    const d = beginDestruction(root, "p1", { closed: () => false, watchClose: () => {}, boundMs: 300 });
    coverPlan(d, [{ sourceId: "s1", assetId: "a1", path: "in-m5.mp3" }]);
    await endJobsOn(d, 20);
    h.leave();
    await endDestruction(d, true, 300);
    expect(activeTemp.has(basename(aside))).toBe(false);
    expect(retrySeams.held()).toEqual([]);
    let shredded = false;
    await Promise.race([h.shredded.then(() => void (shredded = true)), sleep(50)]);
    expect(shredded).toBe(true);
  });

  it("R9. no hold-up: with the real delays, endDestruction returns at once after a failure, and the owner's timer does not keep the process alive", async () => {
    retrySeams.delaysMs = undefined;
    failing((path) => basename(path) === "a.txt");
    const t0 = Date.now();
    const { aside } = await cutAndEnd({ "a.txt": "plain A" });
    expect(Date.now() - t0).toBeLessThan(1_000);
    expect(retrySeams.held()).toEqual([aside]);
    expect(retrySeams.timersRef()).toEqual([false]);
  });
});

describe("FR-837 (R892): shredPath with carryOn", () => {
  it("I4. a sub-folder swapped for a link to an outside folder during the walk ends that folder's walk at once: nothing outside is overwritten or removed", async () => {
    const dir = join(root, "walk");
    const sub = join(dir, "sub");
    mkdirSync(sub, { recursive: true });
    writeFileSync(join(sub, "x.txt"), "plain X");
    writeFileSync(join(sub, "y.txt"), "plain Y");
    const outside = join(root, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "x.txt"), "outside X, not the walk's");
    writeFileSync(join(outside, "y.txt"), "outside Y, not the walk's");
    const kept = await linksTo(outside);
    let swapped = false;
    shredSeams.failFor = (path) => {
      if (swapped || dirname(path) !== sub) return false;
      // The first file of the sub-folder: the sub-folder is swapped for a link to the outside folder, then this file fails.
      renameSync(sub, join(root, "sub-away"));
      symlinkSync(outside, sub, "dir");
      swapped = true;
      return true;
    };
    const st = lstatSync(dir, { bigint: true });
    const err = await shredPath(dir, { dev: st.dev, ino: st.ino }, { carryOn: true }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(swapped).toBe(true);
    expect(err).toBeInstanceOf(Error);
    for (const l of kept) {
      expect(existsSync(join(outside, l.name)), l.name).toBe(true);
      expect(await plain(l), l.name).toBe(true);
    }
    expect(lstatSync(sub).isSymbolicLink()).toBe(true);
  });
});

describe("FR-834 S14: a left job's telling is bounded on both paths", () => {
  for (const destroyed of [true, false]) {
    it(`S14 (${destroyed ? "a change that went through" : "a failed destruction"}). a job whose onAfter never settles: endDestruction resolves within its bound and a margin`, async () => {
      const input = join(root, "in.mp3");
      await writeFile(input, "input");
      const h = enterJob({ root, projectId: "p1", input })!;
      h.onAfter(() => new Promise<void>(() => {}));
      const d = beginDestruction(root, "p1");
      coverPlan(d, [{ sourceId: "s1", assetId: "a1", path: "in.mp3" }]);
      await endJobsOn(d, 20);
      h.leave();
      const out = await Promise.race([endDestruction(d, destroyed, 200).then(() => "returned"), sleep(200 + 300).then(() => "still waiting")]);
      expect(out).toBe("returned");
    });
  }
});
