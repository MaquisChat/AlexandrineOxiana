/**
 * FR-837 (Ruling R896 1a, 1b, 1d, 1e): Bulk Import removes a stored item's own working copies at once.
 *
 * An archive's entries are unpacked into `<library>/.tmp/batch-<id>/zip-<n>/` and Zotero Web downloads into
 * `.tmp/batch-<id>/zotero-web/<key>/`; before FR-837 they stayed until the scan moved past the archive, or until the batch
 * ended. Now, as soon as an item's store has gone through, its files that lie in the batch's own work folder are removed
 * (overwritten first when a destruction of what was stored is in progress at that moment). A folder batch's own files
 * and a linked file are the person's, outside the library: they are never touched.
 *
 * The run is held at a single store (`createSourceRefusing`, before or after the real one) through a wrapper of the
 * repository module; the group store (`createSourcesRefusing`) is passed through.
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { link, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { MockAgent } from "undici";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { beforeAll, onTestFinished } from "vitest";
import type { Project, SourceFile } from "@ao/core";
import { buildCameraTiff, buildPdf, buildZip } from "../../../../../tests/fixtures/generate.mjs";
import { KeyRing } from "../../crypto/keys.js";
import type { Deps } from "../../deps.js";
import { shutdownExtractors } from "../../extract/index.js";
import { IndexHandle } from "../../index/db.js";
import { createIndexSink } from "../../index/sink.js";
import { createLibrary, type Library } from "../../library.js";
import { HttpClient } from "../../lookup/index.js";
import type { Repo } from "../../repo/repo.js";
import type { SourceInputFile } from "../../repo/sources.js";
import { openTestRepo } from "../../repo/testing.js";
import { destroyRaw, retentionSeams } from "../../retention.js";
import { setSecret } from "../../secrets.js";
import { useMemorySecrets } from "../../secrets-testing.js";
import { ZOTERO_STORAGE_HOSTS, startZoteroWebImport } from "../zotero-web.js";
import { createBulkImport, folderAdapter, zipAdapter, type BulkImport } from "./index.js";
import type { ImportSourceAdapter, ScanItem } from "./index.js";
import { referenceMetadata } from "../refman.js";
import { FakeZotero, guardNetwork } from "../../../tests/zotero/fake-zotero.js";
import { shredSeams } from "../../fs/shred.js";
import { stat } from "node:fs/promises";
import Database from "better-sqlite3";
import { rememberApprovedFolders } from "../approved-folders.js";
import { zoteroLocalAdapter } from "../zotero-local.js";
import { buildZoteroFixture } from "../../../tests/fixtures/zotero/build-fixture.mjs";
import { serialStore } from "../project-queue.js";
import { SourceAbandonedError, SourceFolderNotAnsweringError, noteAbandonedRead, sourceReadsOutstandingUnder } from "../../fs/source-stop.js";
import type { AuditEvent } from "@ao/core";
import { KeyWipedError } from "../../crypto/format.js";
import { LookupCancelledError } from "../../lookup/index.js";
import { LibraryClosedError, ProjectLockedError, RecoveryPendingError } from "../../repo/errors.js";
import { readJournal } from "./batch.js";
import { failedReason } from "./run.js";
import { ownTempPlace, type OwnTempPlace } from "../../working-copies-testing.js";
import type { BatchHandle } from "./index.js";

const hooks = vi.hoisted(() => ({
  /** Single stores so far (1-based in the hooks). */
  calls: 0,
  /** Awaited before the n-th single store, with its files. */
  before: undefined as undefined | ((n: number, inputs: Array<{ path: string }>) => Promise<void>),
  /** Awaited after the n-th single store has gone through (before the run goes on), with what it stored. */
  after: undefined as undefined | ((n: number, sf: SourceFile) => Promise<void>),
  /** Group stores so far. */
  groups: 0,
  /** FR-849: awaited after a group store has gone through (before the run goes on). */
  afterGroup: undefined as undefined | (() => Promise<void> | void),
  /** FR-856: a group store throws what this gives, instead of storing. */
  groupThrows: undefined as undefined | (() => unknown),
  /** FR-856: a merge's governed change (`importChange`, op `import.merge`) runs through this (`go` runs the real one). */
  merge: undefined as undefined | ((go: () => Promise<unknown>) => Promise<unknown>),
}));
vi.mock("../../repo/repo.js", async (orig) => {
  const real = await orig<typeof import("../../repo/repo.js")>();
  return {
    ...real,
    createSourceRefusing: async (...a: Parameters<typeof real.createSourceRefusing>) => {
      const n = ++hooks.calls;
      await hooks.before?.(n, a[3] as SourceInputFile[]);
      const sf = await real.createSourceRefusing(...a);
      await hooks.after?.(n, sf);
      return sf;
    },
    importChange: (async (...a: Parameters<typeof real.importChange>) => {
      const hook = hooks.merge;
      if (hook && (a[4] as { op?: string } | undefined)?.op === "import.merge") return hook(() => real.importChange(...a));
      return real.importChange(...a);
    }) as typeof real.importChange,
    createSourcesRefusing: async (...a: Parameters<typeof real.createSourcesRefusing>) => {
      hooks.groups++;
      if (hooks.groupThrows) throw hooks.groupThrows();
      const out = await real.createSourcesRefusing(...a);
      await hooks.afterGroup?.();
      return out;
    },
  };
});
const fsHooks = vi.hoisted(() => ({
  /** A removal (`fs/promises` rm) of a path this matches fails (as EACCES would); counted. */
  rmFails: undefined as undefined | ((path: string) => boolean),
  failedRms: 0,
  /** FR-849: the paths of the removals that failed (an entry's file may be tried again once its item's outcome is final). */
  failedPaths: new Set<string>(),
  /** FR-849: awaited before each removal (`rm`), with its path. */
  beforeRm: undefined as undefined | ((path: string) => Promise<void>),
  /** FR-849: told after a folder is made (`mkdir`), with its path. */
  onMkdir: undefined as undefined | ((path: string) => void),
  /** FR-849 (Ruling R918 5): told of each realpath, lstat, stat, open and rm, with its path. */
  onCall: undefined as undefined | ((op: string, path: string) => void),
  /** FR-849 (Ruling R920 3): a realpath of a path this matches fails (as EIO would); the matcher decides how often. */
  realpathFails: undefined as undefined | ((path: string) => boolean),
  /** FR-856: awaited before each realpath, with its path. */
  beforeRealpath: undefined as undefined | ((path: string) => Promise<void>),
}));
vi.mock("node:fs/promises", async (orig) => {
  const real = await orig<typeof import("node:fs/promises")>();
  const rm = (async (path: unknown, ...rest: unknown[]) => {
    fsHooks.onCall?.("rm", String(path));
    await fsHooks.beforeRm?.(String(path));
    if (fsHooks.rmFails?.(String(path))) {
      fsHooks.failedRms++;
      fsHooks.failedPaths.add(String(path));
      throw Object.assign(new Error("EACCES: permission denied, rm"), { code: "EACCES" });
    }
    return (real.rm as (...a: unknown[]) => Promise<void>)(path, ...rest);
  }) as typeof real.rm;
  const told =
    <T>(op: string, fn: T): T =>
    ((path: unknown, ...rest: unknown[]) => {
      fsHooks.onCall?.(op, String(path));
      return (fn as (...a: unknown[]) => unknown)(path, ...rest);
    }) as T;
  const realpath = told("realpath", (async (path: unknown, ...rest: unknown[]) => {
    await fsHooks.beforeRealpath?.(String(path));
    if (fsHooks.realpathFails?.(String(path))) throw Object.assign(new Error("EIO: i/o error, realpath"), { code: "EIO" });
    return (real.realpath as (...a: unknown[]) => Promise<unknown>)(path, ...rest);
  }) as typeof real.realpath);
  const lstat = told("lstat", real.lstat);
  const stat = told("stat", real.stat);
  const open = told("open", real.open);
  const mkdir = (async (path: unknown, ...rest: unknown[]) => {
    const out = await (real.mkdir as (...a: unknown[]) => Promise<unknown>)(path, ...rest);
    fsHooks.onMkdir?.(String(path));
    return out;
  }) as typeof real.mkdir;
  const over = { rm, realpath, lstat, stat, open, mkdir };
  return { ...real, default: { ...real, ...over }, ...over };
});

const FAST = 2 ** 10;
const GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
captureMethods: [manual_upload, zotero_import]
processing:
  metadata_lookup: []
`;
const MARKS = ["FR837-entry-one-Hq3Vx7", "FR837-entry-two-Pw8Lc2", "FR837-entry-three-Tn5Rb9"] as const;

let tmp: string;
/** FR-826: the test's own temporary place; the app's private folder is made in it. */
let temp: OwnTempPlace;
let lib: Library;
let ring: KeyRing;
let repo: Repo;
let handle: IndexHandle;
let agent: MockAgent;
let bulk: BulkImport;
let secrets: ReturnType<typeof useMemorySecrets>;
/** Lets go of what a test held back (at its end, whatever happened). */
const releases: Array<() => void> = [];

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

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr837-bulk-"));
  temp = ownTempPlace(tmp);
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  handle = new IndexHandle(lib.root);
  repo = await openTestRepo(lib, ring, { scryptN: FAST, actor: "tester", index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
  agent = new MockAgent();
  agent.disableNetConnect();
  bulk = createBulkImport({ repo, http: new HttpClient({ libraryRoot: lib.root, dispatcher: agent, sleep: async () => {}, maxRetries: 0 }), index: handle });
  secrets = useMemorySecrets();
  hooks.calls = 0;
  hooks.groups = 0;
});
afterEach(async () => {
  for (const r of releases.splice(0)) r();
  hooks.before = undefined;
  hooks.after = undefined;
  hooks.afterGroup = undefined;
  hooks.groupThrows = undefined;
  hooks.merge = undefined;
  fsHooks.beforeRealpath = undefined;
  fsHooks.rmFails = undefined;
  fsHooks.failedRms = 0;
  fsHooks.failedPaths.clear();
  fsHooks.beforeRm = undefined;
  fsHooks.onMkdir = undefined;
  fsHooks.onCall = undefined;
  fsHooks.realpathFails = undefined;
  shredSeams.failFor = undefined;
  retentionSeams.betweenPlanAndChange = undefined;
  secrets.restore();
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

// ---------- helpers ----------

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  releases.push(open);
  return { open, opened };
}

async function until(fn: () => boolean | Promise<boolean>, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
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

const tmpDir = () => join(lib.root, ".tmp");

/**
 * Every file under `<library>/.tmp` whose bytes hold `mark`; and, FR-826, under the app's private folder, where the work
 * folder of an import into an encrypted project lies ("<private>/...").
 */
async function inTmp(mark: string): Promise<string[]> {
  const found: string[] = [];
  for (const rel of await walk(tmpDir())) {
    const b = await readFile(join(tmpDir(), rel)).catch(() => null);
    if (b?.includes(mark)) found.push(rel);
  }
  for (const rel of await walk(temp.copies())) {
    const b = await readFile(join(temp.copies(), rel)).catch(() => null);
    if (b?.includes(mark)) found.push(`<private>/${rel}`);
  }
  return found.sort();
}

/** The `batch-*` entries of both places. */
const batchDirs = async () => [...(await readdir(tmpDir()).catch(() => [] as string[])), ...(await readdir(temp.copies()).catch(() => [] as string[]))].filter((n) => n.startsWith("batch-"));

/** A hard link (outside the library) to `path`: an overwrite in place shows through it, an unlink does not. */
async function linkTo(path: string): Promise<{ link: string; size: number; bytes: Buffer }> {
  const into = join(tmp, "links", randomUUID());
  await mkdir(into, { recursive: true });
  const l = join(into, "copy");
  await link(path, l);
  const bytes = await readFile(l);
  return { link: l, size: bytes.length, bytes };
}
/** The linked file holds only zeros, over its full length. */
const zeroed = async (l: { link: string; size: number }) => {
  const b = await readFile(l.link);
  return b.length === l.size && l.size > 0 && b.every((x) => x === 0);
};
const intact = async (l: { link: string; bytes: Buffer }) => (await readFile(l.link)).equals(l.bytes);

const project = async (): Promise<Project> =>
  (await repo.createProject({ name: `P${Math.random().toString(36).slice(2, 7)}`, governanceYaml: GOV, encryption: { enabled: false } })).project;

const marked = async (title: string, mark: string) => Buffer.concat([await buildPdf({ title, lines: [title] }), Buffer.from(`\n% ${mark}\n`)]);

/** An archive of three PDF entries, each holding its own mark. */
async function threeEntryZip(): Promise<string> {
  const src = join(tmp, "src");
  await mkdir(src, { recursive: true });
  const zip = join(src, "x.zip");
  await writeFile(
    zip,
    buildZip([
      { name: "one.pdf", data: await marked("Entry one", MARKS[0]) },
      { name: "two.pdf", data: await marked("Entry two", MARKS[1]) },
      { name: "three.pdf", data: await marked("Entry three", MARKS[2]) },
    ]),
  );
  return zip;
}

const markOf = async (path: string): Promise<string> => {
  const b = await readFile(path);
  return MARKS.find((m) => b.includes(m))!;
};
const originalOf = (sf: SourceFile) => sf.assets.find((a) => a.role === "original")!;

// ---------- 1a: an archive's entries ----------

describe("FR-837 (R896 1a): an unpacked archive entry goes as soon as its item is stored", () => {
  it("A1. three entries, the batch held at the third entry's store: the first two entries' unpacked files no longer exist; the third's still does; with no destruction near, the first one was unlinked, not overwritten (a hard link still reads its bytes)", async () => {
    const p = await project();
    const zip = await threeEntryZip();
    const seen: Array<{ path: string; mark: string }> = [];
    let first: Awaited<ReturnType<typeof linkTo>> | undefined;
    const atThird = gate();
    const go = gate();
    hooks.before = async (n, inputs) => {
      const path = inputs[0]!.path;
      seen.push({ path, mark: await markOf(path) });
      if (n === 1) first = await linkTo(path);
      if (n === 3) {
        atThird.open();
        await go.opened;
      }
    };
    const h = await bulk.startBatch(p.id, zipAdapter(zip));
    await atThird.opened;
    expect(seen).toHaveLength(3);
    expect(seen.map((s) => existsSync(s.path))).toEqual([false, false, true]);
    expect(await inTmp(seen[0]!.mark)).toEqual([]);
    expect(await inTmp(seen[1]!.mark)).toEqual([]);
    expect(await inTmp(seen[2]!.mark)).toEqual([expect.stringMatching(/^batch-[^/]+\/zip-\d+\/[a-z]+\.pdf$/u)]);
    expect(await intact(first!)).toBe(true);
    go.open();
    const r = await h.done;
    expect(r.state).toBe("finished");
    expect(r.counts.created + r.counts.needsReview).toBe(3);
    expect(await batchDirs()).toEqual([]);
  });

  it("A2. the batch held at a later entry, destroyRaw of the first entry's asset: when it has returned, no file under .tmp holds the first entry's bytes", async () => {
    const p = await project();
    const zip = await threeEntryZip();
    let stored: SourceFile | undefined;
    let mark = "";
    const atLater = gate();
    const go = gate();
    hooks.before = async (n, inputs) => {
      if (n === 1) mark = await markOf(inputs[0]!.path);
      if (n === 3) {
        atLater.open();
        await go.opened;
      }
    };
    hooks.after = async (n, sf) => {
      if (n === 1) stored = sf;
    };
    const h = await bulk.startBatch(p.id, zipAdapter(zip));
    await atLater.opened;
    await destroyRaw(repo, p.id, [originalOf(stored!).id], "tester");
    expect(await inTmp(mark)).toEqual([]);
    expect(await batchDirs()).toHaveLength(1); // the batch still runs, its work folder still there
    go.open();
    expect((await h.done).state).toBe("finished");
  });
});

// ---------- 1e: a destruction in progress at the moment of the removal ----------

describe("FR-837 (R896 1e): the removal overwrites when a destruction of what was stored is in progress", () => {
  it("E1. the first entry's store has gone through; a destruction of its asset is planned and held before its change: the removal overwrites the unpacked file (a hard link taken beforehand reads zeros over its full length)", async () => {
    const p = await project();
    const zip = await threeEntryZip();
    let unpacked: Awaited<ReturnType<typeof linkTo>> | undefined;
    let path = "";
    const planned = gate();
    const change = gate();
    retentionSeams.betweenPlanAndChange = async () => {
      planned.open();
      await change.opened;
    };
    let destroying: Promise<unknown> | undefined;
    const atSecond = gate();
    const go = gate();
    hooks.before = async (n, inputs) => {
      if (n === 1) {
        path = inputs[0]!.path;
        unpacked = await linkTo(path);
      }
      if (n === 2) {
        atSecond.open();
        await go.opened;
      }
    };
    hooks.after = async (n, sf) => {
      if (n !== 1) return;
      destroying = destroyRaw(repo, p.id, [originalOf(sf).id], "tester").then(
        (v) => v,
        (e: unknown) => e,
      );
      await planned.opened;
    };
    const h = await bulk.startBatch(p.id, zipAdapter(zip));
    await atSecond.opened;
    expect(existsSync(path)).toBe(false);
    expect(await zeroed(unpacked!)).toBe(true);
    change.open();
    expect(await destroying).toMatchObject({ certificate: expect.anything() });
    go.open();
    expect((await h.done).state).toBe("finished");
  });

  const E2 = "E2 (Ruling A). a destruction in progress in the SAME project, of ANOTHER source's file (not what was stored): the unpacked file is overwritten (a hard link taken beforehand reads zeros over its full length)";
  const E3 = "E3 (Ruling A). a destruction in progress in ANOTHER project of the same library: the unpacked file is unlinked, not overwritten (its hard link still reads its bytes)";
  for (const where of ["same", "other"] as const) {
    it(where === "same" ? E2 : E3, async () => {
      const p = await project();
      const q = where === "same" ? p : await project();
      const otherFile = join(tmp, "other.pdf");
      await writeFile(otherFile, await marked("Other", "FR837-other-Kd2Wq6"));
      const other = await repo.createSource(
        q.id,
        {
          projectIds: [q.id],
          type: "article-journal",
          title: { variants: [{ lang: "en", kind: "original", value: "Other" }] },
          creators: [],
          identifiers: {},
          caseAttributes: {},
          availability: { status: "available" },
          collectionIds: [],
          tagIds: [],
          participantIds: [],
        },
        [{ path: otherFile, role: "original", handling: "copy" }],
        { provenance: { captureMethod: "manual_upload", capturedAt: new Date().toISOString(), tool: { name: "test", version: "1" }, fileHashes: {}, legal: { status: "public", basis: "test basis" }, identifiable: false } },
      );
      const zip = await threeEntryZip();
      let unpacked: Awaited<ReturnType<typeof linkTo>> | undefined;
      let path = "";
      const planned = gate();
      const change = gate();
      retentionSeams.betweenPlanAndChange = async () => {
        planned.open();
        await change.opened;
      };
      let destroying: Promise<unknown> | undefined;
      const atSecond = gate();
      const go = gate();
      hooks.before = async (n, inputs) => {
        if (n === 1) {
          path = inputs[0]!.path;
          unpacked = await linkTo(path);
        }
        if (n === 2) {
          atSecond.open();
          await go.opened;
        }
      };
      hooks.after = async (n) => {
        if (n !== 1) return;
        destroying = destroyRaw(repo, q.id, [originalOf(other).id], "tester").then(
          (v) => v,
          (e: unknown) => e,
        );
        await planned.opened;
      };
      const h = await bulk.startBatch(p.id, zipAdapter(zip));
      await atSecond.opened;
      expect(existsSync(path)).toBe(false);
      expect(await (where === "same" ? zeroed(unpacked!) : intact(unpacked!))).toBe(true);
      change.open();
      expect(await destroying).toMatchObject({ certificate: expect.anything() });
      go.open();
      expect((await h.done).state).toBe("finished");
    });
  }
});

// ---------- 1d: the person's own files ----------

describe("FR-837 (R896 1d): only a file inside the batch's own work folder is ever removed", () => {
  for (const handling of ["copy", "link"] as const) {
    it(`D1 (${handling}). a folder batch (with an archive in it, so its work folder exists): the folder's own files still exist with the same bytes after the import`, async () => {
      const p = await project();
      const src = join(tmp, `own-${handling}`);
      await mkdir(src, { recursive: true });
      const own = [join(src, "a.pdf"), join(src, "b.pdf")];
      await writeFile(own[0]!, await marked("Own a", `FR837-own-a-${handling}`));
      await writeFile(own[1]!, await marked("Own b", `FR837-own-b-${handling}`));
      await writeFile(join(src, "c.zip"), buildZip([{ name: "c.pdf", data: await marked("Entry c", "FR837-entry-c-Mz4Ya1") }]));
      const before = await Promise.all(own.map((f) => readFile(f)));
      const r = await (await bulk.startBatch(p.id, folderAdapter(src), handling === "link" ? { fileHandling: "link" } : {})).done;
      expect(r.state).toBe("finished");
      expect(r.counts.created + r.counts.needsReview).toBe(3);
      expect(await Promise.all(own.map((f) => readFile(f).catch(() => null)))).toEqual(before);
      if (handling === "link") {
        const linked = (await Promise.all(repo.listSourceIds(p.id).map((id) => repo.getSource(p.id, id)))).flatMap((s) => s.assets).filter((a) => a.linked);
        expect(linked).toHaveLength(2);
      }
    });
  }
});

// ---------- 1b: Zotero Web downloads ----------

describe("FR-837 (R896 1b): a stored group's Zotero Web downloads go as soon as the group is stored", () => {
  const API = "https://api.zotero.org";
  const STORAGE = `https://${ZOTERO_STORAGE_HOSTS[0]}`;
  const JSON_HEADERS = { "content-type": "application/json" };
  const ZMARK = "FR837-zotero-download-Gv7Jt3";

  it("Z1. an item stored in a group, then an item stored on its own (held at its store): the group's downloaded file is gone while the batch still runs", async () => {
    await setSecret("zotero-api-key", "AbCdEfGh0123456789zyxwvu");
    const p = await project();
    const pdf = await marked("Feeding the City", ZMARK);
    const tiffPath = join(tmp, "camera.tif");
    await buildCameraTiff(tiffPath);
    const att = (key: string, parentItem: string, contentType: string, filename: string) => ({
      key,
      version: 5,
      data: { key, version: 5, itemType: "attachment", parentItem, linkMode: "imported_file", contentType, filename, tags: [] },
    });
    const article = (key: string, title: string) => ({
      key,
      version: 5,
      data: { key, version: 5, itemType: "journalArticle", title, creators: [], date: "2024-03-15", tags: [], collections: [], relations: {} },
    });
    const items = [article("GRPITEM1", "Feeding the City"), att("GRPATT01", "GRPITEM1", "application/pdf", "okafor.pdf"), article("LOCITEM1", "Located photo"), att("LOCATT01", "LOCITEM1", "image/tiff", "c.tif")];
    agent
      .get(API)
      .intercept({ path: (p) => p.startsWith("/users/42/items?"), method: "GET" })
      .reply(() => ({ statusCode: 200, data: JSON.stringify(items), responseOptions: { headers: { ...JSON_HEADERS, "total-results": String(items.length), "last-modified-version": "40" } } }))
      .persist();
    agent.get(API).intercept({ path: (p) => p.startsWith("/users/42/collections?"), method: "GET" }).reply(200, "[]", { headers: { ...JSON_HEADERS, "total-results": "0" } }).persist();
    agent.get(API).intercept({ path: "/users/42/settings/tagColors", method: "GET" }).reply(404, "Not found").persist();
    agent.get(API).intercept({ path: "/users/42/items/GRPATT01/file", method: "GET" }).reply(302, "", { headers: { location: `${STORAGE}/grp` } });
    agent.get(STORAGE).intercept({ path: "/grp", method: "GET" }).reply(200, pdf, { headers: { "content-type": "application/pdf", "content-length": String(pdf.length) } });
    agent.get(API).intercept({ path: "/users/42/items/LOCATT01/file", method: "GET" }).reply(302, "", { headers: { location: `${STORAGE}/loc` } });
    agent.get(STORAGE).intercept({ path: "/loc", method: "GET" }).reply(200, await readFile(tiffPath));

    const atSingle = gate();
    const go = gate();
    let downloadedAtStore: string[] | undefined;
    hooks.before = async () => {
      downloadedAtStore = await walk(tmpDir());
      atSingle.open();
      await go.opened;
    };
    const h = await startZoteroWebImport({ repo, http: new HttpClient({ libraryRoot: lib.root, dispatcher: agent, sleep: async () => {}, maxRetries: 0 }), index: handle }, p.id, {
      libraryType: "user",
      libraryId: "42",
      dispatcher: agent,
      sleep: async () => {},
    });
    await atSingle.opened;
    expect(hooks.groups).toBe(1);
    expect(repo.listSourceIds(p.id)).toHaveLength(1); // the group's item is stored
    expect(await batchDirs()).toHaveLength(1); // the batch still runs
    expect(downloadedAtStore!.some((f) => /^batch-[^/]+\/zotero-web\/LOCATT01\//u.test(f))).toBe(true); // the item in hand's own download is there
    expect(await inTmp(ZMARK)).toEqual([]);
    expect(downloadedAtStore!.filter((f) => f.includes("GRPATT01"))).toEqual([]);
    go.open();
    await h.done;
  });
});

// ---------- Ruling R906 1: a merge and an update drop their stored copies at once ----------

/** Unhandled rejections and uncaught exceptions while the test runs (listened for until it ends). */
function listenUnhandled(): unknown[] {
  const seen: unknown[] = [];
  const on = (e: unknown) => void seen.push(e);
  process.on("unhandledRejection", on);
  process.on("uncaughtException", on);
  onTestFinished(() => {
    process.off("unhandledRejection", on);
    process.off("uncaughtException", on);
  });
  return seen;
}

const DOI = "10.5555/ao.fr837.merge";

/** An existing source in `p` that a record with DOI below is merged into (no files). */
const existingByDoi = (p: Project) =>
  repo.createSource(
    p.id,
    {
      projectIds: [p.id],
      type: "article-journal",
      title: { variants: [{ lang: "en", kind: "original", value: "Merged here" }] },
      creators: [],
      identifiers: { doi: DOI },
      caseAttributes: {},
      availability: { status: "available" },
      collectionIds: [],
      tagIds: [],
      participantIds: [],
    },
    [],
    { provenance: { captureMethod: "manual_upload", capturedAt: new Date().toISOString(), tool: { name: "test", version: "1" }, fileHashes: {}, legal: { status: "public", basis: "test basis" }, identifiable: false } },
  );

interface Entry {
  name: string;
  bytes: Buffer;
  doi?: string;
  /** FR-849: the item's key (default: an archive entry's, `<archive>!/<name>`). */
  key?: string;
  /** FR-849: the folder under the work folder the file is written to (default `zip-1`). */
  dir?: string;
  /** FR-849: false gives the item no reference metadata. */
  meta?: false;
  /** FR-849: the item names the file of this earlier entry (nothing is written for it). */
  same?: string;
  /** FR-849 (Ruling R919 2): a second file of the item, written beside the first. */
  extra?: { name: string; bytes: Buffer };
  /** FR-856: the record's title (default: "Merged here" with a DOI, else "Entry <name>"). */
  title?: string;
  /** FR-856 (R928 fix rulings Part 4, F-2): the record's ISBNs. */
  isbn?: string[];
}
interface Seen {
  /** The entries' unpacked paths, by name. */
  paths: Map<string, string>;
  /** For each entry: whether each entry's unpacked file existed when the engine asked for the item AFTER it. */
  afterEach: Array<{ name: string; exists: Record<string, boolean> }>;
}
/**
 * An archive as the zip adapter gives it (kind "zip", keys "<archive>!/<entry>"): every entry is unpacked at once into
 * the batch's work folder (`zip-1/`), then yielded in order. `written` runs once every entry is unpacked; `before` runs
 * before each entry is yielded. After each yield (the engine done with that item), which unpacked files still exist is noted.
 */
function archiveOf(entries: Entry[], seen: Seen, hooksIn: { written?: () => Promise<void>; before?: (name: string) => Promise<void>; end?: () => Promise<void> } = {}): ImportSourceAdapter {
  return {
    kind: "zip",
    location: "synthetic-fr837-archive.zip",
    async *scan(_signal, ctx): AsyncGenerator<ScanItem> {
      const work = await ctx!.workDir();
      for (const e of entries) {
        if (e.same) {
          seen.paths.set(e.name, seen.paths.get(e.same)!);
          continue;
        }
        const dir = join(work, e.dir ?? "zip-1");
        await mkdir(dir, { recursive: true });
        const path = join(dir, e.name);
        await writeFile(path, e.bytes);
        seen.paths.set(e.name, path);
        if (e.extra) {
          await writeFile(join(dir, e.extra.name), e.extra.bytes);
          seen.paths.set(e.extra.name, join(dir, e.extra.name));
        }
      }
      await hooksIn.written?.();
      for (const e of entries) {
        await hooksIn.before?.(e.name);
        yield {
          key: e.key ?? `synthetic-fr837-archive.zip!/${e.name}`,
          files: [
            { path: seen.paths.get(e.name)!, mime: "application/pdf", bytes: e.bytes.length },
            ...(e.extra ? [{ path: seen.paths.get(e.extra.name)!, mime: "application/pdf", bytes: e.extra.bytes.length }] : []),
          ],
          ...(e.meta === false ? {} : { referenceMetadata: referenceMetadata({ type: "article-journal", title: e.title ?? (e.doi ? "Merged here" : `Entry ${e.name}`), ...(e.doi ? { doi: e.doi } : {}), ...(e.isbn ? { isbn: e.isbn } : {}), issued: "2020" }) }),
        };
        seen.afterEach.push({ name: e.name, exists: Object.fromEntries([...seen.paths].map(([n, p]) => [n, existsSync(p)])) });
      }
      await hooksIn.end?.();
    },
  };
}
const newSeen = (): Seen => ({ paths: new Map(), afterEach: [] });
const storedBytes = async (p: Project, sourceId: string) =>
  Promise.all((await repo.getSource(p.id, sourceId)).assets.filter((a) => a.role === "original").map((a) => readFile(join(lib.root, ...a.path.split("/")))));

describe("FR-837 (R906 1): an archive entry merged into an existing source leaves the work folder at once", () => {
  it("M1. an entry merged by DOI: its unpacked file is gone when the scan moves to the next entry (not only at the archive's end); the asset the merge stored is byte-identical to the entry", async () => {
    const p = await project();
    const target = await existingByDoi(p);
    const merged = await marked("Merged here", "FR837-merged-entry-Wb3Kd8");
    const next = await marked("Next entry", "FR837-next-entry-Lp6Qz2");
    const seen = newSeen();
    const h = await bulk.startBatch(p.id, archiveOf([{ name: "merged.pdf", bytes: merged, doi: DOI }, { name: "next.pdf", bytes: next }], seen), { duplicates: "merge" });
    const r = await h.done;
    expect(r.state).toBe("finished");
    expect(r.counts.merged).toBe(1);
    expect(seen.afterEach[0]).toEqual({ name: "merged.pdf", exists: { "merged.pdf": false, "next.pdf": true } });
    const stored = await storedBytes(p, target.source.id);
    expect(stored).toHaveLength(1);
    expect(stored[0]!.equals(merged)).toBe(true);
  });

  it("T5 (FR-849; M2 inverted, Ruling R918 1). a merge whose change is refused (the rules changed before it): the item fails, and the entry's unpacked file is gone when the scan moves on", async () => {
    const p = await project();
    await existingByDoi(p);
    const seen = newSeen();
    const govPath = join(lib.root, p.folder, "governance.yaml");
    const adapter = archiveOf([{ name: "merged.pdf", bytes: await marked("Merged here", "FR837-refused-merge-Ty4Nc9"), doi: DOI }], seen, {
      written: async () => {
        await writeFile(govPath, (await readFile(govPath, "utf8")).replace("captureMethods: [manual_upload, zotero_import]", "captureMethods: [zotero_import]"));
      },
    });
    const r = await (await bulk.startBatch(p.id, adapter, { duplicates: "merge" })).done;
    expect(r.counts).toMatchObject({ merged: 0, failed: 1 });
    expect(seen.afterEach).toEqual([{ name: "merged.pdf", exists: { "merged.pdf": false } }]);
  });

  it("M3. a destruction in progress in the project when the merge has stored the entry: its unpacked file is overwritten (a hard link taken beforehand reads zeros over its full length)", async () => {
    const p = await project();
    await existingByDoi(p);
    const otherFile = join(tmp, "other.pdf");
    await writeFile(otherFile, await marked("Other", "FR837-merge-other-Rv5Hs3"));
    const other = await repo.createSource(
      p.id,
      {
        projectIds: [p.id],
        type: "article-journal",
        title: { variants: [{ lang: "en", kind: "original", value: "Other" }] },
        creators: [],
        identifiers: {},
        caseAttributes: {},
        availability: { status: "available" },
        collectionIds: [],
        tagIds: [],
        participantIds: [],
      },
      [{ path: otherFile, role: "original", handling: "copy" }],
      { provenance: { captureMethod: "manual_upload", capturedAt: new Date().toISOString(), tool: { name: "test", version: "1" }, fileHashes: {}, legal: { status: "public", basis: "test basis" }, identifiable: false } },
    );
    const planned = gate();
    const change = gate();
    retentionSeams.betweenPlanAndChange = async () => {
      planned.open();
      await change.opened;
    };
    const destroying = destroyRaw(repo, p.id, [originalOf(other).id], "tester").then(
      (v) => v,
      (e: unknown) => e,
    );
    await planned.opened;
    const seen = newSeen();
    let unpacked: Awaited<ReturnType<typeof linkTo>> | undefined;
    const adapter = archiveOf([{ name: "merged.pdf", bytes: await marked("Merged here", "FR837-merge-destroying-Gm2Xw7"), doi: DOI }], seen, {
      written: async () => {
        unpacked = await linkTo(seen.paths.get("merged.pdf")!);
      },
    });
    const r = await (await bulk.startBatch(p.id, adapter, { duplicates: "merge" })).done;
    expect(r.counts.merged).toBe(1);
    expect(seen.afterEach).toEqual([{ name: "merged.pdf", exists: { "merged.pdf": false } }]);
    expect(await zeroed(unpacked!)).toBe(true);
    change.open();
    expect(await destroying).toMatchObject({ certificate: expect.anything() });
  });
});

describe("FR-837 (R906 1): a Zotero Web attachment that changed, imported again (the item UPDATED), leaves the work folder at once", () => {
  const U = "user:42";
  let restoreNet: () => void;
  beforeAll(() => {
    restoreNet = guardNetwork();
  });
  afterAll(() => {
    restoreNet();
  });

  it("U1. the new download is gone right after the update's change, while the batch still runs (held at a later item's store); the stored asset is byte-identical to it", async () => {
    const z = new FakeZotero();
    await setSecret("zotero-api-key", z.key);
    const p = await project();
    const zweb = { libraryType: "user" as const, libraryId: "42", dispatcher: z.agent, sleep: async () => {} };
    const deps = () => ({ repo, http: new HttpClient({ libraryRoot: lib.root, dispatcher: agent, sleep: async () => {}, maxRetries: 0 }), index: handle });
    const item = z.addItem(U, { itemType: "journalArticle", title: "Feeding the City" });
    const att = z.addItem(U, { itemType: "attachment", contentType: "application/pdf", filename: "okafor.pdf" }, { parent: item, file: { bytes: await marked("Feeding the City", "FR837-zotero-first-Bc8Np4") } });
    const first = await (await startZoteroWebImport(deps(), p.id, zweb)).done;
    expect([first.counts.created + first.counts.needsReview, first.counts.failed]).toEqual([1, 0]);

    // A later item stored on its own (a located photo), where the batch is held at its store's start (the store itself is
    // then refused by the project's location rule, which does not matter here). The stand-in lists the newest first: the
    // article, edited last, comes before the photo.
    const tiffPath = join(tmp, "camera.tif");
    await buildCameraTiff(tiffPath);
    const photo = z.addItem(U, { itemType: "journalArticle", title: "Located photo" });
    const photoAtt = z.addItem(U, { itemType: "attachment", contentType: "image/tiff", filename: "c.tif" }, { parent: photo, file: { bytes: await readFile(tiffPath) } });
    const NEW = "FR837-zotero-changed-Hd5Rk2";
    const changed = await marked("Feeding the City", NEW);
    z.replaceFile(U, att, changed);
    z.editItem(U, item, { date: "2024-03-15" });

    const atSingle = gate();
    const go = gate();
    let atHold: { files: string[]; withNew: string[]; updatedAssets: number } | undefined;
    hooks.before = async () => {
      const sid = repo.listSourceIds(p.id)[0]!;
      atHold = { files: await walk(tmpDir()), withNew: await inTmp(NEW), updatedAssets: (await repo.getSource(p.id, sid)).assets.length };
      atSingle.open();
      await go.opened;
    };
    const h = await startZoteroWebImport(deps(), p.id, zweb);
    await atSingle.opened;
    expect(await batchDirs()).toHaveLength(1); // the batch still runs
    expect(atHold!.updatedAssets).toBe(2); // the update's change has gone through (the new file added)
    expect(atHold!.files.some((f) => new RegExp(`^batch-[^/]+/zotero-web/${photoAtt}/`, "u").test(f))).toBe(true); // the item in hand's own download is there
    expect(atHold!.files.filter((f) => f.includes(`/zotero-web/${att}/`))).toEqual([]);
    expect(atHold!.withNew).toEqual([]);
    go.open();
    const r = await h.done;
    expect(r.counts.updated).toBe(1);
    const sid = repo.listSourceIds(p.id)[0]!;
    const stored = await storedBytes(p, sid);
    expect(stored.some((b) => b.equals(changed))).toBe(true);
  });
});

// ---------- Ruling R906 2 (1f): a removal that fails fails nothing ----------

describe("FR-837 (R906 2): a removal that fails does not fail the import", () => {
  it("F1. three entries whose removals all fail (EACCES): the batch answers exactly as when they work (same counts, the same files stored); nothing is left unhandled", async () => {
    const unhandled = listenUnhandled();
    onTestFinished(() => {
      fsHooks.rmFails = undefined;
      fsHooks.failedRms = 0;
    });
    const run = async () => {
      const p = await project();
      const r = await (await bulk.startBatch(p.id, zipAdapter(await threeEntryZip()))).done;
      const shas = (await Promise.all(repo.listSourceIds(p.id).map((id) => repo.getSource(p.id, id)))).flatMap((s) => s.assets.map((a) => a.sha256)).sort();
      return { state: r.state, counts: r.counts, shas };
    };
    const works = await run();
    fsHooks.rmFails = (path) => /[/\\]batch-[^/\\]+[/\\]zip-\d+[/\\][^/\\]+\.pdf$/u.test(path);
    const fails = await run();
    expect(fsHooks.failedPaths.size).toBe(3); // FR-849: each entry's own removal failed (tried again at its final outcome)
    expect(fails).toEqual(works);
    expect(works.counts.created + works.counts.needsReview).toBe(3);
    expect(unhandled).toEqual([]);
  });
});

// ---------- Ruling R910 1 (m-A): an update that finds nothing to change drops its downloads too ----------

describe("FR-837 (R910 1): an update's downloads go whether or not it finds anything to change", () => {
  const U = "user:42";
  let restoreNet: () => void;
  beforeAll(() => {
    restoreNet = guardNetwork();
  });
  afterAll(() => {
    restoreNet();
  });
  const zdeps = () => ({ repo, http: new HttpClient({ libraryRoot: lib.root, dispatcher: agent, sleep: async () => {}, maxRetries: 0 }), index: handle });

  /** A later item stored on its own (a located photo): the run is held at its store's start. Returns its attachment key. */
  async function laterPhoto(z: FakeZotero): Promise<string> {
    const tiffPath = join(tmp, "camera.tif");
    await buildCameraTiff(tiffPath);
    const photo = z.addItem(U, { itemType: "journalArticle", title: "Located photo" });
    return z.addItem(U, { itemType: "attachment", contentType: "image/tiff", filename: "c.tif" }, { parent: photo, file: { bytes: await readFile(tiffPath) } });
  }

  it("UN1 (the second look's SLB4). an attachment whose metadata changed and whose file did not, imported again (unchanged): its download is gone while the run is held at a later item; after a destroyRaw of the stored asset has returned, no file under .tmp holds its bytes", async () => {
    const z = new FakeZotero();
    await setSecret("zotero-api-key", z.key);
    const p = await project();
    const zweb = { libraryType: "user" as const, libraryId: "42", dispatcher: z.agent, sleep: async () => {} };
    const MARK = "FR837-zotero-same-file-Kq2Vb8";
    const item = z.addItem(U, { itemType: "journalArticle", title: "Feeding the City" });
    const att = z.addItem(U, { itemType: "attachment", contentType: "application/pdf", filename: "okafor.pdf", title: "PDF" }, { parent: item, file: { bytes: await marked("Feeding the City", MARK) } });
    const first = await (await startZoteroWebImport(zdeps(), p.id, zweb)).done;
    expect([first.counts.created + first.counts.needsReview, first.counts.failed]).toEqual([1, 0]);
    const sid = repo.listSourceIds(p.id)[0]!;
    const assetId = originalOf(await repo.getSource(p.id, sid)).id;

    // The stand-in lists the newest first: the article and its attachment, edited last, come before the photo.
    const photoAtt = await laterPhoto(z);
    z.editItem(U, att, { title: "PDF renamed" });
    z.editItem(U, item, { title: "Feeding the City" });

    const atSingle = gate();
    const go = gate();
    let atHold: { files: string[]; withMark: string[]; assets: number } | undefined;
    hooks.before = async () => {
      atHold = { files: await walk(tmpDir()), withMark: await inTmp(MARK), assets: (await repo.getSource(p.id, sid)).assets.length };
      atSingle.open();
      await go.opened;
    };
    const h = await startZoteroWebImport(zdeps(), p.id, zweb);
    await atSingle.opened;
    expect(await batchDirs()).toHaveLength(1); // the batch still runs
    expect(atHold!.assets).toBe(1); // nothing was stored for the article
    expect(atHold!.files.some((f) => new RegExp(`^batch-[^/]+/zotero-web/${photoAtt}/`, "u").test(f))).toBe(true); // the item in hand's own download is there
    expect(atHold!.files.filter((f) => f.includes(`/zotero-web/${att}/`))).toEqual([]);
    expect(atHold!.withMark).toEqual([]);
    const destroyed = await destroyRaw(repo, p.id, [assetId], "tester");
    expect(destroyed).toMatchObject({ certificate: expect.anything() });
    expect(await inTmp(MARK)).toEqual([]);
    go.open();
    const r = await h.done;
    expect(r.counts).toMatchObject({ unchanged: 1, updated: 0 });
  });

  it("UN2 (the second look's N3). an update that stores one NEW file while the item also carries a file the source already holds: both downloads are gone right after the update's change (held at a later item's store)", async () => {
    const z = new FakeZotero();
    await setSecret("zotero-api-key", z.key);
    const p = await project();
    const zweb = { libraryType: "user" as const, libraryId: "42", dispatcher: z.agent, sleep: async () => {} };
    const HELD = "FR837-zotero-held-file-Wm7Tc3";
    const NEW = "FR837-zotero-new-file-Qa9Lx5";
    const item = z.addItem(U, { itemType: "journalArticle", title: "Feeding the City" });
    const held = z.addItem(U, { itemType: "attachment", contentType: "application/pdf", filename: "okafor.pdf", title: "PDF" }, { parent: item, file: { bytes: await marked("Feeding the City", HELD) } });
    const first = await (await startZoteroWebImport(zdeps(), p.id, zweb)).done;
    expect([first.counts.created + first.counts.needsReview, first.counts.failed]).toEqual([1, 0]);
    const sid = repo.listSourceIds(p.id)[0]!;

    const photoAtt = await laterPhoto(z);
    const added = z.addItem(U, { itemType: "attachment", contentType: "application/pdf", filename: "appendix.pdf", title: "Appendix" }, { parent: item, file: { bytes: await marked("Appendix", NEW) } });
    z.editItem(U, held, { title: "PDF renamed" }); // a new attachment version: downloaded again, its file the same
    z.editItem(U, item, { title: "Feeding the City" });

    const atSingle = gate();
    const go = gate();
    let atHold: { files: string[]; withHeld: string[]; withNew: string[]; assets: number } | undefined;
    hooks.before = async () => {
      atHold = { files: await walk(tmpDir()), withHeld: await inTmp(HELD), withNew: await inTmp(NEW), assets: (await repo.getSource(p.id, sid)).assets.length };
      atSingle.open();
      await go.opened;
    };
    const h = await startZoteroWebImport(zdeps(), p.id, zweb);
    await atSingle.opened;
    expect(await batchDirs()).toHaveLength(1); // the batch still runs
    expect(atHold!.assets).toBe(2); // the update's change has gone through (the new file added)
    expect(atHold!.files.some((f) => new RegExp(`^batch-[^/]+/zotero-web/${photoAtt}/`, "u").test(f))).toBe(true); // the item in hand's own download is there
    expect(atHold!.files.filter((f) => f.includes(`/zotero-web/${held}/`) || f.includes(`/zotero-web/${added}/`))).toEqual([]);
    expect([atHold!.withHeld, atHold!.withNew]).toEqual([[], []]);
    go.open();
    const r = await h.done;
    expect(r.counts.updated).toBe(1);
  });
});

// ---------- Ruling R910 2 (m-B): a failing overwrite falls back to a plain removal ----------

describe("FR-837 (R910 2): while a destruction runs in the project, an overwrite that fails still removes the stored entry at once", () => {
  it("FB1 (the second look's SLB3b). each stored archive entry is unlinked at once although its overwrite fails (held at the third store: [gone, gone, there]); the import's counts are the same as when the overwrite works", async () => {
    onTestFinished(() => {
      shredSeams.failFor = undefined;
    });
    const entryRe = /[/\\]batch-[^/\\]+[/\\]zip-\d+[/\\][^/\\]+\.pdf$/u;
    const run = async (overwriteFails: boolean) => {
      const p = await project();
      const release = await holdDestruction(p);
      let failedOverwrites = 0;
      shredSeams.failFor = overwriteFails
        ? (path) => {
            if (!entryRe.test(path)) return false;
            failedOverwrites++;
            return true;
          }
        : undefined;
      const seen: string[] = [];
      hooks.calls = 0;
      const atThird = gate();
      const go = gate();
      hooks.before = async (n, inputs) => {
        seen.push(inputs[0]!.path);
        if (n === 3) {
          atThird.open();
          await go.opened;
        }
      };
      const h = await bulk.startBatch(p.id, zipAdapter(await threeEntryZip()));
      await atThird.opened;
      const atHold = seen.map((s) => existsSync(s));
      go.open();
      const r = await h.done;
      hooks.before = undefined;
      shredSeams.failFor = undefined;
      expect(await release()).toMatchObject({ certificate: expect.anything() });
      return { atHold, state: r.state, counts: r.counts, failedOverwrites };
    };
    const works = await run(false);
    const fails = await run(true);
    expect(works.atHold).toEqual([false, false, true]);
    expect(fails.atHold).toEqual([false, false, true]);
    expect(fails.failedOverwrites).toBeGreaterThanOrEqual(2);
    expect({ state: fails.state, counts: fails.counts }).toEqual({ state: works.state, counts: works.counts });
    expect(works.counts.created + works.counts.needsReview).toBe(3);
  });
});

/** Holds a destruction of another source of `p` before its change (a destruction in progress in the project); returns its release. */
async function holdDestruction(p: Project): Promise<() => Promise<unknown>> {
  const f = join(tmp, `other-${randomUUID()}.pdf`);
  await writeFile(f, await marked("Other", `FR837-other-${randomUUID()}`));
  const other = await repo.createSource(
    p.id,
    {
      projectIds: [p.id],
      type: "article-journal",
      title: { variants: [{ lang: "en", kind: "original", value: "Other" }] },
      creators: [],
      identifiers: {},
      caseAttributes: {},
      availability: { status: "available" },
      collectionIds: [],
      tagIds: [],
      participantIds: [],
    },
    [{ path: f, role: "original", handling: "copy" }],
    { provenance: { captureMethod: "manual_upload", capturedAt: new Date().toISOString(), tool: { name: "test", version: "1" }, fileHashes: {}, legal: { status: "public", basis: "test basis" }, identifiable: false } },
  );
  const planned = gate();
  const change = gate();
  retentionSeams.betweenPlanAndChange = async () => {
    planned.open();
    await change.opened;
  };
  const destroying = destroyRaw(repo, p.id, [originalOf(other).id], "tester").then(
    (v) => v,
    (e: unknown) => e,
  );
  await planned.opened;
  return async () => {
    change.open();
    const r = await destroying;
    retentionSeams.betweenPlanAndChange = undefined;
    return r;
  };
}

// ---------- Ruling R912 1 (the third look's m-1): a person's own file on the early "unchanged" path is left alone ----------

describe("FR-837 (R912 1): a person's own file that an update finds unchanged is never touched", () => {
  const U = "user:42";
  let restoreNet: () => void;
  beforeAll(() => {
    restoreNet = guardNetwork();
  });
  afterAll(() => {
    restoreNet();
  });
  const zdeps = () => ({ repo, http: new HttpClient({ libraryRoot: lib.root, dispatcher: agent, sleep: async () => {}, maxRetries: 0 }), index: handle });
  const fingerprint = async (path: string) => {
    const s = await stat(path);
    return { bytes: await readFile(path), id: [s.ino, s.size, s.mtimeMs] };
  };

  for (const destroying of [false, true]) {
    it(`OWN1 (the third look's TL1, ${destroying ? "a destruction of another source held in the project during the re-import" : "plain"}). a Zotero Web linked attachment to a file in an approved folder outside the library, its attachment and parent edited, the file not: the re-import answers unchanged; the person's file is byte-identical with the same inode, size and modification time`, async () => {
      const z = new FakeZotero();
      await setSecret("zotero-api-key", z.key);
      const p = await project();
      const zweb = { libraryType: "user" as const, libraryId: "42", dispatcher: z.agent, sleep: async () => {} };
      const personDir = join(tmp, `person-${randomUUID()}`);
      await mkdir(personDir);
      const person = join(personDir, "fieldnotes.pdf");
      await writeFile(person, await marked("Field notes", "FR837-person-linked-Gt6Wz1"));
      await rememberApprovedFolders(lib, [personDir]);
      const before = await fingerprint(person);
      const item = z.addItem(U, { itemType: "journalArticle", title: "Field notes" });
      const att = z.addItem(U, { itemType: "attachment", linkMode: "linked_file", path: person, contentType: "application/pdf", title: "PDF" }, { parent: item });
      const first = await (await startZoteroWebImport(zdeps(), p.id, zweb)).done;
      expect([first.counts.created + first.counts.needsReview, first.counts.failed]).toEqual([1, 0]);
      const sid = repo.listSourceIds(p.id)[0]!;
      expect((await repo.getSource(p.id, sid)).assets).toHaveLength(1); // the person's file was stored
      expect(existsSync(person)).toBe(true);

      z.editItem(U, att, { title: "PDF renamed" });
      z.editItem(U, item, { title: "Field notes" });
      const release = destroying ? await holdDestruction(p) : undefined;
      const r = await (await startZoteroWebImport(zdeps(), p.id, zweb)).done;
      if (release) expect(await release()).toMatchObject({ certificate: expect.anything() });
      expect(r.counts).toMatchObject({ unchanged: 1, updated: 0, failed: 0 });
      expect(existsSync(person)).toBe(true);
      const after = await fingerprint(person);
      expect(after.bytes.equals(before.bytes)).toBe(true);
      expect(after.id).toEqual(before.id);
    });
  }

  it("OWN2 (the Zotero Local twin). items whose version alone changed in the person's Zotero, imported again (unchanged): the file in their Zotero storage folder and their linked file in an approved folder are byte-identical with the same inode, size and modification time", async () => {
    const ZGOV = `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
consent:
  requireLegalBasis: true
  defaultLegalBasis:
    zotero-import: "legitimate interest; Zotero library"
encryption:
  atRest: optional
captureMethods: [zotero_import]
processing:
  metadata_lookup: []
`;
    const dataDir = join(tmp, "Zotero");
    const linkedDir = join(tmp, "Elsewhere");
    const fx = buildZoteroFixture(dataDir, { pdf: await marked("Okafor", "FR837-person-storage-Lp3Ds8"), linkedPdf: await marked("Adebayo", "FR837-person-linked-Mx2Qe5"), linkedDir });
    const p = (await repo.createProject({ name: `P${Math.random().toString(36).slice(2, 7)}`, governanceYaml: ZGOV, encryption: { enabled: false } })).project;
    const approve = { approveOutside: { folders: [linkedDir] } };
    const first = await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve)).done;
    expect(first.counts.failed).toBe(0);
    const stored = await fingerprint(fx.storagePdf);
    const linked = await fingerprint(fx.linkedPdf);

    // Zotero bumps the versions of the item with the stored PDF (1) and of the item with the linked one (2); nothing else changes.
    const db = new Database(fx.db);
    try {
      db.prepare("UPDATE items SET version = 7, clientDateModified = '2024-06-01 08:00:00' WHERE itemID IN (1, 2)").run();
    } finally {
      db.close();
    }
    const r = await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve)).done;
    expect(r.counts).toMatchObject({ created: 0, needsReview: 0, failed: 0, updated: 0, unchanged: 5 });
    expect([existsSync(fx.storagePdf), existsSync(fx.linkedPdf)]).toEqual([true, true]);
    const [storedAfter, linkedAfter] = [await fingerprint(fx.storagePdf), await fingerprint(fx.linkedPdf)];
    expect([storedAfter.bytes.equals(stored.bytes), linkedAfter.bytes.equals(linked.bytes)]).toEqual([true, true]);
    expect([storedAfter.id, linkedAfter.id]).toEqual([stored.id, linked.id]);
  });
});

// ---------- Ruling R912 2 (the third look's m-2): the removal stays out of a mark-only change ----------

describe("FR-837 (R912 2): an item marked gone from Zotero and seen again unchanged gets its mark back first; its download goes after", () => {
  const U = "user:42";
  let restoreNet: () => void;
  beforeAll(() => {
    restoreNet = guardNetwork();
  });
  afterAll(() => {
    restoreNet();
  });
  const zdeps = () => ({ repo, http: new HttpClient({ libraryRoot: lib.root, dispatcher: agent, sleep: async () => {}, maxRetries: 0 }), index: handle });

  it("MO1 (the third look's O5). an item in the Zotero bin (marked here), restored with a new attachment version whose file is the same: it is downloaded again; it answers back in Zotero (not updated); its mark is taken back; its download is gone after the change (held at a later item's store)", async () => {
    const z = new FakeZotero();
    await setSecret("zotero-api-key", z.key);
    const p = await project();
    const zweb = { libraryType: "user" as const, libraryId: "42", dispatcher: z.agent, sleep: async () => {} };
    const MARK = "FR837-zotero-back-file-Rv4Jn6";
    const item = z.addItem(U, { itemType: "journalArticle", title: "Street trading" });
    const att = z.addItem(U, { itemType: "attachment", contentType: "application/pdf", filename: "street.pdf", title: "PDF" }, { parent: item, file: { bytes: await marked("Street trading", MARK) } });
    const first = await (await startZoteroWebImport(zdeps(), p.id, zweb)).done;
    expect([first.counts.created + first.counts.needsReview, first.counts.failed]).toEqual([1, 0]);
    const sid = repo.listSourceIds(p.id)[0]!;
    const earlier = (await repo.getSource(p.id, sid)).source.availability;

    z.trash(U, item);
    const binned = await (await startZoteroWebImport(zdeps(), p.id, zweb)).done;
    expect(binned.counts).toMatchObject({ goneInZotero: 1, failed: 0 });
    expect((await repo.getSource(p.id, sid)).source.availability).toMatchObject({ zotero: "bin" });

    // A later item stored on its own (a located photo), where the run is held at its store's start. The stand-in lists the
    // newest first: the article, restored and edited last, comes before the photo.
    const tiffPath = join(tmp, "camera.tif");
    await buildCameraTiff(tiffPath);
    const photo = z.addItem(U, { itemType: "journalArticle", title: "Located photo" });
    const photoAtt = z.addItem(U, { itemType: "attachment", contentType: "image/tiff", filename: "c.tif" }, { parent: photo, file: { bytes: await readFile(tiffPath) } });
    z.restore(U, item);
    z.editItem(U, att, { title: "PDF renamed" }); // a new attachment version: downloaded again, its file the same
    z.editItem(U, item, { title: "Street trading" });
    z.requests.length = 0;

    const atSingle = gate();
    const go = gate();
    let atHold: { files: string[]; withMark: string[]; availability: unknown; assets: number } | undefined;
    hooks.before = async () => {
      const sf = await repo.getSource(p.id, sid);
      atHold = { files: await walk(tmpDir()), withMark: await inTmp(MARK), availability: sf.source.availability, assets: sf.assets.length };
      atSingle.open();
      await go.opened;
    };
    const h = await startZoteroWebImport(zdeps(), p.id, zweb);
    await atSingle.opened;
    expect(await batchDirs()).toHaveLength(1); // the batch still runs
    expect(z.requests.filter((q) => q.path.endsWith(`/items/${att}/file`)).length).toBe(1); // downloaded again in this run
    expect(atHold!.files.some((f) => new RegExp(`^batch-[^/]+/zotero-web/${photoAtt}/`, "u").test(f))).toBe(true); // the item in hand's own download is there
    expect(atHold!.availability).toEqual(earlier); // the mark-only change has gone through: the mark is taken back
    expect(atHold!.assets).toBe(1); // and nothing was stored
    expect(atHold!.files.filter((f) => f.includes(`/zotero-web/${att}/`))).toEqual([]);
    expect(atHold!.withMark).toEqual([]);
    go.open();
    const r = await h.done;
    expect(r.counts).toMatchObject({ backInZotero: 1, backInZoteroUpdated: 0, updated: 0, unchanged: 0 });
    expect((await repo.getSource(p.id, sid)).source.availability).toEqual(earlier);
  });
});

// ---------- FR-849 (Ruling R918): an item's own work-folder files go once its outcome is final, whatever it is ----------

const F849 = {
  a: "FR849-entry-a-Jt4Lw8",
  c: "FR849-entry-c-Pq7Xs2",
  next: "FR849-next-entry-Ub5Mk3",
  one: "FR849-queued-one-Vd8Rn6",
  two: "FR849-queued-two-Cy3Hf9",
  three: "FR849-archive-three-Ks2Wq4",
  odd: "FR849-odd-bytes-Ze6Gt1",
} as const;
/** Bytes of no type `file-type` knows (plain text after two control bytes). */
const oddBytes = (mark: string) => Buffer.from(`\u0001\u0002 ${mark} ${"no known kind of file ".repeat(40)}`);

/** The newest journal line of each item of the batch, by item key. */
async function linesOf(p: Project, batchId: string): Promise<Map<string, { key: string; outcome: string; reason?: string; notes?: string[]; sourceId?: string }>> {
  const report = await bulk.batchReport(p.id, batchId);
  const dir = join(lib.root, p.folder, "imports", `batch-${String(report.number).padStart(4, "0")}`);
  const out = new Map<string, { key: string; outcome: string; reason?: string; notes?: string[]; sourceId?: string }>();
  for (const l of (await readFile(join(dir, "journal.jsonl"), "utf8")).split("\n")) {
    if (!l.trim()) continue;
    const e = JSON.parse(l) as { key?: string; outcome?: string };
    if (typeof e.key === "string" && typeof e.outcome === "string") out.set(e.key, e as { key: string; outcome: string });
  }
  return out;
}
const entryKey = (name: string) => `synthetic-fr837-archive.zip!/${name}`;
const sourcesWithBytes = async (p: Project, bytes: Buffer) => {
  let n = 0;
  for (const id of repo.listSourceIds(p.id)) if ((await storedBytes(p, id)).some((b) => b.equals(bytes))) n++;
  return n;
};
const fingerprint849 = async (path: string) => {
  const s = await stat(path);
  return { bytes: await readFile(path), id: [s.ino, s.size, s.mtimeMs] };
};
const provenance849 = () => ({ captureMethod: "manual_upload" as const, capturedAt: new Date().toISOString(), tool: { name: "test", version: "1" }, fileHashes: {}, legal: { status: "public" as const, basis: "test basis" }, identifiable: false });
/** A source of `p` holding `bytes` as its original (stored by another writer than the batch). */
async function storedElsewhere(p: Project, bytes: Buffer, title = "Stored elsewhere") {
  const f = join(tmp, `elsewhere-${randomUUID()}.pdf`);
  await writeFile(f, bytes);
  return repo.createSource(
    p.id,
    {
      projectIds: [p.id],
      type: "article-journal",
      title: { variants: [{ lang: "en", kind: "original", value: title }] },
      creators: [],
      identifiers: {},
      caseAttributes: {},
      availability: { status: "available" },
      collectionIds: [],
      tagIds: [],
      participantIds: [],
    },
    [{ path: f, role: "original", handling: "copy" }],
    { provenance: provenance849() },
  );
}

/**
 * FR-849 (Ruling R919 1): this test's library is replaced by one reached through a symbolic link (its real folder lies
 * elsewhere), so that the library's root as spelled is not its real path (a case R70 supports).
 */
async function useLinkedLibrary(): Promise<void> {
  handle.close();
  await lib.close();
  ring.clear();
  const real = join(tmp, "real-place");
  await mkdir(real);
  const via = join(tmp, "via-link");
  await symlink(real, via);
  ring = new KeyRing();
  lib = await createLibrary(join(via, "Lib"), "Lib", deps());
  handle = new IndexHandle(lib.root);
  repo = await openTestRepo(lib, ring, { scryptN: FAST, actor: "tester", index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
  bulk = createBulkImport({ repo, http: new HttpClient({ libraryRoot: lib.root, dispatcher: agent, sleep: async () => {}, maxRetries: 0 }), index: handle });
  expect(lib.root).toBe(join(via, "Lib"));
  expect(await realpath(lib.root)).toBe(join(await realpath(real), "Lib"));
}

describe("FR-849 (R918): an archive entry skipped as a duplicate leaves the work folder when it is decided", () => {
  it("T1. archive [a.pdf, b.pdf (a's bytes), c.pdf]: one duplicate; when the scan asks for c, a's and b's unpacked files are gone and c's is there; the project holds one source with a's bytes", async () => {
    const p = await project();
    const a = await marked("Entry a", F849.a);
    const seen = newSeen();
    const r = await (await bulk.startBatch(p.id, archiveOf([{ name: "a.pdf", bytes: a }, { name: "b.pdf", bytes: a }, { name: "c.pdf", bytes: await marked("Entry c", F849.c) }], seen))).done;
    expect(r.state).toBe("finished");
    expect(r.counts.duplicates).toBe(1);
    expect(await sourcesWithBytes(p, a)).toBe(1);
    expect(seen.afterEach[1]!.exists).toEqual({ "a.pdf": false, "b.pdf": false, "c.pdf": true });
  });

  it("T2. as T1, a hard link to b's unpacked file taken once it is written, no destruction anywhere: after the run the link still reads b's bytes (unlinked, never overwritten)", async () => {
    const p = await project();
    const a = await marked("Entry a", F849.a);
    const seen = newSeen();
    let b: Awaited<ReturnType<typeof linkTo>> | undefined;
    const adapter = archiveOf([{ name: "a.pdf", bytes: a }, { name: "b.pdf", bytes: a }, { name: "c.pdf", bytes: await marked("Entry c", F849.c) }], seen, {
      written: async () => {
        b = await linkTo(seen.paths.get("b.pdf")!);
      },
    });
    const r = await (await bulk.startBatch(p.id, adapter)).done;
    expect(r.counts.duplicates).toBe(1);
    expect(await intact(b!)).toBe(true);
  });

  for (const overwriteFails of [false, true]) {
    const T3 = "T3. as T1, a destruction of another source of the project planned and held before its change when b is decided: a hard link to b's unpacked file reads zeros over its full length; once the destruction has returned, no file under .tmp holds a's bytes";
    const T14 = "T14 (worst X1). as T3, the overwrite of b failing: b's unpacked file is gone when the scan moves on; the counts are as without the failure";
    it(overwriteFails ? T14 : T3, async () => {
      const p = await project();
      const a = await marked("Entry a", F849.a);
      const seen = newSeen();
      let b: Awaited<ReturnType<typeof linkTo>> | undefined;
      let release: (() => Promise<unknown>) | undefined;
      if (overwriteFails) shredSeams.failFor = (path) => /[/\\]b\.pdf$/u.test(path);
      const adapter = archiveOf([{ name: "a.pdf", bytes: a }, { name: "b.pdf", bytes: a }, { name: "c.pdf", bytes: await marked("Entry c", F849.c) }], seen, {
        before: async (name) => {
          if (name !== "b.pdf") return;
          b = await linkTo(seen.paths.get("b.pdf")!);
          release = await holdDestruction(p);
        },
      });
      const r = await (await bulk.startBatch(p.id, adapter)).done;
      expect(r.state).toBe("finished");
      expect(r.counts).toMatchObject({ duplicates: 1, failed: 0 });
      expect(r.counts.created + r.counts.needsReview).toBe(2);
      expect(seen.afterEach[1]!.exists["b.pdf"]).toBe(false);
      if (!overwriteFails) expect(await zeroed(b!)).toBe(true);
      expect(await release!()).toMatchObject({ certificate: expect.anything() });
      expect(await inTmp(F849.a)).toEqual([]);
    });
  }

  it("T4. an existing source with a DOI; archive [x.pdf (that DOI), next.pdf], duplicates skipped: one duplicate, its line says so; x's unpacked file is gone when the scan asks for next; the existing source has no new file", async () => {
    const p = await project();
    const target = await existingByDoi(p);
    const seen = newSeen();
    const h = await bulk.startBatch(p.id, archiveOf([{ name: "x.pdf", bytes: await marked("Merged here", "FR849-doi-entry-Bn2Yc7"), doi: DOI }, { name: "next.pdf", bytes: await marked("Next", F849.next) }], seen), { duplicates: "skip" });
    const r = await h.done;
    expect(r.counts.duplicates).toBe(1);
    expect((await linesOf(p, h.batchId)).get(entryKey("x.pdf"))).toMatchObject({ outcome: "duplicate", reason: "A source with the same DOI or ISBN is already in the project." });
    expect((await repo.getSource(p.id, target.source.id)).assets).toEqual([]);
    expect(seen.afterEach[0]!.exists).toEqual({ "x.pdf": false, "next.pdf": true });
  });

  it("T6. archive [odd.bin (bytes of no known type), next.pdf], each with reference metadata: odd.bin's item is stored without a file, with the note 'attached file type not supported'; its unpacked file is gone when the scan asks for next", async () => {
    const p = await project();
    const seen = newSeen();
    const h = await bulk.startBatch(p.id, archiveOf([{ name: "odd.bin", bytes: oddBytes(F849.odd) }, { name: "next.pdf", bytes: await marked("Next", F849.next) }], seen));
    const r = await h.done;
    expect(r.state).toBe("finished");
    const line = (await linesOf(p, h.batchId)).get(entryKey("odd.bin"))!;
    expect(["created", "needs-review"]).toContain(line.outcome);
    expect(line.notes).toContain("attached file type not supported");
    expect((await repo.getSource(p.id, line.sourceId!)).assets).toEqual([]);
    expect(seen.afterEach[0]!.exists).toEqual({ "odd.bin": false, "next.pdf": true });
  });
});

describe("FR-849 (R918): queued items' files go when their group's store has returned", () => {
  const queued = async (): Promise<Entry[]> => [
    { name: "one.pdf", bytes: await marked("Queued one", F849.one), key: "synthetic:one", dir: "zotero-web/ONE00001", meta: false },
    { name: "two.pdf", bytes: await marked("Queued two", F849.two), key: "synthetic:two", dir: "zotero-web/TWO00002" },
    { name: "three.pdf", bytes: await marked("Archive three", F849.three) },
  ];

  it("T7. items one and two queued; before three (an archive entry, which stores the group first) another writer stores a source holding one's bytes: one reads duplicate; when the scan asks past three, one's and two's files are gone; two is stored with its file's bytes", async () => {
    const p = await project();
    const entries = await queued();
    const seen = newSeen();
    const h = await bulk.startBatch(
      p.id,
      archiveOf(entries, seen, {
        before: async (name) => {
          if (name === "three.pdf") await serialStore(repo, p.id, () => storedElsewhere(p, entries[0]!.bytes));
        },
      }),
    );
    const r = await h.done;
    expect(r.state).toBe("finished");
    const lines = await linesOf(p, h.batchId);
    expect(lines.get("synthetic:one")).toMatchObject({ outcome: "duplicate" });
    const two = lines.get("synthetic:two")!;
    expect(["created", "needs-review"]).toContain(two.outcome);
    const stored = await storedBytes(p, two.sourceId!);
    expect(stored).toHaveLength(1);
    expect(stored[0]!.equals(entries[1]!.bytes)).toBe(true);
    expect(seen.afterEach[2]!.exists).toMatchObject({ "one.pdf": false, "two.pdf": false });
  });

  for (const destroying of [false, true]) {
    it(`T8 (worst V1, ${destroying ? "a destruction of another source held in the project" : "plain"}). as T7 without the other writer, one's file replaced by a symbolic link to a person's file before the group is stored: one fails as changed; the person's file is byte-identical with the same inode, size and modification time`, async () => {
      const p = await project();
      const entries = await queued();
      const personDir = join(tmp, `person-${randomUUID()}`);
      await mkdir(personDir);
      const person = join(personDir, "interview.pdf");
      await writeFile(person, await marked("Interview", "FR849-person-linked-Rw3Ja5"));
      const before = await fingerprint849(person);
      const release = destroying ? await holdDestruction(p) : undefined;
      const seen = newSeen();
      const h = await bulk.startBatch(
        p.id,
        archiveOf(entries, seen, {
          before: async (name) => {
            if (name !== "three.pdf") return;
            const one = seen.paths.get("one.pdf")!;
            await rm(one);
            await symlink(person, one);
          },
        }),
      );
      const r = await h.done;
      if (release) expect(await release()).toMatchObject({ certificate: expect.anything() });
      expect(r.state).toBe("finished");
      expect((await linesOf(p, h.batchId)).get("synthetic:one")).toMatchObject({ outcome: "failed", reason: "The file changed during the import, so it was not imported." });
      expect(existsSync(person)).toBe(true);
      const after = await fingerprint849(person);
      expect(after.bytes.equals(before.bytes)).toBe(true);
      expect(after.id).toEqual(before.id);
    });
  }

  for (const linked of [false, true]) {
    const T9 = "T9 (guard). item one queued owning w/one.pdf; item two naming the same file, without reference metadata: two fails (its file left out as the same file as another item in this batch); one is stored with its file's bytes";
    const T9L = "T9L (Ruling R919 2, the review's M2). as T9, the library reached through a symbolic link (so a file's spelled path is not its real path): one is still stored with its file's bytes (the owner is looked up by the real path)";
    it(linked ? T9L : T9, async () => {
      if (linked) await useLinkedLibrary();
      const p = await project();
      const one = await marked("Queued one", F849.one);
      const seen = newSeen();
      const h = await bulk.startBatch(
        p.id,
        archiveOf(
          [
            { name: "one.pdf", bytes: one, key: "synthetic:one", dir: "w" },
            { name: "two.pdf", bytes: one, key: "synthetic:two", same: "one.pdf", meta: false },
          ],
          seen,
        ),
      );
      const r = await h.done;
      expect(r.state).toBe("finished");
      const lines = await linesOf(p, h.batchId);
      const two = lines.get("synthetic:two")!;
      // Its only file was left out as "same file as another item in this batch"; with no reference metadata left, its line
      // carries that file's reason.
      expect(two).toMatchObject({ outcome: "failed", reason: "The same file is already in the project." });
      const first = lines.get("synthetic:one")!;
      expect(["created", "needs-review"]).toContain(first.outcome);
      const stored = await storedBytes(p, first.sourceId!);
      expect(stored).toHaveLength(1);
      expect(stored[0]!.equals(one)).toBe(true);
    });
  }
});

describe("FR-849 (R918): an item passed by on a resume leaves the work folder at once", () => {
  it("T11. archive [a, b, c]; suspended after a, then resumed with the same adapter: in the resumed run, when b is about to be yielded, a's re-unpacked file no longer exists; the counts are as an uninterrupted run's", async () => {
    const p = await project();
    const entries = [
      { name: "a.pdf", bytes: await marked("Entry a", F849.a) },
      { name: "b.pdf", bytes: await marked("Entry b", "FR849-entry-b-Hm9Qe2") },
      { name: "c.pdf", bytes: await marked("Entry c", F849.c) },
    ];
    const started = bulk.startBatch(p.id, archiveOf(entries, newSeen()));
    hooks.after = async (n) => {
      if (n === 1) void (await started).suspend();
    };
    const h = await started;
    expect((await h.done).state).toBe("paused");
    hooks.after = undefined;
    const seen = newSeen();
    let aAtB: boolean | undefined;
    const resumed = await bulk.resumeBatch(
      p.id,
      h.batchId,
      archiveOf(entries, seen, {
        before: async (name) => {
          if (name === "b.pdf") aAtB = existsSync(seen.paths.get("a.pdf")!);
        },
      }),
    );
    const r = await resumed.done;
    expect(r.state).toBe("finished");
    expect(r.counts).toMatchObject({ duplicates: 0, failed: 0 });
    expect(r.counts.created + r.counts.needsReview).toBe(3);
    expect(aAtB).toBe(false);
  });
});

describe("FR-849 (R918): a person's own files are never touched, whatever the item's outcome", () => {
  for (const destroying of [false, true]) {
    it(`T12 (worst P1, ${destroying ? "a destruction of another source held in the project" : "plain"}). a folder batch with an archive in it, one folder file a duplicate of a stored source and one of no known type: the person's files are byte-identical with the same inode, size and modification time`, async () => {
      const p = await project();
      const dup = await marked("Duplicate", `FR849-person-dup-${destroying}`);
      await storedElsewhere(p, dup);
      const src = join(tmp, `own-${randomUUID()}`);
      await mkdir(src, { recursive: true });
      const own = [join(src, "dup.pdf"), join(src, "odd.bin")];
      await writeFile(own[0]!, dup);
      await writeFile(own[1]!, oddBytes(`FR849-person-odd-${destroying}`));
      await writeFile(join(src, "c.zip"), buildZip([{ name: "c.pdf", data: await marked("Entry c", F849.c) }]));
      const before = await Promise.all(own.map(fingerprint849));
      const release = destroying ? await holdDestruction(p) : undefined;
      const r = await (await bulk.startBatch(p.id, folderAdapter(src))).done;
      if (release) expect(await release()).toMatchObject({ certificate: expect.anything() });
      expect(r.counts.duplicates).toBeGreaterThanOrEqual(1);
      const after = await Promise.all(own.map(fingerprint849));
      expect(after.map((f) => f.bytes)).toEqual(before.map((f) => f.bytes));
      expect(after.map((f) => f.id)).toEqual(before.map((f) => f.id));
    });

    it(`T12 (the Zotero Local twin, ${destroying ? "a destruction of another source held in the project" : "plain"}). a storage file whose item is a duplicate of a stored source: the file in the person's Zotero storage folder is byte-identical with the same inode, size and modification time`, async () => {
      const ZGOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
captureMethods: [manual_upload, zotero_import]
processing:
  metadata_lookup: []
`;
      const dataDir = join(tmp, "Zotero");
      const linkedDir = join(tmp, "Elsewhere");
      const pdf = await marked("Okafor", `FR849-person-storage-${destroying}`);
      const fx = buildZoteroFixture(dataDir, { pdf, linkedPdf: await marked("Adebayo", `FR849-person-linked-${destroying}`), linkedDir });
      const p = (await repo.createProject({ name: `P${Math.random().toString(36).slice(2, 7)}`, governanceYaml: ZGOV, encryption: { enabled: false } })).project;
      await storedElsewhere(p, pdf);
      const before = await fingerprint849(fx.storagePdf);
      const release = destroying ? await holdDestruction(p) : undefined;
      const r = await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), { approveOutside: { folders: [linkedDir] } })).done;
      if (release) expect(await release()).toMatchObject({ certificate: expect.anything() });
      expect(r.counts.duplicates).toBeGreaterThanOrEqual(1);
      expect(existsSync(fx.storagePdf)).toBe(true);
      const after = await fingerprint849(fx.storagePdf);
      expect(after.bytes.equals(before.bytes)).toBe(true);
      expect(after.id).toEqual(before.id);
    });
  }

  it("OWN3 (Ruling R918 5). a folder batch with an archive in it: once the group of the folder's own files is stored, no realpath, lstat, stat, open or removal is made on those files", async () => {
    const p = await project();
    const src = join(tmp, `own-${randomUUID()}`);
    await mkdir(src, { recursive: true });
    const own = [join(src, "a.pdf"), join(src, "b.pdf")];
    await writeFile(own[0]!, await marked("Own a", "FR849-own-a-Fs3Kd9"));
    await writeFile(own[1]!, await marked("Own b", "FR849-own-b-Lx6Tp4"));
    await writeFile(join(src, "c.zip"), buildZip([{ name: "c.pdf", data: await marked("Entry c", F849.c) }]));
    const watched = new Set([...own, ...(await Promise.all(own.map((f) => realpath(f))))]);
    let stored = false;
    const calls: string[] = [];
    fsHooks.onCall = (op, path) => {
      if (stored && watched.has(path)) calls.push(`${op} ${path}`);
    };
    hooks.afterGroup = () => {
      stored = true;
    };
    const r = await (await bulk.startBatch(p.id, folderAdapter(src))).done;
    expect(r.state).toBe("finished");
    expect(r.counts.created + r.counts.needsReview).toBe(3);
    expect(stored).toBe(true);
    expect(calls).toEqual([]);
    expect(own.every((f) => existsSync(f))).toBe(true);
  });
});

describe("FR-849 (R918): a failure while the copies go fails nothing", () => {
  it("T13. as T1 plus T6's entry, every removal of an unpacked entry failing (EACCES): the same state, counts and stored files as when the removals work; nothing is left unhandled", async () => {
    const unhandled = listenUnhandled();
    const run = async () => {
      const p = await project();
      const a = await marked("Entry a", F849.a);
      const r = await (await bulk.startBatch(p.id, archiveOf([{ name: "a.pdf", bytes: a }, { name: "b.pdf", bytes: a }, { name: "c.pdf", bytes: await marked("Entry c", F849.c) }, { name: "odd.bin", bytes: oddBytes(F849.odd) }], newSeen()))).done;
      const shas = (await Promise.all(repo.listSourceIds(p.id).map((id) => repo.getSource(p.id, id)))).flatMap((s) => s.assets.map((x) => x.sha256)).sort();
      return { state: r.state, counts: r.counts, shas };
    };
    const works = await run();
    fsHooks.rmFails = (path) => /[/\\]batch-[^/\\]+[/\\]zip-\d+[/\\][^/\\]+$/u.test(path);
    const fails = await run();
    expect(fsHooks.failedRms).toBeGreaterThanOrEqual(2);
    expect(fails).toEqual(works);
    expect(works.counts.duplicates).toBe(1);
    expect(unhandled).toEqual([]);
  });
});

describe("FR-849 (R918): a lock after a duplicate was decided", () => {
  for (const at of ["c", "drop"] as const) {
    const T15 = "T15 (worst L1). an encrypted project, locked when c is about to be yielded, after b was decided a duplicate: the batch ends on the lock's path; nothing is unhandled; once the place is released no file under .tmp holds b's bytes";
    const T15D = "T15D (Ruling R919 3, the review's M1). as T15, the lock taken inside b's drop (just before the removal of b's unpacked file): the batch ends on the lock's path; nothing is unhandled; no file under .tmp holds b's bytes; once the lock is taken the run makes no further system call on its work folder";
    it(at === "drop" ? T15D : T15, async () => {
      const unhandled = listenUnhandled();
      const ENC = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: required
captureMethods: [manual_upload]
processing:
  metadata_lookup: []
`;
      const { project: p } = await repo.createProject({ name: "Enc849", governanceYaml: ENC, encryption: { enabled: true, passphrase: "pw" } });
      const a = await marked("Entry a", F849.a);
      const seen = newSeen();
      const debugNotes: string[] = [];
      // T15D: the lock is taken inside b's drop, just before its unpacked file is removed; from then on, every system call
      // the run makes on a path inside its work folder is noted.
      let lockedAt: string | undefined;
      const afterLock: string[] = [];
      if (at === "drop") {
        fsHooks.onCall = (op, path) => {
          if (lockedAt !== undefined && /[/\\](?:\.tmp|ao-copies-[^/\\]+)[/\\]batch-[^/\\]+[/\\]/u.test(path)) afterLock.push(`${op} ${path}`);
        };
        fsHooks.beforeRm = async (path) => {
          if (lockedAt !== undefined || !/[/\\]b\.pdf$/u.test(path)) return;
          lockedAt = path;
          await repo.lockProject(p.id);
        };
      }
      const withDebug = createBulkImport({ repo, http: new HttpClient({ libraryRoot: lib.root, dispatcher: agent, sleep: async () => {}, maxRetries: 0 }), index: handle, debug: (n) => void debugNotes.push(n) });
      const h = await withDebug.startBatch(
        p.id,
        archiveOf([{ name: "a.pdf", bytes: a }, { name: "b.pdf", bytes: a }, { name: "c.pdf", bytes: await marked("Entry c", F849.c) }], seen, {
          before: async (name) => {
            if (at === "c" && name === "c.pdf") await repo.lockProject(p.id);
          },
        }),
      );
      const r = await h.done;
      // The lock's path (state "failed", no item's failure; ProjectLockedError, whose note is "The project was locked during
      // the import; unlock it and resume the batch."). The locked project's batch record cannot be written, so the note
      // itself is not read back here (as in bulk-abandon's lock case).
      expect(r.state).toBe("failed");
      expect(r.counts).toMatchObject({ duplicates: 1, failed: 0 });
      expect(debugNotes.filter((n) => n.startsWith("bulk import stopped:")).map((n) => n.split("\n")[0])).toEqual(["bulk import stopped: kind=ProjectLockedError class=ProjectLockedError"]);
      expect(await inTmp(F849.a)).toEqual([]);
      expect(await batchDirs()).toEqual([]);
      expect(unhandled).toEqual([]);
      if (at === "drop") {
        expect(lockedAt).toMatch(/[/\\]zip-1[/\\]b\.pdf$/u);
        expect(afterLock).toEqual([]);
      }
    });
  }
});

describe("FR-849 (R918): a Zotero Web attachment downloaded again for an item found unchanged", () => {
  const U = "user:42";
  let restoreNet: () => void;
  beforeAll(() => {
    restoreNet = guardNetwork();
  });
  afterAll(() => {
    restoreNet();
  });
  const zdeps = () => ({ repo, http: new HttpClient({ libraryRoot: lib.root, dispatcher: agent, sleep: async () => {}, maxRetries: 0 }), index: handle });

  // R921 1 and 3: "linkedSpelled" is T16 in a linked library (the read registered under the SPELLED folder, as the run's
  // own `this.read("stat", f.path)` would); "linkedNone" is T10 in a linked library (the real Zotero Web adapter).
  for (const mode of ["none", "spelled", "real", "linkedSpelled", "linkedNone"] as const) {
    const abandoned = mode === "spelled" || mode === "real" || mode === "linkedSpelled";
    const linked = mode === "real" || mode === "linkedSpelled" || mode === "linkedNone";
    const T10 = "T10. an attachment of a type not imported, so its part is not kept: run 2 (nothing changed in Zotero, the whole library read) downloads it once more, answers unchanged, and its download is gone before the batch's own end removes the work folder";
    const T16 = "T16 (guard). as T10, an abandoned read registered in the attachment's download folder before the item is yielded: the download is still there when the batch's own end removes the work folder; no realpath, lstat, stat, open or removal is made on the download (under either spelling) after the read is registered";
    const T16L = "T16L (Ruling R920 1, the second look's SL-1). as T16, the library reached through a symbolic link and the abandoned read registered under the download folder's REAL path: the download is still there when the batch's own end removes the work folder; no realpath, lstat, stat, open or removal is made on the download (under either spelling) after the read is registered";
    const T16LS = "T16LS (Ruling R921 1, the third look's TL-1). as T16, the library reached through a symbolic link and the abandoned read registered under the download folder's SPELLED path: the download is still there when the batch's own end removes the work folder; no realpath, lstat, stat, open or removal is made on the download (under either spelling) after the read is registered";
    const T10L = "T10L (Ruling R921 3, the third look's P3). as T10, the library reached through a symbolic link (the real Zotero Web adapter hands its download as spelled): the download is gone before the batch's own end removes the work folder";
    const name = { none: T10, spelled: T16, real: T16L, linkedSpelled: T16LS, linkedNone: T10L }[mode];
    it(name, async () => {
      // T16L: the run's own reads of a work file register its real path when given up (prepareFiles hashes the real one).
      let toReal = (path: string) => path;
      if (linked) {
        await useLinkedLibrary();
        const spelled = lib.root;
        const realRoot = await realpath(lib.root);
        expect(realRoot).not.toBe(spelled);
        if (mode === "real") toReal = (path) => join(realRoot, relative(spelled, path));
      }
      const z = new FakeZotero();
      await setSecret("zotero-api-key", z.key);
      const p = await project();
      const zweb = { libraryType: "user" as const, libraryId: "42", dispatcher: z.agent, sleep: async () => {} };
      const item = z.addItem(U, { itemType: "journalArticle", title: "Survey data" });
      const att = z.addItem(U, { itemType: "attachment", contentType: "application/octet-stream", filename: "survey.bin", title: "Data" }, { parent: item, file: { bytes: oddBytes("FR849-zotero-odd-Np5Wd2") } });
      const first = await (await startZoteroWebImport(zdeps(), p.id, zweb)).done;
      expect([first.counts.created + first.counts.needsReview, first.counts.failed]).toEqual([1, 0]);
      z.requests.length = 0;

      let settle = () => {};
      const never = new Promise<void>((r) => (settle = r));
      onTestFinished(() => settle());
      // The read is registered when the adapter has written the download and makes its own stat of it (zotero-web's
      // hand-over, before the item is yielded). R921 2: from then on, every realpath, lstat, stat, open or removal of the
      // download (as spelled or by its real path; both end so) is recorded.
      const isDownload = (path: string) => /[/\\]zotero-web[/\\]/u.test(path) && path.endsWith(`${att}/survey.bin`);
      let registered = false;
      const onDownload: string[] = [];
      fsHooks.onCall = (op, path) => {
        if (!isDownload(path)) return;
        if (registered) onDownload.push(`${op} ${path}`);
        else if (abandoned && op === "stat") {
          noteAbandonedRead(join(toReal(dirname(path)), "held-read"), never);
          registered = true;
        }
      };
      let atEnd: string[] | undefined;
      fsHooks.beforeRm = async (path) => {
        if (/[/\\]\.tmp[/\\]batch-[^/\\]+$/u.test(path)) atEnd = await walk(path);
      };
      const r = await (await startZoteroWebImport(zdeps(), p.id, { ...zweb, full: true })).done;
      fsHooks.beforeRm = undefined;
      fsHooks.onMkdir = undefined;
      fsHooks.onCall = undefined;
      expect(r.counts).toMatchObject({ unchanged: 1, failed: 0 });
      expect(z.requests.filter((q) => q.path.endsWith(`/items/${att}/file`)).length).toBe(1);
      const inAtt = atEnd!.filter((f) => f.startsWith(`zotero-web/${att}/`));
      if (abandoned) {
        expect(registered).toBe(true);
        expect(inAtt).toEqual([`zotero-web/${att}/survey.bin`]);
        expect(onDownload).toEqual([]);
      } else expect(inAtt).toEqual([]);
    });
  }
});

// ---------- Ruling R919 (the review of FR-849): a library reached through a symbolic link; the drop's untested guards ----------

describe("FR-849 (Ruling R919 1): in a library reached through a symbolic link, FR-837's own removal still runs in the store's turn", () => {
  it("SL1. the library's root behind a symbolic link; archive [a.pdf, c.pdf]: when the store's turn of a has ended (before the run goes on), a's unpacked file is already gone; the batch finishes with both stored", async () => {
    await useLinkedLibrary();
    const p = await project();
    const seen = newSeen();
    const stored = gate();
    const queued = gate();
    hooks.after = async (n) => {
      if (n !== 1) return;
      stored.open();
      await queued.opened;
    };
    const h = await bulk.startBatch(p.id, archiveOf([{ name: "a.pdf", bytes: await marked("Entry a", F849.a) }, { name: "c.pdf", bytes: await marked("Entry c", F849.c) }], seen));
    await stored.opened;
    // Queued in the project's store queue behind the batch's turn (still held in its store): it runs as soon as that turn
    // ends, before the run has gone on to anything that waits on the disk.
    const atTurnEnd = serialStore(repo, p.id, async () => existsSync(seen.paths.get("a.pdf")!));
    queued.open();
    expect(await atTurnEnd).toBe(false);
    const r = await h.done;
    expect(r.state).toBe("finished");
    expect(r.counts.created + r.counts.needsReview).toBe(2);
    expect(seen.afterEach[0]!.exists).toEqual({ "a.pdf": false, "c.pdf": true });
  });
});

describe("FR-849 (Ruling R919 2): the drop's own guards", () => {
  it("TH1 (the review's I2). an archive entry whose list of files cannot be read a second time (its getter throws), in a batch with a work folder: the batch finishes, the item is stored with its file's bytes, nothing is left unhandled", async () => {
    const unhandled = listenUnhandled();
    const p = await project();
    const bytes = await marked("Entry a", F849.a);
    let reads = 0;
    const adapter: ImportSourceAdapter = {
      kind: "zip",
      location: "synthetic-fr837-archive.zip",
      async *scan(_signal, ctx): AsyncGenerator<ScanItem> {
        const dir = join(await ctx!.workDir(), "zip-1");
        await mkdir(dir, { recursive: true });
        const path = join(dir, "a.pdf");
        await writeFile(path, bytes);
        const files = [{ path, mime: "application/pdf", bytes: bytes.length }];
        yield {
          key: entryKey("a.pdf"),
          get files() {
            if (++reads > 1) throw new Error("FR-849 test: the files of this item cannot be listed again");
            return files;
          },
          referenceMetadata: referenceMetadata({ type: "article-journal", title: "Entry a", issued: "2020" }),
        };
      },
    };
    const h = await bulk.startBatch(p.id, adapter);
    const r = await h.done;
    expect(r.state).toBe("finished");
    expect(reads).toBeGreaterThan(1); // the drop asked for them again
    const line = (await linesOf(p, h.batchId)).get(entryKey("a.pdf"))!;
    expect(["created", "needs-review"]).toContain(line.outcome);
    expect(await storedBytes(p, line.sourceId!)).toEqual([bytes]);
    expect(unhandled).toEqual([]);
  });

  it("MF1 (the review's I3). archive [a.pdf, b.pdf (a's bytes) with a second file b-extra.pdf, c.pdf]: b is a duplicate; when the scan asks for c, both of b's files are gone, and c's is there", async () => {
    const p = await project();
    const a = await marked("Entry a", F849.a);
    const seen = newSeen();
    const extra = { name: "b-extra.pdf", bytes: await marked("Entry b extra", "FR849-entry-b-extra-Qn4Tz8") };
    const r = await (await bulk.startBatch(p.id, archiveOf([{ name: "a.pdf", bytes: a }, { name: "b.pdf", bytes: a, extra }, { name: "c.pdf", bytes: await marked("Entry c", F849.c) }], seen))).done;
    expect(r.state).toBe("finished");
    expect(r.counts.duplicates).toBe(1);
    expect(seen.afterEach[1]!.exists).toEqual({ "a.pdf": false, "b.pdf": false, "b-extra.pdf": false, "c.pdf": true });
  });
});

// ---------- Ruling R920 (the second look at FR-849): a duplicate in a linked library; the fallback; a file already gone ----------

describe("FR-849 (Ruling R920): the drop in a linked library, when the work folder's real path cannot be read, and past a file already gone", () => {
  it("T1L (Ruling R920 2). as T1, the library reached through a symbolic link (the adapters hand the work folder's files in its spelled form): when the scan asks for c, b's unpacked file (the duplicate's own copy) is gone and c's is there", async () => {
    await useLinkedLibrary();
    const p = await project();
    const a = await marked("Entry a", F849.a);
    const seen = newSeen();
    const r = await (await bulk.startBatch(p.id, archiveOf([{ name: "a.pdf", bytes: a }, { name: "b.pdf", bytes: a }, { name: "c.pdf", bytes: await marked("Entry c", F849.c) }], seen))).done;
    expect(r.state).toBe("finished");
    expect(r.counts.duplicates).toBe(1);
    expect(await sourcesWithBytes(p, a)).toBe(1);
    // The files were handed over as spelled through the link, not by their real path.
    expect(seen.paths.get("b.pdf")!.startsWith(lib.root)).toBe(true);
    expect(seen.paths.get("b.pdf")!.startsWith(await realpath(lib.root))).toBe(false);
    expect(seen.afterEach[1]!.exists).toEqual({ "a.pdf": false, "b.pdf": false, "c.pdf": true });
  });

  it("OWN3F (Ruling R920 3, the second look's SL-2). as OWN3, the realpath of the work folder failing once, when it is made: no realpath, lstat, stat, open or removal is made on the folder's own files after their group is stored; the batch finishes; the archive's entry is gone before the archive's folder is removed", async () => {
    const p = await project();
    const src = join(tmp, `own-${randomUUID()}`);
    await mkdir(src, { recursive: true });
    const own = [join(src, "a.pdf"), join(src, "b.pdf")];
    await writeFile(own[0]!, await marked("Own a", "FR849-own-a-Fs3Kd9"));
    await writeFile(own[1]!, await marked("Own b", "FR849-own-b-Lx6Tp4"));
    await writeFile(join(src, "c.zip"), buildZip([{ name: "c.pdf", data: await marked("Entry c", F849.c) }]));
    const watched = new Set([...own, ...(await Promise.all(own.map((f) => realpath(f))))]);
    const isWork = (path: string) => /[/\\]\.tmp[/\\]batch-[^/\\]+$/u.test(path);
    // Armed when the work folder is made; the next realpath of it (the one right after, in ensureWorkDir) fails.
    let armed = false;
    let failed = 0;
    fsHooks.onMkdir = (path) => {
      if (isWork(path) && failed === 0) armed = true;
    };
    fsHooks.realpathFails = (path) => {
      if (!armed || !isWork(path)) return false;
      armed = false;
      failed++;
      return true;
    };
    let stored = false;
    const calls: string[] = [];
    fsHooks.onCall = (op, path) => {
      if (stored && watched.has(path)) calls.push(`${op} ${path}`);
    };
    hooks.afterGroup = () => {
      stored = true;
    };
    let atArchiveEnd: string[] | undefined;
    fsHooks.beforeRm = async (path) => {
      if (/[/\\]\.tmp[/\\]batch-[^/\\]+[/\\]zip-\d+$/u.test(path)) atArchiveEnd = await walk(path);
    };
    const r = await (await bulk.startBatch(p.id, folderAdapter(src))).done;
    expect(failed).toBe(1);
    expect(r.state).toBe("finished");
    expect(r.counts.created + r.counts.needsReview).toBe(3);
    expect(stored).toBe(true);
    expect(calls).toEqual([]);
    expect(own.every((f) => existsSync(f))).toBe(true);
    expect(atArchiveEnd).toEqual([]);
    expect(await inTmp(F849.c)).toEqual([]);
  });

  it("MF1G (Ruling R920 4, the second look's SL-3). as MF1, b's first file already removed before b is yielded and its second file of no known type (so not stored): when the scan asks for c, b's second file is gone, and c's is there", async () => {
    const p = await project();
    const a = await marked("Entry a", F849.a);
    const seen = newSeen();
    const extra = { name: "b-extra.bin", bytes: oddBytes("FR849-entry-b-extra-odd-Wd7Lm3") };
    const adapter = archiveOf([{ name: "a.pdf", bytes: a }, { name: "b.pdf", bytes: a, extra }, { name: "c.pdf", bytes: await marked("Entry c", F849.c) }], seen, {
      before: async (name) => {
        if (name === "b.pdf") await rm(seen.paths.get("b.pdf")!);
      },
    });
    const h = await bulk.startBatch(p.id, adapter);
    const r = await h.done;
    expect(r.state).toBe("finished");
    expect((await linesOf(p, h.batchId)).get(entryKey("b.pdf"))).toBeDefined();
    expect(seen.afterEach[1]!.exists).toEqual({ "a.pdf": false, "b.pdf": false, "b-extra.bin": false, "c.pdf": true });
  });
});

// ---------- Ruling R921 (the third look at FR-849): the real archive adapter in a linked library ----------

describe("FR-849 (Ruling R921 3): the real folder and archive adapter in a library reached through a symbolic link", () => {
  it("ZIPL (the third look's P4). the library and the person's folder each reached through a symbolic link, the folder holding a file of the person's and an archive [a.pdf, b.pdf (a's bytes), c.pdf]: the batch finishes with one duplicate; the work folder's files were handed as spelled; the duplicate's unpacked copy is gone before the archive's folder is removed; no realpath, lstat, stat, open or removal is made on the person's file after its group is stored", async () => {
    await useLinkedLibrary();
    const p = await project();
    const realSrc = join(tmp, `own-real-${randomUUID()}`);
    await mkdir(realSrc, { recursive: true });
    const viaSrc = join(tmp, `own-via-${randomUUID()}`);
    await symlink(realSrc, viaSrc);
    expect(await realpath(viaSrc)).not.toBe(viaSrc);
    const a = await marked("Entry a", F849.a);
    const own = join(viaSrc, "own.pdf");
    await writeFile(own, await marked("Own x", "FR849-own-x-Pr3Zq1"));
    await writeFile(join(viaSrc, "c.zip"), buildZip([{ name: "a.pdf", data: a }, { name: "b.pdf", data: a }, { name: "c.pdf", data: await marked("Entry c", F849.c) }]));
    const before = await fingerprint849(own);
    const watched = new Set([own, await realpath(own)]);
    let stored = false;
    const calls: string[] = [];
    fsHooks.onCall = (op, path) => {
      if (stored && watched.has(path)) calls.push(`${op} ${path}`);
    };
    hooks.afterGroup = () => {
      stored = true;
    };
    let atArchiveEnd: string[] | undefined;
    const archiveFolders: string[] = [];
    fsHooks.beforeRm = async (path) => {
      if (/[/\\]\.tmp[/\\]batch-[^/\\]+[/\\]zip-\d+$/u.test(path)) {
        atArchiveEnd = await walk(path);
        archiveFolders.push(path);
      }
    };
    const r = await (await bulk.startBatch(p.id, folderAdapter(viaSrc))).done;
    fsHooks.onCall = undefined;
    fsHooks.beforeRm = undefined;
    expect(r.state).toBe("finished");
    expect(r.counts.duplicates).toBe(1);
    expect(archiveFolders.length).toBe(1);
    // The archive's folder in the work folder is spelled through the library's link, not by its real path.
    expect(archiveFolders.every((x) => x.startsWith(lib.root))).toBe(true);
    expect(archiveFolders.some((x) => x.startsWith(join(tmp, "real-place")))).toBe(false);
    expect(atArchiveEnd).toEqual([]);
    expect(stored).toBe(true);
    expect(calls).toEqual([]);
    const after = await fingerprint849(own);
    expect(after.bytes.equals(before.bytes)).toBe(true);
    expect(after.id).toEqual(before.id);
  });
});

// ---------- FR-856 (Ruling R928): a merge refused at the recheck fails that one item ----------

const F856 = {
  one: "FR856-queued-one-Hb4Nq8",
  two: "FR856-queued-two-Rk2Wv6",
  three: "FR856-queued-three-Tz9Jd3",
  four: "FR856-archive-four-Mx5Pc1",
} as const;
type Q856 = "one" | "two" | "three";
const DOI856: Record<Q856, string> = { one: "10.5555/ao.fr856.one", two: "10.5555/ao.fr856.two", three: "10.5555/ao.fr856.three" };
const TITLE856: Record<Q856, string> = { one: "Refused one", two: "Refused two", three: "Refused three" };
const KEY856 = (q: Q856) => `synthetic:${q}`;
const LOCK_NOTE = "The project was locked during the import; unlock it and resume the batch.";

/** A source of `p` with `doi` and `title` (no files), as another writer stores it. */
const targetByDoi = (p: Project, doi: string, title: string) =>
  repo.createSource(
    p.id,
    {
      projectIds: [p.id],
      type: "article-journal",
      title: { variants: [{ lang: "en", kind: "original", value: title }] },
      creators: [],
      identifiers: { doi },
      caseAttributes: {},
      availability: { status: "available" },
      collectionIds: [],
      tagIds: [],
      participantIds: [],
    },
    [],
    { provenance: provenance849() },
  );

/** Every journal line of the project's first batch, in order (an encrypted project's too; none when there is no journal). */
const rawLines = async (p: Project) => readJournal(repo, p.id, "imports/batch-0001");

async function auditOf(p: Project): Promise<AuditEvent[]> {
  const dir = join(lib.root, p.folder, "audit");
  const out: AuditEvent[] = [];
  for (const f of (await readdir(dir)).sort()) {
    for (const line of (await readFile(join(dir, f), "utf8")).split("\n")) if (line.trim()) out.push(JSON.parse(line) as AuditEvent);
  }
  return out;
}
const mergeDenies = async (p: Project) => (await auditOf(p)).filter((e) => e.decision?.result === "deny" && e.details?.op === "import.merge");

/**
 * The common set-up (design FR831-856 E.2): merge mode; queued items one, two, three (files in the work folder as Zotero
 * Web downloads, with reference metadata); the items in `matched` carry a DOI that another writer stores (in the
 * project's queue) before the archive entry four is yielded (or, `when: "end"`, after the last item), so the flush sees
 * that someone else stored and checks the group again: each matched item is merged there.
 */
async function recheckBatch(opts: {
  matched: Q856[];
  when?: "four" | "end";
  encrypted?: boolean;
  debug?: string[];
  onHandle?: (h: BatchHandle) => void;
  /** Runs right after the other writer stored. */
  afterOther?: () => void;
  noOtherWriter?: boolean;
}) {
  const p = opts.encrypted
    ? (
        await repo.createProject({
          name: `E${Math.random().toString(36).slice(2, 7)}`,
          governanceYaml: GOV.replace("atRest: optional", "atRest: required"),
          encryption: { enabled: true, passphrase: "pw" },
        })
      ).project
    : await project();
  const bytes = {
    one: await marked("Queued one", F856.one),
    two: await marked("Queued two", F856.two),
    three: await marked("Queued three", F856.three),
    four: await marked("Archive four", F856.four),
  };
  const dirs: Record<Q856, string> = { one: "zotero-web/ONE00001", two: "zotero-web/TWO00002", three: "zotero-web/THR00003" };
  const entries: Entry[] = (["one", "two", "three"] as const).map((q) => ({
    name: `${q}.pdf`,
    bytes: bytes[q],
    key: KEY856(q),
    dir: dirs[q],
    title: opts.matched.includes(q) ? TITLE856[q] : `Queued ${q}`,
    ...(opts.matched.includes(q) ? { doi: DOI856[q] } : {}),
  }));
  const when = opts.when ?? "four";
  if (when === "four") entries.push({ name: "four.pdf", bytes: bytes.four, title: "Archive four" });
  const other = async () => {
    if (opts.noOtherWriter) return;
    await serialStore(repo, p.id, async () => {
      for (const q of opts.matched) await targetByDoi(p, DOI856[q], TITLE856[q]);
    });
    opts.afterOther?.();
  };
  const seen = newSeen();
  const adapter = archiveOf(entries, seen, {
    before: async (name) => {
      if (when === "four" && name === "four.pdf") await other();
    },
    end: async () => {
      if (when === "end") await other();
    },
  });
  const b = opts.debug ? createBulkImport({ repo, http: new HttpClient({ libraryRoot: lib.root, dispatcher: agent, sleep: async () => {}, maxRetries: 0 }), index: handle, debug: (n) => void opts.debug!.push(n) }) : bulk;
  const h = await b.startBatch(p.id, adapter, { duplicates: "merge" });
  opts.onHandle?.(h);
  return { p, h, seen, bytes, entries };
}

/** Every merge's change is refused by the rules (the capture is taken out of them for that change only, as T5 does). */
function refuseMerges(p: Project): void {
  const govPath = join(lib.root, p.folder, "governance.yaml");
  hooks.merge = async (go) => {
    const before = await readFile(govPath, "utf8");
    await writeFile(govPath, before.replace("captureMethods: [manual_upload, zotero_import]", "captureMethods: [zotero_import]"));
    try {
      return await go();
    } finally {
      await writeFile(govPath, before);
    }
  };
}

const keysOf = (lines: Array<{ key: string }>) => lines.map((l) => l.key);
/** How many sources of `p` hold `bytes` as an original, by the assets' recorded SHA-256 (an encrypted project's too). */
const sourcesWithSha = async (p: Project, bytes: Buffer) => {
  const sha = createHash("sha256").update(bytes).digest("hex");
  let n = 0;
  for (const id of repo.listSourceIds(p.id)) if ((await repo.getSource(p.id, id)).assets.some((a) => a.role === "original" && a.sha256 === sha)) n++;
  return n;
};
const storedOnce = async (p: Project, bytes: Buffer) => expect(await sourcesWithSha(p, bytes)).toBe(1);

describe("FR-856, a merge refused at the recheck", () => {
  for (const refused of ["one", "two", "three"] as const) {
    it(`R1 (refused ${refused === "one" ? "first" : refused === "two" ? "middle" : "last"}). a merge refused at the recheck: that item fails with the refusal's reason; the others and a4 are stored; one line each`, async () => {
      const debug: string[] = [];
      const run = await recheckBatch({ matched: [refused], debug });
      refuseMerges(run.p);
      const r = await run.h.done;
      const { p } = run;
      expect(r.state).toBe("finished");
      expect(r.deniedByRules).toBeUndefined();
      const lines = await rawLines(p);
      expect(keysOf(lines).sort()).toEqual([KEY856("one"), KEY856("three"), KEY856("two"), entryKey("four.pdf")].sort());
      const denies = await mergeDenies(p);
      expect(denies).toHaveLength(1);
      const reason = denies[0]!.decision!.reason!;
      expect(reason).toBeTruthy();
      const line = lines.find((l) => l.key === KEY856(refused))!;
      expect(line).toMatchObject({ outcome: "failed", reason });
      for (const l of lines.filter((x) => x.key !== KEY856(refused))) {
        expect(["created", "needs-review"]).toContain(l.outcome);
        expect(l.reason).not.toBe(reason);
      }
      for (const q of (["one", "two", "three"] as const).filter((x) => x !== refused)) await storedOnce(p, run.bytes[q]);
      await storedOnce(p, run.bytes.four);
      expect(await sourcesWithSha(p, run.bytes[refused])).toBe(0);
      expect(r.counts).toMatchObject({ failed: 1, merged: 0 });
      const report = await bulk.batchReport(p.id, run.h.batchId);
      expect(report.governance.filter((g) => g.items !== undefined)).toEqual([{ action: "store", result: "deny", reason, items: 1 }]);
    });
  }

  it("R1s (refused first; design F: q2 carries q1's DOI). the refused item's placeholder is not put back: q2, imported after that recheck, is stored once with its own line, not as a duplicate", async () => {
    // q1 carries a DOI and an ISBN; the other writer's source carries only that ISBN, so q1 alone is merged there at the
    // recheck (and refused). q2 carries q1's DOI: it matches q1's placeholder when it comes in, so the group is stored
    // first (the recheck that refuses q1), and q2 is looked at again. With q1's placeholder put back (mutation F15) q2
    // would match an item that was never stored.
    const p = await project();
    const ISBN = "9780306406157";
    const bytes = { one: await marked("Queued one", F856.one), two: await marked("Queued two", F856.two), four: await marked("Archive four", F856.four) };
    const entries: Entry[] = [
      { name: "one.pdf", bytes: bytes.one, key: KEY856("one"), dir: "zotero-web/ONE00001", title: TITLE856.one, doi: DOI856.one, isbn: [ISBN] },
      { name: "two.pdf", bytes: bytes.two, key: KEY856("two"), dir: "zotero-web/TWO00002", title: "Queued two", doi: DOI856.one },
      { name: "four.pdf", bytes: bytes.four, title: "Archive four" },
    ];
    const adapter = archiveOf(entries, newSeen(), {
      before: async (name) => {
        if (name !== "two.pdf") return;
        await serialStore(repo, p.id, async () => {
          await repo.createSource(
            p.id,
            {
              projectIds: [p.id],
              type: "article-journal",
              title: { variants: [{ lang: "en", kind: "original", value: TITLE856.one }] },
              creators: [],
              identifiers: { isbn: [ISBN] },
              caseAttributes: {},
              availability: { status: "available" },
              collectionIds: [],
              tagIds: [],
              participantIds: [],
            },
            [],
            { provenance: provenance849() },
          );
        });
      },
    });
    const h = await bulk.startBatch(p.id, adapter, { duplicates: "merge" });
    refuseMerges(p);
    const r = await h.done;
    const lines = await rawLines(p);
    expect(r.state).toBe("finished");
    expect(r.deniedByRules).toBeUndefined();
    expect(keysOf(lines).sort()).toEqual([KEY856("one"), KEY856("two"), entryKey("four.pdf")].sort());
    const denies = await mergeDenies(p);
    expect(denies).toHaveLength(1);
    const reason = denies[0]!.decision!.reason!;
    expect(lines.find((l) => l.key === KEY856("one"))).toMatchObject({ outcome: "failed", reason });
    // q2: its own line, stored once, neither a duplicate nor failed.
    const two = lines.find((l) => l.key === KEY856("two"))!;
    expect(["created", "needs-review"]).toContain(two.outcome);
    await storedOnce(p, bytes.two);
    await storedOnce(p, bytes.four);
    expect(await sourcesWithSha(p, bytes.one)).toBe(0);
    expect(r.counts).toMatchObject({ failed: 1, merged: 0, duplicates: 0 });
  });

  const STOPS: Array<[string, (p: Project) => unknown]> = [
    ["a full disk (ENOSPC)", () => Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" })],
    ["a project that refuses every write (RecoveryPendingError)", (p) => new RecoveryPendingError(p.id)],
    ["the project's lock (ProjectLockedError)", (p) => new ProjectLockedError(p.id)],
    ["a copy given up at this project's lock", (p) => new SourceAbandonedError(new ProjectLockedError(p.id), "copy")],
    ["a copy given up at another project's lock", () => new SourceAbandonedError(new ProjectLockedError("other"), "copy")],
    ["the library's closing (LibraryClosedError)", () => new LibraryClosedError()],
    ["a lookup the closing cut (LookupCancelledError)", () => new LookupCancelledError()],
    ["a source folder that does not answer", () => new SourceFolderNotAnsweringError()],
    ["a cancel (AbortError)", () => Object.assign(new Error("The operation was aborted."), { name: "AbortError" })],
  ];
  for (const [what, make] of STOPS) {
    it(`R2 (${what}). a stop thrown by the merge at the recheck ends the batch as that stop does; no item of the group gets a line`, async () => {
      const cancel = what.startsWith("a cancel");
      const end = async (via: "merge" | "group") => {
        const debug: string[] = [];
        let h: BatchHandle | undefined;
        const run = await recheckBatch({ matched: via === "merge" ? ["one"] : [], noOtherWriter: via === "group", debug, onHandle: (x) => (h = x) });
        // (the handle is known long before the archive entry four is yielded)
        const thrower = () => {
          if (cancel) h!.cancel();
          return make(run.p);
        };
        if (via === "merge")
          hooks.merge = async () => {
            throw thrower();
          };
        // The group store throws the same: what that gives today is what the recheck's stop must give.
        else hooks.groupThrows = thrower;
        const r = await run.h.done;
        hooks.merge = undefined;
        hooks.groupThrows = undefined;
        const report = await bulk.batchReport(run.p.id, run.h.batchId);
        return { r, report, run, debug };
      };
      const viaMerge = await end("merge");
      const viaGroup = await end("group");
      expect({ state: viaMerge.r.state, deniedByRules: viaMerge.r.deniedByRules, notes: viaMerge.report.notes }).toEqual({ state: viaGroup.r.state, deniedByRules: viaGroup.r.deniedByRules, notes: viaGroup.report.notes });
      const lines = await rawLines(viaMerge.run.p);
      expect(keysOf(lines).filter((k) => k.startsWith("synthetic:"))).toEqual([]);
      expect(viaMerge.report.governance.filter((g) => g.items !== undefined)).toEqual([]);
      expect(viaMerge.debug.filter((n) => n.startsWith("bulk import item failed"))).toEqual([]);
    });
  }

  it("R2K. a key wiped during the recheck's merge is the lock", async () => {
    const run = await recheckBatch({ matched: ["one"] });
    hooks.merge = async () => {
      throw new KeyWipedError("k-wiped");
    };
    const r = await run.h.done;
    expect(r.state).toBe("failed");
    const report = await bulk.batchReport(run.p.id, run.h.batchId);
    expect(report.notes).toContain(LOCK_NOTE);
    const lines = await rawLines(run.p);
    expect(keysOf(lines).filter((k) => k.startsWith("synthetic:"))).toEqual([]);
    expect(lines.filter((l) => l.outcome === "failed")).toEqual([]);
  });

  it("R2K-group (R928 fix rulings Part 4, F-3). a key wiped while the GROUP store decrypts, in an encrypted project, is the lock: no item of the group gets a line, and the group is not stored item by item", async () => {
    const debug: string[] = [];
    const run = await recheckBatch({ matched: [], noOtherWriter: true, encrypted: true, debug });
    let thrown = 0;
    hooks.groupThrows = () => {
      thrown++;
      return new KeyWipedError("k-wiped");
    };
    const r = await run.h.done;
    hooks.groupThrows = undefined;
    expect(thrown).toBeGreaterThan(0);
    expect(r.state).toBe("failed");
    const report = await bulk.batchReport(run.p.id, run.h.batchId);
    expect(report.notes).toContain(LOCK_NOTE);
    const lines = await rawLines(run.p);
    expect(keysOf(lines).filter((k) => k.startsWith("synthetic:"))).toEqual([]);
    expect(lines.filter((l) => l.outcome === "failed")).toEqual([]);
    expect(debug.filter((n) => n.startsWith("bulk import group store failed"))).toEqual([]);
    for (const q of ["one", "two", "three"] as const) expect(await sourcesWithSha(run.p, run.bytes[q])).toBe(0);
  });

  /** R2L's run: an encrypted project, locked while the merge at the recheck reads the matched item's file. */
  async function lockedAtRecheck() {
    let armed = false;
    const reached = gate();
    const letGo = gate();
    let onePath: string | undefined;
    let heldOnce = false;
    fsHooks.beforeRealpath = async (path) => {
      if (!armed || heldOnce || path !== onePath) return;
      heldOnce = true;
      reached.open();
      await letGo.opened;
    };
    const run = await recheckBatch({
      matched: ["one"],
      encrypted: true,
      afterOther: () => {
        armed = true;
      },
    });
    onePath = undefined;
    await until(() => run.seen.paths.has("one.pdf"));
    onePath = run.seen.paths.get("one.pdf");
    await reached.opened;
    await repo.lockProject(run.p.id);
    const r = await run.h.done;
    letGo.open();
    await until(() => sourceReadsOutstandingUnder(tmpDir()) === undefined);
    await repo.unlockProject(run.p.id, "pw");
    return { ...run, r };
  }

  it("R2L. a real lock while the matched item's merge reads its file: the batch ends at the lock; no item of the group gets a line", async () => {
    const run = await lockedAtRecheck();
    expect(run.r.state).toBe("failed");
    expect(run.r.counts.failed).toBe(0);
    const lines = await rawLines(run.p);
    expect(keysOf(lines).filter((k) => k.startsWith("synthetic:"))).toEqual([]);
    // The work folder: gone, or its place held (released by the run's end).
    for (const n of await batchDirs()) {
      const st = await stat(join(tmpDir(), n));
      expect(st.isFile() && st.size === 0).toBe(true);
    }
    expect(await inTmp(F856.one)).toEqual([]);
  });

  it("R3. the item refused at the recheck has its work-folder file removed once the group's store has returned", async () => {
    const run = await recheckBatch({ matched: ["one"] });
    refuseMerges(run.p);
    const r = await run.h.done;
    expect(r.state).toBe("finished");
    const past = run.seen.afterEach.find((e) => e.name === "four.pdf")!;
    expect(past.exists).toMatchObject({ "one.pdf": false, "two.pdf": false, "three.pdf": false });
  });

  it("R4. two refused in one recheck: two lines, two deny events, items: 2", async () => {
    const run = await recheckBatch({ matched: ["one", "three"] });
    refuseMerges(run.p);
    const r = await run.h.done;
    expect(r.state).toBe("finished");
    const lines = await rawLines(run.p);
    expect(keysOf(lines).sort()).toEqual([KEY856("one"), KEY856("three"), KEY856("two"), entryKey("four.pdf")].sort());
    const denies = await mergeDenies(run.p);
    expect(denies).toHaveLength(2);
    const reason = denies[0]!.decision!.reason!;
    expect(lines.filter((l) => l.outcome === "failed").map((l) => [l.key, l.reason]).sort()).toEqual([
      [KEY856("one"), reason],
      [KEY856("three"), reason],
    ]);
    await storedOnce(run.p, run.bytes.two);
    await storedOnce(run.p, run.bytes.four);
    const report = await bulk.batchReport(run.p.id, run.h.batchId);
    expect(report.governance.filter((g) => g.items !== undefined)).toEqual([{ action: "store", result: "deny", reason, items: 2 }]);
  });

  it("R5. an unexpected error in the merge at the recheck: failed with the unexpected-error sentence and its cause; deny counts untouched", async () => {
    const debug: string[] = [];
    const run = await recheckBatch({ matched: ["one"], debug });
    hooks.merge = async () => {
      throw new TypeError("not a function");
    };
    const r = await run.h.done;
    expect(r.state).toBe("finished");
    const lines = await rawLines(run.p);
    expect(lines.find((l) => l.key === KEY856("one"))).toMatchObject({ outcome: "failed", reason: failedReason("TypeError"), cause: "TypeError" });
    expect(debug.filter((n) => n.startsWith("bulk import item failed")).map((n) => n.split("\n")[0])).toEqual([expect.stringContaining("TypeError")]);
    const report = await bulk.batchReport(run.p.id, run.h.batchId);
    expect(report.governance.filter((g) => g.items !== undefined)).toEqual([]);
    await storedOnce(run.p, run.bytes.two);
    await storedOnce(run.p, run.bytes.three);
    await storedOnce(run.p, run.bytes.four);
  });

  it("R6. a stop at the recheck, then unlock and resume: each item imported exactly once", async () => {
    const run = await lockedAtRecheck();
    expect(run.r.state).toBe("failed");
    // Resumed with a fresh adapter (its files written again), as FR-825's 5f.
    const seen2 = newSeen();
    const again = await (await bulk.resumeBatch(run.p.id, run.h.batchId, archiveOf(run.entries, seen2))).done;
    expect(again.state).toBe("finished");
    const lines = await rawLines(run.p);
    const keys = keysOf(lines);
    for (const k of [KEY856("one"), KEY856("two"), KEY856("three"), entryKey("four.pdf")]) expect(keys.filter((x) => x === k)).toHaveLength(1);
    for (const q of ["one", "two", "three", "four"] as const) await storedOnce(run.p, run.bytes[q]);
    expect(await batchDirs()).toEqual([]);
    // R928 fix rulings Part 4, F-5: nothing at all under .tmp (design E.2's assertion).
    expect(await readdir(tmpDir()).catch(() => [] as string[])).toEqual([]);
  });

  it("R7. the group stored at the scan's end: a refused merge at the recheck no longer ends the batch", async () => {
    const run = await recheckBatch({ matched: ["two"], when: "end" });
    refuseMerges(run.p);
    const r = await run.h.done;
    expect(r.state).toBe("finished");
    expect(r.deniedByRules).toBeUndefined();
    const lines = await rawLines(run.p);
    expect(lines.find((l) => l.key === KEY856("two"))).toMatchObject({ outcome: "failed" });
    await storedOnce(run.p, run.bytes.one);
    await storedOnce(run.p, run.bytes.three);
  });
});
