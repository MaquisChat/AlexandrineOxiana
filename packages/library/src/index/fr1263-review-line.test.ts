/**
 * FR-1263: a line of a project's review file (`review/pending.jsonl`) that the index's table cannot hold (no `kind`,
 * `status` or `createdAt`, or another word or type there, or a `sourceId` or `batchId` that is not a text) is not a
 * review entry. It stays in the file byte for byte and is left out for every reader at once: a rebuild goes on and
 * indexes the rest of the library, a restore writes the copy's good rows and stamps it, the queue does not list it,
 * no change appends a line made from it, and it does not replace a good entry of the same id.
 * It is counted apart (`notEntries`), not with the lines that cannot be read at all (`skipped`): those are named in a
 * rebuild's `errors`, which a screen and the command line report in words that are not true of such a line.
 * T7 records a state as found, not a rule. Helpers as in `fr913-fr916-stamps.test.ts`.
 */
import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newId, type Provenance, type SourceDraft } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KeyNotAvailableError } from "../crypto/format.js";
import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { backupProject, restoreBackup } from "../export/backup.js";
import { listProjectReview } from "../import/bulk/review.js";
import { createLibrary, type Library } from "../library.js";
import type { LocationEnv } from "../location.js";
import type { Repo } from "../repo/index.js";
import { sealLine } from "../repo/io.js";
import { parseReviewFile } from "../repo/review.js";
import { openTestRepo } from "../repo/testing.js";
import { INDEX_FILE, IndexHandle, createIndexSink, isIndexStale, openIndexChecked, rebuildIndex, rebuildIndexIfNeeded, search } from "./index.js";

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
const REASON = "Consent was withdrawn by letter.";
const REVIEW = ["review", "pending.jsonl"] as const;

let tmp: string;
let lib: Library;
let ring: KeyRing;
let pdf: string;
/** P, a plain project with one source and, after `withEntries`, two more, each with a review entry. */
let pid: string;
/** P's first source: it has no review entry of the app's. */
let first: string;
/** Q, a second plain project with one source ("Tide tables"). */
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
/** Where backups are written and read: a fixed, non-removable disk. */
const onDisk = (): LocationEnv => ({ homeDir: tmp, platform: "linux", mounts: [{ path: "/", removable: false, network: false }] });

type App = { h: IndexHandle; repo: Repo };

/** As the service opens a library: the checked index, a sink that holds its stamps until the staleness check has run. */
async function openAsTheApp(): Promise<App> {
  const c = await openIndexChecked(lib.root);
  const h = c.handle;
  handles.push(h);
  let held = true;
  const sink = createIndexSink(h, { root: lib.root, keyRing: ring }, { holdStamps: () => held });
  const repo = await openTestRepo(lib, ring, { clock: () => new Date(NOW), tz: "UTC", actor: "tester", scryptN: 2 ** 10, index: sink });
  await rebuildIndexIfNeeded(h, ring, lib, { force: c.needsRebuild !== undefined, onChecked: () => { held = false; } });
  return { h, repo };
}

type Row = { id: string; project_id: string; source_id: string | null; batch_id: string | null; kind: string; status: string; payload_json: string; created_at: string };
/** The index's review rows of a project. */
const reviewRows = (h: IndexHandle, projectId: string) =>
  h.db.prepare("SELECT id, project_id, source_id, batch_id, kind, status, payload_json, created_at FROM main.review_items WHERE project_id = ? ORDER BY id").all(projectId) as Row[];

/** Two more sources in the project, each with a review entry: one left pending, one decided. Answers the pending entry's row. */
async function withEntries(app: App, project: string): Promise<Row> {
  const made: string[] = [];
  for (const t of ["Withdrawn interview", "Withdrawn letter"]) {
    made.push((await app.repo.createSource(project, draft(t), files(), { provenance: prov(), reviewItem: { kind: "verification", fields: {}, reasons: [REASON] } })).source.id);
  }
  const entry = app.h.db.prepare("SELECT id FROM main.review_items WHERE source_id = ?").get(made[1]!) as { id: string };
  await app.repo.reviewedAfterWithdrawal(project, entry.id, "Checked");
  const rows = reviewRows(app.h, project);
  expect(rows.map((r) => r.status).sort()).toEqual(["pending", "resolved"]);
  return rows.find((r) => r.status === "pending")!;
}

const reviewPath = (app: App, project: string) => join(lib.root, app.repo.getProject(project).folder, ...REVIEW);
const fileOf = (app: App, project: string) => readFile(reviewPath(app, project));
/** A line written into the file as a hand or another program would: appended, outside the app. */
const byHand = (app: App, project: string, line: string) => appendFile(reviewPath(app, project), `${line}\n`);
/** A whole entry of P, as the app writes one, for a source that is there; `over` makes it a bad one. */
const lineOf = (over: Record<string, unknown>, project = pid): Record<string, unknown> => ({ id: newId(), projectId: project, sourceId: first, kind: "verification", status: "pending", createdAt: NOW, fields: {}, reasons: [], ...over });
const without = (o: Record<string, unknown>, key: string) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));

/** Lines the index's table refuses (or, the last two of the first group, takes with a date or an id that is no text). */
const BAD: Array<[string, () => Record<string, unknown>]> = [
  ["no kind", () => without(lineOf({}), "kind")],
  ["no status", () => without(lineOf({}), "status")],
  ["no createdAt", () => without(lineOf({}), "createdAt")],
  ['kind: "other"', () => lineOf({ kind: "other" })],
  ["kind: 5", () => lineOf({ kind: 5 })],
  ['status: "open"', () => lineOf({ status: "open" })],
  ["createdAt: null", () => lineOf({ createdAt: null })],
  ["createdAt: true", () => lineOf({ createdAt: true })],
  // The table takes a number as a date (stored as text) and as a source's id: such a line stops no rebuild, and is no entry either.
  ["createdAt: 5", () => lineOf({ createdAt: 5 })],
  ["sourceId: 7", () => lineOf({ sourceId: 7 })],
  // The second part: an id that cannot be bound to the row at all.
  ["sourceId: {}", () => lineOf({ sourceId: {} })],
  ["sourceId: true", () => lineOf({ sourceId: true })],
  ["batchId: []", () => lineOf({ batchId: [] })],
];

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr1263-"));
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  pdf = join(tmp, "input.pdf");
  await writeFile(pdf, Buffer.from("%PDF-1.7\nhello\n%%EOF\n"));
  const h = new IndexHandle(lib.root);
  handles.push(h);
  const repo = await openTestRepo(lib, ring, { clock: () => new Date(NOW), tz: "UTC", actor: "tester", scryptN: 2 ** 10, index: createIndexSink(h, { root: lib.root, keyRing: ring }) });
  pid = (await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } })).project.id;
  first = (await repo.createSource(pid, draft("Harbour ledger"), files(), { provenance: prov() })).source.id;
  qid = (await repo.createProject({ name: "Q", governanceYaml: OPEN_GOV, encryption: { enabled: false } })).project.id;
  await repo.createSource(qid, draft("Tide tables"), files(), { provenance: prov() });
  h.close();
});

afterEach(async () => {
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

describe("FR-1263: the reader of a review file takes only what the index's table can hold", () => {
  const P = "p-1";
  const good = { id: "a", projectId: P, kind: "import", status: "pending", createdAt: NOW };
  const text = (...lines: unknown[]) => lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n");

  it("U1: each kind of bad line is left out and counted apart from the lines that cannot be read", () => {
    for (const [name, make] of BAD) {
      const out = parseReviewFile(text(good, make()), P, null);
      // `make` names another project: first as a line of P's file.
      const asP = parseReviewFile(text(good, { ...make(), projectId: P }), P, null);
      expect({ name, ids: asP.entries.map((e) => e.id), skipped: asP.skipped, notEntries: asP.notEntries }).toEqual({ name, ids: ["a"], skipped: 0, notEntries: 1 });
      // As a line of another project it is what it was before: unreadable here, whatever else it lacks.
      expect({ name, skipped: out.skipped, notEntries: out.notEntries }).toEqual({ name, skipped: 1, notEntries: 0 });
    }
  });

  it("U2: a line that is not JSON, one without an id and one of another project are counted as unreadable, as before", () => {
    const out = parseReviewFile(text("not json", { projectId: P, kind: "import", status: "pending", createdAt: NOW }, { ...good, id: "b", projectId: "p-2" }, good), P, null);
    expect({ ids: out.entries.map((e) => e.id), skipped: out.skipped, notEntries: out.notEntries }).toEqual({ ids: ["a"], skipped: 3, notEntries: 0 });
  });

  it("U3: a bad line with the id of a good entry does not replace it; a later good line of that id does", () => {
    const out = parseReviewFile(text(good, { id: "a", projectId: P, status: "resolved" }), P, null);
    expect(out.entries).toEqual([good]);
    expect(out.notEntries).toBe(1);
    const later = parseReviewFile(text(good, { id: "a", projectId: P, status: "resolved" }, { ...good, status: "resolved" }), P, null);
    expect(later.entries).toEqual([{ ...good, status: "resolved" }]);
  });

  it("U4 (guard): an entry with fields a newer build added, without `fields` or `reasons`, with no source, with an empty, zero or false id, or with an empty date text, is read", () => {
    const lines = [
      { ...good, future: { x: 1 }, alsoNew: [1, 2] },
      { ...good, id: "b", kind: "verification", status: "resolved", sourceId: "s-1", batchId: "b-1" },
      { ...good, id: "c", sourceId: "", batchId: null },
      // The row is written without such an id (`reviewRow` passes on only an id that is there), so the table holds it.
      { ...good, id: "d", sourceId: 0, batchId: false },
      // The table takes an empty text as a date: the rule asks for a text, nothing more.
      { ...good, id: "e", createdAt: "" },
    ];
    const out = parseReviewFile(text(...lines), P, null);
    expect(out).toEqual({ entries: lines, skipped: 0, notEntries: 0 });
  });

  it("U5 (guard): a sealed line under a wiped key is locked, never a line left out, also when what it holds is no entry", () => {
    const key = Buffer.alloc(32, 9);
    const sealed = sealLine(key, "k-1", P, JSON.stringify({ id: "x", projectId: P }), "ao-review");
    expect(parseReviewFile(sealed, P, key)).toEqual({ entries: [], skipped: 0, notEntries: 1 });
    expect(() => parseReviewFile(sealed, P, Buffer.alloc(32))).toThrow(KeyNotAvailableError);
  });
});

describe("FR-1263: one bad line of a review file does not stop the rebuild of the index", () => {
  /** A rebuild of a library whose P holds `line`: what it answers and what the index holds afterwards. */
  async function rebuiltWith(line: (app: App, project: string) => string, project: (app: App) => Promise<string> = async () => pid) {
    const app = await openAsTheApp();
    const target = await project(app);
    await withEntries(app, target);
    const good = reviewRows(app.h, target);
    await byHand(app, target, line(app, target));
    const bytes = await fileOf(app, target);
    const result = await rebuildIndex(app.h, ring, lib);
    return {
      result,
      good,
      rows: reviewRows(app.h, target),
      stale: await isIndexStale(lib.root, app.h.db, ring),
      other: search(app.h.db, { text: "tide", projectId: qid }).total,
      fileKept: (await fileOf(app, target)).equals(bytes),
      folder: app.repo.getProject(target).folder,
    };
  }

  for (const [name, make] of BAD) {
    it(`T1 (${name}): the rebuild goes on, the project's rows are its two good entries, the other project is indexed, and nothing is reported`, async () => {
      const r = await rebuiltWith(() => JSON.stringify(make()));
      expect(r.rows).toEqual(r.good);
      expect({ stale: r.stale, other: r.other, fileKept: r.fileKept }).toEqual({ stale: false, other: 1, fileKept: true });
      // No item for the file: every item is words on a screen and a failing command line (the route's `errors` count).
      expect(r.result.errors).toEqual([]);
      expect({ indexed: r.result.indexed, lockedProjects: r.result.lockedProjects }).toEqual({ indexed: 4, lockedProjects: [] });
    });
  }

  for (const [name, line] of [["not JSON", () => "{not json"], ["no id", () => JSON.stringify(without(lineOf({}), "id"))]] as const) {
    it(`T1 guard (${name}): a line that cannot be read is still reported by the rebuild, once, as before`, async () => {
      const r = await rebuiltWith(line);
      expect(r.result.errors).toEqual([{ folder: `${r.folder}/review/pending.jsonl`, message: "1 unreadable line(s) skipped" }]);
      expect(r.rows).toEqual(r.good);
      expect({ stale: r.stale, other: r.other, fileKept: r.fileKept }).toEqual({ stale: false, other: 1, fileKept: true });
    });
  }

  it("T1 guard: an import entry with unknown extra fields and without `fields` or `reasons` is indexed and listed (no stricter than the index)", async () => {
    // Of kind "import", the other kind the app writes: `withEntries` makes verification entries only.
    const entry = without(without(lineOf({ kind: "import", future: { x: 1 } }), "fields"), "reasons");
    const app = await openAsTheApp();
    await withEntries(app, pid);
    await byHand(app, pid, JSON.stringify(entry));
    const result = await rebuildIndex(app.h, ring, lib);
    expect(result.errors).toEqual([]);
    expect(reviewRows(app.h, pid).filter((r) => r.id === entry.id)).toMatchObject([{ source_id: first, kind: "import", status: "pending", created_at: NOW }]);
    expect((await listProjectReview(app.repo, pid)).items.map((e) => e.id)).toContain(entry.id);
  });

  it("T5: an encrypted project with its key at hand: a sealed bad line is left out in the same way", async () => {
    const r = await rebuiltWith(
      (app, s) => {
        const keyId = app.repo.getProject(s).encryption.keyId!;
        return sealLine(ring.get(keyId)!, keyId, s, JSON.stringify(without(lineOf({}, s), "kind")), "ao-review");
      },
      async (app) => (await app.repo.createProject({ name: "S", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "pw" } })).project.id,
    );
    expect(r.rows).toEqual(r.good);
    expect(r.rows).toHaveLength(2);
    expect({ stale: r.stale, other: r.other, fileKept: r.fileKept, errors: r.result.errors }).toEqual({ stale: false, other: 1, fileKept: true, errors: [] });
  });

  it("T8: an index made from no file at all, as at an opening after the index file has gone: the bad lines stop nothing, leave no row and are not reported", async () => {
    const app = await openAsTheApp();
    await withEntries(app, pid);
    const good = reviewRows(app.h, pid);
    // One line the table refuses, and one it would take (a number for the date): neither is an entry.
    await byHand(app, pid, JSON.stringify(without(lineOf({}), "kind")));
    await byHand(app, pid, JSON.stringify(lineOf({ createdAt: 5 })));
    const bytes = await fileOf(app, pid);
    app.h.close();
    for (const s of ["", "-wal", "-shm"]) await rm(join(lib.root, `${INDEX_FILE}${s}`), { force: true });
    const c = await openIndexChecked(lib.root);
    handles.push(c.handle);
    expect(c.needsRebuild).toBeDefined();
    const result = await rebuildIndexIfNeeded(c.handle, ring, lib, { force: true });
    expect({ errors: result?.errors, indexed: result?.indexed, lockedProjects: result?.lockedProjects }).toEqual({ errors: [], indexed: 4, lockedProjects: [] });
    expect(reviewRows(c.handle, pid)).toEqual(good);
    expect(await isIndexStale(lib.root, c.handle.db, ring)).toBe(false);
    expect(search(c.handle.db, { text: "tide", projectId: qid }).total).toBe(1);
    expect((await fileOf(app, pid)).equals(bytes)).toBe(true);
  });

  it("T2: a restore of a backup that holds a bad line: the copy's good rows are written, nothing is noted, the copy is stamped, and the line is kept in both files", async () => {
    const app = await openAsTheApp();
    await withEntries(app, pid);
    await byHand(app, pid, JSON.stringify(without(lineOf({}), "kind")));
    const bytes = await fileOf(app, pid);
    const b = await backupProject(app.repo, pid, { locationEnv: onDisk() });
    const copy = (await restoreBackup(app.repo, b.path, { locationEnv: onDisk() })).projectId;
    expect(app.repo.indexErrors).toEqual([]);
    const rows = reviewRows(app.h, copy);
    expect(rows.map((r) => r.status).sort()).toEqual(["pending", "resolved"]);
    const sources = new Set(app.repo.listSourceIds(copy));
    expect(rows.filter((r) => !sources.has(r.source_id ?? ""))).toEqual([]);
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(false);
    expect((await fileOf(app, pid)).equals(bytes)).toBe(true);
    const lines = (buf: Buffer) => buf.toString("utf8").split("\n").filter(Boolean).length;
    expect(lines(await fileOf(app, copy))).toBe(lines(bytes));
  });

  it("T3: a bad line with the id of a good pending entry: the queue still lists that entry, and its row is still pending after a rebuild", async () => {
    const app = await openAsTheApp();
    const pending = await withEntries(app, pid);
    await byHand(app, pid, JSON.stringify({ id: pending.id, projectId: pid, sourceId: pending.source_id, status: "resolved" }));
    expect((await listProjectReview(app.repo, pid)).items.map((e) => e.id)).toEqual([pending.id]);
    const result = await rebuildIndex(app.h, ring, lib);
    expect(result.errors).toEqual([]);
    expect(reviewRows(app.h, pid).find((r) => r.id === pending.id)).toEqual(pending);
  });

  it("T4: a pending line without its kind, for a source that is there: the queue does not list or count it, and removing that source appends nothing made from it", async () => {
    const app = await openAsTheApp();
    const pending = await withEntries(app, pid);
    const bad = { id: newId(), projectId: pid, sourceId: first, status: "pending" };
    await byHand(app, pid, JSON.stringify(bad));
    const queue = await listProjectReview(app.repo, pid);
    expect({ total: queue.total, ids: queue.items.map((e) => e.id) }).toEqual({ total: 1, ids: [pending.id] });
    expect((await listProjectReview(app.repo, pid, { sourceId: first })).total).toBe(0);
    const bytes = await fileOf(app, pid);
    await app.repo.deleteSource(pid, first);
    const after = await fileOf(app, pid);
    expect(after.subarray(0, bytes.length).equals(bytes)).toBe(true);
    expect(after.subarray(bytes.length).toString("utf8")).not.toContain(bad.id);
    expect(app.repo.indexErrors).toEqual([]);
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(false);
  });

  it("T7 (as found, not a demand): a line with a number for its date that an earlier build put into the index: the queue no longer lists it, and a rebuild carries its old row on", async () => {
    const app = await openAsTheApp();
    const pending = await withEntries(app, pid);
    const bad = lineOf({ createdAt: 5 });
    await byHand(app, pid, JSON.stringify(bad));
    // As the code before this repair wrote it at a rebuild.
    app.h.db.prepare("INSERT INTO main.review_items (id, project_id, batch_id, source_id, kind, status, payload_json, created_at) VALUES (?,?,?,?,?,?,?,?)").run(bad.id, pid, null, first, "verification", "pending", "{}", 5);
    await rebuildIndex(app.h, ring, lib);
    expect((await listProjectReview(app.repo, pid)).items.map((e) => e.id)).toEqual([pending.id]);
    // The two lines a later repair must turn: the row of a line that is no entry stays (the rebuild's way with every
    // line that has gone), so the list's row of that source keeps its mark while the queue is empty for it.
    expect(reviewRows(app.h, pid).filter((r) => r.id === bad.id)).toMatchObject([{ status: "pending", source_id: first }]);
    expect((await listProjectReview(app.repo, pid, { sourceId: first })).total).toBe(0);
  });
});
