/**
 * FR-1288 (7): a line of a project's job journal (`jobs/journal.jsonl`) whose `error` is not a text. The journal's
 * reader checks seven fields and `error` is not one of them, so such a line is a record. The cache row's payload was
 * made by turning whatever `error` held into text: a value nested very deep cannot be turned into text at all, and
 * that one line stopped every rebuild of the whole library's index, the opening after the index file had gone, and
 * the refresh of the project's job rows. Now the row's payload carries `error` only when it is a non-empty text.
 * The line stays in the file byte for byte and stays a record for every reader (it is NOT left out, unlike the
 * review line of FR-1263: the newest line of a job wins, so leaving it out would put an older line back in force).
 * R1 to R5 are the repair; G1 to G6 hold behaviour that was there before it and must stay. R3 also holds that the
 * records the refresh hands back keep their `error` as written (only the row differs).
 * The deep value is never compared, printed or turned into text here: that overflows the stack in the test itself.
 * Helpers as in `fr1263-review-line.test.ts` (which took them from `fr913-fr916-stamps.test.ts`).
 */
import { appendFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { newId, type Provenance, type SourceDraft } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { backupProject, restoreBackup } from "../export/backup.js";
import { JOBS_FILE, compactJobJournal, parseJobJournal, refreshJobRows } from "../job-journal.js";
import { createLibrary, type Library } from "../library.js";
import type { LocationEnv } from "../location.js";
import type { Repo } from "../repo/index.js";
import { sealLine } from "../repo/io.js";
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
/** Far beyond what can be turned into text again (that fails from a few thousand levels on; where exactly depends on the stack). */
const DEPTH = 100_000;
/** The deep value, as text only. */
const DEEP = "[".repeat(DEPTH) + "]".repeat(DEPTH);

let tmp: string;
let lib: Library;
let ring: KeyRing;
let pdf: string;
/** P, a plain project with one source. */
let pid: string;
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

type Row = { id: string; kind: string; status: string; payload_json: string };
/** The index's job rows of a project. */
const jobRows = (h: IndexHandle, projectId: string) =>
  h.db.prepare("SELECT id, kind, status, payload_json FROM main.jobs WHERE project_id = ? ORDER BY id").all(projectId) as Row[];
const allJobRows = (h: IndexHandle) => h.db.prepare("SELECT id, kind, status, payload_json FROM main.jobs ORDER BY id").all() as Row[];

const folderOf = (app: App, project: string) => app.repo.getProject(project).folder;
const journalOf = (app: App, project: string) => join(lib.root, folderOf(app, project), ...JOBS_FILE.split("/"));
const fileOf = (app: App, project: string) => readFile(journalOf(app, project));
/** A line written into the journal as a hand or another program would: appended, outside the app. */
async function byHand(app: App, project: string, line: string): Promise<void> {
  const path = journalOf(app, project);
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, `${line}\n`);
}
/** A whole record of a failed worker job, as text; `error` is spliced in as text (never built as a value). */
const lineOf = (id: string, errorText: string | undefined, over: Record<string, unknown> = {}, project = pid): string => {
  const head = JSON.stringify({ v: 1, id, projectId: project, kind: "audio.transcribe", status: "failed", createdAt: NOW, updatedAt: NOW, ...over });
  return errorText === undefined ? head : `${head.slice(0, -1)},"error":${errorText}}`;
};
const deepLine = (id: string, over: Record<string, unknown> = {}, project = pid) => lineOf(id, DEEP, over, project);
const goodLine = (id: string) => lineOf(id, '"FAILED"');

/** How many arrays deep a value is, by a loop (never by recursion). */
function depthOf(v: unknown): number {
  let n = 0;
  let cur = v;
  while (Array.isArray(cur)) {
    n++;
    cur = cur[0];
  }
  return n;
}

/** Ids that sort: the good record first, the deep one second. */
const ids = () => {
  const [a, b] = [newId(), newId()].sort() as [string, string];
  return { good: a, deep: b };
};

/** P's journal with one good failed record and the deep line. */
async function withDeepLine(app: App): Promise<{ good: string; deep: string; bytes: Buffer }> {
  const { good, deep } = ids();
  await byHand(app, pid, goodLine(good));
  await byHand(app, pid, deepLine(deep));
  return { good, deep, bytes: await fileOf(app, pid) };
}

/** The values of `error` that are no text, as written into a line. */
const NOT_TEXT: Array<[string, unknown]> = [
  ["5", 5],
  ["true", true],
  ['["x"]', ["x"]],
  ['{"message":"/home/someone/secret.wav"}', { message: "/home/someone/secret.wav" }],
];

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr1288-"));
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  pdf = join(tmp, "input.pdf");
  await writeFile(pdf, Buffer.from("%PDF-1.7\nhello\n%%EOF\n"));
  const h = new IndexHandle(lib.root);
  handles.push(h);
  const repo = await openTestRepo(lib, ring, { clock: () => new Date(NOW), tz: "UTC", actor: "tester", scryptN: 2 ** 10, index: createIndexSink(h, { root: lib.root, keyRing: ring }) });
  pid = (await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } })).project.id;
  await repo.createSource(pid, draft("Harbour ledger"), files(), { provenance: prov() });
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

describe("FR-1288 (7): a job line whose error is no text stops no rebuild and puts nothing of it into the index", () => {
  it("R1: a rebuild goes through; both rows are there, the deep one with an empty payload; the other project is found; the journal is untouched", async () => {
    const app = await openAsTheApp();
    const { good, deep, bytes } = await withDeepLine(app);
    const result = await rebuildIndex(app.h, ring, lib);
    expect({ errors: result.errors, indexed: result.indexed }).toEqual({ errors: [], indexed: 2 });
    expect(jobRows(app.h, pid)).toEqual([
      { id: good, kind: "audio.transcribe", status: "failed", payload_json: '{"error":"FAILED"}' },
      { id: deep, kind: "audio.transcribe", status: "failed", payload_json: "{}" },
    ]);
    expect(search(app.h.db, { text: "tide", projectId: qid }).total).toBe(1);
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(false);
    expect((await fileOf(app, pid)).equals(bytes)).toBe(true);
  });

  it("R2: an index made from no file at all, as at an opening after the index file has gone: the same rows, nothing thrown", async () => {
    const app = await openAsTheApp();
    const { good, deep, bytes } = await withDeepLine(app);
    app.h.close();
    for (const s of ["", "-wal", "-shm"]) await rm(join(lib.root, `${INDEX_FILE}${s}`), { force: true });
    const c = await openIndexChecked(lib.root);
    handles.push(c.handle);
    expect(c.needsRebuild).toBeDefined();
    const result = await rebuildIndexIfNeeded(c.handle, ring, lib, { force: true });
    expect({ errors: result?.errors, indexed: result?.indexed, lockedProjects: result?.lockedProjects }).toEqual({ errors: [], indexed: 2, lockedProjects: [] });
    expect(jobRows(c.handle, pid)).toEqual([
      { id: good, kind: "audio.transcribe", status: "failed", payload_json: '{"error":"FAILED"}' },
      { id: deep, kind: "audio.transcribe", status: "failed", payload_json: "{}" },
    ]);
    expect(await isIndexStale(lib.root, c.handle.db, ring)).toBe(false);
    expect(search(c.handle.db, { text: "tide", projectId: qid }).total).toBe(1);
    expect((await fileOf(app, pid)).equals(bytes)).toBe(true);
  });

  it("R3: the refresh of the project's job rows (as at a launch and an unlock) reads both records and writes both rows", async () => {
    const app = await openAsTheApp();
    const { good, deep } = await withDeepLine(app);
    expect(jobRows(app.h, pid)).toEqual([]);
    const journal = await refreshJobRows(() => app.h.db, lib.root, folderOf(app, pid), pid, null);
    expect({ records: journal.records.size, unreadable: journal.unreadable.length }).toEqual({ records: 2, unreadable: 0 });
    expect(jobRows(app.h, pid)).toEqual([
      { id: good, kind: "audio.transcribe", status: "failed", payload_json: '{"error":"FAILED"}' },
      { id: deep, kind: "audio.transcribe", status: "failed", payload_json: "{}" },
    ]);
    // What the refresh hands back is what every other reader goes on with: writing the rows took nothing from the records.
    expect((journal.records.get(good) as { error?: unknown } | undefined)?.error).toBe("FAILED");
    const depth = depthOf((journal.records.get(deep) as { error?: unknown } | undefined)?.error);
    expect(depth).toBe(DEPTH);
  });

  it.each(NOT_TEXT)("R3: error: %s: the refresh writes an empty payload and hands the record back with that value", async (text, value) => {
    const app = await openAsTheApp();
    const id = newId();
    await byHand(app, pid, lineOf(id, text));
    const journal = await refreshJobRows(() => app.h.db, lib.root, folderOf(app, pid), pid, null);
    expect(jobRows(app.h, pid)).toEqual([{ id, kind: "audio.transcribe", status: "failed", payload_json: "{}" }]);
    expect((journal.records.get(id) as { error?: unknown } | undefined)?.error).toEqual(value);
  });

  it.each(NOT_TEXT)("R4: error: %s: the row's payload is empty, nothing of the value is in the index", async (text) => {
    const app = await openAsTheApp();
    const id = newId();
    await byHand(app, pid, lineOf(id, text));
    const result = await rebuildIndex(app.h, ring, lib);
    expect(result.errors).toEqual([]);
    expect(jobRows(app.h, pid)).toEqual([{ id, kind: "audio.transcribe", status: "failed", payload_json: "{}" }]);
  });

  it("R5: an encrypted project with its key at hand: a sealed deep line stops nothing and its row has an empty payload", async () => {
    const app = await openAsTheApp();
    const s = (await app.repo.createProject({ name: "S", governanceYaml: OPEN_GOV, encryption: { enabled: true, passphrase: "pw" } })).project.id;
    const keyId = app.repo.getProject(s).encryption.keyId!;
    const id = newId();
    await byHand(app, s, sealLine(ring.get(keyId)!, keyId, s, deepLine(id, {}, s), "ao-jobs"));
    const bytes = await fileOf(app, s);
    expect(bytes.includes(Buffer.from("audio.transcribe"))).toBe(false); // really sealed
    const result = await rebuildIndex(app.h, ring, lib);
    expect(result.errors).toEqual([]);
    expect(jobRows(app.h, s)).toEqual([{ id, kind: "audio.transcribe", status: "failed", payload_json: "{}" }]);
    expect(search(app.h.db, { text: "tide", projectId: qid }).total).toBe(1);
    expect((await fileOf(app, s)).equals(bytes)).toBe(true);
  });
});

describe("FR-1288 (7), guards: what was so before the repair and stays", () => {
  it("G1: the reader is unchanged: the deep line is a record, and its error is the value as written", () => {
    const id = newId();
    const parsed = parseJobJournal(`${deepLine(id)}\n`, pid, null);
    expect({ records: parsed.records.size, unreadable: parsed.unreadable.length, lines: parsed.lines }).toEqual({ records: 1, unreadable: 0, lines: 1 });
    const depth = depthOf((parsed.records.get(id) as { error?: unknown } | undefined)?.error);
    expect(depth).toBe(DEPTH);
    expect(parsed.latestLines.get(id) === deepLine(id)).toBe(true);
  });

  it.each(NOT_TEXT)("G1: the reader is unchanged: error: %s is a record with that value", (text, value) => {
    const id = newId();
    const parsed = parseJobJournal(`${lineOf(id, text)}\n`, pid, null);
    expect({ records: parsed.records.size, unreadable: parsed.unreadable.length }).toEqual({ records: 1, unreadable: 0 });
    expect((parsed.records.get(id) as { error?: unknown }).error).toEqual(value);
  });

  it("G2: an error that is a text is written as it is; none, or an empty one, gives an empty payload", async () => {
    const app = await openAsTheApp();
    const [a, b, c, d, e] = [newId(), newId(), newId(), newId(), newId()].sort() as [string, string, string, string, string];
    await byHand(app, pid, lineOf(a, '"FAILED"'));
    await byHand(app, pid, lineOf(b, undefined));
    await byHand(app, pid, lineOf(c, '""'));
    await byHand(app, pid, lineOf(d, '"some text"'));
    // Not only a failed record: a job that a lock cancelled keeps its code in the row.
    await byHand(app, pid, lineOf(e, '"PROJECT_LOCKED"', { status: "cancelled" }));
    const result = await rebuildIndex(app.h, ring, lib);
    expect(result.errors).toEqual([]);
    expect(jobRows(app.h, pid).map((r) => [r.id, r.payload_json])).toEqual([
      [a, '{"error":"FAILED"}'],
      [b, "{}"],
      [c, "{}"],
      [d, '{"error":"some text"}'],
      [e, '{"error":"PROJECT_LOCKED"}'],
    ]);
  });

  it("G3: the deep line with a list's kind has no row and stops nothing", async () => {
    const app = await openAsTheApp();
    const id = newId();
    await byHand(app, pid, deepLine(id, { kind: "capture.run" }));
    const result = await rebuildIndex(app.h, ring, lib);
    expect({ errors: result.errors, indexed: result.indexed }).toEqual({ errors: [], indexed: 2 });
    expect(allJobRows(app.h)).toEqual([]);
    const journal = await refreshJobRows(() => app.h.db, lib.root, folderOf(app, pid), pid, null);
    expect({ records: journal.records.size, unreadable: journal.unreadable.length }).toEqual({ records: 1, unreadable: 0 });
    expect(allJobRows(app.h)).toEqual([]);
  });

  const UNREADABLE: Array<[string, (id: string) => string]> = [
    ["not JSON", () => "{ not json"],
    ['status: "open"', (id) => lineOf(id, undefined, { status: "open" })],
    ["no createdAt", (id) => lineOf(id, undefined, { createdAt: undefined })],
    ["another project's", (id) => lineOf(id, undefined, {}, qid)],
  ];
  it.each(UNREADABLE)("G4: a line the reader refuses (%s) is reported by the rebuild, which goes on and writes no row for it", async (_name, make) => {
    const app = await openAsTheApp();
    const good = newId();
    const bad = newId();
    await byHand(app, pid, goodLine(good));
    await byHand(app, pid, make(bad));
    const bytes = await fileOf(app, pid);
    const result = await rebuildIndex(app.h, ring, lib);
    expect(result.errors).toEqual([{ folder: `${folderOf(app, pid)}/jobs/journal.jsonl`, message: "1 unreadable line(s) skipped" }]);
    expect(result.indexed).toBe(2);
    expect(allJobRows(app.h)).toEqual([{ id: good, kind: "audio.transcribe", status: "failed", payload_json: '{"error":"FAILED"}' }]);
    expect(search(app.h.db, { text: "tide", projectId: qid }).total).toBe(1);
    expect((await fileOf(app, pid)).equals(bytes)).toBe(true);
  });

  it("G5: a restore of a backup of the project with the deep line: nothing thrown or noted, the copy has no journal and no job rows", async () => {
    const app = await openAsTheApp();
    const { bytes } = await withDeepLine(app);
    const b = await backupProject(app.repo, pid, { locationEnv: onDisk() });
    const copy = (await restoreBackup(app.repo, b.path, { locationEnv: onDisk() })).projectId;
    expect(app.repo.indexErrors).toEqual([]);
    expect(jobRows(app.h, copy)).toEqual([]);
    await expect(stat(journalOf(app, copy))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(false);
    expect((await fileOf(app, pid)).equals(bytes)).toBe(true);
  });

  it("G6: compaction rewrites the journal and keeps the deep line byte for byte", async () => {
    const app = await openAsTheApp();
    const { good, deep } = ids();
    // Three superseded lines of the good job, so that the file is really rewritten.
    for (const status of ["queued", "running", "running"]) await byHand(app, pid, lineOf(good, undefined, { status }));
    await byHand(app, pid, goodLine(good));
    await byHand(app, pid, deepLine(deep));
    expect(await compactJobJournal(lib.root, folderOf(app, pid), pid, null, 0, Date.parse(NOW))).toBe(true);
    const text = (await fileOf(app, pid)).toString("utf8");
    expect(text === `${goodLine(good)}\n${deepLine(deep)}\n`).toBe(true);
  });
});
