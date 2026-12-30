/**
 * FR-1108 (4): an encrypted project that was unlocked in one session does not make the next opening rebuild the whole
 * index. The stamp kept of an unlocked encrypted project carries the time of its `manifest.json`; at an opening with the
 * project locked the kept stamp stands while that time is the same (the index keeps only manifest-level fields of an
 * encrypted project on disk, locked or not). The stamp an unlock writes carries that time only as an inheritance: when
 * the kept stamp did not stand for the manifest as it is at the unlock, the unlock writes none, and the next opening
 * rebuilds (T8). Not the other way round: a kept stamp of a locked project never stands for an unlocked one (T4).
 * Helpers as in `fr913-fr916-stamps.test.ts`; `opening()` is the service's order of calls, `ring.clear()` a new process.
 */
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Provenance, type SourceDraft } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { createLibrary, type Library } from "../library.js";
import type { IndexSink, Repo } from "../repo/index.js";
import { pauseBetweenSourceFilesForTests } from "../repo/sources.js";
import { openTestRepo } from "../repo/testing.js";
import { stampFor, stampStands, type Stamp } from "./changes.js";

// FR-1220 (8): every `readdir` is recorded and, when a test sets a hook, waits for it before the real call. With no
// hook set nothing changes. The folder `<project>/changes` is read by each reading of a project's stamp, after the
// manifest's time was read: that is where a test lets the manifest change from outside.
const dirReads = vi.hoisted(() => ({ before: undefined as undefined | ((path: string) => Promise<void>), paths: [] as string[] }));
vi.mock("node:fs/promises", async (orig) => {
  const real = await orig<typeof import("node:fs/promises")>();
  const readdir = (async (...args: unknown[]) => {
    dirReads.paths.push(String(args[0]));
    if (dirReads.before) await dirReads.before(String(args[0]));
    return (real.readdir as (...a: unknown[]) => unknown)(...args);
  }) as typeof real.readdir;
  return { ...real, readdir, default: { ...((real as { default?: object }).default ?? real), readdir } };
});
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
/** The plain project. */
let pid: string;
/** The encrypted project, its folder (library-relative) and its two sources. */
let sid: string;
let srel: string;
let notes: string;
let letters: string;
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

const draft = (title: string, projectIds: string[] = []): SourceDraft => ({
  projectIds,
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
const titled = (value: string) => ({ title: { variants: [{ lang: "en", kind: "original" as const, value }] } });

const repoOver = (sink?: IndexSink, keys = ring, handle: Library = lib): Promise<Repo> =>
  openTestRepo(handle, keys, { clock: () => new Date(NOW), tz: "UTC", actor: "tester", scryptN: 2 ** 10, ...(sink ? { index: sink } : {}) });
const track = (h: IndexHandle) => (handles.push(h), h);

/** A new opening of the library, as the app's; `rebuilt`: a rebuild began. `before` runs once the repo is open, before the check (a key carried over). */
async function opening(before?: (repo: Repo) => Promise<void>): Promise<{ h: IndexHandle; repo: Repo; rebuilt: boolean }> {
  const c = await openIndexChecked(lib.root);
  const h = track(c.handle);
  let held = true;
  let rebuilt = false;
  const repo = await repoOver(createIndexSink(h, { root: lib.root, keyRing: ring }, { holdStamps: () => held }));
  await before?.(repo);
  await rebuildIndexIfNeeded(h, ring, lib, { force: c.needsRebuild !== undefined, onChecked: () => { held = false; }, onStart: () => { rebuilt = true; } });
  return { h, repo, rebuilt };
}
/** The session ends and its process with it: the index closed, no key kept. */
const end = (o: { h: IndexHandle }) => {
  o.h.close();
  ring.clear();
};
const removeIndexFile = async () => {
  for (const s of ["", "-wal", "-shm"]) await rm(join(lib.root, INDEX_FILE) + s, { force: true });
};
const listedIn = (h: IndexHandle, projectId: string) => search(h.db, { projectId }).total;
const found = (h: IndexHandle, text: string) => search(h.db, { text }).total;
/** The ids of the encrypted project's rows the index keeps on disk. */
const kept = (h: IndexHandle) => (h.db.prepare("SELECT id FROM main.sources WHERE project_id = ? ORDER BY id").all(sid) as Array<{ id: string }>).map((r) => r.id);
const stamps = (h: IndexHandle) => JSON.parse(getMeta(h.db, "projectStamps") ?? "{}") as Record<string, Stamp>;
const stale = (h: IndexHandle) => isIndexStale(lib.root, h.db, ring);
const manifestPath = () => join(lib.root, srel, "manifest.json");
const manifestTime = async () => (await stat(manifestPath())).mtimeMs;
/** The manifest's time moved on, as a copy written by another computer has another time. */
async function touchManifest(): Promise<void> {
  const at = new Date((await manifestTime()) + 5000);
  await utimes(manifestPath(), at, at);
}
/** The manifest rewritten from outside, with another time. */
async function rewriteManifest(change: (sources: Array<Record<string, unknown>>) => Array<Record<string, unknown>>): Promise<void> {
  const m = JSON.parse(await readFile(manifestPath(), "utf8")) as { sources: Array<Record<string, unknown>> };
  const next = change(m.sources);
  expect(next).not.toEqual(m.sources);
  const before = await manifestTime();
  await writeFile(manifestPath(), JSON.stringify({ ...m, sources: next }));
  const at = new Date(before + 5000);
  await utimes(manifestPath(), at, at);
}

/** One session in which the project is unlocked, a title edited, and the project locked again. */
async function sessionWithAnUnlock(title = "Quay registers"): Promise<void> {
  const o = await opening();
  await o.repo.unlockProject(sid, "pw");
  await o.repo.updateSource(sid, notes, titled(title));
  expect(o.repo.indexErrors).toEqual([]);
  await o.repo.lockProject(sid);
  end(o);
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr1108-"));
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  pdf = join(tmp, "input.pdf");
  await writeFile(pdf, Buffer.from("%PDF-1.7\nhello\n%%EOF\n"));
  const h = track(new IndexHandle(lib.root));
  const repo = await repoOver(createIndexSink(h, { root: lib.root, keyRing: ring }));
  pid = (await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } })).project.id;
  await repo.createSource(pid, draft("Harbour ledger"), files(), { provenance: prov() });
  const s = (await repo.createProject({ name: "S", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "pw" } })).project;
  sid = s.id;
  srel = s.folder;
  notes = (await repo.createSource(sid, draft("Sealed notes"), files(), { provenance: prov() })).source.id;
  letters = (await repo.createSource(sid, draft("Sealed letters"), files(), { provenance: prov() })).source.id;
  expect(repo.indexErrors).toEqual([]);
  h.close();
  ring.clear();
  // An index made with the project locked, as a first opening of a library that arrived makes it.
  await removeIndexFile();
  const first = await opening();
  expect({ rebuilt: first.rebuilt, stamp: stamps(first.h)[sid]?.mode }).toEqual({ rebuilt: true, stamp: "manifest" });
  end(first);
});

afterEach(async () => {
  pauseBetweenSourceFilesForTests(undefined);
  dirReads.before = undefined;
  dirReads.paths = [];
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

/** Every row the index keeps on disk, table by table, but for what the test names. */
function persistent(h: IndexHandle, skip: { tables: string[]; columns: Record<string, string[]> }): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {};
  const names = (h.db.prepare("SELECT name FROM main.sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>).map((r) => r.name);
  for (const t of names) {
    // The full-text tables' own storage is read through the tables themselves.
    if (t.startsWith("sqlite_") || /_(data|idx|content|docsize|config)$/.test(t) || skip.tables.includes(t)) continue;
    const rows = h.db.prepare(`SELECT * FROM main.${t}`).all() as Array<Record<string, unknown>>;
    out[t] = rows
      .map((r) => Object.fromEntries(Object.entries(r).filter(([c]) => !(skip.columns[t] ?? []).includes(c))))
      .map((r) => JSON.stringify(r))
      .sort();
  }
  return out;
}

describe("FR-1108 (4): the opening after a session in which an encrypted project was unlocked", () => {
  it("T1: builds nothing again: both sources are listed, no title is held while locked, the edit is there at the next unlock, and the opening after that builds nothing either", async () => {
    await sessionWithAnUnlock();
    const next = await opening();
    expect({ rebuilt: next.rebuilt, listed: listedIn(next.h, sid), kept: kept(next.h), title: found(next.h, "quay"), plain: listedIn(next.h, pid) })
      .toEqual({ rebuilt: false, listed: 2, kept: [notes, letters].sort(), title: 0, plain: 1 });
    await next.repo.unlockProject(sid, "pw");
    expect({ title: found(next.h, "quay"), old: found(next.h, "notes"), stale: await stale(next.h) }).toEqual({ title: 1, old: 0, stale: false });
    await next.repo.lockProject(sid);
    end(next);
    const third = await opening();
    expect({ rebuilt: third.rebuilt, listed: listedIn(third.h, sid) }).toEqual({ rebuilt: false, listed: 2 });
  });

  it("T2: the rows kept on disk are those a rebuild with the project locked writes, but for the project's locked mark and its jobs", async () => {
    await sessionWithAnUnlock();
    const next = await opening();
    expect(next.rebuilt).toBe(false);
    // `sources.fts_rowid` and the text tables' rowids are the order of writing; `meta` holds the rebuild's own marks.
    const skip = { tables: ["meta", "jobs"], columns: { projects: ["locked"], sources: ["fts_rowid"] } };
    const left = persistent(next.h, skip);
    await rebuildIndexIfNeeded(next.h, ring, lib, { force: true });
    expect(left).toEqual(persistent(next.h, skip));
    expect(Object.keys(left)).toEqual(expect.arrayContaining(["sources", "source_projects", "projects", "review_items", "source_hashes", "source_isbns", "source_text", "annotation_text", "comment_text", "assets"]));
    expect(left.sources).toHaveLength(3);
  });

  it("T2b: a source of the encrypted project that also names the plain project: what the kept rows say of it, against a rebuild's", async () => {
    const o = await opening();
    await o.repo.unlockProject(sid, "pw");
    let made: string | undefined;
    try {
      made = (await o.repo.createSource(sid, draft("Sealed maps", [pid]), files(), { provenance: prov() })).source.id;
    } catch {
      made = undefined; // the repository takes no such draft: nothing to compare
    }
    await o.repo.lockProject(sid);
    end(o);
    const next = await opening();
    const memberships = () => (next.h.db.prepare("SELECT project_id FROM main.source_projects WHERE source_id = ? ORDER BY project_id").all(made ?? "") as Array<{ project_id: string }>).map((r) => r.project_id);
    const keptRows = memberships();
    const inPlain = listedIn(next.h, pid);
    await rebuildIndexIfNeeded(next.h, ring, lib, { force: true });
    // Pinned as found, not as wanted (see the report of FR-1108 (4)).
    expect({ made: made !== undefined, rebuilt: next.rebuilt, keptRows, inPlain, afterRebuild: memberships(), inPlainAfterRebuild: listedIn(next.h, pid) })
      .toEqual({ made: true, rebuilt: false, keptRows: [pid, sid].sort(), inPlain: 2, afterRebuild: [sid], inPlainAfterRebuild: 1 });
  });

  it("T3: the manifest changed meanwhile, as another computer's copy would change it: the opening builds again", async () => {
    await sessionWithAnUnlock();
    await touchManifest();
    const next = await opening();
    expect({ rebuilt: next.rebuilt, listed: listedIn(next.h, sid) }).toEqual({ rebuilt: true, listed: 2 });
  });

  it("T4: not the other way round: a stamp kept of the locked project does not stand once the project is unlocked before the check", async () => {
    const o = await opening((repo) => repo.unlockProject(sid, "pw"));
    expect(o.rebuilt).toBe(true);
    expect(found(o.h, "sealed")).toBe(2);
  });

  it("T5: a plain project's stamp is as it was, also beside an encrypted project; the unlocked encrypted project's carries its manifest's time", async () => {
    const o = await opening();
    await o.repo.unlockProject(sid, "pw");
    await o.repo.updateSource(pid, (o.h.db.prepare("SELECT id FROM main.sources WHERE project_id = ?").get(pid) as { id: string }).id, { publisher: "Port" });
    const s = stamps(o.h);
    expect(Object.keys(s[pid]!)).toEqual(["mode", "id", "lines"]);
    expect(Object.keys(s[sid]!)).toEqual(["mode", "id", "lines", "mtimeMs"]);
    expect(s[sid]).toMatchObject({ mode: "changes", mtimeMs: await manifestTime() });
    await o.repo.lockProject(sid);
    end(o);
    const locked = await opening();
    expect(locked.rebuilt).toBe(false);
    expect(Object.keys(stamps(locked.h)[pid]!)).toEqual(["mode", "id", "lines"]);
  });

  it("T6: while unlocked the stamp moves with the project's own changes; a manifest whose time changed outside makes the index count as behind, and no later change vouches for it", async () => {
    const o = await opening();
    await o.repo.unlockProject(sid, "pw");
    await o.repo.updateSource(sid, notes, titled("Quay registers"));
    await o.repo.createSource(sid, draft("Sealed maps"), files(), { provenance: prov() }); // rewrites the manifest
    expect({ stale: await stale(o.h), time: (stamps(o.h)[sid] as { mtimeMs?: number }).mtimeMs }).toEqual({ stale: false, time: await manifestTime() });
    await touchManifest();
    expect(await stale(o.h)).toBe(true);
    await o.repo.updateSource(sid, notes, titled("Pier registers"));
    expect(await stale(o.h)).toBe(true);
  });

  it("T7: a line added to the locked project's log from outside, its manifest untouched: nothing is built again while it is locked, and the unlock reads it", async () => {
    await sessionWithAnUnlock();
    const time = await manifestTime();
    const theirs = new KeyRing();
    try {
      // Another program on a copy of the handle, with its own keys; it feeds no index.
      const outside = await repoOver(undefined, theirs, { ...lib });
      await outside.unlockProject(sid, "pw");
      await outside.updateSource(sid, letters, titled("Lighthouse letters"));
    } finally {
      theirs.clear();
    }
    expect(await manifestTime()).toBe(time);
    const next = await opening();
    expect({ rebuilt: next.rebuilt, listed: listedIn(next.h, sid) }).toEqual({ rebuilt: false, listed: 2 });
    await next.repo.unlockProject(sid, "pw");
    expect({ stale: await stale(next.h), title: found(next.h, "lighthouse") }).toEqual({ stale: false, title: 1 });
  });

  it("T8: a source taken out from outside while the project was locked in an open session, then an unlock: the next opening builds again and does not list it", async () => {
    const o = await opening();
    expect(o.rebuilt).toBe(false);
    const folder = (JSON.parse(await readFile(manifestPath(), "utf8")) as { sources: Array<{ id: string; folder: string }> }).sources.find((m) => m.id === letters)!.folder;
    await rm(join(lib.root, folder), { recursive: true });
    await rewriteManifest((sources) => sources.filter((m) => m.id !== letters));
    await o.repo.unlockProject(sid, "pw");
    expect(found(o.h, "notes")).toBe(1);
    await o.repo.lockProject(sid);
    end(o);
    const next = await opening();
    expect({ rebuilt: next.rebuilt, kept: kept(next.h), listed: listedIn(next.h, sid) }).toEqual({ rebuilt: true, kept: [notes], listed: 1 });
    end(next);
    expect((await opening()).rebuilt).toBe(false);
  });

  it("T8b: a source added from outside whose record cannot be read at the unlock: the next opening builds again and lists it as a locked project's row", async () => {
    const o = await opening();
    const added = "0190f0f0-0000-7000-8000-0000000000aa";
    const folder = `${srel}/Sources/arrived`;
    await mkdir(join(lib.root, folder));
    await writeFile(join(lib.root, folder, "source.json"), '{"source":{"id":"0190');
    await rewriteManifest((sources) => [...sources, { ...sources[0], id: added, folder }]);
    await o.repo.unlockProject(sid, "pw").catch(() => {});
    await o.repo.lockProject(sid).catch(() => {});
    end(o);
    const next = await opening();
    expect({ rebuilt: next.rebuilt, kept: kept(next.h) }).toEqual({ rebuilt: true, kept: [notes, letters, added].sort() });
  });

  it("T9: the usual case costs nothing: an unlock after a rebuild with the project locked records the manifest's time, and a newly made encrypted project is stamped at once", async () => {
    const o = await opening();
    expect(stamps(o.h)[sid]).toEqual({ mode: "manifest", mtimeMs: await manifestTime() });
    await o.repo.unlockProject(sid, "pw");
    expect(stamps(o.h)[sid]).toMatchObject({ mode: "changes", mtimeMs: await manifestTime() });
    const made = (await o.repo.createProject({ name: "N", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "pw2" } })).project;
    expect(Object.keys(stamps(o.h)[made.id]!)).toEqual(["mode", "id", "lines", "mtimeMs"]);
    await o.repo.createSource(made.id, draft("New and sealed"), files(), { provenance: prov() });
    expect({ stale: await stale(o.h), errors: o.repo.indexErrors }).toEqual({ stale: false, errors: [] });
    await o.repo.lockProject(sid);
    await o.repo.lockProject(made.id);
    end(o);
    const next = await opening();
    expect({ rebuilt: next.rebuilt, listed: listedIn(next.h, made.id) }).toEqual({ rebuilt: false, listed: 1 });
  });

  it("T10: an index whose kept stamp of the unlocked project is of before this repair (no manifest time): one rebuild, then none", async () => {
    await sessionWithAnUnlock();
    const h = track(new IndexHandle(lib.root));
    const old = stamps(h);
    const { mtimeMs: _dropped, ...before } = old[sid] as { mode: "changes"; id: string; lines: number; mtimeMs?: number };
    h.db.prepare("UPDATE meta SET value = ? WHERE key = 'projectStamps'").run(JSON.stringify({ ...old, [sid]: before }));
    h.close();
    const next = await opening();
    expect(next.rebuilt).toBe(true);
    end(next);
    expect((await opening()).rebuilt).toBe(false);
  });
});

const ADDED = "0190f0f0-0000-7000-8000-0000000000aa";
const folderOf = async (id: string) => (JSON.parse(await readFile(manifestPath(), "utf8")) as { sources: Array<{ id: string; folder: string }> }).sources.find((m) => m.id === id)!.folder;
/** The manifest names one source more, whose folder has not arrived (FR-1067: a sync brings the manifest first). */
const nameAbsentSource = () => rewriteManifest((sources) => [...sources, { ...sources[0], id: ADDED, folder: `${srel}/Sources/not-yet` }]);
/** The session locks the project and ends; then two openings with the project locked. */
async function lockAndOpenTwice(o: { h: IndexHandle; repo: Repo }) {
  await o.repo.lockProject(sid);
  end(o);
  const next = await opening();
  const second = { rebuilt: next.rebuilt, kept: kept(next.h), listed: listedIn(next.h, sid) };
  end(next);
  const third = await opening();
  return { second, third: { rebuilt: third.rebuilt, kept: kept(third.h) } };
}

/** The folder each reading of the encrypted project's stamp lists, after it read the manifest's time. */
const changesDir = () => join(lib.root, srel, "changes");
/**
 * FR-1220 (8): one edit of a title, with the manifest rewritten from outside (the entry of `letters` gone, and its
 * folder) at one of the listings of `changesDir()` the edit makes, counted from 0. The edit reads the stamp once
 * before it commits and once after, and each reading lists the folder the same number of times: the first half of
 * the listings is the reading before the commit, the second half the reading after it.
 */
async function editWithManifestRewrittenAt(o: { h: IndexHandle; repo: Repo }, pick: (count: number) => number) {
  // The count is taken from an edit of the same kind, not written here: a change in how often the folder is listed
  // must fail this test, not make it aim at another reading.
  dirReads.paths = [];
  await o.repo.updateSource(sid, notes, titled("Quay registers"));
  const count = dirReads.paths.filter((p) => p === changesDir()).length;
  expect(count).toBeGreaterThanOrEqual(4);
  expect(count % 2).toBe(0);
  const before = stamps(o.h)[sid] as Stamp & { lines: number; mtimeMs: number };
  const timeBefore = await manifestTime();
  expect(before.mtimeMs).toBe(timeBefore);
  const folder = await folderOf(letters);
  const at = pick(count);
  let seen = 0;
  let ran = 0;
  // Both readings of the stamp swallow an error: one thrown in here would only show as a stamp that did not move.
  let failed: unknown;
  dirReads.before = async (p) => {
    if (p !== changesDir() || seen++ !== at) return;
    ran++;
    try {
      await rm(join(lib.root, folder), { recursive: true });
      await rewriteManifest((sources) => sources.filter((m) => m.id !== letters));
    } catch (e) {
      failed = e;
    }
  };
  await o.repo.updateSource(sid, notes, titled("Quay registers, second copy"));
  dirReads.before = undefined;
  const after = stamps(o.h)[sid] as Stamp & { lines: number; mtimeMs: number };
  const timeAfter = await manifestTime();
  expect(timeAfter).not.toBe(timeBefore);
  const time = after.mtimeMs === timeBefore ? "before the rewrite" : after.mtimeMs === timeAfter ? "after the rewrite" : "neither";
  const during = { ran, failed, indexErrors: o.repo.indexErrors, linesMoved: after.lines - before.lines, time, stale: await stale(o.h) };
  await o.repo.lockProject(sid);
  end(o);
  const next = await opening();
  return { during, next: { rebuilt: next.rebuilt, kept: kept(next.h), listed: listedIn(next.h, sid) } };
}

describe("FR-1108 (4): a rebuild that ran while the project was unlocked", () => {
  it("R: rows as the manifest names them (a source with a year among them): the opening after, with the project locked, builds nothing again", async () => {
    const o = await opening();
    await o.repo.unlockProject(sid, "pw");
    const dated = (await o.repo.createSource(sid, { ...draft("Sealed almanac"), issued: "1911-03-02" }, files(), { provenance: prov() })).source.id;
    await rebuildIndexIfNeeded(o.h, ring, lib, { force: true });
    expect(Object.keys(stamps(o.h)[sid]!)).toEqual(["mode", "id", "lines", "mtimeMs"]);
    expect(await stale(o.h)).toBe(false);
    const all = [notes, letters, dated].sort();
    expect(await lockAndOpenTwice(o)).toEqual({ second: { rebuilt: false, kept: all, listed: 3 }, third: { rebuilt: false, kept: all } });
  });

  it("A: a source whose record is damaged: the rebuild leaves it out, and the next opening with the project locked builds again and lists it", async () => {
    const o = await opening();
    await o.repo.unlockProject(sid, "pw");
    await writeFile(join(lib.root, await folderOf(letters), "source.json.enc"), "torn");
    await rebuildIndexIfNeeded(o.h, ring, lib, { force: true });
    expect({ kept: kept(o.h), stale: await stale(o.h) }).toEqual({ kept: [notes], stale: false });
    const both = [notes, letters].sort();
    expect(await lockAndOpenTwice(o)).toEqual({ second: { rebuilt: true, kept: both, listed: 2 }, third: { rebuilt: false, kept: both } });
  });

  it("F: the manifest names a source whose folder has not arrived, and the opening has the key: the opening after, locked, builds again and lists it", async () => {
    await nameAbsentSource();
    const o = await opening((repo) => repo.unlockProject(sid, "pw"));
    expect({ rebuilt: o.rebuilt, kept: kept(o.h), stale: await stale(o.h) }).toEqual({ rebuilt: true, kept: [notes, letters].sort(), stale: false });
    const all = [notes, letters, ADDED].sort();
    expect(await lockAndOpenTwice(o)).toEqual({ second: { rebuilt: true, kept: all, listed: 3 }, third: { rebuilt: false, kept: all } });
  });

  it("U: the same, the project unlocked while the opening's rebuild runs", async () => {
    await nameAbsentSource();
    const c = await openIndexChecked(lib.root);
    const h = track(c.handle);
    let held = true;
    const repo = await repoOver(createIndexSink(h, { root: lib.root, keyRing: ring }, { holdStamps: () => held }));
    let unlocking: Promise<void> | undefined;
    await rebuildIndexIfNeeded(h, ring, lib, { onChecked: () => { held = false; }, onProgress: () => { unlocking ??= repo.unlockProject(sid, "pw"); } });
    await unlocking;
    expect({ keys: Object.keys(stamps(h)[sid]!), stale: await stale(h) }).toEqual({ keys: ["mode", "id", "lines", "mtimeMs"], stale: false });
    const all = [notes, letters, ADDED].sort();
    expect(await lockAndOpenTwice({ h, repo })).toEqual({ second: { rebuilt: true, kept: all, listed: 3 }, third: { rebuilt: false, kept: all } });
  });

  it("A2: T8b's source, then a forced rebuild while unlocked: still listed as a locked project's row at the next opening", async () => {
    const o = await opening();
    const folder = `${srel}/Sources/arrived`;
    await mkdir(join(lib.root, folder));
    await writeFile(join(lib.root, folder, "source.json"), '{"source":{"id":"0190');
    await rewriteManifest((sources) => [...sources, { ...sources[0], id: ADDED, folder }]);
    await o.repo.unlockProject(sid, "pw").catch(() => {});
    await rebuildIndexIfNeeded(o.h, ring, lib, { force: true });
    const all = [notes, letters, ADDED].sort();
    expect((await lockAndOpenTwice(o)).second).toEqual({ rebuilt: true, kept: all, listed: 3 });
  });

  it("B: an entry taken out of the manifest from outside while its folder stays, an unlock, a forced rebuild: the next opening with the project locked builds again and does not list it", async () => {
    const o = await opening();
    await rewriteManifest((sources) => sources.filter((m) => m.id !== letters));
    await o.repo.unlockProject(sid, "pw");
    await rebuildIndexIfNeeded(o.h, ring, lib, { force: true });
    expect(await lockAndOpenTwice(o)).toEqual({ second: { rebuilt: true, kept: [notes], listed: 1 }, third: { rebuilt: false, kept: [notes] } });
  });

  it("D: the manifest names another folder for a source than the one it lies in, an unlock, a forced rebuild: the next opening with the project locked builds again, and the row then holds the manifest's folder", async () => {
    // FR-1220 (8): the folder is part of the comparison of the rows with the manifest. Without it the stamp of this
    // rebuild would stand for the locked project too, and the row would stay as the walk with the key wrote it.
    const o = await opening();
    const elsewhere = `${srel}/Sources/elsewhere`;
    const rowFolder = (h: IndexHandle) => (h.db.prepare("SELECT folder FROM main.sources WHERE id = ?").get(letters) as { folder: string } | undefined)?.folder;
    await rewriteManifest((sources) => sources.map((m) => (m.id === letters ? { ...m, folder: elsewhere } : m)));
    await o.repo.unlockProject(sid, "pw");
    await rebuildIndexIfNeeded(o.h, ring, lib, { force: true });
    const real = rowFolder(o.h);
    expect({ stale: await stale(o.h), kept: kept(o.h), rowIsTheManifests: real === elsewhere, rowIsSet: typeof real }).toEqual({ stale: false, kept: [notes, letters].sort(), rowIsTheManifests: false, rowIsSet: "string" });
    await o.repo.lockProject(sid);
    end(o);
    const both = [notes, letters].sort();
    const next = await opening();
    expect({ rebuilt: next.rebuilt, kept: kept(next.h), listed: listedIn(next.h, sid), folder: rowFolder(next.h) }).toEqual({ rebuilt: true, kept: both, listed: 2, folder: elsewhere });
    end(next);
    const third = await opening();
    expect({ rebuilt: third.rebuilt, kept: kept(third.h), folder: rowFolder(third.h) }).toEqual({ rebuilt: false, kept: both, folder: elsewhere });
  });
});

describe("FR-1108 (4): what a stamp may not take in", () => {
  it("M: the manifest rewritten from outside while a change that does not write it runs: the stamp does not move, and the next opening builds again", async () => {
    const o = await opening();
    await o.repo.unlockProject(sid, "pw");
    const before = stamps(o.h)[sid];
    const folder = await folderOf(letters);
    let ran = 0;
    pauseBetweenSourceFilesForTests(async () => {
      if (ran++) return;
      await rm(join(lib.root, folder), { recursive: true });
      await rewriteManifest((sources) => sources.filter((m) => m.id !== letters));
    });
    await o.repo.updateSource(sid, notes, titled("Quay registers"));
    pauseBetweenSourceFilesForTests(undefined);
    expect({ ran, stamp: stamps(o.h)[sid], stale: await stale(o.h) }).toEqual({ ran: 1, stamp: before, stale: true });
    await o.repo.lockProject(sid);
    end(o);
    const next = await opening();
    expect({ rebuilt: next.rebuilt, kept: kept(next.h), listed: listedIn(next.h, sid) }).toEqual({ rebuilt: true, kept: [notes], listed: 1 });
  });

  it("O1: the manifest's time is read before the log: a manifest rewritten while the log is read is not in the stamp", async () => {
    // FR-1220 (8): with the time read after the log, the stamp would hold the time of a manifest it never stood for.
    const o = await opening();
    await o.repo.unlockProject(sid, "pw");
    const data = JSON.parse(await readFile(join(lib.root, srel, "project.json"), "utf8")) as Parameters<typeof stampFor>[2];
    const timeBefore = await manifestTime();
    let ran = 0;
    let failed: unknown;
    dirReads.before = async (p) => {
      if (p !== changesDir() || ran++) return;
      await touchManifest().catch((e: unknown) => { failed = e; });
    };
    const stamp = await stampFor(lib.root, srel, data, ring);
    dirReads.before = undefined;
    const timeAfter = await manifestTime();
    expect({ ran: ran > 0, failed, mode: stamp.mode, time: stamp.mtimeMs, moved: timeAfter !== timeBefore }).toEqual({ ran: true, failed: undefined, mode: "changes", time: timeBefore, moved: true });
    expect(stamp.mtimeMs).not.toBe(timeAfter);
  });

  it("O2: the manifest rewritten from outside while a committed change reads its stamp again: the stamp moves with the old time, and the next opening builds again", async () => {
    // FR-1220 (8): the reading after the commit is the one the sink takes whole. Aimed at the first listing of that
    // reading (the time is read before it); the same at its last listing gives the same answer.
    const o = await opening();
    await o.repo.unlockProject(sid, "pw");
    expect(await editWithManifestRewrittenAt(o, (count) => count / 2)).toEqual({
      during: { ran: 1, failed: undefined, indexErrors: [], linesMoved: 1, time: "before the rewrite", stale: true },
      next: { rebuilt: true, kept: [notes], listed: 1 },
    });
  });

  it("N: today's answer, not judged right: the manifest rewritten from outside while a change that does not write it reads its stamp before the commit is taken for current, and the next opening keeps a source the manifest no longer names", async () => {
    // FR-1220 (3), found with (8): from the reading before the commit to the reading after it, nothing compares the
    // manifest's time, so the moved stamp holds the time of the rewritten manifest. The index then counts as current,
    // the next opening with the project locked builds nothing, and the source the manifest no longer names stays
    // kept and listed until some rebuild. This test records that; it does not say it is right. A repair (the stamp
    // moves only when the manifest's time is the same before and after) turns this test round: `time` the old one,
    // `stale` true, `rebuilt` true, `kept` and `listed` without the source. That repair makes the next opening
    // rebuild where it does not today, which a person sees; it waits for the owner.
    const o = await opening();
    await o.repo.unlockProject(sid, "pw");
    expect(await editWithManifestRewrittenAt(o, () => 0)).toEqual({
      during: { ran: 1, failed: undefined, indexErrors: [], linesMoved: 1, time: "after the rewrite", stale: false },
      next: { rebuilt: false, kept: [notes, letters].sort(), listed: 2 },
    });
  });

  it("L: an unlock that ends without the key (a lock cut its load short) after the manifest changed outside: no stamp is recorded for the changed manifest", async () => {
    const o = await opening();
    const before = stamps(o.h)[sid];
    await rm(join(lib.root, await folderOf(letters)), { recursive: true });
    await rewriteManifest((sources) => sources.filter((m) => m.id !== letters));
    // The sink's part of an unlock, the key gone by then.
    await createIndexSink(o.h, { root: lib.root, keyRing: ring }).projectUnlocked!(sid, async () => {});
    expect({ stamp: stamps(o.h)[sid], stale: await stale(o.h), kept: kept(o.h) }).toEqual({ stamp: before, stale: true, kept: [notes, letters].sort() });
    end(o);
    const next = await opening();
    expect({ rebuilt: next.rebuilt, kept: kept(next.h) }).toEqual({ rebuilt: true, kept: [notes] });
  });

  it("K: an unlock when the index keeps rows of the project and no stamp of it: none is recorded", async () => {
    const o = await opening();
    const { [sid]: _gone, ...others } = stamps(o.h);
    o.h.db.prepare("UPDATE meta SET value = ? WHERE key = 'projectStamps'").run(JSON.stringify(others));
    await o.repo.unlockProject(sid, "pw");
    expect({ stamped: Object.keys(stamps(o.h)).sort(), kept: kept(o.h), stale: await stale(o.h) }).toEqual({ stamped: Object.keys(others).sort(), kept: [notes, letters].sort(), stale: true });
  });

  it("T3b: the manifest's time set back (an older copy put in its place): the opening builds again", async () => {
    await sessionWithAnUnlock();
    const at = new Date((await manifestTime()) - 5000);
    await utimes(manifestPath(), at, at);
    const next = await opening();
    expect({ rebuilt: next.rebuilt, listed: listedIn(next.h, sid) }).toEqual({ rebuilt: true, listed: 2 });
  });
});

describe("FR-1108 (4): when a kept stamp stands for what is read now", () => {
  const changes = (mtimeMs?: number): Stamp => ({ mode: "changes", id: "a", lines: 3, ...(mtimeMs === undefined ? {} : { mtimeMs }) });
  const manifest = (mtimeMs: number): Stamp => ({ mode: "manifest", mtimeMs });
  it("as before when the two are the same; an unlocked project's stamp stands for the locked project only by its manifest's time", () => {
    expect([
      stampStands(changes(), changes()),
      stampStands(manifest(5), manifest(5)),
      stampStands(changes(5), changes(5)),
      stampStands(changes(5), manifest(5)),
    ]).toEqual([true, true, true, true]);
    expect([
      stampStands(changes(5), manifest(6)),
      stampStands(changes(), manifest(5)),
      stampStands(manifest(5), changes(5)),
      stampStands(changes(5), changes(6)),
      stampStands(changes(5), changes()),
      stampStands(changes(), changes(5)),
      stampStands(manifest(5), manifest(6)),
      stampStands({ mode: "changes", id: "a", lines: 3, mtimeMs: 5 }, { mode: "changes", id: "a", lines: 4, mtimeMs: 5 }),
      stampStands(undefined, manifest(5)),
      stampStands(changes(5), undefined),
      // no manifest file at either reading: nothing to stand on
      stampStands(changes(-1), manifest(-1)),
      // a kept time later than the manifest's (a manifest set back, an older copy)
      stampStands(changes(6), manifest(5)),
    ]).toEqual(new Array(12).fill(false));
  });
});
