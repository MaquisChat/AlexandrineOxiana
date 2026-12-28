/**
 * FR-826 (3), decision 38 (b), task 5: the readable work folder of an import into an ENCRYPTED project (a ZIP's entries,
 * the ZIPs of a chosen folder, Zotero Web's downloads, the copy of a Zotero or Calibre database), and of its trial scan,
 * lies in this app's private folder on this computer, never under the library's folder: `<private>/batch-<id>/` in the
 * place of `<library>/.tmp/batch-<id>/`. A project that is not encrypted works where it did.
 *
 * Each test has a temporary place of its own (`ownTempPlace`), and holds the work at a state (a store, a removal, an
 * unpacking's room check), never for a time. The marked bytes are a PDF comment, or a row of the source's database that
 * no import brings in, so nothing of them is ever in a stored file.
 */
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import Database from "better-sqlite3";
import { MockAgent } from "undici";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { IN_LIBRARY_TEXT } from "@ao/shared";
import { buildPdf, buildZip } from "../../../../../tests/fixtures/generate.mjs";
import { buildCalibreLibrary } from "../../../tests/fixtures/refman/calibre.mjs";
import { buildZoteroFixture } from "../../../tests/fixtures/zotero/build-fixture.mjs";
import { FakeZotero, guardNetwork } from "../../../tests/zotero/fake-zotero.js";
import { KeyRing } from "../../crypto/keys.js";
import type { Deps } from "../../deps.js";
import { shutdownExtractors } from "../../extract/index.js";
import { IndexHandle } from "../../index/db.js";
import { createIndexSink } from "../../index/sink.js";
import { createLibrary, type Library } from "../../library.js";
import type { LocationEnv, MountInfo } from "../../location.js";
import { HttpClient } from "../../lookup/index.js";
import type { Repo } from "../../repo/repo.js";
import { openTestRepo } from "../../repo/testing.js";
import { setSecret } from "../../secrets.js";
import { useMemorySecrets } from "../../secrets-testing.js";
import { activeTemp, heldTemp } from "../../tmp-registry.js";
import { privateFolder, workingCopySeams } from "../../working-copies.js";
import { ownTempPlace, readable, type OwnTempPlace } from "../../working-copies-testing.js";
import { dropStoredCopies } from "../../stored-copies.js";
import { calibreAdapter } from "../calibre.js";
import { bibtexAdapter } from "../refman.js";
import { zoteroLocalAdapter } from "../zotero-local.js";
import { startZoteroWebImport, zoteroWebAdapter } from "../zotero-web.js";
import { readBatchAt, readJournal } from "./batch.js";
import { createBulkImport, folderAdapter, zipAdapter, type BatchHandle, type BulkImport, type ImportSourceAdapter, type ScanItem } from "./index.js";
import { bulkSpaceSeams, zoteroCopyBytes } from "./space.js";

const seams = vi.hoisted(() => ({
  /** Stores so far (single and group). */
  stores: 0,
  /** Awaited before each store, with its number (from 1). */
  beforeStore: undefined as undefined | ((n: number) => Promise<void>),
  /** Awaited before each removal (`fs/promises` rm), with its path. */
  beforeRm: undefined as undefined | ((path: string) => Promise<void>),
  /** Awaited before the app's private folder is asked for. */
  beforePrivate: undefined as undefined | (() => Promise<void>),
  /** Awaited before, and after, each folder is made (`fs/promises` mkdir), with its path. */
  beforeMkdir: undefined as undefined | ((path: string) => Promise<void>),
  afterMkdir: undefined as undefined | ((path: string) => Promise<void>),
  /** Awaited before each look at a path (`fs/promises` lstat), with its path. */
  beforeLstat: undefined as undefined | ((path: string) => Promise<void>),
  /** Awaited after an archive was unpacked, with the folder it was unpacked into. */
  afterUnpack: undefined as undefined | ((dest: string) => Promise<void>),
  /** A destruction counts as in progress in every project. */
  destroying: false,
  /** The files overwritten (`shredPath`). */
  shredded: [] as string[],
}));
vi.mock("../../repo/repo.js", async (orig) => {
  const real = await orig<typeof import("../../repo/repo.js")>();
  const held = <F extends (...a: never[]) => Promise<unknown>>(fn: F) =>
    (async (...a: Parameters<F>) => {
      await seams.beforeStore?.(++seams.stores);
      return fn(...a);
    }) as unknown as F;
  return { ...real, createSourceRefusing: held(real.createSourceRefusing), createSourcesRefusing: held(real.createSourcesRefusing) };
});
vi.mock("node:fs/promises", async (orig) => {
  const real = await orig<typeof import("node:fs/promises")>();
  const rm = (async (path: unknown, ...rest: unknown[]) => {
    await seams.beforeRm?.(String(path));
    return (real.rm as (...a: unknown[]) => Promise<void>)(path, ...rest);
  }) as typeof real.rm;
  const mkdir = (async (path: unknown, ...rest: unknown[]) => {
    await seams.beforeMkdir?.(String(path));
    const made = await (real.mkdir as (...a: unknown[]) => Promise<string | undefined>)(path, ...rest);
    await seams.afterMkdir?.(String(path));
    return made;
  }) as typeof real.mkdir;
  const lstat = (async (path: unknown, ...rest: unknown[]) => {
    await seams.beforeLstat?.(String(path));
    return (real.lstat as (...a: unknown[]) => Promise<unknown>)(path, ...rest);
  }) as typeof real.lstat;
  return { ...real, default: { ...real, rm, mkdir, lstat }, rm, mkdir, lstat };
});
vi.mock("../../extract/zip.js", async (orig) => {
  const real = await orig<typeof import("../../extract/zip.js")>();
  return {
    ...real,
    extractArchive: (async (...a: Parameters<typeof real.extractArchive>) => {
      const entries = await real.extractArchive(...a);
      await seams.afterUnpack?.(a[1]);
      return entries;
    }) as typeof real.extractArchive,
  };
});
vi.mock("../../working-copies.js", async (orig) => {
  const real = await orig<typeof import("../../working-copies.js")>();
  return {
    ...real,
    privateFolder: async (root: string) => {
      await seams.beforePrivate?.();
      return real.privateFolder(root);
    },
  };
});
vi.mock("../../destroy-jobs.js", async (orig) => {
  const real = await orig<typeof import("../../destroy-jobs.js")>();
  return { ...real, destroyingIn: (root: string, projectId: string) => seams.destroying || real.destroyingIn(root, projectId) };
});
vi.mock("../../fs/shred.js", async (orig) => {
  const real = await orig<typeof import("../../fs/shred.js")>();
  return {
    ...real,
    shredPath: (async (...a: Parameters<typeof real.shredPath>) => {
      seams.shredded.push(String(a[0]));
      return real.shredPath(...a);
    }) as typeof real.shredPath,
  };
});

const FAST = 2 ** 10;
const gov = (atRest: "required" | "optional", more = "") => `identifiability:
  containsIdentifiable: false
encryption:
  atRest: ${atRest}
captureMethods: [manual_upload, zotero_import, calibre_import, refman_import]
processing:
  metadata_lookup: []
${more}`;
const M1 = "FR826-entry-one-Vk3Qp8";
const M2 = "FR826-entry-two-Zt6Lm1";
const DB_MARK = "FR826-database-row-Hc9Wd4";
const WEB_MARK = "FR826-zotero-download-Ns2Xb7";
const HELD_MARK = "FR826-another-jobs-copy-Rf5Gy2";
const MARKS = [M1, M2, DB_MARK, WEB_MARK, HELD_MARK];
const NOT_FOUND_NOTE = "The import stopped because a file was not found; resume the batch to continue.";
const ARCHIVE_LINE = "The archive could not be read, so it was not imported.";
const ZOTERO_LINE = "The Zotero library could not be read (its zotero.sqlite is missing or damaged), so nothing was imported from it.";
const CALIBRE_LINE = "The Calibre library could not be read (its metadata.db is missing or damaged), so nothing was imported from it.";
const ZOTERO_WEB_LINE = "Zotero's online service could not be reached or answered with an error, so nothing was imported. Try again later.";
const NO_FOLDER_NOTE = "The import stopped because of an unexpected error (NoPrivateFolderError); resume the batch to continue.";

let tmp: string;
let temp: OwnTempPlace;
let lib: Library;
let ring: KeyRing;
let repo: Repo;
let handle: IndexHandle;
let agent: MockAgent;
let bulk: BulkImport;
let secrets: ReturnType<typeof useMemorySecrets>;
let closed = false;
const releases: Array<() => void> = [];

function deps(): Deps {
  return { clock: () => new Date(), deviceId: "dev-A", hostname: "host-A", pid: process.pid, isPidAlive: () => true, appConfigDir: join(tmp, "config"), settleMs: 0, setInterval: () => ({}), clearInterval: () => {} };
}
const importDeps = () => ({ repo, http: new HttpClient({ libraryRoot: lib.root, dispatcher: agent, sleep: async () => {}, maxRetries: 0 }), index: handle });

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr826-import-"));
  temp = ownTempPlace(tmp);
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  handle = new IndexHandle(lib.root);
  repo = await openTestRepo(lib, ring, { scryptN: FAST, actor: "tester", index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
  agent = new MockAgent();
  agent.disableNetConnect();
  bulk = createBulkImport(importDeps());
  secrets = useMemorySecrets();
  seams.stores = 0;
  seams.shredded = [];
  closed = false;
});
afterEach(async () => {
  for (const r of releases.splice(0)) r();
  seams.beforeStore = undefined;
  seams.beforeRm = undefined;
  seams.beforePrivate = undefined;
  seams.beforeMkdir = undefined;
  seams.afterMkdir = undefined;
  seams.beforeLstat = undefined;
  seams.afterUnpack = undefined;
  seams.destroying = false;
  for (const k of Object.keys(bulkSpaceSeams) as Array<keyof typeof bulkSpaceSeams>) delete bulkSpaceSeams[k];
  workingCopySeams.locationEnv = undefined;
  secrets.restore();
  await agent.close();
  handle.close();
  if (!closed) await lib.close();
  ring.clear();
  temp.restore();
  await rm(tmp, { recursive: true, force: true });
});
afterAll(async () => {
  await shutdownExtractors();
});

// ---------- helpers ----------

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  releases.push(open);
  return { open, opened };
}
async function until(fn: () => boolean | Promise<boolean>, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}
const encrypted = async (more = "") => (await repo.createProject({ name: `Enc${Math.random().toString(36).slice(2, 7)}`, governanceYaml: gov("required", more), encryption: { enabled: true, passphrase: "pw" } })).project;
const open = async () => (await repo.createProject({ name: `Open${Math.random().toString(36).slice(2, 7)}`, governanceYaml: gov("optional"), encryption: { enabled: false } })).project;
const marked = async (title: string, mark: string, pad = 0) => Buffer.concat([await buildPdf({ title, lines: [title] }), Buffer.from(`\n% ${mark}\n${pad ? `% ${"x".repeat(pad)}\n` : ""}`)]);

const tidy = (rel: string) =>
  rel
    .replace(/ao-copies-\d+-[0-9a-z]+-[0-9A-Za-z]{6}/gu, "<private>")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu, "<id>")
    .replace(/zip-\d+/gu, "zip-<n>");
/** Every file under the library's folder that holds a mark in the clear. */
const inLibrary = async () => (await readable(lib.root, MARKS)).map(tidy);
/** The same under the test's temporary place (the private folder is in it). */
const inPrivate = async () => (await readable(temp.dir, MARKS)).map(tidy);
/** The entries of this app's private folder that are a batch's (a folder, or the empty file that holds a place). */
const privateBatches = () => (existsSync(temp.copies()) ? readdirSync(temp.copies()).filter((n) => n.startsWith("batch-")) : []);
const libraryBatches = () => (existsSync(join(lib.root, ".tmp")) ? readdirSync(join(lib.root, ".tmp")).filter((n) => n.startsWith("batch-")) : []);
const batchNames = (set: Set<string>) => [...set].filter((n) => n.startsWith("batch-"));
const placeOf = (path: string): "held" | "folder" | "none" | "other" => {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (!st) return "none";
  if (st.isDirectory()) return "folder";
  return st.isFile() && st.size === 0 ? "held" : "other";
};

/** What was readable where, each time the work removed something of a work folder or stored something. */
function watch() {
  const seen = { library: new Set<string>(), private: new Set<string>(), modes: new Set<number>() };
  const look = async () => {
    for (const f of await inLibrary()) seen.library.add(f);
    for (const f of await inPrivate()) seen.private.add(f);
    for (const n of privateBatches()) {
      const st = lstatSync(join(temp.copies(), n), { throwIfNoEntry: false });
      if (st?.isDirectory()) seen.modes.add(st.mode & 0o777);
    }
  };
  seams.beforeRm = async (path) => {
    if (path.includes("batch-")) await look();
  };
  seams.beforeStore = look;
  return seen;
}

/** A batch's folder in its project ("imports/batch-0001"). */
const dirOf = async (projectId: string, batchId: string) => `imports/batch-${String((await bulk.listBatches(projectId)).find((b) => b.batchId === batchId)!.number).padStart(4, "0")}`;
const notesOf = async (projectId: string, batchId: string) => (await bulk.batchReport(projectId, batchId)).notes;
const assetCounts = async (projectId: string) => (await Promise.all(repo.listSourceIds(projectId).map((id) => repo.getSource(projectId, id)))).map((sf) => sf.assets.length).sort();

/** A ZIP of two marked PDFs at `<tmp>/src/x.zip`. */
async function twoEntryZip(dir = "src"): Promise<string> {
  await mkdir(join(tmp, dir), { recursive: true });
  const path = join(tmp, dir, "x.zip");
  await writeFile(path, buildZip([{ name: "a.pdf", data: await marked("First notes", M1) }, { name: "b.pdf", data: await marked("Second notes", M2) }]));
  return path;
}
/** A Zotero data folder whose database holds DB_MARK in a table no import reads. */
async function zoteroFolder(pad = 0): Promise<string> {
  const dataDir = join(tmp, "Zotero");
  const fx = buildZoteroFixture(dataDir, { pdf: await marked("Okafor", "storage", pad), linkedPdf: await marked("Adebayo", "linked"), linkedDir: join(tmp, "Elsewhere") });
  const db = new Database(fx.db);
  try {
    db.exec(`CREATE TABLE fr826 (t TEXT); INSERT INTO fr826 VALUES ('${DB_MARK}')`);
  } finally {
    db.close();
  }
  return dataDir;
}
async function calibreFolder(): Promise<string> {
  const dir = join(tmp, "Calibre");
  const fx = buildCalibreLibrary(dir, { pdf: await marked("Feeding the City", "calibre") });
  const db = new Database(fx.db);
  try {
    db.exec(`CREATE TABLE fr826 (t TEXT); INSERT INTO fr826 VALUES ('${DB_MARK}')`);
  } finally {
    db.close();
  }
  return dir;
}
/** A Zotero Web library of `n` articles, each with a marked PDF. */
async function zoteroWeb(n: number) {
  const z = new FakeZotero();
  await setSecret("zotero-api-key", z.key);
  const atts: string[] = [];
  for (let i = 1; i <= n; i++) {
    const item = z.addItem("user:42", { itemType: "journalArticle", title: `Article ${i}` });
    atts.push(z.addItem("user:42", { itemType: "attachment", contentType: "application/pdf", filename: `file-${i}.pdf` }, { parent: item, file: { bytes: await marked(`Article ${i}`, `${WEB_MARK}-${i}`) } }));
  }
  return { z, atts, options: { libraryType: "user" as const, libraryId: "42", dispatcher: z.agent, sleep: async () => {} } };
}

// ---------- 1 ----------

describe("FR-826 (3): an import into an encrypted project keeps its readable copies in the private folder, never under the library", () => {
  let restoreNet: () => void;
  beforeAll(() => {
    restoreNet = guardNetwork();
  });
  afterAll(() => {
    restoreNet();
  });

  const runs: Array<[string, (projectId: string) => Promise<BatchHandle>, RegExp]> = [
    ["a ZIP", async (id) => bulk.startBatch(id, zipAdapter(await twoEntryZip())), /^<private>\/batch-<id>\/zip-<n>\/[ab]\.pdf$/u],
    [
      "a folder with a ZIP",
      async (id) => {
        await twoEntryZip();
        return bulk.startBatch(id, folderAdapter(join(tmp, "src")));
      },
      /^<private>\/batch-<id>\/zip-<n>\/[ab]\.pdf$/u,
    ],
    ["Zotero Web", async (id) => startZoteroWebImport(importDeps(), id, (await zoteroWeb(2)).options), /^<private>\/batch-<id>\/zotero-web\/[A-Z0-9]+\/file-\d\.pdf$/u],
    ["Zotero on this computer", async (id) => bulk.startBatch(id, zoteroLocalAdapter(await zoteroFolder())), /^<private>\/batch-<id>\/zotero[^/]*\/zotero\.sqlite/u],
    ["Calibre", async (id) => bulk.startBatch(id, calibreAdapter(await calibreFolder())), /^<private>\/batch-<id>\/[^/]+\/metadata\.db/u],
  ];
  for (const [what, start, where] of runs) {
    it(`1. ${what}: nothing readable under the library while the import runs; the copies are in the private folder (0700), and gone at its end`, async () => {
      const p = await encrypted();
      const seen = watch();
      const h = await start(p.id);
      const r = await h.done;
      expect(r.state).toBe("finished");
      expect(repo.listSourceIds(p.id).length).toBeGreaterThan(0);
      expect([...seen.library]).toEqual([]);
      expect(seen.private.size).toBeGreaterThan(0);
      for (const f of seen.private) expect(f).toMatch(where);
      expect([...seen.modes]).toEqual([0o700]);
      expect(lstatSync(temp.copies()).mode & 0o777).toBe(0o700);
      expect(await inLibrary()).toEqual([]);
      expect(await inPrivate()).toEqual([]);
      expect([privateBatches(), libraryBatches()]).toEqual([[], []]);
      expect([batchNames(activeTemp), batchNames(heldTemp)]).toEqual([[], []]);
    });
  }

  const scans: Array<[string, () => Promise<ImportSourceAdapter>, RegExp]> = [
    ["a ZIP", async () => zipAdapter(await twoEntryZip()), /^<private>\/batch-dry-<id>\/zip-<n>\/[ab]\.pdf$/u],
    ["Zotero on this computer", async () => zoteroLocalAdapter(await zoteroFolder()), /^<private>\/batch-dry-<id>\/zotero[^/]*\/zotero\.sqlite/u],
  ];
  for (const [what, adapter, where] of scans) {
    it(`1. the trial scan of ${what}: the same`, async () => {
      const p = await encrypted();
      const seen = watch();
      const summary = await bulk.dryRun(p.id, await adapter());
      expect(summary.items).toBeGreaterThan(0);
      expect([...seen.library]).toEqual([]);
      expect(seen.private.size).toBeGreaterThan(0);
      for (const f of seen.private) expect(f).toMatch(where);
      expect([...seen.modes]).toEqual([0o700]);
      expect(await inLibrary()).toEqual([]);
      expect(await inPrivate()).toEqual([]);
      expect([privateBatches(), libraryBatches()]).toEqual([[], []]);
      expect(repo.listSourceIds(p.id)).toEqual([]);
    });
  }
});

// ---------- 2 ----------

describe("FR-826 (3): a lock during such an import", () => {
  it("2a. the work folder in use (held at a store): when lockProject has returned nothing is readable in either place; then no name is held; unlocked and resumed, every entry is in once", async () => {
    const p = await encrypted();
    const zip = await twoEntryZip();
    const atStore = gate();
    const go = gate();
    seams.beforeStore = async (n) => {
      if (n !== 1) return;
      atStore.open();
      await go.opened;
    };
    const h = await bulk.startBatch(p.id, zipAdapter(zip));
    await atStore.opened;
    const place = join(temp.copies(), `batch-${h.batchId}`);
    expect(placeOf(place)).toBe("folder");
    expect(await inLibrary()).toEqual([]);
    expect(await inPrivate()).toEqual(["<private>/batch-<id>/zip-<n>/a.pdf", "<private>/batch-<id>/zip-<n>/b.pdf"]);
    const locking = repo.lockProject(p.id);
    // Checked before anything else runs: the lock's own step removed the folder; an empty file holds its place.
    expect(placeOf(place)).toBe("held");
    expect(readdirSync(lib.root).includes(".tmp") ? libraryBatches() : []).toEqual([]);
    expect(await inPrivate()).toEqual([]);
    expect(await inLibrary()).toEqual([]);
    await locking;
    go.open();
    const r = await h.done;
    expect([r.state, r.counts.failed]).toEqual(["failed", 0]);
    expect(placeOf(place)).toBe("none");
    expect([batchNames(activeTemp), batchNames(heldTemp), privateBatches(), libraryBatches()]).toEqual([[], [], [], []]);

    await repo.unlockProject(p.id, "pw");
    const again = await (await bulk.resumeBatch(p.id, h.batchId, zipAdapter(zip))).done;
    expect([again.state, again.counts.failed]).toEqual(["finished", 0]);
    expect(await assetCounts(p.id)).toEqual([1, 1]);
    expect([await inLibrary(), await inPrivate(), privateBatches()]).toEqual([[], [], []]);
  });

  it("2b. an unpacking in flight: the place is held until it has answered, nothing readable in either place; then no name is held; unlocked and resumed, every entry is in once", async () => {
    const p = await encrypted();
    await twoEntryZip();
    const unpacking = gate();
    const letGo = gate();
    let held = false;
    bulkSpaceSeams.freeSpace = async (dir) => {
      if (!held && basename(dir).startsWith("batch-")) {
        held = true;
        unpacking.open();
        await letGo.opened;
      }
      return Number.MAX_SAFE_INTEGER;
    };
    const h = await bulk.startBatch(p.id, folderAdapter(join(tmp, "src")));
    await unpacking.opened;
    const place = join(temp.copies(), `batch-${h.batchId}`);
    expect(placeOf(place)).toBe("folder");
    void repo.lockProject(p.id);
    expect(placeOf(place)).toBe("held");
    expect([await inLibrary(), await inPrivate()]).toEqual([[], []]);
    const r = await h.done;
    expect([r.state, r.counts.failed]).toEqual(["failed", 0]);
    expect(placeOf(place)).toBe("held"); // the unpacking has not answered
    expect(batchNames(heldTemp)).toEqual([`batch-${h.batchId}`]);
    letGo.open();
    await until(() => batchNames(heldTemp).length === 0);
    expect(placeOf(place)).toBe("none");
    expect([await inLibrary(), await inPrivate(), privateBatches(), libraryBatches(), batchNames(activeTemp)]).toEqual([[], [], [], [], []]);

    await repo.unlockProject(p.id, "pw");
    // (From a copy of the folder: the first one still has the given-up read outstanding.)
    await twoEntryZip("src2");
    const again = await (await bulk.resumeBatch(p.id, h.batchId, folderAdapter(join(tmp, "src2")))).done;
    expect([again.state, again.counts.failed]).toEqual(["finished", 0]);
    expect(await assetCounts(p.id)).toEqual([1, 1]);
    expect([await inLibrary(), await inPrivate(), privateBatches()]).toEqual([[], [], []]);
  });

  it("2c. while the private folder is looked for: nothing was made and no name is held, before and after the late answer; unlocked and resumed, every entry is in once", async () => {
    const p = await encrypted();
    const zip = await twoEntryZip();
    const asked = gate();
    const answer = gate();
    let first = true;
    seams.beforePrivate = async () => {
      if (!first) return;
      first = false;
      asked.open();
      await answer.opened;
    };
    const h = await bulk.startBatch(p.id, zipAdapter(zip));
    const which = await Promise.race([asked.opened.then(() => "asked" as const), h.done.then(() => "ended" as const)]);
    expect(which).toBe("asked"); // (an import that never asks for the private folder ends here)
    await repo.lockProject(p.id);
    expect([batchNames(activeTemp), batchNames(heldTemp), libraryBatches(), privateBatches()]).toEqual([[], [], [], []]);
    answer.open();
    const r = await h.done;
    expect([r.state, r.counts.failed]).toEqual(["failed", 0]);
    expect([batchNames(activeTemp), batchNames(heldTemp), libraryBatches(), privateBatches()]).toEqual([[], [], [], []]);
    expect([await inLibrary(), await inPrivate()]).toEqual([[], []]);

    await repo.unlockProject(p.id, "pw");
    const again = await (await bulk.resumeBatch(p.id, h.batchId, zipAdapter(zip))).done;
    expect([again.state, again.counts.failed]).toEqual(["finished", 0]);
    expect(await assetCounts(p.id)).toEqual([1, 1]);
  });

  // What these two hold is the outcome. The run's own checks of the lock where it looks at its work folder (and where a
  // file of it is missing) make no difference a test can see at these moments: the run ends at the lock before them.
  for (const when of ["before", "during"] as const) {
    it(`2e. the work folder taken by a lock between two entries, ${when} the run's next look at it: the run ends as at a lock, never as stopped for a file not found; unlocked and resumed, every entry is in once (FR-1206)`, async () => {
      const p = await encrypted();
      const [a, b] = [await marked("First notes", M1), await marked("Second notes", M2)];
      let looks = 0;
      let locking: Promise<void> | undefined;
      // Where the work folder is once the lock's own step has run. Kept and compared after the run: the run does not
      // hear of what is thrown inside its look at the folder.
      let placeAtLock: string | undefined;
      /** A source of the ZIP kind: both entries unpacked, the work folder asked for again between the two. */
      const adapter = (lockNow: boolean): ImportSourceAdapter => ({
        kind: "zip",
        location: "synthetic-fr1206.zip",
        roots: [],
        async *scan(_signal, ctx): AsyncGenerator<ScanItem> {
          const work = await ctx!.workDir();
          const dir = join(work, "zip-1");
          await mkdir(dir);
          await writeFile(join(dir, "a.pdf"), a);
          await writeFile(join(dir, "b.pdf"), b);
          yield { key: "synthetic-fr1206.zip!/a.pdf", files: [{ path: join(dir, "a.pdf"), mime: "application/pdf", bytes: a.length }] };
          if (lockNow && when === "before") await repo.lockProject(p.id);
          if (lockNow && when === "during") {
            seams.beforeLstat = async (path) => {
              if (path !== work) return;
              seams.beforeLstat = undefined;
              looks++;
              // Not awaited: the lock's own step has removed the folder, and the look that was asked for goes on.
              locking = repo.lockProject(p.id);
              placeAtLock = placeOf(work);
            };
          }
          await ctx!.workDir();
          yield { key: "synthetic-fr1206.zip!/b.pdf", files: [{ path: join(dir, "b.pdf"), mime: "application/pdf", bytes: b.length }] };
        },
      });
      const h = await bulk.startBatch(p.id, adapter(true));
      const r = await h.done;
      await locking;
      expect(looks).toBe(when === "during" ? 1 : 0);
      expect(placeAtLock).toBe(when === "during" ? "held" : undefined);
      expect(repo.isUnlocked(p.id)).toBe(false);
      expect([r.state, r.counts.failed]).toEqual(["failed", 0]);
      expect([batchNames(activeTemp), batchNames(heldTemp), privateBatches(), libraryBatches()]).toEqual([[], [], [], []]);
      expect([await inLibrary(), await inPrivate()]).toEqual([[], []]);

      await repo.unlockProject(p.id, "pw");
      // A run stopped by the lock has no note; one stopped for its folder would say that a file was not found.
      expect(await notesOf(p.id, h.batchId)).toEqual([]);
      expect(repo.listSourceIds(p.id)).toHaveLength(1);
      const again = await (await bulk.resumeBatch(p.id, h.batchId, adapter(false))).done;
      expect([again.state, again.counts.failed]).toEqual(["finished", 0]);
      expect(await assetCounts(p.id)).toEqual([1, 1]);
      expect([await inLibrary(), await inPrivate(), privateBatches()]).toEqual([[], [], []]);
    });
  }

  it("2d. the trial scan, locked while the private folder is looked for: the locked refusal, and nothing made or held", async () => {
    const p = await encrypted();
    const zip = await twoEntryZip();
    const asked = gate();
    const answer = gate();
    seams.beforePrivate = async () => {
      asked.open();
      await answer.opened;
    };
    const dry = bulk.dryRun(p.id, zipAdapter(zip));
    dry.catch(() => {});
    await asked.opened;
    await repo.lockProject(p.id);
    answer.open();
    await expect(dry).rejects.toMatchObject({ kind: "locked", reason: "The project is locked. Unlock it, then try again." });
    expect([batchNames(activeTemp), batchNames(heldTemp), libraryBatches(), privateBatches()]).toEqual([[], [], [], []]);
  });
});

// ---------- 3 ----------

describe("FR-826 (3): each disk is asked only for what goes there", () => {
  it("3. two disks: a Zotero import whose files fit on the library's disk but not on this computer's starts and ends; the database copy asks this computer's disk for itself and the margin only", async () => {
    const p = await encrypted();
    const dataDir = await zoteroFolder(900_000);
    const db = await zoteroCopyBytes(dataDir);
    bulkSpaceSeams.minMargin = 1000;
    bulkSpaceSeams.fileMargin = 100;
    bulkSpaceSeams.anotherDisk = () => true;
    let libraryFree = Number.MAX_SAFE_INTEGER;
    let computerFree = Number.MAX_SAFE_INTEGER;
    const under = (dir: string, root: string) => dir === root || dir.startsWith(`${root}/`);
    const freeOf = async (dir: string) => (under(dir, temp.dir) ? computerFree : under(dir, lib.root) ? libraryFree : Number.MAX_SAFE_INTEGER);
    bulkSpaceSeams.freeSpace = freeOf;
    const asked: string[] = [];
    const adapter = () =>
      zoteroLocalAdapter(dataDir, {
        freeSpace: async (dir) => {
          asked.push(dir);
          return freeOf(dir);
        },
      });
    const first = await bulk.dryRun(p.id, adapter());
    const files = first.copyBytes!;
    expect(files).toBeGreaterThan(900_000);
    // The library's disk: room for the files and their margin, not for the database copy as well.
    libraryFree = files + Math.ceil(files / 10) + Math.floor(db / 2);
    // This computer's disk: room for the database copy and the margin, not for the files.
    computerFree = db + 1000 + 500;
    expect(computerFree).toBeLessThan(files);

    const scan = await bulk.dryRun(p.id, adapter());
    expect(scan.spaceWarning).toBeUndefined();
    asked.length = 0;
    const h = await bulk.startBatch(p.id, adapter());
    const r = await h.done;
    expect([r.state, r.counts.failed]).toEqual(["finished", 0]);
    expect(repo.listSourceIds(p.id).length).toBeGreaterThan(0);
    expect(asked.length).toBeGreaterThan(0);
    for (const dir of asked) expect(under(dir, temp.copies())).toBe(true);
  });

  it("3b. one disk (the same seams, the two places on one disk): the database copy is counted on the library's disk, as before", async () => {
    const p = await encrypted();
    const dataDir = await zoteroFolder(900_000);
    const db = await zoteroCopyBytes(dataDir);
    bulkSpaceSeams.minMargin = 1000;
    bulkSpaceSeams.fileMargin = 100;
    bulkSpaceSeams.anotherDisk = () => false;
    let free = Number.MAX_SAFE_INTEGER;
    bulkSpaceSeams.freeSpace = async () => free;
    const adapter = () => zoteroLocalAdapter(dataDir, { freeSpace: async () => free });
    const first = await bulk.dryRun(p.id, adapter());
    const files = first.copyBytes!;
    free = files + Math.ceil(files / 10) + Math.floor(db / 2);
    const scan = await bulk.dryRun(p.id, adapter());
    expect(scan.spaceWarning).toMatch(/^This import needs about .* a working copy of the Zotero database, and room the library keeps free to work\), but only /u);
    await expect(bulk.startBatch(p.id, adapter())).rejects.toMatchObject({ reason: scan.spaceWarning });
  });
});

// ---------- 4, 5 ----------

describe("FR-826 (3): no private folder can be made (the temporary place lies inside the library)", () => {
  const insideLibrary = () => {
    const place = join(lib.root, ".tmp", "temporary");
    mkdirSync(place, { recursive: true });
    process.env.TMPDIR = place;
  };

  it("4. a ZIP import stops, resumable, with the note of an unexpected error, and never writes a readable copy in the library", async () => {
    const p = await encrypted();
    const zip = await twoEntryZip();
    insideLibrary();
    const seen = watch();
    const h = await bulk.startBatch(p.id, zipAdapter(zip));
    const r = await h.done;
    expect([r.state, r.counts.failed]).toEqual(["failed", 0]);
    expect([...seen.library]).toEqual([]);
    expect(await inLibrary()).toEqual([]);
    expect(libraryBatches()).toEqual([]);
    expect(repo.listSourceIds(p.id)).toEqual([]);
    expect(await notesOf(p.id, h.batchId)).toEqual([NO_FOLDER_NOTE]);
    expect(batchNames(activeTemp)).toEqual([]);

    // With a temporary place outside the library again, the batch is resumed and comes in.
    process.env.TMPDIR = temp.dir;
    const again = await (await bulk.resumeBatch(p.id, h.batchId, zipAdapter(zip))).done;
    expect([again.state, again.counts.failed]).toEqual(["finished", 0]);
    expect(await assetCounts(p.id)).toEqual([1, 1]);
    expect(await notesOf(p.id, h.batchId)).not.toContain(NO_FOLDER_NOTE);
  });

  for (const [what, adapter] of [
    ["Zotero on this computer", async () => zoteroLocalAdapter(await zoteroFolder())],
    ["Calibre", async () => calibreAdapter(await calibreFolder())],
  ] as Array<[string, () => Promise<ImportSourceAdapter>]>) {
    it(`4c. ${what}: the import stops with the same note; nothing is failed as "missing or damaged", and no copy of the database is in the library`, async () => {
      const p = await encrypted();
      const a = await adapter();
      insideLibrary();
      const seen = watch();
      const h = await bulk.startBatch(p.id, a);
      const r = await h.done;
      expect([r.state, r.counts.failed, r.counts.items]).toEqual(["failed", 0, 0]);
      expect(await notesOf(p.id, h.batchId)).toEqual([NO_FOLDER_NOTE]);
      const report = await bulk.batchReport(p.id, h.batchId);
      expect(JSON.stringify([report, await readJournal(repo, p.id, await dirOf(p.id, h.batchId))])).not.toMatch(/missing or damaged/u);
      expect([[...seen.library], await inLibrary(), libraryBatches()]).toEqual([[], [], []]);
      expect(repo.listSourceIds(p.id)).toEqual([]);
    });
  }

  it("4b. the trial scan of a ZIP fails in the same state, writes nothing readable in the library, and its error names no place", async () => {
    const p = await encrypted();
    const zip = await twoEntryZip();
    insideLibrary();
    const seen = watch();
    const err = await bulk.dryRun(p.id, zipAdapter(zip)).then(
      () => undefined,
      (e: unknown) => e as Error,
    );
    expect(err?.name).toBe("NoPrivateFolderError");
    expect((err as { code?: unknown }).code).toBeUndefined();
    expect(String(err?.message)).toBe("the job failed");
    expect([...seen.library]).toEqual([]);
    expect([await inLibrary(), libraryBatches()]).toEqual([[], []]);
  });

  it("5. an import that needs no work folder (a folder without ZIPs, a BibTeX file) still finishes in that state", async () => {
    const p = await encrypted();
    await mkdir(join(tmp, "plain"), { recursive: true });
    await writeFile(join(tmp, "plain", "a.pdf"), await marked("First notes", M1));
    await writeFile(join(tmp, "refs.bib"), "@article{okafor2024,\n  title = {Feeding the City},\n  author = {Okafor, Ngozi},\n  year = {2024}\n}\n");
    insideLibrary();
    const folder = await (await bulk.startBatch(p.id, folderAdapter(join(tmp, "plain")))).done;
    expect([folder.state, folder.counts.failed]).toEqual(["finished", 0]);
    const bib = await (await bulk.startBatch(p.id, bibtexAdapter(join(tmp, "refs.bib")))).done;
    expect([bib.state, bib.counts.failed]).toEqual(["finished", 0]);
    expect(await assetCounts(p.id)).toEqual([0, 1]);
    const summary = await bulk.dryRun(p.id, folderAdapter(join(tmp, "plain")));
    expect(summary.items).toBe(1);
    expect(libraryBatches()).toEqual([]);
  });
});

// ---------- 6 ----------

describe("FR-826 (3): in the private place a stored entry's copy goes at once", () => {
  for (const destroying of [false, true]) {
    it(`6. ${destroying ? "with a destruction in progress in the project it is overwritten first" : "it is gone before the next item is stored"}`, async () => {
      const p = await encrypted();
      const zip = await twoEntryZip();
      seams.destroying = destroying;
      let atSecond: string[] | undefined;
      seams.beforeStore = async (n) => {
        if (n === 2) atSecond = await inPrivate();
      };
      const r = await (await bulk.startBatch(p.id, zipAdapter(zip))).done;
      expect([r.state, r.counts.failed]).toEqual(["finished", 0]);
      expect(atSecond).toEqual(["<private>/batch-<id>/zip-<n>/b.pdf"]);
      expect(seams.shredded.map((f) => tidy(f).replace(/^.*<private>/u, "<private>"))).toEqual(destroying ? ["<private>/batch-<id>/zip-<n>/a.pdf", "<private>/batch-<id>/zip-<n>/b.pdf"] : []);
      expect(await inLibrary()).toEqual([]);
    });
  }
});

describe("FR-826 (3): only a work folder directly in the private folder is served", () => {
  it("6b. a stored file in a folder two levels below the private folder is left alone; one level below, it is removed", async () => {
    const p = await encrypted();
    const priv = await privateFolder(lib.root);
    const direct = join(priv, "batch-synthetic");
    const deeper = join(priv, "another-job", "batch-synthetic");
    mkdirSync(deeper, { recursive: true });
    mkdirSync(direct);
    writeFileSync(join(deeper, "a.pdf"), HELD_MARK);
    writeFileSync(join(direct, "a.pdf"), HELD_MARK);
    await dropStoredCopies({ root: lib.root, projectId: p.id, work: deeper, paths: [join(deeper, "a.pdf")] });
    await dropStoredCopies({ root: lib.root, projectId: p.id, work: direct, paths: [join(direct, "a.pdf")] });
    expect([existsSync(join(deeper, "a.pdf")), existsSync(join(direct, "a.pdf"))]).toEqual([true, false]);
  });
});

// ---------- 7 ----------

describe("FR-826 (3): a source's link into a private folder of the app is refused like a file of the library", () => {
  /** A readable copy another job of the app keeps in the private folder, and its folder. */
  async function anotherJobsCopy(): Promise<{ file: string; folder: string }> {
    const folder = join(await privateFolder(lib.root), "find-fr826");
    mkdirSync(folder, { mode: 0o700 });
    const file = join(folder, "held.pdf");
    writeFileSync(file, await marked("Held elsewhere", HELD_MARK));
    return { file, folder };
  }

  it("7a. a link in a folder source, its folder approved: not imported; the report says it is the library's own", async () => {
    const p = await encrypted();
    const { file, folder } = await anotherJobsCopy();
    await mkdir(join(tmp, "src"), { recursive: true });
    await writeFile(join(tmp, "src", "a.pdf"), await marked("First notes", M1));
    symlinkSync(file, join(tmp, "src", "link.pdf"));
    const scan = await bulk.dryRun(p.id, folderAdapter(join(tmp, "src")), { approveOutside: { folders: [folder] } });
    expect(scan.unreadable).toEqual([{ path: "link.pdf", reason: IN_LIBRARY_TEXT.file }]);
    const h = await bulk.startBatch(p.id, folderAdapter(join(tmp, "src")), { approveOutside: { folders: [folder] } });
    const r = await h.done;
    expect([r.state, r.counts.created + r.counts.needsReview, r.counts.failed]).toEqual(["finished", 1, 1]);
    expect(await assetCounts(p.id)).toEqual([1]);
    const lines = await readJournal(repo, p.id, await dirOf(p.id, h.batchId));
    expect(lines.filter((l) => l.outcome === "failed").map((l) => l.reason)).toEqual([IN_LIBRARY_TEXT.file]);
    expect(existsSync(file)).toBe(true);
  });

  // Each kind whose run writes its files into the work folder: the condition holds for every one of them.
  for (const kind of ["zip", "folder", "zotero-web"] as const) {
    it(`7c. a file a source of the kind ${kind} names as linked in place, lying in this run's own work folder: not exempt as the run's own; not imported, with the words of a file inside the library (FR-1206)`, async () => {
      const p = await encrypted();
      const [own, linked] = [await marked("First notes", M1), await marked("Second notes", M2)];
      const location = kind === "folder" ? join(tmp, "src-fr1206") : "synthetic-fr1206-link";
      if (kind === "folder") await mkdir(location, { recursive: true });
      /** A source of that kind, made by hand, that names a second file in the work folder as a link. */
      const adapter: ImportSourceAdapter = {
        kind,
        location,
        roots: [],
        async *scan(_signal, ctx): AsyncGenerator<ScanItem> {
          const dir = join(await ctx!.workDir(), "zip-1");
          await mkdir(dir);
          await writeFile(join(dir, "a.pdf"), own);
          await writeFile(join(dir, "b.pdf"), linked);
          yield { key: "synthetic-fr1206-link!/a.pdf", files: [{ path: join(dir, "a.pdf"), mime: "application/pdf", bytes: own.length }] };
          yield { key: "synthetic-fr1206-link!/b.pdf", files: [{ path: join(dir, "b.pdf"), mime: "application/pdf", bytes: linked.length, link: true }] };
        },
      };
      const h = await bulk.startBatch(p.id, adapter, { approveOutside: { folders: [await privateFolder(lib.root)] } });
      const r = await h.done;
      expect([r.state, r.counts.created + r.counts.needsReview, r.counts.failed]).toEqual(["finished", 1, 1]);
      expect(await assetCounts(p.id)).toEqual([1]);
      const lines = await readJournal(repo, p.id, await dirOf(p.id, h.batchId));
      expect(lines.filter((l) => l.outcome === "failed").map((l) => [l.key, l.reason])).toEqual([["synthetic-fr1206-link!/b.pdf", IN_LIBRARY_TEXT.file]]);
      expect([await inLibrary(), await inPrivate(), privateBatches()]).toEqual([[], [], []]);
    });
  }

  it("7b. a BibTeX file field, its folder approved: the record comes in without the file, with the note of a file inside the library", async () => {
    const p = await encrypted();
    const { file, folder } = await anotherJobsCopy();
    await writeFile(join(tmp, "refs.bib"), `@article{okafor2024,\n  title = {Feeding the City},\n  author = {Okafor, Ngozi},\n  year = {2024},\n  file = {${file}}\n}\n`);
    const h = await bulk.startBatch(p.id, bibtexAdapter(join(tmp, "refs.bib")), { approveOutside: { folders: [folder] } });
    const r = await h.done;
    expect([r.state, r.counts.failed]).toEqual(["finished", 0]);
    expect(await assetCounts(p.id)).toEqual([0]);
    const lines = await readJournal(repo, p.id, await dirOf(p.id, h.batchId));
    expect(JSON.stringify(lines)).toContain("attached file is inside this library's own folder and was not imported");
    expect(existsSync(file)).toBe(true);
  });
});

// ---------- 8 ----------

describe("FR-826 (3): the system clears the temporary place under an import: the batch's condition, never an item's", () => {
  let restoreNet: () => void;
  beforeAll(() => {
    restoreNet = guardNetwork();
  });
  afterAll(() => {
    restoreNet();
  });
  const paused = async (projectId: string, batchId: string) => (await bulk.listBatches(projectId)).find((b) => b.batchId === batchId)?.state === "paused";
  const clearTemporaryPlace = () => rm(temp.copies(), { recursive: true, force: true });

  it("8a. paused between two entries of a ZIP: the run stops (not finished, nothing failed); resumed, every entry is in once", async () => {
    const p = await encrypted();
    const zip = await twoEntryZip();
    let h!: BatchHandle;
    const started = gate();
    seams.beforeStore = async (n) => {
      await started.opened;
      if (n === 1) h.pause();
    };
    h = await bulk.startBatch(p.id, zipAdapter(zip));
    started.open();
    await until(() => paused(p.id, h.batchId));
    expect(repo.listSourceIds(p.id)).toHaveLength(1);
    await clearTemporaryPlace();
    h.resume();
    const r = await h.done;
    expect([r.state, r.counts.failed]).toEqual(["failed", 0]);
    expect(await notesOf(p.id, h.batchId)).toEqual([NOT_FOUND_NOTE]);
    expect(repo.listSourceIds(p.id)).toHaveLength(1);

    const again = await (await bulk.resumeBatch(p.id, h.batchId, zipAdapter(zip))).done;
    expect([again.state, again.counts.failed, again.counts.created + again.counts.needsReview]).toEqual(["finished", 0, 2]);
    expect(await assetCounts(p.id)).toEqual([1, 1]);
    expect([await inLibrary(), await inPrivate(), privateBatches()]).toEqual([[], [], []]);
  });

  it("8b. during an unpacking: the run stops, and no line says that the archive could not be read; resumed, every entry is in once", async () => {
    const p = await encrypted();
    await twoEntryZip();
    const unpacking = gate();
    const letGo = gate();
    let held = false;
    bulkSpaceSeams.freeSpace = async (dir) => {
      if (!held && basename(dir).startsWith("batch-")) {
        held = true;
        unpacking.open();
        await letGo.opened;
      }
      return Number.MAX_SAFE_INTEGER;
    };
    const h = await bulk.startBatch(p.id, folderAdapter(join(tmp, "src")));
    await unpacking.opened;
    await clearTemporaryPlace();
    letGo.open();
    const r = await h.done;
    expect([r.state, r.counts.failed, r.counts.items]).toEqual(["failed", 0, 0]);
    const report = await bulk.batchReport(p.id, h.batchId);
    expect(report.notes).toEqual([NOT_FOUND_NOTE]);
    expect(JSON.stringify([report, await readJournal(repo, p.id, await dirOf(p.id, h.batchId))])).not.toMatch(/could not be read/u);

    const again = await (await bulk.resumeBatch(p.id, h.batchId, folderAdapter(join(tmp, "src")))).done;
    expect([again.state, again.counts.failed]).toEqual(["finished", 0]);
    expect(await assetCounts(p.id)).toEqual([1, 1]);
  });

  it("8c. between two items of a Zotero Web import with files: the run stops, and no item is stored without its file; resumed, both are in with their files", async () => {
    const p = await encrypted();
    const { options } = await zoteroWeb(2);
    const h = await startZoteroWebImport(importDeps(), p.id, options);
    void (async () => {
      for await (const e of h.progress) {
        if (e.current !== undefined) {
          h.pause();
          break;
        }
      }
    })();
    await until(() => paused(p.id, h.batchId));
    expect(await assetCounts(p.id)).toEqual([1]);
    await clearTemporaryPlace();
    h.resume();
    const r = await h.done;
    expect([r.state, r.counts.failed]).toEqual(["failed", 0]);
    expect(await notesOf(p.id, h.batchId)).toEqual([NOT_FOUND_NOTE]);
    expect(await assetCounts(p.id)).toEqual([1]);

    const again = await (await startZoteroWebImport(importDeps(), p.id, options)).done;
    expect([again.state, again.counts.failed]).toEqual(["finished", 0]);
    expect(await assetCounts(p.id)).toEqual([1, 1]);
  });

  it("8d. after an item's file was downloaded and before it is stored (Zotero Web): the run stops; the item is neither failed nor stored without its file", async () => {
    const p = await encrypted();
    const { options } = await zoteroWeb(1);
    // The run asks for the room on the library's disk once the item's file is downloaded and read, before it is stored.
    let cleared = false;
    bulkSpaceSeams.freeSpace = async () => {
      if (!cleared) {
        cleared = true;
        await clearTemporaryPlace();
      }
      return Number.MAX_SAFE_INTEGER;
    };
    const h = await startZoteroWebImport(importDeps(), p.id, options);
    const r = await h.done;
    expect(cleared).toBe(true);
    expect([r.state, r.counts.failed, r.counts.created + r.counts.needsReview]).toEqual(["failed", 0, 0]);
    expect(await notesOf(p.id, h.batchId)).toEqual([NOT_FOUND_NOTE]);
    expect(await assetCounts(p.id)).toEqual([]);

    delete bulkSpaceSeams.freeSpace;
    const again = await (await startZoteroWebImport(importDeps(), p.id, options)).done;
    expect([again.state, again.counts.failed]).toEqual(["finished", 0]);
    expect(await assetCounts(p.id)).toEqual([1]);
  });

  it("8f. after an entry was unpacked and before its item is read: the run stops; the item is not failed as a missing file", async () => {
    const p = await encrypted();
    const pdf = await marked("First notes", M1);
    const adapter: ImportSourceAdapter = {
      kind: "zip",
      location: "synthetic-fr826-8f.zip",
      roots: [],
      async *scan(_signal, ctx): AsyncGenerator<ScanItem> {
        const dir = join(await ctx!.workDir(), "zip-1");
        await mkdir(dir);
        const path = join(dir, "a.pdf");
        await writeFile(path, pdf);
        await clearTemporaryPlace();
        yield { key: "synthetic-fr826-8f.zip!/a.pdf", files: [{ path, mime: "application/pdf", bytes: pdf.length }] };
      },
    };
    const h = await bulk.startBatch(p.id, adapter);
    const r = await h.done;
    expect([r.state, r.counts.failed, r.counts.items]).toEqual(["failed", 0, 0]);
    expect(await notesOf(p.id, h.batchId)).toEqual([NOT_FOUND_NOTE]);
    expect(repo.listSourceIds(p.id)).toEqual([]);
  });

  it("8g. a Zotero Web download that cannot be written because its own folder is gone: the run stops; the item is neither failed nor stored without its file", async () => {
    const p = await encrypted();
    const { options } = await zoteroWeb(1);
    // The folder of the attached file was just made; the download into it follows.
    let cleared = false;
    seams.afterMkdir = async (path) => {
      if (!cleared && /[\\/]zotero-web[\\/][A-Z0-9]+$/u.test(path)) {
        cleared = true;
        await clearTemporaryPlace();
      }
    };
    const h = await startZoteroWebImport(importDeps(), p.id, options);
    const r = await h.done;
    expect(cleared).toBe(true);
    expect([r.state, r.counts.failed, r.counts.created + r.counts.needsReview]).toEqual(["failed", 0, 0]);
    expect(await notesOf(p.id, h.batchId)).toEqual([NOT_FOUND_NOTE]);
    expect(await assetCounts(p.id)).toEqual([]);

    seams.afterMkdir = undefined;
    const again = await (await startZoteroWebImport(importDeps(), p.id, options)).done;
    expect([again.state, again.counts.failed]).toEqual(["finished", 0]);
    expect(await assetCounts(p.id)).toEqual([1]);
  });

  it("8h. the private folder is no longer closed to others between the choice of the place and its first use: the run stops and unpacks nothing there; resumed, every entry is in once", async () => {
    const p = await encrypted();
    const zip = await twoEntryZip();
    let old: string | undefined;
    seams.beforePrivate = async () => {
      // Asked a second time (the first answer chose the place): the folder chosen is not safe any more.
      if (old === undefined && existsSync(temp.copies())) {
        old = temp.copies();
        chmodSync(old, 0o755);
      }
    };
    const seen = watch();
    const h = await bulk.startBatch(p.id, zipAdapter(zip));
    const r = await h.done;
    expect(old).toBeDefined();
    expect([r.state, r.counts.failed, r.counts.items]).toEqual(["failed", 0, 0]);
    expect(await notesOf(p.id, h.batchId)).toEqual([NOT_FOUND_NOTE]);
    expect(readdirSync(old!)).toEqual([]);
    expect([[...seen.private], [...seen.library]]).toEqual([[], []]);
    expect(batchNames(activeTemp)).toEqual([]);

    seams.beforePrivate = undefined;
    const again = await (await bulk.resumeBatch(p.id, h.batchId, zipAdapter(zip))).done;
    expect([again.state, again.counts.failed]).toEqual(["finished", 0]);
    expect(await assetCounts(p.id)).toEqual([1, 1]);
  });

  it("8i. the private folder removed in the moment the work folder is made: the run stops, and no folder above the work folder is made again", async () => {
    const p = await encrypted();
    const zip = await twoEntryZip();
    let old: string | undefined;
    seams.beforeMkdir = async (path) => {
      if (old === undefined && basename(path).startsWith("batch-") && path.startsWith(temp.dir)) {
        old = temp.copies();
        await clearTemporaryPlace();
      }
    };
    const h = await bulk.startBatch(p.id, zipAdapter(zip));
    const r = await h.done;
    expect(old).toBeDefined();
    expect([r.state, r.counts.failed, r.counts.items]).toEqual(["failed", 0, 0]);
    expect(await notesOf(p.id, h.batchId)).toEqual([NOT_FOUND_NOTE]);
    expect(existsSync(old!)).toBe(false);
    expect(await inPrivate()).toEqual([]);
  });
});

// ---------- 8, the trial scan ----------

describe("FR-826 (3): a trial scan whose work folder is gone answers as a trial scan did before: a summary in the words it had, never a new error", () => {
  let restoreNet: () => void;
  beforeAll(() => {
    restoreNet = guardNetwork();
  });
  afterAll(() => {
    restoreNet();
  });
  const clearTemporaryPlace = () => rm(temp.copies(), { recursive: true, force: true });
  const reasons = (s: { unreadable: Array<{ reason: string }> }) => s.unreadable.map((u) => u.reason);

  it("8e. the private folder gone during an unpacking, and still gone at the next archive: each archive has the line it had, and the scan answers", async () => {
    const p = await encrypted();
    await twoEntryZip();
    await writeFile(join(tmp, "src", "y.zip"), buildZip([{ name: "c.pdf", data: await marked("Third notes", M1) }]));
    const unpacking = gate();
    const letGo = gate();
    let held = false;
    bulkSpaceSeams.freeSpace = async (dir) => {
      if (!held && basename(dir).startsWith("batch-dry-")) {
        held = true;
        unpacking.open();
        await letGo.opened;
      }
      return Number.MAX_SAFE_INTEGER;
    };
    const dry = bulk.dryRun(p.id, folderAdapter(join(tmp, "src")));
    dry.catch(() => {});
    await unpacking.opened;
    await clearTemporaryPlace();
    letGo.open();
    const summary = await dry;
    expect(held).toBe(true);
    expect([summary.items, reasons(summary)]).toEqual([2, [ARCHIVE_LINE, ARCHIVE_LINE]]);
    expect(batchNames(activeTemp)).toEqual([]);
    expect([await inLibrary(), await inPrivate(), privateBatches()]).toEqual([[], [], []]);
  });

  for (const kind of ["encrypted", "not encrypted"] as const) {
    it(`8j. a project that is ${kind}: an unpacked entry that is gone before it is read is passed over, as before`, async () => {
      const p = kind === "encrypted" ? await encrypted() : await open();
      const zip = await twoEntryZip();
      let removed = false;
      seams.afterUnpack = async (dest) => {
        removed = true;
        await rm(join(dest, "b.pdf"), { force: true });
      };
      const summary = await bulk.dryRun(p.id, zipAdapter(zip));
      expect(removed).toBe(true);
      expect([summary.items, summary.unreadable]).toEqual([1, []]);
      expect(batchNames(activeTemp)).toEqual([]);
    });
  }

  const sources: Array<[string, () => Promise<ImportSourceAdapter>, string]> = [
    ["a ZIP", async () => zipAdapter(await twoEntryZip()), ARCHIVE_LINE],
    ["Zotero on this computer", async () => zoteroLocalAdapter(await zoteroFolder()), ZOTERO_LINE],
    ["Calibre", async () => calibreAdapter(await calibreFolder()), CALIBRE_LINE],
    ["Zotero Web", async () => zoteroWebAdapter((await zoteroWeb(1)).options), ZOTERO_WEB_LINE],
  ];
  for (const [what, adapter, line] of sources) {
    it(`8k. ${what}: the private folder cleared between the choice of the place and its first use: the source's own line, and the scan answers`, async () => {
      const p = await encrypted();
      const a = await adapter();
      let cleared = false;
      seams.beforePrivate = async () => {
        // Asked a second time (the first answer chose the place).
        if (!cleared && existsSync(temp.copies())) {
          cleared = true;
          await clearTemporaryPlace();
        }
      };
      const summary = await bulk.dryRun(p.id, a);
      expect(cleared).toBe(true);
      expect(reasons(summary)).toEqual([line]);
      expect(batchNames(activeTemp)).toEqual([]);
      expect([await inLibrary(), await inPrivate(), privateBatches()]).toEqual([[], [], []]);
    });
  }
});

// ---------- 9 ----------

describe("FR-826 (3): the private folder is the app's own", () => {
  it("9. a run that ends after the library was closed leaves nothing in the private folder", async () => {
    const p = await encrypted();
    const zip = await twoEntryZip();
    const atStore = gate();
    const go = gate();
    seams.beforeStore = async (n) => {
      if (n !== 1) return;
      atStore.open();
      await go.opened;
    };
    const h = await bulk.startBatch(p.id, zipAdapter(zip));
    await atStore.opened;
    expect(await inPrivate()).toHaveLength(2);
    const closing = lib.close();
    closed = true;
    go.open();
    await h.done;
    await closing;
    expect(await inPrivate()).toEqual([]);
    expect(privateBatches()).toEqual([]);
    expect([batchNames(activeTemp), batchNames(heldTemp)]).toEqual([[], []]);
    expect(await inLibrary()).toEqual([]);
  });
});

// ---------- 10 ----------

describe("FR-826 (3): where nothing changes", () => {
  it("10a. a project that is not encrypted: `<library>/.tmp/batch-<id>` as before, and no private folder is made for it", async () => {
    const p = await open();
    const zip = await twoEntryZip();
    const seen = watch();
    const h = await bulk.startBatch(p.id, zipAdapter(zip));
    const r = await h.done;
    expect([r.state, r.counts.failed]).toEqual(["finished", 0]);
    // (The stored files of a project that is not encrypted are readable too: only the work folder is looked at.)
    const work = (set: Set<string>) => [...set].filter((f) => f.startsWith(".tmp/")).sort();
    expect(work(seen.library)).toEqual([".tmp/batch-<id>/zip-<n>/a.pdf", ".tmp/batch-<id>/zip-<n>/b.pdf"]);
    expect([...seen.private]).toEqual([]);
    expect(existsSync(temp.copies())).toBe(false);
    expect(libraryBatches()).toEqual([]);
    const scanSeen = watch();
    await bulk.dryRun(p.id, zipAdapter(zip));
    expect(work(scanSeen.library)).toEqual([".tmp/batch-dry-<id>/zip-<n>/a.pdf", ".tmp/batch-dry-<id>/zip-<n>/b.pdf"]);
    expect(existsSync(temp.copies())).toBe(false);
  });

  it("10b. an encrypted project whose rules leave out this computer, its library on a drive (the owner's open question): in the library's folder as before, and removed by the lock", async () => {
    const mount = (path: string, over: Partial<MountInfo> = {}): MountInfo => ({ path, removable: false, network: false, ...over });
    const env: LocationEnv = { homeDir: "/home/person", platform: "linux", mounts: [mount("/"), mount(temp.dir.replace(/\/temporary$/u, ""), { removable: true })], mountsKnown: true };
    workingCopySeams.locationEnv = env;
    const p = await encrypted("residency:\n  allowed: [removable, network]\n");
    const zip = await twoEntryZip();
    const atStore = gate();
    const go = gate();
    seams.beforeStore = async (n) => {
      if (n !== 1) return;
      atStore.open();
      await go.opened;
    };
    const h = await bulk.startBatch(p.id, zipAdapter(zip));
    await atStore.opened;
    expect(await inLibrary()).toEqual([".tmp/batch-<id>/zip-<n>/a.pdf", ".tmp/batch-<id>/zip-<n>/b.pdf"]);
    expect(await inPrivate()).toEqual([]);
    const place = join(lib.root, ".tmp", `batch-${h.batchId}`);
    const locking = repo.lockProject(p.id);
    expect(placeOf(place)).toBe("held");
    expect(await inLibrary()).toEqual([]);
    await locking;
    go.open();
    const r = await h.done;
    expect([r.state, r.counts.failed]).toEqual(["failed", 0]);
    expect([libraryBatches(), privateBatches(), batchNames(heldTemp)]).toEqual([[], [], []]);
  });
});

// ---------- 11 ----------

describe("FR-826 (3): no path of the private folder gets out", () => {
  /** An archive-like source whose scan fails with a system error that names a file in the work folder. */
  const failing = (): ImportSourceAdapter => ({
    kind: "zip",
    location: "synthetic-fr826.zip",
    roots: [],
    async *scan(_signal, ctx): AsyncGenerator<ScanItem> {
      const path = join(await ctx!.workDir(), "zip-1", "notes.pdf");
      throw Object.assign(new Error(`EIO: i/o error, open '${path}'`), { code: "EIO", errno: -5, syscall: "open", path });
    },
  });

  it("11. a stopped batch's record, journal, report and audit log, and a failed trial scan's error, hold no private path", async () => {
    const p = await encrypted();
    const debug: string[] = [];
    const logged = createBulkImport({ ...importDeps(), debug: (n) => void debug.push(n) });
    const h = await logged.startBatch(p.id, failing());
    const r = await h.done;
    expect(r.state).toBe("failed");
    const report = await bulk.batchReport(p.id, h.batchId);
    expect(report.notes).toEqual(["The import stopped because the disk reported an error; check the disk and resume the batch to continue."]);
    const record = await readBatchAt(repo, p.id, basename(await dirOf(p.id, h.batchId)));
    expect(record?.stopCause).toBe("EIO");
    const audit = await repo.readAudit(p.id, { limit: 200 });
    const kept = JSON.stringify([record, await readJournal(repo, p.id, await dirOf(p.id, h.batchId)), report, audit, debug]);
    expect(kept).not.toMatch(/ao-copies-/u);
    expect(kept).not.toContain(temp.dir);

    const err = await bulk.dryRun(p.id, failing()).then(
      () => undefined,
      (e: unknown) => e as NodeJS.ErrnoException,
    );
    expect(err?.code).toBe("EIO");
    expect(`${err?.message}\n${err?.stack}\n${String(err?.path)}`).not.toMatch(/ao-copies-/u);
    expect(err?.message).toBe("EIO: i/o error, open '<path>'");
    expect(err?.path).toBeUndefined();
  });
});
