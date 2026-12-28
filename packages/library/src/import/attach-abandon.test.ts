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
import { readFileSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { Dispatcher, MockAgent } from "undici";
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { FOLDER_NOT_ANSWERING_TEXT, IN_LIBRARY_TEXT, attachClosedSentence } from "@ao/shared";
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

/** The project's audit events, in order (an unencrypted project's lines are plain JSON). */
async function auditOf(pid: string): Promise<Array<Record<string, unknown>>> {
  const dir = join(lib.root, repo.getProject(pid).folder, "audit");
  const out: Array<Record<string, unknown>> = [];
  for (const f of (await readdir(dir)).sort()) for (const line of (await readFile(join(dir, f), "utf8")).split("\n")) if (line.trim()) out.push(JSON.parse(line) as Record<string, unknown>);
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

  it("reads held and then released with no stop asked: the same audit entries and source.json as an unheld drop", async () => {
    const p = await project();
    const q = await project();
    const bytes = await buildPdf({ title: "A paper that answers late", author: "Ana Souza", lines: ["A paper that answers late."] });
    const twin = join(tmp, "Twin", "paper.pdf");
    const path = join(tmp, "Share", "paper.pdf");
    for (const f of [twin, path]) {
      await mkdir(dirname(f), { recursive: true });
      await writeFile(f, bytes);
    }
    const auditFrom = { [p.id]: (await auditOf(p.id)).length, [q.id]: (await auditOf(q.id)).length };
    const [unheld] = await attachWith().attachFiles(q.id, [twin]);
    // The hash, the metadata and the copy are each held, then let go with no stop asked.
    const steps = ["hash", "metadata", "copy"] as const;
    const held = steps.map((step) => holdAt(step, path));
    const outcome = attachWith().attachFiles(p.id, [path]);
    const s = settledFlag(outcome);
    for (const h of held) {
      await within(h.reached, 20_000, "a held read to reach the seam");
      await turns();
      expect(s.settled).toBe(false);
      h.release();
    }
    const [r] = await within(outcome, 20_000, "the attach to answer");
    expect(["created", "needs-review"]).toContain(r!.outcome);
    expect({ outcome: r!.outcome, reason: r!.reason }).toEqual({ outcome: unheld!.outcome, reason: unheld!.reason });
    expect(clock.armed()).toBe(0);
    const norm = async (pid: string, sourceId: string) => {
      const proj = repo.getProject(pid);
      const sf = await repo.getSource(pid, sourceId);
      const srcDir = (await walk(join(lib.root, proj.folder))).find((x) => x.startsWith("Sources/") && x.endsWith("/source.json"))!;
      const ids = [pid, sourceId, proj.folder, dirname(srcDir), ...sf.assets.map((a) => a.id)];
      const clean = (text: string) => {
        let t = text;
        for (const [i, id] of ids.entries()) t = t.split(id).join(`<id${i}>`);
        return JSON.parse(t, (k, v: unknown) =>
          ["at", "seq", "hash", "prevHash", "txn", "capturedAt", "createdAt", "updatedAt", "addedAt"].includes(k) ? "<x>" : typeof v === "string" && /^\d{4}-\d\d-\d\dT/u.test(v) ? "<time>" : v,
        ) as unknown;
      };
      return {
        audit: (await auditOf(pid)).slice(auditFrom[pid]).map((e) => clean(JSON.stringify(e))),
        source: clean(await readFile(join(lib.root, proj.folder, srcDir), "utf8")),
      };
    };
    const a = await norm(p.id, r!.sourceId!);
    const b = await norm(q.id, unheld!.sourceId!);
    expect(a.audit.length).toBeGreaterThan(0);
    expect(a.audit).toEqual(b.audit);
    expect(a.source).toEqual(b.source);
  });

  it.each([
    ["the real path", "link"],
    ["the in-library check", "real"],
  ] as const)("the library's closing while %s is held answers cancelled at once; nothing written; the store turn is free", async (_what, which) => {
    const p = await project();
    const real = await put("paper.pdf", "A paper behind a link");
    const link = join(tmp, "Elsewhere", "link.pdf");
    await mkdir(dirname(link), { recursive: true });
    await symlink(real, link);
    const before = await snapshot(lib.root);
    // The real path is read for the link as given; the in-library check for the file it leads to.
    const hold = holdAt("realpath", which === "link" ? link : real);
    const closing = new AbortController();
    const outcome = attachWith({ closing: closing.signal }).attachFiles(p.id, [link]);
    await within(hold.reached, 20_000, "the read to reach the seam");
    closing.abort();
    expect(await within(outcome, 10_000, "the attach to answer")).toEqual([{ path: link, outcome: "cancelled", reason: attachClosedSentence("link.pdf") }]);
    expect(hold.released()).toBe(false);
    expect(await within(serialStore(repo, p.id, async () => 1), 10_000, "the next store turn")).toBe(1);
    expect(await snapshot(lib.root)).toEqual(before);
    expect(readsOf(real).filter(([st]) => st !== "realpath")).toEqual([]);
  });

  it("the caller's own stop while the copy is held: after the clock fires, 'The folder did not answer…' (the plan's rule 3); no source, no marker, no temp file", async () => {
    const p = await project();
    const path = await put("paper.pdf", "A paper whose copy stops");
    const before = await snapshot(lib.root);
    const hold = holdAt("copy", path);
    const stop = new AbortController();
    const outcome = attachWith().attachFiles(p.id, [path], { stop: stop.signal });
    const s = settledFlag(outcome);
    await within(hold.reached, 20_000, "the copy to reach the seam");
    expect(clock.armed()).toBe(0);
    stop.abort();
    expect(clock.armed()).toBe(1);
    await turns();
    expect(s.settled).toBe(false);
    clock.fire();
    expect(await within(outcome, 10_000, "the attach to answer")).toEqual([{ path, outcome: "failed", reason: NOT_ANSWERING }]);
    expect(hold.released()).toBe(false);
    expect(repo.listSourceIds(p.id)).toEqual([]);
    expect(await pendingMarkers(lib.root)).toBe(0);
    expect(noTemp(await walk(lib.root))).toEqual([]);
    expect(await snapshot(lib.root)).toEqual(before);
  });

  it("the library's closing and the project's lock asked together while the hash is held: the closing's answer, not 'locked'", async () => {
    const p = await project(true);
    const path = await put("paper.pdf", "A paper closed and locked");
    const hold = holdAt("hash", path);
    const closing = new AbortController();
    const outcome = attachWith({ closing: closing.signal }).attachFiles(p.id, [path]);
    await within(hold.reached, 20_000, "the hash to reach the seam");
    const locking = repo.lockProject(p.id); // the lock is asked first: its reason is the read's
    closing.abort();
    expect(await within(outcome, 10_000, "the attach to answer")).toEqual([{ path, outcome: "cancelled", reason: attachClosedSentence("paper.pdf") }]);
    await locking;
    expect(hold.released()).toBe(false);
  });

  it("the caller's own stop ends the attach's lookups: the request in the air is aborted", async () => {
    const p = (await repo.createProject({ name: "Looked up", governanceYaml: GOV.replace("processing:\n  metadata_lookup: []\n", ""), encryption: { enabled: false } })).project;
    const path = await put("tide.pdf", "Notes from the tide-line interviews");
    const signals: AbortSignal[] = [];
    let arrived!: () => void;
    const asked = new Promise<void>((r) => (arrived = r));
    agent
      .get("https://api.openalex.org")
      .intercept({ path: (x) => x.startsWith("/works"), method: "GET" })
      .reply(() => ({ statusCode: 404, data: "" }))
      .delay(600_000)
      .persist();
    const inner = agent;
    class Seeing extends Dispatcher {
      override dispatch(opts: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandler): boolean {
        const signal = (opts as { signal?: AbortSignal }).signal;
        if (signal && String(opts.path).startsWith("/works")) {
          signals.push(signal);
          arrived();
        }
        return inner.dispatch(opts, handler);
      }
      override close(): Promise<void> {
        return Promise.resolve();
      }
      override destroy(): Promise<void> {
        return Promise.resolve();
      }
    }
    const stop = new AbortController();
    const attach = createAttach({ repo, http: new HttpClient({ libraryRoot: lib.root, dispatcher: new Seeing() }) });
    const outcome = attach.attachFiles(p.id, [path], { stop: stop.signal });
    await within(asked, 20_000, "the lookup's request");
    expect(signals.some((x) => x.aborted)).toBe(false);
    stop.abort();
    expect(await within(outcome, 10_000, "the attach to answer")).toEqual([{ path, outcome: "cancelled" }]);
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every((x) => x.aborted)).toBe(true);
    // The metadata read let go settles once its lookups are cut: the folder is not left "outstanding".
    await within(sourceReadsOutstandingUnder(dirname(path)) ?? Promise.resolve(), 10_000, "the given-up metadata read to settle");
  });

  it("the sentence of a folder that did not answer has one home, shared with the service", () => {
    expect(ATTACH_REASONS.notAnswering).toBe(FOLDER_NOT_ANSWERING_TEXT);
    expect(FOLDER_NOT_ANSWERING_TEXT).toBe(NOT_ANSWERING);
    // Neither attach nor the service writes the sentence out itself: both take it from @ao/shared.
    for (const file of [new URL("./attach.ts", import.meta.url), new URL("../../../../apps/library-service/src/errors.ts", import.meta.url)]) {
      const text = readFileSync(file, "utf8");
      expect(text).not.toContain(NOT_ANSWERING);
      expect(text).toMatch(/import \{[^}]*\bFOLDER_NOT_ANSWERING_TEXT\b[^}]*\} from "@ao\/shared"/u);
    }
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

describe("a link swapped in at the dropped file's own name between the hash and the copy is refused (FR-623, R373 c)", () => {
  const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");
  /** At the first read of `path` after its hash (the copy's open, or the copy itself), the file becomes a link to `target`. */
  const swapAfterHash = (path: string, target: string) => {
    let hashed = false;
    let swapped = false;
    sourceTest.before = async (step, p) => {
      seen.push([step, p]);
      if (p !== path) return;
      if (step === "hash") hashed = true;
      else if (hashed && !swapped && (step === "open" || step === "copy")) {
        swapped = true;
        await rm(path);
        await symlink(target, path);
      }
    };
    return { swapped: () => swapped };
  };

  it.each([
    ["onto an existing source", true],
    ["as a new source", false],
  ] as const)("%s: nothing of the linked file is stored", async (_what, onto) => {
    const p = await project();
    const secret = await put("secret.pdf", "Another file entirely", "Private");
    let toSourceId: string | undefined;
    if (onto) {
      const first = await put("first.pdf", "The source's own paper");
      const [r] = await attachWith().attachFiles(p.id, [first]);
      toSourceId = r!.sourceId!;
    }
    const path = await put("paper.pdf", "A paper on tides");
    const swap = swapAfterHash(path, secret);
    const before = repo.listSourceIds(p.id);
    const [out] = await attachWith().attachFiles(p.id, [path], toSourceId ? { toSourceId } : {});
    expect(swap.swapped()).toBe(true);
    expect(out!.outcome).toBe("failed");
    expect(repo.listSourceIds(p.id)).toEqual(before);
    const stored = (await Promise.all(before.map((id) => repo.getSource(p.id, id)))).flatMap((sf) => sf.assets.map((a) => a.sha256));
    expect(stored).not.toContain(sha(secret));
    expect(noTemp(await walk(lib.root))).toEqual([]);
  });
});

describe("a dropped path that does not resolve is not read, even when a link in it is re-pointed afterwards (FR-623, R375 a)", () => {
  const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");
  const READS: SourceStep[] = ["stat", "sniff", "hash", "metadata", "open", "copy"];
  /**
   * At the second real-path step of `path` (the in-library check: a path that does not resolve keeps its names as
   * written, so the check is asked for the same path), `repoint` runs: the first resolve has answered by then.
   */
  const repointAtCheck = (path: string, repoint: () => Promise<void>) => {
    let asked = 0;
    let swapped = false;
    sourceTest.before = async (step, p) => {
      seen.push([step, p]);
      if (p !== path || step !== "realpath" || ++asked !== 2) return;
      await repoint();
      swapped = true;
    };
    return { swapped: () => swapped };
  };
  /** A file stored in ANOTHER project of the same library (its bytes are in no source of the project attached to). */
  const storedElsewhere = async () => {
    const q = await project();
    const [r] = await attachWith().attachFiles(q.id, [await put("held.pdf", "A file of another project", "Private")]);
    const sf = await repo.getSource(q.id, r!.sourceId!);
    return join(lib.root, sf.assets.find((a) => a.role === "original")!.path);
  };

  it.each([
    ["a dangling folder link on the way", "folder", "onto an existing source", true],
    ["a dangling folder link on the way", "folder", "as a new source", false],
    ["the file's own name a dangling link", "own", "onto an existing source", true],
    ["the file's own name a dangling link", "own", "as a new source", false],
  ] as const)("%s (%s), re-pointed into the library after the first resolve, %s: missing; nothing read, nothing stored", async (_what, shape, _how, onto) => {
    const p = await project();
    const stored = await storedElsewhere();
    let toSourceId: string | undefined;
    if (onto) {
      const [r] = await attachWith().attachFiles(p.id, [await put("first.pdf", "The source's own paper")]);
      toSourceId = r!.sourceId!;
    }
    const drop = join(tmp, "Drop");
    await mkdir(drop, { recursive: true });
    const link = shape === "folder" ? join(drop, "way") : join(drop, "own.pdf");
    const path = shape === "folder" ? join(link, basename(stored)) : link;
    await symlink(join(tmp, "nowhere", "at-all"), link);
    const before = repo.listSourceIds(p.id);
    const files = await snapshot(lib.root);
    seen = [];
    const swap = repointAtCheck(path, async () => {
      await rm(link);
      await symlink(shape === "folder" ? dirname(stored) : stored, link);
    });
    const out = await attachWith().attachFiles(p.id, [path], toSourceId ? { toSourceId } : {});
    expect(swap.swapped()).toBe(true);
    expect(sha(path)).toBe(sha(stored)); // the path now does lead to the stored file
    expect(out).toEqual([{ path, outcome: "failed", reason: ATTACH_REASONS.missing }]);
    expect(repo.listSourceIds(p.id)).toEqual(before);
    const shas = (await Promise.all(before.map((id) => repo.getSource(p.id, id)))).flatMap((sf) => sf.assets.map((a) => a.sha256));
    expect(shas).not.toContain(sha(stored));
    expect(await snapshot(lib.root)).toEqual(files);
    expect(noTemp(await walk(lib.root))).toEqual([]);
    expect(readsOf(path).map(([st]) => st)).toEqual(["realpath", "realpath"]);
    expect(seen.filter(([st]) => READS.includes(st))).toEqual([]);
  });

  // No program re-points anything here: the path as dropped does not resolve (one link too many for the system), but
  // the path the two checks are asked with (its real folder, then the name as written) does. Whether the path is
  // "there" is decided by the first, strict resolve alone; a second look at the checks' path would read through the
  // links still in it. (At the start of FR-623 this drop was read and then refused by the copy; now it is not read.)
  it.skipIf(process.platform === "win32")("a path that does not resolve as dropped, though the path the checks use does: missing; nothing read", async () => {
    const p = await project();
    const file = await put("paper.pdf", "A paper behind too many links");
    const sub = join(tmp, "Chain");
    await mkdir(sub);
    // The longest chain of links the system still follows from the real folder (40 on Linux, 32 on macOS).
    let head = file;
    for (let i = 0; i < 100; i++) {
      const l = join(sub, `n${i}`);
      await symlink(head, l);
      if (!(await stat(l).catch(() => null))) {
        await rm(l);
        break;
      }
      head = l;
    }
    expect(head).not.toBe(file);
    await symlink(sub, join(tmp, "chain-link"));
    const path = join(tmp, "chain-link", basename(head));
    await expect(realpath(path)).rejects.toThrow(); // one link more than the system follows
    expect(await realpath(head)).toBe(file); // the checks' path does resolve
    const files = await snapshot(lib.root);
    seen = [];
    expect(await attachWith().attachFiles(p.id, [path])).toEqual([{ path, outcome: "failed", reason: ATTACH_REASONS.missing }]);
    expect(repo.listSourceIds(p.id)).toEqual([]);
    expect(await snapshot(lib.root)).toEqual(files);
    expect(seen.filter(([st]) => READS.includes(st))).toEqual([]);
    expect(seen.map(([st]) => st)).toEqual(["realpath", "realpath"]);
  });

  describe("what an honest drop is told stays as it was", () => {
    // The link to a folder INSIDE the library is the one only the real parent tells: the library's own folder is also
    // known by what it is on the disk, whatever the name it is reached by.
    it.each([
      ["the library's folder", () => lib.root],
      ["a project's folder in the library", (pid: string) => join(lib.root, repo.getProject(pid).folder)],
    ] as const)("a path that is not there, written through a link to %s: the in-library sentence (by its real parent)", async (_what, target) => {
      const p = await project();
      await symlink(target(p.id), join(tmp, "lib-link"));
      const path = join(tmp, "lib-link", "not-yet", "x.pdf");
      expect(await attachWith().attachFiles(p.id, [path])).toEqual([{ path, outcome: "failed", reason: IN_LIBRARY_TEXT.file }]);
      expect(repo.listSourceIds(p.id)).toEqual([]);
    });

    it("a path that is not there, written through a link into a folder whose abandoned read is still held: the folder did not answer", async () => {
      const p = await project();
      const held = await put("held.pdf", "A paper that stops answering");
      const hold = holdAt("hash", held);
      const stop = new AbortController();
      const first = attachWith().attachFiles(p.id, [held], { stop: stop.signal });
      await within(hold.reached, 20_000, "the hash to reach the seam");
      stop.abort();
      expect(await within(first, 10_000, "the first attach")).toEqual([{ path: held, outcome: "cancelled" }]);
      const way = join(tmp, "Elsewhere", "way");
      await mkdir(dirname(way), { recursive: true });
      await symlink(dirname(held), way);
      const path = join(way, "not-there.pdf");
      expect(await within(attachWith().attachFiles(p.id, [path]), 10_000, "the attach through a link")).toEqual([{ path, outcome: "failed", reason: ATTACH_REASONS.notAnswering }]);
      expect(ATTACH_REASONS.notAnswering).toBe(NOT_ANSWERING);
      expect(repo.listSourceIds(p.id)).toEqual([]);
    });

    it("a dangling link never re-pointed: missing", async () => {
      const p = await project();
      const path = join(tmp, "Drop", "own.pdf");
      await mkdir(dirname(path), { recursive: true });
      await symlink(join(tmp, "nowhere.pdf"), path);
      expect(await attachWith().attachFiles(p.id, [path])).toEqual([{ path, outcome: "failed", reason: ATTACH_REASONS.missing }]);
      expect(repo.listSourceIds(p.id)).toEqual([]);
    });

    it("a path outside the library that is not there: missing", async () => {
      const p = await project();
      const path = join(tmp, "Drop", "never", "gone.pdf");
      expect(await attachWith().attachFiles(p.id, [path])).toEqual([{ path, outcome: "failed", reason: ATTACH_REASONS.missing }]);
    });

    it("a path inside the library that is not there: the in-library sentence", async () => {
      const p = await project();
      const path = join(lib.root, "Exports", "not-yet", "x.pdf");
      expect(await attachWith().attachFiles(p.id, [path])).toEqual([{ path, outcome: "failed", reason: IN_LIBRARY_TEXT.file }]);
    });

    it("a dangling link outside the library whose missing target would be inside it: missing", async () => {
      const p = await project();
      const path = join(tmp, "Drop", "into.pdf");
      await mkdir(dirname(path), { recursive: true });
      await symlink(join(lib.root, "Exports", "not-yet", "x.pdf"), path);
      expect(await attachWith().attachFiles(p.id, [path])).toEqual([{ path, outcome: "failed", reason: ATTACH_REASONS.missing }]);
      expect(repo.listSourceIds(p.id)).toEqual([]);
    });

    it.each([
      ["through a folder that is not there and back out", (file: string) => `${tmp}/not-there/../Share/${basename(file)}`],
      ["with a separator at its end", (file: string) => `${file}/`],
    ] as const)("a file written %s still comes in", async (_what, written) => {
      const p = await project();
      const file = await put("paper.pdf", "A paper written the long way");
      const path = written(file);
      const out = await attachWith().attachFiles(p.id, [path]);
      expect(out).toEqual([expect.objectContaining({ path, outcome: "needs-review" })]);
      const [id] = repo.listSourceIds(p.id);
      expect((await repo.getSource(p.id, id!)).assets.map((a) => a.sha256)).toContain(sha(file));
    });

    it("a link to a file outside the library still comes in, read through the file it leads to", async () => {
      const p = await project();
      const file = await put("paper.pdf", "A paper behind a healthy link");
      const link = join(tmp, "Elsewhere", "link.pdf");
      await mkdir(dirname(link), { recursive: true });
      await symlink(file, link);
      const out = await attachWith().attachFiles(p.id, [link]);
      expect(out).toEqual([expect.objectContaining({ path: link, outcome: "needs-review" })]);
      const [id] = repo.listSourceIds(p.id);
      expect((await repo.getSource(p.id, id!)).assets.map((a) => a.sha256)).toContain(sha(file));
      expect(seen.filter(([, x]) => x === link || x === file).slice(0, 3)).toEqual([
        ["realpath", link],
        ["realpath", file],
        ["stat", file],
      ]);
    });
  });
});
