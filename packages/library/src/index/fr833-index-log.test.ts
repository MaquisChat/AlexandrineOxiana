/**
 * FR-833 (round 28): the index's write-ahead log is zeroed before it is let go (a short switch of journal mode lets
 * SQLite empty and unlink it; the detached file is then zeroed through a descriptor opened before), a busy log is
 * retried in the background, an index file with a second name is never written, and the index test gaps.
 *
 * "Held" is a read descriptor the test takes on a file (never on the database or its -shm while a connection uses
 * them); "reads zeros" is a size above 0 and every byte over that size 0 (a truncation leaves size 0).
 */
import Database from "better-sqlite3";
import { closeSync, fstatSync, linkSync, openSync, readFileSync, readSync, readdirSync, statSync } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newId, type Project, type SourceFile } from "@ao/core";
import { addSource, makeKit, makeProject, scratchFile, type Kit } from "../export/test-kit.js";
import { shredSeams } from "../fs/shred.js";
import { SimulatedCrash, seams } from "../repo/testing.js";
import { destroyRaw } from "../retention.js";
import { INDEX_FILE, IndexHandle, LOG_RETRY_MS, getMeta, indexSeams } from "./db.js";
import { markRebuildsOvertaken, openIndexChecked, rebuildDiscardsSettled, rebuildIndex, rebuildIndexIfNeeded, rebuildSeams } from "./rebuild.js";
import { search } from "./search.js";
import { createIndexSink } from "./sink.js";

/** What the rebuild's overwrites did (the shred module passed through, recorded). */
const spy = vi.hoisted(() => ({
  /** Each handle `openForOverwrite` returned, with its path, in order. */
  opened: [] as Array<{ path: string; fh: FileHandle }>,
  /** Each handle written through `overwriteThrough`, with the link count at the write. */
  writes: [] as Array<{ fh: FileHandle; nlink: bigint }>,
  /** Runs right after a `lstat` of the rebuild's module returned (the race of H3). */
  afterLstat: undefined as undefined | ((path: string) => void | Promise<void>),
  /** Runs right before a `lstat` of the rebuild's module (the race of H3b). */
  beforeLstat: undefined as undefined | ((path: string) => void | Promise<void>),
}));
vi.mock("../fs/shred.js", async (orig) => {
  const m = await orig<typeof import("../fs/shred.js")>();
  return {
    ...m,
    openForOverwrite: async (path: string, seen: import("../fs/shred.js").FileId) => {
      const fh = await m.openForOverwrite(path, seen);
      spy.opened.push({ path, fh });
      return fh;
    },
    overwriteThrough: async (fh: FileHandle) => {
      spy.writes.push({ fh, nlink: (await fh.stat({ bigint: true })).nlink });
      return m.overwriteThrough(fh);
    },
  };
});
vi.mock("node:fs/promises", async (orig) => {
  const m = await orig<typeof import("node:fs/promises")>();
  const lstat = (async (...a: Parameters<typeof m.lstat>) => {
    if (spy.beforeLstat) await spy.beforeLstat(String(a[0]));
    const r = await m.lstat(...a);
    if (spy.afterLstat) await spy.afterLstat(String(a[0]));
    return r;
  }) as typeof m.lstat;
  return { ...m, lstat, default: { ...((m as { default?: object }).default ?? m), lstat } };
});

let kit: Kit;
let handle: IndexHandle;
/** Descriptors the test holds; closed after every connection is closed. */
let held: number[] = [];
/** Outside connections a test opens; closed before the handle. */
let outside: Database.Database[] = [];

beforeEach(async () => {
  kit = await makeKit("ao-fr833l-");
  handle = new IndexHandle(kit.lib.root);
  await kit.reopen({ index: createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring }) });
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  seams.crashAt = undefined;
  spy.opened = [];
  spy.writes = [];
  spy.afterLstat = undefined;
  spy.beforeLstat = undefined;
  shredSeams.failFor = undefined;
  for (const k of Object.keys(rebuildSeams)) delete (rebuildSeams as Record<string, unknown>)[k];
  for (const k of Object.keys(indexSeams)) delete (indexSeams as Record<string, unknown>)[k];
  for (const o of outside) {
    try {
      o.close();
    } catch {
      // closed
    }
  }
  outside = [];
  try {
    handle.close();
  } catch {
    // already closed
  }
  for (const fd of held) {
    try {
      closeSync(fd);
    } catch {
      // closed
    }
  }
  held = [];
  await kit.close();
});

const GOV = (encrypted = false) => `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
  deidentifiedExportsOnly: true
encryption:
  atRest: ${encrypted ? "required" : "optional"}
consent:
  requireLegalBasis: false
retention:
  rawDataDestroyAfter: 2026-12-01
captureMethods: [manual_upload]
`;

const dbPath = () => join(kit.lib.root, INDEX_FILE);
const walPath = () => `${dbPath()}-wal`;
const found = (text: string, projectId?: string, h = handle) => search(h.db, { text, ...(projectId ? { projectId } : {}) }).items.map((i) => i.id);
const names = () => readdirSync(kit.lib.root);
const mode = (h = handle) => h.db.pragma("main.journal_mode", { simple: true });
const integrity = (h = handle) => h.db.pragma("integrity_check", { simple: true });

async function rawSource(p: Project, title = "Harbour master interview"): Promise<SourceFile> {
  const f = await scratchFile(kit, "interview.mp3", `RAW audio bytes ${Math.random()}`);
  return addSource(kit, p, { type: "interview", title, identifiable: true, files: [{ path: f, role: "original", handling: "copy" }] });
}
async function withText(p: Project, sf: SourceFile, body: string) {
  const f = await scratchFile(kit, "d.txt", body);
  return kit.repo.addDerivedAsset(p.id, sf.source.id, {
    fromPath: f, kind: "ocr-text", tool: "test", ext: "txt",
    derivation: { parents: [sf.assets[0]!.id], operation: "ocr-text", provider: "test", ranAt: "local", params: {}, at: kit.clock.now.toISOString(), triggeredBy: "tester" },
  });
}
async function setUp(word: string, encrypted = false) {
  const p = await makeProject(kit, GOV(encrypted), encrypted);
  const sf = await rawSource(p);
  await withText(p, sf, `${word} harbour ledger`);
  expect(found(word, encrypted ? p.id : undefined)).toEqual([sf.source.id]);
  return { p, sf };
}
const destroy = (p: Project, sf: SourceFile) => destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester", { includeDerived: true });

/** Every byte of library.sqlite, -wal and -shm, as latin1. */
async function rawIndexBytes(): Promise<string> {
  let out = "";
  for (const s of ["", "-wal", "-shm", "-journal"]) {
    try {
      out += (await readFile(dbPath() + s)).toString("latin1");
    } catch {
      // absent
    }
  }
  return out;
}

/** A read descriptor held on `path` (closed in afterEach). */
function hold(path: string): number {
  const fd = openSync(path, "r");
  held.push(fd);
  return fd;
}
/** Everything the held descriptor reads over the file's current size. */
function readHeld(fd: number): Buffer {
  const size = fstatSync(fd).size;
  const buf = Buffer.alloc(size);
  let off = 0;
  while (off < size) {
    const n = readSync(fd, buf, off, size - off, off);
    if (n === 0) break;
    off += n;
  }
  return buf;
}
/** The held file has a size above 0 and reads as zeros over all of it. */
function readsZeros(fd: number, what = "held file"): void {
  const b = readHeld(fd);
  expect(b.length, `${what}: size`).toBeGreaterThan(0);
  expect(b.every((x) => x === 0), `${what}: zeros`).toBe(true);
}
const heldHolds = (fd: number, word: string) => readHeld(fd).toString("latin1").includes(word);

/** An outside connection to the live index holding a read transaction (a TRUNCATE checkpoint is busy). */
function outsideReader(timeout = 50): Database.Database {
  const r = new Database(dbPath(), { timeout });
  outside.push(r);
  r.prepare("BEGIN").run();
  r.prepare("SELECT COUNT(*) FROM sources").get();
  return r;
}

/** A new handle with a short retry interval, wired as the repository's sink. */
async function handleWithRetry(logRetryMs: number, sleep?: (ms: number) => Promise<void>): Promise<IndexHandle> {
  handle.close();
  handle = new IndexHandle(kit.lib.root, { logRetryMs });
  await kit.reopen({ index: createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring }, sleep ? { sleep } : {}) });
  return handle;
}

async function until(cond: () => boolean, ms = 2000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return true;
    await new Promise((r) => setTimeout(r, 10));
  }
  return cond();
}

/** The pragmas `openIndexAt` sets on the connection (with the busy handler's time-out). */
const PRAGMAS = ["journal_mode", "synchronous", "secure_delete", "temp_store", "busy_timeout"];
const pragmas = (h = handle) => Object.fromEntries(PRAGMAS.map((p) => [p, h.db.pragma(p, { simple: true })]));

describe("FR-833 round 28: the live log is zeroed before it is let go (the press point, R-3)", () => {
  it("L1: a destruction zeroes the log it lets go; WAL, the side files, the connection's pragmas and the index are as before", async () => {
    const { p, sf } = await setUp("lonezeroqz");
    const before = pragmas();
    expect(before).toEqual({ journal_mode: "wal", synchronous: 1, secure_delete: 1, temp_store: 2, busy_timeout: 1000 });
    const fd = hold(walPath());
    expect(heldHolds(fd, "lonezeroqz")).toBe(true);
    await destroy(p, sf);
    expect(kit.repo.indexErrors).toEqual([]);
    readsZeros(fd, "the let-go log");
    expect(mode()).toBe("wal");
    expect(names()).toEqual(expect.arrayContaining([INDEX_FILE, `${INDEX_FILE}-wal`, `${INDEX_FILE}-shm`]));
    expect(integrity()).toBe("ok");
    expect(found("lonezeroqz")).toEqual([]);
    expect(found("harbour")).toEqual([sf.source.id]);
    expect(pragmas()).toEqual(before);
    expect((await rawIndexBytes()).includes("lonezeroqz")).toBe(false);
  });

  it("L2: no write is lost across scrubs (200 sources through the sink, a scrub after every tenth)", async () => {
    const p = await makeProject(kit, GOV());
    const base = await rawSource(p);
    const sink = createIndexSink(handle);
    const ids: string[] = [];
    for (let i = 0; i < 200; i++) {
      const id = newId();
      ids.push(id);
      const sf: SourceFile = { ...base, source: { ...base.source, id, folder: `${base.source.folder}-${i}` } };
      await sink.indexSource(sf, `twohundredqz${i}x harbour`);
      if ((i + 1) % 10 === 0) handle.scrubLog();
    }
    handle.close();
    handle = new IndexHandle(kit.lib.root);
    for (let i = 0; i < 200; i++) expect(found(`twohundredqz${i}x`), `source ${i}`).toEqual([ids[i]]);
    expect(integrity()).toBe("ok");
    expect(mode()).toBe("wal");
  });

  it("L3: a second name on the live log is never written; the index stays sound", async () => {
    const { p, sf } = await setUp("lthreelinkqz");
    const out = join(kit.tmp, "wal-second-name");
    linkSync(walPath(), out);
    let atScrub: Buffer | undefined;
    const base = createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring });
    await kit.reopen({
      index: {
        ...base,
        async checkpointLog() {
          atScrub = readFileSync(out);
          await base.checkpointLog?.();
        },
      },
    });
    await destroy(p, sf);
    expect(kit.repo.indexErrors).toEqual([]);
    expect(atScrub!.length).toBeGreaterThan(0);
    const after = readFileSync(out);
    expect(after.equals(atScrub!)).toBe(true);
    expect(after.every((b) => b === 0)).toBe(false);
    expect(integrity()).toBe("ok");
    expect(mode()).toBe("wal");
    expect(found("lthreelinkqz")).toEqual([]);
    expect(found("harbour")).toEqual([sf.source.id]);
  });

  it("L4: an idle outside connection: the switch is refused, TRUNCATE empties the log; nothing owed", async () => {
    const { p, sf } = await setUp("lfouridleqz");
    const o = new Database(dbPath(), { timeout: 50 });
    outside.push(o);
    o.prepare("SELECT COUNT(*) FROM sources").get(); // attached, idle (no transaction)
    await destroy(p, sf);
    expect(kit.repo.indexErrors).toEqual([]);
    expect((await rawIndexBytes()).includes("lfouridleqz")).toBe(false);
    expect(handle.logOwed).toBe(false);
    // A write leaves frames in the log again; with the outside connection still attached, the scrub can only empty it.
    handle.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('fr833probe', 'x')").run();
    expect(handle.scrubLog()).toBe("emptied");
    expect(handle.logOwed).toBe(false);
    expect(mode()).toBe("wal");
    expect(integrity()).toBe("ok");
  });

  it("L15: a switch back refused (an outside reader slips in between the two): WAL is restored by the retry", async () => {
    await handleWithRetry(30);
    const { p, sf } = await setUp("lfifteenqz");
    let r: Database.Database | undefined;
    indexSeams.betweenSwitches = () => {
      indexSeams.betweenSwitches = undefined;
      r = outsideReader();
    };
    await destroy(p, sf);
    expect(kit.repo.indexErrors).toEqual([]);
    expect(r).toBeDefined();
    expect(mode()).toBe("delete");
    expect(handle.logOwed).toBe(true);
    r!.prepare("COMMIT").run();
    r!.close();
    expect(await until(() => mode() === "wal")).toBe(true);
    expect(handle.logOwed).toBe(false);
    expect(found("harbour")).toEqual([sf.source.id]);
    expect(found("lfifteenqz")).toEqual([]);
    expect(integrity()).toBe("ok");
  });

  it("L16: TEMP survives a scrub; an unlocked encrypted project's text never reaches the log", async () => {
    const enc = await setUp("lsixteenencqz", true);
    expect((await rawIndexBytes()).includes("lsixteenencqz")).toBe(false);
    const plain = await setUp("lsixteenplainqz");
    await destroy(plain.p, plain.sf);
    expect(kit.repo.indexErrors).toEqual([]);
    expect(found("lsixteenencqz", enc.p.id)).toEqual([enc.sf.source.id]);
    expect((await rawIndexBytes()).includes("lsixteenencqz")).toBe(false);
    expect(handle.scrubLog()).not.toBe("busy");
    expect(found("lsixteenencqz", enc.p.id)).toEqual([enc.sf.source.id]);
  });
});

describe("FR-833 round 28: a busy log is retried in the background", () => {
  it("L5: busy throughout the destruction, then the background retry scrubs with no further destruction, close or open", async () => {
    const waits: number[] = [];
    await handleWithRetry(30, async (ms) => void waits.push(ms));
    const { p, sf } = await setUp("lfiveretryqz");
    const r = outsideReader();
    const fd = hold(walPath());
    await destroy(p, sf);
    expect(kit.repo.indexErrors).toEqual([]);
    expect(waits).toEqual([200, 200]);
    expect(handle.logOwed).toBe(true);
    expect(readFileSync(walPath()).toString("latin1").includes("lfiveretryqz")).toBe(true);
    r.prepare("COMMIT").run();
    r.close();
    expect(await until(() => !handle.logOwed)).toBe(true);
    readsZeros(fd, "the retried log");
    expect((await rawIndexBytes()).includes("lfiveretryqz")).toBe(false);
    expect(found("harbour")).toEqual([sf.source.id]);
  });

  it("L6: no timer survives a close", async () => {
    await handleWithRetry(1000);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    outsideReader();
    handle.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('fr833probe', 'x')").run();
    expect(handle.scrubLog()).toBe("busy");
    expect(handle.logOwed).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
    const scrubs = vi.spyOn(handle, "scrubLog");
    handle.close();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(10 * 1000);
    expect(scrubs).not.toHaveBeenCalled();
  });

  it("L6b: owing again while the timer is pending starts no second timer; none survives the close", async () => {
    await handleWithRetry(1000);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    outsideReader();
    handle.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('fr833probe', 'x')").run();
    expect(handle.scrubLog({ wait: false })).toBe("busy");
    expect(vi.getTimerCount()).toBe(1);
    expect(handle.scrubLog({ wait: false })).toBe("busy");
    expect(handle.scrubLog({ wait: false })).toBe("busy");
    expect(handle.logOwed).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
    handle.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("L7: one timer, slow, until it succeeds", async () => {
    await handleWithRetry(1000);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const r = outsideReader();
    handle.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('fr833probe', 'x')").run();
    expect(handle.scrubLog()).toBe("busy");
    const scrubs = vi.spyOn(handle, "scrubLog");
    for (let interval = 1; interval <= 2; interval++) {
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(999);
      expect(scrubs).toHaveBeenCalledTimes(interval - 1);
      vi.advanceTimersByTime(1);
      expect(scrubs).toHaveBeenCalledTimes(interval);
      expect(scrubs).toHaveLastReturnedWith("busy");
      expect(handle.db.pragma("busy_timeout", { simple: true })).toBe(1000); // the tick's busy wait off, then restored
      expect(handle.logOwed).toBe(true);
      expect(vi.getTimerCount()).toBe(1);
    }
    r.prepare("COMMIT").run();
    r.close();
    vi.advanceTimersByTime(1000);
    expect(scrubs).toHaveBeenCalledTimes(3);
    expect(scrubs.mock.results[2]!.value).not.toBe("busy");
    expect(handle.db.pragma("busy_timeout", { simple: true })).toBe(1000);
    expect(handle.logOwed).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("L8: a tick never blocks the event loop (the busy wait is off)", async () => {
    await handleWithRetry(20);
    const r = outsideReader();
    handle.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('fr833probe', 'x')").run();
    expect(handle.scrubLog()).toBe("busy"); // this one waits the busy handler's second: before the measure
    let longest = 0;
    let last = Date.now();
    const iv = setInterval(() => {
      const now = Date.now();
      longest = Math.max(longest, now - last);
      last = now;
    }, 5);
    await new Promise((res) => setTimeout(res, 300));
    clearInterval(iv);
    expect(handle.logOwed).toBe(true);
    r.prepare("COMMIT").run();
    r.close();
    expect(longest).toBeLessThan(200);
    expect(await until(() => !handle.logOwed)).toBe(true);
  });

  it("L8b: a tick in the B6 state (rollback mode, an outside reader in a read) never blocks; the busy wait is restored after each tick", async () => {
    await handleWithRetry(20);
    handle.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('fr833probe', 'x')").run();
    let r: Database.Database | undefined;
    indexSeams.betweenSwitches = () => {
      indexSeams.betweenSwitches = undefined;
      r = outsideReader();
    };
    handle.scrubLog(); // its switch back waits the busy handler's second: before the measure
    expect(r).toBeDefined();
    expect(mode()).toBe("delete");
    expect(handle.logOwed).toBe(true);
    const ticks = vi.spyOn(handle, "scrubLog");
    const timeouts = new Set<unknown>();
    let longest = 0;
    let last = Date.now();
    const iv = setInterval(() => {
      const now = Date.now();
      longest = Math.max(longest, now - last);
      last = now;
      timeouts.add(handle.db.pragma("busy_timeout", { simple: true }));
    }, 5);
    await new Promise((res) => setTimeout(res, 300));
    clearInterval(iv);
    r!.prepare("COMMIT").run();
    r!.close();
    expect(longest).toBeLessThan(200);
    expect(ticks.mock.calls.length).toBeGreaterThanOrEqual(2); // ticks ran in the window, each while the reader read
    expect([...timeouts]).toEqual([1000]);
    expect(mode()).toBe("delete"); // WAL not restored while the reader read
    expect(handle.logOwed).toBe(true); // still owed until the next tick
    expect(await until(() => mode() === "wal" && !handle.logOwed)).toBe(true);
    expect(handle.db.pragma("busy_timeout", { simple: true })).toBe(1000);
    expect(integrity()).toBe("ok");
  });

  it("L8c: a waiting scrub keeps the busy wait between its switches; only a scrub with wait false turns it off; 1000 after each", () => {
    const busyTimeout = () => handle.db.pragma("busy_timeout", { simple: true });
    const between: unknown[] = [];
    indexSeams.betweenSwitches = () => void between.push(busyTimeout());
    handle.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('fr833probe', 'waiting')").run();
    expect(handle.scrubLog()).toBe("scrubbed");
    expect(between).toEqual([1000]); // the waiting form (a destruction's, the close's, the open's, the swap's) waits
    expect(busyTimeout()).toBe(1000);
    handle.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('fr833probe', 'tick')").run();
    expect(handle.scrubLog({ wait: false })).toBe("scrubbed");
    expect(between).toEqual([1000, 0]); // a tick's form: the busy wait off between the switches
    expect(busyTimeout()).toBe(1000);
  });

  /** A crash between the destruction and its scrub: the files rewritten as the process left them. */
  async function crashBeforeScrub(word: string) {
    const { p, sf } = await setUp(word);
    seams.crashAt = "before-index-checkpoint";
    await destroy(p, sf);
    expect(kit.repo.indexErrors.map((e) => e.error)).toEqual([expect.any(SimulatedCrash)]);
    const left: Record<string, Buffer> = {};
    for (const s of ["", "-wal"]) left[s] = await readFile(dbPath() + s);
    handle.close();
    for (const s of ["", "-wal", "-shm"]) await rm(dbPath() + s, { force: true });
    for (const [s, b] of Object.entries(left)) await writeFile(dbPath() + s, b);
    expect(readFileSync(walPath()).toString("latin1").includes(word)).toBe(true);
    return { p, sf };
  }

  it("L9: an open that finds the log busy owes it, and the retry zeroes it", async () => {
    const { sf } = await crashBeforeScrub("lninebusyqz");
    const r = outsideReader();
    const fd = hold(walPath());
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const checked = await openIndexChecked(kit.lib.root);
    handle = checked.handle;
    expect(handle.logOwed).toBe(true);
    r.prepare("COMMIT").run();
    r.close();
    vi.advanceTimersByTime(LOG_RETRY_MS);
    vi.useRealTimers();
    expect(handle.logOwed).toBe(false);
    readsZeros(fd, "the log owed at the open");
    expect(found("lninebusyqz")).toEqual([]);
    expect(found("harbour")).toEqual([sf.source.id]);
  });

  it("L9b: a reopen whose open scrub finds the log busy owes it, and the retry clears it", async () => {
    await handleWithRetry(30);
    const { sf } = await setUp("lninebreopenqz");
    const r = outsideReader();
    handle.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('fr833probe', 'x')").run();
    expect(handle.logOwed).toBe(false);
    handle.reopen();
    expect(handle.isOpen).toBe(true);
    expect(handle.logOwed).toBe(true);
    r.prepare("COMMIT").run();
    r.close();
    expect(await until(() => !handle.logOwed)).toBe(true);
    expect(mode()).toBe("wal");
    expect(found("harbour")).toEqual([sf.source.id]);
  });

  it("L10: a crash before the destruction's scrub: the next open zeroes the log", async () => {
    const { sf } = await crashBeforeScrub("ltencrashqz");
    const fd = hold(walPath());
    const checked = await openIndexChecked(kit.lib.root);
    handle = checked.handle;
    readsZeros(fd, "the log at the open");
    expect((await rawIndexBytes()).includes("ltencrashqz")).toBe(false);
    expect(found("ltencrashqz")).toEqual([]);
    expect(found("harbour")).toEqual([sf.source.id]);
  });

  it("L11: the close zeroes the log", async () => {
    await setUp("lelevencloseqz");
    const fd = hold(walPath());
    expect(heldHolds(fd, "lelevencloseqz")).toBe(true);
    handle.close();
    readsZeros(fd, "the log at the close");
  });
});

/** The running pass's own files. */
const passFiles = () => names().filter((f) => f.startsWith(`${INDEX_FILE}.rebuild-`));
const passBase = () => passFiles().find((f) => !/-(wal|shm|journal)$/.test(f))!;

describe("FR-833 round 28: a rebuild pass's own log, and the swap", () => {
  it("L12: the pass's own log is zeroed at its final step (put in place, and overtaken at its rename)", async () => {
    const { p, sf } = await setUp("ltwelvepassqz");
    let fd = -1;
    await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, {
      force: true,
      rebuild: {
        beforeComplete: () => {
          fd = hold(join(kit.lib.root, `${passBase()}-wal`));
          expect(heldHolds(fd, "ltwelvepassqz")).toBe(true);
        },
      },
    });
    readsZeros(fd, "the pass's log (put in place)");

    let committed!: () => void;
    const commit = new Promise<void>((r) => (committed = r));
    rebuildSeams.onOvertaken = () => committed();
    let fd2 = -1;
    let pending: Promise<unknown> | undefined;
    let n = 0;
    await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, {
      force: true,
      rebuild: {
        beforeComplete: () => {
          if (n++ > 0) return;
          fd2 = hold(join(kit.lib.root, `${passBase()}-wal`));
          expect(heldHolds(fd2, "ltwelvepassqz")).toBe(true);
        },
        beforeRename: async () => {
          if (pending) return;
          pending = destroy(p, sf);
          await commit;
        },
      },
    });
    await pending;
    readsZeros(fd2, "the overtaken pass's log");
    expect(found("ltwelvepassqz")).toEqual([]);
  });

  it("L13: a pass whose final switch is refused fails cleanly; every handle it opened for an overwrite is closed", async () => {
    const { sf } = await setUp("lthirteenqz");
    await expect(rebuildIndexIfNeeded(handle, kit.ring, kit.lib, {
      force: true,
      rebuild: {
        beforeComplete: () => {
          const o = new Database(join(kit.lib.root, passBase()), { timeout: 50 });
          outside.push(o);
          o.prepare("SELECT COUNT(*) FROM meta").get();
        },
      },
    })).rejects.toThrow(/checkpoint/);
    for (const o of outside) o.close();
    expect(passFiles()).toEqual([]);
    expect(found("lthirteenqz")).toEqual([sf.source.id]);
    expect(spy.opened.length).toBeGreaterThan(0);
    for (const { path, fh } of spy.opened) expect(fh.fd, path).toBe(-1);
  });

  it("L14: the swap's busy scrub aborts with the old index intact and marked", async () => {
    const { sf } = await setUp("lfourteenqz");
    await expect(rebuildIndexIfNeeded(handle, kit.ring, kit.lib, {
      force: true,
      rebuild: { beforeRename: () => void outsideReader() },
    })).rejects.toThrow(/checkpoint/);
    expect(handle.isOpen).toBe(true);
    expect(found("lfourteenqz")).toEqual([sf.source.id]);
    expect(getMeta(handle.db, "needsRebuild")).toBe("forced");
  });
});

/** The live index file's pages that are all zeros (a free page can be, with secure_delete). */
function zeroPages(): { zero: number; free: number } {
  const size = Number(handle.db.pragma("page_size", { simple: true }));
  const b = readFileSync(dbPath());
  let zero = 0;
  for (let off = 0; off < b.length; off += size) if (b.subarray(off, off + size).every((x) => x === 0)) zero++;
  return { zero, free: Number(handle.db.pragma("freelist_count", { simple: true })) };
}

describe("FR-833 round 28 (point 3): an index file with a second name is never written", () => {
  it("H1: a kept-aside name hard-linked to the live index: the name is removed, the index never written", async () => {
    const { p, sf } = await setUp("honelinkqz");
    const corrupt = join(kit.lib.root, `${INDEX_FILE}.corrupt-x`);
    linkSync(dbPath(), corrupt);
    await destroy(p, sf);
    expect(kit.repo.indexErrors).toEqual([]);
    expect(names()).not.toContain(`${INDEX_FILE}.corrupt-x`);
    expect(spy.opened.map((o) => o.path)).not.toContain(corrupt); // the name only: nothing opened on the live index (R-5)
    expect(readFileSync(dbPath()).subarray(0, 16).toString("latin1")).toBe("SQLite format 3\0");
    const z = zeroPages();
    expect(z.zero).toBeLessThanOrEqual(z.free);
    expect(integrity()).toBe("ok");
    const fresh = new Database(dbPath(), { readonly: true });
    outside.push(fresh);
    expect(fresh.pragma("integrity_check", { simple: true })).toBe("ok");
    expect(found("harbour")).toEqual([sf.source.id]);
  });

  it("H2: a rebuild-* name hard-linked to a person's own file: the name is removed, the file keeps its bytes", async () => {
    const { p, sf } = await setUp("htwopersonqz");
    const own = join(kit.tmp, "thesis.docx");
    await writeFile(own, "a person's own thesis");
    const name = join(kit.lib.root, `${INDEX_FILE}.rebuild-0190f0f0-0000-7000-8000-000000000002`);
    linkSync(own, name);
    await destroy(p, sf);
    expect(names()).not.toContain(`${INDEX_FILE}.rebuild-0190f0f0-0000-7000-8000-000000000002`);
    expect(readFileSync(own, "utf8")).toBe("a person's own thesis");
    linkSync(own, name);
    await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, { force: true });
    expect(passFiles()).toEqual([]);
    expect(readFileSync(own, "utf8")).toBe("a person's own thesis");
    expect(spy.opened.map((o) => o.path)).not.toContain(name); // the name only: nothing opened
  });

  it("H3: a link made between the lstat and the open is refused on the handle: nothing written, the name removed", async () => {
    const { p, sf } = await setUp("hthreeraceqz");
    const corrupt = join(kit.lib.root, `${INDEX_FILE}.corrupt-y`);
    await writeFile(corrupt, "hthreeraceqz in a kept-aside copy");
    const second = join(kit.tmp, "second-name");
    spy.afterLstat = (path) => {
      if (path !== corrupt) return;
      spy.afterLstat = undefined;
      linkSync(corrupt, second);
    };
    await destroy(p, sf);
    expect(names()).not.toContain(`${INDEX_FILE}.corrupt-y`);
    expect(readFileSync(second, "utf8")).toBe("hthreeraceqz in a kept-aside copy");
  });

  it("H3b: a person's file renamed onto a kept-aside name after its overwrite is not removed: it keeps its bytes", async () => {
    const { p, sf } = await setUp("hthreebrenameqz");
    const corrupt = join(kit.lib.root, `${INDEX_FILE}.corrupt-z`);
    await writeFile(corrupt, "hthreebrenameqz in a kept-aside copy");
    const own = join(kit.tmp, "fieldnotes.txt");
    await writeFile(own, "a person's own field notes");
    let lstats = 0;
    spy.beforeLstat = async (path) => {
      if (path !== corrupt || ++lstats !== 2) return;
      spy.beforeLstat = undefined;
      await rename(own, corrupt); // after the overwrite, before the re-check of the name
    };
    await destroy(p, sf);
    expect(lstats).toBe(2);
    expect(spy.writes.length).toBeGreaterThan(0); // the kept-aside copy was overwritten first
    expect(readFileSync(corrupt, "utf8")).toBe("a person's own field notes");
  });

  it("H4: the replaced index with a second name is not zeroed; the rebuild succeeds", async () => {
    const { sf } = await setUp("hfourbackupqz");
    const backup = join(kit.tmp, "backup.sqlite");
    linkSync(dbPath(), backup);
    let atClose: Buffer | undefined;
    let atCloseStat: { size: number; mtimeMs: number } | undefined;
    let atRename: { openedOnDb: number; heldOnDb: number; bytes: Buffer; size: number; mtimeMs: number } | undefined;
    // Runs right after openToOverwrite(dest): its handle on the index (two names) was checked and closed, not held.
    rebuildSeams.renameFails = () => {
      const onDb = spy.opened.filter((o) => o.path === dbPath());
      const st = statSync(backup);
      atRename = { openedOnDb: onDb.length, heldOnDb: onDb.filter((o) => o.fh.fd !== -1).length, bytes: readFileSync(backup), size: st.size, mtimeMs: st.mtimeMs };
      return false;
    };
    const r = await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, {
      force: true,
      rebuild: {
        afterClose: () => {
          atClose = readFileSync(backup);
          const st = statSync(backup);
          atCloseStat = { size: st.size, mtimeMs: st.mtimeMs };
        },
      },
    });
    expect(r?.errors).toEqual([]);
    expect(atRename!.openedOnDb).toBe(1); // opened and checked once: the check below is not empty
    expect(atRename!.heldOnDb).toBe(0); // no handle on the index is still open at the rename
    expect(atRename!.bytes.equals(atClose!)).toBe(true);
    expect(atRename!.size).toBe(atCloseStat!.size);
    expect(atRename!.mtimeMs).toBe(atCloseStat!.mtimeMs);
    const after = readFileSync(backup);
    expect(after.equals(atClose!)).toBe(true);
    expect(after.every((b) => b === 0)).toBe(false);
    expect(found("hfourbackupqz")).toEqual([sf.source.id]);
    expect(getMeta(handle.db, "needsRebuild")).toBeUndefined();
  });

  it("H5: a failing pass's side file that still has its name is not written through the side handle; it is shredded by name", async () => {
    await setUp("hfivesideqz");
    let wal = "";
    let fd = -1;
    await expect(rebuildIndexIfNeeded(handle, kit.ring, kit.lib, {
      force: true,
      rebuild: {
        beforeComplete: () => {
          const base = join(kit.lib.root, passBase());
          wal = `${base}-wal`;
          fd = hold(wal);
          const o = new Database(base, { timeout: 50 });
          outside.push(o);
          o.prepare("SELECT COUNT(*) FROM meta").get();
        },
      },
    })).rejects.toThrow(/checkpoint/);
    readsZeros(fd, "the pass's log");
    expect(passFiles()).toEqual([]);
    // Every handle opened on the log before its shredding by name (the final step's, the failing pass's side handle) was
    // never written while a name reached it; the last one is the shredding's own, by name.
    const onWal = spy.opened.filter((o) => o.path === wal).map((o) => o.fh);
    expect(onWal.length).toBeGreaterThanOrEqual(2);
    const sides = onWal.slice(0, -1);
    expect(spy.writes.filter((w) => sides.includes(w.fh) && w.nlink > 0n)).toEqual([]);
    expect(spy.writes.filter((w) => w.fh === onWal.at(-1)).length).toBe(1);
  });
});

describe("FR-833 round 28 (point 4): the rebuild's test gaps", () => {
  it("G1: a failed rename leaves no handle on the old index open", async () => {
    await setUp("gonerenameqz");
    rebuildSeams.renameFails = () => true;
    await expect(rebuildIndexIfNeeded(handle, kit.ring, kit.lib, { force: true })).rejects.toThrow("simulated rename failure");
    expect(spy.opened.length).toBeGreaterThan(0);
    for (const { path, fh } of spy.opened) expect(fh.fd, path).toBe(-1);
  });

  for (const order of ["destruction first", "close first"] as const) {
    it(`G2: one pass: a close wins over a destruction's stop (${order})`, async () => {
      const { sf } = await setUp("gtwocloseqz");
      const ac = new AbortController();
      const reason = new Error("the library is closing");
      await expect(rebuildIndex(handle, kit.ring, kit.lib, undefined, {
        signal: ac.signal,
        beforeComplete: () => {
          if (order === "destruction first") {
            void markRebuildsOvertaken(kit.lib.root);
            ac.abort(reason);
          } else {
            ac.abort(reason);
            void markRebuildsOvertaken(kit.lib.root);
          }
        },
      })).rejects.toBe(reason);
      expect(passFiles()).toEqual([]);
      expect(found("gtwocloseqz")).toEqual([sf.source.id]);
    });
  }

  it("G3: the bound's seam is a test seam only", async () => {
    const never = new Promise<void>(() => undefined);
    (rebuildSeams as { discardWaitMs?: number }).discardWaitMs = 50;
    const t0 = Date.now();
    await rebuildDiscardsSettled([never]);
    expect(Date.now() - t0).toBeLessThan(1000);

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const env = process.env.NODE_ENV;
    let done = false;
    process.env.NODE_ENV = "production";
    try {
      void rebuildDiscardsSettled([never]).then(() => (done = true));
    } finally {
      process.env.NODE_ENV = env;
    }
    await vi.advanceTimersByTimeAsync(9_999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
  });
});

describe("FR-833 round 28 (Ruling Q4): the plain removals beside this path overwrite first", () => {
  it("Q4a: a log found without its database is zeroed before its name goes (openIndexChecked, the database missing)", async () => {
    handle.close();
    for (const s of ["", "-wal", "-shm"]) await rm(dbPath() + s, { force: true });
    await writeFile(walPath(), Buffer.from("qfourawalword in a log left without its database ".repeat(200)));
    const fd = hold(walPath());
    const checked = await openIndexChecked(kit.lib.root);
    handle = checked.handle;
    expect(checked.needsRebuild).toBe("missing");
    readsZeros(fd, "the log without its database");
  });
});

describe("FR-866: the log of an index set aside as unreadable is zeroed, not only let go (openIndexChecked)", () => {
  const WARNING = "library.sqlite could not be opened; it was kept as library.sqlite.corrupt-<time> and rebuilt";
  const logText = (word: string) => Buffer.from(`${word} `.repeat(200));
  const allClosed = () => spy.opened.every((o) => o.fh.fd === -1);
  const writesUnderAName = () => spy.writes.filter((w) => w.nlink > 0n);
  const keptAside = () => names().filter((n) => n.startsWith(`${INDEX_FILE}.corrupt-`));
  /**
   * The log is the only file opened for an overwrite, and once: never the database or its -shm (R-5: closing a
   * descriptor on either drops SQLite's locks), and no second hold on the log.
   */
  const onlyTheLogOpened = () => expect(spy.opened.map((o) => o.path)).toEqual([walPath()]);

  /**
   * The index removed; `database` put in its place (text, nothing, a folder, or no name at all) beside a text log
   * holding `word`, and a -shm of text (no connection uses it: the test may see whether it is opened).
   */
  async function leave(database: string | "folder" | "absent", word: string): Promise<void> {
    handle.close();
    for (const s of ["", "-wal", "-shm"]) await rm(dbPath() + s, { force: true });
    if (database === "folder") await mkdir(dbPath());
    else if (database !== "absent") await writeFile(dbPath(), database);
    await writeFile(`${dbPath()}-shm`, Buffer.from("shm ".repeat(200)));
    await writeFile(walPath(), logText(word));
  }
  function setAside(checked: Awaited<ReturnType<typeof openIndexChecked>>): void {
    expect(checked.needsRebuild).toBe("unreadable");
    expect(checked.warnings).toEqual([WARNING]);
    expect(keptAside()).toHaveLength(1);
    expect(handle.db.prepare("SELECT COUNT(*) AS n FROM sources").get()).toEqual({ n: 0 });
  }

  it("T1: a file that is not a database: the log SQLite unlinks at the failed open reads zeros", async () => {
    await leave("this is not a database ".repeat(50), "fonewalwordqz");
    const fd = hold(walPath());
    expect(heldHolds(fd, "fonewalwordqz")).toBe(true);
    const checked = await openIndexChecked(kit.lib.root);
    handle = checked.handle;
    setAside(checked);
    readsZeros(fd, "the log of the index set aside");
    onlyTheLogOpened();
    expect(allClosed()).toBe(true);
    expect(writesUnderAName()).toEqual([]);
  });

  it("T2: a folder of the index's name: the log whose name SQLite leaves is removed and reads zeros", async () => {
    await leave("folder", "ftwowalwordqz");
    const fd = hold(walPath());
    const checked = await openIndexChecked(kit.lib.root);
    handle = checked.handle;
    setAside(checked);
    expect(fstatSync(fd).nlink).toBe(0);
    readsZeros(fd, "the log beside a folder");
    onlyTheLogOpened();
    expect(allClosed()).toBe(true);
    expect(writesUnderAName()).toEqual([]);
  });

  it("T3: a failure after the failed open's close still zeroes the log, and the failure is the one thrown", async () => {
    await leave("this is not a database ".repeat(50), "fthreewalwordqz");
    const fd = hold(walPath());
    const boom = new Error("synthetic clock failure");
    await expect(openIndexChecked(kit.lib.root, () => { throw boom; })).rejects.toBe(boom);
    readsZeros(fd, "the log when the set-aside failed");
    onlyTheLogOpened();
    expect(allClosed()).toBe(true);
    expect(keptAside()).toEqual([]);
  });

  it("T4: an ordinary open writes nothing into a log that keeps its name, and closes what it opened", async () => {
    const { sf } = await setUp("ffourlivewordqz");
    outsideReader();
    handle.close();
    expect(names()).toContain(`${INDEX_FILE}-wal`);
    const checked = await openIndexChecked(kit.lib.root);
    handle = checked.handle;
    expect(checked.needsRebuild).toBeUndefined();
    expect(checked.warnings).toEqual([]);
    onlyTheLogOpened();
    expect(allClosed()).toBe(true);
    expect(writesUnderAName()).toEqual([]);
    expect(found("ffourlivewordqz")).toEqual([sf.source.id]);
  });

  it("T5: a log with a second name is never written; only this name goes", async () => {
    await leave("this is not a database ".repeat(50), "ffivewalwordqz");
    const other = join(kit.lib.root, "a-persons-own-name.txt");
    linkSync(walPath(), other);
    const checked = await openIndexChecked(kit.lib.root);
    handle = checked.handle;
    setAside(checked);
    expect(readFileSync(other).equals(logText("ffivewalwordqz"))).toBe(true);
    expect(statSync(other).nlink).toBe(1);
    expect(spy.writes).toEqual([]);
    expect(writesUnderAName()).toEqual([]);
    onlyTheLogOpened();
    expect(allClosed()).toBe(true);
  });

  it("T6: an empty file of the index's name: the log SQLite deletes at the open reads zeros while the index is open", async () => {
    await leave("", "fsixwalwordqz");
    const fd = hold(walPath());
    const checked = await openIndexChecked(kit.lib.root);
    handle = checked.handle;
    expect(checked.warnings).toEqual([]);
    expect(keptAside()).toEqual([]);
    expect(handle.isOpen).toBe(true);
    expect(fstatSync(fd).nlink).toBe(0);
    readsZeros(fd, "the log beside an empty database");
    onlyTheLogOpened();
    expect(allClosed()).toBe(true);
    expect(writesUnderAName()).toEqual([]);
  });

  it("T7: no index and a log left: the log is overwritten under its name before it goes (FR-833), with no hold taken before that", async () => {
    await leave("absent", "fsevenwalwordqz");
    const fd = hold(walPath());
    const checked = await openIndexChecked(kit.lib.root);
    handle = checked.handle;
    expect(checked.needsRebuild).toBe("missing");
    expect(checked.warnings).toEqual([]);
    expect(keptAside()).toEqual([]);
    expect(fstatSync(fd).nlink).toBe(0);
    readsZeros(fd, "the log without its index");
    // One open and one write for each of the two files, each written while its name still reached it: a hold on the
    // log taken before this removal would show as a second open of the log and a write at link count 0.
    expect(spy.opened.map((o) => o.path)).toEqual([walPath(), `${dbPath()}-shm`]);
    expect(spy.writes.map((w) => w.nlink)).toEqual([1n, 1n]);
    expect(allClosed()).toBe(true);
  });
});

/** The outside program of X1: a child process that holds a read on the index until told to end (CommonJS, `node -e`). */
const CHILD = `
const Database = require(process.argv[1]);
const db = new Database(process.argv[2], { timeout: 50 });
db.prepare("BEGIN").run();
db.prepare("SELECT COUNT(*) FROM meta").get();
process.stdout.write("reading\\n");
process.stdin.once("data", () => {
  db.prepare("COMMIT").run();
  db.close();
  process.exit(0);
});
`;

describe("FR-833 round 28: an outside program in another process (the press point across processes)", () => {
  it("X1: a child process in a read: the background scrub is refused at once as busy and the log owed; after the child ends, the retry zeroes the log", async () => {
    await handleWithRetry(50);
    const child = spawn(process.execPath, ["-e", CHILD, createRequire(import.meta.url).resolve("better-sqlite3"), dbPath()], {
      stdio: ["pipe", "pipe", "inherit"],
    });
    const exited = new Promise<number | null>((res) => child.once("exit", (code) => res(code)));
    try {
      await new Promise<void>((res, rej) => {
        let out = "";
        child.stdout!.on("data", (d: Buffer) => {
          out += d.toString();
          if (out.includes("reading")) res();
        });
        child.once("exit", (code) => rej(new Error(`the child ended (${code}) before its read: ${out}`)));
      });
      // Frames written after the child's read began; the parent holds only the log (never the database or its -shm).
      handle.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('fr833probe', 'xonecrossqz')").run();
      const fd = hold(walPath());
      expect(heldHolds(fd, "xonecrossqz")).toBe(true);
      const t0 = performance.now();
      expect(handle.scrubLog({ wait: false })).toBe("busy");
      expect(performance.now() - t0).toBeLessThan(200);
      expect(handle.logOwed).toBe(true);
      expect(mode()).toBe("wal");
      expect(heldHolds(fd, "xonecrossqz")).toBe(true);
      child.stdin!.write("end\n");
      expect(await exited).toBe(0);
      expect(await until(() => !handle.logOwed)).toBe(true);
      readsZeros(fd, "the log after the child ended");
      expect(mode()).toBe("wal");
      expect(integrity()).toBe("ok");
      expect(handle.db.prepare("SELECT value FROM meta WHERE key = 'fr833probe'").get()).toEqual({ value: "xonecrossqz" });
    } finally {
      if (child.exitCode === null) child.kill();
    }
  });
});
