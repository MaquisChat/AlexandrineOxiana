/**
 * FR-825 (ruling 6), Bulk Import's lock case (FR-824 P7): a ZIP imported into an ENCRYPTED project is unpacked in the
 * clear into `batch-<id>/` in the app's private folder on this computer (FR-826, decision 38 b; before that, into
 * `<library>/.tmp/batch-<id>/`, where a project that is not encrypted still works). Both places are looked at. The run is held at its first store of an item (the archive is unpacked by
 * then); the project is locked; every file under the library's folder is read when the lock has answered, and again
 * once the run has ended. The run's work folder is removed at the lock itself (its lock stop), not when the run next
 * notices the lock; the run then ends as it does for a lock. A project that is not encrypted keeps its folder.
 */
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { MockAgent } from "undici";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildPdf, buildZip } from "../../../../../tests/fixtures/generate.mjs";
import { KeyRing } from "../../crypto/keys.js";
import type { Deps } from "../../deps.js";
import { shutdownExtractors } from "../../extract/index.js";
import { IndexHandle } from "../../index/db.js";
import { createIndexSink } from "../../index/sink.js";
import { createLibrary, type Library } from "../../library.js";
import { HttpClient } from "../../lookup/index.js";
import type { Repo } from "../../repo/repo.js";
import { openTestRepo } from "../../repo/testing.js";
import { createBulkImport, folderAdapter, zipAdapter, type BulkImport } from "./index.js";
import { bulkSpaceSeams } from "./space.js";
import { activeTemp, heldTemp, isStaleWorkDir } from "../../tmp-registry.js";
import { ownTempPlace, type OwnTempPlace } from "../../working-copies-testing.js";

/** Test seam: told each time a held place is released (FR-825, R852 7). */
const releaseSeam: { on?: (path: string) => void } = {};
vi.mock("../../tmp-registry.js", async (orig) => {
  const real = await orig<typeof import("../../tmp-registry.js")>();
  return {
    ...real,
    releasePlace: (path: string) => {
      real.releasePlace(path);
      releaseSeam.on?.(path);
    },
  };
});

/** Test seam: awaited once before the run's next store of items (the archive is unpacked by then). */
const storeSeam: { before?: () => Promise<void> } = {};
vi.mock("../../repo/repo.js", async (orig) => {
  const real = await orig<typeof import("../../repo/repo.js")>();
  const held = <F extends (...a: never[]) => Promise<unknown>>(fn: F) =>
    (async (...a: Parameters<F>) => {
      const hook = storeSeam.before;
      storeSeam.before = undefined;
      await hook?.();
      return fn(...a);
    }) as unknown as F;
  return { ...real, createSourceRefusing: held(real.createSourceRefusing), createSourcesRefusing: held(real.createSourcesRefusing) };
});

const FAST = 2 ** 10;
const PLAIN_GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
captureMethods: [manual_upload]
processing:
  metadata_lookup: []
`;
const MARK = "FR825-archive-entry-Rk5Nw1";
const ENC_GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: required
captureMethods: [manual_upload]
processing:
  metadata_lookup: []
`;

let tmp: string;
/** FR-826: the test's own temporary place; the app's private folder is made in it. */
let temp: OwnTempPlace;
let lib: Library;
let ring: KeyRing;
let repo: Repo;
let handle: IndexHandle;
let agent: MockAgent;
let bulk: BulkImport;

function deps(): Deps {
  return {
    clock: () => new Date(),
    deviceId: "dev-A",
    hostname: "host-A",
    pid: process.pid,
    isPidAlive: () => true,
    appConfigDir: join(tmp, "config"),
    settleMs: 0,
    setInterval: () => ({}),
    clearInterval: () => {},
  };
}

async function walk(dir: string, base = ""): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await walk(join(dir, e.name), rel)));
    else out.push(rel);
  }
  return out;
}
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/** Every file under the library's folder holding the archive entry's bytes in the clear. */
async function plainFiles(): Promise<string[]> {
  const found: string[] = [];
  for (const rel of await walk(lib.root)) {
    try {
      if ((await readFile(join(lib.root, rel))).includes(MARK)) found.push(rel.replace(UUID, "<id>"));
    } catch {
      // gone since the walk
    }
  }
  // FR-826: and under the app's private folder, where an encrypted project's work folders lie ("<private>/...").
  for (const rel of await walk(temp.copies())) {
    try {
      if ((await readFile(join(temp.copies(), rel))).includes(MARK)) found.push(`<private>/${rel.replace(UUID, "<id>")}`);
    } catch {
      // gone since the walk
    }
  }
  return found.sort();
}
/** The entries of a folder, none when it is not there. */
const entriesOf = async (dir: string) => readdir(dir).catch(() => [] as string[]);
/** Every `batch-*` entry, in the library's `.tmp` and in the private folder (a folder, or the empty file that holds a removed folder's place). */
const batchDirs = async () => [...(await entriesOf(join(lib.root, ".tmp"))), ...(await entriesOf(temp.copies()))].filter((n) => n.startsWith("batch-"));
/** The place of `<private folder>/<name>` (FR-826): an empty regular file (held), a folder, or nothing. Nothing may lie at `.tmp/<name>`. */
async function placeOf(name: string): Promise<"held" | "folder" | "none" | "other"> {
  expect(await stat(join(lib.root, ".tmp", name)).catch(() => undefined)).toBeUndefined();
  const st = await stat(join(temp.copies(), name)).catch(() => undefined);
  if (!st) return "none";
  if (st.isDirectory()) return "folder";
  return st.isFile() && st.size === 0 ? "held" : "other";
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr825-bulk-"));
  temp = ownTempPlace(tmp);
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  handle = new IndexHandle(lib.root);
  repo = await openTestRepo(lib, ring, { scryptN: FAST, actor: "tester", index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
  agent = new MockAgent();
  agent.disableNetConnect();
  bulk = createBulkImport({ repo, http: new HttpClient({ libraryRoot: lib.root, dispatcher: agent, sleep: async () => {}, maxRetries: 0 }), index: handle });
});
afterEach(async () => {
  storeSeam.before = undefined;
  releaseSeam.on = undefined;
  delete bulkSpaceSeams.freeSpace;
  vi.restoreAllMocks();
  await agent.close();
  handle.close();
  await lib.close();
  ring.clear();
  temp.restore();
  await rm(tmp, { recursive: true, force: true });
});
afterAll(async () => {
  await shutdownExtractors();
});

describe("FR-825, Bulk Import: a lock during a run that has unpacked an archive", () => {
  it("5. the batch's work folder, with the unpacked entry, is gone when the lock has answered; the run then ends as at a lock", async () => {
    const { project: p } = await repo.createProject({ name: "Enc", governanceYaml: ENC_GOV, encryption: { enabled: true, passphrase: "pw" } });
    const src = join(tmp, "src");
    await mkdir(src, { recursive: true });
    const pdf = Buffer.concat([await buildPdf({ title: "Field notes", lines: ["page"] }), Buffer.from(`\n% ${MARK}\n`)]);
    await writeFile(join(src, "x.zip"), buildZip([{ name: "notes.pdf", data: pdf }]));

    let reached!: () => void;
    const atStore = new Promise<void>((r) => (reached = r));
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    storeSeam.before = async () => {
      reached();
      await held;
    };
    const h = await bulk.startBatch(p.id, zipAdapter(join(src, "x.zip")));
    let ended = false;
    const done = h.done.finally(() => {
      ended = true;
    });
    await atStore;
    expect(await batchDirs()).toHaveLength(1);
    const during = await plainFiles();
    expect(during).toEqual(["<private>/batch-<id>/zip-1/notes.pdf"]);

    const [dir] = await batchDirs();
    expect(await placeOf(dir!)).toBe("folder");
    const locking = repo.lockProject(p.id);
    // FR-825: gone as soon as lockProject has returned (checked before anything else runs), while the run is still held;
    // R852 7: an empty file holds its place.
    expect(await placeOf(dir!)).toBe("held");
    // ... its name held (every sweep skips it) and no longer claimed by the run (B3: whoever the place waited for frees it).
    expect(heldTemp.has(dir!)).toBe(true);
    expect(activeTemp.has(dir!)).toBe(false);
    expect(await plainFiles()).toEqual([]);
    await locking;
    expect(repo.isUnlocked(p.id)).toBe(false);
    expect(await plainFiles()).toEqual([]);
    expect(ended).toBe(false);

    release();
    const r = await done;
    expect(r.state).toBe("failed"); // the lock's path: ProjectLockedError, no item's failure
    expect(r.counts.failed).toBe(0);
    expect(await batchDirs()).toEqual([]); // no unpacking was in flight: the run's end freed the place
    expect(heldTemp.has(dir!)).toBe(false);
    expect(await plainFiles()).toEqual([]);
  });

  it("5b. a project that is NOT encrypted (ruling 4): a lock call leaves the batch's work folder in place; the run goes on to its end as before", async () => {
    const { project: p } = await repo.createProject({ name: "Plain", governanceYaml: PLAIN_GOV, encryption: { enabled: false } });
    const src = join(tmp, "src");
    await mkdir(src, { recursive: true });
    const pdf = Buffer.concat([await buildPdf({ title: "Field notes", lines: ["page"] }), Buffer.from(`\n% ${MARK}\n`)]);
    await writeFile(join(src, "x.zip"), buildZip([{ name: "notes.pdf", data: pdf }]));
    let reached!: () => void;
    const atStore = new Promise<void>((r) => (reached = r));
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    storeSeam.before = async () => {
      reached();
      await held;
    };
    const h = await bulk.startBatch(p.id, zipAdapter(join(src, "x.zip")));
    await atStore;
    await repo.lockProject(p.id);
    expect(await plainFiles()).toEqual([expect.stringMatching(/^\.tmp\/batch-<id>\/zip-\d+\/notes\.pdf$/)]);
    expect(await batchDirs()).toHaveLength(1);
    release();
    const r = await h.done;
    expect(r.state).toBe("finished");
    expect(r.counts.failed).toBe(0);
    expect(await batchDirs()).toEqual([]);
  });

  it("5c. (R852 7, M-5) a lock while an archive is being unpacked: its place is held until the unpacking has answered (its late write fails), then freed at once", async () => {
    const { project: p } = await repo.createProject({ name: "Enc", governanceYaml: ENC_GOV, encryption: { enabled: true, passphrase: "pw" } });
    const src = join(tmp, "src");
    await mkdir(src, { recursive: true });
    await writeFile(join(src, "a.pdf"), await buildPdf({ title: "First", lines: ["page"] }));
    const pdf = Buffer.concat([await buildPdf({ title: "Field notes", lines: ["page"] }), Buffer.from(`\n% ${MARK}\n`)]);
    await writeFile(join(src, "b.zip"), buildZip([{ name: "notes.pdf", data: pdf }]));
    // The unpacking of b.zip is held before it writes its first entry (its room check).
    let unpacking!: () => void;
    const inFlight = new Promise<void>((r) => (unpacking = r));
    let letGo!: () => void;
    const gate = new Promise<void>((r) => (letGo = r));
    let held = false;
    bulkSpaceSeams.freeSpace = async (dir) => {
      if (!held && basename(dir).startsWith("batch-")) {
        held = true;
        unpacking();
        await gate;
      }
      return Number.MAX_SAFE_INTEGER;
    };
    const h = await bulk.startBatch(p.id, folderAdapter(src));
    await inFlight;
    const [dir] = await batchDirs();
    expect(await placeOf(dir!)).toBe("folder");
    repo.lockProject(p.id);
    expect(await placeOf(dir!)).toBe("held");
    // The run ends as at a lock; the unpacking it gave up has not answered: the place stays held (a sweep skips it).
    const r = await h.done;
    expect(r.state).toBe("failed");
    expect(r.counts.failed).toBe(0);
    expect(await placeOf(dir!)).toBe("held");
    expect(heldTemp.has(dir!)).toBe(true);
    expect(isStaleWorkDir(dir!)).toBe(false);
    // The unpacking answers late: its write finds no place; the place is freed as soon as it has answered.
    const released = new Promise<string>((res) => (releaseSeam.on = res));
    letGo();
    expect(basename(await released)).toBe(dir);
    expect(await placeOf(dir!)).toBe("none");
    expect(heldTemp.has(dir!)).toBe(false);
    expect(await batchDirs()).toEqual([]);
    expect(await plainFiles()).toEqual([]);
  });

  it("5f. (R866 4, M-3) a batch cut by a lock while an archive is being unpacked, unlocked and resumed (in the same batch-<id>): when the old unpacking answers late, the resumed run's folder and files stay, and the run ends well", async () => {
    const { project: p } = await repo.createProject({ name: "Enc", governanceYaml: ENC_GOV, encryption: { enabled: true, passphrase: "pw" } });
    const src = join(tmp, "src");
    await mkdir(src, { recursive: true });
    const pdf = Buffer.concat([await buildPdf({ title: "Field notes", lines: ["page"] }), Buffer.from(`\n% ${MARK}\n`)]);
    await writeFile(join(src, "b.zip"), buildZip([{ name: "notes.pdf", data: pdf }]));
    // The first unpacking of b.zip is held before it writes its first entry (its room check).
    let unpacking!: () => void;
    const inFlight = new Promise<void>((r) => (unpacking = r));
    let letGo!: () => void;
    const gate = new Promise<void>((r) => (letGo = r));
    let held = false;
    bulkSpaceSeams.freeSpace = async (dir) => {
      if (!held && basename(dir).startsWith("batch-")) {
        held = true;
        unpacking();
        await gate;
      }
      return Number.MAX_SAFE_INTEGER;
    };
    const h = await bulk.startBatch(p.id, folderAdapter(src));
    await inFlight;
    const [dir] = await batchDirs();
    repo.lockProject(p.id);
    const r1 = await h.done;
    expect(r1.state).toBe("failed"); // the lock's path
    expect(await placeOf(dir!)).toBe("held");

    // Unlocked and resumed: the run works in the same batch-<id>, and is held at its store (its entry unpacked).
    await repo.unlockProject(p.id, "pw");
    let reached!: () => void;
    const atStore = new Promise<void>((r) => (reached = r));
    let release!: () => void;
    const storeHeld = new Promise<void>((r) => (release = r));
    storeSeam.before = async () => {
      reached();
      await storeHeld;
    };
    // (Resumed from a copy of the source folder: the first one still has the given-up read outstanding, which stops a run.)
    const src2 = join(tmp, "src2");
    await mkdir(src2, { recursive: true });
    await writeFile(join(src2, "b.zip"), buildZip([{ name: "notes.pdf", data: pdf }]));
    const h2 = await bulk.resumeBatch(p.id, h.batchId, folderAdapter(src2));
    await atStore;
    expect(await placeOf(dir!)).toBe("folder");
    const resumedFiles = await walk(join(temp.copies(), dir!));
    expect(resumedFiles).toEqual([expect.stringMatching(/^zip-\d+\/notes\.pdf$/)]);

    // The old unpacking answers late: the held name is released, but the resumed run's folder and files are left.
    const released = new Promise<string>((res) => (releaseSeam.on = res));
    letGo();
    expect(basename(await released)).toBe(dir);
    expect(heldTemp.has(dir!)).toBe(false);
    expect(await placeOf(dir!)).toBe("folder");
    expect(await walk(join(temp.copies(), dir!))).toEqual(resumedFiles);

    release();
    const r2 = await h2.done;
    expect(r2.state).toBe("finished");
    expect(r2.counts.failed).toBe(0);
    expect(await batchDirs()).toEqual([]);
  });

  it("5d. (R852 7, the review's B4) a run that ended before any lock leaves no listener: a later lock writes no stray empty file", async () => {
    const { project: p } = await repo.createProject({ name: "Enc", governanceYaml: ENC_GOV, encryption: { enabled: true, passphrase: "pw" } });
    const src = join(tmp, "src");
    await mkdir(src, { recursive: true });
    await writeFile(join(src, "x.zip"), buildZip([{ name: "notes.pdf", data: await buildPdf({ title: "Field notes", lines: ["page"] }) }]));
    const h = await bulk.startBatch(p.id, zipAdapter(join(src, "x.zip")));
    const r = await h.done;
    expect(r.state).toBe("finished");
    expect(await batchDirs()).toEqual([]);
    await repo.lockProject(p.id);
    expect(await batchDirs()).toEqual([]);
  });

  it("5e. (R852 7, the review's B5) a lock while the run builds its look-ups (before any folder is made): the place is held at once; no folder is made afterwards", async () => {
    const { project: p } = await repo.createProject({ name: "Enc", governanceYaml: ENC_GOV, encryption: { enabled: true, passphrase: "pw" } });
    const src = join(tmp, "src");
    await mkdir(src, { recursive: true });
    await writeFile(join(src, "x.zip"), buildZip([{ name: "notes.pdf", data: Buffer.concat([await buildPdf({ title: "N", lines: ["p"] }), Buffer.from(`\n% ${MARK}\n`)]) }]));
    let reached!: () => void;
    const inLookup = new Promise<void>((r) => (reached = r));
    let letGo!: () => void;
    const gate = new Promise<void>((r) => (letGo = r));
    const real = repo.getGovernance.bind(repo);
    vi.spyOn(repo, "getGovernance").mockImplementation(async (...a: Parameters<Repo["getGovernance"]>) => {
      if (new Error().stack?.includes("buildLookup")) {
        reached();
        await gate;
      }
      return real(...a);
    });
    const h = await bulk.startBatch(p.id, zipAdapter(join(src, "x.zip")));
    await inLookup;
    expect(await batchDirs()).toEqual([]);
    repo.lockProject(p.id);
    expect(await placeOf(`batch-${h.batchId}`)).toBe("held");
    letGo();
    const r = await h.done;
    expect(r.state).toBe("failed");
    expect(r.counts.failed).toBe(0);
    expect(await batchDirs()).toEqual([]);
    expect(await plainFiles()).toEqual([]);
  });
});
