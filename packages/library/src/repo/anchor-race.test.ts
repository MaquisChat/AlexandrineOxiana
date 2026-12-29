/**
 * FR-056: this computer's record of where each audit log ends (`audit-anchors.json`) is one file for every library
 * and project, and it is written whole. Its writers are each library's repository, a move (an `AnchorStore` of its
 * own) and the command line (a process of its own). A writer that read the file, changed one record and saved the
 * whole file put back every other record as it had read it: a record another writer saved in between was lost.
 * A writer now takes its turn within the process (per file, across instances) and compares the file with what it
 * read just before it saves; on a difference it makes its change again on the file as it is then, a bounded number
 * of times.
 *
 * The other process is played by a hook run just after a read of the anchors file: it saves a whole file as that
 * process would. It never goes through an `AnchorStore` of this process (the hooked read is inside the turn).
 */
import { readFileSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({
  /** Run after each read of the anchors file, with the number of that read since `reads` was last set to 0. */
  afterRead: undefined as undefined | ((n: number) => Promise<void>),
  reads: 0,
  /** For each making of a folder: the folder, and how many reads of the anchors file had been made by then. */
  mkdirs: [] as { dir: string; reads: number }[],
}));
vi.mock("node:fs/promises", async (orig) => {
  const real = await orig<typeof import("node:fs/promises")>();
  const readFile = (async (path: unknown, ...rest: unknown[]) => {
    const anchors = String(path).endsWith("audit-anchors.json");
    let data: unknown;
    let failed: unknown;
    try {
      data = await (real.readFile as (...a: unknown[]) => Promise<unknown>)(path, ...rest);
    } catch (err) {
      if (!anchors) throw err;
      failed = err;
    }
    if (anchors) {
      const n = ++io.reads;
      const hook = io.afterRead;
      if (hook) await hook(n);
    }
    if (failed) throw failed;
    return data;
  }) as typeof real.readFile;
  const mkdir = (async (path: unknown, ...rest: unknown[]) => {
    io.mkdirs.push({ dir: String(path), reads: io.reads });
    return (real.mkdir as (...a: unknown[]) => Promise<unknown>)(path, ...rest);
  }) as typeof real.mkdir;
  return { ...real, default: { ...real, readFile, mkdir }, readFile, mkdir };
});

import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { OPEN_GOV, makeKit, makeProject, type Kit } from "../export/test-kit.js";
import { writeFileAtomic } from "../fs/atomic.js";
import { createLibrary, openLibrary } from "../library.js";
import { AnchorStore, AnchorsUnreadableError, type Head } from "./audit-store.js";
import { openTestRepo } from "./testing.js";

type Record_ = Head & { at: string; pictureComments?: Head };
const AT = "2026-11-10T09:30:00.000Z";
const LATER = "2026-11-10T09:31:00.000Z";
const hash = (c: string) => c.repeat(64);
const head = (seq: number, c: string): Head => ({ seq, hash: hash(c) });
const rec = (seq: number, c: string, pin?: Head, at = AT): Record_ => ({ seq, hash: hash(c), at, ...(pin ? { pictureComments: pin } : {}) });
const K1 = "lib-one/project-one";
const K2 = "lib-one/project-two";
const K3 = "lib-two/project-three";
const DAMAGED = '{ "formatVersion": 1, "anchors": {';

let dir: string;
const path = () => join(dir, "audit-anchors.json");
const store = () => AnchorStore.forConfigDir(dir);
/** What another process's save leaves: the whole file, written atomically, in the file's own layout. */
const otherSaves = (anchors: Record<string, Record_>) => writeFileAtomic(path(), JSON.stringify({ formatVersion: 1, anchors }, null, 2), { mode: 0o600 });
const onDisk = (): Record<string, Record_> => JSON.parse(readFileSync(path(), "utf8")).anchors;
/** The file's text as a save of these records, in this order, must leave it: the layout is part of the format. */
const layout = (anchors: Record<string, Record_>) => JSON.stringify({ formatVersion: 1, anchors }, null, 2);
/** The other process acts once, just after this writer's first read. */
const once = (act: () => Promise<void>) => {
  io.reads = 0;
  io.afterRead = async () => {
    io.afterRead = undefined;
    await act();
  };
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ao-anchor-race-"));
  io.afterRead = undefined;
  io.reads = 0;
  io.mkdirs.length = 0;
});
afterEach(async () => {
  io.afterRead = undefined;
  await rm(dir, { recursive: true, force: true });
});

describe("FR-056: two writers of the anchors file", () => {
  it("1: a record another process saves between this writer's read and its save is kept, with this one", async () => {
    await otherSaves({ [K1]: rec(4, "a") });
    once(() => otherSaves({ [K1]: rec(4, "a"), [K3]: rec(2, "c") }));
    await store().set(K2, head(1, "b"), LATER);
    expect(onDisk()).toEqual({ [K1]: rec(4, "a"), [K3]: rec(2, "c"), [K2]: rec(1, "b", undefined, LATER) });
    // The saved file is laid out as it always was, byte for byte.
    expect(readFileSync(path(), "utf8")).toBe(layout({ [K1]: rec(4, "a"), [K3]: rec(2, "c"), [K2]: rec(1, "b", undefined, LATER) }));
    // One redo and no more: the read, the comparison that differs, the second read, the comparison that agrees.
    expect(io.reads).toBe(4);
  });

  it("1: a file another process makes between this writer's read (no file) and its save is kept, with this one", async () => {
    once(() => otherSaves({ [K3]: rec(2, "c") }));
    await store().set(K2, head(1, "b"), LATER);
    expect(onDisk()).toEqual({ [K3]: rec(2, "c"), [K2]: rec(1, "b", undefined, LATER) });
    expect(io.reads).toBe(4);
  });

  it("1: a file taken away between this writer's read and its save is not put back as it was read", async () => {
    await otherSaves({ [K1]: rec(4, "a") });
    once(() => rm(path()));
    await store().set(K2, head(1, "b"), LATER);
    expect(onDisk()).toEqual({ [K2]: rec(1, "b", undefined, LATER) });
    expect(io.reads).toBe(4);
  });

  it("2: several stores of one file in one process, many records at once, starting with no file: every record is there", async () => {
    const keys = Array.from({ length: 12 }, (_, i) => `lib-${i % 3}/project-${i}`);
    await Promise.all(keys.map((k, i) => store().set(k, head(i + 1, "d"), AT)));
    expect(Object.keys(onDisk()).sort()).toEqual([...keys].sort());
    for (const [i, k] of keys.entries()) expect(onDisk()[k]).toEqual(rec(i + 1, "d"));
  });

  it("3: a split's carrying over keeps another writer's record and carries the records as they are then", async () => {
    await otherSaves({ "old/p": rec(3, "a"), "old/*": rec(1, "e"), "old/q": rec(9, "f") });
    once(() => otherSaves({ "old/p": rec(5, "b", head(4, "9")), "old/*": rec(1, "e"), "old/q": rec(9, "f"), [K3]: rec(2, "c") }));
    await store().carryOver("old", "new", ["p", "*", "absent"]);
    expect(onDisk()).toEqual({
      "old/p": rec(5, "b", head(4, "9")),
      "old/*": rec(1, "e"),
      "old/q": rec(9, "f"),
      [K3]: rec(2, "c"),
      "new/p": rec(5, "b", head(4, "9")),
      "new/*": rec(1, "e"),
    });
  });

  it("3: a carrying over whose records another writer removed in between writes nothing", async () => {
    await otherSaves({ "old/p": rec(3, "a") });
    let theirs: number | undefined;
    once(async () => {
      await otherSaves({ [K3]: rec(2, "c") });
      theirs = statSync(path()).ino;
    });
    await store().carryOver("old", "new", ["p"]);
    expect(onDisk()).toEqual({ [K3]: rec(2, "c") });
    // Nothing at all was saved, not even the same records again: the file is still the one the other writer placed.
    expect(statSync(path()).ino).toBe(theirs);
    // The read, the comparison that differs, the second read that finds nothing to carry.
    expect(io.reads).toBe(3);
  });

  it("4 (i): an approval pin another writer cleared in between is not put back by a save of another record", async () => {
    await otherSaves({ [K1]: rec(5, "a", head(3, "7")) });
    once(() => otherSaves({ [K1]: rec(6, "b") }));
    await store().set(K2, head(1, "c"), LATER);
    expect(onDisk()[K1]).toEqual(rec(6, "b"));
    expect(onDisk()[K2]).toEqual(rec(1, "c", undefined, LATER));
  });

  it("4 (ii): an approval pin another writer set in between is not lost by a save of another record", async () => {
    await otherSaves({ [K1]: rec(5, "a") });
    once(() => otherSaves({ [K1]: rec(6, "b", head(6, "b")) }));
    await store().set(K2, head(1, "c"), LATER);
    expect(onDisk()[K1]).toEqual(rec(6, "b", head(6, "b")));
    expect(onDisk()[K2]).toEqual(rec(1, "c", undefined, LATER));
  });

  it.each([
    ["another head", rec(5, "e", head(3, "7"))],
    ["no pin", rec(5, "a")],
    ["another pin", rec(5, "a", head(4, "8"))],
  ])("4b: a carried pin is judged against the record as it is at the save (%s): no pin", async (_, replaced) => {
    const checked = { head: head(5, "a"), pin: head(3, "7") };
    await otherSaves({ [K1]: rec(5, "a", checked.pin) });
    once(() => otherSaves({ [K1]: replaced }));
    await store().set(K1, head(6, "b"), LATER, checked);
    expect(onDisk()[K1]).toEqual(rec(6, "b", undefined, LATER));
  });

  it("4b: with nothing in between, the carried pin goes to the new head", async () => {
    const checked = { head: head(5, "a"), pin: head(3, "7") };
    await otherSaves({ [K1]: rec(5, "a", checked.pin) });
    await store().set(K1, head(6, "b"), LATER, checked);
    expect(onDisk()[K1]).toEqual(rec(6, "b", head(6, "b"), LATER));
  });

  it("4c: an approval given, or a pin carried on, in a save that meets another writer's save of another record is kept", async () => {
    // 'enable': the pin goes on the new head also when the change is made a second time.
    await otherSaves({ [K1]: rec(5, "a") });
    once(() => otherSaves({ [K1]: rec(5, "a"), [K3]: rec(2, "c") }));
    await store().set(K1, head(6, "b"), LATER, "enable");
    expect(io.reads).toBe(4);
    expect(onDisk()).toEqual({ [K1]: rec(6, "b", head(6, "b"), LATER), [K3]: rec(2, "c") });

    // A carry: the record it was checked against is untouched by the other writer, so the pin goes on.
    const checked = { head: head(6, "b"), pin: head(6, "b") };
    once(() => otherSaves({ [K1]: rec(6, "b", head(6, "b"), LATER), [K3]: rec(3, "d") }));
    await store().set(K1, head(7, "e"), LATER, checked);
    expect(io.reads).toBe(4);
    expect(onDisk()).toEqual({ [K1]: rec(7, "e", head(7, "e"), LATER), [K3]: rec(3, "d") });
  });

  it("6: a file that changes under the writer at every read is saved after a bounded number of tries", async () => {
    await otherSaves({ [K1]: rec(1, "a") });
    let n = 0;
    io.reads = 0;
    io.afterRead = async () => {
      n++;
      await otherSaves({ [K1]: rec(1, "a"), [`other/p${n}`]: rec(n, "c") });
    };
    await store().set(K2, head(1, "b"), LATER);
    io.afterRead = undefined;
    // Five tries: five reads and four comparisons; the last try saves without comparing.
    expect(io.reads).toBe(9);
    expect(onDisk()[K2]).toEqual(rec(1, "b", undefined, LATER));
    expect(onDisk()[K1]).toEqual(rec(1, "a"));
  });

  it("7: a file another writer damaged between the read and the save is not overwritten: `set` refuses", async () => {
    await otherSaves({ [K1]: rec(4, "a") });
    once(() => writeFile(path(), DAMAGED));
    await expect(store().set(K2, head(1, "b"), LATER)).rejects.toBeInstanceOf(AnchorsUnreadableError);
    expect(readFileSync(path(), "utf8")).toBe(DAMAGED);
  });

  it("7: a file another writer damaged between the read and the save is not overwritten: `carryOver` writes nothing", async () => {
    await otherSaves({ "old/p": rec(3, "a") });
    once(() => writeFile(path(), DAMAGED));
    await expect(store().carryOver("old", "new", ["p"])).resolves.toBeUndefined();
    expect(readFileSync(path(), "utf8")).toBe(DAMAGED);
  });

  it("8: a comparison that cannot read the file does not fail the save", async () => {
    const failSecondRead = () => {
      io.reads = 0;
      io.afterRead = async (n) => {
        if (n !== 2) return;
        io.afterRead = undefined;
        throw Object.assign(new Error("input/output error"), { code: "EIO" });
      };
    };
    await otherSaves({ "old/p": rec(3, "a") });
    failSecondRead();
    await store().set(K2, head(1, "b"), LATER);
    io.afterRead = undefined;
    // The read and the comparison that failed, and no more: a comparison that fails is not a file that changed.
    expect(io.reads).toBe(2);
    expect(onDisk()).toEqual({ "old/p": rec(3, "a"), [K2]: rec(1, "b", undefined, LATER) });
    failSecondRead();
    await store().carryOver("old", "new", ["p"]);
    io.afterRead = undefined;
    expect(io.reads).toBe(2);
    expect(onDisk()).toEqual({ "old/p": rec(3, "a"), [K2]: rec(1, "b", undefined, LATER), "new/p": rec(3, "a") });
  });

  it("8: a first read that fails fails as before (`set` and `carryOver`), and nothing is written", async () => {
    await otherSaves({ "old/p": rec(3, "a") });
    const before = readFileSync(path(), "utf8");
    const failFirstRead = () => {
      io.reads = 0;
      io.afterRead = async () => {
        io.afterRead = undefined;
        throw Object.assign(new Error("input/output error"), { code: "EIO" });
      };
    };
    failFirstRead();
    await expect(store().set(K2, head(1, "b"), LATER)).rejects.toMatchObject({ code: "EIO" });
    failFirstRead();
    await expect(store().carryOver("old", "new", ["p"])).rejects.toMatchObject({ code: "EIO" });
    expect(readFileSync(path(), "utf8")).toBe(before);
  });

  it("9: a writer that fails does not hold up the next: the one waiting behind it runs, and later ones on any store", async () => {
    await writeFile(path(), DAMAGED);
    const a = store();
    const b = store();
    // The file is made good just after the first writer has read the damaged one; the second waits behind the first.
    once(() => otherSaves({ [K1]: rec(4, "a") }));
    const first = a.set(K2, head(1, "b"), LATER);
    const second = b.set(K3, head(2, "c"), LATER);
    await expect(first).rejects.toBeInstanceOf(AnchorsUnreadableError);
    await second;
    expect(onDisk()).toEqual({ [K1]: rec(4, "a"), [K3]: rec(2, "c", undefined, LATER) });
    await a.set(K2, head(1, "b"), LATER);
    await store().set("lib-four/p", head(7, "d"), LATER);
    expect(Object.keys(onDisk()).sort()).toEqual([K1, K2, K3, "lib-four/p"].sort());
  });

  it("9: a carrying over and a save of a record wait for each other, whichever comes first", async () => {
    await otherSaves({ "old/p": rec(3, "a") });
    /** Starts `later` just after `earlier` has read the file and says whether it was done a moment after. */
    const overtook = async (earlier: () => Promise<void>, later: () => Promise<void>) => {
      let done = false;
      let started: Promise<void> | undefined;
      let seen: boolean | undefined;
      once(async () => {
        started = later().then(() => void (done = true));
        await new Promise((r) => setTimeout(r, 100));
        seen = done;
      });
      await earlier();
      await started;
      return seen;
    };
    expect(await overtook(() => store().carryOver("old", "new", ["p"]), () => store().set(K2, head(1, "b"), LATER))).toBe(false);
    expect(await overtook(() => store().set(K3, head(2, "c"), LATER), () => store().carryOver("old", "newer", ["p"]))).toBe(false);
    expect(onDisk()).toEqual({ "old/p": rec(3, "a"), "new/p": rec(3, "a"), "newer/p": rec(3, "a"), [K2]: rec(1, "b", undefined, LATER), [K3]: rec(2, "c", undefined, LATER) });
  });

  it("9: a writer that arrives while others still wait takes its place behind them, also after the first has finished", async () => {
    await otherSaves({ [K1]: rec(4, "a") });
    const three = [K2, K3, "lib-four/p"].map((k, i) => store().set(k, head(i + 1, "b"), LATER));
    // The second writer's first read is the third read (the first writer's read and comparison come before it): the
    // first writer is done by then, the third still waits. A fourth that arrives now must not run beside them.
    let fourth: Promise<void> | undefined;
    let done = false;
    let seen: boolean | undefined;
    io.reads = 0;
    io.afterRead = async (n) => {
      if (n !== 3) return;
      io.afterRead = undefined;
      fourth = store().set("lib-five/p", head(9, "c"), LATER).then(() => void (done = true));
      await new Promise((r) => setTimeout(r, 100));
      seen = done;
    };
    await Promise.all(three);
    expect(fourth).toBeDefined();
    await fourth;
    expect(seen).toBe(false);
    // Nobody had to make a change twice: four writers, each one read and one comparison.
    expect(io.reads).toBe(8);
    expect(Object.keys(onDisk()).sort()).toEqual([K1, K2, K3, "lib-four/p", "lib-five/p"].sort());
  });

  it("the folder is made before the comparison, so nothing of the writer's own is awaited between the comparison and the save", async () => {
    await otherSaves({ "old/p": rec(3, "a") });
    const made = async (work: () => Promise<void>) => {
      io.reads = 0;
      io.mkdirs.length = 0;
      await work();
      return io.mkdirs.filter((m) => m.dir === dir).map((m) => m.reads);
    };
    // One making of the folder, after the read (1) and before the comparison (2).
    expect(await made(() => store().set(K2, head(1, "b"), LATER))).toEqual([1]);
    expect(await made(() => store().carryOver("old", "new", ["p"]))).toEqual([1]);
  });

  it("carrying over with nothing to carry, or from a damaged file, makes no folder and writes nothing", async () => {
    const config = join(dir, "not-made");
    const s = AnchorStore.forConfigDir(config);
    await s.carryOver("old", "new", ["p"]);
    expect(await readdir(dir)).toEqual([]);
    await mkdir(config);
    await writeFile(s.path, DAMAGED);
    await s.carryOver("old", "new", ["p"]);
    expect(readFileSync(s.path, "utf8")).toBe(DAMAGED);
  });
});

describe("FR-056: what follows from a put-back record, in a real library", () => {
  const ON = OPEN_GOV.replace("consent:", "consent:\n  instagramPictureComments: true");
  let kit: Kit | undefined;
  afterEach(async () => {
    await kit?.close();
    kit = undefined;
  });

  it("5: an approval ended by a later save of the rules stays ended when a stale writer puts its record back, also once the pin is carried on", async () => {
    kit = await makeKit("ao-anchor-race-approval-");
    const p = await makeProject(kit);
    const anchors = join(kit.tmp, "config", "audit-anchors.json");
    const base = await kit.repo.getGovernance(p.id);
    const edit = await kit.repo.setGovernance(p.id, ON, { baseSha256: base.sha256, pictureComments: { action: "enable", reason: "Synthetic amendment", by: "Synthetic reviewer" } });
    expect(await kit.repo.hasPictureCommentApproval(p.id)).toBe(true);
    const approved = readFileSync(anchors, "utf8");
    const pinned = Object.values(JSON.parse(approved).anchors as Record<string, Record_>).filter((r) => r.pictureComments);
    expect(pinned).toHaveLength(1);

    // An ordinary save of the same rules ends the approval; the rules on disk still ask for picture comments.
    await kit.repo.setGovernance(p.id, ON, { baseSha256: edit.sha256 });
    expect(await kit.repo.getGovernanceText(p.id)).toBe(ON);
    expect(await kit.repo.hasPictureCommentApproval(p.id)).toBe(false);
    expect(readFileSync(anchors, "utf8")).not.toContain("pictureComments");

    // A stale writer puts the whole file back as it read it: the old head with its pin.
    await writeFile(anchors, approved);
    expect(await kit.repo.hasPictureCommentApproval(p.id)).toBe(false);

    // An ordinary change records the new head and carries the put-back pin on to it.
    await kit.repo.createCollection(p.id, "Synthetic collection");
    const carried = Object.values(JSON.parse(readFileSync(anchors, "utf8")).anchors as Record<string, Record_>).filter((r) => r.pictureComments);
    expect(carried.map((r) => r.pictureComments)).toEqual(pinned.map((r) => r.pictureComments));
    expect(carried[0]!.seq).toBeGreaterThan(pinned[0]!.seq);
    expect(await kit.repo.hasPictureCommentApproval(p.id)).toBe(false);
  });

  it("10: two libraries with one settings folder, a project created in each at once: no record is lost, no false finding at the next opening", async () => {
    const FAST = 2 ** 10;
    const deps: Deps = {
      clock: () => new Date(),
      deviceId: "dev-A",
      hostname: "host",
      pid: process.pid,
      isPidAlive: () => true,
      appConfigDir: join(dir, "config"),
      settleMs: 0,
      setInterval: () => ({}),
      clearInterval: () => {},
    };
    const GOV = "identifiability:\n  containsIdentifiable: false\nencryption:\n  atRest: optional\n";
    const rings = [new KeyRing(), new KeyRing()];
    const roots = [join(dir, "LibOne"), join(dir, "LibTwo")];
    const open = async (i: number, create: boolean) => {
      const lib = create ? await createLibrary(roots[i]!, `Lib${i}`, deps) : await openLibrary(roots[i]!, deps);
      return { lib, repo: await openTestRepo(lib, rings[i]!, { scryptN: FAST, actor: "t" }) };
    };
    try {
      const one = await open(0, true);
      const two = await open(1, true);
      const create = (repo: typeof one.repo, name: string) => repo.createProject({ name, governanceYaml: GOV, encryption: { enabled: false } });

      // Just after the first library's writer has read the file, the second library creates its project. It is not
      // awaited there: with the turn it waits for the first writer, so the first goes on after a short while.
      let second: ReturnType<typeof create> | undefined;
      once(async () => {
        second = create(two.repo, "Second");
        await Promise.race([second.then(() => undefined, () => undefined), new Promise((r) => setTimeout(r, 300))]);
      });
      const first = await create(one.repo, "First");
      expect(second).toBeDefined();
      const other = await second!;
      io.afterRead = undefined;

      const saved = readFileSync(join(dir, "config", "audit-anchors.json"), "utf8");
      await one.lib.close();
      await two.lib.close();
      for (const i of [0, 1]) {
        const again = await open(i, false);
        expect(again.repo.integrityWarnings).toEqual([]);
        const logs: string[] = [];
        for (const f of await readdir(roots[i]!, { recursive: true })) if (f.endsWith(".jsonl")) logs.push(readFileSync(join(roots[i]!, f), "utf8"));
        expect(logs.length).toBeGreaterThan(0);
        expect(logs.join("\n")).not.toContain("audit.anchor-missing");
        await again.lib.close();
      }
      const keys = Object.keys(JSON.parse(saved).anchors);
      expect(keys).toEqual(expect.arrayContaining([`${one.lib.id}/${first.project.id}`, `${two.lib.id}/${other.project.id}`]));
    } finally {
      io.afterRead = undefined;
      for (const r of rings) r.clear();
    }
  });
});
