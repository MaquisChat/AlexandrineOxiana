/**
 * FR-1108 (1): a governed change that ends while an opening's check of the index has not been answered moves no stamp
 * (M6: until the check has run, no write records one), and after that no later governed change in the project can move
 * it either: each reads the files' stamp before its own lines, which is no longer the kept one. The index holds every
 * row and counts as behind for the rest of the session, and the next opening rebuilds it whole. One needless rebuild;
 * nothing is listed wrongly.
 *
 * This file pins that fault as found (T1, T3), its bound (T2), and what must hold of any repair (G1 to G12): a change
 * made outside the app, a failed index write or a stamp that was not vouched for is never taken into a moved stamp.
 *
 * The order the app has cannot be forced from here without a seam in the product: the change must land after the check
 * read the project's files and before it answers. It is played instead: the index is current, the check's reading is
 * made (`isIndexStale` says "current"), the change is made through a sink that still holds its stamps, and then the
 * hold ends, as it does when the check answers from what it read before the change. G9 runs the other, real order
 * (the change before the check's reading), which is M6 as designed.
 * Helpers as in `fr897-outside-change.test.ts` and `fr1108-locked-after-unlocked.test.ts`.
 */
import { mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newId, type Provenance, type SourceDraft } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { createLibrary, type Library } from "../library.js";
import type { ProjectJson, Repo } from "../repo/index.js";
import { openTestRepo } from "../repo/testing.js";
import { stampFor, type ChangeStamps, type Stamp } from "./changes.js";
import { IndexHandle, createIndexSink, getMeta, isIndexStale, openIndexChecked, rebuildIndex, rebuildIndexIfNeeded, search } from "./index.js";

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
/** Project P, its folder (library-relative), and a source the app made in it: the one a later edit changes. */
let pid: string;
let prel: string;
let first: string;
/** Another project, Q. */
let qid: string;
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
const titled = (value: string) => ({ title: { variants: [{ lang: "en", kind: "original" as const, value }] } });

type Sink = ReturnType<typeof createIndexSink>;
type Viewing = { forChange(p: string, s: () => ChangeStamps | undefined): { finish(ok: boolean): Promise<void> } };

const repoOver = (sink?: Sink, handle: Library = lib): Promise<Repo> =>
  openTestRepo(handle, ring, { clock: () => new Date(NOW), tz: "UTC", actor: "tester", scryptN: 2 ** 10, ...(sink ? { index: sink } : {}) });
const track = (h: IndexHandle) => (handles.push(h), h);

interface Session {
  h: IndexHandle;
  sink: Sink;
  repo: Repo;
  /** The check answers: the hold ends. */
  release(): void;
}

/**
 * A session as the app's, stopped where the fault begins: the index is open, the sink holds its stamps, and the check
 * has read the kept stamps and the files and found them the same. It has not answered yet: `release()` is its answer.
 */
async function sessionWithTheCheckUnanswered(): Promise<Session> {
  const c = await openIndexChecked(lib.root);
  const h = track(c.handle);
  let held = true;
  const sink = createIndexSink(h, { root: lib.root, keyRing: ring }, { holdStamps: () => held });
  const repo = await repoOver(sink);
  expect(c.needsRebuild).toBeUndefined();
  expect(await isIndexStale(lib.root, h.db, ring)).toBe(false);
  return { h, sink, repo, release: () => { held = false; } };
}

/** A new opening of the library, as the app's; `rebuilds`: how often a rebuild began. `before` runs once the repo is open, before the check. */
async function opening(before?: (repo: Repo) => Promise<void>): Promise<{ h: IndexHandle; repo: Repo; rebuilds: number }> {
  const c = await openIndexChecked(lib.root);
  const h = track(c.handle);
  let held = true;
  let rebuilds = 0;
  const repo = await repoOver(createIndexSink(h, { root: lib.root, keyRing: ring }, { holdStamps: () => held }));
  await before?.(repo);
  await rebuildIndexIfNeeded(h, ring, lib, { force: c.needsRebuild !== undefined, onChecked: () => { held = false; }, onStart: () => { rebuilds++; } });
  return { h, repo, rebuilds };
}

/** Change A: a source made in P ("early"). */
const changeA = (repo: Repo, title = "Arrived early") => repo.createSource(pid, draft(title), files(), { provenance: prov() });
/** Change B: an ordinary edit in P ("quay"). */
const changeB = (repo: Repo) => repo.updateSource(pid, first, titled("Quay registers"));
/** A source made in P by something that feeds no index, on a copy of the handle (another program, FR-967). */
const madeElsewhere = async () => (await repoOver(undefined, { ...lib })).createSource(pid, draft("Made elsewhere"), files(), { provenance: prov() });
/** A source made in P whose index write fails ("unseen"). */
async function unseenChange(s: Session): Promise<void> {
  const errors = s.repo.indexErrors.length;
  const spy = vi.spyOn(s.h, "withLiveDb").mockRejectedValueOnce(new Error("disk"));
  await s.repo.createSource(pid, draft("Written unseen"), files(), { provenance: prov() });
  spy.mockRestore();
  expect(s.repo.indexErrors).toHaveLength(errors + 1);
}

const stale = (h: IndexHandle) => isIndexStale(lib.root, h.db, ring);
const found = (h: IndexHandle, text: string) => search(h.db, { text }).total;
/** The stamps the index keeps, as written, and by project. */
const keptText = (h: IndexHandle) => getMeta(h.db, "projectStamps");
const kept = (h: IndexHandle): Record<string, Stamp> => JSON.parse(keptText(h) ?? "{}") as Record<string, Stamp>;
/** A project's stamp as its files now give it. */
const filesStamp = async (rel = prel): Promise<Stamp> =>
  stampFor(lib.root, rel, JSON.parse(await readFile(join(lib.root, rel, "project.json"), "utf8")) as ProjectJson, ring);
/** What the index says of a change it may not hide: whether it counts as behind, and whether search finds `text`. */
const seen = async (h: IndexHandle, text: string) => ({ stale: await stale(h), found: found(h, text) === 1 });
/** The fault to guard against: the index counts as current and does not hold the change. */
const HIDDEN = { stale: false, found: false };

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr1108h-"));
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  pdf = join(tmp, "input.pdf");
  await writeFile(pdf, Buffer.from("%PDF-1.7\nhello\n%%EOF\n"));
  // Two projects with sources on disk, indexed: the index is current.
  const h = track(new IndexHandle(lib.root));
  const repo = await repoOver(createIndexSink(h, { root: lib.root, keyRing: ring }));
  const p = (await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } })).project;
  pid = p.id;
  prel = p.folder;
  first = (await repo.createSource(pid, draft("Harbour ledger"), files(), { provenance: prov() })).source.id;
  for (const t of ["Salt marsh survey", "Tide tables"]) await repo.createSource(pid, draft(t), files(), { provenance: prov() });
  qid = (await repo.createProject({ name: "Q", governanceYaml: OPEN_GOV, encryption: { enabled: false } })).project.id;
  await repo.createSource(qid, draft("Kept apart"), files(), { provenance: prov() });
  expect(repo.indexErrors).toEqual([]);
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

describe("FR-1108 (1): the fault, pinned as found, not as wanted", () => {
  // Pinned as found, not as wanted (FR-1108 (1)). A repair turns the three "behind" readings of this test round: after B
  // the index counts as current, the kept stamp is the files', and the next opening rebuilds nothing.
  it("T1: a change that ended before the check answered, then an edit: the index holds both rows, counts as behind, keeps the old stamp, and the next opening rebuilds", async () => {
    const s = await sessionWithTheCheckUnanswered();
    const before = kept(s.h)[pid]!;
    await changeA(s.repo);
    s.release();
    await changeB(s.repo);
    expect(s.repo.indexErrors).toEqual([]);
    expect({ early: found(s.h, "early"), quay: found(s.h, "quay"), listed: search(s.h.db, { projectId: pid }).total }).toEqual({ early: 1, quay: 1, listed: 4 });
    expect(await stale(s.h)).toBe(true);
    expect(kept(s.h)[pid]).toEqual(before);
    expect(kept(s.h)[pid]).not.toEqual(await filesStamp());
    s.h.close();
    const next = await opening();
    expect({ rebuilds: next.rebuilds, stale: await stale(next.h), listed: search(next.h.db, { projectId: pid }).total }).toEqual({ rebuilds: 1, stale: false, listed: 4 });
  });

  // Pinned as found, not as wanted (FR-1108 (1)): two held changes in a row leave the same.
  it("T3: two changes that ended before the check answered, then an edit: behind, with the stamp from before the first", async () => {
    const s = await sessionWithTheCheckUnanswered();
    const before = kept(s.h)[pid]!;
    await changeA(s.repo);
    await changeA(s.repo, "Arrived second");
    s.release();
    await changeB(s.repo);
    expect(s.repo.indexErrors).toEqual([]);
    expect({ early: found(s.h, "early"), second: found(s.h, "second"), quay: found(s.h, "quay") }).toEqual({ early: 1, second: 1, quay: 1 });
    expect(await stale(s.h)).toBe(true);
    expect(kept(s.h)[pid]).toEqual(before);
  });
});

describe("FR-1108 (1): the bound that stays, and what no repair may give up", () => {
  it("T2: with no later change in the project the index stays behind, and the next opening rebuilds", async () => {
    const s = await sessionWithTheCheckUnanswered();
    const before = kept(s.h)[pid]!;
    await changeA(s.repo);
    s.release();
    expect(await stale(s.h)).toBe(true);
    expect(kept(s.h)[pid]).toEqual(before);
    s.h.close();
    const next = await opening();
    expect({ rebuilds: next.rebuilds, early: found(next.h, "early") }).toEqual({ rebuilds: 1, early: 1 });
  });

  it("G1: a source made outside the app after the held change is not hidden by a later edit", async () => {
    const s = await sessionWithTheCheckUnanswered();
    const before = kept(s.h)[pid]!;
    await changeA(s.repo);
    await madeElsewhere();
    s.release();
    await changeB(s.repo);
    expect(await seen(s.h, "elsewhere")).not.toEqual(HIDDEN);
    expect(await stale(s.h)).toBe(true);
    expect(kept(s.h)[pid]).toEqual(before);
    s.h.close();
    const next = await opening();
    expect(found(next.h, "elsewhere")).toBe(1);
  });

  it("G2: a source made outside the app before the held change is not hidden by a later edit", async () => {
    const s = await sessionWithTheCheckUnanswered();
    const before = kept(s.h)[pid]!;
    await madeElsewhere();
    await changeA(s.repo);
    s.release();
    await changeB(s.repo);
    expect(await seen(s.h, "elsewhere")).not.toEqual(HIDDEN);
    expect(await stale(s.h)).toBe(true);
    expect(kept(s.h)[pid]).toEqual(before);
  });

  it("G3: a held change whose index write failed is not hidden by a later edit, and the next opening has its row", async () => {
    const s = await sessionWithTheCheckUnanswered();
    await unseenChange(s);
    s.release();
    await changeB(s.repo);
    expect(await seen(s.h, "unseen")).not.toEqual(HIDDEN);
    expect(await stale(s.h)).toBe(true);
    s.h.close();
    const next = await opening();
    expect(found(next.h, "unseen")).toBe(1);
  });

  it("G4: a good held change, then a held change whose index write failed: a later edit does not hide it", async () => {
    const s = await sessionWithTheCheckUnanswered();
    await changeA(s.repo);
    await unseenChange(s);
    s.release();
    await changeB(s.repo);
    expect(await seen(s.h, "unseen")).not.toEqual(HIDDEN);
    expect(await stale(s.h)).toBe(true);
  });

  it("G5: a good held change, then, after the check answered, a change whose index write failed: a later edit does not hide it", async () => {
    const s = await sessionWithTheCheckUnanswered();
    await changeA(s.repo);
    s.release();
    await unseenChange(s);
    await changeB(s.repo);
    expect(await seen(s.h, "unseen")).not.toEqual(HIDDEN);
    expect(await stale(s.h)).toBe(true);
  });

  it("G6: a settle whose stamp after names a line the change did not write moves nothing, held or not, and an honest edit after it does not either", async () => {
    const s = await sessionWithTheCheckUnanswered();
    const before = kept(s.h)[pid]!;
    await madeElsewhere();
    const after = await filesStamp();
    expect(after).not.toEqual(before);
    if (before.mode !== "changes" || after.mode !== "changes") throw new Error("change logs expected");
    // As many ids of its own as the log gained lines, none of them the last line's: the count fits, so only the look
    // at whose line the last one is can refuse it.
    const gained = after.lines - before.lines;
    expect(gained).toBeGreaterThan(0);
    const lie = (): ChangeStamps => ({ before, after, own: new Set(Array.from({ length: gained }, () => newId())) });
    await (s.sink as unknown as Viewing).forChange(pid, lie).finish(true);
    expect(kept(s.h)[pid]).toEqual(before);
    s.release();
    // The same once the check has answered: the kept stamp is the very one the settle names as read before.
    await (s.sink as unknown as Viewing).forChange(pid, lie).finish(true);
    expect(kept(s.h)[pid]).toEqual(before);
    expect(await seen(s.h, "elsewhere")).toEqual({ stale: true, found: false });
    await changeB(s.repo);
    expect(await seen(s.h, "elsewhere")).toEqual({ stale: true, found: false });
    expect(kept(s.h)[pid]).toEqual(before);
  });

  it("G7: while the stamps are held nothing is written to the kept stamps, and a change with no index write is no write for a running pass", async () => {
    const s = await sessionWithTheCheckUnanswered();
    const text = keptText(s.h);
    expect(text).toBeDefined();
    await changeA(s.repo);
    expect(keptText(s.h)).toBe(text);
    const begun = s.h.writesBegun;
    await s.repo.createCollection(pid, "Box");
    expect(s.repo.indexErrors).toEqual([]);
    expect(s.h.writesBegun).toBe(begun);
    expect(keptText(s.h)).toBe(text);
  });

  it("G8: a held change in one project gives no leave in another: a project behind for a reason of its own is not moved", async () => {
    const s = await sessionWithTheCheckUnanswered();
    const before = kept(s.h)[pid]!;
    await s.repo.createSource(qid, draft("Held in Q"), files(), { provenance: prov() });
    await madeElsewhere();
    s.release();
    await changeB(s.repo);
    expect(await seen(s.h, "elsewhere")).not.toEqual(HIDDEN);
    expect(kept(s.h)[pid]).toEqual(before);
    expect(await stale(s.h)).toBe(true);
  });

  it("G9: the change before the check's reading (M6 as designed): the check rebuilds once, and a later edit keeps the index current", async () => {
    const o = await opening(async (repo) => { await changeA(repo); });
    expect({ rebuilds: o.rebuilds, early: found(o.h, "early"), stale: await stale(o.h) }).toEqual({ rebuilds: 1, early: 1, stale: false });
    await changeB(o.repo);
    expect(o.repo.indexErrors).toEqual([]);
    expect(await stale(o.h)).toBe(false);
    expect(kept(o.h)[pid]).toEqual(await filesStamp());
    o.h.close();
    const next = await opening();
    expect(next.rebuilds).toBe(0);
  });

  it("G10: an unlocked encrypted project: a held change, then the manifest given another time from outside: a later edit does not move the stamp", async () => {
    const h0 = track(new IndexHandle(lib.root));
    const setup = await repoOver(createIndexSink(h0, { root: lib.root, keyRing: ring }));
    const sealed = (await setup.createProject({ name: "S", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "pw" } })).project;
    const notes = (await setup.createSource(sealed.id, draft("Sealed notes"), files(), { provenance: prov() })).source.id;
    expect(setup.indexErrors).toEqual([]);
    h0.close();
    // The key stays in the ring: the project is unlocked at the opening.
    const s = await sessionWithTheCheckUnanswered();
    const before = kept(s.h)[sealed.id]!;
    expect(before).toMatchObject({ mode: "changes", mtimeMs: expect.any(Number) as number });
    await s.repo.updateSource(sealed.id, notes, titled("Sealed ledger"));
    const manifest = join(lib.root, sealed.folder, "manifest.json");
    const at = new Date((await stat(manifest)).mtimeMs + 5000);
    await utimes(manifest, at, at);
    s.release();
    await s.repo.updateSource(sealed.id, notes, titled("Sealed registers"));
    expect(s.repo.indexErrors).toEqual([]);
    expect(await stale(s.h)).toBe(true);
    expect(kept(s.h)[sealed.id]).toEqual(before);
  });

  it("G11: a whole rebuild after the held change ends the fault: a later edit keeps the index current", async () => {
    const s = await sessionWithTheCheckUnanswered();
    await changeA(s.repo);
    s.release();
    expect(await stale(s.h)).toBe(true);
    await rebuildIndex(s.h, ring, lib);
    expect(await stale(s.h)).toBe(false);
    await changeB(s.repo);
    expect(s.repo.indexErrors).toEqual([]);
    expect(await stale(s.h)).toBe(false);
    expect(kept(s.h)[pid]).toEqual(await filesStamp());
    expect({ early: found(s.h, "early"), quay: found(s.h, "quay") }).toEqual({ early: 1, quay: 1 });
  });

  it("G12: no held change at all: after the check answered, a change whose index write failed moves no stamp, and a later edit does not hide it", async () => {
    const s = await sessionWithTheCheckUnanswered();
    const before = kept(s.h)[pid]!;
    s.release();
    await unseenChange(s);
    expect(kept(s.h)[pid]).toEqual(before);
    await changeB(s.repo);
    expect(await seen(s.h, "unseen")).not.toEqual(HIDDEN);
    expect(await stale(s.h)).toBe(true);
  });
});
