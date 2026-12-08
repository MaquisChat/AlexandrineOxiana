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
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { link, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

const hooks = vi.hoisted(() => ({
  /** Single stores so far (1-based in the hooks). */
  calls: 0,
  /** Awaited before the n-th single store, with its files. */
  before: undefined as undefined | ((n: number, inputs: Array<{ path: string }>) => Promise<void>),
  /** Awaited after the n-th single store has gone through (before the run goes on), with what it stored. */
  after: undefined as undefined | ((n: number, sf: SourceFile) => Promise<void>),
  /** Group stores so far. */
  groups: 0,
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
    createSourcesRefusing: (...a: Parameters<typeof real.createSourcesRefusing>) => {
      hooks.groups++;
      return real.createSourcesRefusing(...a);
    },
  };
});
const fsHooks = vi.hoisted(() => ({
  /** A removal (`fs/promises` rm) of a path this matches fails (as EACCES would); counted. */
  rmFails: undefined as undefined | ((path: string) => boolean),
  failedRms: 0,
}));
vi.mock("node:fs/promises", async (orig) => {
  const real = await orig<typeof import("node:fs/promises")>();
  const rm = (async (path: unknown, ...rest: unknown[]) => {
    if (fsHooks.rmFails?.(String(path))) {
      fsHooks.failedRms++;
      throw Object.assign(new Error("EACCES: permission denied, rm"), { code: "EACCES" });
    }
    return (real.rm as (...a: unknown[]) => Promise<void>)(path, ...rest);
  }) as typeof real.rm;
  return { ...real, default: { ...real, rm }, rm };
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
  retentionSeams.betweenPlanAndChange = undefined;
  secrets.restore();
  await agent.close();
  handle.close();
  await lib.close();
  ring.clear();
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

/** Every file under `<library>/.tmp` whose bytes hold `mark`. */
async function inTmp(mark: string): Promise<string[]> {
  const found: string[] = [];
  for (const rel of await walk(tmpDir())) {
    const b = await readFile(join(tmpDir(), rel)).catch(() => null);
    if (b?.includes(mark)) found.push(rel);
  }
  return found.sort();
}

const batchDirs = async () => (await readdir(tmpDir()).catch(() => [] as string[])).filter((n) => n.startsWith("batch-"));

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
function archiveOf(entries: Entry[], seen: Seen, hooksIn: { written?: () => Promise<void>; before?: (name: string) => Promise<void> } = {}): ImportSourceAdapter {
  return {
    kind: "zip",
    location: "synthetic-fr837-archive.zip",
    async *scan(_signal, ctx): AsyncGenerator<ScanItem> {
      const dir = join(await ctx!.workDir(), "zip-1");
      await mkdir(dir, { recursive: true });
      for (const e of entries) {
        const path = join(dir, e.name);
        await writeFile(path, e.bytes);
        seen.paths.set(e.name, path);
      }
      await hooksIn.written?.();
      for (const e of entries) {
        await hooksIn.before?.(e.name);
        yield {
          key: `synthetic-fr837-archive.zip!/${e.name}`,
          files: [{ path: seen.paths.get(e.name)!, mime: "application/pdf", bytes: e.bytes.length }],
          referenceMetadata: referenceMetadata({ type: "article-journal", title: e.doi ? "Merged here" : `Entry ${e.name}`, ...(e.doi ? { doi: e.doi } : {}), issued: "2020" }),
        };
        seen.afterEach.push({ name: e.name, exists: Object.fromEntries([...seen.paths].map(([n, p]) => [n, existsSync(p)])) });
      }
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

  it("M2. a merge whose change is refused (the rules changed before it): the entry's unpacked file is kept, as before FR-837", async () => {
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
    expect(seen.afterEach).toEqual([{ name: "merged.pdf", exists: { "merged.pdf": true } }]);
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
    expect(fsHooks.failedRms).toBe(3);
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
