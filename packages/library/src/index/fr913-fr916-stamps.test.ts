/**
 * FR-913, FR-916 and FR-924: what the index's recorded stamps vouch for.
 * FR-913: an index with no stamps recorded (its file lost, or left unstamped by an earlier session) is not made to count
 * as current by one write through the sink: it stays stale until a rebuild records every project. Only a sink that began
 * on a library with no project folder records a stamp, and then only for the project it wrote.
 * FR-916: a change-log line written outside the app whose id sorts before the newest one counted (a writer whose clock is
 * behind), or that is filed under an older month, is not absorbed: the index is marked behind, and a later governed
 * change in the project does not vouch for it.
 * FR-916 also: an entry in a project's `changes/` folder that is not a regular file (a folder, a symbolic link) is not a
 * change log, and a month file that cannot be read counts nothing until it can be.
 * FR-924: a restored copy gets its stamp once the last of its sources is in the index, never while only some of them are.
 * A locked copy too: its rows first, then its stamp, and the index holds it as locked (L1, L2); an error is noted
 * whatever its code, ENOENT (L2, E1) or none (L3).
 * FR-1008: a restored copy's review entries are written into the index with its sources, before its stamp (V1 to V4).
 * FR-1264: the index row of a review entry in an encrypted project holds a duplicate's id, never the reason given for it (V2b, V2c).
 * FR-1239: what the index holds of a project that is locked afterwards (L1b), and a locked write that meets an unlock's load (L4).
 * Helpers as in `fr897-outside-change.test.ts`.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import * as fs from "node:fs";
import { appendFile, chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, truncate, utimes, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Provenance, type Source, type SourceDraft } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { backupProject, restoreBackup } from "../export/backup.js";
import { listProjectReview } from "../import/bulk/review.js";
import { createLibrary, openLibrary, type Library } from "../library.js";
import type { LocationEnv } from "../location.js";
import type { IndexSink, Repo } from "../repo/index.js";
import { reviewRow, type ReviewEntry } from "../repo/review.js";
import { openTestRepo } from "../repo/testing.js";
import { changeLogLines, changeLogReads, newestProjectChangeId } from "./changes.js";
import { INDEX_FILE, IndexHandle, createIndexSink, getMeta, isIndexStale, openIndexChecked, rebuildIndex, rebuildIndexIfNeeded, search } from "./index.js";
import { indexUnlockedProject } from "./sink.js";

const NOW = "2026-11-12T10:00:00.000Z";
const OPEN_GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
processing:
  metadata_lookup: []
`;

let tmp: string;
let lib: Library;
let ring: KeyRing;
let pdf: string;
let pid: string;
/** The project's folder, as a path. */
let folder: string;
/** The project's folder, library-relative (`Projects/<name>`). */
let rel: string;
/** A source the app made: the one an ordinary edit changes. */
let first: string;
const handles: IndexHandle[] = [];

function deps(): Deps {
  return {
    clock: () => new Date(NOW),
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

const draft = (title: string): SourceDraft => ({
  projectIds: [],
  type: "article-journal",
  title: { variants: [{ lang: "en", kind: "original", value: title }] },
  creators: [],
  identifiers: {},
  caseAttributes: {},
  availability: { status: "available" },
  collectionIds: [],
  tagIds: [],
  participantIds: [],
});
const prov = (): Provenance => ({ captureMethod: "manual_upload", capturedAt: NOW, tool: { name: "ao", version: "0" }, fileHashes: {}, legal: { status: "public" }, identifiable: false });
const files = () => [{ path: pdf, role: "original" as const, handling: "copy" as const }];

type Sink = ReturnType<typeof createIndexSink>;

/** A repo whose writes go to the index through `sink`, or to no index; its clock reads `at`; on the library's handle, or on `handle`. */
const repoOver = (sink?: Sink, at = NOW, handle: Library = lib): Promise<Repo> =>
  openTestRepo(handle, ring, { clock: () => new Date(at), tz: "UTC", actor: "tester", scryptN: 2 ** 10, ...(sink ? { index: sink } : {}) });

const track = (h: IndexHandle) => (handles.push(h), h);

/**
 * As the service opens a library (apps/library-service/src/state.ts): the checked index, a sink that holds its stamps
 * until the staleness check has run (M6), then that check, with a rebuild when it says so.
 */
async function openAsTheApp(): Promise<{ h: IndexHandle; sink: Sink; repo: Repo }> {
  const c = await openIndexChecked(lib.root);
  const h = track(c.handle);
  let held = true;
  const sink = createIndexSink(h, { root: lib.root, keyRing: ring }, { holdStamps: () => held });
  const repo = await repoOver(sink);
  await rebuildIndexIfNeeded(h, ring, lib, { force: c.needsRebuild !== undefined, onChecked: () => { held = false; } });
  return { h, sink, repo };
}

/** As the command-line tool opens one (apps/cli/src/session.ts): the index as it is, no hold and no staleness check. */
async function openAsTheCommandLine(): Promise<{ h: IndexHandle; sink: Sink; repo: Repo }> {
  const h = track(new IndexHandle(lib.root));
  const sink = createIndexSink(h, { root: lib.root, keyRing: ring });
  return { h, sink, repo: await repoOver(sink) };
}

/** The index file lost (with its log): the command-line tool then makes one afresh, with no rows, no stamps and no mark. */
const removeIndexFile = async () => {
  for (const s of ["", "-wal", "-shm"]) await rm(join(lib.root, INDEX_FILE) + s, { force: true });
};
/** How many of P's sources the index lists. */
const listed = (h: IndexHandle) => search(h.db, { projectId: pid }).total;
/** How many of a project's sources the index lists. */
const listedIn = (h: IndexHandle, projectId: string) => search(h.db, { projectId }).total;
/** Where backups are written and read: a fixed, non-removable disk. */
const onDisk = (): LocationEnv => ({ homeDir: tmp, platform: "linux", mounts: [{ path: "/", removable: false, network: false }] });
/** One ordinary edit in the project. */
const edit = (repo: Repo) => repo.updateSource(pid, first, { publisher: "Port" });
/** What the index says of the outside change: whether it counts as needing a rebuild, and whether search finds the source. */
const seen = async (h: IndexHandle) => ({ stale: await isIndexStale(lib.root, h.db, ring), found: search(h.db, { text: "elsewhere" }).total === 1 });
/** The fault: the index counts as current and does not hold the change. */
const HIDDEN = { stale: false, found: false };

/** A change-log line id that sorts before every id this test run makes (a UUIDv7 of 2022): a device whose clock is behind. */
const olderId = (i: number) => `01800000-0000-7000-8000-${i.toString(16).padStart(12, "0")}`;
/** A change-log line of P with the given id. */
const lineFor = (id: string) => `${JSON.stringify({ id, at: NOW, author: "x", device: "d", projectId: pid, entity: { type: "source", id: first }, op: "update", path: "/publisher", value: "Elsewhere" })}\n`;

/**
 * The change made outside the app by a writer whose clock is behind: a real source made by something that feeds no
 * index, its change-log lines then carrying ids older than any the index counted (as that writer's UUIDv7s would).
 */
async function madeElsewhereByAnOlderClock(at = NOW): Promise<void> {
  const month = `${at.slice(0, 7)}.jsonl`;
  const log = join(folder, "changes", month);
  const before = await readFile(log, "utf8").catch(() => "");
  const kept = before.split("\n").filter(Boolean).length;
  // On a copy of the handle: another program is no later opening of the app's library, whose repository goes on (FR-967).
  await (await repoOver(undefined, at, { ...lib })).createSource(pid, draft("Made elsewhere"), files(), { provenance: prov() });
  const lines = (await readFile(log, "utf8")).split("\n").filter(Boolean);
  let i = 0;
  const out = lines.map((l, n) => (n < kept ? l : JSON.stringify({ ...(JSON.parse(l) as object), id: olderId(++i) })));
  await writeFile(log, `${out.join("\n")}\n`);
  expect(i).toBeGreaterThan(0);
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr913-"));
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  pdf = join(tmp, "input.pdf");
  await writeFile(pdf, Buffer.from("%PDF-1.7\nhello\n%%EOF\n"));
  // Three sources on disk, indexed: the index is current.
  const h = track(new IndexHandle(lib.root));
  const repo = await repoOver(createIndexSink(h, { root: lib.root, keyRing: ring }));
  const project = (await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } })).project;
  pid = project.id;
  folder = join(lib.root, project.folder);
  rel = project.folder;
  first = (await repo.createSource(pid, draft("Harbour ledger"), files(), { provenance: prov() })).source.id;
  for (const t of ["Salt marsh survey", "Tide tables"]) await repo.createSource(pid, draft(t), files(), { provenance: prov() });
  h.close();
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const h of handles.splice(0)) {
    try {
      h.close();
    } catch {
      // closed
    }
  }
  await lib.close();
  ring.clear();
  await rm(tmp, { recursive: true, force: true });
});

describe("FR-913: the index file gone, one governed write does not make the nearly empty index count as current", () => {
  it("T1: a project made by the command-line tool", async () => {
    await removeIndexFile();
    const tool = await openAsTheCommandLine();
    expect(listed(tool.h)).toBe(0);
    expect(await isIndexStale(lib.root, tool.h.db, ring)).toBe(true);
    await tool.repo.createProject({ name: "Q", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    expect(tool.repo.indexErrors).toEqual([]);
    expect({ stale: await isIndexStale(lib.root, tool.h.db, ring), listed: listed(tool.h) }).toEqual({ stale: true, listed: 0 });
    tool.h.close();
    const app = await openAsTheApp();
    expect(listed(app.h)).toBe(3);
  });

  it("T2: an encrypted project unlocked by the command-line tool", async () => {
    const maker = await openAsTheCommandLine();
    const s = (await maker.repo.createProject({ name: "S", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "pw" } })).project.id;
    await maker.repo.createSource(s, draft("Sealed notes"), files(), { provenance: prov() });
    maker.h.close();
    ring.clear(); // a new process: S is locked
    await removeIndexFile();
    const tool = await openAsTheCommandLine();
    await tool.repo.unlockProject(s, "pw");
    expect(tool.repo.indexErrors).toEqual([]);
    expect({ stale: await isIndexStale(lib.root, tool.h.db, ring), listed: listed(tool.h) }).toEqual({ stale: true, listed: 0 });
    tool.h.close();
    const app = await openAsTheApp();
    expect(listed(app.h)).toBe(3);
  });

  it("T3: the index file left unstamped by an earlier session, then a project made", async () => {
    await removeIndexFile();
    const earlier = await openAsTheCommandLine();
    await edit(earlier.repo); // FR-897's repair: vouches for nothing, the file now exists with no stamps
    expect(getMeta(earlier.h.db, "projectStamps")).toBeUndefined();
    earlier.h.close();
    const tool = await openAsTheCommandLine();
    await tool.repo.createProject({ name: "Q", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    expect({ stale: await isIndexStale(lib.root, tool.h.db, ring), listed: listed(tool.h) }).toEqual({ stale: true, listed: 1 });
  });

  it("T2b: the library's only project is encrypted and the command-line tool unlocks it", async () => {
    const lib2 = await createLibrary(join(tmp, "Lib2"), "Lib2", deps());
    try {
      const maker = await openTestRepo(lib2, ring, { clock: () => new Date(NOW), tz: "UTC", actor: "tester", scryptN: 2 ** 10 });
      const s = (await maker.createProject({ name: "S", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "pw" } })).project.id;
      await maker.createSource(s, draft("Sealed notes"), files(), { provenance: prov() });
      ring.clear();
      const h = track(new IndexHandle(lib2.root)); // the index file gone (never made here)
      const tool = await openTestRepo(lib2, ring, { clock: () => new Date(NOW), tz: "UTC", actor: "tester", scryptN: 2 ** 10, index: createIndexSink(h, { root: lib2.root, keyRing: ring }) });
      await tool.unlockProject(s, "pw");
      expect(tool.indexErrors).toEqual([]);
      expect(await isIndexStale(lib2.root, h.db, ring)).toBe(true);
    } finally {
      await lib2.close();
    }
  });

  it("T8: a library begun empty: a project made meanwhile by something that feeds no index is not vouched for by the next project's write", async () => {
    const lib2 = await createLibrary(join(tmp, "Lib2"), "Lib2", deps());
    try {
      const h = track(new IndexHandle(lib2.root));
      const app = await openTestRepo(lib2, ring, { clock: () => new Date(NOW), tz: "UTC", actor: "tester", scryptN: 2 ** 10, index: createIndexSink(h, { root: lib2.root, keyRing: ring }) });
      // On a copy of the handle: another program is no later opening of the app's library, whose repository goes on (FR-967).
      const outside = await openTestRepo({ ...lib2 }, ring, { clock: () => new Date(NOW), tz: "UTC", actor: "tester", scryptN: 2 ** 10 });
      const p2 = (await outside.createProject({ name: "Made elsewhere", governanceYaml: OPEN_GOV, encryption: { enabled: false } })).project.id;
      await outside.createSource(p2, draft("Unseen"), files(), { provenance: prov() });
      await app.createProject({ name: "Q", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
      expect(await isIndexStale(lib2.root, h.db, ring)).toBe(true);
    } finally {
      await lib2.close();
    }
  });

  it("T9: an index holding rows but no stamps, every project folder then removed by hand: the tool's next project does not make it current", async () => {
    await removeIndexFile();
    const earlier = await openAsTheCommandLine();
    await edit(earlier.repo); // the lost index now holds a row of P, and no stamps
    expect(getMeta(earlier.h.db, "projectStamps")).toBeUndefined();
    earlier.h.close();
    await lib.close();
    await rm(folder, { recursive: true, force: true }); // P removed outside the app: the library has no project folder
    lib = await openLibrary(lib.root, deps());
    const tool = await openAsTheCommandLine();
    await tool.repo.createProject({ name: "Q", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    expect(tool.repo.indexErrors).toEqual([]);
    expect({ stale: await isIndexStale(lib.root, tool.h.db, ring), listed: listed(tool.h) }).toEqual({ stale: true, listed: 1 });
    tool.h.close();
    const app = await openAsTheApp();
    expect(listed(app.h)).toBe(0);
  });

  /** An index file with no stamps holding one row of `kind` for a project no longer on disk; then the tool's next project; whether the index is stale. */
  async function afterGhost(kind: "projects" | "review_items" | "jobs" | "jobs without a project"): Promise<boolean> {
    await removeIndexFile();
    const earlier = await openAsTheCommandLine();
    const db = earlier.h.db;
    if (kind === "projects") db.prepare("INSERT INTO projects (id, name, folder, encrypted, created_at) VALUES ('ghost', 'Ghost', 'Projects/Ghost', 0, ?)").run(NOW);
    if (kind === "review_items") db.prepare("INSERT INTO review_items (id, project_id, kind, status, payload_json, created_at) VALUES ('r1', 'ghost', 'import', 'pending', '{}', ?)").run(NOW);
    if (kind === "jobs") db.prepare("INSERT INTO jobs (id, project_id, kind, status, payload_json, created_at) VALUES ('j1', 'ghost', 'x', 'queued', '{}', ?)").run(NOW);
    if (kind === "jobs without a project") db.prepare("INSERT INTO jobs (id, project_id, kind, status, payload_json, created_at) VALUES ('j1', NULL, 'x', 'queued', '{}', ?)").run(NOW);
    expect(getMeta(db, "projectStamps")).toBeUndefined();
    earlier.h.close();
    await lib.close();
    await rm(folder, { recursive: true, force: true }); // the library has no project folder
    lib = await openLibrary(lib.root, deps());
    const tool = await openAsTheCommandLine();
    await tool.repo.createProject({ name: "Q", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    expect(tool.repo.indexErrors).toEqual([]);
    return isIndexStale(lib.root, tool.h.db, ring);
  }

  it("T18: a project row of a removed project in an index with no stamps: the tool's next project does not make it current", async () => {
    expect(await afterGhost("projects")).toBe(true);
  });

  it("T19: a review item of a removed project in an index with no stamps: the tool's next project does not make it current", async () => {
    expect(await afterGhost("review_items")).toBe(true);
  });

  it("T20: a job of a removed project in an index with no stamps: the tool's next project does not make it current", async () => {
    expect(await afterGhost("jobs")).toBe(true);
  });

  it("T21: a job of no project does not stop a library's first stamp: the index stays current", async () => {
    expect(await afterGhost("jobs without a project")).toBe(false);
  });

  it("T24: an index that may not keep a stamp does not read the project's change log for it", async () => {
    await removeIndexFile();
    const tool = await openAsTheCommandLine(); // an index with no stamps, in a library that had a project folder
    changeLogReads.length = 0;
    await tool.sink.indexProject({ ...tool.repo.getProject(pid) });
    expect(getMeta(tool.h.db, "projectStamps")).toBeUndefined();
    expect(changeLogReads).toEqual([]);
  });

  it("T13: a restore by the command-line tool into a lost index leaves it stale, and the app's next open lists everything", async () => {
    const app = await openAsTheApp();
    const b = await backupProject(app.repo, pid, { locationEnv: onDisk() });
    app.h.close();
    await removeIndexFile();
    const tool = await openAsTheCommandLine();
    const r = await restoreBackup(tool.repo, b.path, { locationEnv: onDisk() });
    expect(tool.repo.indexErrors).toEqual([]);
    expect(listedIn(tool.h, r.projectId)).toBe(3);
    expect(await isIndexStale(lib.root, tool.h.db, ring)).toBe(true);
    tool.h.close();
    const again = await openAsTheApp();
    expect(listedIn(again.h, pid)).toBe(3);
    expect(listedIn(again.h, r.projectId)).toBe(3);
  });

  it("T14: a restore into a new library by the command-line tool (its sink began empty) leaves the index current and complete", async () => {
    const maker = await openAsTheCommandLine();
    const b = await backupProject(maker.repo, pid, { locationEnv: onDisk() });
    maker.h.close();
    const lib2 = await createLibrary(join(tmp, "Lib2"), "Lib2", deps());
    try {
      const h = track(new IndexHandle(lib2.root));
      const repo = await openTestRepo(lib2, ring, { clock: () => new Date(NOW), tz: "UTC", actor: "tester", scryptN: 2 ** 10, index: createIndexSink(h, { root: lib2.root, keyRing: ring }) });
      const r = await restoreBackup(repo, b.path, { locationEnv: onDisk() });
      const out = { stale: await isIndexStale(lib2.root, h.db, ring), listedR: listedIn(h, r.projectId), errors: repo.indexErrors.length };
      expect(out).toEqual({ stale: false, listedR: 3, errors: 0 });
    } finally {
      await lib2.close();
    }
  });

  // Guards: they passed before the repair and must still pass.
  it("G1: a new library opened by the command-line tool: its first project and sources keep the index current", async () => {
    const lib2 = await createLibrary(join(tmp, "Lib2"), "Lib2", deps());
    try {
      const h = track(new IndexHandle(lib2.root));
      const repo = await openTestRepo(lib2, ring, { clock: () => new Date(NOW), tz: "UTC", actor: "tester", scryptN: 2 ** 10, index: createIndexSink(h, { root: lib2.root, keyRing: ring }) });
      const q = (await repo.createProject({ name: "Q", governanceYaml: OPEN_GOV, encryption: { enabled: false } })).project.id;
      await repo.createSource(q, draft("Kept"), files(), { provenance: prov() });
      expect(repo.indexErrors).toEqual([]);
      expect(await isIndexStale(lib2.root, h.db, ring)).toBe(false);
    } finally {
      await lib2.close();
    }
  });

  it("G2: a new library opened as the service opens one (newLibrary): its first project keeps the index current", async () => {
    const lib2 = await createLibrary(join(tmp, "Lib2"), "Lib2", deps());
    try {
      const c = await openIndexChecked(lib2.root, undefined, { newLibrary: true });
      const h = track(c.handle);
      expect(c.needsRebuild).toBeUndefined();
      const repo = await openTestRepo(lib2, ring, { clock: () => new Date(NOW), tz: "UTC", actor: "tester", scryptN: 2 ** 10, index: createIndexSink(h, { root: lib2.root, keyRing: ring }) });
      const q = (await repo.createProject({ name: "Q", governanceYaml: OPEN_GOV, encryption: { enabled: false } })).project.id;
      await repo.createSource(q, draft("Kept"), files(), { provenance: prov() });
      expect(await isIndexStale(lib2.root, h.db, ring)).toBe(false);
    } finally {
      await lib2.close();
    }
  });
});

describe("FR-924: a restore whose index was written only in part does not count as complete", () => {
  /** Restores a backup of P (or of `project`) in the app; `before` runs ahead of each source's index write, given its number (from 1) and the source. */
  async function restoreP(app: { sink: Sink; repo: Repo }, before: (n: number, source: Source) => void | Promise<void>, project = pid): Promise<string> {
    const b = await backupProject(app.repo, project, { locationEnv: onDisk() });
    const write = app.sink.indexSource;
    let n = 0;
    const spy = vi.spyOn(app.sink, "indexSource").mockImplementation(async (sf, text) => {
      await before(++n, sf.source);
      await write.call(app.sink, sf, text);
    });
    const copy = (await restoreBackup(app.repo, b.path, { locationEnv: onDisk() })).projectId;
    spy.mockRestore();
    return copy;
  }

  it("T25: the second source cannot be written into the index: the index counts as behind, a later edit in the copy does not vouch for it, and the app's next open lists all three", async () => {
    const app = await openAsTheApp();
    const copy = await restoreP(app, (n) => {
      if (n === 2) throw new Error("disk");
    });
    expect(app.repo.indexErrors.map((e) => e.op)).toEqual(["project.restored"]);
    const { items } = search(app.h.db, { projectId: copy });
    expect(items).toHaveLength(1); // the first source is in the index, the others are not
    const stale = await isIndexStale(lib.root, app.h.db, ring);
    await app.repo.updateSource(copy, items[0]!.id, { publisher: "Port" });
    const staleAfterAnEdit = await isIndexStale(lib.root, app.h.db, ring);
    app.h.close();
    const again = await openAsTheApp();
    expect({ stale, staleAfterAnEdit, listed: listedIn(again.h, copy) }).toEqual({ stale: true, staleAfterAnEdit: true, listed: 3 });
  });

  it("T26: before each source's write the index counts as behind, so an app that stops there finds it so at its next open; once all three are written it is current", async () => {
    const app = await openAsTheApp();
    const staleBefore: boolean[] = [];
    const copy = await restoreP(app, async () => void staleBefore.push(await isIndexStale(lib.root, app.h.db, ring)));
    expect(app.repo.indexErrors).toEqual([]);
    expect(staleBefore).toEqual([true, true, true]);
    expect({ stale: await isIndexStale(lib.root, app.h.db, ring), listed: listedIn(app.h, copy) }).toEqual({ stale: false, listed: 3 });
  });

  it("T27: a later source of the copy cannot be read: the error is noted, the index counts as behind, the app's next open lists the two others and is then current", async () => {
    const app = await openAsTheApp();
    const copy = await restoreP(app, async (n, source) => {
      if (n !== 1) return;
      const sources = join(lib.root, app.repo.getProject(source.projectIds[0]!).folder, "Sources");
      for (const name of await readdir(sources)) {
        const file = join(sources, name, "source.json");
        if ((await readFile(file, "utf8")).includes(source.id)) continue; // the one being written
        await rm(file);
        return;
      }
    });
    expect(app.repo.indexErrors.map((e) => e.op)).toEqual(["project.restored"]);
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(true);
    app.h.close();
    const again = await openAsTheApp();
    expect(listedIn(again.h, copy)).toBe(2);
    expect(await rebuildIndexIfNeeded(again.h, ring, lib)).toBeUndefined(); // not rebuilt at every opening
  });

  it("T28: the copy of an unlocked encrypted project, its second source not written into the index: the index counts as behind, and the next open lists all three", async () => {
    const app = await openAsTheApp();
    const s = (await app.repo.createProject({ name: "S", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "pw" } })).project.id;
    for (const t of ["Sealed notes", "Sealed letters", "Sealed maps"]) await app.repo.createSource(s, draft(t), files(), { provenance: prov() });
    const copy = await restoreP(app, (n) => {
      if (n === 2) throw new Error("disk");
    }, s);
    expect(app.repo.indexErrors.map((e) => e.op)).toEqual(["project.restored"]);
    expect({ stale: await isIndexStale(lib.root, app.h.db, ring), listed: listedIn(app.h, copy) }).toEqual({ stale: true, listed: 1 });
    app.h.close();
    const again = await openAsTheApp();
    expect(listedIn(again.h, copy)).toBe(3);
  });

  it("T29: a restored project without sources: the index is current, and nothing is rebuilt", async () => {
    const app = await openAsTheApp();
    const empty = (await app.repo.createProject({ name: "E", governanceYaml: OPEN_GOV, encryption: { enabled: false } })).project.id;
    const copy = await restoreP(app, () => {}, empty);
    expect(app.repo.indexErrors).toEqual([]);
    expect(app.repo.listSourceIds(copy)).toEqual([]);
    expect(await rebuildIndexIfNeeded(app.h, ring, lib)).toBeUndefined();
  });

  /** What the index holds of a project: how many source rows, and whether a stamp is recorded for it. */
  const held = (h: IndexHandle, projectId: string) => ({
    rows: (h.db.prepare("SELECT COUNT(*) AS n FROM main.sources WHERE project_id = ?").get(projectId) as { n: number }).n,
    stamped: projectId in (JSON.parse(getMeta(h.db, "projectStamps") ?? "{}") as Record<string, unknown>),
  });

  /** S: encrypted, three sources, backed up and then locked, so its restored copy is locked too. Answers the backup's path. */
  async function lockedOriginal(app: { h: IndexHandle; repo: Repo }): Promise<string> {
    const s = (await app.repo.createProject({ name: "S", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "pw" } })).project.id;
    for (const t of ["Sealed notes", "Sealed letters", "Sealed maps"]) await app.repo.createSource(s, draft(t), files(), { provenance: prov() });
    const b = await backupProject(app.repo, s, { locationEnv: onDisk() });
    await app.repo.lockProject(s);
    expect(app.repo.isUnlocked(s)).toBe(false);
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(false); // the baseline: current before the restore
    return b.path;
  }

  /**
   * Restores the locked copy while watching the index: `step` stands for each step the sink's `indexLockedProject` takes
   * on the live index (given its number from 1, the copy's id and the real step). Answers the copy and how often and with
   * which project the sink was asked.
   */
  async function restoreLocked(
    app: { h: IndexHandle; sink: Sink; repo: Repo },
    path: string,
    step: (n: number, copy: string, pass: () => Promise<unknown>) => Promise<unknown>,
  ): Promise<{ copy: string; asked: string[] }> {
    const sink = app.sink as IndexSink & Required<Pick<IndexSink, "indexLockedProject">>;
    const write = sink.indexLockedProject;
    const live = app.h.withLiveDb.bind(app.h);
    // FR-1239 (1): which project's locked write a step on the live index belongs to. Carried by the call itself, so a
    // use of the live index from elsewhere while the locked write runs is not taken for one of its steps.
    const scope = new AsyncLocalStorage<string>();
    let n = 0;
    const asked: string[] = [];
    const onSink = vi.spyOn(sink, "indexLockedProject").mockImplementation(async (p, sources) => {
      asked.push(p.id);
      await scope.run(p.id, () => write.call(sink, p, sources));
    });
    const onHandle = vi.spyOn(app.h, "withLiveDb").mockImplementation((async (s: Parameters<IndexHandle["withLiveDb"]>[0]) => {
      const copy = scope.getStore();
      return copy === undefined ? live(s) : step(++n, copy, () => live(s));
    }) as IndexHandle["withLiveDb"]);
    try {
      const copy = (await restoreBackup(app.repo, path, { passphrase: "pw", locationEnv: onDisk() })).projectId;
      expect(app.repo.isUnlocked(copy)).toBe(false); // else the restore took the readable branch, and this holds nothing
      return { copy, asked };
    } finally {
      onHandle.mockRestore();
      onSink.mockRestore();
    }
  }

  it("L1: a locked copy gets its stamp only after its rows: at no step of the index write is it stamped with fewer than its three sources", async () => {
    const app = await openAsTheApp();
    const path = await lockedOriginal(app);
    const readings: { rows: number; stamped: boolean }[] = [];
    let before: { rows: number; stamped: boolean } | undefined;
    const { copy, asked } = await restoreLocked(app, path, async (_n, id, pass) => {
      before ??= held(app.h, id);
      const answer = await pass();
      readings.push(held(app.h, id));
      return answer;
    });
    expect(asked).toEqual([copy]); // once, and for the copy
    expect(before).toEqual({ rows: 0, stamped: false });
    expect(readings.length).toBeGreaterThan(1); // the row write and the stamp's steps
    expect(readings.filter((r) => r.stamped && r.rows < 3)).toEqual([]);
    // The rows are seen before the stamp, as a step of their own: the first reading with all three is unstamped. (FR-1239
    // (1): not "in the first step"; the rule is only that no stamp comes before the last row.)
    expect(readings.find((r) => r.rows === 3)).toEqual({ rows: 3, stamped: false });
    expect(held(app.h, copy)).toEqual({ rows: 3, stamped: true });
    // The index holds the copy as a locked project.
    expect(app.h.db.prepare("SELECT encrypted, locked FROM main.projects WHERE id = ?").get(copy)).toEqual({ encrypted: 1, locked: 1 });
    expect(app.repo.indexErrors).toEqual([]);
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(false);
  });

  it("L1b (FR-1239 (2)): the project's own row in the index keeps `locked = 0` when the project is locked, and nothing reads it: every answer about the locked project is the same with the column at 1", async () => {
    const app = await openAsTheApp();
    const s = (await app.repo.createProject({ name: "S", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "pw" } })).project.id;
    for (const t of ["Sealed notes", "Sealed letters", "Sealed maps"]) await app.repo.createSource(s, draft(t), files(), { provenance: prov() });
    const projectRow = () => app.h.db.prepare("SELECT encrypted, locked FROM main.projects WHERE id = ?").get(s);
    expect(projectRow()).toEqual({ encrypted: 1, locked: 0 });
    await app.repo.lockProject(s);
    expect(app.repo.isUnlocked(s)).toBe(false);
    // The state found, not a rule: a lock drops the project's in-memory rows and writes nothing to the index on disk, so
    // the column stays as the create left it. A change that keeps the column turns this line, and nothing else here.
    expect(projectRow()).toEqual({ encrypted: 1, locked: 0 });
    /** Every answer the index gives about the project: what a list, a search and the staleness check take from it. */
    const answers = async () => ({
      view: app.h.db.prepare("SELECT id, title, locked FROM v_sources WHERE project_id = ? ORDER BY id").all(s),
      inMemory: (app.h.db.prepare("SELECT COUNT(*) AS n FROM temp.t_sources WHERE project_id = ?").get(s) as { n: number }).n,
      onDisk: app.h.db.prepare("SELECT id, title, locked FROM main.sources WHERE project_id = ? ORDER BY id").all(s),
      listed: search(app.h.db, { projectId: s }),
      byText: search(app.h.db, { text: "sealed" }).total,
      stale: await isIndexStale(lib.root, app.h.db, ring),
    });
    const asLeft = await answers();
    expect(asLeft.view).toHaveLength(3);
    for (const r of asLeft.view) expect(r).toMatchObject({ title: "", locked: 1 });
    expect(asLeft.onDisk).toEqual(asLeft.view); // no title of an encrypted project is on disk, locked or not
    expect(asLeft.inMemory).toBe(0);
    expect(asLeft.listed.total).toBe(3);
    expect(asLeft.listed.items.map((i) => ({ title: i.title, locked: i.locked }))).toEqual(Array(3).fill({ title: "", locked: true }));
    expect({ byText: asLeft.byText, stale: asLeft.stale }).toEqual({ byText: 0, stale: false });
    // The column set by hand to what a locked project's row would say, and back: no answer moves, and nothing is rebuilt.
    const set = app.h.db.prepare("UPDATE main.projects SET locked = ? WHERE id = ?");
    expect(set.run(1, s).changes).toBe(1);
    expect(projectRow()).toEqual({ encrypted: 1, locked: 1 });
    expect(await answers()).toEqual(asLeft);
    expect(await rebuildIndexIfNeeded(app.h, ring, lib)).toBeUndefined();
    set.run(0, s);
    expect(await answers()).toEqual(asLeft);
    expect(await rebuildIndexIfNeeded(app.h, ring, lib)).toBeUndefined();
    // The column's other writers: a rebuild that finds the key absent writes 1, an unlock writes 0.
    await rebuildIndexIfNeeded(app.h, ring, lib, { force: true });
    expect(projectRow()).toEqual({ encrypted: 1, locked: 1 });
    expect(await answers()).toEqual(asLeft);
    await app.repo.unlockProject(s, "pw");
    expect(projectRow()).toEqual({ encrypted: 1, locked: 0 });
    expect((app.h.db.prepare("SELECT title, locked FROM v_sources WHERE project_id = ? ORDER BY title").all(s))).toEqual(
      ["Sealed letters", "Sealed maps", "Sealed notes"].map((title) => ({ title, locked: 0 })),
    );
    expect(app.repo.indexErrors).toEqual([]);
  });

  it("L2: a locked copy's rows cannot be written (an error with the code ENOENT): the error is noted, the copy has no stamp, the index counts as behind, and the app's next open lists all three", async () => {
    const app = await openAsTheApp();
    const path = await lockedOriginal(app);
    const { copy, asked } = await restoreLocked(app, path, async (n, _id, pass) => {
      if (n === 1) await readFile(join(tmp, "not-there")); // the file system's own ENOENT
      return pass();
    });
    expect(asked).toEqual([copy]);
    expect(app.repo.indexErrors.map((e) => ({ op: e.op, code: (e.error as NodeJS.ErrnoException).code }))).toEqual([{ op: "project.restored", code: "ENOENT" }]);
    expect(app.repo.listSourceIds(copy)).toHaveLength(3); // the restore itself answered: the copy is there
    expect(held(app.h, copy)).toEqual({ rows: 0, stamped: false });
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(true);
    app.h.close();
    const again = await openAsTheApp();
    expect(held(again.h, copy)).toEqual({ rows: 3, stamped: true });
    expect(await rebuildIndexIfNeeded(again.h, ring, lib)).toBeUndefined(); // not rebuilt at every opening
  });

  it("L3: a locked copy's rows cannot be written (an ordinary error, with no code): the error is noted all the same, the copy has no stamp, and the index counts as behind", async () => {
    const app = await openAsTheApp();
    const path = await lockedOriginal(app);
    const { copy, asked } = await restoreLocked(app, path, async (n, _id, pass) => {
      if (n === 1) throw new Error("disk");
      return pass();
    });
    expect(asked).toEqual([copy]);
    expect(app.repo.indexErrors.map((e) => ({ op: e.op, message: (e.error as Error).message }))).toEqual([{ op: "project.restored", message: "disk" }]);
    expect(app.repo.listSourceIds(copy)).toHaveLength(3);
    expect(held(app.h, copy)).toEqual({ rows: 0, stamped: false });
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(true);
  });

  it("L4 (FR-1239 (1)): a locked write for a project that arrives while an unlock's load is reading one of its sources: the load does not write that source over the locked row", async () => {
    const app = await openAsTheApp();
    const s = (await app.repo.createProject({ name: "S", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "pw" } })).project.id;
    for (const t of ["Sealed notes", "Sealed letters", "Sealed maps"]) await app.repo.createSource(s, draft(t), files(), { provenance: prov() });
    const sink = app.sink as IndexSink & Required<Pick<IndexSink, "indexLockedProject">>;
    // What a manifest says of the three (id, type, folder), in the order the load reads their folders.
    const entries = (app.h.db.prepare("SELECT id, type, folder FROM main.sources WHERE project_id = ? ORDER BY folder").all(s) as { id: string; type: string; folder: string }[]).map((e) => ({ ...e, files: [] }));
    expect(entries).toHaveLength(3);
    const rowOf = (id: string) => app.h.db.prepare("SELECT title, locked FROM v_sources WHERE id = ?").get(id);
    for (const e of entries) expect(rowOf(e.id)).toMatchObject({ locked: 0 });
    let reads = 0;
    const out = await indexUnlockedProject(app.h.db, lib.root, ring, s, async () => {}, {
      afterRead: async () => {
        // The second source is read and not yet written: the locked write comes now (the key stays in the ring).
        if (++reads === 2) await sink.indexLockedProject(app.repo.getProject(s), entries);
      },
    });
    expect(reads).toBe(3);
    // The source being read then is not written by the load: its row is the locked write's.
    expect(out).toEqual({ indexed: 2, errors: [] });
    expect(rowOf(entries[1]!.id)).toEqual({ title: "", locked: 1 });
    // The state found, not a rule (FR-1239, for the record): the source loaded before the locked write is left as a locked
    // row too, and the one loaded after it is shown, in a project whose key is in the ring.
    expect(rowOf(entries[0]!.id)).toEqual({ title: "", locked: 1 });
    expect(rowOf(entries[2]!.id)).toMatchObject({ locked: 0 });
  });

  it("E1: the second source's index write fails with the code ENOENT: the error is noted like any other, the index counts as behind, a later edit in the copy does not vouch for it, and the app's next open lists all three", async () => {
    const app = await openAsTheApp();
    const copy = await restoreP(app, async (n) => {
      if (n === 2) await readFile(join(tmp, "not-there")); // the file system's own ENOENT
    });
    expect(app.repo.indexErrors.map((e) => ({ op: e.op, code: (e.error as NodeJS.ErrnoException).code }))).toEqual([{ op: "project.restored", code: "ENOENT" }]);
    const { items } = search(app.h.db, { projectId: copy });
    expect(items).toHaveLength(1);
    const stale = await isIndexStale(lib.root, app.h.db, ring);
    await app.repo.updateSource(copy, items[0]!.id, { publisher: "Port" });
    const staleAfterAnEdit = await isIndexStale(lib.root, app.h.db, ring);
    app.h.close();
    const again = await openAsTheApp();
    expect({ stale, staleAfterAnEdit, listed: listedIn(again.h, copy) }).toEqual({ stale: true, staleAfterAnEdit: true, listed: 3 });
  });

  // Guards: they passed before the repair and must still pass.
  it("G4: the copy of an unlocked encrypted project: the restore leaves the index current, with the copy's source in it", async () => {
    const app = await openAsTheApp();
    const s = (await app.repo.createProject({ name: "S", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "pw" } })).project.id;
    await app.repo.createSource(s, draft("Sealed notes"), files(), { provenance: prov() });
    const b = await backupProject(app.repo, s, { locationEnv: onDisk() });
    const copy = (await restoreBackup(app.repo, b.path, { locationEnv: onDisk() })).projectId;
    expect(app.repo.indexErrors).toEqual([]);
    expect({ stale: await isIndexStale(lib.root, app.h.db, ring), found: search(app.h.db, { text: "sealed", projectId: copy }).total }).toEqual({ stale: false, found: 1 });
  });

  it("G5: an index sink with no per-change view (`forChange` is optional) is given the copy and each of its sources", async () => {
    const given: string[] = [];
    const repo = await repoOver({ indexProject: (p) => void given.push(p.id), indexSource: (sf) => void given.push(sf.source.id), removeSource() {} });
    const b = await backupProject(repo, pid, { locationEnv: onDisk() });
    const copy = (await restoreBackup(repo, b.path, { locationEnv: onDisk() })).projectId;
    expect(repo.indexErrors).toEqual([]);
    expect(repo.listSourceIds(copy)).toHaveLength(3);
    expect(new Set(given)).toEqual(new Set([copy, ...repo.listSourceIds(copy)]));
  });

  describe("FR-1008: a restored copy's review entries are in the index at once, as a rebuild would write them", () => {
    const REASON = "Consent was withdrawn by letter.";
    type Row = { id: string; project_id: string; source_id: string | null; batch_id: string | null; kind: string; status: string; payload_json: string; created_at: string };
    /** The index's review rows of a project. */
    const reviewRows = (h: IndexHandle, projectId: string) =>
      h.db.prepare("SELECT id, project_id, source_id, batch_id, kind, status, payload_json, created_at FROM main.review_items WHERE project_id = ? ORDER BY id").all(projectId) as Row[];

    /** Two more sources in the project, each with a review entry: one left pending, one decided. */
    async function withEntries(app: { h: IndexHandle; repo: Repo }, project: string): Promise<void> {
      const made: string[] = [];
      for (const t of ["Withdrawn interview", "Withdrawn letter"]) {
        made.push((await app.repo.createSource(project, draft(t), files(), { provenance: prov(), reviewItem: { kind: "verification", fields: {}, reasons: [REASON] } })).source.id);
      }
      const entry = app.h.db.prepare("SELECT id FROM main.review_items WHERE source_id = ?").get(made[1]!) as { id: string };
      await app.repo.reviewedAfterWithdrawal(project, entry.id, "Checked");
      expect(reviewRows(app.h, project).map((r) => r.status).sort()).toEqual(["pending", "resolved"]);
    }

    it("V1: a plain project with a pending and a decided entry: the copy's rows are there after the restore, they name the copy alone, and a rebuild changes none of them", async () => {
      const app = await openAsTheApp();
      await withEntries(app, pid);
      const original = reviewRows(app.h, pid);
      const b = await backupProject(app.repo, pid, { locationEnv: onDisk() });
      const copy = (await restoreBackup(app.repo, b.path, { locationEnv: onDisk() })).projectId;
      expect(app.repo.indexErrors).toEqual([]);
      expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(false);
      const rows = reviewRows(app.h, copy);
      expect(rows.map((r) => r.status).sort()).toEqual(["pending", "resolved"]);
      expect(rows.every((r) => r.payload_json.includes(REASON))).toBe(true);
      // The copy's own: its sources, its ids; the original's rows as they were.
      const sources = new Set(app.repo.listSourceIds(copy));
      expect(rows.filter((r) => !sources.has(r.source_id ?? ""))).toEqual([]);
      expect(rows.filter((r) => original.some((o) => o.id === r.id))).toEqual([]);
      expect(reviewRows(app.h, pid)).toEqual(original);
      await rebuildIndex(app.h, ring, lib);
      expect(reviewRows(app.h, copy)).toEqual(rows);
      expect(reviewRows(app.h, pid)).toEqual(original);
    });

    it("V2: an encrypted project restored with its key at hand: the copy's rows are there, without the reasons, and a rebuild changes none of them", async () => {
      const app = await openAsTheApp();
      const s = (await app.repo.createProject({ name: "S", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "pw" } })).project.id;
      await withEntries(app, s);
      const original = reviewRows(app.h, s);
      const b = await backupProject(app.repo, s, { locationEnv: onDisk() });
      const copy = (await restoreBackup(app.repo, b.path, { locationEnv: onDisk() })).projectId;
      expect(app.repo.isUnlocked(copy)).toBe(true);
      expect(app.repo.indexErrors).toEqual([]);
      expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(false);
      const rows = reviewRows(app.h, copy);
      expect(rows.map((r) => r.status).sort()).toEqual(["pending", "resolved"]);
      expect(rows.filter((r) => r.payload_json.includes("reasons") || r.payload_json.includes(REASON))).toEqual([]);
      const sources = new Set(app.repo.listSourceIds(copy));
      expect(rows.filter((r) => !sources.has(r.source_id ?? ""))).toEqual([]);
      expect(rows.filter((r) => original.some((o) => o.id === r.id))).toEqual([]);
      await rebuildIndex(app.h, ring, lib);
      expect(reviewRows(app.h, copy)).toEqual(rows);
      expect(reviewRows(app.h, s)).toEqual(original);
    });

    /** A reason for a duplicate as a hand or another program could write it: a sentence that names someone. */
    const DUP = "Same interview as the one with Ama Test";
    const dupItem = (existing: string) => ({ kind: "import" as const, fields: { "/title": "unverified" }, reasons: [REASON], confidence: 0.5, method: "filename", duplicateOf: { sourceId: existing, reason: DUP } });

    it("V2b (FR-1264): an encrypted project's row holds the duplicate's id and not the reason given for it, on a write, after a rebuild and in a restored copy; the sealed file keeps the reason; a plain project's row is as it was", async () => {
      const app = await openAsTheApp();
      const made = (await app.repo.createProject({ name: "S", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "pw" } })).project;
      const s = made.id;
      const existing = (await app.repo.createSource(s, draft("Interview, first copy"), files(), { provenance: prov() })).source.id;
      const second = (await app.repo.createSource(s, draft("Interview, second copy"), files(), { provenance: prov(), reviewItem: dupItem(existing) })).source.id;
      // Step 3: the row an ordinary write makes.
      const original = reviewRows(app.h, s);
      expect.soft(original).toHaveLength(1);
      expect.soft(original[0]?.source_id).toBe(second);
      expect.soft(JSON.parse(original[0]?.payload_json ?? "null"), "step 3: the payload").toEqual({ fields: { "/title": "unverified" }, confidence: 0.5, method: "filename", duplicateOf: { sourceId: existing } });
      expect.soft(original[0]?.payload_json, "step 3: the key order").toBe(JSON.stringify({ fields: { "/title": "unverified" }, confidence: 0.5, method: "filename", duplicateOf: { sourceId: existing } }));
      expect.soft(original.filter((r) => r.payload_json.includes(DUP) || r.payload_json.includes("reason")), "step 3: no reason in the row").toEqual([]);
      // Step 4: the sealed file has the whole entry, which is what the queue reads.
      const listed = await listProjectReview(app.repo, s);
      expect.soft(listed.items.map((e) => ({ sourceId: e.sourceId, duplicateOf: e.duplicateOf, reasons: e.reasons })), "step 4: the file's entry").toEqual([{ sourceId: second, duplicateOf: { sourceId: existing, reason: DUP }, reasons: [REASON] }]);
      expect.soft(await readFile(join(lib.root, made.folder, "review", "pending.jsonl"), "utf8"), "step 4: sealed").not.toContain(DUP);
      // Step 5: a rebuild writes the same rows.
      await rebuildIndex(app.h, ring, lib);
      expect.soft(reviewRows(app.h, s), "step 5: after a rebuild").toEqual(original);
      // Step 6: a restored copy.
      const b = await backupProject(app.repo, s, { locationEnv: onDisk() });
      const copy = (await restoreBackup(app.repo, b.path, { locationEnv: onDisk() })).projectId;
      expect.soft(app.repo.indexErrors).toEqual([]);
      const rows = reviewRows(app.h, copy);
      expect.soft(rows).toHaveLength(1);
      const dup = (JSON.parse(rows[0]?.payload_json ?? "{}") as { duplicateOf?: Record<string, unknown> }).duplicateOf ?? {};
      expect.soft(Object.keys(dup), "step 6: one key").toEqual(["sourceId"]);
      expect.soft(rows.filter((r) => r.payload_json.includes(DUP) || r.payload_json.includes("reason")), "step 6: no reason in the copy's row").toEqual([]);
      const sources = app.repo.listSourceIds(copy);
      expect.soft(sources, "step 6: the id is a source of the copy").toContain(dup["sourceId"]);
      expect.soft([existing, second], "step 6: not a source of the original").not.toContain(dup["sourceId"]);
      expect.soft(dup["sourceId"], "step 6: the other source of the copy").not.toBe(rows[0]?.source_id);
      expect.soft((await listProjectReview(app.repo, copy)).items.map((e) => e.duplicateOf), "step 6: the copy's file").toEqual([{ sourceId: dup["sourceId"], reason: DUP }]);
      await rebuildIndex(app.h, ring, lib);
      expect.soft(reviewRows(app.h, copy), "step 6: a rebuild changes none of the copy's rows").toEqual(rows);
      expect.soft(reviewRows(app.h, s), "step 6: nor the original's").toEqual(original);
      // Step 7: the plain project's row is whole.
      const plain = (await app.repo.createSource(pid, draft("Plain second copy"), files(), { provenance: prov(), reviewItem: dupItem(first) })).source.id;
      const plainRows = reviewRows(app.h, pid);
      expect.soft(plainRows.map((r) => r.source_id), "step 7").toEqual([plain]);
      expect.soft(plainRows[0]?.payload_json, "step 7: the plain payload as text").toBe(JSON.stringify({ fields: { "/title": "unverified" }, confidence: 0.5, method: "filename", duplicateOf: { sourceId: first, reason: DUP }, reasons: [REASON] }));
    });

    it("V2c (FR-1264): a line made outside the app whose duplicate is not an id as a text: the encrypted row has no duplicate at all, the plain row has it as given", () => {
      const base: ReviewEntry = { id: "r1", projectId: "p1", sourceId: "s1", kind: "import", status: "pending", fields: { "/title": "unverified" }, reasons: [REASON], createdAt: NOW };
      const odd = (duplicateOf: unknown): ReviewEntry => ({ ...base, duplicateOf: duplicateOf as ReviewEntry["duplicateOf"] });
      const shapes: unknown[] = [{ sourceId: { note: DUP }, reason: DUP }, { sourceId: 7, reason: DUP }, { reason: DUP }, DUP, [DUP]];
      for (const d of shapes) {
        expect.soft(reviewRow(odd(d), true).payload, JSON.stringify(d)).toEqual({ fields: { "/title": "unverified" } });
        expect.soft(reviewRow(odd(d), false).payload, JSON.stringify(d)).toEqual({ fields: { "/title": "unverified" }, duplicateOf: d, reasons: [REASON] });
      }
      // The ordinary shape, and one with more than the two keys: the id alone.
      expect.soft(reviewRow(odd({ sourceId: "s0", reason: DUP, note: DUP }), true).payload).toEqual({ fields: { "/title": "unverified" }, duplicateOf: { sourceId: "s0" } });
      expect.soft(reviewRow(base, true).payload).toEqual({ fields: { "/title": "unverified" } });
      // Neither the entry's status nor its kind brings the reason back: a decided entry and one of the other kind.
      const whole = { sourceId: "s0", reason: DUP };
      const others: [string, ReviewEntry][] = [["resolved", { ...base, status: "resolved", resolvedAt: NOW, duplicateOf: whole }], ["verification", { ...base, kind: "verification", duplicateOf: whole }], ["both", { ...base, kind: "verification", status: "resolved", duplicateOf: whole }]];
      for (const [name, e] of others) {
        expect.soft(reviewRow(e, true).payload, name).toEqual({ fields: { "/title": "unverified" }, duplicateOf: { sourceId: "s0" } });
        expect.soft(JSON.stringify(reviewRow(e, true).payload), name).not.toContain("reason");
        expect.soft(reviewRow(e, false).payload, name).toEqual({ fields: { "/title": "unverified" }, duplicateOf: whole, reasons: [REASON] });
      }
      // A duplicate that is there but empty (null, an empty text, 0): no `duplicateOf` key in either row, as before.
      for (const d of [null, "", 0]) {
        expect.soft(JSON.stringify(reviewRow(odd(d), true).payload), `encrypted ${JSON.stringify(d)}`).toBe(JSON.stringify({ fields: { "/title": "unverified" } }));
        expect.soft(JSON.stringify(reviewRow(odd(d), false).payload), `plain ${JSON.stringify(d)}`).toBe(JSON.stringify({ fields: { "/title": "unverified" }, reasons: [REASON] }));
      }
    });

    it("V3: a review row of the copy cannot be written: the error is noted, the copy has no stamp, the index counts as behind, and the app's next open holds both rows", async () => {
      const app = await openAsTheApp();
      await withEntries(app, pid);
      const b = await backupProject(app.repo, pid, { locationEnv: onDisk() });
      const sink = app.sink as IndexSink & Required<Pick<IndexSink, "indexReviewItem">>;
      const spy = vi.spyOn(sink, "indexReviewItem").mockImplementationOnce(async () => {
        throw new Error("disk");
      });
      // Each review row a per-change view is asked to write is counted: the restore must write them through such a
      // view (FR-924: its writes record no stamp), never through the sink itself.
      let throughView = 0;
      const forChange = sink.forChange!;
      const views = vi.spyOn(sink as IndexSink & Required<Pick<IndexSink, "forChange">>, "forChange").mockImplementation(function (this: IndexSink, projectId, seen) {
        const view = forChange.call(this, projectId, seen);
        const write = view.indexReviewItem;
        if (write) view.indexReviewItem = (row) => (throughView++, write(row));
        return view;
      });
      const copy = (await restoreBackup(app.repo, b.path, { locationEnv: onDisk() })).projectId;
      expect({ asked: spy.mock.calls.length, throughView }).toEqual({ asked: 1, throughView: 1 });
      views.mockRestore();
      spy.mockRestore();
      expect(app.repo.indexErrors.map((e) => ({ op: e.op, message: (e.error as Error).message }))).toEqual([{ op: "project.restored", message: "disk" }]);
      expect(held(app.h, copy)).toEqual({ rows: 5, stamped: false });
      expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(true);
      app.h.close();
      const again = await openAsTheApp();
      expect(reviewRows(again.h, copy).map((r) => r.status).sort()).toEqual(["pending", "resolved"]);
      expect(held(again.h, copy)).toEqual({ rows: 5, stamped: true });
    });

    it("V4: a locked copy has no review row in the index, after the restore and after a rebuild without its key, as any locked project", async () => {
      const app = await openAsTheApp();
      const s = (await app.repo.createProject({ name: "S", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "pw" } })).project.id;
      await withEntries(app, s);
      const b = await backupProject(app.repo, s, { locationEnv: onDisk() });
      await app.repo.lockProject(s);
      expect(app.repo.isUnlocked(s)).toBe(false);
      const { copy } = await restoreLocked(app, b.path, (_n, _id, pass) => pass());
      expect(app.repo.indexErrors).toEqual([]);
      expect(held(app.h, copy)).toEqual({ rows: 2, stamped: true });
      expect(reviewRows(app.h, copy)).toEqual([]);
      await rebuildIndex(app.h, ring, lib);
      expect(reviewRows(app.h, copy)).toEqual([]);
    });
  });
});

describe("FR-916: an outside change-log line older than the last one counted is not absorbed", () => {
  it("T4: the staleness check sees it, and the app's next open finds the change", async () => {
    const app = await openAsTheApp();
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(false);
    await madeElsewhereByAnOlderClock();
    expect(await seen(app.h)).not.toEqual(HIDDEN);
    app.h.close();
    const again = await openAsTheApp();
    expect(search(again.h.db, { text: "elsewhere" }).total).toBe(1);
  });

  it("T5: a governed edit in the project afterwards does not absorb it", async () => {
    const app = await openAsTheApp();
    await madeElsewhereByAnOlderClock();
    await edit(app.repo);
    expect(app.repo.indexErrors).toEqual([]);
    expect(await seen(app.h)).not.toEqual(HIDDEN);
  });

  it("T6: filed under an older month (the writer's clock a month behind), it is seen too", async () => {
    const app = await openAsTheApp();
    await madeElsewhereByAnOlderClock("2026-10-12T10:00:00.000Z");
    expect((await readdir(join(folder, "changes"))).sort()).toEqual(["2026-10.jsonl", "2026-11.jsonl"]);
    expect(await seen(app.h)).not.toEqual(HIDDEN);
  });

  it("T7: a line with an older id appended while a governed change runs is not absorbed by the change's stamp move", async () => {
    const app = await openAsTheApp();
    const log = join(folder, "changes", "2026-11.jsonl");
    const line = `${JSON.stringify({ id: olderId(1), at: NOW, author: "x", device: "d", projectId: pid, entity: { type: "source", id: first }, op: "update", path: "/publisher", value: "Elsewhere" })}\n`;
    // The app's sink declares the per-change view (`forChange`); the line is appended before the change reads `after`.
    const sink = app.sink as IndexSink & Required<Pick<IndexSink, "forChange">>;
    const real = sink.forChange;
    vi.spyOn(sink, "forChange").mockImplementationOnce((p, s) => real.call(sink, p, async () => {
      await appendFile(log, line);
      return s();
    }));
    await edit(app.repo);
    expect(app.repo.indexErrors).toEqual([]);
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(true);
  });

  it("T15: read order: a line appended between the count and the id read of a write outside a change is not absorbed", async () => {
    const app = await openAsTheApp();
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(false);
    // `changeLogReads` is pushed as the id read begins: the line goes into the new project's log there, after its count.
    const push = changeLogReads.push.bind(changeLogReads);
    let fired = false;
    changeLogReads.push = (...rels: string[]) => {
      for (const r of rels) {
        if (!fired && r !== rel) {
          fired = true;
          fs.appendFileSync(join(lib.root, r, "changes", "2026-11.jsonl"), lineFor(olderId(1)));
        }
      }
      return push(...rels);
    };
    try {
      await app.repo.createProject({ name: "Q", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    } finally {
      changeLogReads.push = push;
    }
    expect(fired).toBe(true);
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(true);
  });

  // Guard: it passed before the repair and must still pass (the app's own lines may sort before the newest line on disk).
  it("G3: an own change whose ids sort before the newest line keeps the index current", async () => {
    const log = join(folder, "changes", "2026-11.jsonl");
    await appendFile(log, `${JSON.stringify({ id: "ffffffff-ffff-7fff-bfff-ffffffffffff", at: NOW, author: "x", device: "d", projectId: pid, entity: { type: "source", id: first }, op: "update", path: "/note", value: "x" })}\n`);
    const app = await openAsTheApp(); // stale at open: rebuilt, the far-future line counted
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(false);
    await edit(app.repo);
    expect(app.repo.indexErrors).toEqual([]);
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(false);
  });
});

describe("FR-916: an entry in changes/ that is not a regular file is not a change log; a month file that cannot be read counts nothing", () => {
  /** Root reads every file whatever its permissions: the test of a month file that cannot be read runs as another user (`pnpm test:nonroot`). */
  const asRoot = process.getuid?.() === 0;
  /** What the stamp reads from P's change logs: the count of complete lines, and the newest id. */
  const readFromLogs = async () => ({ lines: await changeLogLines(lib.root, rel), id: await newestProjectChangeId(lib.root, rel, pid, null) });
  /** A change-log line of P whose id sorts after every id this test run makes. */
  const FUTURE = "ffffffff-ffff-7fff-bfff-ffffffffffff";
  const futureLine = () => `${JSON.stringify({ id: FUTURE, at: NOW, author: "x", device: "d", projectId: pid, entity: { type: "source", id: first }, op: "update", path: "/note", value: "x" })}\n`;

  it.each([
    ["older", "2020-01.jsonl"],
    ["newer", "2099-12.jsonl"],
  ])("T10: a folder named like a month file (%s, %s): the app opens, lists P and stays current; the stamp reads what it read before", async (_, name) => {
    const before = await readFromLogs();
    await mkdir(join(folder, "changes", name));
    const app = await openAsTheApp();
    expect(listed(app.h)).toBe(3);
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(false);
    expect(await readFromLogs()).toEqual(before);
  });

  it.each([
    ["older", "2019-01.jsonl"],
    ["newer", "2099-01.jsonl"],
  ])("T11: a symbolic link named like a month file (%s, %s) is not followed: the stamp reads what it read before", async (_, name) => {
    const before = await readFromLogs();
    const outside = join(tmp, "outside.jsonl");
    await writeFile(outside, `${JSON.stringify({ id: olderId(1) })}\n${futureLine()}`);
    await symlink(outside, join(folder, "changes", name));
    expect(await readFromLogs()).toEqual(before);
    const app = await openAsTheApp();
    expect(listed(app.h)).toBe(3);
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(false);
  });

  it.skipIf(asRoot)("T12: a month file that cannot be read counts nothing and does not make the stamp throw; once it can be read its lines count again", async () => {
    const before = await readFromLogs();
    const log = join(folder, "changes", "2026-12.jsonl");
    await writeFile(log, futureLine());
    const readable = await readFromLogs();
    expect(readable).toEqual({ lines: before.lines + 1, id: FUTURE });
    await chmod(log, 0o200); // its owner may write it, but not read it
    expect(await readFromLogs()).toEqual(before);
    const app = await openAsTheApp();
    expect(listed(app.h)).toBe(3);
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(false);
    await chmod(log, 0o600);
    expect(await readFromLogs()).toEqual(readable);
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(true); // its line now read: the index reads behind
  });
});

describe("FR-916: the line count reads only the new bytes of a file whose last line is where it was, else the whole file", () => {
  /** A change-log folder of its own (the counts are cached per path). */
  const dirOf = async () => {
    const root = join(tmp, "cache");
    await mkdir(join(root, "R", "changes"), { recursive: true });
    return { root, log: join(root, "R", "changes", "2026-11.jsonl") };
  };
  const L = (i: number, pad = 0) => `${JSON.stringify({ id: `id-${String(i).padStart(4, "0")}`, v: "x".repeat(pad) })}\n`;

  it("T16: a rollback, then a longer different line appended before any read, is counted right", async () => {
    const { root, log } = await dirOf();
    await writeFile(log, L(1) + L(2));
    expect(await changeLogLines(root, "R")).toBe(2);
    await appendFile(log, L(3));
    expect(await changeLogLines(root, "R")).toBe(3);
    await truncate(log, Buffer.byteLength(L(1) + L(2))); // rolled back
    await appendFile(log, L(9, 40)); // a different, longer line
    expect(await changeLogLines(root, "R")).toBe(3);
    await truncate(log, Buffer.byteLength(L(1) + L(2)));
    await appendFile(log, L(8)); // as long as the line it replaces, no read in between
    await appendFile(log, L(7, 30));
    expect(await changeLogLines(root, "R")).toBe(4);
  });

  it("T17: replaced by rename, or rewritten in place (shorter, as long, longer with the old last line moved), it is counted afresh", async () => {
    const { root, log } = await dirOf();
    await writeFile(log, L(1) + L(2) + L(3));
    expect(await changeLogLines(root, "R")).toBe(3);
    await writeFile(`${log}.tmp`, L(1) + L(5) + L(6));
    await rename(`${log}.tmp`, log);
    expect(await changeLogLines(root, "R")).toBe(3);
    await writeFile(log, L(1) + L(2, 10).slice(0, 5) + "\n"); // shorter, fewer complete lines (same inode)
    expect(await changeLogLines(root, "R")).toBe(2);
    await writeFile(log, L(1) + L(7) + L(8)); // in place, as long as the first version
    expect(await changeLogLines(root, "R")).toBe(3);
    const line = (id: string, n: number) => `${JSON.stringify({ id, pad: "x".repeat(n) })}\n`;
    await writeFile(log, line("a", 80) + line("ghost", 280));
    expect(await changeLogLines(root, "R")).toBe(2);
    await writeFile(log, line("a", 80) + line("b", 180) + line("c", 5) + line("d", 120)); // larger, 4 lines: the old last line's place now inside them
    expect(await changeLogLines(root, "R")).toBe(4);
  });
  it("T22: rewritten in place at the same size with another number of lines and its modification time put back: the change time shows it", async () => {
    const { root, log } = await dirOf();
    await writeFile(log, L(1) + L(2) + L(3));
    await utimes(log, 1_700_000_000, 1_700_000_000);
    expect(await changeLogLines(root, "R")).toBe(3);
    const was = Buffer.byteLength(L(1) + L(2) + L(3));
    // The same number of bytes in two lines: the second one swallows the third.
    const same = L(1) + L(2, Buffer.byteLength(L(3)) + 1).slice(0, Buffer.byteLength(L(2) + L(3)) - 1) + "\n";
    expect(Buffer.byteLength(same)).toBe(was);
    await writeFile(log, same); // the same inode and size, now two lines
    await utimes(log, 1_700_000_000, 1_700_000_000);
    expect(await changeLogLines(root, "R")).toBe(2);
  });

  it("T23: its size and times are taken before it is read: a line appended right after the read, before the count is cached, is counted at the next call", async () => {
    const { root, log } = await dirOf();
    await writeFile(log, L(1) + L(2));
    const real = fs.promises.readFile;
    let once = true;
    (fs.promises as { readFile: unknown }).readFile = async (...a: Parameters<typeof real>) => {
      const data = await real(...a);
      if (once && String(a[0]) === log) {
        once = false;
        fs.appendFileSync(log, L(3));
      }
      return data;
    };
    syncBuiltinESMExports();
    try {
      expect(await changeLogLines(root, "R")).toBe(2);
    } finally {
      (fs.promises as { readFile: unknown }).readFile = real;
      syncBuiltinESMExports();
    }
    expect(once).toBe(false);
    expect(await changeLogLines(root, "R")).toBe(3);
  });
});

describe("FR-1067: sources whose folders arrive after the index was built (a folder that a sync program fills)", () => {
  /** A new opening of the library, as the app's; `rebuilt`: a rebuild began. */
  async function opening(): Promise<{ h: IndexHandle; repo: Repo; rebuilt: boolean }> {
    const c = await openIndexChecked(lib.root);
    const h = track(c.handle);
    let held = true;
    let rebuilt = false;
    const repo = await repoOver(createIndexSink(h, { root: lib.root, keyRing: ring }, { holdStamps: () => held }));
    await rebuildIndexIfNeeded(h, ring, lib, { force: c.needsRebuild !== undefined, onChecked: () => { held = false; }, onStart: () => { rebuilt = true; } });
    return { h, repo, rebuilt };
  }
  /** Source folder `rel` (library-relative) taken away; the function puts it back. */
  async function notHereYet(rel: string): Promise<() => Promise<void>> {
    const away = join(tmp, `away-${Math.random().toString(36).slice(2, 8)}`);
    await rename(join(lib.root, rel), away);
    return () => rename(away, join(lib.root, rel));
  }

  it("the change log is here first: the source is in the list and in search at the first opening after it arrived, and no later opening builds again", async () => {
    const arrive = await notHereYet((await (await repoOver()).getSource(pid, first)).source.folder);
    await removeIndexFile();
    const early = await opening();
    expect({ rebuilt: early.rebuilt, listed: listed(early.h), stale: await isIndexStale(lib.root, early.h.db, ring) }).toEqual({ rebuilt: true, listed: 2, stale: false });
    early.h.close();
    await arrive();
    const later = await opening();
    expect({ listed: listed(later.h), found: search(later.h.db, { text: "harbour" }).total }).toEqual({ listed: 3, found: 1 });
    expect(later.rebuilt).toBe(true);
    later.h.close();
    const again = await opening();
    expect({ rebuilt: again.rebuilt, listed: listed(again.h) }).toEqual({ rebuilt: false, listed: 3 });
  });

  it("a complete index is not built again, nor for what no index can hold: a damaged record, a record that is no source's, a folder without a record, a file, a project left out", async () => {
    const maker = await opening();
    const q = (await maker.repo.createProject({ name: "Q", governanceYaml: OPEN_GOV, encryption: { enabled: false } })).project;
    await maker.repo.createSource(q.id, draft("Of the project left out"), files(), { provenance: prov() });
    expect((await opening()).rebuilt).toBe(false);
    const put = async (name: string, text?: string) => {
      await mkdir(join(folder, "Sources", name));
      if (text !== undefined) await writeFile(join(folder, "Sources", name, "source.json"), text);
    };
    await put("torn", '{"source":{"id":"0190');
    await put("no source's record", JSON.stringify({ source: { id: "0190f0f0-0000-7000-8000-0000000000aa" } }));
    await put("without a record");
    await writeFile(join(folder, "Sources", ".DS_Store"), "x");
    await writeFile(join(lib.root, q.folder, "project.json"), "{ torn");
    // The project that is left out changes the stamps, so one rebuild is due; then none.
    await opening();
    for (let i = 0; i < 2; i++) {
      const o = await opening();
      expect({ rebuilt: o.rebuilt, listed: listed(o.h) }).toEqual({ rebuilt: false, listed: 3 });
    }
  });

  it("an encrypted project: no rebuild while it is locked; the source that arrived is there at the next unlock", async () => {
    const maker = await opening();
    const s = (await maker.repo.createProject({ name: "S", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "pw" } })).project.id;
    const sealed = (await maker.repo.createSource(s, draft("Sealed notes"), files(), { provenance: prov() })).source;
    await maker.repo.createSource(s, draft("Second"), files(), { provenance: prov() });
    maker.h.close();
    const arrive = await notHereYet(sealed.folder);
    ring.clear();
    await removeIndexFile();
    (await opening()).h.close();
    await arrive();
    const later = await opening();
    expect(later.rebuilt).toBe(false);
    await later.repo.unlockProject(s, "pw");
    expect({ listed: listedIn(later.h, s), found: search(later.h.db, { text: "sealed" }).total }).toEqual({ listed: 2, found: 1 });
  });
});
