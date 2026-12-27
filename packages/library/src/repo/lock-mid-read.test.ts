/**
 * R404 (FR-A13, round 3): every way of reading an encrypted project, with a lock landing at its Nth opening.
 *
 * A seam in the opening primitives (`openingSeam`: `decryptStream`, `openDecryptedHandle`, `openLine`) counts the
 * openings a reading makes and, at the Nth, locks the project (`lockProject`, not awaited) just before that opening
 * happens. One rich encrypted, pseudonymising project is read by every reading in ROWS: first unlocked (its result
 * and its K openings), then once for each N in 1 … K (at most 40 values, evenly spread). Each outcome must be EITHER
 * the unlocked result (or, for the readings that say so, the result the same reading gives with the project locked
 * from the start) OR a rejection as locked (`ProjectLockedError`, `KeyNotAvailableError`); and no trace is left: the
 * project's integrity warnings unchanged, no file of the library changed (audit, attention, review entries, kept
 * files: the folder is hashed before and after), and after an unlock the same reading gives the unlocked result
 * again (no kept copy, no index row poisoned).
 *
 * R435 e: each row is also locked just AFTER its last opening (the lock scheduled by a microtask from it), and a
 * second way at the first, a middle and the last opening and after the last: through the "locking" MARK, the lock
 * asked while a change of another project is running (so the key is not yet wiped, and a reader that looks the key up
 * lazily gets nothing). After every lock the kept copies (the Find queue's, the watched folders' register's) must be
 * empty. Rows for reading sealed backups: a restore, a listing with the manifest rebuilt, and `backupFilesNow`.
 *
 * FR-912: the whole file takes 10 to 15 minutes and ends green. It is long, not hung (a reading that hangs is reported
 * with its row, READ_MS), so a tool that stops a run after ten minutes stops it too early. To run one row, give `-t` a
 * part of its name:
 *   pnpm exec vitest run packages/library/src/repo/lock-mid-read.test.ts -t exportProjectOpenFormats
 * The longest row is restoreBackup, with 3.5 to 5 of those minutes. The backup rows depend on their order, so the file
 * is not split: listBackups takes its lock points from the backups that backupProject before it leaves behind (45
 * points; run alone, with the one backup `build` makes, only 4). `-t export/backup.ts` runs the four backup rows together.
 */
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import { newId, type Project, type SourceFile } from "@ao/core";
import { MockAgent } from "undici";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addProtocolDocuments, listProtocolDocuments } from "../protocol-docs.js";
import { attachConsentDocument } from "../consent-docs.js";
import { KeyNotAvailableError } from "../crypto/format.js";
import { exportBibliography, citeSources } from "../export/bibliography.js";
import { BACKUPS_MANIFEST, backupFilesNow, backupProject, listBackups, restoreBackup } from "../export/backup.js";
import { exportProjectOpenFormats } from "../export/project-export.js";
import { buildExport, exportRefman } from "../export/refman-export.js";
import { OPEN_GOV, PASS, PSEUDO_GOV, addSource, auditEvents, makeKit, makeProject, scratchFile, type Kit } from "../export/test-kit.js";
import { findCacheSize } from "../find/queue-store.js";
import type { FindEntry } from "../find/types.js";
import { IndexHandle } from "../index/db.js";
import { rebuildIndex } from "../index/rebuild.js";
import { createIndexSink, indexUnlockedProject } from "../index/sink.js";
import { createBulkImport, type BulkImport } from "../import/bulk/index.js";
import { findBatch, readJournal } from "../import/bulk/batch.js";
import { bibtexAdapter } from "../import/refman.js";
import { appendJobRecords, readJobJournal, refreshJobRows, type JobRecord } from "../job-journal.js";
import { HttpClient } from "../lookup/index.js";
import { checkIntegrity, relinkMissing } from "../reconnect.js";
import { readAssetText, transcriptVersions } from "../source-actions.js";
import { openAssetContent, openHeldFileContent } from "../asset-content.js";
import { readTranscript } from "../transcript-segments.js";
import { TRANSCRIBE_KIND, transcriptionRecords } from "../transcription-jobs.js";
import { ProjectLockedError } from "./errors.js";
import { RestoreError } from "./restore.js";
import { encryptBytes } from "./io.js";
import { readPlain } from "../destruction-record.js";
import { newAttentionId } from "./attention.js";
import {
  deletedHere,
  deletedRecordsTrouble,
  heldWaitingCountIn,
  projectDataKey,
  projectPseudonymMap,
  projectReviewEntries,
  readFindQueueDetailedIn,
  readFindQueueIn,
  appendFindEntriesIn,
  holdMismatchedFileIn,
  importChange,
} from "./repo.js";
import { openingSeam } from "./testing.js";
import { watchCacheSize, type WatchRegisterEntry } from "./watch-register.js";

/** The harness's own time limit per row (the machine is shared and heavily loaded). */
const ROW_MS = 30 * 60_000;
/**
 * R454 d: a single reading must end within this long (after its lock landed, when one does); one that does not is a
 * hang, reported at once with its row and opening — the row's own limit (ROW_MS) is for a slow machine, not a hang.
 */
const READ_MS = 120_000;
/** R455 M3: and each whole reading with a lock point must end within this long from its start (a hang before its lock). */
const WHOLE_MS = 300_000;
class ReadingHung extends Error {}

/**
 * A limit on one reading: armed (once), it rejects `race` READ_MS later with "<what> within 120 s<when>: a hang"
 * (e.g. "<row>: the reading did not end within 120 s after the lock landed at opening 3: a hang").
 */
function hangLimit(whole?: () => string): { arm(what: string, when?: string): void; race<T>(p: Promise<T>): Promise<T>; clear(): void } {
  let fail!: (e: Error) => void;
  const hung = new Promise<never>((_r, j) => (fail = j));
  hung.catch(() => {});
  let t: NodeJS.Timeout | undefined;
  // With `whole`: "<whole()> within 300 s (the lock had not landed yet | the lock landed at opening N): a hang".
  const w = whole ? setTimeout(() => fail(new ReadingHung(`${whole()}: a hang`)), WHOLE_MS) : undefined;
  return {
    arm(what, when = "") {
      t ??= setTimeout(() => fail(new ReadingHung(`${what} within ${READ_MS / 1000} s${when}: a hang`)), READ_MS);
    },
    race: (p) => Promise.race([p, hung]),
    clear: () => {
      clearTimeout(t);
      clearTimeout(w);
    },
  };
}

/** At most this many lock points per row, evenly spread over its openings. */
const CAP = 40;

const GOV = PSEUDO_GOV.replace("captureMethods: [manual_upload, refman_import, downloader]", "captureMethods: [manual_upload, refman_import, downloader]\nprocessing:\n  metadata_lookup: []");
/** The same with one more capture method: a loosening, which needs a reason (sealed in an encrypted project). */
const LOOSER = GOV.replace("captureMethods: [manual_upload, refman_import, downloader]", "captureMethods: [manual_upload, refman_import, downloader, zotero_import]");

const VTT = "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nWelcome to the market.\n\n00:00:02.000 --> 00:00:04.500\nObrigado.\n";
const PDF = (n: number) => `%PDF-1.4\n% document ${n}\n${"x".repeat(2000 + n)}\n%%EOF\n`;
const mt = (value: string) => ({ variants: [{ lang: "en", kind: "original" as const, value }] });

interface Ctx {
  kit: Kit;
  p: Project;
  handle: IndexHandle;
  bulk: BulkImport;
  /** Sources by role. */
  sources: SourceFile[];
  pdf: SourceFile;
  talk: SourceFile;
  paper1: string;
  paper2: string;
  batchId: string;
  batchDir: string;
  watchId: string;
  /** An encrypted original whose file is removed before the relink row and a copy of it found in `relinkDir`. */
  relinkTarget: string;
  relinkCopy: string;
  relinkDir: string;
  exportsDir: string;
  /** The project's audit events below this seq are the ones the audit rows read (unlocks append more). */
  auditSeq: number;
  /** Another project (not encrypted), whose change is held running for the mark path (R435 e). */
  other: Project;
  /** The project's sealed backup (in Backups/) and a copy of it outside the library (restored by the restore row). */
  backupFile: string;
  backupCopy: string;
  /** R470 b: the review entry of a file Find and acquire holds for the researcher's decision (sealed at rest). */
  heldReview: string;
}

interface Row {
  name: string;
  /** Where the reading is (file:line), for the report. */
  where: string;
  run(c: Ctx): Promise<unknown>;
  /** The reading with the project locked from the start: also a right outcome when the lock lands mid-way. */
  locked?: boolean;
  /** The reading writes on success (an export's audit entry, a backup, a relink): files are compared only when it did not succeed. */
  writes?: boolean;
  prepare?(c: Ctx): Promise<void>;
  /**
   * The governed decision (this audit op) is audited BEFORE the reading starts, as every decision is: when the
   * reading is then cut short by the lock, that entry is the one change allowed (it records the decision, nothing
   * read under the wiped key).
   */
  decisionAudited?: string;
  /**
   * FR-966: the one entry (this audit action) that says the reading's own output was started: written before the output
   * is begun and never taken back, so exactly one is allowed when the lock cuts the reading short after it.
   */
  startedAudited?: string;
  /** A refusal that is the locked answer of this reading (besides ProjectLockedError / KeyNotAvailableError). */
  lockedAnswer?: (err: unknown) => boolean;
  /**
   * The files this reading writes when the project is locked from the start (a backup manifest listing the sealed
   * backup as unresolved): the same changes are allowed when the outcome is that locked result.
   */
  lockedWrites?: boolean;
}

let c: Ctx;
/**
 * R487 e: the lock asked during the reading running now — at an opening (`after` false: before that opening's key is
 * asked for) or a microtask after one — or undefined while none has been. Read by rows that count what comes after it.
 */
let lockAsked: { after: boolean } | undefined;
/** R487 e: a marker in the later part of the held PDF: never handed back once a lock was asked before its key was. */
const HELD_MARKER = "R487e-the-later-part-of-the-held-file";
/** R487 e: the held file is read as the route reads it, slice by slice. */
const HELD_SLICE = 64 * 1024;
/** R492 a: a marker in the later part of the first source's stored PDF: never handed back once a lock was asked before its key was. */
const ASSET_MARKER = "R492a-the-later-part-of-the-stored-file";

/** Comparable form: Maps and Sets as sorted arrays, bytes as their SHA-256, errors as name and message. */
function norm(v: unknown): unknown {
  if (v instanceof Map) return [...v.entries()].map(([k, x]) => [norm(k), norm(x)]).sort((a, b) => (JSON.stringify(a[0]) < JSON.stringify(b[0]) ? -1 : 1));
  if (v instanceof Set) return [...v].map(norm).sort();
  if (v instanceof Uint8Array) return `sha256:${createHash("sha256").update(v).digest("hex")}`;
  if (v instanceof Date) return v.toISOString();
  if (v instanceof Error) return { error: v.name, message: v.message };
  if (typeof v === "function") return "[function]";
  if (Array.isArray(v)) return v.map(norm);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, norm(x)]));
  return v;
}

/** Every file under `dir`: relative path → SHA-256 (the index's database and its journals left out: the index is checked by reading). */
async function tree(dir: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const walk = async (d: string) => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile() && !e.name.startsWith("library.sqlite") && e.name !== "library.lock") out.set(relative(dir, p), createHash("sha256").update(await readFile(p)).digest("hex"));
    }
  };
  await walk(dir);
  return out;
}

function treeDiff(a: Map<string, string>, b: Map<string, string>): string[] {
  const out: string[] = [];
  for (const [k, v] of a) if (b.get(k) !== v) out.push(b.has(k) ? `changed ${k}` : `removed ${k}`);
  for (const k of b.keys()) if (!a.has(k)) out.push(`added ${k}`);
  return out;
}

const isLocked = (e: unknown) => e instanceof ProjectLockedError || e instanceof KeyNotAvailableError;

/** The index's rows of the project (persistent and in memory). */
function indexRows(): unknown {
  const db = c.handle.db;
  return {
    sources: db.prepare("SELECT id, project_id FROM main.sources WHERE project_id = ? ORDER BY id").all(c.p.id),
    memory: db.prepare("SELECT id FROM temp.t_sources WHERE project_id = ? ORDER BY id").all(c.p.id),
  };
}

async function relock(): Promise<void> {
  await c.kit.repo.lockProject(c.p.id);
  await c.kit.repo.unlockProject(c.p.id, PASS);
}

/** Runs `row` once, cold (the project locked and unlocked first: nothing kept), counting its openings. */
async function cold(row: Row, lockAt?: number): Promise<{ outcome: { ok: unknown } | { err: unknown }; openings: number; lock?: Promise<void> }> {
  await relock();
  await row.prepare?.(c);
  let openings = 0;
  let lock: Promise<void> | undefined;
  const limit = hangLimit(
    lockAt === undefined ? undefined : () => `${row.name}: the reading did not end within ${WHOLE_MS / 1000} s (${lock ? `the lock landed at opening ${lockAt}` : "the lock had not landed yet"})`,
  );
  if (lockAt === undefined) limit.arm(`${row.name}: the reading did not end`);
  lockAsked = undefined;
  openingSeam.onOpen = () => {
    openings++;
    if (openings === lockAt) {
      lockAsked = { after: false };
      lock = c.kit.repo.lockProject(c.p.id);
      lock.catch(() => {});
      limit.arm(`${row.name}: the reading did not end`, ` after the lock landed at opening ${lockAt}`);
    }
  };
  let outcome: { ok: unknown } | { err: unknown };
  try {
    outcome = { ok: norm(await limit.race(row.run(c))) };
  } catch (err) {
    if (err instanceof ReadingHung) throw err;
    outcome = { err };
  } finally {
    openingSeam.onOpen = undefined;
    limit.clear();
  }
  return lock ? { outcome, openings, lock } : { outcome, openings };
}

function lockPoints(k: number): number[] {
  if (k <= CAP) return Array.from({ length: k }, (_, i) => i + 1);
  const out = new Set<number>();
  for (let i = 0; i < CAP; i++) out.add(1 + Math.round((i * (k - 1)) / (CAP - 1)));
  return [...out];
}

/** A lock point: at the Nth opening, or just after it (a microtask from it); by the wipe, or through the mark. */
interface Point {
  n: number;
  after: boolean;
  mark: boolean;
}

/**
 * R435 e: every lock point of the wipe path (at most CAP openings, and just after the last), and for the mark path the
 * first, a middle and the last opening and just after the last (doubling every point made the run too long).
 */
function pointsOf(k: number): Point[] {
  const out: Point[] = lockPoints(k).map((n) => ({ n, after: false, mark: false }));
  out.push({ n: k, after: true, mark: false });
  for (const n of new Set([1, Math.ceil(k / 2), k])) out.push({ n, after: false, mark: true });
  out.push({ n: k, after: true, mark: true });
  return out;
}

/** A change of the other project, held on a gate (the write queue busy): a lock asked meanwhile only MARKS the project. */
function holdOther(): { release: () => void; done: Promise<void>; inside: Promise<void> } {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let entered!: () => void;
  const inside = new Promise<void>((r) => (entered = r));
  const done = importChange(c.kit.repo, c.other.id, { action: "store" as const, store: { identifiable: false, hasLocation: false } }, async () => {
    entered();
    await gate;
  }, { op: "test.held" });
  return { release, done: done.then(() => undefined), inside };
}

const keptCopies = () => findCacheSize(c.kit.repo) + watchCacheSize(c.kit.repo);

/** Which of a row's four mark points a point is (R443 c): the first, a middle or the last opening, or after the last. */
function markPointOf(pt: Point, k: number): MarkPoint {
  return pt.after ? "after last" : pt.n === k ? "last" : pt.n === 1 ? "first" : "middle";
}
type MarkPoint = "first" | "middle" | "last" | "after last";

/**
 * R443 c: every mark point of every row must lock through the mark (the key not wiped at once). A point that truly
 * cannot is named here, by row, with the reason; nothing else is let pass.
 */
const MARK_EXEMPT: Record<string, MarkPoint[]> = {};

async function exercise(row: Row): Promise<void> {
  const base = await cold(row);
  if ("err" in base.outcome) throw new Error(`${row.name}: the unlocked reading failed: ${String((base.outcome as { err: unknown }).err)}`);
  const want = base.outcome.ok;
  expect(base.openings, `${row.name} makes no opening with the key`).toBeGreaterThan(0);
  let lockedWant: unknown;
  let lockedDiff = new Set<string>();
  if (row.locked) {
    await c.kit.repo.lockProject(c.p.id);
    await row.prepare?.(c);
    const before = await tree(c.kit.lib.root);
    const limit = hangLimit();
    limit.arm(`${row.name}: the reading with the project locked from the start did not end`);
    try {
      lockedWant = norm(await limit.race(row.run(c)));
    } catch (err) {
      if (err instanceof ReadingHung) throw err;
      lockedWant = { lockedRunFailed: String(err) };
    } finally {
      limit.clear();
    }
    if (row.lockedWrites) lockedDiff = new Set(treeDiff(before, await tree(c.kit.lib.root)));
    await c.kit.repo.unlockProject(c.p.id, PASS);
  }
  await relock();
  const rowsWant = indexRows();
  const otherFolder = `Projects/${c.kit.repo.getProject(c.other.id).folder.split("/").pop()}/`;
  const problems: string[] = [];
  for (const pt of pointsOf(base.openings)) {
    let marked = false;
    const n = pt.n;
    await relock();
    await row.prepare?.(c);
    const warnings = JSON.stringify(c.kit.repo.integrityWarnings);
    const before = await tree(c.kit.lib.root);
    const eventsBefore = (await auditEvents(c.kit, c.p)).length;
    const helds: Array<ReturnType<typeof holdOther>> = [];
    let holding = false;
    const releaseAll = () => {
      holding = false;
      for (const h of helds) h.release();
    };
    if (pt.mark) {
      helds.push(holdOther());
      await helds[0]!.inside;
      holding = true;
    }
    let openings = 0;
    let lock: Promise<void> | undefined;
    const limit = hangLimit(
      () =>
        `${row.name}: the reading did not end within ${WHOLE_MS / 1000} s (${lock ? `the lock landed at opening ${n}${pt.after ? " (a microtask after it)" : ""}${pt.mark ? " (mark)" : ""}` : "the lock had not landed yet"})`,
    );
    const ask = () => {
      limit.arm(`${row.name}: the reading did not end`, ` after the lock landed at opening ${n}${pt.after ? " (a microtask after it)" : ""}${pt.mark ? " (mark)" : ""}`);
      const size = c.kit.ring.size;
      lockAsked = { after: pt.after };
      lock = c.kit.repo.lockProject(c.p.id);
      lock.catch(() => {});
      // The mark path: the key is not wiped at once (it is answered only to the change in progress, which for a
      // reading made inside its own turn is that reading).
      if (pt.mark && c.kit.ring.size === size) marked = true;
      if (pt.mark) setTimeout(releaseAll, 300);
    };
    // A reading that waits for a turn of its own before (or between) its openings would wait for the held change for
    // ever: when no opening has come for a while and the lock is not yet asked, the held change is let go, and another
    // is held at once; it queues behind the turn the reading is waiting for, so the lock still finds the queue busy.
    let seen = -1;
    const stall = pt.mark
      ? setInterval(() => {
          if (!lock && holding && openings === seen) {
            releaseAll();
            // R443 c: held again at once, behind the turn the reading waits for, so that a lock point right after the
            // stall (the next opening, or after the last) still finds the queue busy.
            holding = true;
            helds.push(holdOther());
          }
          seen = openings;
        }, 500)
      : undefined;
    lockAsked = undefined;
    openingSeam.onOpen = () => {
      openings++;
      if (openings === n) {
        if (pt.after) queueMicrotask(ask);
        else ask();
      }
    };
    let outcome: { ok: unknown } | { err: unknown };
    try {
      outcome = { ok: norm(await limit.race(row.run(c))) };
    } catch (err) {
      if (err instanceof ReadingHung) throw err;
      outcome = { err };
    } finally {
      openingSeam.onOpen = undefined;
      if (stall) clearInterval(stall);
      limit.clear();
    }
    await new Promise((r) => setImmediate(r));
    releaseAll();
    await Promise.all(helds.map((h) => h.done));
    await lock?.catch(() => {});
    const tag = `${row.name} @${pt.after ? "after " : ""}${n}/${base.openings}${pt.mark ? " (mark)" : ""}`;
    if (pt.mark && !marked && !MARK_EXEMPT[row.name]?.includes(markPointOf(pt, base.openings))) {
      problems.push(`${tag}: the mark path was not taken at the ${markPointOf(pt, base.openings)} point (${lock ? "the key was wiped at once" : "no lock was asked"})`);
    }
    if (lock && keptCopies() !== 0) problems.push(`${tag}: a decrypted copy kept behind the lock (find ${findCacheSize(c.kit.repo)}, watch ${watchCacheSize(c.kit.repo)})`);
    let succeeded = false;
    let asLocked = false;
    if ("err" in outcome) {
      if (!isLocked(outcome.err) && !row.lockedAnswer?.(outcome.err)) problems.push(`${tag}: rejected with ${(outcome.err as Error)?.name}: ${(outcome.err as Error)?.message}`);
    } else if (JSON.stringify(outcome.ok) === JSON.stringify(want)) {
      succeeded = true;
    } else if (row.locked && JSON.stringify(outcome.ok) === JSON.stringify(lockedWant)) {
      asLocked = true;
    } else {
      problems.push(`${tag}: a different result: ${JSON.stringify(outcome.ok).slice(0, 600)}`);
    }
    if (JSON.stringify(c.kit.repo.integrityWarnings) !== warnings) problems.push(`${tag}: an integrity warning was left: ${JSON.stringify(c.kit.repo.integrityWarnings.slice(-1))}`);
    if (!(row.writes && succeeded)) {
      let diff = treeDiff(before, await tree(c.kit.lib.root)).filter((d) => !d.includes(otherFolder));
      if (asLocked) diff = diff.filter((d) => !lockedDiff.has(d));
      if (row.decisionAudited) {
        const added = (await auditEvents(c.kit, c.p)).slice(eventsBefore);
        if (added.every((e) => e.details?.op === row.decisionAudited)) diff = diff.filter((d) => !/^changed Projects\/[^/]+\/audit\/\d+\.jsonl$/.test(d));
        else problems.push(`${tag}: audit entries added: ${added.map((e) => `${e.action}/${String(e.details?.op)}`).join(", ")}`);
      }
      if (row.startedAudited) {
        const added = (await auditEvents(c.kit, c.p)).slice(eventsBefore);
        if (added.length === 1 && added[0]!.action === row.startedAudited) diff = diff.filter((d) => !/^changed Projects\/[^/]+\/audit\/\d+\.jsonl$/.test(d));
        else if (added.length) problems.push(`${tag}: audit entries added: ${added.map((e) => e.action).join(", ")}`);
      }
      if (diff.length) problems.push(`${tag}: files changed: ${diff.join(", ")}`);
    }
    // After an unlock the same reading gives the full right result; the index holds the same rows.
    await c.kit.repo.unlockProject(c.p.id, PASS);
    await row.prepare?.(c);
    const againLimit = hangLimit();
    againLimit.arm(`${row.name}: the reading after the unlock did not end`, ` (lock point ${n})`);
    lockAsked = undefined;
    try {
      const again = norm(await againLimit.race(row.run(c)));
      if (JSON.stringify(again) !== JSON.stringify(want)) problems.push(`${tag}: after the unlock, a different result: ${JSON.stringify(again).slice(0, 600)}`);
    } catch (err) {
      if (err instanceof ReadingHung) throw err;
      problems.push(`${tag}: after the unlock, rejected with ${(err as Error)?.name}: ${(err as Error)?.message}`);
    } finally {
      againLimit.clear();
    }
    await relock();
    if (JSON.stringify(indexRows()) !== JSON.stringify(rowsWant)) problems.push(`${tag}: the index's rows changed: ${JSON.stringify(indexRows()).slice(0, 400)}`);
  }
  if (problems.length) throw new Error(`${row.name}: ${problems.length} problem(s):\n${problems.join("\n")}`);
}

const reg = (i: number, sourceId: string): WatchRegisterEntry => ({
  key: `f-${i}.pdf`,
  file: `f-${i}.pdf`,
  sourceId,
  sha256: "a".repeat(64),
  size: 10,
  mtimeNs: "1763000000123456789",
  state: "in-library",
  at: "2026-11-10T09:30:00.000Z",
});

async function build(): Promise<Ctx> {
  const kit = await makeKit("ao-lock-mid-read-");
  const handle = new IndexHandle(kit.lib.root);
  await kit.reopen({ index: createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring }) });
  const p = await makeProject(kit, GOV, true, "Rich");
  const sources: SourceFile[] = [];
  // Sources with stored files (PDFs); one is identifiable (its creators pseudonymised).
  for (let i = 0; i < 3; i++) {
    const bytes = Buffer.from(PDF(i), "latin1");
    if (i === 0) bytes.write(ASSET_MARKER, bytes.length - 256, "latin1");
    const f = await scratchFile(kit, `paper-${i}.pdf`, bytes);
    sources.push(
      await addSource(kit, p, {
        title: `Paper ${i}`,
        creators: [{ family: `Hollis${i}`, given: "Maria", role: "author" }],
        issued: `202${i}`,
        identifiable: i === 0,
        files: [{ path: f, role: "original", handling: "copy" }],
      }),
    );
  }
  const pdf = sources[0]!;
  // Annotations on the first PDF.
  for (let i = 0; i < 2; i++) {
    await kit.repo.createAnnotation(p.id, pdf.source.id, { kind: "highlight", assetId: pdf.assets[0]!.id, anchors: [{ page: i + 1, rects: [{ x: 72, y: 600, w: 200, h: 12 }] }], quote: `quote ${i}`, colorName: "yellow" });
  }
  // A recording with a machine transcript.
  const audio = await scratchFile(kit, "talk.mp3", Buffer.alloc(64, 1));
  const talk0 = await addSource(kit, p, { type: "interview", title: "Talk", files: [{ path: audio, role: "original", handling: "copy" }] });
  const out = await mkdtemp(join(kit.tmp, "vtt-"));
  await writeFile(join(out, "transcript.vtt"), VTT);
  await kit.repo.addDerivedAsset(p.id, talk0.source.id, {
    fromPath: join(out, "transcript.vtt"),
    kind: "transcript",
    lang: "en",
    tool: "whisper-small",
    ext: "vtt",
    metadata: {},
    derivation: { parents: [talk0.assets[0]!.id], operation: "transcribe", provider: "faster-whisper", model: "small", ranAt: "local", params: { model: "small" }, at: "2026-11-10T09:30:00.000Z", triggeredBy: "user" },
  });
  const talk = await kit.repo.getSource(p.id, talk0.source.id);
  sources.push(talk);
  // A source waiting for review (verification), and one flagged by a withdrawal.
  await kit.repo.createSource(
    p.id,
    { projectIds: [], type: "webpage", title: mt("A page"), creators: [], identifiers: {}, caseAttributes: {}, availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [] },
    [],
    {
      provenance: { captureMethod: "manual_upload", capturedAt: kit.clock.now.toISOString(), tool: { name: "t", version: "1" }, fileHashes: {}, legal: { status: "public" }, identifiable: false },
      reviewItem: { kind: "verification", fields: {}, reasons: ["Check the date."] },
    },
  );
  // A source deleted here that stood for a Zotero item: the sealed record of deletions.
  const gone = await kit.repo.createSource(
    p.id,
    { projectIds: [], type: "book", title: mt("Gone"), creators: [], identifiers: {}, caseAttributes: {}, availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [] },
    [],
    { provenance: { captureMethod: "manual_upload", capturedAt: kit.clock.now.toISOString(), tool: { name: "t", version: "1" }, fileHashes: {}, legal: { status: "public" }, identifiable: false, externalKeys: { zoteroKey: "ABCD1234" } } },
  );
  await kit.repo.deleteSource(p.id, gone.source.id);
  // Fieldwork: a participant with details, a session, consents (one with its signed form, one detached with a reason).
  const part = await kit.repo.createParticipant(p.id, { details: { name: "Maria Hollis", phone: "555-0100" }, legalBasis: "consent" });
  await kit.repo.createSession(p.id, { date: "2026-03-14", place: "The market", participantIds: [part.id], notes: "Rainy", legalBasis: "consent" });
  const form = join(kit.tmp, "form.pdf");
  await writeFile(form, "%PDF-1.7\nconsent form\n%%EOF\n");
  const kept = await kit.repo.createConsent(p.id, { participantId: part.id, scope: "audio", date: "2026-03-14" });
  await attachConsentDocument(kit.repo, p.id, kept.id, form);
  const detached = await kit.repo.createConsent(p.id, { participantId: part.id, scope: "video", date: "2026-03-15" });
  const form2 = join(kit.tmp, "form2.pdf");
  await writeFile(form2, "%PDF-1.7\nsecond consent form\n%%EOF\n");
  await attachConsentDocument(kit.repo, p.id, detached.id, form2);
  await kit.repo.updateConsent(p.id, detached.id, { documentAssetId: null, detachReason: "Zebrafinch: at Maria Hollis's request" });
  await kit.repo.linkSourceToFieldwork(p.id, talk.source.id, { participantIds: [part.id] });
  // Protocol documents.
  const proto = [await scratchFile(kit, "approval.txt", "Approved by the board.\n"), await scratchFile(kit, "amendment.txt", "Amended.\n")];
  expect((await addProtocolDocuments(kit.repo, p.id, proto)).map((r) => r.outcome)).toEqual(["added", "added"]);
  // Sealed audit reasons: a mark set aside, a rules edit (the detach above is the third).
  const dir = join(kit.lib.root, kit.repo.getProject(p.id).folder, "attention");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${newAttentionId()}.json`), "{ damaged");
  const markId = (await kit.repo.attentionMarks(p.id))[0]!.id;
  await kit.repo.setAsideMark(p.id, markId, "Zebrafinch: checked by hand");
  const g = await kit.repo.getGovernance(p.id);
  await kit.repo.setGovernance(p.id, LOOSER, { baseSha256: g.sha256, reason: "Zebrafinch: the board allowed it" });
  // The Find queue.
  const entries: FindEntry[] = Array.from({ length: 3 }, (_, i) => ({
    id: newId(),
    projectId: p.id,
    typed: `Quillfeather ${i}, Zorblatt Grammar`,
    state: "looking-up",
    createdAt: "2026-11-10T09:30:00.000Z",
    updatedAt: "2026-11-10T09:30:00.000Z",
    attempts: 0,
  }));
  await appendFindEntriesIn(kit.repo, p.id, entries, "add");
  // R470 b: a file held for a record without a file, waiting for the researcher's decision (sealed, as every held file here).
  const wanting = await kit.repo.createSource(
    p.id,
    { projectIds: [], type: "article-journal", title: mt("Wanting a file"), creators: [], identifiers: {}, caseAttributes: {}, availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [] },
    [],
    { provenance: { captureMethod: "manual_upload", capturedAt: kit.clock.now.toISOString(), tool: { name: "t", version: "1" }, fileHashes: {}, legal: { status: "public" }, identifiable: false } },
  );
  const waiting: FindEntry = { ...entries[0]!, id: newId(), state: "fetching", sourceId: wanting.source.id };
  await appendFindEntriesIn(kit.repo, p.id, [waiting], "add");
  const heldBytes = Buffer.from(PDF(3 * 1024 * 1024), "latin1");
  heldBytes.write(HELD_MARKER, heldBytes.length - 4096, "latin1");
  const heldPdf = await scratchFile(kit, "held.pdf", heldBytes);
  const { reviewId: heldReview } = await holdMismatchedFileIn(kit.repo, p.id, {
    entry: { ...waiting, state: "needs-check", reason: { code: "file-other-doi" } },
    sourceId: wanting.source.id,
    fromPath: heldPdf,
    facts: { why: "other-doi", kind: "pdf", bytes: 1, acquired: { method: "free_copy", via: "service", service: "arxiv", address: "https://arxiv.org/pdf/2101.00001", at: kit.clock.now.toISOString(), tool: { name: "find-and-acquire", version: "0" }, access: "public" } },
  });
  // A watched folder's register.
  const watchId = newId();
  await kit.repo.recordWatchedFiles(p.id, watchId, [reg(0, sources[1]!.source.id), reg(1, sources[2]!.source.id), reg(2, newId())]);
  // Pending worker jobs in the journal.
  const key = projectDataKey(kit.repo, p.id)!;
  const job = (i: number, status: JobRecord["status"]): JobRecord => ({
    v: 1,
    id: newId(),
    projectId: p.id,
    kind: TRANSCRIBE_KIND,
    status,
    createdAt: `2026-11-10T09:3${i}:00.000Z`,
    updatedAt: `2026-11-10T09:3${i}:00.000Z`,
    about: { sourceId: talk.source.id, model: "small" },
    ...(status === "queued" ? { job: { type: "audio.transcribe" as const, input: "x", output: "y", params: { model: "small" } } } : { error: "FAILED" }),
  });
  await appendJobRecords(kit.lib.root, kit.repo.getProject(p.id).folder, key, [job(0, "queued"), job(1, "failed"), job(2, "queued")]);
  // An import batch (its record, journal, snapshots and report) from a reference manager's export.
  const agent = new MockAgent();
  agent.disableNetConnect();
  const bulk = createBulkImport({ repo: kit.repo, http: new HttpClient({ libraryRoot: kit.lib.root, dispatcher: agent, sleep: async () => {}, maxRetries: 0 }), index: handle });
  const bib = join(import.meta.dirname, "..", "..", "tests", "fixtures", "refman", "sample.bib");
  const h = await bulk.startBatch(p.id, bibtexAdapter(bib));
  await h.done;
  const batch = (await bulk.listBatches(p.id))[0]!;
  const batchRec = await findBatch(kit.repo, p.id, batch.batchId);
  expect(batchRec).toBeDefined();
  // A sealed file in the retention folder (what a destruction certificate is), read by readPlain.
  const retention = join(kit.lib.root, kit.repo.getProject(p.id).folder, "retention");
  await mkdir(retention, { recursive: true });
  await writeFile(join(retention, "probe.json.enc"), await encryptBytes(key.key, key.keyId, JSON.stringify({ probe: true })));
  // A backup, and a copy of it outside the library (for the restore row).
  const made = await backupProject(kit.repo, p.id);
  const backupCopy = join(await mkdtemp(join(kit.tmp, "backup-copy-")), basename(made.path));
  await copyFile(made.path, backupCopy);
  // Another project, not encrypted: its change is held running for the mark path.
  const other = await makeProject(kit, OPEN_GOV, false, "Other");
  // An encrypted original to relink: a copy of it in a search folder; the original is removed by the relink row.
  const relinkTarget = join(kit.lib.root, ...sources[2]!.assets[0]!.path.split("/"));
  const relinkDir = await mkdtemp(join(kit.tmp, "relink-"));
  const relinkCopy = join(relinkDir, "kept-copy.enc");
  await copyFile(relinkTarget, relinkCopy);
  const exportsDir = await mkdtemp(join(kit.tmp, "exports-"));
  const ctx: Ctx = {
    kit,
    p,
    handle,
    bulk,
    sources: kit.repo.listSourceIds(p.id).map((id) => ({ id }) as unknown as SourceFile),
    pdf,
    talk,
    paper1: sources[1]!.source.id,
    paper2: sources[2]!.source.id,
    batchId: batch.batchId,
    batchDir: "",
    watchId,
    relinkTarget,
    relinkCopy,
    relinkDir,
    exportsDir,
    auditSeq: 0,
    other,
    backupFile: basename(made.path),
    backupCopy,
    heldReview,
  };
  ctx.sources = [];
  for (const id of kit.repo.listSourceIds(p.id).sort()) ctx.sources.push(await kit.repo.getSource(p.id, id));
  const { events } = await kit.repo.readAudit(p.id, { limit: 1 });
  ctx.auditSeq = (events[0]?.seq ?? 0) + 1;
  await agent.close();
  return ctx;
}

const ids = () => c.sources.map((s) => s.source.id);
/** Two sources not identifiable (an identifiable one cannot be cited without a participant code). */
const plainIds = () => [c.paper1, c.paper2];
const fresh = async () => mkdtemp(join(c.exportsDir, "x-"));
async function treeOf(dir: string): Promise<unknown> {
  return [...(await tree(dir)).entries()].sort();
}

const ROWS: Row[] = [
  // ---- sources and their files ----
  { name: "getSource (every source)", where: "repo/repo.ts:254 → repo/sources.ts:133", run: async () => Promise.all(ids().map((id) => c.kit.repo.getSource(c.p.id, id))) },
  { name: "getSourceRecord (every source)", where: "repo/repo.ts:258 → repo/sources.ts:165", run: async () => Promise.all(ids().map((id) => c.kit.repo.getSourceRecord(c.p.id, id))) },
  { name: "getSourceRecordWithAssets (every source)", where: "repo/repo.ts:262 → repo/sources.ts:206", run: async () => Promise.all(ids().map((id) => c.kit.repo.getSourceRecordWithAssets(c.p.id, id))) },
  { name: "listAnnotations", where: "repo/repo.ts:290 → repo/annotations.ts", run: async () => c.kit.repo.listAnnotations(c.p.id, c.pdf.source.id) },
  { name: "readTranscript", where: "transcript-segments.ts:305", run: async () => readTranscript(c.kit.repo, c.p.id, c.talk.source.id, transcriptVersions(c.talk)[0]!.id) },
  { name: "readAssetText (the transcript)", where: "source-actions.ts:122 (decrypt :132)", run: async () => readAssetText(c.kit.repo, c.p.id, c.talk.source.id, transcriptVersions(c.talk)[0]!.id) },
  {
    // R492 a: as the held file's row (R487 e): a lock asked at any opening of the reading (by the wipe or the mark),
    // before the file's key is asked for, lets not one byte of its content through: counted, and the marker in its
    // later part must never come back. A lock asked after the last opening finds the key already taken: the reading
    // under way may end as unlocked here; the service's guard of every read stops it there.
    name: "openAssetContent (a whole stored PDF)",
    where: "asset-content.ts (openAssetContent → openStored)",
    run: async () => {
      const a = await openAssetContent(c.kit.repo, c.p.id, c.pdf.source.id, c.pdf.assets[0]!.id, () => true);
      const lockedFirst = lockAsked !== undefined && !lockAsked.after;
      try {
        const parts: Buffer[] = [];
        for (let at = 0; at < a.size; at += HELD_SLICE) parts.push(await a.read(at, Math.min(HELD_SLICE, a.size - at)));
        const got = Buffer.concat(parts);
        if (lockedFirst) throw new Error(`${got.length} bytes of the stored file's content came back after the lock${got.includes(ASSET_MARKER) ? ", its later part (the marker) included" : ""}`);
        return got;
      } finally {
        await a.close();
      }
    },
  },
  {
    // R470 b: a file Find and acquire holds, looked at before the researcher decides (the held-file route's reading).
    // R487 e: a lock asked at any opening of the look (by the wipe or the mark), before the file's key is asked for,
    // lets not one byte of its content through: counted, and the marker in its later part must never come back. A lock
    // asked after the last opening finds the file's key already taken: the reading under way may end as unlocked here;
    // the route's guard of every read stops it there (held-file-document.test.ts, "a lock in the middle of a read").
    name: "openHeldFileContent (a whole held PDF, looked at)",
    where: "asset-content.ts (openHeldFileContent → openStored)",
    run: async () => {
      const a = await openHeldFileContent(c.kit.repo, c.p.id, c.heldReview);
      const lockedFirst = lockAsked !== undefined && !lockAsked.after;
      try {
        const parts: Buffer[] = [];
        for (let at = 0; at < a.size; at += HELD_SLICE) parts.push(await a.read(at, Math.min(HELD_SLICE, a.size - at)));
        const got = Buffer.concat(parts);
        if (lockedFirst) throw new Error(`${got.length} bytes of the held file's content came back after the lock${got.includes(HELD_MARKER) ? ", its later part (the marker) included" : ""}`);
        return got;
      } finally {
        await a.close();
      }
    },
  },
  // ---- fieldwork, review, queues, registers, journals ----
  { name: "getFieldwork", where: "repo/repo.ts:475 → repo/fieldwork.ts:159", run: async () => c.kit.repo.getFieldwork(c.p.id) },
  { name: "projectPseudonymMap", where: "repo/repo.ts:1562 → repo/pseudonyms.ts:22", run: async () => projectPseudonymMap(c.kit.repo, c.p.id) },
  { name: "projectReviewEntries", where: "repo/repo.ts:1113 → repo/review.ts:438", run: async () => projectReviewEntries(c.kit.repo, c.p.id) },
  { name: "bulk.listProjectReview", where: "import/bulk/review.ts (listProjectReview)", run: async () => c.bulk.listProjectReview(c.p.id) },
  { name: "readFindQueueIn", where: "repo/repo.ts:1321 → find/queue-store.ts:331", run: async () => readFindQueueIn(c.kit.repo, c.p.id) },
  { name: "readFindQueueDetailedIn", where: "repo/repo.ts:1326 → find/queue-store.ts", run: async () => readFindQueueDetailedIn(c.kit.repo, c.p.id) },
  { name: "heldWaitingCountIn", where: "repo/repo.ts:1344 → repo/review.ts:560", run: async () => heldWaitingCountIn(c.kit.repo, c.p.id) },
  { name: "watchRegister", where: "repo/repo.ts:423 → repo/watch-register.ts:131", run: async () => c.kit.repo.watchRegister(c.p.id, c.watchId) },
  { name: "watchOrigins", where: "repo/repo.ts:431 → repo/watch-register.ts", run: async () => c.kit.repo.watchOrigins(c.p.id, c.sources[1]!.source.id) },
  {
    name: "readJobJournal (key taken before the read, as its callers do)",
    where: "job-journal.ts:172 (open :157)",
    run: async () => readJobJournal(c.kit.lib.root, c.kit.repo.getProject(c.p.id).folder, c.p.id, projectDataKey(c.kit.repo, c.p.id)),
  },
  {
    name: "refreshJobRows (resumePending's and the index's read of the journal)",
    where: "job-journal.ts:349; worker-client.ts:321; index/sink.ts:66",
    run: async () => {
      const writes: unknown[] = [];
      const db = () => ({ prepare: (sql: string) => ({ run: (...a: unknown[]) => writes.push([sql, a]), all: () => [], get: () => undefined }), transaction: (fn: () => void) => fn }) as never;
      const j = await refreshJobRows(db, c.kit.lib.root, c.kit.repo.getProject(c.p.id).folder, c.p.id, projectDataKey(c.kit.repo, c.p.id));
      return { records: j.records, writes: writes.length };
    },
  },
  { name: "transcriptionRecords", where: "transcription-jobs.ts:112", run: async () => transcriptionRecords(c.kit.repo, c.p.id) },
  // ---- import batches ----
  { name: "bulk.listBatches", where: "import/bulk/batch.ts:221 (readProjectText :206)", run: async () => c.bulk.listBatches(c.p.id) },
  { name: "bulk.listReview (the batch)", where: "import/bulk/review.ts", run: async () => c.bulk.listReview(c.p.id, c.batchId) },
  { name: "bulk.batchReport", where: "import/bulk/report.ts", run: async () => c.bulk.batchReport(c.p.id, c.batchId) },
  {
    name: "findBatch and readJournal",
    where: "import/bulk/batch.ts:239, :273 (open :282)",
    run: async () => {
      const rec = await findBatch(c.kit.repo, c.p.id, c.batchId);
      return { rec, journal: await readJournal(c.kit.repo, c.p.id, (rec as { dir?: string } | undefined)?.dir ?? "") };
    },
  },
  // ---- protocol and consent documents, attention, warnings ----
  { name: "listProtocolDocuments", where: "protocol-docs.ts:139 (readManifest :68)", run: async () => listProtocolDocuments(c.kit.repo, c.p.id) },
  {
    name: "deletedHere and deletedRecordsTrouble",
    where: "repo/repo.ts:1140, :1151 → repo/tombstones.ts:62",
    run: async () => ({ here: (await deletedHere(c.kit.repo, c.p.id))?.("ABCD1234") ?? "unreadable", other: (await deletedHere(c.kit.repo, c.p.id))?.("ZZZZ0000") ?? "unreadable", trouble: await deletedRecordsTrouble(c.kit.repo, c.p.id) }),
  },
  { name: "listCollectionsAndTags", where: "repo/repo.ts:480", run: async () => c.kit.repo.listCollectionsAndTags(c.p.id) },
  // ---- the audit log and its sealed reasons ----
  {
    name: "readAudit (sealed reasons shown)",
    where: "repo/repo.ts:349 (withProjectReasons :1626) → repo/audit-reasons.ts:108",
    run: async () => (await c.kit.repo.readAudit(c.p.id, { limit: 1000, beforeSeq: c.auditSeq })).events,
  },
  // ---- retention ----
  {
    name: "readPlain (a sealed retention file: certificates, destruction records)",
    where: "destruction-record.ts:145 (decrypt :157); retention.ts:457, :465, :558, :972; restore-record.ts:71",
    run: async () => readPlain(c.kit.repo, c.p.id, `${c.kit.repo.getProject(c.p.id).folder}/retention/probe.json.enc`),
  },
  // ---- exports and backups ----
  { name: "buildExport (BibTeX)", where: "export/refman-export.ts:301", run: async () => buildExport(c.kit.repo, c.p.id, ids(), "bibtex") },
  { name: "exportRefman (RIS, audited)", where: "export/refman-export.ts:356", writes: true, run: async () => exportRefman(c.kit.repo, c.p.id, ids(), "ris") },
  { name: "exportBibliography", where: "export/bibliography.ts:226", writes: true, run: async () => {
    const { path: _written, ...r } = await exportBibliography(c.kit.repo, c.p.id, { sourceIds: plainIds() }, "apa", "text");
    return r; // the file written gets a new name each time
  } },
  { name: "citeSources", where: "export/bibliography.ts:159", writes: true, run: async () => citeSources(c.kit.repo, c.p.id, [{ sourceId: c.sources[1]!.source.id }], "apa", "text") },
  {
    name: "exportProjectOpenFormats",
    where: "export/project-export.ts:248 (decryptStream :377, :412)",
    writes: true,
    startedAudited: "export.project-started",
    run: async () => {
      const d = await fresh();
      const r = await exportProjectOpenFormats(c.kit.repo, c.p.id, d);
      void r;
      return treeOf(d);
    },
  },
  { name: "backupProject (a backup made)", where: "export/backup.ts:1038", writes: true, decisionAudited: "backup.create", run: async () => ((await backupProject(c.kit.repo, c.p.id, { prune: false })) ? "made" : "none") },
  // ---- integrity, relinking, the index ----
  { name: "checkIntegrity (quick)", where: "reconnect.ts:469 (expectedFiles :428)", locked: true, run: async () => checkIntegrity(c.kit.lib, 0.05, { keyRing: c.kit.ring }) },
  { name: "checkIntegrity (full)", where: "reconnect.ts:469 (hashStream :512)", locked: true, run: async () => checkIntegrity(c.kit.lib, "full", { keyRing: c.kit.ring }) },
  {
    name: "rebuildIndex",
    where: "index/rebuild.ts:83 (populate :274)",
    locked: true,
    run: async () => {
      const r = await rebuildIndex(c.handle, c.kit.ring, c.kit.lib);
      return { result: r, rows: indexRows() };
    },
  },
  {
    name: "indexUnlockedProject",
    where: "index/sink.ts:18",
    locked: true,
    run: async () => {
      const r = await indexUnlockedProject(c.handle.db, c.kit.lib.root, c.kit.ring, c.p.id, async () => {});
      return { result: r, rows: indexRows() };
    },
  },
  {
    name: "relinkMissing (an encrypted original)",
    where: "reconnect.ts:823 (hashOf :857, verify :961)",
    locked: true,
    writes: true,
    prepare: async (x) => {
      await rm(x.relinkTarget, { force: true });
    },
    run: async () => {
      const r = await relinkMissing(c.kit.lib, c.relinkDir, c.kit.repo, { keyRing: c.kit.ring });
      return r;
    },
  },
  // ---- reading sealed backups (R435 e) ----
  {
    name: "listBackups (the manifest rebuilt)",
    where: "export/backup.ts:554 (loadManifest :279 → rebuildManifest :483 → readEntry :507 → openSealedZip)",
    locked: true,
    lockedWrites: true,
    writes: true,
    prepare: async (x) => {
      await rm(join(x.kit.lib.root, "Backups", BACKUPS_MANIFEST), { force: true });
    },
    run: async () => listBackups(c.kit.repo, c.p.id),
  },
  {
    name: "backupFilesNow (a backup the manifest does not know)",
    where: "export/backup.ts:1396 (readEntry :1406 → openSealedZip)",
    locked: true,
    prepare: async (x) => {
      await writeFile(join(x.kit.lib.root, "Backups", BACKUPS_MANIFEST), `${JSON.stringify({ formatVersion: 1, backups: [] }, null, 2)}\n`, { mode: 0o600 });
    },
    run: async () => backupFilesNow(c.kit.repo, [c.backupFile]),
  },
  {
    name: "restoreBackup (a sealed backup, from outside the library)",
    where: "export/backup.ts:1720 (projectIdIn → openBackup; restoreOpened → openSealedZip; restoreRequestOf → openBackup)",
    writes: true,
    decisionAudited: "project.restore",
    lockedAnswer: (e) => e instanceof RestoreError && /unlock its project, or give the project's passphrase/u.test(e.message),
    run: async () => {
      await restoreBackup(c.kit.repo, c.backupCopy, { locationEnv: { homeDir: c.kit.tmp, platform: "linux", mounts: [{ path: "/", removable: false, network: false }] } });
      return "restored";
    },
  },
];

beforeAll(async () => {
  c = await build();
}, ROW_MS);

afterAll(async () => {
  openingSeam.onOpen = undefined;
  // The relinked original back in place (for nothing else here; the folder goes).
  await copyFile(c.relinkCopy, c.relinkTarget).catch(() => {});
  c.handle.close();
  await c.kit.close();
});

describe("R404: a lock at the Nth opening of every reading of an encrypted project", () => {
  it("the seam counts openings and the lock lands at the one asked for", async () => {
    const row = ROWS[0]!;
    const base = await cold(row);
    expect(base.openings).toBeGreaterThan(1);
    const at1 = await cold(row, 1);
    await at1.lock;
    expect("err" in at1.outcome && isLocked(at1.outcome.err)).toBe(true);
    expect(c.kit.repo.isUnlocked(c.p.id)).toBe(false);
    await c.kit.repo.unlockProject(c.p.id, PASS);
  }, ROW_MS);

  for (const row of ROWS) {
    it(`${row.name} — ${row.where}`, async () => {
      await exercise(row);
    }, ROW_MS);
  }
});
