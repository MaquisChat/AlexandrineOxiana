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
