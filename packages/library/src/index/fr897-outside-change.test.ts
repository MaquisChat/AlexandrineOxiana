/**
 * FR-897: a change made to a project's files outside the app (another program's write, a folder put back from a copy)
 * is not to be hidden by a later write through the index sink. After each of its own writes the sink records the
 * project's stamp as it then is, without knowing whether the index was current before that write. M6
 * (`rebuild-interrupted.test.ts`) covers the time before an open's staleness check; these tests cover the time after
 * it, and the command-line tool, which makes no such check.
 */
import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { newId, type Project, type Provenance, type SourceDraft, type SourceFile } from "@ao/core";
import { addSource, makeKit, makeProject, scratchFile, type Kit } from "../export/test-kit.js";
import { destroyRaw } from "../retention.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { createLibrary, type Library } from "../library.js";
import type { ProjectJson, Repo } from "../repo/index.js";
import { createSourcesRefusing } from "../repo/repo.js";
import { openTestRepo } from "../repo/testing.js";
import * as changesModule from "./changes.js";
import { stampFor, type ChangeStamps, type Stamp } from "./changes.js";
import { INDEX_FILE, IndexHandle, createIndexSink, getMeta, isIndexStale, openIndexChecked, rebuildIndex, rebuildIndexIfNeeded, search, type IndexDb } from "./index.js";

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

/** A repo whose writes go to the index through `sink`, or to no index; on the library's handle, or on `handle`. */
const repoOver = (sink?: Sink, handle: Library = lib): Promise<Repo> =>
  openTestRepo(handle, ring, { clock: () => new Date(NOW), tz: "UTC", actor: "tester", scryptN: 2 ** 10, ...(sink ? { index: sink } : {}) });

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

/**
 * The change made outside the app: a source made in the project by something that feeds no index. Its repository is
 * on a copy of the handle: another program is no later opening of the app's library. A repository opened later on the
 * handle itself would take the place of the app's, which would then refuse every change (FR-967).
 */
const madeElsewhere = async () => (await repoOver(undefined, { ...lib })).createSource(pid, draft("Made elsewhere"), files(), { provenance: prov() });
/** One ordinary edit in the project. */
const edit = (repo: Repo) => repo.updateSource(pid, first, { publisher: "Port" });
/** What the index says of that change: whether it counts as needing a rebuild, and whether search finds the source. */
const seen = async (h: IndexHandle) => ({ stale: await isIndexStale(lib.root, h.db, ring), found: search(h.db, { text: "elsewhere" }).total === 1 });
/** The fault: the index counts as current and does not hold the change. */
const HIDDEN = { stale: false, found: false };

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr897-"));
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

describe("FR-897: a change made outside the app is not hidden by a later write through the sink", () => {
  it("the app has made its staleness check: an edit in the same project does not make the index count as current while it does not hold the change", async () => {
    const app = await openAsTheApp();
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(false);
    // The app stays open across the change, as a running app does: its repository does not read the files again.
    await madeElsewhere();
    // Until the app writes, a staleness check sees the change.
    expect(await seen(app.h)).toEqual({ stale: true, found: false });
    await edit(app.repo);
    expect(await seen(app.h)).not.toEqual(HIDDEN);
  });

  it("the next open of the library finds the change, whatever the app wrote in that project meanwhile", async () => {
    const app = await openAsTheApp();
    await madeElsewhere();
    await edit(app.repo);
    app.h.close();
    const again = await openAsTheApp();
    expect(search(again.h.db, { text: "elsewhere" }).total).toBe(1);
    expect(search(again.h.db, { projectId: pid }).total).toBe(4);
  });

  it("the command-line tool makes no staleness check: one write of it in that project does not hide the change from the app's next open", async () => {
    await madeElsewhere();
    const tool = await openAsTheCommandLine();
    expect(await seen(tool.h)).toEqual({ stale: true, found: false });
    await edit(tool.repo);
    tool.h.close();
    const app = await openAsTheApp();
    expect(search(app.h.db, { text: "elsewhere" }).total).toBe(1);
  });

  it("a write the sink cannot place in a project refreshes every project's stamp: it does not hide the change either", async () => {
    const app = await openAsTheApp();
    await madeElsewhere();
    expect(await seen(app.h)).toEqual({ stale: true, found: false });
    await app.sink.removeSource("unknown-id");
    expect(await seen(app.h)).not.toEqual(HIDDEN);
  });

  it("a project folder put back from an earlier copy: a later write does not keep a source listed whose files are gone", async () => {
    const copy = join(tmp, "copy-of-P");
    await cp(folder, copy, { recursive: true });
    const before = await openAsTheCommandLine();
    await before.repo.createSource(pid, draft("Added later"), files(), { provenance: prov() });
    before.h.close();
    // Put back outside the app: "Added later" is no longer in the files.
    await rm(folder, { recursive: true, force: true });
    await cp(copy, folder, { recursive: true });
    const tool = await openAsTheCommandLine();
    expect(await isIndexStale(lib.root, tool.h.db, ring)).toBe(true);
    expect(search(tool.h.db, { text: "later" }).total).toBe(1);
    await edit(tool.repo);
    tool.h.close();
    const app = await openAsTheApp();
    expect(search(app.h.db, { text: "later" }).total).toBe(0);
  });

  // The bound of the fault: a project's stamp is refreshed by a write in that project, not by one in another.
  it("a write in another project leaves the change to be found", async () => {
    const app = await openAsTheApp();
    const other = (await app.repo.createProject({ name: "Q", governanceYaml: OPEN_GOV, encryption: { enabled: false } })).project.id;
    await madeElsewhere();
    await app.repo.createSource(other, draft("Kept apart"), files(), { provenance: prov() });
    expect(await seen(app.h)).not.toEqual(HIDDEN);
    app.h.close();
    const again = await openAsTheApp();
    expect(search(again.h.db, { text: "elsewhere" }).total).toBe(1);
  });
});

// The tests reach the per-change view through this shape, so that they also ran before the sink declared it.
type Viewing = { forChange?: (p: string, s: () => ChangeStamps | undefined) => { finish(ok: boolean): Promise<void> } };

/** The stamps the index recorded, by project. */
const recorded = (h: IndexHandle): Record<string, Stamp> => JSON.parse(getMeta(h.db, "projectStamps") ?? "{}") as Record<string, Stamp>;
/** P's stamp as its files now give it. */
const filesStamp = async (): Promise<Stamp> =>
  stampFor(lib.root, relative(lib.root, folder), JSON.parse(await readFile(join(folder, "project.json"), "utf8")) as ProjectJson, ring);
/** A change's end (`finish(true)`) with `seen` for P through the app's sink; with no per-change view, today's plain write of a source in P. */
async function settleThrough(app: { sink: Sink; repo: Repo }, seen: () => ChangeStamps | undefined): Promise<void> {
  const sf = await app.repo.getSource(pid, first);
  const view = (app.sink as Viewing).forChange?.(pid, seen) ?? { finish: () => Promise.resolve(app.sink.indexSource(sf)) };
  await view.finish(true);
}
const title = (value: string) => ({ variants: [{ lang: "en", kind: "original" as const, value }] });

describe("FR-897: what a governed change vouches for", () => {
  it("an own change whose index write failed is not hidden by a later edit", async () => {
    const app = await openAsTheApp();
    const spy = vi.spyOn(app.h, "withLiveDb").mockRejectedValueOnce(new Error("disk"));
    await app.repo.createSource(pid, draft("Written unseen"), files(), { provenance: prov() });
    spy.mockRestore();
    expect(app.repo.indexErrors).toHaveLength(1);
    await edit(app.repo);
    const state = { stale: await isIndexStale(lib.root, app.h.db, ring), found: search(app.h.db, { text: "unseen" }).total === 1 };
    expect(state).not.toEqual(HIDDEN);
    app.h.close();
    const again = await openAsTheApp();
    expect(search(again.h.db, { text: "unseen" }).total).toBe(1);
  });

  it("a settle whose stamp after names a line the change did not write moves nothing", async () => {
    const app = await openAsTheApp();
    await madeElsewhere();
    const before = recorded(app.h)[pid]!;
    const after = await filesStamp();
    await settleThrough(app, () => ({ before, after, own: new Set([newId()]) }));
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(true);
  });

  it("a settle with nothing seen moves nothing", async () => {
    const app = await openAsTheApp();
    await madeElsewhere();
    await settleThrough(app, () => undefined);
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(true);
  });

  it("a change with two index writes whose second fails leaves the index stale", async () => {
    const app = await openAsTheApp();
    const pass = app.h.withLiveDb.bind(app.h);
    let lookups = 0;
    // The second source's project lookup (the sink's `info`, the only step that answers a project row) fails.
    const spy = vi.spyOn(app.h, "withLiveDb").mockImplementation((async (step: (db: IndexDb) => unknown) => {
      const out = await pass(step);
      if (out && typeof out === "object" && "folder" in out && "encrypted" in out && ++lookups === 2) throw new Error("disk");
      return out;
    }) as IndexHandle["withLiveDb"]);
    const item = (t: string) => ({ draft: draft(t), files: files(), opts: { provenance: prov() } });
    await createSourcesRefusing(app.repo, pid, [item("North quay"), item("South quay")], () => undefined);
    spy.mockRestore();
    expect(app.repo.indexErrors).toHaveLength(1);
    expect(search(app.h.db, { text: "north" }).total).toBe(1);
    expect(search(app.h.db, { text: "south" }).total).toBe(0);
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(true);
  });

  it("a change with no index write vouches for itself", async () => {
    const app = await openAsTheApp();
    await app.repo.createCollection(pid, "Box");
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(false);
  });

  it("a governed write into an index with no stamps recorded leaves it stale: it vouches for no project", async () => {
    // The index file gone, as the command-line tool then makes one afresh (no rows, no stamps, no mark).
    for (const s of ["", "-wal", "-shm"]) await rm(join(lib.root, INDEX_FILE) + s, { force: true });
    const tool = await openAsTheCommandLine();
    await edit(tool.repo);
    expect(getMeta(tool.h.db, "projectStamps")).toBeUndefined();
    expect(await isIndexStale(lib.root, tool.h.db, ring)).toBe(true);
  });

  it("a change whose stamp write fails still returns; the failure is an index error and the index stays stale", async () => {
    const app = await openAsTheApp();
    // A change with no index write: the index's one call in it is the stamp's move.
    const spy = vi.spyOn(app.h, "withLiveDb").mockRejectedValueOnce(new Error("disk"));
    const made = await app.repo.createCollection(pid, "Box");
    spy.mockRestore();
    expect(made.name).toBe("Box");
    expect(app.repo.indexErrors).toHaveLength(1);
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(true);
  });

  it("an outside change, then a governed deletion in the project: not hidden, and the next open finds the change", async () => {
    const app = await openAsTheApp();
    await madeElsewhere();
    await app.repo.deleteSource(pid, first);
    expect(app.repo.indexErrors).toEqual([]);
    expect(await seen(app.h)).not.toEqual(HIDDEN);
    app.h.close();
    const again = await openAsTheApp();
    expect(search(again.h.db, { text: "elsewhere" }).total).toBe(1);
  });

  it("a project the index never stamped: a command-line edit in it leaves the index stale, and the app's next open finds its other source", async () => {
    // Q is made by something that feeds no index: the index holds no stamp for it.
    const plain = await repoOver();
    const q = (await plain.createProject({ name: "Q", governanceYaml: OPEN_GOV, encryption: { enabled: false } })).project.id;
    const edited = (await plain.createSource(q, draft("Moorings register"), files(), { provenance: prov() })).source.id;
    await plain.createSource(q, draft("Anchor rolls"), files(), { provenance: prov() });
    const tool = await openAsTheCommandLine();
    expect(recorded(tool.h)[q]).toBeUndefined();
    expect(await isIndexStale(lib.root, tool.h.db, ring)).toBe(true);
    await tool.repo.updateSource(q, edited, { publisher: "Dock" });
    expect(tool.repo.indexErrors).toEqual([]);
    expect(recorded(tool.h)[q]).toBeUndefined();
    expect(await isIndexStale(lib.root, tool.h.db, ring)).toBe(true);
    tool.h.close();
    const app = await openAsTheApp();
    expect(search(app.h.db, { text: "anchor" }).total).toBe(1);
  });

  it("a stamp read that fails after the change neither fails nor undoes the change; the stamp stays where it was", async () => {
    const app = await openAsTheApp();
    const was = recorded(app.h)[pid];
    // While the change reads its stamp after, the project's change-log folder is a file: reading the stamp fails. (An
    // entry in that folder that is not a regular file, or cannot be read, no longer makes it fail (FR-916); and root
    // lists every folder, so a folder's permissions would not make it fail here.)
    const logs = join(folder, "changes");
    const sink = app.sink as Sink & Required<Pick<Sink, "forChange">>;
    const real = sink.forChange;
    let after: ChangeStamps | undefined | "not read" = "not read";
    vi.spyOn(sink, "forChange").mockImplementationOnce((p, s) => real.call(sink, p, async () => {
      await rename(logs, `${logs}.aside`);
      await writeFile(logs, "");
      try {
        return (after = await s());
      } finally {
        await rm(logs);
        await rename(`${logs}.aside`, logs);
      }
    }));
    await edit(app.repo);
    expect(after).toBeUndefined(); // read, and failed
    expect((await app.repo.getSource(pid, first)).source.publisher).toBe("Port");
    expect(app.repo.indexErrors).toEqual([]);
    expect(recorded(app.h)[pid]).toEqual(was);
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(true);
  });

  it("a stamp read that fails before the change neither fails nor undoes the change; the stamp stays where it was", async () => {
    const app = await openAsTheApp();
    const was = recorded(app.h)[pid];
    // The change's own read of the stamp before its lines are written is the first one: it rejects once.
    const read = vi.spyOn(changesModule, "stampFor").mockRejectedValueOnce(new Error("stamp read failed"));
    await edit(app.repo);
    expect(read).toHaveBeenCalledTimes(1); // the change's read before, which failed
    expect((await app.repo.getSource(pid, first)).source.publisher).toBe("Port");
    expect(app.repo.indexErrors).toEqual([]);
    expect(recorded(app.h)[pid]).toEqual(was);
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(true);
  });

  it("a folder named like the newest month file is not a change log: a governed edit vouches, the stamp moves to its own line and the index stays current", async () => {
    const app = await openAsTheApp();
    const was = recorded(app.h)[pid];
    await mkdir(join(folder, "changes", "2099-12.jsonl"));
    await edit(app.repo);
    expect(app.repo.indexErrors).toEqual([]);
    const lines = (await readFile(join(folder, "changes", "2026-11.jsonl"), "utf8")).split("\n").filter(Boolean);
    const own = (JSON.parse(lines.at(-1)!) as { id: string }).id;
    expect(recorded(app.h)[pid]).not.toEqual(was);
    expect(recorded(app.h)[pid]).toEqual({ mode: "changes", id: own, lines: lines.length });
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(false);
  });

  it("while stamps are held, a change with no index write leaves a running rebuild pass unmarked", async () => {
    const c = await openIndexChecked(lib.root);
    const h = track(c.handle);
    const repo = await repoOver(createIndexSink(h, { root: lib.root, keyRing: ring }, { holdStamps: () => true }));
    const r = await rebuildIndex(h, ring, lib, undefined, { beforeComplete: async () => { await repo.createCollection(pid, "Box"); } });
    expect(repo.indexErrors).toEqual([]);
    expect(r.dirty).toBe(false);
  });

  // Guards: they pass on today's code; they fail on a repair that refuses too often.
  it("a change with no index write, then an ordinary edit, keeps the index current", async () => {
    const app = await openAsTheApp();
    await app.repo.createCollection(pid, "Box");
    await edit(app.repo);
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(false);
  });

  it("while stamps are held (before the staleness check, M6) a governed change moves none", async () => {
    const h = track(new IndexHandle(lib.root));
    const repo = await repoOver(createIndexSink(h, { root: lib.root, keyRing: ring }, { holdStamps: () => true }));
    expect(await isIndexStale(lib.root, h.db, ring)).toBe(false);
    await edit(repo);
    expect(await isIndexStale(lib.root, h.db, ring)).toBe(true);
  });

  it("governed edits keep the index current", async () => {
    const app = await openAsTheApp();
    await edit(app.repo);
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(false);
  });

  it("a project made by the app and written in at once keeps the index current", async () => {
    const app = await openAsTheApp();
    const other = (await app.repo.createProject({ name: "Q", governanceYaml: OPEN_GOV, encryption: { enabled: false } })).project.id;
    await app.repo.createSource(other, draft("Kept apart"), files(), { provenance: prov() });
    expect(app.repo.indexErrors).toEqual([]);
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(false);
  });

  it("an unlocked encrypted project stays current across a governed write", async () => {
    const app = await openAsTheApp();
    const sealed = (await app.repo.createProject({ name: "S", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "pw" } })).project.id;
    await app.repo.createSource(sealed, draft("Sealed notes"), files(), { provenance: prov() });
    expect(app.repo.indexErrors).toEqual([]);
    expect(search(app.h.db, { text: "sealed" }).total).toBe(1);
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(false);
  });

  it("a change dated into an older month keeps the index current", async () => {
    const app = await openAsTheApp();
    const late = await openTestRepo(lib, ring, { clock: () => new Date("2026-10-12T10:00:00.000Z"), tz: "UTC", actor: "tester", scryptN: 2 ** 10, index: app.sink });
    await late.updateSource(pid, first, { title: title("Quayside ledger") });
    expect(late.indexErrors).toEqual([]);
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(false);
    expect(search(app.h.db, { text: "quayside" }).total).toBe(1);
  });
});

// A destruction's index write that fails (R868 1, FR-833): the change's stamp stays where it was, and the log is still
// emptied when the destruction returns. The helpers are those of `fr833-index-log.test.ts`.
describe("FR-897: a destruction whose index write failed", () => {
  let kit: Kit;
  let dh: IndexHandle;

  beforeEach(async () => {
    kit = await makeKit("ao-fr897d-");
    dh = new IndexHandle(kit.lib.root);
    await kit.reopen({ index: createIndexSink(dh, { root: kit.lib.root, keyRing: kit.ring }) });
  });
  afterEach(async () => {
    try {
      dh.close();
    } catch {
      // closed
    }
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
  const found = (text: string) => search(dh.db, { text }).items.map((i) => i.id);
  async function setUp(word: string): Promise<{ p: Project; sf: SourceFile }> {
    const p = await makeProject(kit, GOV);
    const raw = await scratchFile(kit, "interview.mp3", "RAW audio bytes");
    const sf = await addSource(kit, p, { type: "interview", title: "Harbour master interview", identifiable: true, files: [{ path: raw, role: "original", handling: "copy" }] });
    const text = await scratchFile(kit, "d.txt", `${word} harbour ledger`);
    await kit.repo.addDerivedAsset(p.id, sf.source.id, {
      fromPath: text, kind: "ocr-text", tool: "test", ext: "txt",
      derivation: { parents: [sf.assets[0]!.id], operation: "ocr-text", provider: "test", ranAt: "local", params: {}, at: kit.clock.now.toISOString(), triggeredBy: "tester" },
    });
    expect(found(word)).toEqual([sf.source.id]);
    return { p, sf };
  }
  /** Every byte of library.sqlite, -wal, -shm and -journal, as latin1. */
  async function rawIndexBytes(): Promise<string> {
    let out = "";
    for (const s of ["", "-wal", "-shm", "-journal"]) {
      try {
        out += (await readFile(join(kit.lib.root, INDEX_FILE) + s)).toString("latin1");
      } catch {
        // absent
      }
    }
    return out;
  }

  it("still empties the log when the destruction returns, and leaves the index stale", async () => {
    const { p, sf } = await setUp("fdestroyfailqz");
    expect(await isIndexStale(kit.lib.root, dh.db, kit.ring)).toBe(false);
    const pass = dh.withLiveDb.bind(dh);
    let looked = false;
    let failed = false;
    // The re-index's row write (the call after the sink's project lookup) is made, then reported as failed.
    const spy = vi.spyOn(dh, "withLiveDb").mockImplementation((async (step: (db: IndexDb) => unknown) => {
      const out = await pass(step);
      if (looked && !failed) {
        failed = true;
        throw new Error("disk");
      }
      if (out && typeof out === "object" && "folder" in out && "encrypted" in out) looked = true;
      return out;
    }) as IndexHandle["withLiveDb"]);
    await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester", { includeDerived: true });
    spy.mockRestore();
    expect(failed).toBe(true);
    expect(kit.repo.indexErrors).toHaveLength(1);
    expect(found("fdestroyfailqz")).toEqual([]);
    expect((await rawIndexBytes()).includes("fdestroyfailqz")).toBe(false);
    expect(dh.logOwed).toBe(false);
    expect(await isIndexStale(kit.lib.root, dh.db, kit.ring)).toBe(true);
  });

  it("while stamps are held (M6), a destruction still empties the log when it returns", async () => {
    await kit.reopen({ index: createIndexSink(dh, { root: kit.lib.root, keyRing: kit.ring }, { holdStamps: () => true }) });
    const { p, sf } = await setUp("fheldscrubqz");
    await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester", { includeDerived: true });
    expect(kit.repo.indexErrors).toEqual([]);
    expect(found("fheldscrubqz")).toEqual([]);
    expect((await rawIndexBytes()).includes("fheldscrubqz")).toBe(false);
    expect(dh.logOwed).toBe(false);
  });
});
