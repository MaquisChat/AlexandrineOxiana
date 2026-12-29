/**
 * FR-1042 (lock side): two projects opened by one key. A restored copy of an encrypted project is sealed with the
 * original's key and carries its key id, so a lock of either wipes the key of both. What is held in memory of the
 * other one must go with that lock too: its rows in the index's memory tables (R30), its kept registers (R386 a) and
 * its lock stop (FR-769). The unlock side is NOT decided here: the tests marked "open point" hold what it does today.
 */
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { newId, type Project } from "@ao/core";
import { backupProject, restoreBackup } from "../export/backup.js";
import { PASS, addSource, auditEvents, makeKit, makeProject, type Kit } from "../export/test-kit.js";
import type { FindEntry } from "../find/types.js";
import { findCacheSize } from "../find/queue-store.js";
import { IndexHandle, createIndexSink, isIndexStale, rebuildIndex, search } from "../index/index.js";
import type { LocationEnv } from "../location.js";
import { ProjectLockedError } from "./errors.js";
import { appendFindEntriesIn, importChange, readFindQueueIn } from "./repo.js";
import type { IndexSink } from "./state.js";
import { watchCacheSize, type WatchRegisterEntry } from "./watch-register.js";

const TITLE = "Very identifying title";
const STORE = { action: "store" as const, store: { identifiable: false, hasLocation: false } };

let kit: Kit;
let handle: IndexHandle;
beforeEach(async () => {
  kit = await makeKit("ao-shared-key-");
  handle = new IndexHandle(kit.lib.root);
  await kit.reopen({ index: createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring }) });
});
afterEach(async () => {
  try {
    handle.close();
  } catch {
    // already closed
  }
  await kit.close();
});

const onDisk = (): LocationEnv => ({ homeDir: kit.tmp, platform: "linux", mounts: [{ path: "/", removable: false, network: false }] });
const found = (text = "identifying") => search(handle.db, { text }).total;
const memoryRows = () => (handle.db.prepare("SELECT COUNT(*) AS n FROM temp.t_sources").get() as { n: number }).n;
const rowsOf = (projectId: string) => search(handle.db, { projectId }).items.map((r) => ({ title: r.title, locked: r.locked }));
const OPEN_ROWS = [{ title: TITLE, locked: false }];
const LOCKED_ROWS = [{ title: "", locked: true }];
const unlocksIn = async (projectId: string) => (await auditEvents(kit, kit.repo.getProject(projectId))).filter((e) => e.action === "key.unlock").length;

/** An encrypted project with one source and a backup of it. */
async function sealedOriginal(): Promise<{ p: Project; backup: string }> {
  const p = await makeProject(kit, undefined, true, "Sealed Origin");
  await addSource(kit, p, { title: TITLE });
  const b = await backupProject(kit.repo, p.id, { locationEnv: onDisk() });
  return { p, backup: b.path };
}

/** The original and its restored copy, both open: two projects, one key. */
async function pair(): Promise<{ orig: string; copy: string }> {
  const { p, backup } = await sealedOriginal();
  const r = await restoreBackup(kit.repo, backup, { locationEnv: onDisk() });
  expect(kit.repo.getProject(r.projectId).encryption.keyId).toBe(kit.repo.getProject(p.id).encryption.keyId);
  expect(r.projectId).not.toBe(p.id);
  expect(found()).toBe(2);
  expect(kit.repo.indexErrors).toEqual([]);
  return { orig: p.id, copy: r.projectId };
}

/** The original and a copy restored with the passphrase while the original was locked: both locked. */
async function lockedPair(): Promise<{ orig: string; copy: string }> {
  const { p, backup } = await sealedOriginal();
  await kit.repo.lockProject(p.id);
  const r = await restoreBackup(kit.repo, backup, { passphrase: PASS, locationEnv: onDisk() });
  expect(kit.ring.size).toBe(0);
  expect(found()).toBe(0);
  return { orig: p.id, copy: r.projectId };
}

/** A change of `projectId` held in its write turn until `release()`. */
async function heldChange(projectId: string): Promise<{ release: () => void; done: Promise<unknown> }> {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  onTestFinished(() => release());
  let entered!: () => void;
  const inside = new Promise<void>((r) => (entered = r));
  const done = importChange(kit.repo, projectId, STORE, async () => {
    entered();
    await gate;
  }, { op: "test.shared-key-lock" });
  await inside;
  return { release, done };
}

const regEntry = (): WatchRegisterEntry => ({
  key: "f-1.pdf",
  file: "f-1.pdf",
  sourceId: newId(),
  sha256: "a".repeat(64),
  size: 10,
  mtimeNs: "1763000000123456789",
  state: "in-library",
  at: "2026-11-10T09:30:00.000Z",
});
const findEntry = (projectId: string): FindEntry => ({
  id: newId(),
  projectId,
  typed: "Quillfeather, Zorblatt Grammar",
  state: "looking-up",
  createdAt: "2026-11-10T09:30:00.000Z",
  updatedAt: "2026-11-10T09:30:00.000Z",
  attempts: 0,
});
/** Fills and reads once the watched-folders register and the Find queue of a project, so both are kept in memory. */
async function keepRegisters(projectId: string): Promise<void> {
  const watchId = newId();
  await kit.repo.recordWatchedFiles(projectId, watchId, [regEntry()]);
  await appendFindEntriesIn(kit.repo, projectId, [findEntry(projectId)], "add");
  await kit.repo.watchRegister(projectId, watchId);
  await readFindQueueIn(kit.repo, projectId);
}

describe("FR-1042: a lock of one of two projects that share a key takes the other's memory with it", () => {
  it("1. idle path, lock of the original: the copy's titles leave the index's memory", async () => {
    const { orig, copy } = await pair();
    await kit.repo.lockProject(orig);
    expect(kit.ring.size).toBe(0);
    expect(found()).toBe(0);
    expect(memoryRows()).toBe(0);
    expect(rowsOf(copy)).toEqual(LOCKED_ROWS);
    expect(rowsOf(orig)).toEqual(LOCKED_ROWS);
    expect(kit.repo.indexErrors).toEqual([]);
  });

  it("2. the other way round: a lock of the copy clears the original's titles", async () => {
    const { orig, copy } = await pair();
    await kit.repo.lockProject(copy);
    expect(found()).toBe(0);
    expect(memoryRows()).toBe(0);
    expect(rowsOf(orig)).toEqual(LOCKED_ROWS);
    expect(rowsOf(copy)).toEqual(LOCKED_ROWS);
  });

  it("3. queued path: the copy's titles are gone at the ask, before the change in progress ends, and after the lock settled", async () => {
    const { orig, copy } = await pair();
    const plain = await makeProject(kit, undefined, false, "Plain");
    const held = await heldChange(plain.id);
    const locking = kit.repo.lockProject(orig);
    try {
      expect(found()).toBe(0);
      expect(memoryRows()).toBe(0);
      expect(rowsOf(copy)).toEqual(LOCKED_ROWS);
      expect(kit.repo.lockPending(copy)).toBe(false); // the sharer's own lock state is not touched
    } finally {
      held.release();
      await held.done;
      await locking;
    }
    expect(kit.ring.size).toBe(0);
    expect(found()).toBe(0);
    expect(memoryRows()).toBe(0);
    expect(rowsOf(copy)).toEqual(LOCKED_ROWS);
  });

  it("3b. a copy indexed inside the turn the lock waits for is not left in memory behind the lock", async () => {
    const { p, backup } = await sealedOriginal();
    const base = createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring });
    let sourcesSeen = 0;
    let locking: Promise<void> | undefined;
    const sink: IndexSink = {
      ...base,
      indexSource(sf, text) {
        if (!sf.source.projectIds.includes(p.id)) sourcesSeen++;
        return base.indexSource(sf, text);
      },
      indexProject(project) {
        // The restore's last index write of the copy (its sources are in the index): the lock is asked here.
        if (project.id !== p.id && sourcesSeen > 0 && !locking) locking = kit.repo.lockProject(p.id);
        return base.indexProject(project);
      },
    };
    await kit.reopen({ index: sink });
    const r = await restoreBackup(kit.repo, backup, { locationEnv: onDisk() });
    expect(locking).toBeDefined();
    await locking;
    expect(kit.ring.size).toBe(0);
    expect(memoryRows()).toBe(0);
    expect(found()).toBe(0);
    expect(rowsOf(r.projectId)).toEqual(LOCKED_ROWS);
  });

  it("4. the copy's kept registers (watched folders, Find queue) are dropped with the original's lock", async () => {
    const { orig, copy } = await pair();
    await keepRegisters(copy);
    expect(watchCacheSize(kit.repo)).toBe(1);
    expect(findCacheSize(kit.repo)).toBe(1);
    await kit.repo.lockProject(orig);
    expect(watchCacheSize(kit.repo)).toBe(0);
    expect(findCacheSize(kit.repo)).toBe(0);
  });

  it("5. the copy's lock stop is aborted with the original's lock, its reason naming the copy", async () => {
    const { orig, copy } = await pair();
    const stop = kit.repo.lockStopOf(copy);
    expect(stop.aborted).toBe(false);
    await kit.repo.lockProject(orig);
    expect(stop.aborted).toBe(true);
    expect(stop.reason).toBeInstanceOf(ProjectLockedError);
    expect((stop.reason as ProjectLockedError).projectId).toBe(copy);
  });

  it("6. projects that do not share the key are untouched: their titles, lock stops and kept registers stay", async () => {
    const { orig } = await pair();
    const other = await makeProject(kit, undefined, true, "Other Sealed");
    await addSource(kit, other, { title: "Another guarded heading" });
    const plain = await makeProject(kit, undefined, false, "Plain");
    await addSource(kit, plain, { title: "Openly listed heading" });
    await keepRegisters(other.id);
    const stopOther = kit.repo.lockStopOf(other.id);
    const stopPlain = kit.repo.lockStopOf(plain.id);
    expect(found("heading")).toBe(2);
    await kit.repo.lockProject(orig);
    expect(found("heading")).toBe(2);
    expect(handle.db.prepare("SELECT COUNT(*) AS n FROM temp.t_sources WHERE project_id = ?").get(other.id)).toEqual({ n: 1 });
    expect(rowsOf(other.id)).toEqual([{ title: "Another guarded heading", locked: false }]);
    expect(stopOther.aborted).toBe(false);
    expect(stopPlain.aborted).toBe(false);
    expect(watchCacheSize(kit.repo)).toBe(1);
    expect(findCacheSize(kit.repo)).toBe(1);
    expect(kit.repo.isUnlocked(other.id)).toBe(true);
  });

  it("7. a purge of the copy that fails does not keep the key, and the original is purged all the same", async () => {
    const { orig, copy } = await pair();
    const base = createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring });
    await kit.reopen({
      index: {
        ...base,
        purgeProject(projectId: string, ...more: unknown[]) {
          if (projectId === copy) throw new Error("simulated purge failure");
          return (base.purgeProject as (id: string, ...m: unknown[]) => void)(projectId, ...more);
        },
      } as IndexSink,
    });
    await kit.repo.lockProject(orig);
    expect(kit.ring.size).toBe(0);
    expect(kit.repo.indexErrors).toHaveLength(1);
    expect(kit.repo.indexErrors[0]).toMatchObject({ op: "project.lock" });
    expect(rowsOf(orig)).toEqual(LOCKED_ROWS);
    expect(memoryRows()).toBe(1); // the copy's, whose purge failed
  });
});

describe("FR-1042: what an unlock shows of the two afterwards is as it was before the lock repair", () => {
  it("8. lock the original, unlock the original: both are found again, the copy with its title", async () => {
    const { orig, copy } = await pair();
    await kit.repo.lockProject(orig);
    await kit.repo.unlockProject(orig, PASS);
    expect(kit.repo.indexErrors).toEqual([]);
    expect(found()).toBe(2);
    expect(rowsOf(copy)).toEqual(OPEN_ROWS);
    expect(rowsOf(orig)).toEqual(OPEN_ROWS);
    // and once more, the other way round
    await kit.repo.lockProject(copy);
    await kit.repo.unlockProject(copy, PASS);
    expect(found()).toBe(2);
    expect(rowsOf(copy)).toEqual(OPEN_ROWS);
    expect(rowsOf(orig)).toEqual(OPEN_ROWS);
    expect(kit.repo.indexErrors).toEqual([]);
  });

  it("8a. lock the original (queued path, asked twice over), unlock the copy, lock it, unlock the original: each as it was", async () => {
    const { orig, copy } = await pair();
    const plain = await makeProject(kit, undefined, false, "Plain");
    const held = await heldChange(plain.id);
    const locking = kit.repo.lockProject(orig);
    held.release();
    await held.done;
    await locking;
    // The copy named in an unlock: its own reload; the original's rows were taken out by its own lock and stay out.
    await kit.repo.unlockProject(copy, PASS);
    expect(rowsOf(copy)).toEqual(OPEN_ROWS);
    expect(rowsOf(orig)).toEqual(LOCKED_ROWS);
    await kit.repo.lockProject(copy);
    await kit.repo.unlockProject(orig, PASS);
    expect(rowsOf(orig)).toEqual(OPEN_ROWS);
    expect(rowsOf(copy)).toEqual(LOCKED_ROWS);
    expect(kit.repo.indexErrors).toEqual([]);
  });

  it("8b (i). open point of FR-1042, not a wish: both locked, the original unlocked: the copy counts as unlocked and its rows stay a locked project's", async () => {
    const { orig, copy } = await lockedPair();
    await kit.repo.unlockProject(orig, PASS);
    expect(kit.repo.isUnlocked(copy)).toBe(true);
    expect(rowsOf(orig)).toEqual(OPEN_ROWS);
    expect(rowsOf(copy)).toEqual(LOCKED_ROWS);
    expect(found()).toBe(1);
  });

  it("8b (ii). open point of FR-1042, not a wish: both locked, the copy unlocked: the original's rows stay a locked project's", async () => {
    const { orig, copy } = await lockedPair();
    await kit.repo.unlockProject(copy, PASS);
    expect(kit.repo.isUnlocked(orig)).toBe(true);
    expect(rowsOf(copy)).toEqual(OPEN_ROWS);
    expect(rowsOf(orig)).toEqual(LOCKED_ROWS);
    expect(found()).toBe(1);
  });

  it("8b (iii). open point of FR-1042, not a wish: lock the copy, lock the original, unlock the copy: the original's rows stay a locked project's, also after a further lock and unlock of the copy", async () => {
    const { orig, copy } = await pair();
    await kit.repo.lockProject(copy);
    await kit.repo.lockProject(orig);
    await kit.repo.unlockProject(copy, PASS);
    expect(rowsOf(copy)).toEqual(OPEN_ROWS);
    expect(rowsOf(orig)).toEqual(LOCKED_ROWS);
    await kit.repo.lockProject(copy);
    await kit.repo.unlockProject(copy, PASS);
    expect(rowsOf(copy)).toEqual(OPEN_ROWS);
    expect(rowsOf(orig)).toEqual(LOCKED_ROWS);
    expect(found()).toBe(1);
  });

  it("8b (iv). open point of FR-1042, not a wish: lock the copy, lock the original, unlock the original: the copy's rows stay a locked project's", async () => {
    const { orig, copy } = await pair();
    await kit.repo.lockProject(copy);
    await kit.repo.lockProject(orig);
    await kit.repo.unlockProject(orig, PASS);
    expect(rowsOf(orig)).toEqual(OPEN_ROWS);
    expect(rowsOf(copy)).toEqual(LOCKED_ROWS);
    expect(found()).toBe(1);
  });

  it("8c. open point of FR-1042, not a wish: a rebuild of the index between the lock and the unlock of the original: the copy's rows stay a locked project's", async () => {
    const { orig, copy } = await pair();
    await kit.repo.lockProject(orig);
    const res = await rebuildIndex(handle, kit.ring, kit.lib);
    expect([...res.lockedProjects].sort()).toEqual([orig, copy].sort());
    await kit.repo.unlockProject(orig, PASS);
    expect(kit.repo.isUnlocked(copy)).toBe(true);
    expect(rowsOf(orig)).toEqual(OPEN_ROWS);
    expect(rowsOf(copy)).toEqual(LOCKED_ROWS);
    expect(found()).toBe(1);
    expect(kit.repo.indexErrors).toEqual([]);
  });

  it("8d. the index does not count as behind after a lock and an unlock of the original", async () => {
    const { orig } = await pair();
    await rebuildIndex(handle, kit.ring, kit.lib);
    expect(found()).toBe(2);
    expect(await isIndexStale(kit.lib.root, handle.db, kit.ring)).toBe(false);
    await kit.repo.lockProject(orig);
    await kit.repo.unlockProject(orig, PASS);
    expect(found()).toBe(2);
    expect(await isIndexStale(kit.lib.root, handle.db, kit.ring)).toBe(false);
  });

  it("9. open point of FR-1042, not a wish: after an unlock of the original the copy counts as unlocked, with no unlock in its own audit log", async () => {
    const { orig, copy } = await pair();
    expect(await unlocksIn(copy)).toBe(0);
    await kit.repo.lockProject(orig);
    expect(kit.repo.isUnlocked(copy)).toBe(false);
    await kit.repo.unlockProject(orig, PASS);
    expect(kit.repo.isUnlocked(copy)).toBe(true);
    expect(await unlocksIn(copy)).toBe(0);
    expect(await unlocksIn(orig)).toBe(1);
  });
});

describe("FR-1042 (after review): a lock that falls into the reload of the project that shares the key", () => {
  /** The index sink of the kit, asking a lock of `orig` once `when()` holds after the original's own reload (polled between events). */
  async function lockAfterOwnReload(orig: string, when: () => boolean): Promise<{ arm: () => void; asked: () => Promise<void> }> {
    const base = createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring });
    let armed = false;
    let ask!: (locking: Promise<void>) => void;
    const asked = new Promise<Promise<void>>((r) => (ask = r));
    const sink: IndexSink = {
      ...base,
      async projectUnlocked(id, hold) {
        await base.projectUnlocked!(id, hold);
        if (!armed || id !== orig) return;
        armed = false;
        const tick = () => (when() ? ask(kit.repo.lockProject(orig)) : void setImmediate(tick));
        setImmediate(tick);
      },
    };
    await kit.reopen({ index: sink });
    // the reopened repository starts locked
    await kit.repo.unlockProject(orig, PASS);
    return { arm: () => (armed = true), asked: async () => await (await asked) };
  }

  it("10. lock, unlock, a lock directly after the original's own reload (before a row of the copy is back), unlock: the copy has its titles, as before the lock repair", async () => {
    const { orig, copy } = await pair();
    const { arm, asked } = await lockAfterOwnReload(orig, () => true);
    await kit.repo.unlockProject(copy, PASS);
    expect(rowsOf(copy)).toEqual(OPEN_ROWS);
    await kit.repo.lockProject(orig);
    arm();
    await kit.repo.unlockProject(orig, PASS).catch((e: unknown) => expect(e).toBeInstanceOf(ProjectLockedError));
    await asked();
    expect(kit.ring.size).toBe(0);
    await kit.repo.unlockProject(orig, PASS);
    expect(kit.repo.isUnlocked(copy)).toBe(true);
    expect(rowsOf(orig)).toEqual(OPEN_ROWS);
    expect(rowsOf(copy)).toEqual(OPEN_ROWS);
    expect(kit.repo.indexErrors).toEqual([]);
  });

  it("10b. lock, unlock, a lock in the middle of the copy's reload (two of its six rows back), unlock: the copy has all its titles, as before the lock repair", async () => {
    const p = await makeProject(kit, undefined, true, "Sealed Origin");
    for (let i = 0; i < 6; i++) await addSource(kit, p, { title: `${TITLE} ${i}` });
    const b = await backupProject(kit.repo, p.id, { locationEnv: onDisk() });
    const copy = (await restoreBackup(kit.repo, b.path, { locationEnv: onDisk() })).projectId;
    const orig = p.id;
    const copyRows = () => (handle.db.prepare("SELECT COUNT(*) AS n FROM temp.t_sources WHERE project_id = ?").get(copy) as { n: number }).n;
    const titles = (id: string) => search(handle.db, { projectId: id }).items.filter((x) => !x.locked && x.title.startsWith(TITLE)).length;
    const { arm, asked } = await lockAfterOwnReload(orig, () => copyRows() >= 2);
    await kit.repo.unlockProject(copy, PASS);
    expect(titles(copy)).toBe(6);
    await kit.repo.lockProject(orig);
    arm();
    await kit.repo.unlockProject(orig, PASS).catch((e: unknown) => expect(e).toBeInstanceOf(ProjectLockedError));
    await asked();
    expect(kit.ring.size).toBe(0);
    await kit.repo.unlockProject(orig, PASS);
    expect(kit.repo.isUnlocked(copy)).toBe(true);
    expect(titles(orig)).toBe(6);
    expect(titles(copy)).toBe(6);
    expect(kit.repo.indexErrors).toEqual([]);
  });

  it("11. a lock stop asked for the copy inside its own running turn, while the original's lock waits for that turn, is already ended", async () => {
    const { orig, copy } = await pair();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    onTestFinished(() => release());
    let entered!: () => void;
    const inside = new Promise<void>((r) => (entered = r));
    let inTurn: AbortSignal | undefined;
    const done = importChange(kit.repo, copy, STORE, async () => {
      entered();
      await gate;
      inTurn = kit.repo.lockStopOf(copy);
    }, { op: "test.shared-key-lock" });
    await inside;
    const locking = kit.repo.lockProject(orig);
    expect(kit.repo.lockPending(copy)).toBe(false); // the sharer's own lock state is not touched
    release();
    await done;
    await locking;
    expect(inTurn?.aborted).toBe(true);
    expect(inTurn?.reason).toBeInstanceOf(ProjectLockedError);
    expect((inTurn?.reason as ProjectLockedError).projectId).toBe(copy);
    expect(kit.repo.lockPending(copy)).toBe(false);
  });

  it("11b. a project with a key of its own gets a live lock stop inside its running turn while another project's lock waits", async () => {
    const { orig } = await pair();
    const other = await makeProject(kit, undefined, true, "Other Sealed");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    onTestFinished(() => release());
    let entered!: () => void;
    const inside = new Promise<void>((r) => (entered = r));
    let inTurn: AbortSignal | undefined;
    const done = importChange(kit.repo, other.id, STORE, async () => {
      entered();
      await gate;
      inTurn = kit.repo.lockStopOf(other.id);
    }, { op: "test.shared-key-lock" });
    await inside;
    const locking = kit.repo.lockProject(orig);
    release();
    await done;
    await locking;
    expect(inTurn?.aborted).toBe(false);
  });

  it("12. after a lock and an unlock of the original the copy gets a new lock stop that is not ended", async () => {
    const { orig, copy } = await pair();
    const before = kit.repo.lockStopOf(copy);
    await kit.repo.lockProject(orig);
    expect(kit.repo.lockStopOf(copy).aborted).toBe(true);
    await kit.repo.unlockProject(orig, PASS);
    const after = kit.repo.lockStopOf(copy);
    expect(before.aborted).toBe(true);
    expect(after).not.toBe(before);
    expect(after.aborted).toBe(false);
  });

  it("13. three projects of one key: a lock of one takes all three; an unlock of another brings back its own and the third's, an unlock of the first all three", async () => {
    const { p, backup } = await sealedOriginal();
    const b = (await restoreBackup(kit.repo, backup, { locationEnv: onDisk() })).projectId;
    const c = (await restoreBackup(kit.repo, backup, { locationEnv: onDisk() })).projectId;
    const a = p.id;
    expect(found()).toBe(3);
    await kit.repo.lockProject(a);
    expect(memoryRows()).toBe(0);
    await kit.repo.unlockProject(a, PASS);
    expect([rowsOf(a), rowsOf(b), rowsOf(c)]).toEqual([OPEN_ROWS, OPEN_ROWS, OPEN_ROWS]);
    await kit.repo.lockProject(a);
    expect(memoryRows()).toBe(0);
    // b named: its own reload; c was taken out by a's lock and comes back; a was taken out by its own lock and stays out
    await kit.repo.unlockProject(b, PASS);
    expect([rowsOf(a), rowsOf(b), rowsOf(c)]).toEqual([LOCKED_ROWS, OPEN_ROWS, OPEN_ROWS]);
    expect(kit.repo.indexErrors).toEqual([]);
  });

  it("14. a reload of the copy that fails gives one index error and the unlock still succeeds; the next unlock of the original brings the copy back", async () => {
    const { orig, copy } = await pair();
    const base = createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring });
    let failing = false;
    await kit.reopen({
      index: {
        ...base,
        sharerUnlocked(id: string, hold: () => Promise<void>) {
          if (failing && id === copy) throw new Error("simulated reload failure");
          return base.sharerUnlocked!(id, hold);
        },
      } as IndexSink,
    });
    await kit.repo.unlockProject(orig, PASS);
    await kit.repo.unlockProject(copy, PASS);
    await kit.repo.lockProject(orig);
    failing = true;
    await kit.repo.unlockProject(orig, PASS);
    expect(kit.repo.indexErrors).toHaveLength(1);
    expect(kit.repo.indexErrors[0]).toMatchObject({ op: "project.unlock" });
    expect(rowsOf(orig)).toEqual(OPEN_ROWS);
    expect(rowsOf(copy)).toEqual(LOCKED_ROWS);
    failing = false;
    await kit.repo.lockProject(orig);
    await kit.repo.unlockProject(orig, PASS);
    expect(rowsOf(copy)).toEqual(OPEN_ROWS);
    expect(kit.repo.indexErrors).toHaveLength(1);
  });
});
