/**
 * FR-833 (round 28): the index's write-ahead log is zeroed before it is let go (a short switch of journal mode lets
 * SQLite empty and unlink it; the detached file is then zeroed through a descriptor opened before), a busy log is
 * retried in the background, an index file with a second name is never written, and the index test gaps.
 *
 * "Held" is a read descriptor the test takes on a file (never on the database or its -shm while a connection uses
 * them); "reads zeros" is a size above 0 and every byte over that size 0 (a truncation leaves size 0).
 */
import Database from "better-sqlite3";
import { closeSync, fstatSync, linkSync, openSync, readFileSync, readSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { newId, type Project, type SourceFile } from "@ao/core";
import { addSource, makeKit, makeProject, scratchFile, type Kit } from "../export/test-kit.js";
import { shredSeams } from "../fs/shred.js";
import { destroyRaw } from "../retention.js";
import { INDEX_FILE, IndexHandle, indexSeams } from "./db.js";
import { rebuildSeams } from "./rebuild.js";
import { search } from "./search.js";
import { createIndexSink } from "./sink.js";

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
