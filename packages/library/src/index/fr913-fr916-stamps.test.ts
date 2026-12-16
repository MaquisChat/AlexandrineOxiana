/**
 * FR-913 and FR-916: what the index's recorded stamps vouch for.
 * FR-913: an index with no stamps recorded (its file lost, or left unstamped by an earlier session) is not made to count
 * as current by one write through the sink: it stays stale until a rebuild records every project. Only a sink that began
 * on a library with no project folder records a stamp, and then only for the project it wrote.
 * Helpers as in `fr897-outside-change.test.ts`.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Provenance, type SourceDraft } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { createLibrary, type Library } from "../library.js";
import type { Repo } from "../repo/index.js";
import { openTestRepo } from "../repo/testing.js";
import { INDEX_FILE, IndexHandle, createIndexSink, getMeta, isIndexStale, openIndexChecked, rebuildIndexIfNeeded, search } from "./index.js";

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

/** A repo whose writes go to the index through `sink`, or to no index; its clock reads `at`. */
const repoOver = (sink?: Sink, at = NOW): Promise<Repo> =>
  openTestRepo(lib, ring, { clock: () => new Date(at), tz: "UTC", actor: "tester", scryptN: 2 ** 10, ...(sink ? { index: sink } : {}) });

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
/** One ordinary edit in the project. */
const edit = (repo: Repo) => repo.updateSource(pid, first, { publisher: "Port" });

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
      const outside = await openTestRepo(lib2, ring, { clock: () => new Date(NOW), tz: "UTC", actor: "tester", scryptN: 2 ** 10 });
      const p2 = (await outside.createProject({ name: "Made elsewhere", governanceYaml: OPEN_GOV, encryption: { enabled: false } })).project.id;
      await outside.createSource(p2, draft("Unseen"), files(), { provenance: prov() });
      await app.createProject({ name: "Q", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
      expect(await isIndexStale(lib2.root, h.db, ring)).toBe(true);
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
