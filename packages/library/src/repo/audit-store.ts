/**
 * Per-project hash-chained audit log (`<Project>/audit/NNNN.jsonl`, one sealed
 * event per line, a new segment every 10,000 events) plus the external anchor
 * (R12): the latest head {seq, hash} of every project, kept in
 * `<appConfigDir>/audit-anchors.json`, outside the library folder, so that a
 * rewrite or truncation of the log inside the library is noticed on open.
 *
 * The anchors file is one file for every library and project of this computer and is saved whole. Its
 * writers (each open library, a move, the command line in a process of its own) take turns within a
 * process and compare the file with what they read just before they save (FR-056, see `AnchorStore`).
 */
import * as fsp from "node:fs/promises";
import { dirname, join } from "node:path";
import { sealEvent, verifyChain, type AuditEvent, type AuditVerifyResult } from "@ao/core";
import { readMaybeWithRetry, renameWithRetry, writeFileAtomic, writeSmallFileAtomic } from "../fs/atomic.js";
import { SimulatedCrash, seams } from "./seams.js";
import { AuditLogUncertainError, TornFileError } from "./errors.js";
import { appendDurable, assertContained, incompleteTail, makeInside, stripUndefined, undoAppend, type AppendUndo } from "./io.js";
import type { IncompleteRollback } from "@ao/shared";
import type { UndoCause } from "./txn.js";

export const AUDIT_SEGMENT_SIZE = 10_000;
/** The name of a log file; any other file beside the logs is not one. */
export const SEGMENT = /^(\d{4,})\.jsonl$/;

export type Head = { seq: number; hash: string };
export type AuditInput = Omit<AuditEvent, "hash" | "prevHash" | "seq">;

export interface IntegrityWarning {
  /** A project id, or "*" for library-level problems (e.g. an unreadable anchors file). */
  projectId: string;
  kind:
    | "chain-broken"
    /** The sealed list of protocol document names cannot be read (R119); the documents are kept. */
    | "protocol-manifest-unreadable"
    | "head-mismatch"
    | "truncated"
    | "empty"
    | "anchor-missing"
    | "anchors-unreadable"
    | "rolled-back-incomplete-write"
    | "invalid-txn-marker"
    | "incomplete-write-pending"
    | "txn-recovery-skipped-audit-unverifiable"
    /** An incomplete last line (cut off by a crash) was removed from an audit segment or change log (R28). */
    | "trimmed-incomplete-audit-line"
    /** Such a line was found but left in place: read-only library, or an unresolved interrupted change. */
    | "incomplete-audit-line-pending"
    /** An audit event could not be appended while opening; the project refuses writes until reopened. */
    | "audit-append-failed-at-open"
    /** Actions whose audit entry (or file permissions) could not be written at the time were recorded on this open (Task 50). */
    | "audit-recorded-late"
    /** A refusal with no project to hold it could not be recorded in the library's audit log (Task 50). */
    | "refusal-unrecorded"
    /** The project's record of sources deleted here could not be read; set aside (R74 I2). */
    | "deleted-records-unreadable"
    /** A source's annotations file is missing or damaged; the source is read without annotations (R77). */
    | "annotations-unreadable"
    /** A source's annotations file does not match its recorded hash; read as it is (R77). */
    | "annotations-hash-mismatch"
    /** A source a pending marker names was read: its change did not finish and could not be undone yet (R473 I1). */
    | "source-change-unfinished"
    /** The same, in a library opened without changes: it can be put back only when opened for changes (R473 I1). */
    | "source-change-unfinished-read-only"
    /** Files destroyed under the retention rule could not be overwritten yet; retried on each open (R94). */
    | "destroy-incomplete"
    /** R509: the researcher closed an interrupted change whose undo could never complete; what it removed is lost. */
    | "interrupted-change-closed"
    /**
     * R530: an interrupted change was resolved while the project's audit log does not match this computer's record of
     * it (R131 d): the next opening records that first, and the project refuses changes until then.
     */
    | "interrupted-change-resolved-reopen"
    /** FR-729: the record of recovery's warnings kept until dismissed could not be read; set aside when writable. */
    | "recovery-warnings-set-aside"
    /** A staged recovery-code key file that is not the committed one was removed, not activated (R148). */
    | "recovery-staging-discarded"
    /** A staged recovery-code key file was left in place, not activated: the audit log does not verify (R148). */
    | "recovery-staging-unverifiable"
    /**
     * FR-803 (R796): a folder of `Projects/` holds a project whose record file (project.json) is damaged: not opened, and
     * nothing in it is changed. Library-wide ("*": its id cannot be read); `file` is its folder.
     */
    | "project-record-damaged"
    /**
     * R798 3: a folder of `Projects/` holds a project whose record file (project.json) exists and cannot be opened (a
     * permission refused, a disk error): as `project-record-damaged`, said in words of its own.
     */
    | "project-record-unreadable";
  detail: string;
  /**
   * Library-relative file (the two incomplete-line kinds, the annotation kinds), source folder (source-change-unfinished)
   * or project folder (project-record-damaged, project-record-unreadable: the researcher's own name, never logged).
   */
  file?: string;
  /** Size of the incomplete line in bytes, for the two incomplete-line kinds. */
  bytes?: number;
  /** An incomplete roll-back (`rolled-back-incomplete-write`): what kept each path from being undone (R519). */
  causes?: UndoCause[];
  /**
   * FR-736: an undo that is not complete (`rolled-back-incomplete-write`, or `incomplete-write-pending` for a recorded
   * choice to roll back): its state, which chooses the words the researcher is told. Absent: the undo was complete.
   * R527: on `interrupted-change-closed`, "unconfirmed" where something stood at every place whose file could not be
   * put back (its sentence then never says the file is lost).
   */
  rollback?: IncompleteRollback;
  /** FR-729: kept with the library until the researcher dismisses it (`dismissRecoveryWarning`); its id there. */
  keptId?: string;
}

/** Segment file names in `dir`, oldest first (empty when the folder is missing). */
export async function auditSegments(dir: string): Promise<string[]> {
  let names: string[];
  try {
    names = (await fsp.readdir(dir)).filter((n) => SEGMENT.test(n));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  return names.sort((a, b) => Number(SEGMENT.exec(a)![1]) - Number(SEGMENT.exec(b)![1]));
}

export class AuditStore {
  /** FR-989: the writing of a line failed and it could not be taken back: it can be in the file, and `head` not be the log's end. */
  private unsure = false;

  constructor(
    public dir: string,
    public head: Head | null,
    private readonly segmentSize: number = AUDIT_SEGMENT_SIZE,
  ) {}

  /**
   * Reads every segment in order. Unparseable lines become `null` (which verifyChain rejects).
   * An incomplete last line of the last segment (no newline: cut off by a crash) is not an event
   * and is left out (R28); openRepo reports it and, when it may, trims it.
   */
  static async read(dir: string, readSegment?: (path: string) => Promise<Buffer>): Promise<Array<AuditEvent | null>> {
    const names = await auditSegments(dir);
    const out: Array<AuditEvent | null> = [];
    for (const [i, n] of names.entries()) {
      const path = join(dir, n);
      const text = readSegment ? (await readSegment(path)).toString("utf8") : await fsp.readFile(path, "utf8");
      const lines = text.split("\n");
      // After a final newline the last piece is ""; anything else there is an incomplete line.
      if (i === names.length - 1) lines.pop();
      for (const line of lines) {
        if (line.trim() === "") continue;
        try {
          out.push(JSON.parse(line) as AuditEvent);
        } catch {
          out.push(null);
        }
      }
    }
    return out;
  }

  /**
   * A cheap pass over a long log for a few kinds of event (R147): like `read`, but only the lines
   * that contain one of `needles` are parsed (one that cannot be parsed is left out). `last` is the
   * last complete line of the log, parsed (null: none, or it cannot be parsed): what the log ends
   * at, to compare with a head the caller holds.
   */
  static async readMatching(dir: string, needles: readonly string[]): Promise<{ events: AuditEvent[]; last: AuditEvent | null }> {
    const names = await auditSegments(dir);
    const events: AuditEvent[] = [];
    let lastLine: string | undefined;
    for (const [i, n] of names.entries()) {
      const lines = (await fsp.readFile(join(dir, n), "utf8")).split("\n");
      if (i === names.length - 1) lines.pop();
      for (const line of lines) {
        if (line.trim() === "") continue;
        lastLine = line;
        if (!needles.some((s) => line.includes(s))) continue;
        try {
          events.push(JSON.parse(line) as AuditEvent);
        } catch {
          // not an event: the full read (and the chain check) reports it
        }
      }
    }
    let last: AuditEvent | null = null;
    if (lastLine !== undefined) {
      try {
        last = JSON.parse(lastLine) as AuditEvent;
      } catch {
        last = null;
      }
    }
    return { events, last };
  }

  /** Opens the log: returns the store (appending after the last readable event) and the chain check. */
  static async load(
    dir: string,
    segmentSize = AUDIT_SEGMENT_SIZE,
  ): Promise<{ store: AuditStore; events: Array<AuditEvent | null>; verify: AuditVerifyResult }> {
    const events = await AuditStore.read(dir);
    const verify = verifyChain(events as AuditEvent[]);
    let head: Head | null = null;
    for (let i = events.length - 1; i >= 0 && head === null; i--) {
      const e = events[i];
      if (e && typeof e.seq === "number" && typeof e.hash === "string") head = { seq: e.seq, hash: e.hash };
    }
    return { store: new AuditStore(dir, head, segmentSize), events, verify };
  }

  segmentName(seq: number): string {
    return `${String(Math.ceil(seq / this.segmentSize)).padStart(4, "0")}.jsonl`;
  }

  /**
   * FR-989: after an append that failed and may have left its line, reads the log's end again from the files; nothing
   * otherwise. Before every use of `head` that a further entry depends on. A log that does not verify, or that no longer
   * holds the entry `head` names, throws, here and at the next call: the end is never guessed.
   */
  async settle(): Promise<void> {
    if (!this.unsure) return;
    const { store, events, verify } = await AuditStore.load(this.dir, this.segmentSize);
    const none = events.length === 0 && this.head === null;
    if (!none && checkAnchor(events, verify, this.head ?? undefined)) throw new AuditLogUncertainError();
    this.head = store.head;
    this.unsure = false;
  }

  /** The event `append(input)` would write next (its seq and hash), without writing anything (R362 b). */
  async peek(input: AuditInput): Promise<AuditEvent> {
    await this.settle();
    return sealEvent(stripUndefined(input), this.head);
  }

  /** Seals and durably appends one event. Returns an undo that removes it again. */
  async append(
    input: AuditInput,
    /** Awaited directly before the line is written; a throw writes nothing (a marker's step, the lock: FR-1151). */
    onPlan?: (u: AppendUndo) => Promise<void>,
    /** FR-1151: see `appendDurable`. */
    mayUndo?: () => Promise<boolean>,
  ): Promise<{ event: AuditEvent; undo: () => Promise<void> }> {
    await this.settle();
    const event = sealEvent(stripUndefined(input), this.head);
    if (seams.failAuditAppendFor !== undefined && seams.failAuditAppendFor === input.projectId) {
      throw new Error("simulated audit append failure");
    }
    // The audit folder and segment must really be inside the project folder: an event must never
    // be written through a symbolic link, whether or not a transaction is running.
    const path = join(this.dir, this.segmentName(event.seq));
    await assertContained(dirname(this.dir), path);
    // A line cut off after the last entry of a full segment refuses the next entry too (FR-1113): the entry would start a
    // new segment, and the cut-off line, no longer in the last one, would never be trimmed and would break the chain.
    if (event.seq > 1 && (event.seq - 1) % this.segmentSize === 0) {
      const full = join(this.dir, this.segmentName(event.seq - 1));
      if (await incompleteTail(full)) throw new TornFileError(full);
    }
    await makeInside(dirname(this.dir), this.dir);
    const prevHead = this.head;
    if (seams.crashAt === "torn-audit") {
      // Test seam: the process dies halfway through writing this event's line.
      seams.crashAt = undefined;
      const line = JSON.stringify(event);
      await appendDurable(path, line.slice(0, line.length >> 1), undefined, onPlan);
      throw new SimulatedCrash("simulated crash while writing an audit line");
    }
    const u = await appendDurable(path, `${JSON.stringify(event)}\n`, undefined, onPlan, mayUndo, () => {
      this.unsure = true;
    });
    this.head = { seq: event.seq, hash: event.hash };
    return {
      event,
      undo: async () => {
        await undoAppend(u);
        this.head = prevHead;
      },
    };
  }
}

export type AnchorProblemKind = "chain-broken" | "head-mismatch" | "truncated" | "empty" | "anchor-missing";

/**
 * Compares a project's log with its recorded anchor. `null` means consistent (or nothing to compare).
 *
 * R82: a log with no events is never valid (every project's log starts with its creation). With no
 * anchor for the project on this computer, a log holding any event written by this device
 * (`deviceId`) is 'anchor-missing': this computer anchored it before, so the anchor was removed or
 * lost and a truncation could hide behind it. A log this device never wrote to has nothing to be
 * compared with here (unverified, not a problem).
 *
 * Known limit: rolling the anchors file back to an older head together with a matching truncation
 * of the log is not detectable (no anchor history is kept).
 */
export function checkAnchor(
  events: Array<AuditEvent | null>,
  verify: AuditVerifyResult,
  anchor: Head | undefined,
  deviceId?: string,
): { kind: AnchorProblemKind; detail: string } | null {
  if (!verify.ok) {
    return { kind: "chain-broken", detail: `audit chain breaks at event ${verify.brokenAt + 1} (${verify.reason}); the audit log changed outside the app` };
  }
  if (events.length === 0) return { kind: "empty", detail: "the audit log is empty; the audit log changed outside the app" };
  if (!anchor) {
    if (deviceId !== undefined && events.some((e) => e?.device === deviceId)) {
      return { kind: "anchor-missing", detail: "this computer wrote to the audit log but its record of the log's head is missing; the audit log may have changed outside the app" };
    }
    return null;
  }
  const seq = verify.head?.seq ?? 0;
  if (seq < anchor.seq) {
    return { kind: "truncated", detail: `audit log ends at event ${seq} but event ${anchor.seq} was recorded; the audit log changed outside the app` };
  }
  // The chain verified, so events[i] has seq i + 1. Later events may come from another device.
  if (events[anchor.seq - 1]?.hash !== anchor.hash) {
    return { kind: "head-mismatch", detail: `audit event ${anchor.seq} differs from the recorded head; the audit log changed outside the app` };
  }
  return null;
}

/**
 * FR-1112: in the old copy of a moved library, a log that ends before this computer's record is no finding while it is
 * exactly the log the move verified (`Library.logAsMoved`): the record went on with the new place. Every other finding stays.
 */
export async function unlessAsMoved<P extends { kind: AnchorProblemKind }>(library: { logAsMoved?: (dir: string) => Promise<boolean> }, dir: string, problem: P | null): Promise<P | null> {
  if (problem?.kind !== "truncated" && problem?.kind !== "empty") return problem;
  return (await library.logAsMoved?.(dir)) === true ? null : problem;
}

interface AnchorsJson {
  formatVersion: 1;
  anchors: Record<string, Head & { at: string; pictureComments?: Head }>;
}

/** Only a local Governance commit can pin its event or clear the previous approval. */
export type PictureCommentUpdate = "enable" | "clear" | { head: Head; pin: Head };

const matches = (expected: Head, value?: Head) => value?.seq === expected.seq && value.hash === expected.hash;

function validPin(pin: Head, head: Head): boolean {
  return !!pin && typeof pin === "object" && Object.keys(pin).length === 2 &&
    Number.isSafeInteger(pin.seq) && pin.seq > 0 && pin.seq <= head.seq &&
    typeof pin.hash === "string" && /^[0-9a-f]{64}$/.test(pin.hash) &&
    (pin.seq !== head.seq || pin.hash === head.hash);
}

/** The anchors file exists but cannot be parsed or has the wrong shape. */
export class AnchorsUnreadableError extends Error {
  override name = "AnchorsUnreadableError";
}

type Anchors = AnchorsJson["anchors"];

function validAnchors(v: unknown): v is AnchorsJson {
  if (!v || typeof v !== "object") return false;
  const a = (v as Partial<AnchorsJson>).anchors;
  if (!a || typeof a !== "object" || Array.isArray(a)) return false;
  return Object.values(a).every(
    (h) => !!h && typeof h === "object" && Number.isSafeInteger((h as Head).seq) && typeof (h as Head).hash === "string",
  );
}

/**
 * One change of an anchors file at a time within this process (FR-056), per file and not per store: every open
 * library has a store of its own and a move makes another, all on the same file. A turn that failed does not hold
 * up the next one.
 */
const turns = new Map<string, Promise<unknown>>();
function inTurn<T>(path: string, work: () => Promise<T>): Promise<T> {
  const run = (turns.get(path) ?? Promise.resolve()).then(work, work);
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  turns.set(path, settled);
  void settled.then(() => {
    if (turns.get(path) === settled) turns.delete(path);
  });
  return run;
}

/** Tries of one change before it is saved over a file that keeps changing under it (FR-056). */
const UPDATE_TRIES = 5;

/**
 * `<appConfigDir>/audit-anchors.json`, keyed by `libraryId/projectId`.
 *
 * The file is saved whole, so a writer that saved what it had read earlier would put back every other record as it
 * was then and lose what another writer saved in between (FR-056). `set` and `carryOver` therefore run one at a time
 * within this process (`inTurn`), and each compares the file's bytes with the bytes it read just before it saves; on
 * a difference (the command line writes this file too, in a process of its own) the change is made again on the
 * file as it is then, at most UPDATE_TRIES times, after which it is saved all the same. No lock is held between
 * processes, so a window stays open from the last comparison to the rename (wider where the save is not
 * synchronous). Readers take no turn: each save is an atomic rename, so a read sees a whole file.
 */
export class AnchorStore {
  constructor(readonly path: string) {}

  static forConfigDir(appConfigDir: string): AnchorStore {
    return new AnchorStore(join(appConfigDir, "audit-anchors.json"));
  }

  /** Throws AnchorsUnreadableError when the file exists but is unparseable or the wrong shape. */
  async readAll(): Promise<Anchors> {
    return (await this.read()).anchors;
  }

  /** The records and the bytes they were read from (null: no file), for a writer's comparison before its save. */
  private async read(): Promise<{ anchors: Anchors; raw: Buffer | null }> {
    // A file briefly held by another program is waited for, as a held rename is (FR-732 2).
    const raw = await readMaybeWithRetry(this.path);
    if (!raw) return { anchors: {}, raw };
    let j: unknown;
    try {
      j = JSON.parse(raw.toString("utf8"));
    } catch {
      throw new AnchorsUnreadableError("audit-anchors.json is not valid JSON");
    }
    if (!validAnchors(j)) throw new AnchorsUnreadableError("audit-anchors.json has an unexpected shape");
    // A damaged optional pin gives no approval. The ordinary heads still protect every project.
    for (const head of Object.values(j.anchors)) {
      if (head.pictureComments !== undefined && !validPin(head.pictureComments, head)) delete head.pictureComments;
    }
    return { anchors: j.anchors, raw };
  }

  /**
   * Whether the file is no longer what a writer read (other bytes, gone, or there now). A comparison that cannot
   * read the file says no: the save goes on as it would have without the comparison.
   */
  private async changedSince(raw: Buffer | null): Promise<boolean> {
    let now: Buffer | null;
    try {
      now = await readMaybeWithRetry(this.path);
    } catch {
      return false;
    }
    return raw === null || now === null ? raw !== now : !raw.equals(now);
  }

  /** Moves an unreadable anchors file aside (never deleted: it is evidence). Returns the new path. */
  async moveAside(stamp: string): Promise<string> {
    const to = `${this.path}.corrupt-${stamp.replace(/[:.]/g, "-")}`;
    await renameWithRetry(this.path, to);
    return to;
  }

  /**
   * Records a head. Refuses (throws) rather than overwrite an unreadable file, also one that became unreadable
   * between this writer's read and its save. In this file's turn; the record is worked out again from the file as
   * it is at each try (FR-056), so the pin is judged against the record that is saved over.
   */
  set(key: string, head: Head, at: string, update?: PictureCommentUpdate): Promise<void> {
    return inTurn(this.path, async () => {
      for (let tries = 1; ; tries++) {
        const { anchors, raw } = await this.read();
        // Re-anchoring on open may advance the head. Never promote a log entry to an approval here.
        const current = { seq: head.seq, hash: head.hash };
        const previous = anchors[key];
        let pin = previous?.pictureComments;
        if (update === "enable") pin = current;
        else if (update === "clear") pin = undefined;
        else if (update) {
          // A carry can advance only the same head and pin checked by the verifier earlier in this turn.
          pin = matches(update.head, previous) && matches(update.pin, pin) ? current : undefined;
        }
        anchors[key] = { ...current, at, ...(pin && validPin(pin, current) ? { pictureComments: pin } : {}) };
        if (await this.save(anchors, raw, tries)) return;
      }
    });
  }

  /** Fails when the file cannot be read. A damaged one does not fail: the next opening deals with it. */
  async checkReadable(): Promise<void> {
    await this.readable();
  }

  /**
   * FR-1111: a split gives the library that stays a new id. The records of `ids` (projects, or "*" for the library's own
   * log) under the library `from` are written, whole and unchanged, under the library `to` as well; those of `from` stay.
   * A damaged file has nothing to carry: the next opening records the missing record (R82). One that cannot be read or
   * written throws.
   */
  carryOver(from: string, to: string, ids: readonly string[]): Promise<void> {
    // In this file's turn, and from the file as it is at each try (FR-056): a file found damaged or without the
    // records at a later try has nothing to carry either.
    return inTurn(this.path, async () => {
      for (let tries = 1; ; tries++) {
        const read = await this.readable();
        if (!read) return;
        const { anchors, raw } = read;
        const kept = ids.filter((id) => anchors[`${from}/${id}`]);
        if (kept.length === 0) return;
        for (const id of kept) anchors[`${to}/${id}`] = anchors[`${from}/${id}`]!;
        if (await this.save(anchors, raw, tries)) return;
      }
    });
  }

  /** The records and their bytes; undefined when the file is damaged. Any other failure to read it throws. */
  private async readable(): Promise<{ anchors: Anchors; raw: Buffer | null } | undefined> {
    try {
      return await this.read();
    } catch (err) {
      if (err instanceof AnchorsUnreadableError) return undefined;
      throw err;
    }
  }

  /**
   * Saves the whole file unless it is no longer the one read as `raw`: then nothing is written and the answer is
   * false, for the caller to make its change again. The last try saves without comparing. The folder is made before
   * the comparison, so that nothing of ours is awaited between the comparison and the save.
   */
  private async save(anchors: Anchors, raw: Buffer | null, tries: number): Promise<boolean> {
    await fsp.mkdir(join(this.path, ".."), { recursive: true });
    if (tries < UPDATE_TRIES && (await this.changedSince(raw))) return false;
    const body: AnchorsJson = { formatVersion: 1, anchors };
    await writeSmallFileAtomic(this.path, JSON.stringify(body, null, 2), { mode: 0o600 });
    return true;
  }
}
