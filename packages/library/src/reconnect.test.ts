import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { createReadStream } from "node:fs";
import { chmod, cp, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { Readable } from "node:stream";
import type { AuditEvent, Provenance, SourceDraft } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { KeyRing } from "./crypto/keys.js";
import type { Deps } from "./deps.js";
import { IndexHandle, getMeta, setMeta } from "./index/db.js";
import { rebuildIndex } from "./index/rebuild.js";
import { LibraryMovedError, WrongLibraryError, createLibrary, openLibrary, type Library } from "./library.js";
import { acquireLock, readLock, releaseLock } from "./lock.js";
import { MOVED_MARKER, MOVE_JOURNAL } from "./move.js";
import { addPendingOldCopy } from "./old-copies.js";
import {
  checkIntegrity,
  defaultSearchRoots,
  findLibrary,
  hydrate,
  isPlaceholder,
  pickSample,
  reconnect,
  relinkMissing,
  relinkSeams,
  watchAvailability,
  type FoundLibrary,
} from "./reconnect.js";
import { listLibraries } from "./registry.js";
import { attentionSeams } from "./repo/attention.js";
import { ReadOnlyLibraryError, projectWarnings, type Repo } from "./repo/index.js";
import { SimulatedCrash, openTestRepo, seams } from "./repo/testing.js";

vi.mock("./fs/atomic.js", async (orig) => {
  const actual = await orig<typeof import("./fs/atomic.js")>();
  return { ...actual, writeFileAtomic: vi.fn(actual.writeFileAtomic) };
});
import * as atomic from "./fs/atomic.js";
const realWrite = (await vi.importActual<typeof import("./fs/atomic.js")>("./fs/atomic.js")).writeFileAtomic;
/** Makes the next `times` lock writes fail as on a write-protected drive. */
function failLockWrites(times: number) {
  let left = times;
  vi.mocked(atomic.writeFileAtomic).mockImplementation(async (p, d, o) => {
    if (String(p).endsWith(".lock") && left > 0) {
      left--;
      throw Object.assign(new Error("EROFS"), { code: "EROFS" });
    }
    return realWrite(p, d, o);
  });
}

const FAST = 2 ** 10;
const NOW = "2026-11-09T14:30:00.000Z";
const OPEN_GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
`;
const IDENT_PLAIN_GOV = `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
encryption:
  atRest: optional
captureMethods: [manual_upload, downloader]
`;
const HIPAA_GOV = `profiles: [hipaa]
`;
const PASS = "correct horse battery";

let tmp: string;
let now: Date;
let ring: KeyRing;
let open: Library[];
let timers: Array<{ fn: () => unknown; ms: number; cleared: boolean }>;
let lostCalls: unknown[];

function mkDeps(over: Partial<Deps> = {}): Deps {
  return {
    clock: () => now,
    deviceId: "dev-A",
    hostname: "host-A",
    pid: 100,
    isPidAlive: () => true,
    appConfigDir: join(tmp, "config"),
    settleMs: 0,
    setInterval: () => ({}),
    clearInterval: () => {},
    ...over,
  };
}
const depsB = () => mkDeps({ deviceId: "dev-B", hostname: "host-B", pid: 200 });

function draft(title: string): SourceDraft {
  return {
    projectIds: [],
    type: "article-journal",
    title: { variants: [{ lang: "en", kind: "original", value: title }] },
    creators: [{ family: "Smith", given: "Jane", role: "author" }],
    issued: "2025",
    identifiers: {},
    caseAttributes: {},
    availability: { status: "available" },
    collectionIds: [],
    tagIds: [],
    participantIds: [],
  };
}
function provenance(over: Partial<Provenance> = {}): Provenance {
  return {
    captureMethod: "manual_upload",
    capturedAt: NOW,
    tool: { name: "ao", version: "0.0.0" },
    fileHashes: {},
    legal: { status: "public" },
    identifiable: false,
    ...over,
  };
}
const sha = async (p: string) => createHash("sha256").update(await readFile(p)).digest("hex");

async function input(name: string, content: string): Promise<string> {
  const p = join(tmp, "inputs", name);
  await mkdir(join(tmp, "inputs"), { recursive: true });
  await writeFile(p, content);
  return p;
}

async function auditOf(root: string, folder: string): Promise<AuditEvent[]> {
  const dir = join(root, folder, "audit");
  const out: AuditEvent[] = [];
  for (const f of (await readdir(dir)).sort()) {
    for (const line of (await readFile(join(dir, f), "utf8")).split("\n")) if (line.trim()) out.push(JSON.parse(line) as AuditEvent);
  }
  return out;
}

async function collect(it: AsyncIterable<FoundLibrary>): Promise<FoundLibrary[]> {
  const out: FoundLibrary[] = [];
  for await (const x of it) out.push(x);
  return out;
}

interface Fx {
  lib: Library;
  repo: Repo;
  pid: string;
  folder: string;
  /** Library-relative asset paths of project P's three sources, in creation order. */
  assets: Array<{ id: string; path: string; sourceId: string }>;
}

/** A library at `<tmp>/Libs/Research` with project P (open governance) holding three sources. */
async function fixture(deps = mkDeps()): Promise<Fx> {
  const lib = await createLibrary(join(tmp, "Libs", "Research"), "Research", deps, { onLockLost: (h) => lostCalls.push(h) });
  open.push(lib);
  const repo = await openTestRepo(lib, ring, { clock: () => now, tz: "UTC", actor: "tester", scryptN: FAST });
  const p = (await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } })).project;
  const assets: Fx["assets"] = [];
  for (const t of ["One", "Two", "Three"]) {
    const sf = await repo.createSource(p.id, draft(t), [{ path: await input(`${t}.pdf`, `%PDF-1.7 ${t} body\n`), role: "original", handling: "copy" }], {
      provenance: provenance(),
    });
    assets.push({ id: sf.assets[0]!.id, path: sf.assets[0]!.path, sourceId: sf.source.id });
  }
  return { lib, repo, pid: p.id, folder: p.folder, assets };
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-reconnect-"));
  now = new Date(NOW);
  ring = new KeyRing();
  open = [];
  timers = [];
  lostCalls = [];
});
afterEach(async () => {
  vi.useRealTimers();
  vi.mocked(atomic.writeFileAtomic).mockImplementation(realWrite);
  relinkSeams.beforeCopy = undefined;
  relinkSeams.beforeLinkedUpdate = undefined;
  relinkSeams.noHardLinks = undefined;
  relinkSeams.failChmod = undefined;
  relinkSeams.crashBeforeAudit = undefined;
  attentionSeams.failRestrict = undefined;
  seams.failAuditAppendFor = undefined;
  for (const l of open) await l.close();
  ring.clear();
  await rm(tmp, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------------
describe("findLibrary", () => {
  it("finds a library renamed and moved on disk under a search root", async () => {
    const { lib } = await fixture();
    await lib.close();
    await mkdir(join(tmp, "Search", "Drive", "Old stuff"), { recursive: true });
    await rename(lib.root, join(tmp, "Search", "Drive", "Old stuff", "Renamed Library"));
    const found = await collect(findLibrary(lib.id, [join(tmp, "Search")], { maxDepth: 4 }));
    expect(found).toEqual([{ path: join(tmp, "Search", "Drive", "Old stuff", "Renamed Library") }]);
  });

  it("yields live copies before moved-away old copies (flagged, with the marker's hint)", async () => {
    const { lib } = await fixture();
    await lib.close();
    const s = join(tmp, "S");
    // The old copy sorts first, so a depth-first walk meets it first.
    await cp(lib.root, join(s, "A-old"), { recursive: true });
    await writeFile(join(s, "A-old", MOVED_MARKER), JSON.stringify({ libraryId: lib.id, movedAt: NOW, toHint: "host-A:B-new" }));
    await cp(lib.root, join(s, "B-new"), { recursive: true });
    const other = await createLibrary(join(s, "C-other"), "Other", mkDeps());
    await other.close();
    const found = await collect(findLibrary(lib.id, [s], { maxDepth: 4 }));
    expect(found).toEqual([{ path: join(s, "B-new") }, { path: join(s, "A-old"), moved: true, movedToHint: "host-A:B-new" }]);
  });

  it("skips .tmp, node_modules, hidden folders and symbolic links, and stops at maxDepth", async () => {
    const { lib } = await fixture();
    await lib.close();
    const s = join(tmp, "S");
    const copyTo = (rel: string) => cp(lib.root, join(s, rel), { recursive: true });
    await copyTo("x/.tmp/L1");
    await copyTo("x/node_modules/L2");
    await copyTo("x/.hidden/L3");
    await copyTo("1/2/3/4/L4"); // depth 5: too deep
    await copyTo("1/2/3/L5"); // depth 4: found
    await cp(lib.root, join(tmp, "Outside", "L6"), { recursive: true });
    await symlink(join(tmp, "Outside"), join(s, "link"));
    const found = await collect(findLibrary(lib.id, [s], { maxDepth: 4 }));
    expect(found.map((f) => f.path)).toEqual([join(s, "1/2/3/L5")]);
    // A hidden folder given as a root is checked itself.
    expect((await collect(findLibrary(lib.id, [join(s, "x/.hidden/L3")], { maxDepth: 4 }))).map((f) => f.path)).toEqual([join(s, "x/.hidden/L3")]);
    // A root reached twice (overlapping roots) is reported once.
    expect(await collect(findLibrary(lib.id, [s, join(s, "1/2/3/L5"), s], { maxDepth: 4 }))).toHaveLength(1);
    // A root that is itself a link was named explicitly and is followed.
    expect((await collect(findLibrary(lib.id, [join(s, "link")], { maxDepth: 4 }))).map((f) => f.path)).toEqual([join(s, "link", "L6")]);
  });

  it("honours an abort signal", async () => {
    const { lib } = await fixture();
    const ac = new AbortController();
    ac.abort();
    await expect(collect(findLibrary(lib.id, [tmp], { maxDepth: 4, signal: ac.signal }))).rejects.toThrow(/abort/i);
  });
});

describe("defaultSearchRoots", () => {
  it("lists mounted volumes, cloud folders and home: deduplicated, existing only", async () => {
    const home = join(tmp, "home");
    const mk = (rel: string) => mkdir(join(home, rel), { recursive: true });
    await mk("Library/CloudStorage/Dropbox-Personal");
    await mk("Library/CloudStorage/OneDrive-Contoso");
    await mk("Library/Mobile Documents/com~apple~CloudDocs");
    await mk("OneDrive - Uni");
    await mk("Google Drive");
    await mkdir(join(tmp, "Volumes", "USB"), { recursive: true });
    await mkdir(join(tmp, "Volumes", "NAS"), { recursive: true });
    const roots = await defaultSearchRoots({
      homeDir: home,
      platform: "darwin",
      mounts: [
        { path: "/", removable: false, network: false },
        { path: join(tmp, "Volumes", "USB"), removable: true, network: false },
        { path: join(tmp, "Volumes", "NAS"), removable: false, network: true },
        { path: join(tmp, "Volumes", "Gone"), removable: true, network: false },
        { path: join(tmp, "Volumes", "USB"), removable: true, network: false },
      ],
      vars: { OneDrive: join(home, "OneDrive - Uni") },
    });
    expect(roots).toEqual([
      join(tmp, "Volumes", "USB"),
      join(tmp, "Volumes", "NAS"),
      join(home, "Library/CloudStorage/Dropbox-Personal"),
      join(home, "Library/CloudStorage/OneDrive-Contoso"),
      join(home, "Library/Mobile Documents/com~apple~CloudDocs"),
      join(home, "Google Drive"),
      join(home, "OneDrive - Uni"),
      home,
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
describe("reconnect", () => {
  it("refuses a different library (WrongLibraryError) without touching it", async () => {
    const { lib } = await fixture();
    await lib.close();
    const other = await createLibrary(join(tmp, "Other"), "Other", mkDeps());
    await other.close();
    const err = await reconnect(other.root, lib.id, mkDeps()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WrongLibraryError);
    expect(err).toMatchObject({ expectedId: lib.id, foundId: other.id });
    expect(await readLock(other.root)).toBeNull();
  });

  it("rebuilds a deleted library.sqlite, records the location and audits library.reconnect", async () => {
    const { lib, folder } = await fixture();
    await new IndexHandle(lib.root).close();
    await lib.close();
    const moved = join(tmp, "Elsewhere", "Research (renamed)");
    await mkdir(join(tmp, "Elsewhere"));
    await rename(lib.root, moved);
    await unlink(join(moved, "library.sqlite"));

    const r = await reconnect(moved, lib.id, mkDeps(), { keyRing: ring });
    open.push(r.library);
    expect(r.rebuilt).toBe(true);
    expect(r.library.mode).toBe("read-write");
    expect(r.integrity).toMatchObject({ checked: 3, missing: [], mismatched: [], placeholders: [], presenceOnly: 0 });
    expect((await stat(join(moved, "library.sqlite"))).isFile()).toBe(true);
    const reg = (await listLibraries(mkDeps())).find((e) => e.libraryId === lib.id)!;
    expect(reg.lastKnownPaths[0]).toBe(moved);
    const ev = (await auditOf(moved, folder)).filter((e) => e.action === "library.reconnect");
    expect(ev).toHaveLength(1);
    expect(ev[0]!.details).toMatchObject({ hint: "host-A:Research (renamed)", rebuilt: true, integrity: { checked: 3, missing: 0 } });
    expect(JSON.stringify(ev[0]!.details)).not.toContain(tmp);
  });

  it("R161 (a): an index marked by a migration as needing a rebuild is rebuilt, which clears the mark", async () => {
    const { lib } = await fixture();
    const h = new IndexHandle(lib.root);
    await rebuildIndex(h, ring, lib);
    setMeta(h.db, "needsRebuild", "annotations"); // as migration 0002 leaves an older index
    h.close();
    await lib.close();
    const r = await reconnect(lib.root, lib.id, mkDeps(), { keyRing: ring });
    open.push(r.library);
    expect(r.rebuilt).toBe(true);
    const after = new IndexHandle(lib.root);
    try {
      expect(getMeta(after.db, "needsRebuild")).toBeUndefined();
    } finally {
      after.close();
    }
  });

  it("accepts the path of library.json itself and skips the rebuild when the index is current", async () => {
    const { lib } = await fixture();
    const h = new IndexHandle(lib.root);
    await rebuildIndex(h, ring, lib);
    h.close();
    await lib.close();
    const r = await reconnect(join(lib.root, "library.json"), lib.id, mkDeps(), { keyRing: ring });
    open.push(r.library);
    expect(r.library.root).toBe(lib.root);
    expect(r.rebuilt).toBe(false);
    expect(r.rebuildSkipped).toBeUndefined();
  });

  it("reports rebuilt:false with a reason when the library opens read-only (locked by another device)", async () => {
    const { lib, folder } = await fixture();
    await lib.close();
    await rm(join(lib.root, "library.sqlite"), { force: true });
    await acquireLock(lib.root, depsB());
    const before = (await auditOf(lib.root, folder)).length;
    const r = await reconnect(lib.root, lib.id, mkDeps(), { keyRing: ring });
    expect(r.library.readOnlyReason).toBe("locked-by-other-device");
    expect(r.rebuilt).toBe(false);
    expect(r.rebuildSkipped).toMatch(/read-only/);
    expect(r.integrity.checked).toBe(3);
    expect((await auditOf(lib.root, folder)).length).toBe(before);
    expect(r.warnings.join(" ")).toMatch(/audit/);
  });

  it("refuses a moved-away old copy with LibraryMovedError carrying where it went", async () => {
    const { lib } = await fixture();
    await lib.close();
    await writeFile(join(lib.root, MOVED_MARKER), JSON.stringify({ libraryId: lib.id, movedAt: NOW, toHint: "host-A:New" }));
    let err = await reconnect(lib.root, lib.id, mkDeps()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LibraryMovedError);
    expect(err).toMatchObject({ toHint: "host-A:New", movedTo: undefined });
    await addPendingOldCopy(
      mkDeps(),
      { oldRoot: lib.root, newRoot: join(tmp, "New"), libraryId: lib.id, split: false, movedFolders: [], movedProjectIds: [], moveId: "m1" },
      { files: {}, dirs: [] },
    );
    err = await reconnect(lib.root, lib.id, mkDeps()).catch((e: unknown) => e);
    expect(err).toMatchObject({ movedTo: { newRoot: join(tmp, "New"), unfinished: true } });
    expect(await readLock(lib.root)).toBeNull();
  });

  it("surfaces an unfinished move (journal) as move-incomplete with the completeMove path", async () => {
    const { lib } = await fixture();
    await lib.close();
    await writeFile(join(lib.root, MOVE_JOURNAL), JSON.stringify({ phase: "switching" }));
    const r = await reconnect(lib.root, lib.id, mkDeps(), { keyRing: ring });
    expect(r.library.readOnlyReason).toBe("move-incomplete");
    expect(r.moveIncomplete).toEqual({ completeWith: "completeMove", destRoot: lib.root });
    expect(r.rebuilt).toBe(false);
  });

  it("R599 M-3: an unfinished move out of this folder is found by the folder's real path: reconnected through a symbolic link, it is reported", async () => {
    const { lib } = await fixture();
    await lib.close();
    await addPendingOldCopy(
      mkDeps(),
      { oldRoot: lib.root, newRoot: join(tmp, "New"), libraryId: lib.id, split: false, movedFolders: [], movedProjectIds: [], moveId: "m1" },
      { files: {}, dirs: [] },
    );
    await symlink(lib.root, join(tmp, "LibLink"));
    const r = await reconnect(join(tmp, "LibLink"), lib.id, mkDeps(), { keyRing: ring });
    expect(r.moveIncomplete).toEqual({ completeWith: "completeMove", destRoot: join(tmp, "New") });
    await r.library.close();
  });

  it("opens a newer-format library read-only and skips the integrity check", async () => {
    const { lib } = await fixture();
    await lib.close();
    const meta = JSON.parse(await readFile(join(lib.root, "library.json"), "utf8"));
    await writeFile(join(lib.root, "library.json"), JSON.stringify({ ...meta, formatVersion: 99 }));
    const r = await reconnect(lib.root, lib.id, mkDeps());
    expect(r.library.readOnlyReason).toBe("newer-format");
    expect(r.integrity).toMatchObject({ checked: 0, skipped: "newer-format" });
    expect(r.rebuilt).toBe(false);
  });

  it("reports a removed asset as missing", async () => {
    const { lib, assets } = await fixture();
    await lib.close();
    await unlink(join(lib.root, assets[1]!.path));
    const r = await reconnect(lib.root, lib.id, mkDeps(), { keyRing: ring, sample: "full" });
    open.push(r.library);
    expect(r.integrity.missing).toEqual([{ assetId: assets[1]!.id, path: assets[1]!.path }]);
  });
});

// ---------------------------------------------------------------------------------------------
describe("checkIntegrity", () => {
  it("checks presence and size of every asset, hashes a deterministic sample seeded by the library id", async () => {
    const { lib, repo, pid } = await fixture();
    for (let i = 0; i < 17; i++) {
      await repo.createSource(pid, draft(`Extra ${i}`), [{ path: await input(`e${i}.pdf`, `extra ${i}`), role: "original", handling: "copy" }], {
        provenance: provenance(),
      });
    }
    const a = await checkIntegrity(lib, 0.05);
    const b = await checkIntegrity(lib, 0.05);
    expect(a.checked).toBe(20);
    expect(a.hashed).toBe(1);
    expect(a.hashedAssetIds).toEqual(b.hashedAssetIds);
    const full = await checkIntegrity(lib, "full");
    expect(full.hashed).toBe(20);

    const ids = Array.from({ length: 40 }, (_, i) => `asset-${i}`);
    expect(pickSample(ids, "lib-1", 0.25)).toEqual(pickSample([...ids].reverse(), "lib-1", 0.25));
    expect(pickSample(ids, "lib-1", 0.25)).toHaveLength(10);
    expect(pickSample(ids, "lib-1", 0.25)).not.toEqual(pickSample(ids, "lib-2", 0.25));
  });

  it("R641 D3: says how far it is — `onProgress(checked, total)` before the first file, after each, and ends at the total; a stopped check ends at its signal", async () => {
    const { lib } = await fixture();
    const seen: Array<[number, number]> = [];
    const r = await checkIntegrity(lib, "full", { onProgress: (n, m) => seen.push([n, m]) });
    const total = r.checked;
    expect(total).toBeGreaterThan(0);
    expect(seen[0]).toEqual([0, total]);
    expect(seen.at(-1)).toEqual([total, total]);
    expect(seen.map(([n]) => n)).toEqual(Array.from({ length: total + 1 }, (_, i) => i));
    const ac = new AbortController();
    const stopped = checkIntegrity(lib, "full", { signal: ac.signal, onProgress: (n) => n === 1 && ac.abort() });
    await expect(stopped).rejects.toMatchObject({ name: "AbortError" });
  });

  it("review M2: a stop while a large file is being hashed abandons that file: the check ends at once, the file's read is closed, nothing is reported", async () => {
    const { lib } = await fixture();
    const ac = new AbortController();
    const reads: Readable[] = [];
    // The first file hashed is "large": one chunk comes, then the rest never does until the read is closed.
    const openRead = (p: string) => {
      if (reads.length) return createReadStream(p);
      const r = new Readable({ read() {} });
      r.push(Buffer.alloc(64 * 1024));
      reads.push(r);
      queueMicrotask(() => ac.abort());
      return r;
    };
    await expect(checkIntegrity(lib, "full", { openRead, signal: ac.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(reads).toHaveLength(1);
    expect(reads[0]!.destroyed).toBe(true);
  });

  it("review M2: a stop that comes while the confirming turn is waited for: the turn does nothing (no file looked at again) and the check ends stopped", async () => {
    const { lib, assets } = await fixture();
    await unlink(join(lib.root, assets[0]!.path));
    const ac = new AbortController();
    let lookedAfterStop = 0;
    const statFn = async (p: string) => {
      if (ac.signal.aborted) lookedAfterStop++;
      return stat(p);
    };
    // The stop comes after the turn was asked for and before it runs.
    const confirm = async <T,>(fn: () => Promise<T>) => {
      ac.abort();
      return fn();
    };
    await expect(checkIntegrity(lib, "full", { stat: statFn, confirm, signal: ac.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(lookedAfterStop).toBe(0);
  });

  it("finds same-size content changes when hashing, and size changes always", async () => {
    const { lib, assets } = await fixture();
    const p0 = join(lib.root, assets[0]!.path);
    const orig = await readFile(p0, "utf8");
    await writeFile(p0, orig.replace("One", "Uno"));
    await writeFile(join(lib.root, assets[2]!.path), "short");
    const r = await checkIntegrity(lib, "full");
    expect(r.mismatched.map((m) => m.assetId).sort()).toEqual([assets[0]!.id, assets[2]!.id].sort());
    const sampled = await checkIntegrity(lib, 0);
    expect(sampled.mismatched.map((m) => m.assetId)).toEqual([assets[2]!.id]);
  });

  it("reports placeholders without reading them (stubbed stat), not as missing", async () => {
    const { lib, assets } = await fixture();
    const ph = join(lib.root, assets[1]!.path);
    const realStat = (await import("node:fs/promises")).lstat;
    const statFn = vi.fn(async (p: string) => {
      const s = await realStat(p);
      if (p === ph) return Object.assign(Object.create(Object.getPrototypeOf(s) as object) as Stats, s, { blocks: 0 });
      return s;
    });
    const openRead = vi.fn((p: string) => createReadStream(p));
    const r = await checkIntegrity(lib, "full", { stat: statFn, openRead });
    expect(r.placeholders).toEqual([{ assetId: assets[1]!.id, path: assets[1]!.path }]);
    expect(r.missing).toEqual([]);
    expect(r.hashed).toBe(2);
    expect(openRead).toHaveBeenCalledTimes(2);
    expect(openRead.mock.calls.map((c) => c[0])).not.toContain(ph);
  });

  it("checks a locked encrypted project from manifest.json for presence only", async () => {
    const { lib, repo } = await fixture();
    const b = (await repo.createProject({ name: "B", governanceYaml: HIPAA_GOV, encryption: { enabled: true, passphrase: PASS } })).project;
    const sf = await repo.createSource(b.id, draft("Secret"), [{ path: await input("s.pdf", "secret body"), role: "original", handling: "copy" }], {
      provenance: provenance(),
    });
    const sf2 = await repo.createSource(b.id, draft("Secret2"), [{ path: await input("s2.pdf", "secret body 2"), role: "original", handling: "copy" }], {
      provenance: provenance(),
    });
    // Unlocked: decrypted and hashed like any other asset.
    const unlocked = await checkIntegrity(lib, "full", { keyRing: ring });
    expect(unlocked).toMatchObject({ checked: 5, hashed: 5, presenceOnly: 0, mismatched: [] });

    repo.lockProject(b.id);
    await unlink(join(lib.root, sf2.assets[0]!.path));
    const openRead = vi.fn((p: string) => createReadStream(p));
    const locked = await checkIntegrity(lib, "full", { keyRing: ring, openRead });
    expect(locked.presenceOnly).toBe(1);
    expect(locked.checked).toBe(5);
    expect(locked.hashed).toBe(3);
    expect(locked.missing).toEqual([{ assetId: null, path: sf2.assets[0]!.path }]);
    expect(openRead.mock.calls.map((c) => c[0])).not.toContain(join(lib.root, sf.assets[0]!.path));
  });
});

// ---------------------------------------------------------------------------------------------
describe("relinkMissing", () => {
  it("restores a removed asset from a renamed copy with the same hash", async () => {
    const { lib, repo, assets } = await fixture();
    const target = join(lib.root, assets[1]!.path);
    const content = await readFile(target);
    await unlink(target);
    const found = join(tmp, "Found", "deep", "renamed-copy.bin");
    await mkdir(join(tmp, "Found", "deep"), { recursive: true });
    await writeFile(found, content);
    await writeFile(join(tmp, "Found", "decoy.pdf"), "x".repeat(content.length)); // same size, other content

    const r = await relinkMissing(lib, join(tmp, "Found"), repo, { keyRing: ring });
    expect(r).toMatchObject({ relinked: 1, stillMissing: 0, relinkedPaths: [assets[1]!.path], skipped: [], placeholderCandidates: [] });
    expect((await readFile(target)).equals(content)).toBe(true);
    expect((await checkIntegrity(lib, "full")).missing).toEqual([]);
  });

  it("requires the repo open on this library", async () => {
    const { lib } = await fixture();
    const other = await createLibrary(join(tmp, "Other"), "Other", mkDeps());
    open.push(other);
    const otherRepo = await openTestRepo(other, ring, { clock: () => now, tz: "UTC", scryptN: FAST });
    await expect(relinkMissing(lib, tmp, otherRepo)).rejects.toThrow(/not open on this library/);
  });

  it("uses one candidate for at most one missing asset per run", async () => {
    const { lib, repo, pid } = await fixture();
    const dup = await input("dup.pdf", "duplicate body");
    const s1 = await repo.createSource(pid, draft("Dup one"), [{ path: dup, role: "original", handling: "copy" }], { provenance: provenance() });
    const s2 = await repo.createSource(pid, draft("Dup two"), [{ path: dup, role: "original", handling: "copy" }], { provenance: provenance() });
    await unlink(join(lib.root, s1.assets[0]!.path));
    await unlink(join(lib.root, s2.assets[0]!.path));
    await mkdir(join(tmp, "Found"));
    await cp(dup, join(tmp, "Found", "only-copy.pdf"));
    const r = await relinkMissing(lib, join(tmp, "Found"), repo, { keyRing: ring });
    expect(r).toMatchObject({ relinked: 1, stillMissing: 1 });
  });

  it("never relinks a same-name, same-size file with other content, and never overwrites an existing file", async () => {
    const { lib, repo, assets } = await fixture();
    const missing = join(lib.root, assets[0]!.path);
    const size = (await stat(missing)).size;
    await unlink(missing);
    const present = join(lib.root, assets[2]!.path);
    await writeFile(present, "changed"); // present, mismatched: not missing, not touched
    await mkdir(join(tmp, "Found"));
    await writeFile(join(tmp, "Found", basename(assets[0]!.path)), "y".repeat(size));
    await cp(join(tmp, "inputs", "Three.pdf"), join(tmp, "Found", "three.pdf"));

    const r = await relinkMissing(lib, join(tmp, "Found"), repo, { keyRing: ring });
    expect(r).toMatchObject({ relinked: 0, stillMissing: 1 });
    await expect(stat(missing)).rejects.toThrow();
    expect(await readFile(present, "utf8")).toBe("changed");
    expect((await readdir(join(missing, ".."))).filter((n) => n.includes(".tmp-"))).toEqual([]);
  });

  it("verifies the copy (a candidate changed after matching is not relinked) and never replaces a file that appeared meanwhile", async () => {
    const { lib, repo, assets } = await fixture();
    const target = join(lib.root, assets[0]!.path);
    const content = await readFile(target);
    await unlink(target);
    await mkdir(join(tmp, "Found"));
    const cand = join(tmp, "Found", "copy.pdf");
    await writeFile(cand, content);

    relinkSeams.beforeCopy = async (src) => writeFile(src, Buffer.alloc(content.length, 0x41)); // same size, other bytes
    const r1 = await relinkMissing(lib, join(tmp, "Found"), repo, { keyRing: ring });
    expect(r1).toMatchObject({ relinked: 0, stillMissing: 1, skipped: [{ path: assets[0]!.path, reason: "verify-failed" }] });
    await expect(stat(target)).rejects.toThrow();

    // A file that appears at the target after the check is never replaced, with or without hard links.
    await writeFile(cand, content);
    for (const noHardLinks of [false, true]) {
      relinkSeams.noHardLinks = noHardLinks;
      await rm(target, { force: true });
      relinkSeams.beforeCopy = async (_src, t) => writeFile(t, "written by someone else");
      const r2 = await relinkMissing(lib, join(tmp, "Found"), repo, { keyRing: ring });
      expect(r2).toMatchObject({ relinked: 0, stillMissing: 1, skipped: [{ path: assets[0]!.path, reason: "target-exists" }] });
      expect(await readFile(target, "utf8")).toBe("written by someone else");
    }
    expect((await readdir(join(target, ".."))).filter((n) => n.includes(".tmp-"))).toEqual([]);
  });

  it("restores without hard links (exclusive copy) with the expected mode", async () => {
    const { lib, repo } = await fixture();
    const p = (await repo.createProject({ name: "I", governanceYaml: IDENT_PLAIN_GOV, encryption: { enabled: false } })).project;
    const src = await input("ident.pdf", "identifiable body");
    const sf = await repo.createSource(p.id, draft("Ident"), [{ path: src, role: "original", handling: "copy" }], {
      provenance: provenance({ identifiable: true, legal: { status: "consented", basis: "consent" } }),
    });
    const target = join(lib.root, sf.assets[0]!.path);
    await unlink(target);
    await mkdir(join(tmp, "Found"));
    await cp(src, join(tmp, "Found", "x.pdf"));
    await chmod(join(tmp, "Found", "x.pdf"), 0o644);
    relinkSeams.noHardLinks = true;
    expect((await relinkMissing(lib, join(tmp, "Found"), repo, { keyRing: ring })).relinked).toBe(1);
    expect((await stat(target)).mode & 0o777).toBe(0o600);
    expect(await sha(target)).toBe(sf.assets[0]!.sha256);
  });

  it("restores 0600 for an identifiable source's file", async () => {
    const { lib, repo } = await fixture();
    const p = (await repo.createProject({ name: "I", governanceYaml: IDENT_PLAIN_GOV, encryption: { enabled: false } })).project;
    const src = await input("ident.pdf", "identifiable body");
    const sf = await repo.createSource(p.id, draft("Ident"), [{ path: src, role: "original", handling: "copy" }], {
      provenance: provenance({ identifiable: true, legal: { status: "consented", basis: "consent" } }),
    });
    const target = join(lib.root, sf.assets[0]!.path);
    await unlink(target);
    await mkdir(join(tmp, "Found"));
    await cp(src, join(tmp, "Found", "x.pdf"));
    await chmod(join(tmp, "Found", "x.pdf"), 0o644);
    expect((await relinkMissing(lib, join(tmp, "Found"), repo, { keyRing: ring })).relinked).toBe(1);
    expect((await stat(target)).mode & 0o777).toBe(0o600);
  });

  it("never reads placeholder candidates: reports them (and the missing file they might be) instead", async () => {
    const { lib, repo, assets } = await fixture();
    const target = join(lib.root, assets[1]!.path);
    const content = await readFile(target);
    await unlink(target);
    await mkdir(join(tmp, "Cloud", "sub"), { recursive: true });
    const ph = join(tmp, "Cloud", "sub", "online-only.pdf");
    await writeFile(ph, content);
    const realLstat = (await import("node:fs/promises")).lstat;
    const statFn = vi.fn(async (p: string) => {
      const s = await realLstat(p);
      return p === ph ? (Object.assign(Object.create(Object.getPrototypeOf(s) as object) as Stats, s, { blocks: 0 }) as Stats) : s;
    });
    const openRead = vi.fn((p: string) => createReadStream(p));
    const r = await relinkMissing(lib, join(tmp, "Cloud"), repo, { keyRing: ring, stat: statFn, openRead });
    expect(r).toMatchObject({ relinked: 0, stillMissing: 1, placeholderCandidates: ["sub/online-only.pdf"] });
    expect(r.skipped).toEqual([{ path: assets[1]!.path, reason: "placeholder" }]);
    expect(openRead.mock.calls.map((c) => c[0])).not.toContain(ph);
    await expect(stat(target)).rejects.toThrow();
  });

  it("updates a linked asset's stored paths through the repo (audited) instead of copying, only to linkable places", async () => {
    const { lib, repo, pid, folder, assets } = await fixture();
    await mkdir(join(lib.root, "Exports", "linked"), { recursive: true });
    const linkedFile = join(lib.root, "Exports", "linked", "scan.pdf");
    await writeFile(linkedFile, "linked body");
    const sf = await repo.createSource(pid, draft("Linked"), [{ path: linkedFile, role: "original", handling: "link" }], { provenance: provenance() });
    expect(sf.assets[0]!.linked).toBeDefined();
    await mkdir(join(lib.root, "Exports", "moved"));
    await rename(linkedFile, join(lib.root, "Exports", "moved", "scan renamed.pdf"));
    // A copy outside the library cannot be linked (linked files live inside the library).
    await mkdir(join(tmp, "Outside"));
    await writeFile(join(tmp, "Outside", "scan.pdf"), "linked body");
    const outside = await relinkMissing(lib, join(tmp, "Outside"), repo, { keyRing: ring });
    expect(outside).toMatchObject({ relinked: 0, stillMissing: 1 });
    expect(outside.skipped).toEqual([{ path: "Exports/linked/scan.pdf", reason: "outside-library" }]);
    // Nor to .tmp/, hidden folders, or another source's own files.
    const sourceDir = join(lib.root, assets[0]!.path, "..");
    for (const d of [join(lib.root, ".tmp", "x"), join(lib.root, "Exports", ".hidden"), sourceDir]) {
      await mkdir(d, { recursive: true });
      await writeFile(join(d, "scan copy.pdf"), "linked body");
      const r = await relinkMissing(lib, d, repo, { keyRing: ring });
      expect(r.skipped, d).toEqual([{ path: "Exports/linked/scan.pdf", reason: "not-linkable" }]);
      await unlink(join(d, "scan copy.pdf"));
    }

    const r = await relinkMissing(lib, join(lib.root, "Exports", "moved"), repo, { keyRing: ring });
    expect(r).toMatchObject({ relinked: 1, stillMissing: 0, relinkedPaths: ["Exports/moved/scan renamed.pdf"] });
    const after = await repo.getSource(pid, sf.source.id);
    expect(after.assets[0]!.path).toBe("Exports/moved/scan renamed.pdf");
    expect(after.assets[0]!.linked!.libraryRelativePath).toBe("Exports/moved/scan renamed.pdf");
    await expect(stat(linkedFile)).rejects.toThrow(); // nothing copied back
    const ev = (await auditOf(lib.root, folder)).filter((e) => e.details?.op === "asset.relink");
    expect(ev).toHaveLength(1);
  });

  it("re-checks a linked file's content inside the mutation", async () => {
    const { lib, repo, pid, folder } = await fixture();
    await mkdir(join(lib.root, "Exports", "linked"), { recursive: true });
    const linkedFile = join(lib.root, "Exports", "linked", "scan.pdf");
    await writeFile(linkedFile, "linked body");
    const sf = await repo.createSource(pid, draft("Linked"), [{ path: linkedFile, role: "original", handling: "link" }], { provenance: provenance() });
    await mkdir(join(lib.root, "Exports", "moved"));
    const moved = join(lib.root, "Exports", "moved", "scan.pdf");
    await rename(linkedFile, moved);
    const before = (await auditOf(lib.root, folder)).length;
    relinkSeams.beforeLinkedUpdate = async (abs) => writeFile(abs, "LINKED BODY"); // same size, other content
    const r = await relinkMissing(lib, join(lib.root, "Exports", "moved"), repo, { keyRing: ring });
    expect(r).toMatchObject({ relinked: 0, stillMissing: 1, skipped: [{ path: "Exports/linked/scan.pdf", reason: "verify-failed" }] });
    expect((await repo.getSource(pid, sf.source.id)).assets[0]!.path).toBe("Exports/linked/scan.pdf");
    expect((await auditOf(lib.root, folder)).filter((e) => e.details?.op === "asset.relink" && e.decision?.result === "allow")).toHaveLength(0);
    expect((await auditOf(lib.root, folder)).length).toBeGreaterThanOrEqual(before);
  });

  it("relinks encrypted files verified by decrypting when unlocked; a locked project's files are reported, not relinked", async () => {
    const { lib, repo } = await fixture();
    const b = (await repo.createProject({ name: "B", governanceYaml: HIPAA_GOV, encryption: { enabled: true, passphrase: PASS } })).project;
    const sf = await repo.createSource(b.id, draft("Secret"), [{ path: await input("s.pdf", "secret body"), role: "original", handling: "copy" }], {
      provenance: provenance(),
    });
    const target = join(lib.root, sf.assets[0]!.path);
    const enc = await readFile(target);
    await unlink(target);
    await mkdir(join(tmp, "Found"));
    await writeFile(join(tmp, "Found", "renamed.enc"), enc);
    const unlocked = await relinkMissing(lib, join(tmp, "Found"), repo, { keyRing: ring });
    expect(unlocked).toMatchObject({ relinked: 1, relinkedPaths: [sf.assets[0]!.path] });
    expect((await readFile(target)).equals(enc)).toBe(true);
    expect((await stat(target)).mode & 0o777).toBe(0o600);

    repo.lockProject(b.id);
    await unlink(target);
    await writeFile(join(tmp, "Found", basename(target)), enc);
    const locked = await relinkMissing(lib, join(tmp, "Found"), repo, { keyRing: ring });
    expect(locked).toMatchObject({ relinked: 0, stillMissing: 1, skipped: [{ path: sf.assets[0]!.path, reason: "project-locked" }] });
    await expect(stat(target)).rejects.toThrow();
  });

  it("refuses a read-only library", async () => {
    const { lib } = await fixture();
    await lib.close();
    await acquireLock(lib.root, depsB());
    const ro = await openLibrary(lib.root, mkDeps());
    const roRepo = await openTestRepo(ro, ring, { clock: () => now, tz: "UTC" });
    await expect(relinkMissing(ro, tmp, roRepo)).rejects.toBeInstanceOf(ReadOnlyLibraryError);
  });
});

// ---------------------------------------------------------------------------------------------
describe("R503 f (FR-727): the Missing files list counts every missing kind of linked file, by the shared rule", () => {
  /** A source of P whose only original is linked in place at `Exports/linked/scan.pdf` (inside the library). */
  async function linkedFixture() {
    const fx = await fixture();
    await mkdir(join(fx.lib.root, "Exports", "linked"), { recursive: true });
    const linkedFile = join(fx.lib.root, "Exports", "linked", "scan.pdf");
    await writeFile(linkedFile, "linked body");
    const sf = await fx.repo.createSource(fx.pid, draft("Linked"), [{ path: linkedFile, role: "original", handling: "link" }], { provenance: provenance() });
    const asset = sf.assets[0]!;
    expect(asset.linked).toBeDefined();
    return { ...fx, linkedFile, sf, entry: { assetId: asset.id, path: asset.path } };
  }
  const KINDS: Array<[string, (linkedFile: string) => Promise<void>]> = [
    ["a symbolic link that leads nowhere", async (f) => {
      await rename(f, `${f}.away`);
      await symlink(join(tmp, "Unplugged", "scan.pdf"), f);
    }],
    ["a folder where the file is recorded", async (f) => {
      await rename(f, `${f}.away`);
      await mkdir(f);
    }],
    ["a link to a folder", async (f) => {
      await rename(f, `${f}.away`);
      await mkdir(join(tmp, "AFolder"));
      await symlink(join(tmp, "AFolder"), f);
    }],
    // R510: the app reads nothing through a link, so a link to a file that is there is missing too.
    ["a link to a file that is there", async (f) => {
      await mkdir(join(tmp, "Elsewhere"), { recursive: true });
      await rename(f, join(tmp, "Elsewhere", "scan.pdf"));
      await symlink(join(tmp, "Elsewhere", "scan.pdf"), f);
    }],
  ];

  for (const [kind, make] of KINDS) {
    it(`${kind} is listed as missing (and not as mismatched), with and without the confirming turn`, async () => {
      const { lib, linkedFile, entry } = await linkedFixture();
      await make(linkedFile);
      for (const o of [{}, { confirm: <T,>(fn: () => Promise<T>) => fn() }]) {
        const r = await checkIntegrity(lib, "full", { keyRing: ring, ...o });
        expect(r.missing).toEqual([entry]);
        expect(r.mismatched).toEqual([]);
        expect(r.errors).toEqual([]);
      }
    });

    it(`${kind}: "Search a folder" relinks the record to the file found, and leaves what is at the old path as it is`, async () => {
      const { lib, repo, pid, linkedFile, sf } = await linkedFixture();
      await make(linkedFile);
      await mkdir(join(lib.root, "Exports", "moved"));
      await writeFile(join(lib.root, "Exports", "moved", "scan.pdf"), "linked body");
      const r = await relinkMissing(lib, join(lib.root, "Exports", "moved"), repo, { keyRing: ring });
      expect(r).toMatchObject({ relinked: 1, stillMissing: 0, relinkedPaths: ["Exports/moved/scan.pdf"], skipped: [] });
      expect((await repo.getSource(pid, sf.source.id)).assets[0]!.path).toBe("Exports/moved/scan.pdf");
      // The person's link or folder at the old path is never removed.
      const { lstat } = await import("node:fs/promises");
      const old = await lstat(linkedFile);
      expect(old.isSymbolicLink() || old.isDirectory()).toBe(true);
      expect((await checkIntegrity(lib, "full", { keyRing: ring })).missing).toEqual([]);
    });
  }

  it("R510 (M6): a linked file's status is asked through the check's own stat seam", async () => {
    const { lib, linkedFile, entry } = await linkedFixture();
    const { lstat } = await import("node:fs/promises");
    const asked: string[] = [];
    const r = await checkIntegrity(lib, "full", { keyRing: ring, stat: (p) => (asked.push(p), lstat(p)) });
    expect(asked).toContain(linkedFile);
    expect(r.missing).toEqual([]);
    expect(entry.path).toBe("Exports/linked/scan.pdf");
  });
});

// ---------------------------------------------------------------------------------------------
describe("isPlaceholder and hydrate", () => {
  const fake = (size: number, blocks: number) => async () => ({ size, blocks }) as Stats;
  it("uses size > 0 && blocks === 0 on POSIX, false on Windows (Phase 1)", async () => {
    expect(await isPlaceholder("/x", { stat: fake(10, 0), platform: "darwin" })).toBe(true);
    expect(await isPlaceholder("/x", { stat: fake(10, 0), platform: "linux" })).toBe(true);
    expect(await isPlaceholder("/x", { stat: fake(0, 0), platform: "linux" })).toBe(false);
    expect(await isPlaceholder("/x", { stat: fake(10, 8), platform: "linux" })).toBe(false);
    expect(await isPlaceholder("C:\\x", { stat: fake(10, 0), platform: "win32" })).toBe(false);
    const real = await input("real.txt", "hello");
    expect(await isPlaceholder(real)).toBe(false);
    expect(await isPlaceholder(join(tmp, "nope"))).toBe(false);
  });
  it("hydrate reads the whole file and reports progress", async () => {
    const p = await input("big.bin", "z".repeat(200_000));
    const progress: Array<[number, number]> = [];
    expect(await hydrate(p, (done, total) => progress.push([done, total]))).toBe(200_000);
    expect(progress.at(-1)).toEqual([200_000, 200_000]);
  });
});

// ---------------------------------------------------------------------------------------------
describe("watchAvailability", () => {
  const timerDeps = () =>
    mkDeps({
      setInterval: (fn, ms) => {
        const t = { fn: fn as () => unknown, ms, cleared: false };
        timers.push(t);
        return t;
      },
      clearInterval: (h) => {
        (h as { cleared: boolean }).cleared = true;
      },
    });
  const watchTimers = () => timers.filter((t) => t.ms === 5000);
  const tickWatch = () => watchTimers().at(-1)!.fn() as Promise<void>;
  const wopts = () => ({ setInterval: timerDeps().setInterval!, clearInterval: timerDeps().clearInterval! });

  it("goes offline when the root disappears (writes refused) and back online when restored", async () => {
    const { lib, repo } = await fixture(timerDeps());
    const states: string[] = [];
    const stop = watchAvailability(lib, (s) => states.push(s), wopts());
    await tickWatch();
    expect(states).toEqual([]);
    await rename(lib.root, `${lib.root}-unplugged`);
    await tickWatch();
    expect(states).toEqual(["offline"]);
    expect(lib.mode).toBe("read-only");
    expect(lib.readOnlyReason).toBe("offline");
    await expect(repo.createProject({ name: "Q", governanceYaml: OPEN_GOV, encryption: { enabled: false } })).rejects.toBeInstanceOf(ReadOnlyLibraryError);
    await tickWatch();
    expect(states).toEqual(["offline"]);
    await rename(`${lib.root}-unplugged`, lib.root);
    await tickWatch();
    expect(states).toEqual(["offline", "online"]);
    expect(lib.mode).toBe("read-write");
    expect(lib.readOnlyReason).toBeUndefined();
    expect(await readLock(lib.root)).toMatchObject({ deviceId: "dev-A" });
    await repo.createProject({ name: "Q", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    stop();
    expect(watchTimers().at(-1)!.cleared).toBe(true);
  });

  it("stays read-only (locked-by-other-device) if another device took the lock while offline", async () => {
    const { lib } = await fixture(timerDeps());
    const states: string[] = [];
    watchAvailability(lib, (s) => states.push(s), wopts());
    await rename(lib.root, `${lib.root}-unplugged`);
    await tickWatch();
    await unlink(join(`${lib.root}-unplugged`, ".lock"));
    await rename(`${lib.root}-unplugged`, lib.root);
    expect((await acquireLock(lib.root, depsB())).acquired).toBe(true);
    await tickWatch();
    expect(states).toEqual(["offline", "online"]);
    expect(lib.mode).toBe("read-only");
    expect(lib.readOnlyReason).toBe("locked-by-other-device");
    expect(lostCalls).toHaveLength(1);
    expect(await readLock(lib.root)).toMatchObject({ deviceId: "dev-B" });
  });

  it("restores a read-only handle's previous reason", async () => {
    const { lib } = await fixture();
    await lib.close();
    await acquireLock(lib.root, depsB());
    const ro = await openLibrary(lib.root, mkDeps());
    expect(ro.readOnlyReason).toBe("locked-by-other-device");
    watchAvailability(ro, () => {}, wopts());
    await rename(lib.root, `${lib.root}-x`);
    await tickWatch();
    expect(ro.readOnlyReason).toBe("offline");
    await rename(`${lib.root}-x`, lib.root);
    await tickWatch();
    expect(ro.readOnlyReason).toBe("locked-by-other-device");
  });

  it("polls every 5 s by default (fake timers)", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { lib } = await fixture();
    let resolveChange!: (s: string) => void;
    const changed = new Promise<string>((r) => (resolveChange = r));
    const stop = watchAvailability(lib, (s) => resolveChange(s));
    await rename(lib.root, `${lib.root}-gone`);
    vi.advanceTimersByTime(4999);
    await new Promise((r) => setTimeout(r, 50));
    expect(lib.readOnlyReason).toBeUndefined();
    vi.advanceTimersByTime(1);
    expect(await changed).toBe("offline");
    expect(lib.readOnlyReason).toBe("offline");
    stop();
    await rename(`${lib.root}-gone`, lib.root);
  });

  it("keeps a handle offline while the lock is briefly unwritable, and settles on not-writable only after 3 ticks", async () => {
    const { lib } = await fixture(timerDeps());
    const states: string[] = [];
    watchAvailability(lib, (s) => states.push(s), wopts());
    await rename(lib.root, `${lib.root}-x`);
    await tickWatch();
    await rename(`${lib.root}-x`, lib.root);
    failLockWrites(1); // flapping: one failed write, then fine
    await tickWatch();
    expect(states).toEqual(["offline"]);
    expect(lib.readOnlyReason).toBe("offline");
    await tickWatch();
    expect(states).toEqual(["offline", "online"]);
    expect(lib.mode).toBe("read-write");

    await rename(lib.root, `${lib.root}-x`);
    await tickWatch();
    await rename(`${lib.root}-x`, lib.root);
    failLockWrites(100); // write-protected for good
    await tickWatch();
    await tickWatch();
    expect(lib.readOnlyReason).toBe("offline");
    await tickWatch();
    expect(states).toEqual(["offline", "online", "offline", "online"]);
    expect(lib.readOnlyReason).toBe("not-writable");
  });

  it("does not re-acquire or report after stop() during a tick", async () => {
    const { lib } = await fixture(timerDeps());
    const states: string[] = [];
    const stop = watchAvailability(lib, (s) => states.push(s), wopts());
    await rename(lib.root, `${lib.root}-x`);
    await tickWatch();
    await rename(`${lib.root}-x`, lib.root);
    const t = tickWatch();
    stop();
    await t;
    expect(states).toEqual(["offline"]);
    expect(lib.readOnlyReason).toBe("offline");
  });

  it("stops by itself once the library handle is closed (fake timers)", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { lib } = await fixture();
    const onChange = vi.fn();
    watchAvailability(lib, onChange);
    expect(vi.getTimerCount()).toBe(1);
    await lib.close();
    await rename(lib.root, `${lib.root}-gone`);
    vi.advanceTimersByTime(5000);
    await new Promise((r) => setTimeout(r, 50));
    expect(vi.getTimerCount()).toBe(0);
    expect(onChange).not.toHaveBeenCalled();
    await rename(`${lib.root}-gone`, lib.root);
  });
});

// ---------------------------------------------------------------------------------------------
describe("Task 50: reconnect and relink are never silent when an audit entry cannot be written", () => {
  const attentionOf = async (root: string, folder: string) => readdir(join(root, folder, "attention")).catch(() => [] as string[]);
  async function reopen(lib: Library): Promise<{ lib: Library; repo: Repo }> {
    await lib.close();
    const again = await openLibrary(lib.root, mkDeps());
    open.push(again);
    return { lib: again, repo: await openTestRepo(again, ring, { clock: () => now, tz: "UTC", scryptN: FAST }) };
  }

  it("reconnect: a library.reconnect event that cannot be written marks the project; the next open records it late", async () => {
    const { lib, pid, folder } = await fixture();
    await lib.close();
    seams.failAuditAppendFor = pid;
    const r = await reconnect(lib.root, lib.id, mkDeps(), { keyRing: ring });
    open.push(r.library);
    expect(r.warnings.join(" ")).toMatch(/needing attention/);
    expect(await attentionOf(lib.root, folder)).toHaveLength(1);
    seams.failAuditAppendFor = undefined;
    const again = await reopen(r.library);
    const ev = (await auditOf(lib.root, folder)).filter((e) => e.action === "library.reconnect");
    expect(ev).toHaveLength(1);
    expect(ev[0]!.details).toMatchObject({ hint: "host-A:Research", recordedLate: { occurredAt: NOW } });
    expect(again.repo.integrityWarnings).toContainEqual(expect.objectContaining({ projectId: pid, kind: "audit-recorded-late" }));
    expect(await attentionOf(lib.root, folder)).toEqual([]);
  });

  it("reconnect: what its own opening recorded late is told, by project, and nothing else it found; the audit log is as before", async () => {
    const { lib, pid, folder } = await fixture();
    await lib.close();
    const told: unknown[] = [];
    const onRecordedLate = (late: unknown) => told.push(late);
    seams.failAuditAppendFor = pid;
    const first = await reconnect(lib.root, lib.id, mkDeps(), { keyRing: ring, onRecordedLate });
    expect(told).toEqual([]); // nothing waited
    expect(await attentionOf(lib.root, folder)).toHaveLength(1);
    await first.library.close();
    seams.failAuditAppendFor = undefined;
    // Something else for the opening to find and mend: this computer's record of the audit logs is gone.
    await rm(join(tmp, "config", "audit-anchors.json"), { force: true });
    const second = await reconnect(lib.root, lib.id, mkDeps(), { keyRing: ring, onRecordedLate });
    open.push(second.library);
    expect(told).toEqual([[{ projectId: pid, kind: "audit-recorded-late", detail: expect.any(String) }]]);
    const log = await auditOf(lib.root, folder);
    expect(log.some((e) => e.action === "audit.anchor-missing")).toBe(true);
    expect(log.filter((e) => e.action === "library.reconnect").map((e) => e.details?.recordedLate !== undefined)).toEqual([true, false]);
    expect(await attentionOf(lib.root, folder)).toEqual([]);
  });

  it("reconnect: what was recorded late is told at once, also when the reconnect is overtaken during its file check", async () => {
    const { lib, pid, folder } = await fixture();
    await lib.close();
    seams.failAuditAppendFor = pid;
    await (await reconnect(lib.root, lib.id, mkDeps(), { keyRing: ring })).library.close();
    seams.failAuditAppendFor = undefined;
    expect(await attentionOf(lib.root, folder)).toHaveLength(1);
    const ac = new AbortController();
    let got: unknown;
    const overtaken = reconnect(lib.root, lib.id, mkDeps(), {
      keyRing: ring,
      signal: ac.signal,
      onRecordedLate: (late) => {
        got = late;
      },
      integrity: { onProgress: () => ac.abort(new Error("superseded")) },
    });
    // Should it not be overtaken, its library is closed with the test's.
    overtaken.then((r) => open.push(r.library), () => {});
    await expect(overtaken).rejects.toThrow("superseded");
    expect(got).toEqual([{ projectId: pid, kind: "audit-recorded-late", detail: expect.any(String) }]);
    expect(await attentionOf(lib.root, folder)).toEqual([]);
  });

  it("R154 e: a reconnect to a library another device holds keeps its event on this device and delivers it later", async () => {
    const { lib, pid, folder } = await fixture();
    await lib.close();
    await acquireLock(lib.root, depsB());
    const onRecordedLate = vi.fn();
    const r = await reconnect(lib.root, lib.id, mkDeps(), { keyRing: ring, onRecordedLate });
    expect(r.library.readOnlyReason).toBe("locked-by-other-device");
    expect(onRecordedLate).not.toHaveBeenCalled();
    expect(r.warnings.join(" ")).toMatch(/kept on this computer/);
    expect(await attentionOf(lib.root, folder)).toEqual([]);
    await r.library.close();
    await releaseLock(lib.root, depsB());
    const again = await openLibrary(lib.root, mkDeps());
    open.push(again);
    const repo = await openTestRepo(again, ring, { clock: () => now, tz: "UTC", scryptN: FAST });
    const ev = (await auditOf(lib.root, folder)).filter((e) => e.action === "library.reconnect");
    expect(ev).toHaveLength(1);
    expect(ev[0]!.details).toMatchObject({ hint: "host-A:Research", recordedLate: { by: "dev-A" } });
    expect(await projectWarnings(repo, pid)).toEqual([]);
  });

  it("relink: a library.relink event that cannot be written leaves the file restored, marks the project, and is recorded on the next open", async () => {
    const { lib, repo, pid, folder, assets } = await fixture();
    const target = join(lib.root, assets[1]!.path);
    const content = await readFile(target);
    await unlink(target);
    await mkdir(join(tmp, "Found"));
    await writeFile(join(tmp, "Found", "copy.bin"), content);
    seams.failAuditAppendFor = pid;
    const r = await relinkMissing(lib, join(tmp, "Found"), repo, { keyRing: ring });
    expect(r.relinked).toBe(1);
    expect((await readFile(target)).equals(content)).toBe(true);
    expect(r.warnings.join(" ")).toMatch(/needing attention/);
    expect(await projectWarnings(repo, pid)).toContain("audit-unrecorded");
    seams.failAuditAppendFor = undefined;
    const again = await reopen(lib);
    const ev = (await auditOf(lib.root, folder)).filter((e) => e.action === "library.relink");
    expect(ev).toHaveLength(1);
    expect(ev[0]!.details).toMatchObject({ files: 1, assetIds: [assets[1]!.id], recordedLate: { occurredAt: NOW } });
    expect((ev[0]!.details!.recordedLate as Record<string, unknown>).interrupted).toBeUndefined();
    expect(await projectWarnings(again.repo, pid)).toEqual([]);
  });

  it("relink: a crash after the copy and before its audit event is recorded on the next open, as interrupted", async () => {
    const { lib, repo, pid, folder, assets } = await fixture();
    const target = join(lib.root, assets[0]!.path);
    const content = await readFile(target);
    await unlink(target);
    await mkdir(join(tmp, "Found"));
    await writeFile(join(tmp, "Found", "copy.bin"), content);
    relinkSeams.crashBeforeAudit = true;
    await expect(relinkMissing(lib, join(tmp, "Found"), repo, { keyRing: ring })).rejects.toBeInstanceOf(SimulatedCrash);
    expect((await readFile(target)).equals(content)).toBe(true);
    expect((await auditOf(lib.root, folder)).filter((e) => e.action === "library.relink")).toEqual([]);
    expect(await projectWarnings(repo, pid)).toContain("audit-unrecorded");
    const again = await reopen(lib);
    const ev = (await auditOf(lib.root, folder)).filter((e) => e.action === "library.relink");
    expect(ev).toHaveLength(1);
    expect(ev[0]!.details).toMatchObject({ assetIds: [assets[0]!.id], recordedLate: { interrupted: true } });
    expect(again.repo.integrityWarnings).toContainEqual(expect.objectContaining({ projectId: pid, kind: "audit-recorded-late" }));
    expect(await attentionOf(lib.root, folder)).toEqual([]);
  });

  it("relink: a normal run leaves no attention record", async () => {
    const { lib, repo, folder, assets } = await fixture();
    const target = join(lib.root, assets[2]!.path);
    const content = await readFile(target);
    await unlink(target);
    await mkdir(join(tmp, "Found"));
    await writeFile(join(tmp, "Found", "copy.bin"), content);
    expect((await relinkMissing(lib, join(tmp, "Found"), repo, { keyRing: ring })).relinked).toBe(1);
    expect(await attentionOf(lib.root, folder)).toEqual([]);
    expect((await auditOf(lib.root, folder)).filter((e) => e.action === "library.relink")[0]!.details).toMatchObject({ files: 1, assetIds: [assets[2]!.id] });
  });

  it("relink: permissions that cannot be set after an exclusive copy are counted, audited and marked until set (ledger line 115)", async () => {
    const { lib, repo } = await fixture();
    const p = (await repo.createProject({ name: "I", governanceYaml: IDENT_PLAIN_GOV, encryption: { enabled: false } })).project;
    const src = await input("ident.pdf", "identifiable body");
    const sf = await repo.createSource(p.id, draft("Ident"), [{ path: src, role: "original", handling: "copy" }], {
      provenance: provenance({ identifiable: true, legal: { status: "consented", basis: "consent" } }),
    });
    const target = join(lib.root, sf.assets[0]!.path);
    await unlink(target);
    await mkdir(join(tmp, "Found"));
    await cp(src, join(tmp, "Found", "x.pdf"));
    await chmod(join(tmp, "Found", "x.pdf"), 0o644);
    relinkSeams.noHardLinks = true;
    relinkSeams.failChmod = true;
    const r = await relinkMissing(lib, join(tmp, "Found"), repo, { keyRing: ring });
    expect(r.relinked).toBe(1);
    expect(r.relinkedPaths).toEqual([sf.assets[0]!.path]);
    expect(r.warnings.join(" ")).toMatch(/permissions/);
    // The copy may carry the staged file's mode; where the change really failed the file is wider.
    await chmod(target, 0o644);
    const ev = (await auditOf(lib.root, p.folder)).filter((e) => e.action === "library.relink");
    expect(ev).toHaveLength(1);
    expect(ev[0]!.details).toMatchObject({ files: 1, assetIds: [sf.assets[0]!.id], permissionsNotSet: [sf.assets[0]!.id] });
    expect(await projectWarnings(repo, p.id)).toEqual(["permissions-not-set"]);
    relinkSeams.failChmod = undefined;

    // Still refused on the next open: the warning stands.
    attentionSeams.failRestrict = true;
    let again = await reopen(lib);
    expect(await projectWarnings(again.repo, p.id)).toEqual(["permissions-not-set"]);
    expect((await stat(target)).mode & 0o777).toBe(0o644);
    attentionSeams.failRestrict = undefined;

    // Set on the next open that can: recorded, and the warning goes.
    again = await reopen(again.lib);
    expect((await stat(target)).mode & 0o777).toBe(0o600);
    expect(await projectWarnings(again.repo, p.id)).toEqual([]);
    const fixed = (await auditOf(lib.root, p.folder)).filter((e) => e.action === "library.permissions-restricted");
    expect(fixed).toHaveLength(1);
    expect(fixed[0]!.details).toMatchObject({ sources: 1, changed: 1, mode: "600", after: "library.relink" });
    expect(again.repo.integrityWarnings).toContainEqual(expect.objectContaining({ projectId: p.id, kind: "audit-recorded-late" }));
  });
});

describe("FR-789: one relink at a time, the shared staged name, and the target's leftovers swept in its turn", () => {
  afterEach(() => {
    relinkSeams.awaitingTurn = undefined;
  });

  it("two relinks of the same file started together: one copy is made, and the second sees the first's result", async () => {
    const { lib, repo, assets, folder } = await fixture();
    const target = join(lib.root, assets[0]!.path);
    const content = await readFile(target);
    await unlink(target);
    await mkdir(join(tmp, "Found"));
    await writeFile(join(tmp, "Found", "copy.pdf"), content);

    // The first relink is held right before its copy; it is let go once the second has reached the same point (with
    // nothing serialising them: its own copy) or is waiting for its turn to copy (serialised).
    let releaseFirst!: () => void;
    const firstMayGo = new Promise<void>((r) => (releaseFirst = r));
    onTestFinished(() => releaseFirst());
    let firstHeld!: () => void;
    const firstAtCopy = new Promise<void>((r) => (firstHeld = r));
    let copies = 0;
    relinkSeams.beforeCopy = async () => {
      copies++;
      if (copies === 1) {
        firstHeld();
        await firstMayGo;
      } else releaseFirst();
    };
    // R778 I1: only the SECOND relink's ask for its turn lets the first go. The first asks too, before its own copy: were
    // it to release itself, it would never be held, and the test would pass with nothing serialising the two.
    let asks = 0;
    relinkSeams.awaitingTurn = () => {
      if (++asks === 2) releaseFirst();
    };
    const first = relinkMissing(lib, join(tmp, "Found"), repo, { keyRing: ring });
    await firstAtCopy;
    const second = relinkMissing(lib, join(tmp, "Found"), repo, { keyRing: ring });
    const [r1, r2] = await Promise.all([first, second]);

    expect(copies).toBe(1);
    expect(r1).toMatchObject({ relinked: 1, stillMissing: 0, relinkedPaths: [assets[0]!.path], skipped: [], warnings: [] });
    expect(r2).toMatchObject({ relinked: 0, stillMissing: 0, relinkedPaths: [], skipped: [], warnings: [] });
    expect((await readFile(target)).equals(content)).toBe(true);
    expect((await auditOf(lib.root, folder)).filter((e) => e.action === "library.relink")).toHaveLength(1);
    expect(await readdir(join(lib.root, folder, "attention")).catch(() => [] as string[])).toEqual([]);
    expect((await readdir(join(target, ".."))).filter((n) => n.includes(".tmp-"))).toEqual([]);
  });

  it("a leftover of either form beside the target is gone after a relink; one beside a file not relinked is untouched", async () => {
    const { lib, repo, assets } = await fixture();
    const target = join(lib.root, assets[0]!.path);
    const content = await readFile(target);
    await unlink(target);
    await mkdir(join(tmp, "Found"));
    await writeFile(join(tmp, "Found", "copy.pdf"), content);
    const hex = (c: string) => c.repeat(16);
    const single = `${target}.tmp-${hex("a")}`;
    const double = `${target}.tmp-${hex("b")}.tmp-${hex("c")}`;
    const other = `${join(lib.root, assets[1]!.path)}.tmp-${hex("d")}`;
    for (const p of [single, double, other]) await writeFile(p, "left by a kill");

    // Planted again during the relink's own copy: the sweep after it removes them too.
    const during = `${target}.tmp-${hex("e")}`;
    relinkSeams.beforeCopy = async () => writeFile(during, "left by a kill");
    const r = await relinkMissing(lib, join(tmp, "Found"), repo, { keyRing: ring });
    expect(r).toMatchObject({ relinked: 1, stillMissing: 0, warnings: [] });
    for (const p of [single, double, during]) await expect(stat(p)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(other, "utf8")).toBe("left by a kill");
    expect((await readFile(target)).equals(content)).toBe(true);
  });
});

describe("R778 I3: Check library and relink read Sources/ by the one rule the repo and the index rebuild use", () => {
  it("a missing file of a source whose folder name begins with a dot is found missing by the check and relinked", async () => {
    const { lib, repo, assets } = await fixture();
    const a = assets[1]!;
    // The source's folder renamed by hand to begin with a dot; its record (folder and file paths) says so.
    const oldFolder = a.path.slice(0, a.path.indexOf("/original/"));
    const newFolder = `${oldFolder.slice(0, oldFolder.lastIndexOf("/") + 1)}.hand-made`;
    await rename(join(lib.root, oldFolder), join(lib.root, newFolder));
    const recordPath = join(lib.root, newFolder, "source.json");
    await writeFile(recordPath, (await readFile(recordPath, "utf8")).split(oldFolder).join(newFolder));
    const path = a.path.replace(oldFolder, newFolder);
    const target = join(lib.root, path);
    const content = await readFile(target);

    // The Finder's own file beside them: not a source folder, and not an error.
    await writeFile(join(lib.root, oldFolder, "..", ".DS_Store"), "the Finder's own file\n");
    // Present: the check sees all three sources' files.
    const present = await checkIntegrity(lib, "full");
    expect(present.checked).toBe(3);
    expect(present.errors).toEqual([]);
    await unlink(target);
    expect((await checkIntegrity(lib, "full")).missing).toEqual([{ assetId: a.id, path }]);

    await mkdir(join(tmp, "Found"));
    await writeFile(join(tmp, "Found", "copy.pdf"), content);
    const r = await relinkMissing(lib, join(tmp, "Found"), repo, { keyRing: ring });
    expect(r).toMatchObject({ relinked: 1, stillMissing: 0, relinkedPaths: [path], skipped: [], warnings: [] });
    expect((await readFile(target)).equals(content)).toBe(true);
    expect((await checkIntegrity(lib, "full")).missing).toEqual([]);
  });
});
