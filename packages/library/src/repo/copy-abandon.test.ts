/**
 * FR-780 (R715): a change whose copy of a source file stops answering is given up when a stop has been asked — a lock
 * of ANY project, the library's close, or the caller's own stop (`withSourceStop`) — once the source has given nothing
 * for SOURCE_STALL_MS, and taken back through its existing failure path while the read is still held: no temp file, no
 * destination, no marker, no audit event. The copy is held by the seam `sourceTest.before("copy")`; the stall limit
 * runs on a manual clock. A change with no source read is never cut (R379, R247 d).
 */
import { mkdir, readFile, readdir, rename } from "node:fs/promises";
import { join } from "node:path";
import type { Project } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import { OPEN_GOV, addSource, auditEvents, makeKit, makeProject, plainOf, scratchFile, walk, type Kit } from "../export/test-kit.js";
import { SourceAbandonedError, currentSourceStop, sourceTest, withSourceStop, type SourceClock, type SourceStep } from "../fs/source-stop.js";
import { openLibrary } from "../library.js";
import { LibraryClosedError, ProjectLockedError } from "./errors.js";
import { openLine } from "./io.js";
import { importChange, projectDataKey, relinkLinkedAsset } from "./repo.js";
import { PURPOSE_CHANGES } from "./sealed-purposes.js";
import { openTestRepo } from "./testing.js";
import { pendingMarkers } from "./txn.js";

const GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
captureMethods: [manual_upload, refman_import, downloader]
processing:
  metadata_lookup: []
`;
const STORE = { action: "store" as const, store: { identifiable: false, hasLocation: false } };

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

let kit: Kit;
let clock: ReturnType<typeof manualClock>;
/** Holds released before `afterEach` closes anything (R706: a close must never wait on a test's own hold). */
const letGoBeforeClose: Array<() => void> = [];

beforeEach(async () => {
  kit = await makeKit("ao-copy-abandon-");
  clock = manualClock();
  sourceTest.clock = clock;
});
afterEach(async () => {
  for (const r of letGoBeforeClose.splice(0)) r();
  sourceTest.before = undefined;
  sourceTest.clock = undefined;
  await kit.close();
});

/**
 * Holds the copy of `path` (only that file) at the seam: `reached` resolves once the copy waits there; `release` lets
 * it go (also when the test ends, and before `afterEach` closes the library).
 */
function holdCopyOf(path: string): { reached: Promise<void>; release: () => void; released: () => boolean } {
  return holdAt("copy", path);
}

/** As `holdCopyOf`, for any step of the seam. */
function holdAt(step: SourceStep, path: string): { reached: Promise<void>; release: () => void; released: () => boolean } {
  let release!: () => void;
  let wasReleased = false;
  const gate = new Promise<void>((r) => (release = () => ((wasReleased = true), r())));
  let reach!: () => void;
  const reached = new Promise<void>((r) => (reach = r));
  sourceTest.before = async (st, p) => {
    if (st !== step || p !== path) return;
    reach();
    await gate;
  };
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

const folderOf = (p: Project) => join(kit.lib.root, kit.repo.getProject(p.id).folder);
const noTemp = (paths: string[]) => paths.filter((x) => /\.tmp-/.test(x));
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
const withFile = (path: string) => ({ files: [{ path, role: "original" as const, handling: "copy" as const }] });

describe("a change whose copy stops answering (FR-780)", () => {
  it("a change whose copy is given up fails while the read is still held: no temp file, no destination, no marker, no new audit event", async () => {
    const p = await makeProject(kit, GOV);
    const file = await scratchFile(kit, "paper.pdf", "%PDF-1.4 a paper");
    const before = await walk(folderOf(p));
    const auditBefore = (await auditEvents(kit, p)).length;
    const hold = holdCopyOf(file);
    const ctl = new AbortController();
    const change = errOf(withSourceStop(ctl.signal, () => addSource(kit, p, { title: "Held", ...withFile(file) })));
    await hold.reached;
    const reason = new Error("stopped by the caller");
    ctl.abort(reason);
    expect(clock.armed()).toBe(1);
    clock.fire();
    const err = await change;
    expect(err).toBeInstanceOf(SourceAbandonedError);
    expect((err as SourceAbandonedError).step).toBe("copy");
    expect((err as SourceAbandonedError).reason).toBe(reason);
    expect(hold.released()).toBe(false);
    const after = await walk(folderOf(p));
    expect(noTemp(after)).toEqual([]);
    expect(after).toEqual(before);
    expect(await pendingMarkers(kit.lib.root)).toBe(0);
    expect((await auditEvents(kit, p)).length).toBe(auditBefore);
    expect(noTemp(await walk(kit.lib.root))).toEqual([]);
    expect(kit.repo.integrityWarnings).toEqual([]);
    expect(hold.released()).toBe(false);
  });

  it("a later change of the same project runs while the abandoned read is still held", async () => {
    const p = await makeProject(kit, GOV);
    const file = await scratchFile(kit, "paper.pdf", "%PDF-1.4 held");
    const other = await scratchFile(kit, "other.pdf", "%PDF-1.4 other");
    const hold = holdCopyOf(file);
    const ctl = new AbortController();
    const change = errOf(withSourceStop(ctl.signal, () => addSource(kit, p, { title: "Held", ...withFile(file) })));
    await hold.reached;
    ctl.abort();
    clock.fire();
    expect(await change).toBeInstanceOf(SourceAbandonedError);
    const sf = await addSource(kit, p, { title: "Next", ...withFile(other) });
    expect(sf.assets).toHaveLength(1);
    expect(await readFile(join(kit.lib.root, sf.assets[0]!.path), "utf8")).toBe("%PDF-1.4 other");
    expect(hold.released()).toBe(false);
  });

  it("locking an encrypted project while its change's copy is held wipes the key after the clock fires, before the read is released; the change rejects with SourceAbandonedError", async () => {
    const p = await makeProject(kit, GOV, true);
    const file = await scratchFile(kit, "paper.pdf", "%PDF-1.4 secret");
    const hold = holdCopyOf(file);
    const change = errOf(addSource(kit, p, { title: "Held", ...withFile(file) }));
    await hold.reached;
    const ringKey = projectDataKey(kit.repo, p.id)!.key;
    expect(clock.armed()).toBe(0); // no limit before a stop
    const locking = kit.repo.lockProject(p.id);
    const s = settledFlag(locking);
    expect(clock.armed()).toBe(1);
    await turns();
    expect(s.settled).toBe(false); // the lock waits for the change in progress (R379) ...
    clock.fire(); // ... until its source has given nothing for the limit
    await locking;
    expect(() => projectDataKey(kit.repo, p.id)).toThrow(ProjectLockedError);
    expect(ringKey.every((x) => x === 0)).toBe(true); // the key is wiped
    expect(kit.repo.isUnlocked(p.id)).toBe(false);
    const err = await change;
    expect(err).toBeInstanceOf(SourceAbandonedError);
    expect((err as SourceAbandonedError).reason).toBeInstanceOf(ProjectLockedError);
    expect(noTemp(await walk(kit.lib.root))).toEqual([]);
    expect(await pendingMarkers(kit.lib.root)).toBe(0);
    expect(hold.released()).toBe(false);
  });

  it("locking project B while a change of project A holds its copy arms A's stall rule; B's key is wiped once it fires; A's change is taken back; A's key is untouched", async () => {
    const a = await makeProject(kit, GOV, true);
    const aKey = Buffer.from(projectDataKey(kit.repo, a.id)!.key);
    const b = await makeProject(kit, GOV, true);
    const file = await scratchFile(kit, "paper.pdf", "%PDF-1.4 A");
    const before = await walk(folderOf(a));
    const hold = holdCopyOf(file);
    const change = errOf(addSource(kit, a, { title: "Held", ...withFile(file) }));
    await hold.reached;
    const ringKey = projectDataKey(kit.repo, b.id)!.key;
    const locking = kit.repo.lockProject(b.id);
    const s = settledFlag(locking);
    await turns();
    expect(s.settled).toBe(false);
    expect(clock.armed()).toBe(1);
    clock.fire();
    await locking;
    expect(() => projectDataKey(kit.repo, b.id)).toThrow(ProjectLockedError);
    expect(ringKey.every((x) => x === 0)).toBe(true);
    const err = await change;
    expect(err).toBeInstanceOf(SourceAbandonedError);
    expect((err as SourceAbandonedError).reason).toMatchObject({ name: "ProjectLockedError", projectId: b.id });
    expect(await walk(folderOf(a))).toEqual(before);
    expect(await pendingMarkers(kit.lib.root)).toBe(0);
    expect(kit.repo.isUnlocked(a.id)).toBe(true);
    expect(hold.released()).toBe(false);
    // A's key is untouched: still in the ring, the same bytes, and A's next change seals and opens with it.
    expect(Buffer.from(projectDataKey(kit.repo, a.id)!.key).equals(aKey)).toBe(true);
    const next = await addSource(kit, a, { title: "After", ...withFile(await scratchFile(kit, "next.pdf", "%PDF-1.4 next")) });
    expect(next.assets[0]!.path.endsWith(".enc")).toBe(true);
    expect((await plainOf(kit, a, next.assets[0]!.path)).toString("utf8")).toBe("%PDF-1.4 next");
  });

  it("a lock asked of a project that is NOT encrypted arms nothing: the change holding its copy goes on waiting, and the lock settles as before, after it", async () => {
    const a = await makeProject(kit, GOV);
    const u = await makeProject(kit, GOV);
    const file = await scratchFile(kit, "paper.pdf", "%PDF-1.4 U");
    const hold = holdCopyOf(file);
    const change = errOf(addSource(kit, a, { title: "Held", ...withFile(file) }));
    await hold.reached;
    const locking = kit.repo.lockProject(u.id);
    const s = settledFlag(locking);
    await turns();
    expect(clock.armed()).toBe(0); // the turn's stop was not aborted: no limit runs
    expect(s.settled).toBe(false); // as before: it waits for the change in progress
    clock.fire(); // nothing armed: nothing is cut
    await turns();
    hold.release();
    const out = await change;
    expect(out).toBe("resolved");
    await locking;
    expect(kit.repo.isUnlocked(u.id)).toBe(true);
    expect(kit.repo.isUnlocked(a.id)).toBe(true);
  });

  it("re-checking a linked file inside the relink change is given up under a stop once it stops answering", async () => {
    const a = await makeProject(kit, GOV);
    const b = await makeProject(kit, GOV, true);
    const linkedAt = await scratchFile(kit, "linked.pdf", "%PDF-1.4 linked");
    const sf = await addSource(kit, a, { title: "Linked", files: [{ path: linkedAt, role: "original", handling: "link" }] });
    const asset = sf.assets[0]!;
    expect(asset.linked).toBeDefined();
    const moved = join(kit.lib.root, "Relinked", "linked.pdf");
    await mkdir(join(kit.lib.root, "Relinked"), { recursive: true });
    await rename(linkedAt, moved);
    const before = await walk(folderOf(a));
    const hold = holdAt("hash", moved);
    const relink = errOf(relinkLinkedAsset(kit.repo, a.id, sf.source.id, asset.id, "Relinked/linked.pdf"));
    await within(hold.reached, 10_000, "the relink's hash to reach the seam");
    const locking = kit.repo.lockProject(b.id);
    const s = settledFlag(locking);
    await turns();
    expect(s.settled).toBe(false);
    expect(clock.armed()).toBe(1);
    clock.fire();
    await locking;
    const err = await relink;
    expect(err).toMatchObject({ name: "SourceAbandonedError", step: "hash" });
    expect(await walk(folderOf(a))).toEqual(before);
    expect(await pendingMarkers(kit.lib.root)).toBe(0);
    expect(hold.released()).toBe(false);
  });

  it("the library's close returns while a change's copy is held, once the clock fires; after reopening there is no marker and no 'rolled-back-incomplete-write' warning", async () => {
    const p = await makeProject(kit, GOV);
    const file = await scratchFile(kit, "paper.pdf", "%PDF-1.4 closing");
    const hold = holdCopyOf(file);
    const change = errOf(addSource(kit, p, { title: "Held", ...withFile(file) }));
    await hold.reached;
    const closing = kit.lib.close();
    const s = settledFlag(closing);
    await turns();
    expect(s.settled).toBe(false); // a record already being created is waited for (R247 d) ...
    expect(clock.armed()).toBe(1);
    clock.fire(); // ... until its source has given nothing for the limit
    await closing;
    const err = await change;
    expect(err).toBeInstanceOf(SourceAbandonedError);
    expect((err as SourceAbandonedError).reason).toBeInstanceOf(LibraryClosedError);
    expect(hold.released()).toBe(false);
    expect(await pendingMarkers(kit.lib.root)).toBe(0);
    expect(noTemp(await walk(kit.lib.root))).toEqual([]);
    const again = await openLibrary(kit.lib.root, { clock: () => new Date(), deviceId: "dev-B", hostname: "host-B", pid: process.pid, isPidAlive: () => true, appConfigDir: join(kit.tmp, "config"), settleMs: 0, setInterval: () => ({}), clearInterval: () => {} });
    onTestFinished(() => again.close());
    expect(again.mode).toBe("read-write");
    const repo2 = await openTestRepo(again, new KeyRing(), { tz: "UTC", scryptN: 2 ** 10 });
    expect(repo2.integrityWarnings.filter((w) => w.kind === "rolled-back-incomplete-write")).toEqual([]);
    expect(repo2.integrityWarnings).toEqual([]);
    expect((await walk(join(again.root, kit.repo.getProject(p.id).folder))).filter((x) => x.startsWith("Sources/"))).toEqual([]);
    await again.close();
  });

  it("a lock asked during one turn does not arm the stall rule in the next turn", async () => {
    const a = await makeProject(kit, GOV);
    const b = await makeProject(kit, GOV, true);
    let firstAborted: boolean | undefined;
    let firstReason: unknown;
    let locking: Promise<void> | undefined;
    const first = importChange(
      kit.repo,
      a.id,
      STORE,
      async (ops) => {
        locking = kit.repo.lockProject(b.id);
        firstAborted = ops.tx.sourceStop()?.aborted;
        firstReason = ops.tx.sourceStop()?.reason;
      },
      { op: "test.first" },
    );
    const second = importChange(kit.repo, a.id, STORE, async (ops) => ({ stop: ops.tx.sourceStop(), current: currentSourceStop() }), { op: "test.second" });
    await first;
    await locking;
    const s2 = await second;
    expect(firstAborted).toBe(true);
    expect(firstReason).toBeInstanceOf(ProjectLockedError);
    expect(s2.stop).toBeDefined(); // the turn's own stop ...
    expect(s2.stop!.aborted).toBe(false); // ... fresh, not the one the lock aborted
    expect(s2.current).toBeUndefined();
    expect(clock.armed()).toBe(0);
  });

  it("a lock or close during a change with no source read changes nothing", async () => {
    const p = await makeProject(kit, GOV, true);
    const sf = await addSource(kit, p, { title: "A source" });
    const key = Buffer.from(projectDataKey(kit.repo, p.id)!.key);
    const changes = join(folderOf(p), "changes");
    const linesOf = async () => {
      const out: string[] = [];
      for (const n of (await readdir(changes)).filter((x) => x.endsWith(".jsonl")).sort()) out.push(...(await readFile(join(changes, n), "utf8")).split("\n").filter((l) => l.trim()));
      return out;
    };
    const before = await linesOf();
    let locking: Promise<void> | undefined;
    await importChange(
      kit.repo,
      p.id,
      STORE,
      async (ops) => {
        locking = kit.repo.lockProject(p.id);
        await turns();
        const cur = await ops.readSource(sf.source.id);
        await ops.writeSource(cur, { ...cur, source: { ...cur.source, caseAttributes: { ...cur.source.caseAttributes, note: "Written under a lock asked" } } });
      },
      { op: "test.note" },
    );
    await locking;
    expect(kit.repo.isUnlocked(p.id)).toBe(false);
    const after = await linesOf();
    expect(after.length).toBeGreaterThan(before.length);
    const opened = after.map((l) => openLine(key, p.id, l, PURPOSE_CHANGES));
    expect(opened.join("\n")).toContain("Written under a lock asked");
    // The close: a change with no source read finishes and is recorded before the lock goes (R247 d).
    const q = await makeProject(kit, OPEN_GOV);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    letGoBeforeClose.push(() => release());
    let entered!: () => void;
    const inside = new Promise<void>((r) => (entered = r));
    const held = importChange(
      kit.repo,
      q.id,
      STORE,
      async () => {
        entered();
        await gate;
      },
      { op: "test.closing" },
    );
    await inside;
    const closing = kit.lib.close();
    const s = settledFlag(closing);
    await turns();
    expect(s.settled).toBe(false); // the change in its turn is waited for, with no limit
    release();
    await held;
    await closing;
    expect((await auditEvents(kit, q)).map((e) => e.details?.op)).toContain("test.closing");
    expect(await pendingMarkers(kit.lib.root)).toBe(0);
    expect(clock.armed()).toBe(0);
  });
});
