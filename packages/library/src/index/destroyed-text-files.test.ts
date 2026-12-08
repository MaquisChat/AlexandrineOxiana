/**
 * FR-833 review round (Ruling R874): an index file that is discarded or replaced is overwritten before it goes, and the
 * orders and near names the review probed. Beside `destroyed-text.test.ts` (same helpers, kept short here).
 */
import Database from "better-sqlite3";
import { closeSync, fstatSync, openSync, readFileSync, readSync, readdirSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Project, SourceFile } from "@ao/core";
import { addSource, makeKit, makeProject, scratchFile, type Kit } from "../export/test-kit.js";
import { shredSeams } from "../fs/shred.js";
import { destroyRaw } from "../retention.js";
import { INDEX_FILE, IndexHandle, getMeta } from "./db.js";
import { rebuildIndexIfNeeded, rebuildSeams } from "./rebuild.js";
import { search } from "./search.js";
import { createIndexSink } from "./sink.js";

let kit: Kit;
let handle: IndexHandle;
/** Read descriptors the tests hold (`holdOpen`): closed only after the pass and the handle are closed. */
let held: number[] = [];

beforeEach(async () => {
  kit = await makeKit("ao-fr833f-");
  handle = new IndexHandle(kit.lib.root);
  await kit.reopen({ index: createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring }) });
});
afterEach(async () => {
  shredSeams.failFor = undefined;
  for (const k of Object.keys(rebuildSeams)) delete (rebuildSeams as Record<string, unknown>)[k];
  try {
    handle.close();
  } catch {
    // already closed
  }
  for (const fd of held.splice(0)) closeSync(fd);
  await kit.close();
});

const GOV = `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
  deidentifiedExportsOnly: true
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
retention:
  rawDataDestroyAfter: 2026-12-01
captureMethods: [manual_upload]
`;

const found = (text: string, h = handle) => search(h.db, { text }).items.map((i) => i.id);

async function rawSource(p: Project, k = kit, title = "Harbour master interview"): Promise<SourceFile> {
  const f = await scratchFile(k, "interview.mp3", `RAW audio bytes ${Math.random()}`);
  return addSource(k, p, { type: "interview", title, identifiable: true, files: [{ path: f, role: "original", handling: "copy" }] });
}
async function withText(p: Project, sf: SourceFile, body: string, k = kit) {
  const f = await scratchFile(k, "d.txt", body);
  return k.repo.addDerivedAsset(p.id, sf.source.id, {
    fromPath: f, kind: "ocr-text", tool: "test", ext: "txt",
    derivation: { parents: [sf.assets[0]!.id], operation: "ocr-text", provider: "test", ranAt: "local", params: {}, at: k.clock.now.toISOString(), triggeredBy: "tester" },
  });
}
async function setUp(word: string) {
  const p = await makeProject(kit, GOV);
  const sf = await rawSource(p);
  await withText(p, sf, `${word} harbour ledger`);
  expect(found(word)).toEqual([sf.source.id]);
  return { p, sf };
}
const destroy = (p: Project, sf: SourceFile) => destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester", { includeDerived: true });

/** Every byte of library.sqlite, -wal and -shm, as latin1. */
async function rawIndexBytes(): Promise<string> {
  let out = "";
  for (const s of ["", "-wal", "-shm"]) {
    try {
      out += (await readFile(join(kit.lib.root, INDEX_FILE + s))).toString("latin1");
    } catch {
      // absent
    }
  }
  return out;
}
const names = () => readdirSync(kit.lib.root);
/** The running pass's own files (the new index and its side files). */
const passFiles = () => names().filter((f) => f.startsWith(`${INDEX_FILE}.rebuild-`));

/**
 * Read descriptors held on each of `files` in the library root: they tell an overwrite from a plain removal. (FR-833
 * round 28: a hard link would give the file a second name, and a file with a second name is never written now.)
 */
function holdOpen(files: string[]): number[] {
  const out: number[] = [];
  for (const f of files) {
    const fd = openSync(join(kit.lib.root, f), "r");
    held.push(fd);
    out.push(fd);
  }
  return out;
}
/** What a held descriptor reads over the file's whole current length. */
function readHeld(fd: number): Buffer {
  const size = fstatSync(fd).size;
  const b = Buffer.alloc(size);
  for (let off = 0; off < size; ) {
    const n = readSync(fd, b, off, size - off, off);
    if (n === 0) break;
    off += n;
  }
  return b;
}
/** Each held file reads as zeros over its full length (and the first, the database itself, is not empty). */
function allZeros(fds: number[]): void {
  expect(fds.length).toBeGreaterThan(0);
  expect(readHeld(fds[0]!).length, "the first held file").toBeGreaterThan(0);
  for (const [i, fd] of fds.entries()) expect(readHeld(fd).every((b) => b === 0), `held file ${i}`).toBe(true);
}

describe("R874 1: a rebuild pass's file is never removed without being overwritten", () => {
  it("a destruction overtakes the pass, then the pass is aborted (the library closing): its file reads as zeros", async () => {
    rebuildSeams.discardWaitMs = 100; // the seam holds the pass while it awaits the destruction (FR-833 round 28, G4)
    const { p, sf } = await setUp("abortprobeqz");
    const ac = new AbortController();
    let links: number[] = [];
    await expect(rebuildIndexIfNeeded(handle, kit.ring, kit.lib, {
      force: true,
      signal: ac.signal,
      rebuild: {
        beforeComplete: async () => {
          links = holdOpen(passFiles());
          await destroy(p, sf);
          ac.abort();
        },
      },
    })).rejects.toThrow();
    expect(found("abortprobeqz")).toEqual([]);
    expect(passFiles()).toEqual([]);
    allZeros(links);
  });

  it("overtaken, then the pass fails with another error: that error is the one thrown, and its file reads as zeros", async () => {
    rebuildSeams.discardWaitMs = 100; // the seam holds the pass while it awaits the destruction (FR-833 round 28, G4)
    const { p, sf } = await setUp("failprobeqz");
    let links: number[] = [];
    await expect(rebuildIndexIfNeeded(handle, kit.ring, kit.lib, {
      force: true,
      rebuild: {
        beforeComplete: async () => {
          links = holdOpen(passFiles());
          await destroy(p, sf);
          throw new Error("the pass's own failure");
        },
      },
    })).rejects.toThrow("the pass's own failure");
    expect(passFiles()).toEqual([]);
    allZeros(links);
  });

  it("an aborted pass that no destruction overtook: its file reads as zeros too", async () => {
    await setUp("plainabortqz");
    const ac = new AbortController();
    let links: number[] = [];
    await expect(rebuildIndexIfNeeded(handle, kit.ring, kit.lib, {
      force: true,
      signal: ac.signal,
      rebuild: {
        beforeComplete: async () => {
          links = holdOpen(passFiles());
          ac.abort();
        },
      },
    })).rejects.toThrow();
    expect(passFiles()).toEqual([]);
    allZeros(links);
    expect(found("plainabortqz")).toHaveLength(1); // the old index stays
  });

  it("a leftover pass file from an earlier process (with its -wal) is overwritten when the next rebuild starts", async () => {
    await setUp("leftoverqz");
    const left = `${INDEX_FILE}.rebuild-0190deadbeef`;
    await writeFile(join(kit.lib.root, left), "leftoverqz in an old pass's file");
    await writeFile(join(kit.lib.root, `${left}-wal`), "leftoverqz in its log");
    const links = holdOpen([left, `${left}-wal`]);
    await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, { force: true });
    expect(passFiles()).toEqual([]);
    allZeros(links);
  });
});

describe("R874 2: the index a rebuild replaces is overwritten", () => {
  it("a read descriptor held on library.sqlite before a forced rebuild reads as zeros when it returns; the new index works", async () => {
    const { sf } = await setUp("replacedqz");
    handle.db.pragma("wal_checkpoint(TRUNCATE)");
    const links = holdOpen([INDEX_FILE]);
    expect(readHeld(links[0]!).toString("latin1").includes("replacedqz")).toBe(true);
    const r = await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, { force: true });
    expect(r?.errors).toEqual([]);
    allZeros(links);
    expect(found("replacedqz")).toEqual([sf.source.id]);
    expect(found("harbour")).toEqual([sf.source.id]);
    expect(getMeta(handle.db, "needsRebuild")).toBeUndefined();
  });

  it("a destruction that waited for the swap: the replaced index is overwritten before the swap settles, so before it returns", async () => {
    const { p, sf } = await setUp("swapwaitqz");
    handle.db.pragma("wal_checkpoint(TRUNCATE)");
    const links = holdOpen([INDEX_FILE]);
    let committed!: () => void;
    const commit = new Promise<void>((r) => (committed = r));
    rebuildSeams.onOvertaken = () => committed();
    let asked!: () => void;
    const reindexing = new Promise<void>((r) => (asked = r));
    rebuildSeams.onSwapWait = () => asked();
    const atSettle: boolean[] = [];
    rebuildSeams.onSwapSettled = () => atSettle.push(readHeld(links[0]!).every((b) => b === 0));
    let pending: Promise<void> | undefined;
    let atReturn: { zeros: boolean; found: string[] } | undefined;
    let passes = 0;
    await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, {
      force: true,
      rebuild: {
        beforeComplete: () => void passes++,
        afterClose: async () => {
          if (passes !== 1) return;
          pending = destroy(p, sf).then(() => {
            atReturn = { zeros: readHeld(links[0]!).every((b) => b === 0), found: found("swapwaitqz") };
          });
          await commit;
          await reindexing;
        },
      },
    });
    await pending;
    expect(kit.repo.indexErrors).toEqual([]);
    expect(atSettle[0]).toBe(true);
    expect(atReturn).toEqual({ zeros: true, found: [] });
    allZeros(links);
    expect(found("harbour")).toEqual([sf.source.id]);
    expect((await rawIndexBytes()).includes("swapwaitqz")).toBe(false);
  });

  it("searches in a loop across a forced rebuild's swap never read the overwritten old file: never an empty answer for a live word, never an error but the closed connection's (as at d2ddc76)", async () => {
    const { sf } = await setUp("searchloopqz");
    handle.db.pragma("wal_checkpoint(TRUNCATE)");
    const links = holdOpen([INDEX_FILE]);
    // As in a large index whose pages are not all cached: the old connection reads its pages from the file.
    handle.db.pragma("cache_size = 1");
    const outcomes: string[] = [];
    let running = true;
    const loop = (async () => {
      while (running) {
        try {
          const ids = found("searchloopqz");
          outcomes.push(ids.length === 1 && ids[0] === sf.source.id ? "found" : `wrong:${JSON.stringify(ids)}`);
        } catch (err) {
          outcomes.push(`error:${(err as Error).message}`);
        }
        await new Promise((r) => setImmediate(r));
      }
    })();
    try {
      await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, { force: true });
    } finally {
      running = false;
      await loop;
    }
    allZeros(links);
    expect(outcomes.length).toBeGreaterThan(2);
    const other = [...new Set(outcomes)].filter((o) => o !== "found" && o !== "error:The database connection is not open");
    expect(other).toEqual([]);
    expect(outcomes.at(-1)).toBe("found");
  });

  it("the old index cannot be opened for its overwrite: the rebuild still succeeds and the new index is in place", async () => {
    const { sf } = await setUp("cannotopenqz");
    const dest = join(kit.lib.root, INDEX_FILE);
    shredSeams.failFor = (path) => path === dest;
    const r = await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, { force: true });
    expect(r?.errors).toEqual([]);
    expect(found("cannotopenqz")).toEqual([sf.source.id]);
    expect(getMeta(handle.db, "needsRebuild")).toBeUndefined();
    expect(passFiles()).toEqual([]);
  });
});

describe("R874 3: a destruction's removal of kept-aside copies touches regular files only", () => {
  it("a folder named library.sqlite.corrupt-x is left with its content; a file library.sqlite.corrupt-y beside it is overwritten and gone", async () => {
    const { p, sf } = await setUp("folderprobeqz");
    const dir = join(kit.lib.root, `${INDEX_FILE}.corrupt-x`);
    await mkdir(dir);
    await writeFile(join(dir, "inner"), "INNER");
    await writeFile(join(kit.lib.root, `${INDEX_FILE}.corrupt-y`), "a kept-aside copy");
    const links = holdOpen([`${INDEX_FILE}.corrupt-y`]);
    await destroy(p, sf);
    expect(readFileSync(join(dir, "inner"), "utf8")).toBe("INNER");
    expect(names()).not.toContain(`${INDEX_FILE}.corrupt-y`);
    allZeros(links);
  });
});

describe("R874 4: the orders and names the review probed", () => {
  it("near names are left alone by a destruction", async () => {
    const { p, sf } = await setUp("nearnameqz");
    const near = [`${INDEX_FILE}.corrupt`, `${INDEX_FILE}.corruptx`, `${INDEX_FILE}.rebuild`, "Library.sqlite.corrupt-9", "LIBRARY.SQLITE.REBUILD-1"];
    for (const n of near) await writeFile(join(kit.lib.root, n), `near ${n}`);
    await destroy(p, sf);
    for (const n of near) expect(readFileSync(join(kit.lib.root, n), "utf8"), n).toBe(`near ${n}`);
  });

  it("another library's rebuild pass in the same process is not overtaken by this library's destruction", async () => {
    const kit2 = await makeKit("ao-fr833f2-");
    const h2 = new IndexHandle(kit2.lib.root);
    await kit2.reopen({ index: createIndexSink(h2, { root: kit2.lib.root, keyRing: kit2.ring }) });
    try {
      const p2 = await makeProject(kit2, GOV);
      const s2 = await rawSource(p2, kit2, "Other library");
      await withText(p2, s2, "otherlibwordqz", kit2);
      const { p, sf } = await setUp("mylibwordqz");
      let n = 0;
      const r = await rebuildIndexIfNeeded(h2, kit2.ring, kit2.lib, {
        force: true,
        rebuild: { beforeComplete: async () => { if (n++ === 0) await destroy(p, sf); } },
      });
      expect(n).toBe(1);
      expect(r).not.toHaveProperty("overtaken");
      expect(found("otherlibwordqz", h2)).toEqual([s2.source.id]);
      expect(found("mylibwordqz")).toEqual([]);
    } finally {
      h2.close();
      await kit2.close();
    }
  });

  it("the G4 window: the pass reaches its check after the destruction's re-index wrote; search never finds the word once the destruction returned", async () => {
    rebuildSeams.discardWaitMs = 100; // the seam holds the pass while it awaits the destruction (FR-833 round 28, G4)
    const { p, sf } = await setUp("gfourwindowqz");
    const seen: string[] = [];
    let openGate!: () => void;
    const gate = new Promise<void>((r) => (openGate = r));
    let reindexed!: () => void;
    const wrote = new Promise<void>((r) => (reindexed = r));
    const base = createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring });
    await kit.reopen({
      index: {
        ...base,
        async indexSource(s, text) {
          await base.indexSource(s, text);
          if (text !== undefined) {
            seen.push("idx");
            reindexed();
            await gate;
          }
        },
      },
    });
    let n = 0;
    let destruction: Promise<unknown> | undefined;
    const afterReturn: number[] = [];
    await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, {
      force: true,
      rebuild: {
        beforeComplete: async () => {
          n++;
          seen.push(`c${n}`);
          if (n === 2) {
            openGate();
            await destruction;
            afterReturn.push(found("gfourwindowqz").length);
          }
        },
        beforeRename: async () => {
          if (n !== 1) return;
          destruction = destroy(p, sf);
          await wrote;
          seen.push("wrote");
        },
        afterClose: () => {
          seen.push(`r${n}`);
          openGate();
        },
      },
    });
    await destruction;
    expect(afterReturn).toEqual([0]);
    expect(found("gfourwindowqz")).toEqual([]);
    expect(seen.slice(0, 4)).toEqual(["c1", "idx", "wrote", "c2"]);
    expect((await rawIndexBytes()).includes("gfourwindowqz")).toBe(false);
  });

  it("a swap whose rename fails while a destruction waits for it: the destruction returns, the word is gone, the failed pass's file is overwritten and gone, the old index works", async () => {
    const { p, sf } = await setUp("failedswapqz");
    let committed!: () => void;
    const commit = new Promise<void>((r) => (committed = r));
    rebuildSeams.onOvertaken = () => committed();
    let asked!: () => void;
    const reindexing = new Promise<void>((r) => (asked = r));
    rebuildSeams.onSwapWait = () => asked();
    rebuildSeams.renameFails = () => true;
    let links: number[] = [];
    let pending: Promise<string> | undefined;
    await expect(rebuildIndexIfNeeded(handle, kit.ring, kit.lib, {
      force: true,
      rebuild: {
        afterClose: async () => {
          links = holdOpen(passFiles());
          pending = destroy(p, sf).then(() => "returned");
          await commit;
          await reindexing;
        },
      },
    })).rejects.toThrow("simulated rename failure");
    let bound: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([pending!, new Promise<string>((r) => (bound = setTimeout(() => r("still waiting after 20 s"), 20_000)))]);
    clearTimeout(bound);
    expect(outcome).toBe("returned");
    expect(kit.repo.indexErrors).toEqual([]);
    expect(found("failedswapqz")).toEqual([]);
    expect(found("harbour")).toEqual([sf.source.id]);
    expect(passFiles()).toEqual([]);
    allZeros(links);
    expect((await rawIndexBytes()).includes("failedswapqz")).toBe(false);
  });

  it("the destruction's checkpoint is awaited: a first try busy, the retry on a later turn of the event loop; the -wal holds no destroyed byte when it returns", async () => {
    const { p, sf } = await setUp("awaitedckptqz");
    const r = new Database(join(kit.lib.root, INDEX_FILE), { timeout: 50 });
    r.prepare("BEGIN").run();
    r.prepare("SELECT COUNT(*) FROM sources").get();
    const waits: number[] = [];
    const sleep = (ms: number): Promise<void> => {
      waits.push(ms);
      return new Promise((res) => setTimeout(() => {
        if (r.inTransaction) r.prepare("COMMIT").run(); // the reader ends, a timer's length later
        res();
      }, ms));
    };
    await kit.reopen({ index: createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring }, { sleep }) });
    try {
      let wal: string | undefined;
      await destroy(p, sf).then(() => {
        try {
          wal = readFileSync(join(kit.lib.root, `${INDEX_FILE}-wal`)).toString("latin1");
        } catch {
          wal = "";
        }
      });
      expect(waits).toEqual([200]);
      expect(kit.repo.indexErrors).toEqual([]);
      expect(wal!.includes("awaitedckptqz")).toBe(false);
    } finally {
      r.close();
    }
  });
});
