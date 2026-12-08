/**
 * FR-833 second look (Ruling R880): a destruction ends the rebuild pass it overtakes and waits (bounded) for that pass's
 * files to be overwritten, so that when `destroyRaw` returns no `library.sqlite*` file holds a destroyed-only word; the
 * start of a rebuild leaves running passes' files alone; symbolic links with the prefixes are removed, never followed.
 */
import { closeSync, fstatSync, openSync, readFileSync, readSync, readdirSync } from "node:fs";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Project, SourceFile } from "@ao/core";
import { addSource, makeKit, makeProject, scratchFile, type Kit } from "../export/test-kit.js";
import { destroyRaw } from "../retention.js";
import { INDEX_FILE, IndexHandle, getMeta } from "./db.js";
import * as rebuildModule from "./rebuild.js";
import { rebuildIndexIfNeeded, rebuildSeams } from "./rebuild.js";
import { search } from "./search.js";
import { createIndexSink } from "./sink.js";

let kit: Kit;
let handle: IndexHandle;
/** Read descriptors the tests hold: closed only after the pass and the handle are closed. */
let heldFds: number[] = [];

beforeEach(async () => {
  kit = await makeKit("ao-fr833o-");
  handle = new IndexHandle(kit.lib.root);
  await kit.reopen({ index: createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring }) });
});
afterEach(async () => {
  for (const k of Object.keys(rebuildSeams)) delete (rebuildSeams as Record<string, unknown>)[k];
  try {
    handle.close();
  } catch {
    // already closed
  }
  for (const fd of heldFds.splice(0)) closeSync(fd);
  await kit.close();
});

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
/** A Latin, a Cyrillic and a CJK word (with its bigrams), each standing only in the destroyed text of source `i`. */
const formsOf = (i: number) => [`ovqlatin${"abcdef"[i]}x`, `щупальцев${"абвгде"[i]}к`, "鶴嘴", "嘴鋤", "鋤器"].map((w, j) => (j >= 2 && i > 0 ? `${w}${i}` : w));
async function setUp(n = 1) {
  const p = await makeProject(kit, GOV);
  const list: SourceFile[] = [];
  for (let i = 0; i < n; i++) {
    const sf = await rawSource(p);
    const f = formsOf(i);
    await withText(p, sf, `${f[0]} ${f[1]} ${i === 0 ? "鶴嘴鋤器" : ""} harbour`);
    expect(found(f[0]!)).toEqual([sf.source.id]);
    list.push(sf);
  }
  const live = await rawSource(p, kit, "Live one");
  await withText(p, live, "livewordqz stays");
  return { p, list, live };
}
const destroy = (p: Project, sf: SourceFile) => destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester", { includeDerived: true });
const names = () => readdirSync(kit.lib.root);
const passFiles = () => names().filter((f) => f.startsWith(`${INDEX_FILE}.rebuild-`));
/** Every destroyed-only form found in any file of the library root whose name starts with library.sqlite (UTF-8). */
function leftForms(forms: string[]): string[] {
  const hits: string[] = [];
  for (const f of names()) {
    if (!f.startsWith(INDEX_FILE)) continue;
    let raw: Buffer;
    try {
      raw = readFileSync(join(kit.lib.root, f));
    } catch {
      continue;
    }
    for (const w of forms) if (raw.includes(Buffer.from(w, "utf8"))) hits.push(`${f}:${w}`);
  }
  return hits;
}
/** Resolves when `signal` (the pass's own, handed to its seams) is aborted; never without one. */
const abortedOf = (signal?: AbortSignal) =>
  new Promise<void>((r) => {
    if (!signal) return;
    if (signal.aborted) r();
    else signal.addEventListener("abort", () => r(), { once: true });
  });

describe("R880 1: a destruction ends the pass it overtakes and waits for its files to be overwritten", () => {
  for (const at of ["beforeComplete", "beforeRename"] as const) {
    it(`whole picture, destruction at ${at}: when destroyRaw returns no library.sqlite* file holds a destroyed word; the loop builds again`, async () => {
      const { p, list, live } = await setUp(1);
      const forms = formsOf(0);
      let pending: Promise<void> | undefined;
      let atReturn: string[] | undefined;
      let passes = 0;
      const seam = async (signal?: AbortSignal) => {
        if (passes++ > 0) return;
        pending = destroy(p, list[0]!).then(() => {
          atReturn = [...leftForms(forms), ...found(forms[0]!)];
        });
        await Promise.race([pending, abortedOf(signal)]); // the pass, busy, sees its signal at its next check
      };
      const r = await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, { force: true, rebuild: at === "beforeComplete" ? { beforeComplete: seam } : { beforeRename: seam } })
        .catch((e: Error) => `rejected: ${e.message}`);
      await pending;
      expect(r).toMatchObject({ errors: [] }); // resolved: the overtaken pass ended as overtaken, not as a close
      expect(kit.repo.indexErrors).toEqual([]);
      expect(atReturn).toEqual([]);
      expect(passes).toBe(2);
      expect(r).not.toHaveProperty("overtaken");
      expect(getMeta(handle.db, "needsRebuild")).toBeUndefined();
      expect(passFiles()).toEqual([]);
      expect(leftForms(forms)).toEqual([]);
      expect(found("livewordqz")).toEqual([live.source.id]);
    });
  }

  it("a pass both overtaken and closed: the close wins (the rebuild rejects as today); its files are overwritten; nothing is left", async () => {
    const { p, list } = await setUp(1);
    const forms = formsOf(0);
    const ac = new AbortController();
    let pending: Promise<void> | undefined;
    let atReturn: string[] | undefined;
    let passes = 0;
    await expect(rebuildIndexIfNeeded(handle, kit.ring, kit.lib, {
      force: true,
      signal: ac.signal,
      rebuild: {
        beforeComplete: async (signal?: AbortSignal) => {
          passes++;
          pending = destroy(p, list[0]!).then(() => {
            atReturn = leftForms(forms);
          });
          await Promise.race([pending, abortedOf(signal)]);
          ac.abort(); // the library closes too
        },
      },
    })).rejects.toThrow(/abort/i);
    await pending;
    expect(passes).toBe(1);
    expect(atReturn).toEqual([]);
    expect(passFiles()).toEqual([]);
    expect(leftForms(forms)).toEqual([]);
  });

  it("two destructions during one pass: neither leaves a word in any file when it returns", async () => {
    const { p, list } = await setUp(2);
    const forms = [...formsOf(0), ...formsOf(1)];
    const at: string[][] = [];
    let first = true;
    let both: Promise<unknown> | undefined;
    const r = await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, {
      force: true,
      rebuild: {
        beforeComplete: async (signal?: AbortSignal) => {
          if (!first) return;
          first = false;
          // Each checks, at its return, what has been destroyed by then (the second runs after the first).
          both = Promise.all([0, 1].map((i) => destroy(p, list[i]!).then(() => void (at[i] = leftForms(i === 0 ? formsOf(0) : forms)))));
          await Promise.race([both, abortedOf(signal)]);
        },
      },
    });
    await both;
    expect(at).toEqual([[], []]);
    expect(r).toBeDefined();
    expect(leftForms(forms)).toEqual([]);
    for (const f of [formsOf(0)[0]!, formsOf(1)[0]!]) expect(found(f)).toEqual([]);
    expect(passFiles()).toEqual([]);
  });

  it("a destruction during the second pass (the first made stale by an edit): nothing left when it returns", async () => {
    const { p, list } = await setUp(1);
    const forms = formsOf(0);
    let n = 0;
    let pending: Promise<void> | undefined;
    let atReturn: string[] | undefined;
    await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, {
      force: true,
      rebuild: {
        beforeComplete: async (signal?: AbortSignal) => {
          n++;
          if (n === 1) await kit.repo.updateSource(p.id, list[0]!.source.id, { publisher: "Edited" });
          if (n !== 2) return;
          pending = destroy(p, list[0]!).then(() => {
            atReturn = leftForms(forms);
          });
          await Promise.race([pending, abortedOf(signal)]);
        },
      },
    });
    await pending;
    expect(n).toBe(3);
    expect(atReturn).toEqual([]);
    expect(leftForms(forms)).toEqual([]);
    expect(getMeta(handle.db, "needsRebuild")).toBeUndefined();
  });

  it("another library's pass in the same process is neither ended nor waited for", async () => {
    const kit2 = await makeKit("ao-fr833o2-");
    const h2 = new IndexHandle(kit2.lib.root);
    await kit2.reopen({ index: createIndexSink(h2, { root: kit2.lib.root, keyRing: kit2.ring }) });
    try {
      const p2 = await makeProject(kit2, GOV);
      const s2 = await rawSource(p2, kit2, "Other library");
      await withText(p2, s2, "otherlibwordqz", kit2);
      const { p, list } = await setUp(1);
      let n = 0;
      let seen: { signal: boolean; aborted: boolean | undefined; ms: number } | undefined;
      const r = await rebuildIndexIfNeeded(h2, kit2.ring, kit2.lib, {
        force: true,
        rebuild: {
          beforeComplete: async (signal?: AbortSignal) => {
            if (n++ > 0) return;
            const t0 = Date.now();
            await destroy(p, list[0]!);
            seen = { signal: signal !== undefined, aborted: signal?.aborted, ms: Date.now() - t0 };
          },
        },
      });
      expect(n).toBe(1);
      expect(seen?.signal).toBe(true);
      expect(seen?.aborted).toBe(false);
      expect(seen!.ms).toBeLessThan(rebuildModule.REBUILD_DISCARD_WAIT_MS / 2);
      expect(r).not.toHaveProperty("overtaken");
      expect(found("otherlibwordqz", h2)).toEqual([s2.source.id]);
    } finally {
      h2.close();
      await kit2.close();
    }
  });

  it("a pass at its rename when the destruction commits: the swap wins, the re-index and the replaced index's overwrite follow; no file holds the words at the return", async () => {
    const { p, list } = await setUp(1);
    const forms = formsOf(0);
    let committed!: () => void;
    const commit = new Promise<void>((r) => (committed = r));
    rebuildSeams.onOvertaken = () => committed();
    let pending: Promise<void> | undefined;
    let atReturn: string[] | undefined;
    let passes = 0;
    await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, {
      force: true,
      rebuild: {
        beforeComplete: () => void passes++,
        afterClose: async () => {
          if (passes !== 1) return;
          pending = destroy(p, list[0]!).then(() => {
            atReturn = [...leftForms(forms), ...found(forms[0]!)];
          });
          await commit;
        },
      },
    });
    await pending;
    expect(kit.repo.indexErrors).toEqual([]);
    expect(atReturn).toEqual([]);
    expect(leftForms(forms)).toEqual([]);
  });

  it("the wait is bounded: a discard held by a seam; the destruction returns after about the bound, nothing rejects, and the file is overwritten when the seam lets go", async () => {
    const { p, list } = await setUp(1);
    const bound = rebuildModule.REBUILD_DISCARD_WAIT_MS;
    expect(bound).toBe(10_000);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    rebuildSeams.beforeDiscard = () => held;
    // Read descriptors held on the pass's files (FR-833 round 28: a hard link would give each a second name, never written).
    let links: number[] = [];
    let destruction: Promise<string> | undefined;
    let t0 = 0;
    let passes = 0;
    const rebuild = rebuildIndexIfNeeded(handle, kit.ring, kit.lib, {
      force: true,
      rebuild: {
        beforeComplete: async (signal?: AbortSignal) => {
          if (passes++ > 0) return;
          for (const f of passFiles()) {
            const fd = openSync(join(kit.lib.root, f), "r");
            heldFds.push(fd);
            links.push(fd);
          }
          t0 = Date.now();
          destruction = destroy(p, list[0]!).then(() => "returned");
          await Promise.race([destruction, abortedOf(signal)]);
        },
      },
    });
    try {
      while (!destruction) await new Promise((r) => setImmediate(r));
      let timer: ReturnType<typeof setTimeout> | undefined;
      const outcome = await Promise.race([destruction, new Promise<string>((r) => (timer = setTimeout(() => r("still waiting after 3 bounds"), 3 * bound)))]);
      clearTimeout(timer);
      const ms = Date.now() - t0;
      expect(outcome).toBe("returned");
      expect(ms).toBeGreaterThanOrEqual(bound - 50);
      expect(kit.repo.indexErrors).toEqual([]);
      expect(passFiles().length).toBeGreaterThan(0); // still held by the seam
    } finally {
      release();
    }
    const r = await rebuild;
    expect(r).toBeDefined();
    expect(passes).toBe(2);
    expect(passFiles()).toEqual([]);
    expect(links.length).toBeGreaterThan(0);
    for (const [i, l] of links.entries()) expect(readHeld(l).every((b) => b === 0), `held file ${i}`).toBe(true);
    links = [];
  }, 60_000);
});

describe("R880 2 (m3): a rebuild's start leaves the files of passes running in this process alone", () => {
  it("a second rebuild started while a pass runs does not overwrite that pass's file; the first pass completes", async () => {
    const { list } = await setUp(1);
    const h2 = new IndexHandle(kit.lib.root);
    try {
      let second: unknown;
      const r = await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, {
        force: true,
        rebuild: {
          beforeComplete: async () => {
            if (second !== undefined) return;
            second = await rebuildIndexIfNeeded(h2, kit.ring, kit.lib, {
              force: true,
              rebuild: { beforeComplete: () => { throw new Error("the second pass stops here"); } },
            }).catch((e: Error) => e.message);
          },
        },
      }).catch((e: Error) => `rejected: ${e.message}`);
      expect(second).toBe("the second pass stops here");
      expect(r).toMatchObject({ errors: [] }); // the first pass completed: its file was not overwritten under it
      expect(found("harbour")).toContain(list[0]!.source.id);
      expect(passFiles()).toEqual([]);
    } finally {
      h2.close();
    }
  });
});

describe("R880 3 (m1): a symbolic link named with either prefix is removed by a destruction, its target untouched", () => {
  it("links to an outside file, an outside folder, the live index, and a dangling one", async () => {
    const { p, list, live } = await setUp(1);
    const outside = join(kit.tmp, "outside.txt");
    await writeFile(outside, "OUTSIDE");
    const outDir = join(kit.tmp, "outdir");
    await mkdir(outDir);
    await writeFile(join(outDir, "f"), "OUTDIR");
    const r = kit.lib.root;
    const made: string[] = [];
    for (const pre of [`${INDEX_FILE}.corrupt-`, `${INDEX_FILE}.rebuild-`]) {
      await symlink(outside, join(r, `${pre}lout`));
      await symlink(outDir, join(r, `${pre}ldir`));
      await symlink(join(r, INDEX_FILE), join(r, `${pre}llive`));
      await symlink(join(r, "nothing-here"), join(r, `${pre}ldang`));
      made.push(`${pre}lout`, `${pre}ldir`, `${pre}llive`, `${pre}ldang`);
    }
    await destroy(p, list[0]!);
    expect(names().filter((n) => made.includes(n))).toEqual([]);
    expect(await readFile(outside, "utf8")).toBe("OUTSIDE");
    expect(await readFile(join(outDir, "f"), "utf8")).toBe("OUTDIR");
    expect(handle.db.pragma("integrity_check", { simple: true })).toBe("ok");
    expect(found("livewordqz")).toEqual([live.source.id]);
  });
});
