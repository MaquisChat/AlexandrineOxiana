/**
 * Project backups (spec 9, R90 b, R92).
 *
 * `backupProject` zips the whole project folder (everything but temp files `*.tmp-<hex>` and any
 * `.tmp` folder; symbolic links are skipped, never followed) with yazl (Zip64 when needed, so
 * projects over 4 GB and 65,535 files back up) to `<Library>/Backups/<project> - backup - modified
 * <YYYY-MM-DD HHmm>.zip`, written to a temp name and renamed into place (0600, fsync). The zip
 * begins with `backup.json` (project id and name, time, audit head, the ids of the assets whose
 * files it holds). For an encrypted project the ENTIRE zip is sealed with the project key in the
 * encrypted file format (`.zip.enc`): the zip is streamed through the encryption, so no plaintext
 * zip (and no file name) ever reaches the disk.
 *
 * Consistency without holding the library's write queue for the whole zip (R92): the file list
 * with sizes, modification times and inodes, the audit head and the asset ids are taken inside the
 * write queue; the zip is written afterwards, while other changes go on. Append-only logs
 * (`*.jsonl`: audit, change log, review, journals) are copied up to their snapshot size, which is
 * exactly the state of the audit head taken (a rollback never cuts below it). Any other file that
 * changed meanwhile (size, time, inode, gone) makes the backup start again once; if it changes
 * again, the backup is kept with a warning (`warnings`). A backup that fails is recorded in
 * `Backups/backups-state.json` (`failures`, beside each backup's owning project id: a damaged
 * manifest loses neither), which the project shows as the persisted warning `backup-failed` until
 * a backup succeeds. Leftover temp files of interrupted backups are overwritten and removed.
 *
 * Governed (R125): before anything is written, the policy engine decides (`action: 'backup'`): every
 * kind of storage the Backups folder may be on (its path and real path, classified as for a library
 * move; an uncertain kind counts as every plausible one) must be in the project's
 * `residency.allowed`, and `encryption.atRest: required` gives an `encrypt` condition that an
 * unencrypted project cannot honour (refused). A refusal is audited (decision deny, the engine's
 * reason) and thrown as PolicyDeniedError; nothing is created. The allow decision is audited as the
 * event `backup` (with its conditions and a `backupId`). The COMMIT POINT is the audit event
 * `backup.create` (same `backupId`; file name, sha256, size, file count; no path): it is appended
 * once the zip is complete and fsynced under its temp name, and only then is the file renamed to
 * its backup name and listed in the manifest. The steps are recorded beforehand in
 * `backups-state.json` (`pending`), so an interruption is settled the next time the library opens
 * or a backup operation runs, by what the audit log says: committed → renamed and listed;
 * not committed → the temp file is overwritten and removed and the project shows `backup-failed`; the record says that the
 * commit had begun and the event is not in the log (a crash just between, or a log that lost it): it cannot be told, and
 * the archive and its record stay (FR-1142).
 * No backup is ever listed, or named as one, without its `backup.create` event. If that event
 * cannot be written the backup is not kept (BackupNotRecordedError, `backup-failed`).
 *
 * Pruning stays a plain delete (R91) and is audited by file name: one `backup.prune` event per run
 * listing the files removed, written after they are removed (the run is recorded in `pending`
 * first, so a crash or a failed append is recorded later, `recovered: true`, never lost; until then
 * the project shows `backup-audit-pending` and the caller gets PruneNotRecordedError).
 *
 * The sidecar manifest `Backups/backups-manifest.json` (0600) lists every backup the app made: file
 * name, project id, time, sha256, size, the audit head, the asset ids it holds and, for an
 * encrypted project, the project's key file (the data key wrapped by the passphrase and by the
 * recovery code, as stored in the project — never the key itself; a backup keeps the passphrase
 * the project had when it was made). A manifest that cannot be read is kept aside and rebuilt from
 * each backup's own backup.json (sealed ones with the project key when it is unlocked; the key file
 * is taken from the project again); so is one that is missing while backup files are there (D15,
 * R174 c: a manifest that is merely absent never means "no backups"), before anything is decided
 * from it; files that cannot be read then are listed as `unresolved` and
 * treated as possibly holding the data of the project that owns them (R92 I2): by the owner the
 * state file recorded, else by the key a sealed file names, else by name (R94). They are tried
 * again whenever the manifest is read and when a project is unlocked, and move into the manifest
 * once readable. Pruning keeps the newest `keep`
 * (default 10) by the manifest's project id, and only ever removes manifest-listed files that have
 * a backup's name: nothing else in Backups/ is touched.
 *
 * `restoreBackup` refuses anything that is not a safe archive (extractArchive: traversal, absolute
 * and symbolic-link entries refuse the whole archive; no entry, and no archive, may inflate to more
 * than it declares — bomb protection by actual bytes), checks that the disk has room for what the
 * archive declares, writes runs of zeros as holes, reads a sealed backup in place
 * (crypto/random-access.ts: decrypted chunk by chunk, never written out as a zip), verifies its
 * audit chain, and makes it a NEW project (repo/restore.ts). A restored encrypted project keeps the
 * key (and key id) of the project it was made from: unlocking either unlocks both. The restore
 * itself unlocks nothing (I1): a passphrase given to it reads the backup, and no key stays in the
 * session, so the copy is then locked like the project it was made from. A restore is
 * governed (Task 50b): the policy engine decides before anything is unpacked and again in the commit
 * turn, a refusal is audited, files a recorded destruction destroyed are left out by what the audit
 * logs say, and a copy that inherits backups still to be removed has its warning from the moment it
 * is live (see `restoreBackup`).
 *
 * `backupIfDue(projectId, now)` (Task 30's daily scheduler): a backup when automatic backups are on
 * (`project.backups.automatic`, default on), the project is unlocked, and the last backup is a day
 * old (or there is none).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import * as fsp from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { Writable, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import yazl from "yazl";
import { datedFileName, formatModified, newId, withCollisionSuffix, type AuditEvent, type PolicyRequest, type Project } from "@ao/core";
import { KeyNotAvailableError, encryptStream, readKeyId } from "../crypto/format.js";
import { unwrapKey, unwrapWithRecovery, WrongPassphraseError } from "../crypto/keys.js";
import { openSealedZip } from "../crypto/random-access.js";
import { UnsafeFileError } from "../extract/errors.js";
import { extractArchive, readArchiveEntry, type ZipSource } from "../extract/zip.js";
import { beforePlace, writeFileAtomic } from "../fs/atomic.js";
import { shredPath } from "../fs/shred.js";
import { scrubPaths } from "../app-settings.js";
import { defaultLocationEnv, type LocationEnv } from "../location.js";
import { candidates, locate } from "../move.js";
import { AuditStore, auditSegments } from "../repo/audit-store.js";
import { LibraryClosedError, PolicyDeniedError, ProjectLockedError, ReadOnlyLibraryError } from "../repo/errors.js";
import { holdLibrary, holdsLibrary, isClosed, movedAwayKey, onClose, projectIdIn as folderProjectId, type Library, type LibraryJson } from "../library.js";
import { GOVERNANCE_NEEDS_ENCRYPTION_REASON, backupClosedSentence } from "@ao/shared";
import { SimulatedCrash } from "../repo/seams.js";
import { foldName, namesIn, readMaybe } from "../repo/io.js";
import type { ProjectKeyFile } from "../repo/projects.js";
import { AuditChainInvalidError, DestructionRecordError, RestoreError, UnreadableBackupError, restoreSeams, type RestoreRequest } from "../repo/restore.js";
import { parseProjectJson } from "../repo/state.js";
import {
  DESTRUCTION_BACKUPS_PENDING_WARNING,
  DESTRUCTION_OLD_COPIES_PENDING_WARNING,
  adoptRestoredProject,
  appendLibraryEvent,
  authorizeProcessing,
  authorizeRestore,
  keyFromRing,
  onLibraryOpened,
  onProjectOpened,
  onProjectUnlocked,
  auditLogNotHere,
  lookupPolicyInfo,
  refuseRestore,
  refuseUnreadableBackup,
  repoClock,
  repoLibrary,
  repoTz,
  setProjectBackupSettings,
  withProjectQueue,
  type ProjectQueueContext,
  type Repo,
} from "../repo/repo.js";
import { isDue, projectTimeZone } from "../retention-date.js";
// The readers a restore needs: built on the shared reading of the destruction record, and importing
// neither this module nor retention.ts (which imports this module).
import { destroyedOnRecord, inheritedOldCopies, inheritedOutstanding, type DestroyedOnRecord } from "../restore-record.js";

export { AuditChainInvalidError, DestructionRecordError, RestoreError, UnreadableBackupError };

export const BACKUPS_MANIFEST = "backups-manifest.json";
export const DEFAULT_KEEP = 10;
const DAY_MS = 86_400_000;
/** Restore limits: entry count only; sizes are bounded by free space and by what the archive declares (R92). */
export const BACKUP_LIMITS = { maxEntries: 10_000_000, maxEntryBytes: Number.MAX_SAFE_INTEGER, maxTotalBytes: Number.MAX_SAFE_INTEGER } as const;
/** Kept free on the disk beyond what a restore declares. */
const FREE_MARGIN = 64 * 1024 * 1024;
const TEMP_FILE = /\.tmp-[0-9a-f]+$/u;
/** A backup's temp file while it is written (R94: only these are swept). */
const BACKUP_TEMP = /^.+ - backup - modified \d{4}-\d{2}-\d{2} \d{4}(?: \(\d+\))?\.zip(?:\.enc)?\.tmp-[0-9a-f]+$/u;
/** A backup's file name (any project name, date and collision suffix). */
const BACKUP_NAME = /^.+ - backup - modified \d{4}-\d{2}-\d{2} \d{4}(?: \(\d+\))?\.zip(?:\.enc)?$/u;

/** Package-internal: whether `name` is a plain file name of the backup naming pattern (the only files in Backups/ the app ever removes). */
export const isBackupFileName = (name: string): boolean => name === basename(name) && BACKUP_NAME.test(name);

/** Points in a backup or a prune where a test can simulate the process dying (R125). */
export type BackupCrashPoint =
  | "after-decision"
  | "after-zip"
  | "before-commit"
  /** The record says that the commit begins; its audit entry is not written yet (FR-1142). */
  | "at-commit"
  | "after-commit"
  | "before-manifest"
  | "before-prune-audit"
  /** Destruction under retention: a holding backup has been removed and the removal is not yet recorded. */
  | "before-removal-record"
  /** FR-799: at a writable opening, the moved-away backups are forgotten and their record is not yet removed. */
  | "moved-away-before-record-removed";

/** Test seams. */
export const backupSeams: {
  failBackup?: boolean;
  /** Runs after each snapshot, outside the write queue, before the zip is written. */
  afterSnapshot?: () => Promise<void>;
  freeBytes?: (dir: string) => Promise<number>;
  /** Throws SimulatedCrash once at this point: nothing is cleaned up, as if the process died. */
  crashAt?: BackupCrashPoint;
  /** Runs after old backups are removed, before their `backup.prune` event is written. */
  beforePruneAudit?: () => Promise<void>;
  /** Runs once the archive is complete and recorded, before it is named and committed (R138 probes). */
  beforeCommit?: (hold: MaintenanceHold) => Promise<void>;
  /** Runs before each piece of the zip is written to its temp file (R551 I2 probes: a close in the middle of the zip). */
  zipChunk?: () => Promise<void>;
  /** Runs inside each write of the state file, before it is written (R555 4 probes: a close while one is being made). */
  stateWrite?: () => Promise<void>;
} = {};

function crashPoint(point: BackupCrashPoint): void {
  if (backupSeams.crashAt === point) {
    backupSeams.crashAt = undefined;
    throw new SimulatedCrash(`simulated crash at ${point}`);
  }
}

/** Package-internal (retention): the same test seam, for the steps of a destruction's backups. */
export const backupCrashPoint = crashPoint;

/**
 * R551 I2 (R247 c): the library was closed (or its session began to close: the close, the close inside opening or
 * creating another library or a reconnect, the service's stop) while the backup was being made. It stopped at its next
 * step, before its commit point; its temporary file is removed; neither a success nor a failure is recorded. The
 * message is the one sentence for whoever asked (`backupClosedSentence`).
 */
export class BackupCancelledError extends Error {
  override name = "BackupCancelledError";
  constructor(projectName: string) {
    super(backupClosedSentence(projectName));
  }
}

/**
 * R551 I2: the backups in flight on each library. Its `close()` waits for them (registered once, as a repository's
 * write queue is) before the lock is released: a backup cut by the close removes its temporary file and its pending
 * record first, so nothing under Backups/ changes after the close.
 */
const backupsInFlight = new WeakMap<Library, Set<Promise<unknown>>>();

/**
 * Package-internal (retention, R554): runs `run` as work under Backups/ that the library's `close()` waits for — a
 * backup, or a destruction's backups step (its fresh backup, its removals, its record).
 */
export function inFlight<T>(lib: Library, run: () => Promise<T>): Promise<T> {
  let set = backupsInFlight.get(lib);
  if (!set) {
    const mine = new Set<Promise<unknown>>();
    set = mine;
    backupsInFlight.set(lib, mine);
    onClose(lib, { drain: async () => void (await Promise.allSettled([...mine])), holdsTurn: () => false });
  }
  const work: InFlightWork = { lib, beganOpen: !isClosed(lib), live: true };
  const p = inFlightWork.run(work, run);
  const held = set;
  const forget = () => {
    work.live = false;
    held.delete(p);
  };
  held.add(p);
  p.then(forget, forget);
  return p;
}

/**
 * R555 4: the work in flight the current code runs for. Work that began while its library was open is what the close
 * is waiting for: its own last writes of the state file (a cut backup taking back its pending record; a destruction's
 * step) land before `close()` resolves. A callback that outlives the work carries this context, so `live` says whether
 * the work is still running.
 */
interface InFlightWork {
  lib: Library;
  beganOpen: boolean;
  live: boolean;
}
const inFlightWork = new AsyncLocalStorage<InFlightWork>();

/** True while the current code runs for work of `lib` that the close waits for (begun while the library was open). */
function waitedForByClose(lib: Library): boolean {
  const w = inFlightWork.getStore();
  return w !== undefined && w.lib === lib && w.beganOpen && w.live;
}

/** A close (or the session's closing) cut the backup: the library refused a step, or the backup saw it between steps. Package-internal (retention, R554). */
export const cutByClose = (err: unknown): boolean => err instanceof BackupCancelledError || err instanceof LibraryClosedError;

/** The `backup.create` event (the commit point) could not be written: the backup was not kept. */
export class BackupNotRecordedError extends Error {
  override name = "BackupNotRecordedError";
  constructor(options?: { cause?: unknown }) {
    super("The backup could not be recorded in the audit log, so it was not kept.", options);
  }
}

/** Old backups were removed (a plain delete, not undone) but the `backup.prune` event could not be written yet. */
export class PruneNotRecordedError extends Error {
  override name = "PruneNotRecordedError";
  constructor(
    /** File names removed. */
    readonly removed: string[],
    options?: { cause?: unknown },
  ) {
    super("Old backups were removed, but their removal could not be recorded in the audit log yet; it is recorded at the next backup.", options);
  }
}

/** The reason kept for a backup interrupted before its commit point. */
export const BACKUP_INTERRUPTED = "The backup was interrupted before it was finished; nothing of it was kept.";
const BACKUP_MISSING = "The finished backup is missing from the Backups folder; it was not listed.";

export interface BackupEntry {
  file: string;
  projectId: string;
  createdAt: string;
  sha256: string;
  bytes: number;
  encrypted: boolean;
  files: number;
  auditHead: { seq: number; hash: string } | null;
  /** Ids of the assets whose files the backup holds (retention, R90 d). Absent: unknown (treated as all). */
  assets?: string[];
  /**
   * FR-1069: ids of the assets that the records named and whose file was not found where they say. The backup is not
   * counted as holding them, but a destruction removes it like one that does: the file may be in it under another name.
   * Absent: a backup made before this was noted, whose `assets` may name files that were not found.
   */
  absent?: string[];
  /** Encrypted projects: the project's key file (wrapped keys only). */
  keyFile?: ProjectKeyFile;
}

interface BackupManifest {
  formatVersion: 1;
  backups: BackupEntry[];
  /** Backup-named files that could not be read when the manifest was rebuilt (R92 I2). */
  unresolved?: string[];
}

export interface BackupResult {
  path: string;
  sha256: string;
  bytes: number;
  /** Backups removed by pruning (file names). */
  pruned: string[];
  /** E.g. files that kept changing while the backup was made. */
  warnings: string[];
}

const backupsDir = (repo: Repo) => join(repoLibrary(repo).root, "Backups");

// ------------------------------------------------------------------------------------------
// The manifest

/** One manifest writer at a time per library folder (in-process; the library lock keeps other processes out). */
const manifestLocks = new Map<string, Promise<unknown>>();
function withManifest<T>(repo: Repo, fn: (m: BackupManifest) => Promise<T>): Promise<T> {
  const dir = backupsDir(repo);
  const prev = manifestLocks.get(dir) ?? Promise.resolve();
  const run = prev.then(async () => {
    const m = await loadManifest(repo);
    const before = JSON.stringify(m);
    const out = await fn(m);
    // (Never into a library this computer does not hold for writing: its readers change nothing. Nor into a closed one,
    // R560 M1: kept in memory only.)
    if (JSON.stringify(m) !== before && repoLibrary(repo).mode === "read-write") await whileOpenOrWaited(repoLibrary(repo), () => writeManifest(repo, dir, m));
    return out;
  });
  manifestLocks.set(
    dir,
    run.catch(() => {}),
  );
  return run;
}

/**
 * R560 M1 (R247 c; as the state file's one writer, R555 4, R558 a): runs `write` — a write under Backups/ — only while the
 * library is open, counted in the close's wait (`inFlight`, checked and registered in the same tick), or for work the close
 * was already waiting for when it began. Once the library is closed it writes nothing and resolves (the caller's reading
 * stands in memory; whatever it would have tidied is left for the next opening).
 */
function whileOpenOrWaited(lib: Library, write: () => Promise<unknown>): Promise<void> {
  if (waitedForByClose(lib)) return write().then(() => undefined);
  if (isClosed(lib)) return Promise.resolve();
  return inFlight(lib, write).then(() => undefined);
}

/**
 * FR-1188: `whileOpenOrWaited` for what a reading of the list tidies there. Asleep since that reading, the library may be
 * another computer's: then nothing is written, and the reading stands in memory, as in every library not held for writing.
 */
function tidyWhileHeld(lib: Library, write: () => Promise<unknown>): Promise<void> {
  return whileOpenOrWaited(lib, () => holdLibrary(lib).then(write)).catch((err: unknown) => {
    if (!(err instanceof ReadOnlyLibraryError)) throw err;
  });
}

/**
 * R796 (round 22): makes the library's `Backups` folder itself, never its parents. A library whose folder is gone (renamed,
 * its disk removed) after it was opened gets the error it would have had without this (ENOENT), and nothing is created at
 * its old place: re-created there, an empty folder under the old name would keep the library from being renamed back.
 */
async function makeBackupsDir(dir: string): Promise<void> {
  try {
    await fsp.mkdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
  }
}

/** FR-1188: the lock is asked before the list goes to its place; without it the list there stands, and this throws. */
const writeManifest = async (repo: Repo, dir: string, m: BackupManifest) => {
  const hold = () => holdLibrary(repoLibrary(repo));
  await hold();
  await makeBackupsDir(dir);
  await writeFileAtomic(join(dir, BACKUPS_MANIFEST), `${JSON.stringify(m, null, 2)}\n`, { mode: 0o600, [beforePlace]: hold });
};

/**
 * The manifest; a damaged one is kept aside and rebuilt from the backups themselves (R92 I2). So is
 * one that is missing while backup files are there (D15, R174 c): "no backups" is never concluded
 * from a file that is merely absent. Everything that decides from the manifest reads it through
 * here (a destruction's list, a retry pass, a prune, a restore's choice of backup), so the rebuild
 * always comes first. Only a Backups folder that holds no backup file gives an empty manifest.
 * In a library this computer does not hold for writing, the rebuilt list is used and nothing is
 * written or moved (R154 e): the computer that holds the library rebuilds the file itself.
 */
async function loadManifest(repo: Repo): Promise<BackupManifest> {
  const dir = backupsDir(repo);
  const mayWrite = repoLibrary(repo).mode === "read-write";
  const raw = await readMaybe(join(dir, BACKUPS_MANIFEST));
  if (!raw) {
    const rebuilt = await rebuildManifest(repo);
    // Nothing to list: nothing is written (a library that never made a backup keeps no manifest).
    if (!rebuilt.backups.length && !rebuilt.unresolved?.length) return { formatVersion: 1, backups: [] };
    if (mayWrite) await tidyWhileHeld(repoLibrary(repo), () => writeManifest(repo, dir, rebuilt));
    return rebuilt;
  }
  let m: BackupManifest;
  try {
    const parsed = JSON.parse(raw.toString("utf8")) as BackupManifest;
    if (parsed.formatVersion !== 1 || !Array.isArray(parsed.backups)) throw new Error("bad manifest");
    m = {
      formatVersion: 1,
      backups: parsed.backups.filter((b) => b && typeof b.file === "string" && typeof b.projectId === "string"),
      ...(Array.isArray(parsed.unresolved) ? { unresolved: parsed.unresolved.filter((x) => typeof x === "string") } : {}),
    };
  } catch {
    if (mayWrite) await tidyWhileHeld(repoLibrary(repo), () => fsp.rename(join(dir, BACKUPS_MANIFEST), join(dir, `${BACKUPS_MANIFEST}.unreadable-${Date.now()}`)).catch(() => {}));
    const rebuilt = await rebuildManifest(repo);
    if (mayWrite) await tidyWhileHeld(repoLibrary(repo), () => writeManifest(repo, dir, rebuilt));
    return rebuilt;
  }
  // Files a rebuild could not read are tried again every time (R94): e.g. a sealed backup whose
  // project has been unlocked since.
  if (m.unresolved?.length) {
    const still: string[] = [];
    const added: BackupEntry[] = [];
    let moved = false;
    for (const f of m.unresolved) {
      // (A look that the disk does not answer says nothing: it stays among them, FR-1142.)
      if (!(await statMaybe(join(dir, f)).then((x) => x?.isFile(), () => true))) {
        moved = true; // gone
        continue;
      }
      const e = await readEntry(repo, f);
      if (e && !m.backups.some((b) => b.file === f)) {
        m.backups.push(e);
        added.push(e);
        moved = true;
      } else if (e) moved = true;
      else still.push(f);
    }
    // Read before a lock that came meanwhile: unreadable now, as the rest (R435 e).
    const back: string[] = [];
    await asLockedNow(repo, dir, added, back);
    if (back.length) m.backups = m.backups.filter((b) => !back.includes(b.file));
    still.push(...back);
    if (moved) {
      if (still.length) m.unresolved = still;
      else delete m.unresolved;
      if (mayWrite) await tidyWhileHeld(repoLibrary(repo), () => writeManifest(repo, dir, m));
    }
  }
  return m;
}

// ------------------------------------------------------------------------------------------
// Backup state kept beside the manifest (R94): who each backup belongs to and failed backups, in a
// file of its own, so a damaged manifest loses neither (both are plaintext ids, nothing identifying).
// Also the backups and prunes in progress (R125): file names and, once a zip is complete, its
// manifest entry (the same content the manifest holds).

/**
 * A backup or a prune in progress (R125), recorded before its first step so an interruption is
 * settled later by what the audit log says. `create`: the temp file and backup name once chosen,
 * and the manifest entry once the zip is complete. `prune`: the files about to be removed;
 * `commits` (FR-1142): false with the entry, true from just before the `backup.create` event is written, so a missing event
 * proves that the backup was never made only while it is false; absent in a record of an earlier build. `changed`: the
 * backup was made, and the file under its name, of this size and time, is not the archive that was recorded (that was said once),
 * or is that one, come back after data in it was destroyed: it is not looked at again until it changes.
 * `renamed`: the archive got its name by a rename (a drive without hard links), so before the commit it has that name alone.
 * `auditFailed` once writing their `backup.prune` event failed (the warning `backup-audit-pending`).
 */
type PendingOp =
  | { kind: "create"; projectId: string; at: string; tmp?: string; file?: string; entry?: BackupEntry; commits?: boolean; changed?: string; renamed?: boolean }
  | { kind: "prune"; projectId: string; at: string; files: string[]; keep: number; auditFailed?: boolean };

interface BackupState {
  formatVersion: 1;
  /** Backup file → project id (rename-safe: never inferred from the project's current name). */
  owners: Record<string, string>;
  /** Projects whose last backup failed or was refused: the warning `backup-failed`. */
  failures: Record<string, BackupFailure>;
  /** Backups and prunes not yet settled, by backup id / prune id. */
  pending: Record<string, PendingOp>;
  /**
   * Per project, per destruction certificate: backups holding destroyed raw data not removed yet
   * (N1, R2-I2): what raises `destruction-backups-pending`. A note for the warning only (R147): what
   * is outstanding is decided from the audit log, and this is rewritten from it at every retry pass.
   */
  undestroyed: Record<string, Record<string, string[]>>;
  /** Per project, per destruction certificate: why the app does not remove those backups by itself (plain words), if so. */
  destructionProblems: Record<string, Record<string, string>>;
  /** Per destruction certificate (`<projectId>:<rel>`): the retry record of its backups step (R2-I1). Bookkeeping, not authority. */
  retries: Record<string, RetentionRetry>;
  /**
   * Per project, per destruction certificate: the old copies of the library left by a move that
   * still hold destroyed files, or a list that could not be checked (R379): what raises
   * `destruction-old-copies-pending`. A note for the warning only, rewritten from the audit log at
   * every retry pass, as `undestroyed` is.
   */
  oldCopiesUndestroyed: Record<string, Record<string, OldCopiesNote>>;
}

/** Package-internal (retention, R379): what the state file notes of one destruction's old copies. */
export interface OldCopiesNote {
  /** Each by the id of this computer's record of it and the time of the move that left it (never a path). */
  copies: Array<{ id: string; movedAt: string }>;
  /** The list of old copies could not be read, so this was not checked yet. */
  unchecked?: true;
}

/** Why the project's last backup failed (plain text; never a path), and when. */
export interface BackupFailure {
  at: string;
  reason: string;
  /** The policy engine refused it (R125). */
  refused?: true;
}

export const BACKUPS_STATE = "backups-state.json";

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Package-internal (also move, FR-1142): the well-formed records of backups and prunes in progress; any other is left out. */
export function pendingOf(v: unknown): Record<string, PendingOp> {
  const out: Record<string, PendingOp> = {};
  if (!isObject(v)) return out;
  for (const [id, op] of Object.entries(v)) {
    if (!isObject(op) || typeof op.projectId !== "string" || typeof op.at !== "string") continue;
    // Names only, inside Backups/, of the backup naming pattern: a damaged or edited record never
    // points the settling at any other file.
    const nameOk = (v: unknown, re: RegExp) => v === undefined || (typeof v === "string" && v === basename(v) && re.test(v));
    const entry = op.entry as Partial<BackupEntry> | undefined;
    if (op.kind === "create" && nameOk(op.tmp, BACKUP_TEMP) && nameOk(op.file, BACKUP_NAME) && (entry === undefined || (isObject(entry) && entry.file === op.file && entry.projectId === op.projectId))) {
      out[id] = op as PendingOp;
    }
    else if (op.kind === "prune" && Array.isArray(op.files) && op.files.every((f) => typeof f === "string")) out[id] = op as PendingOp;
  }
  return out;
}

/** Per project, per certificate lists of file names (a project's plain list, as round 2 wrote it, counts under "*"). */
function undestroyedOf(v: unknown): Record<string, Record<string, string[]>> {
  const out: Record<string, Record<string, string[]>> = {};
  if (!isObject(v)) return out;
  const names = (x: unknown) => (Array.isArray(x) ? x.filter((f): f is string => typeof f === "string") : []);
  for (const [pid, per] of Object.entries(v)) {
    if (Array.isArray(per)) out[pid] = { "*": names(per) };
    else if (isObject(per)) out[pid] = Object.fromEntries(Object.entries(per).map(([k, x]) => [k, names(x)]));
  }
  return out;
}

/** Per project, per certificate: the old copies noted (R379); anything malformed is dropped. */
function oldCopiesNotesOf(v: unknown): Record<string, Record<string, OldCopiesNote>> {
  const out: Record<string, Record<string, OldCopiesNote>> = {};
  if (!isObject(v)) return out;
  for (const [pid, per] of Object.entries(v)) {
    if (!isObject(per)) continue;
    const mine: Record<string, OldCopiesNote> = {};
    for (const [rel, n] of Object.entries(per)) {
      if (!isObject(n)) continue;
      const copies = (Array.isArray(n.copies) ? n.copies : []).filter((c): c is { id: string; movedAt: string } => isObject(c) && typeof c.id === "string" && typeof c.movedAt === "string").map((c) => ({ id: c.id, movedAt: c.movedAt }));
      if (copies.length || n.unchecked === true) mine[rel] = { copies, ...(n.unchecked === true ? { unchecked: true as const } : {}) };
    }
    if (Object.keys(mine).length) out[pid] = mine;
  }
  return out;
}

/** Per project, per certificate: one plain sentence or more. */
function problemsOf(v: unknown): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  if (!isObject(v)) return out;
  for (const [pid, per] of Object.entries(v)) {
    if (!isObject(per)) continue;
    const mine = Object.fromEntries(Object.entries(per).filter((e): e is [string, string] => typeof e[1] === "string"));
    if (Object.keys(mine).length) out[pid] = mine;
  }
  return out;
}

async function readState(dir: string): Promise<BackupState> {
  try {
    const raw = await readMaybe(join(dir, BACKUPS_STATE));
    const s = raw ? (JSON.parse(raw.toString("utf8")) as Partial<BackupState>) : {};
    return {
      formatVersion: 1,
      owners: s.owners && typeof s.owners === "object" ? s.owners : {},
      failures: s.failures && typeof s.failures === "object" ? s.failures : {},
      pending: pendingOf(s.pending),
      undestroyed: undestroyedOf(s.undestroyed),
      destructionProblems: problemsOf(s.destructionProblems),
      retries: isObject(s.retries) ? (s.retries as Record<string, RetentionRetry>) : {},
      oldCopiesUndestroyed: oldCopiesNotesOf(s.oldCopiesUndestroyed),
    };
  } catch {
    return { formatVersion: 1, owners: {}, failures: {}, pending: {}, undestroyed: {}, destructionProblems: {}, retries: {}, oldCopiesUndestroyed: {} };
  }
}

/**
 * Reads, edits and writes the state; the caller holds the manifest's queue. The one writer of the state file (R555 4):
 * refused once the library is closed (LibraryClosedError, "cannot run now" for every caller) — except by work the close is
 * already waiting for — and counted in the close's wait while it is being made (`inFlight`), so the file never changes
 * after `close()` resolved. FR-1188: refused too (ReadOnlyLibraryError) once the lock is not surely this computer's.
 */
function editStateNow(repo: Repo, dir: string, fn: (s: BackupState) => void, dropIfEmpty = false): Promise<void> {
  const lib = repoLibrary(repo);
  // Checked and registered in the same tick: no gap between the check and the close's wait. Work the close already waits
  // for (a backup or a destruction's step begun while the library was open) still finishes its own writes in that wait.
  if (isClosed(lib) && !waitedForByClose(lib)) return Promise.reject(new LibraryClosedError());
  return inFlight(lib, () => writeState(lib, dir, fn, dropIfEmpty));
}

async function writeState(lib: Library, dir: string, fn: (s: BackupState) => void, dropIfEmpty = false): Promise<void> {
  const s = await readState(dir);
  await backupSeams.stateWrite?.();
  fn(s);
  // R560 M4: a record put back where there was no state file before leaves none, when nothing else is kept in it.
  if (dropIfEmpty && isEmptyState(s)) {
    await holdLibrary(lib);
    await fsp.rm(join(dir, BACKUPS_STATE), { force: true });
    return;
  }
  // Written only when it holds something (R379): a library with no such note keeps the file as before.
  const { oldCopiesUndestroyed, ...rest } = s;
  const out = Object.keys(oldCopiesUndestroyed).length ? s : rest;
  await holdLibrary(lib);
  await makeBackupsDir(dir);
  await writeFileAtomic(join(dir, BACKUPS_STATE), `${JSON.stringify(out, null, 2)}\n`, { mode: 0o600, [beforePlace]: () => holdLibrary(lib) });
}

/** Nothing is kept in the state: as a library with no state file reads. */
const isEmptyState = (s: BackupState): boolean =>
  [s.owners, s.failures, s.pending, s.undestroyed, s.destructionProblems, s.retries, s.oldCopiesUndestroyed].every((x) => Object.keys(x).length === 0);

/** Package-internal (retention, R560 M4): whether the state file is there now. */
export async function backupStateExists(repo: Repo): Promise<boolean> {
  return exists(join(backupsDir(repo), BACKUPS_STATE));
}

/** The recorded failure of the project's last backup (the warning `backup-failed`), if any. */
export async function backupFailure(repo: Repo, projectId: string): Promise<BackupFailure | undefined> {
  const f = (await readState(backupsDir(repo))).failures;
  return Object.hasOwn(f, projectId) ? f[projectId] : undefined;
}

/** Edits the state (in the manifest's queue, so writes never interleave). */
function withState(repo: Repo, fn: (s: BackupState) => void, opts: { dropIfEmpty?: boolean } = {}): Promise<void> {
  const dir = backupsDir(repo);
  const prev = manifestLocks.get(dir) ?? Promise.resolve();
  const run = prev.then(() => editStateNow(repo, dir, fn, opts.dropIfEmpty === true));
  manifestLocks.set(
    dir,
    run.catch(() => {}),
  );
  return run;
}

async function sha256Of(path: string): Promise<string> {
  const h = createHash("sha256");
  for await (const c of createReadStream(path)) h.update(c as Buffer);
  return h.digest("hex");
}

async function projectKeyFile(repo: Repo, projectId: string): Promise<ProjectKeyFile | undefined> {
  try {
    const p = repo.getProject(projectId);
    const raw = await readMaybe(join(repoLibrary(repo).root, ...p.folder.split("/"), "keys", "project-key.json"));
    return raw ? (JSON.parse(raw.toString("utf8")) as ProjectKeyFile) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Every backup-named file, read back from its own backup.json; unreadable ones are `unresolved`.
 * An archive that has its name but whose backup is not settled yet (its `backup.create` event may
 * never be written) is not a backup and is left out: settling lists it, or removes it (R125).
 * No Backups folder: no backups. A folder that cannot be listed is an error, never "no backups".
 */
async function rebuildManifest(repo: Repo): Promise<BackupManifest> {
  const dir = backupsDir(repo);
  const m: BackupManifest = { formatVersion: 1, backups: [], unresolved: [] };
  let names: string[] = [];
  try {
    names = (await fsp.readdir(dir)).filter((n) => BACKUP_NAME.test(n)).sort();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return m;
    throw new Error(`The Backups folder cannot be read (${(err as NodeJS.ErrnoException).code ?? "error"}), so the app cannot tell which backups exist.`, { cause: err });
  }
  const unsettled = Object.values((await readState(dir)).pending).flatMap((op) => (op.kind === "create" && op.file ? [op] : []));
  for (const file of names) {
    // Left out only while the file under that name is that unsettled backup's own archive: any other
    // file that carries the name is read like every backup file (it may hold the project's data).
    const op = unsettled.find((o) => o.file === file);
    if (op && (await isOurs(join(dir, file), op.tmp ? join(dir, op.tmp) : undefined, op.entry?.sha256).catch(() => true))) continue;
    const e = await readEntry(repo, file);
    if (e) m.backups.push(e);
    else m.unresolved!.push(file);
  }
  await asLockedNow(repo, dir, m.backups, m.unresolved!);
  return m;
}

/**
 * R435 e: a project locked (or being locked) while the manifest was being read: its sealed backups read before the
 * lock count as unreadable now, as all of them would had it been locked from the start, so the listing is never a
 * part of its backups (they are read again at the next load, as every unresolved file is). Moves them from
 * `entries` to `unresolved`.
 */
async function asLockedNow(repo: Repo, dir: string, entries: BackupEntry[], unresolved: string[]): Promise<void> {
  for (const e of [...entries]) {
    if (!e.encrypted) continue;
    const keyId = await readKeyId(join(dir, e.file)).catch(() => undefined);
    if (keyId === undefined || keyFromRing(repo, keyId)) continue;
    entries.splice(entries.indexOf(e), 1);
    unresolved.push(e.file);
  }
}

/** A backup's manifest entry, read back from its own backup.json (undefined: unreadable now). */
async function readEntry(repo: Repo, file: string): Promise<BackupEntry | undefined> {
  return archiveEntry(repo, join(backupsDir(repo), file), file).catch(() => undefined);
}

/** The archive is sealed and no key for it is here now, or it is not of a project that was asked for. */
class NotNowError extends Error {}

/** The entry, under the name `file`, of the archive at `abs`, by its own backup.json. Throws when it cannot be read; `of`: only of these projects. */
async function archiveEntry(repo: Repo, abs: string, file: string, of: (projectId: string) => boolean = () => true): Promise<BackupEntry> {
  const sealed = file.endsWith(".enc");
  let close: (() => Promise<void>) | undefined;
  try {
    let src: ZipSource = abs;
    if (sealed) {
      const keyId = await readKeyId(abs);
      if (!keyFromRing(repo, keyId)) throw new NotNowError("locked");
      const z = await openSealedZip(abs, (id) => keyFromRing(repo, id));
      src = { reader: z.reader, size: z.size };
      close = z.close;
    }
    const raw = await readArchiveEntry(src, "backup.json", BACKUP_JSON_BYTES);
    if (!raw) throw new Error("no backup.json");
    const h = JSON.parse(raw.toString("utf8")) as {
      projectId?: unknown;
      createdAt?: unknown;
      encrypted?: unknown;
      auditHead?: BackupEntry["auditHead"];
      assets?: unknown;
      absent?: unknown;
      files?: unknown;
    };
    if (typeof h.projectId !== "string" || typeof h.createdAt !== "string") throw new Error("bad backup.json");
    if (!of(h.projectId)) throw new NotNowError("of another project");
    const keyFile = sealed ? await projectKeyFile(repo, h.projectId) : undefined;
    return {
      file,
      projectId: h.projectId,
      createdAt: h.createdAt,
      sha256: await sha256Of(abs),
      bytes: (await fsp.stat(abs)).size,
      encrypted: sealed,
      files: typeof h.files === "number" ? h.files : 0,
      auditHead: h.auditHead ?? null,
      ...(Array.isArray(h.assets) ? { assets: h.assets.filter((x): x is string => typeof x === "string") } : {}),
      ...(Array.isArray(h.absent) ? { absent: h.absent.filter((x): x is string => typeof x === "string") } : {}),
      ...(keyFile ? { keyFile } : {}),
    };
  } finally {
    await close?.().catch(() => {});
  }
}

/** The project's backups the app made and that still exist, newest first. */
export async function listBackups(repo: Repo, projectId: string): Promise<BackupEntry[]> {
  const dir = backupsDir(repo);
  // A backup interrupted after its commit point is finished first, so it is listed (and found by
  // destruction under retention, R90 d); one interrupted before it is removed (R125).
  await settlePending(repo);
  const m = await withManifest(repo, async (x) => x);
  const out: BackupEntry[] = [];
  for (const b of m.backups) {
    if (b.projectId !== projectId) continue;
    if (await fsp.stat(join(dir, b.file)).then((s) => s.isFile(), () => false)) out.push(b);
  }
  return out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
}

/**
 * Package-internal (here, and retention's look into an old copy, R429 d): whether the sealed backup
 * at `abs` is sealed with the key `keyId` (read from its header; false when it cannot be read or
 * the project has no key).
 */
export async function sealedWithKey(abs: string, keyId: string | undefined): Promise<boolean> {
  return !!keyId && (await readKeyId(abs).catch(() => undefined)) === keyId;
}

/**
 * Package-internal (retention, R92 I2): backup files that could not be read when the manifest was
 * rebuilt and whose name is the project's — they may hold its data. FR-1142: and its backups that are not settled because
 * it cannot be told whether they were finished: no list names them, and they may hold its data too (also a file under the
 * name of one that is not the archive as recorded: it may be that archive, changed since). Throws while an archive of the
 * project still has only its temporary name (the disk did not let it be settled): none can be named that a destruction may remove.
 */
export async function unresolvedBackupsOf(repo: Repo, projectId: string): Promise<string[]> {
  await settlePending(repo);
  const m = await withManifest(repo, async (x) => x);
  const dir = backupsDir(repo);
  const state = await readState(dir);
  const project = repo.getProject(projectId);
  const stem = datedFileName(`${project.name} - backup`, new Date(0), "zip").replace(/ - modified .*$/u, "");
  const out: string[] = [];
  for (const f of m.unresolved ?? []) {
    const abs = join(dir, f);
    // Rename-safe (R94): the recorded owner; else, sealed, the key it is sealed with (a restored
    // copy shares its key: both projects count, fail closed); else, last, the project's name.
    const owner = Object.hasOwn(state.owners, f) ? state.owners[f] : undefined;
    let mine: boolean;
    if (owner) mine = owner === projectId;
    else {
      const sealedWith = f.endsWith(".enc") ? await readKeyId(abs).catch(() => undefined) : undefined; // one that the disk does not give goes by its name
      mine = sealedWith !== undefined ? sealedWith === project.encryption.keyId : f.startsWith(`${stem} - modified `);
    }
    // Asked of this project's only: one that the disk never answers for stops no other project (FR-1142).
    if (mine && (await statMaybe(abs))?.isFile()) out.push(f);
  }
  for (const [id, op] of Object.entries(state.pending)) {
    // (One that is being made looks itself, at its commit, for data destroyed since.)
    if (op.kind === "create" && op.projectId === projectId && op.tmp && !activeOps.has(id) && (await isThere(join(dir, op.tmp)))) throw new Error(`an interrupted backup of the project cannot be settled now: ${op.tmp}`);
    if (op.kind !== "create" || op.projectId !== projectId || !op.file || out.includes(op.file) || m.backups.some((b) => b.file === op.file)) continue;
    const abs = join(dir, op.file);
    if ((await isThere(abs)) && !(op.entry && !(await mayBeBackupOf(abs, op.entry)))) out.push(op.file);
  }
  // A backup that no list and no record names (the list is an older copy), but the state file or the project's log does.
  const loose = (await namesOf(dir)).filter((n) => BACKUP_NAME.test(n) && !out.includes(n) && !m.backups.some((b) => b.file === n) && !Object.values(state.pending).some((op) => op.kind === "create" && op.file === n));
  if (loose.length) {
    const events = await AuditStore.read(join(repoLibrary(repo).root, ...project.folder.split("/"), "audit"));
    const made = new Set(events.flatMap((e) => (e?.action === "backup.create" ? [(e.details as { file?: unknown } | undefined)?.file] : [])));
    for (const n of loose) if (Object.hasOwn(state.owners, n) ? state.owners[n] === projectId : made.has(n)) out.push(n);
  }
  return out;
}

// ------------------------------------------------------------------------------------------
// Writing a backup

interface FileToZip {
  rel: string;
  abs: string;
  size: number;
  mtimeMs: number;
  ino: number;
  /** An append-only log: copied up to `size` (its state at the snapshot). */
  appendOnly: boolean;
}

/** The project folder's files (no temp files, no .tmp folder, no symbolic links). */
async function filesOf(dir: string, base = ""): Promise<FileToZip[]> {
  const out: FileToZip[] = [];
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const e of entries) {
    if (e.name === ".tmp" || TEMP_FILE.test(e.name)) continue;
    const rel = base ? `${base}/${e.name}` : e.name;
    const abs = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await filesOf(abs, rel)));
    else if (e.isFile()) {
      const st = await fsp.stat(abs);
      out.push({ rel, abs, size: st.size, mtimeMs: st.mtimeMs, ino: st.ino, appendOnly: e.name.endsWith(".jsonl") });
    }
  }
  return out;
}

/** Whether a file is no longer as the snapshot saw it (append-only logs: only if shorter). */
async function changedSince(files: FileToZip[]): Promise<boolean> {
  for (const f of files) {
    const st = await fsp.stat(f.abs).catch(() => null);
    if (!st) return true;
    if (f.appendOnly) {
      if (st.size < f.size || st.ino !== f.ino) return true;
    } else if (st.size !== f.size || st.mtimeMs !== f.mtimeMs || st.ino !== f.ino) return true;
  }
  return false;
}

interface Snapshot {
  files: FileToZip[];
  project: Project;
  at: string;
  head: { seq: number; hash: string } | null;
  assets: string[];
  /** FR-1069: ids of the stored assets whose file is not here (never in `assets`; see `BackupEntry.absent`). */
  absent: string[];
  /** A copy of the data key (zeroed after the zip is written), encrypted projects only. */
  key: { key: Buffer; keyId: string } | null;
  keyFile?: ProjectKeyFile;
}

/**
 * Ids of the stored assets (not destroyed, not linked in place) of every source of the project: those whose file is among
 * `files`, the project folder's, and (FR-1069) those whose file is `absent`. Names are compared whatever their case and
 * Unicode form, and a path outside the project's folder counts as held. A file that was moved or renamed by hand is
 * `absent` although its bytes are packed: a destruction therefore looks at both lists.
 */
async function storedAssetIds(repo: Repo, projectId: string, rel: string, files: FileToZip[]): Promise<{ held: string[]; absent: string[] }> {
  const here = new Set(files.map((f) => foldName(f.rel)));
  const out = { held: [] as string[], absent: [] as string[] };
  for (const id of repo.listSourceIds(projectId)) {
    const sf = await repo.getSource(projectId, id);
    for (const a of sf.assets) {
      if (a.status === "destroyed" || a.linked) continue;
      const held = !a.path.startsWith(`${rel}/`) || here.has(foldName(a.path.slice(rel.length + 1)));
      (held ? out.held : out.absent).push(a.id);
    }
  }
  return out;
}

/** Whether the files of backup `b` may include one of `ids` (a backup that does not say what it holds may). */
const mayHold = (b: BackupEntry, ids: readonly string[]): boolean => ids.some((id) => !Array.isArray(b.assets) || b.assets.includes(id));

/** Package-internal (retention): whether a destruction of `ids` must count a backup with these lists among those that hold them. */
export function mayHoldDestroyed(b: { assets?: unknown; absent?: unknown }, ids: ReadonlySet<string>): boolean {
  return !Array.isArray(b.assets) || [...b.assets, ...(Array.isArray(b.absent) ? b.absent : [])].some((id) => ids.has(id as string));
}

async function snapshot(repo: Repo, projectId: string): Promise<Snapshot> {
  return withProjectQueue(repo, projectId, async (ctx: ProjectQueueContext) => {
    const projectDir = join(ctx.root, ...ctx.rel.split("/"));
    const k = ctx.key();
    let keyFile: ProjectKeyFile | undefined;
    if (k) {
      const raw = await readMaybe(join(projectDir, "keys", "project-key.json"));
      if (raw) keyFile = JSON.parse(raw.toString("utf8")) as ProjectKeyFile;
    }
    const files = await filesOf(projectDir);
    const stored = await storedAssetIds(repo, projectId, ctx.rel, files);
    return {
      files,
      project: ctx.project,
      at: ctx.at(),
      head: ctx.head(),
      assets: stored.held,
      absent: stored.absent,
      key: k ? { key: Buffer.from(k.key), keyId: k.keyId } : null,
      ...(keyFile ? { keyFile } : {}),
    };
  });
}

const DOS_EPOCH = new Date("1980-01-02T00:00:00Z");

/** Streams the zip of the snapshot (backup.json first) through the encryption (if any) into `tmp`. */
async function writeZip(tmp: string, snap: Snapshot, header: Record<string, unknown>, step: () => void = () => {}): Promise<{ sha256: string; bytes: number }> {
  // R454: the zip starts reading its files as soon as they are added, so nothing is awaited from here on until its
  // errors are listened to and its output consumed: the temp file is opened first.
  const hash = createHash("sha256");
  let bytes = 0;
  const fh = await fsp.open(tmp, "wx", 0o600);
  try {
    const zip = new yazl.ZipFile();
    zip.addBuffer(Buffer.from(JSON.stringify(header, null, 2)), "backup.json", { mtime: new Date(snap.at), compress: true });
    for (const f of snap.files) {
      const mtime = new Date(Math.max(f.mtimeMs, DOS_EPOCH.getTime()));
      if (f.size === 0) {
        zip.addBuffer(Buffer.alloc(0), f.rel, { mtime });
        continue;
      }
      // `size` makes yazl fail when the file holds other than the snapshot's bytes; logs are cut at it.
      zip.addReadStreamLazy(f.rel, { mtime, size: f.size, compress: !f.rel.endsWith(".enc") }, (cb) => {
        const s = createReadStream(f.abs, f.appendOnly ? { start: 0, end: f.size - 1 } : {});
        s.once("open", () => cb(null, s));
        s.once("error", (err) => cb(err, s));
      });
    }
    zip.end();
    const sink = new Writable({
      async write(chunk: Buffer, _enc, cb) {
        try {
          // R551 I2: a close cuts the zip between two of its pieces (the stream ends with the error; the caller shreds
          // the temp file).
          await backupSeams.zipChunk?.();
          step();
          hash.update(chunk);
          bytes += chunk.length;
          for (let off = 0; off < chunk.length; ) off += (await fh.write(chunk, off)).bytesWritten;
          cb();
        } catch (e) {
          cb(e as Error);
        }
      },
    });
    const out = zip.outputStream as unknown as Readable;
    // yazl reports a file-size mismatch (a file changed meanwhile) on the zip, not the stream.
    const failed = new Promise<never>((_r, j) => zip.once("error", j));
    failed.catch(() => {});
    const done = snap.key ? pipeline(out, encryptStream(snap.key.key, snap.key.keyId), sink) : pipeline(out, sink);
    done.catch(() => {});
    try {
      await Promise.race([done, failed]);
    } catch (err) {
      out.destroy();
      sink.destroy();
      throw err;
    }
    await fh.sync();
  } finally {
    await fh.close();
  }
  return { sha256: hash.digest("hex"), bytes };
}

/** In-progress temp files of this process (never swept while running). */
const activeTemps = new Set<string>();

/** Backups and prunes running in this process (their pending records are not settled meanwhile). */
const activeOps = new Set<string>();

/** The last settling of each Backups folder: one at a time, so whoever settles finds nothing that another is half through with. */
const settlings = new Map<string, Promise<void>>();

// ------------------------------------------------------------------------------------------
// The maintenance lock (R138 a): backup, prune, restore and destruction of raw data run one at a
// time per project. It is not the repository's write queue: ordinary changes go on meanwhile.
// Holding it is explicit (N3): the section receives a hold, valid only while it runs, and passes it
// to the steps it makes itself (destruction's fresh backup and prune). Nothing inherits it: work
// scheduled from inside (a timer, a callback) that asks for the lock waits like anyone else.
// In-process only: the library lock keeps other processes out of a writable library.

/** Package-internal: a hold on a project's maintenance lock, valid only while its section runs. */
export interface MaintenanceHold {
  readonly key: string;
  active: boolean;
}

const maintenanceTails = new Map<string, Promise<unknown>>();

/**
 * Package-internal: runs `fn` holding the project's maintenance lock (waits for the one before).
 * With `held` (a hold the caller's own section was given), runs at once under that hold instead.
 */
export function withProjectMaintenance<T>(repo: Repo, projectId: string, fn: (hold: MaintenanceHold) => Promise<T>, held?: MaintenanceHold): Promise<T> {
  const key = `${repoLibrary(repo).root}\u0000${projectId}`;
  if (held) {
    if (held.key !== key || !held.active) return Promise.reject(new Error("The project's maintenance lock is not held by this operation"));
    return fn(held);
  }
  const prev = maintenanceTails.get(key) ?? Promise.resolve();
  const run = prev.then(async () => {
    const hold: MaintenanceHold = { key, active: true };
    try {
      return await fn(hold);
    } finally {
      hold.active = false;
    }
  });
  // A thrown error (or a simulated crash) releases it like a success.
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  maintenanceTails.set(key, tail);
  void tail.then(() => {
    if (maintenanceTails.get(key) === tail) maintenanceTails.delete(key);
  });
  return run;
}

/** The temporary files of backups that no record names and that this process is not writing. */
async function strayTemps(repo: Repo): Promise<string[]> {
  const dir = backupsDir(repo);
  const names = (await fsp.readdir(dir).catch(() => [] as string[])).filter((n) => BACKUP_TEMP.test(n));
  if (!names.length) return [];
  const recorded = new Set(Object.values((await readState(dir)).pending).flatMap((op) => (op.kind === "create" && op.tmp ? [op.tmp] : [])));
  return names.filter((n) => !recorded.has(n) && !activeTemps.has(join(dir, n)));
}

/** The backup's name that a temporary file was made for. */
const nameOfTemp = (n: string): string => n.replace(TEMP_FILE, "");

/** Package-internal (retention, FR-1163): a file the app makes for a backup, before it gets the backup's name. */
export const isBackupTempName = (name: string): boolean => name === basename(name) && BACKUP_TEMP.test(name);

/**
 * Package-internal (retention, FR-1163): what is certain of a backup that has only its temporary name, `n`, in the `Backups`
 * folder `dir` of an old copy: its project, and the files it holds where they are listed. By the record it was made under
 * (`pending`, of the backups' state file there; only a well-formed one, see pendingOf) once that lists the files, else by its
 * own backup.json, else the project alone, by the record; undefined: neither tells. Read only.
 */
export async function tempOwnerAt(dir: string, n: string, pending: unknown): Promise<{ projectId: string; assets?: unknown; absent?: unknown } | undefined> {
  let recorded: { projectId: string } | undefined;
  for (const op of Object.values(pendingOf(pending))) {
    if (op.kind !== "create" || op.tmp !== n) continue;
    if (Array.isArray(op.entry?.assets)) return { projectId: op.projectId, assets: op.entry.assets, absent: op.entry.absent };
    recorded = { projectId: op.projectId };
  }
  if (nameOfTemp(n).endsWith(".enc")) return recorded;
  try {
    const raw = await readArchiveEntry(join(dir, n), "backup.json", BACKUP_JSON_BYTES);
    const h: unknown = raw && JSON.parse(raw.toString("utf8"));
    return isObject(h) && typeof h.projectId === "string" ? { projectId: h.projectId, assets: h.assets, absent: h.absent } : recorded;
  } catch {
    return recorded; // cut off, or not given by the disk
  }
}

/**
 * What a temporary file without a record is: a whole archive (its entry), "torn", or "cannot-tell" (its project is not here;
 * sealed, and its project is locked; or the disk did not give it).
 */
async function strayIs(repo: Repo, n: string): Promise<BackupEntry | "torn" | "cannot-tell"> {
  try {
    return await archiveEntry(repo, join(backupsDir(repo), n), nameOfTemp(n), (id) => projectExists(repo, id));
  } catch (err) {
    const { code, syscall } = err as NodeJS.ErrnoException;
    return err instanceof NotNowError || err instanceof KeyNotAvailableError || syscall !== undefined || /^E[A-Z]+$/u.test(String(code)) ? "cannot-tell" : "torn";
  }
}

/** Overwrites and removes the torn temp files left by interrupted backups (they may be plaintext zips). A whole archive is `adoptStrays`' to settle. */
async function sweepTemps(repo: Repo): Promise<void> {
  const dir = backupsDir(repo);
  for (const n of await strayTemps(repo)) {
    if ((await strayIs(repo, n)) !== "torn") continue;
    if (!(await holdsLibrary(repoLibrary(repo)))) return;
    await discardTemp(dir, n).catch(() => {});
  }
}

/** Overwrites and removes a temporary file, or, where the file has a backup's name too, only takes the temporary name away. */
async function discardTemp(dir: string, n: string): Promise<void> {
  if (await otherName(dir, n)) await fsp.rm(join(dir, n), { force: true });
  else await shredOwn(join(dir, n));
}

/**
 * The backup's name that the temporary file `n` has too (one file with two names). Throws when the disk does not tell of
 * `n`; an entry in the folder that cannot be looked at (a link that leads nowhere) says nothing of the others.
 */
async function otherName(dir: string, n: string): Promise<string | undefined> {
  if (!(await statMaybe(join(dir, n)))) return undefined;
  for (const b of (await fsp.readdir(dir)).filter((x) => BACKUP_NAME.test(x))) if (await isOurs(join(dir, b), join(dir, n), undefined).catch(() => false)) return b;
  return undefined;
}

/**
 * FR-1142: a whole archive under a temporary name, on no record: the state file is gone, damaged or an older copy. It may be
 * a finished backup, so it gets a record again (that of its own backup, where the log knows it by its checksum), and is
 * settled like every other. An archive of a project that is not here stays as it is.
 */
async function adoptStrays(repo: Repo): Promise<void> {
  const dir = backupsDir(repo);
  for (const n of await strayTemps(repo)) {
    const entry = await strayIs(repo, n);
    if (typeof entry === "string") continue;
    const told = makingOf(await AuditStore.read(join(repoLibrary(repo).root, ...repo.getProject(entry.projectId).folder.split("/"), "audit")), undefined, entry.sha256)?.last;
    const file = (await otherName(dir, n)) ?? (typeof told?.file === "string" && isBackupFileName(told.file) ? told.file : entry.file);
    const id = typeof told?.backupId === "string" ? told.backupId : newId();
    const there = await fsp.readdir(dir);
    if (!(await holdsLibrary(repoLibrary(repo)))) return;
    await withState(repo, (s) => {
      if (Object.values(s.pending).some((op) => op.kind === "create" && op.tmp === n)) return;
      const own = s.pending[id];
      const free = own?.kind === "create" && !(own.tmp !== undefined && there.includes(own.tmp));
      s.pending[own && !free ? newId() : id] = { kind: "create", projectId: entry.projectId, at: free ? own.at : entry.createdAt, tmp: n, file, entry: { ...entry, file } };
    });
  }
}

/** Raw data destroyed since the snapshot, a changed archive (R138 b, d): the backup was not kept. */
export class BackupDiscardedError extends Error {
  override name = "BackupDiscardedError";
}

const DESTROYED_MEANWHILE = "Raw data was destroyed under the retention rule while this backup was being made; the backup was not kept.";
const CHANGED_ON_DISK = "The backup file changed after it was written; the backup was not kept.";

/**
 * Package-internal (also retention): plain text for why a backup was not made: the engine's reason
 * for a refusal, the library's own message for its errors, else what failed with paths scrubbed.
 */
export function backupFailureReason(repo: Repo, err: unknown): string {
  if (err instanceof PolicyDeniedError) return err.reason;
  if (err instanceof BackupNotRecordedError || err instanceof BackupDiscardedError) return err.message;
  const msg = err instanceof Error ? scrubPaths(err.message, [repoLibrary(repo).root]).trim() : "";
  return `The backup could not be made (${msg || (err instanceof Error ? err.name : "unknown error")}).`;
}

async function recordFailure(repo: Repo, projectId: string, err: unknown): Promise<void> {
  // A locked project or a read-only library: nothing failed, it cannot run now (M3). Nor a closed one (R551 I2).
  if (err instanceof ProjectLockedError || err instanceof ReadOnlyLibraryError || cutByClose(err)) return;
  const at = repoClock(repo)().toISOString();
  const f: BackupFailure = { at, reason: backupFailureReason(repo, err), ...(err instanceof PolicyDeniedError ? { refused: true as const } : {}) };
  await withState(repo, (s) => {
    s.failures[projectId] = f;
  }).catch(() => {});
}

const exists = (p: string) => fsp.stat(p).then(() => true, () => false);

/** Whether the project's audit log holds the event `action` whose `details[key]` is `id`. */
async function hasEvent(repo: Repo, projectId: string, action: string, key: string, id: string): Promise<boolean> {
  const p = repo.getProject(projectId);
  const events = await AuditStore.read(join(repoLibrary(repo).root, ...p.folder.split("/"), "audit"));
  return events.some((e) => e?.action === action && (e.details as Record<string, unknown> | undefined)?.[key] === id);
}

/** The largest backup.json read of a backup: it lists every stored file by its id. */
const BACKUP_JSON_BYTES = 256 * 1024 * 1024;

/** What the log and the list say of a backup with a record in progress (`proofOf`). */
export interface BackupProof {
  finished: boolean | undefined;
  /** The log says that it was removed after it was made: pruned, or named by a destruction as one to remove. */
  removed: boolean;
  /** The log says that a destruction of data it held removed it. */
  destroyed: boolean;
  /** Its name: the listed one, else its record's, else the one in the log. */
  file?: string;
  sha256?: string;
  /** Its entry in the list. */
  listed?: BackupEntry;
}

/**
 * Package-internal (also move, FR-1142): whether the backup `id` was finished: yes when its project's audit log in the
 * library at `root` holds its `backup.create` event, or the list (`backups`) names it: a backup is listed only once it is
 * finished. `folder` is the project's; without it (the project is not listed here)
 * every folder in Projects/ that holds the project is looked at: a split leaves the moved one, with its log as it was then,
 * until the old copy is deleted. The log and the list go first: the record may be an older copy of itself (a synced
 * folder's), and so may either of them: one proof is enough. Without
 * any, certainly not when its own record (`op`) says so (the archive was never complete: no entry; or the commit never
 * began: `commits` false) and the log knows that it began (the decision that allowed it names it, or what refused it
 * later; or a line of it from that time cannot be read): a log that does not is an older copy, or is not here yet, and so may the record be. A record that names no file
 * is of a backup that had none. Nor where the archive has its own name alone, unless the log says that it was refused at its
 * commit, or the record that it was `renamed`. Undefined else: it cannot be told, and nothing of the backup may be removed. A log that cannot be
 * opened throws, unless the list names the backup.
 */
export async function proofOf(
  root: string,
  id: string,
  op: { projectId: string; at?: string; tmp?: string; file?: string; entry?: BackupEntry; commits?: boolean; renamed?: boolean },
  backups: readonly BackupEntry[],
  folder?: string,
): Promise<BackupProof> {
  let told: Record<string, unknown> | undefined;
  let removed = false;
  let destroyed = false;
  let begun = false;
  let refused = false;
  let unread: { err: unknown } | undefined;
  try {
    const dirs = folder !== undefined ? [join(root, ...folder.split("/"))] : (await projectFolders(root)).flatMap((f) => (f.projectId === op.projectId ? [f.dir] : []));
    for (const dir of dirs) {
      const events = await AuditStore.read(join(dir, "audit"));
      const m = makingOf(events, id, op.entry?.sha256);
      if (m) ({ last: told, removed, destroyed } = m);
      const own = events.filter((e) => e && e.action !== "backup.create" && (e.details as { backupId?: unknown } | undefined)?.backupId === id);
      // A line that cannot be read may name it, unless a later line is older than the backup.
      const last = events.reduce((n, e, i) => (e !== null && op.at !== undefined && e.at < op.at ? i : n), -1);
      begun ||= own.length > 0 || events.some((e, i) => e === null && i > last);
      refused ||= own.some((e) => (e!.details as { at?: unknown }).at === "commit");
    }
  } catch (err) {
    unread = { err };
  }
  const sha256 = op.entry?.sha256 ?? (typeof told?.sha256 === "string" ? told.sha256 : undefined);
  const same = backups.filter((b) => b.projectId === op.projectId && (sha256 === undefined ? b.file === op.file : b.sha256 === sha256));
  const listed = same.find((b) => b.file === op.file) ?? same[0];
  if (unread && !listed) throw unread.err;
  let finished: boolean | undefined = told || listed ? true : (op.tmp === undefined && op.file === undefined) || (begun && (!op.entry || op.commits === false)) ? false : undefined;
  if (finished === false && !refused && !op.renamed && op.file && !backups.some((b) => b.file === op.file)) {
    // Only a finished backup has its own name and no other (its temporary name goes after the commit): then the record and
    // the log are older copies. A disk that does not tell proves nothing.
    const [own, tmp] = [join(root, "Backups", op.file), op.tmp ? join(root, "Backups", op.tmp) : undefined];
    const alone = async () => (await isThere(own)) && !(tmp && (await isThere(tmp))) && (!op.entry || (await isOurs(own, undefined, op.entry.sha256)));
    if (await alone().catch(() => true)) finished = undefined;
  }
  const file = listed?.file ?? op.file ?? (typeof told?.file === "string" && isBackupFileName(told.file) ? told.file : undefined);
  return {
    finished,
    removed,
    destroyed,
    ...(file !== undefined ? { file } : {}),
    ...(sha256 ?? listed?.sha256 ? { sha256: sha256 ?? listed!.sha256 } : {}),
    ...(listed ? { listed } : {}),
  };
}

/** The folders in Projects/, each with the project it holds (undefined: that cannot be read). */
async function projectFolders(root: string): Promise<Array<{ dir: string; projectId: string | undefined }>> {
  const out: Array<{ dir: string; projectId: string | undefined }> = [];
  for (const e of await fsp.readdir(join(root, "Projects"), { withFileTypes: true })) {
    if (e.isDirectory()) out.push({ dir: join(root, "Projects", e.name), projectId: await folderProjectId(join(root, "Projects", e.name)) });
  }
  return out;
}

/**
 * What the log holds of the making of a backup, known by its id or its checksum: the details of its `backup.create`
 * events (one, and one more for each later name, FR-1142), the last of them, and whether the backup of that name was
 * removed after it (`destroyed`: by a destruction of data it held).
 */
function makingOf(events: ReadonlyArray<AuditEvent | null>, id: string | undefined, sha256: string | undefined): { all: Array<Record<string, unknown>>; last: Record<string, unknown>; removed: boolean; destroyed: boolean } | undefined {
  const all: Array<Record<string, unknown>> = [];
  let [removed, destroyed, taken] = [false, false, false];
  for (const e of events) {
    const d = (e?.details ?? {}) as Record<string, unknown>;
    const last = all.at(-1);
    if (e?.action === "backup.create" && ((id !== undefined && d.backupId === id) || (sha256 !== undefined && d.sha256 === sha256))) {
      all.push(d);
      removed = destroyed = taken = false;
    } else if (e?.action === "backup.create" && last && d.file === last.file) {
      taken = true; // another backup has the name from here on: what is said of the name is said of that one
    } else if (last && !taken && typeof last.file === "string") {
      const names = (v: unknown, name: string) => Array.isArray(v) && v.includes(name);
      if (d.op === "retention.destroy" && names(d.backupsToRemove, `Backups/${last.file}`)) removed = destroyed = true;
      else if (e?.action === "backup.prune" && names(d.files, last.file)) removed = true;
    }
  }
  return all.length ? { all, last: all.at(-1)!, removed, destroyed } : undefined;
}

/**
 * Package-internal (also move, FR-1142): whether the file at `abs` may be a backup of the project of `entry`, by the project it
 * names itself, or, sealed, by its key: false only when it names another. One that cannot be read may be, unless the caller
 * wants it proven (`orUnread` false).
 */
export async function mayBeBackupOf(abs: string, entry: BackupEntry, orUnread = true): Promise<boolean> {
  try {
    if (abs.endsWith(".enc")) return (entry.keyFile === undefined && orUnread) || (await readKeyId(abs)) === entry.keyFile?.keyId;
    const raw = await readArchiveEntry(abs, "backup.json", BACKUP_JSON_BYTES);
    const of = raw && (JSON.parse(raw.toString("utf8")) as { projectId?: unknown }).projectId;
    return typeof of === "string" ? of === entry.projectId : orUnread;
  } catch {
    return orUnread;
  }
}

/**
 * Package-internal (move, FR-1142): the whole archives under a temporary name that no record names (`recorded`: those that
 * records do), in the Backups folder of the library at `root`: each with its project, where it can be told, and its entry
 * in the list, where that names it by its checksum. Read only.
 */
export async function straysAt(root: string, recorded: ReadonlySet<string>, backups: readonly BackupEntry[]): Promise<Array<{ tmp: string; projectId: string; listed?: BackupEntry }>> {
  const dir = join(root, "Backups");
  const out: Array<{ tmp: string; projectId: string; listed?: BackupEntry }> = [];
  for (const tmp of (await fsp.readdir(dir).catch(() => [] as string[])).filter((n) => BACKUP_TEMP.test(n) && !recorded.has(n))) {
    const abs = join(dir, tmp);
    const sha256 = await sha256Of(abs).catch(() => undefined);
    const listed = backups.find((b) => sha256 !== undefined && b.sha256 === sha256 && typeof b.projectId === "string");
    const projectId = listed?.projectId ?? (await strayProjectAt(root, abs).catch(() => undefined));
    if (projectId !== undefined) out.push({ tmp, projectId, ...(listed ? { listed } : {}) });
  }
  return out;
}

/** The project of an archive: the one it names, or, sealed, the only one here that has its key (a restored copy has the same). */
async function strayProjectAt(root: string, abs: string): Promise<string | undefined> {
  if (!nameOfTemp(basename(abs)).endsWith(".enc")) {
    const raw = await readArchiveEntry(abs, "backup.json", BACKUP_JSON_BYTES);
    const of = raw && (JSON.parse(raw.toString("utf8")) as { projectId?: unknown }).projectId;
    return typeof of === "string" ? of : undefined;
  }
  const keyId = await readKeyId(abs);
  const own: string[] = [];
  for (const { dir, projectId } of await projectFolders(root)) {
    const key = JSON.parse(((await readMaybe(join(dir, "keys", "project-key.json"))) ?? Buffer.from("{}")).toString("utf8")) as { keyId?: unknown };
    if (projectId !== undefined && key.keyId === keyId) own.push(projectId);
  }
  return own.length === 1 ? own[0] : undefined;
}

const projectExists = (repo: Repo, projectId: string) => repo.listProjects().some((p) => p.id === projectId);

/** Runs `fn` in the manifest's queue (the manifest and the state are written there). */
function underManifestLock<T>(repo: Repo, fn: () => Promise<T>): Promise<T> {
  const dir = backupsDir(repo);
  const prev = manifestLocks.get(dir) ?? Promise.resolve();
  const run = prev.then(fn);
  manifestLocks.set(
    dir,
    run.catch(() => {}),
  );
  return run;
}

/**
 * Reserves a backup name not taken in Backups/ nor by another backup in progress (R138 b), and
 * records it (with the temp file, if given) in the backup's pending record, its manifest entry included
 * (FR-1142: a record whose two names differ is not read again, and the backup would be on no record).
 */
function reserveName(repo: Repo, backupId: string, wanted: string, tmp?: string): Promise<string> {
  const dir = backupsDir(repo);
  return underManifestLock(repo, async () => {
    const taken = await namesIn(dir);
    let out = wanted;
    await editStateNow(repo, dir, (s) => {
      const reserved = new Set(
        Object.entries(s.pending).flatMap(([id, op]) => (id !== backupId && op.kind === "create" && op.file ? [foldName(op.file)] : [])),
      );
      out = withCollisionSuffix(wanted, (n) => taken.has(foldName(n)) || reserved.has(foldName(n)));
      const p = s.pending[backupId];
      if (p?.kind === "create") Object.assign(p, { file: out, ...(tmp ? { tmp } : {}), ...(p.entry ? { entry: { ...p.entry, file: out } } : {}) });
    });
    return out;
  });
}

/**
 * Gives the finished temp file its backup name WITHOUT ever replacing a file (R138 b): a hard link
 * (fails if the name exists); where links are not supported, a rename checked under the manifest
 * queue (no other writer in this process; the library lock keeps other processes out). False: taken. `making`: the backup
 * that is being made of it.
 */
async function placeExclusive(repo: Repo, tmp: string, final: string, making?: string): Promise<boolean> {
  await holdLibrary(repoLibrary(repo)); // FR-1188, here and before the rename
  try {
    await fsp.link(tmp, final);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EEXIST") return false;
    if (!["EPERM", "ENOTSUP", "EOPNOTSUPP", "EXDEV", "ENOSYS", "EMLINK", "EACCES"].includes(code ?? "")) throw err;
  }
  return underManifestLock(repo, async () => {
    if (await fsp.lstat(final).then(() => true, () => false)) return false;
    // From here on the archive has only its own name, and is not finished yet: the record says so (FR-1142).
    if (making !== undefined)
      await editStateNow(repo, backupsDir(repo), (s) => {
        const p = s.pending[making];
        if (p?.kind === "create") p.renamed = true;
      });
    await holdLibrary(repoLibrary(repo));
    await fsp.rename(tmp, final);
    return true;
  });
}

/**
 * Gives an interrupted backup's archive, still there as its temp file, its backup name, and returns that name: the one
 * reserved for it, or, where another file has that (which stays as it is), the next free one, recorded first (FR-1142).
 */
async function giveName(repo: Repo, id: string, file: string, tmp: string): Promise<string> {
  const dir = backupsDir(repo);
  let name = file;
  if (!(await isOurs(join(dir, name), tmp, undefined))) {
    // Its name without a counter: the next free counter is given to that one.
    const wanted = file.replace(/ \(\d+\)(?=\.zip(?:\.enc)?$)/u, "");
    while (!(await placeExclusive(repo, tmp, join(dir, name)))) name = await reserveName(repo, id, wanted);
  }
  await fsp.rm(tmp, { force: true });
  return name;
}

/** What is at `path`; null only when nothing is there. A disk that does not answer throws: it says nothing (FR-1142). */
async function statMaybe(path: string) {
  try {
    return await fsp.stat(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/** The names in the folder, as written; none only where there is no folder. */
async function namesOf(dir: string): Promise<string[]> {
  try {
    return await fsp.readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}

/** Overwrites and removes the file at `path`; one that has another name too is never overwritten: only this name goes (FR-1142). */
async function shredOwn(path: string): Promise<void> {
  if (((await statMaybe(path))?.nlink ?? 1) > 1) await fsp.rm(path, { force: true });
  else await shredPath(path);
}

/**
 * Package-internal (also move, FR-1142): whether `final` is the backup's own file: the temp file's other name, or (temp gone)
 * the recorded bytes. Throws when the disk does not tell.
 */
export async function isOurs(final: string, tmp: string | undefined, sha256: string | undefined): Promise<boolean> {
  const f = await statMaybe(final);
  if (!f) return false;
  const t = tmp ? await statMaybe(tmp) : null;
  if (t) return t.ino === f.ino && t.dev === f.dev;
  return sha256 !== undefined && (await sha256Of(final)) === sha256;
}

/** Removes everything of an uncommitted backup: its backup name (only if it is ours) and its temp file. */
async function discardArchive(dir: string, op: { tmp?: string; file?: string; entry?: BackupEntry }): Promise<void> {
  const tmp = op.tmp ? join(dir, op.tmp) : undefined;
  if (op.file) {
    const final = join(dir, op.file);
    if (await isOurs(final, tmp, op.entry?.sha256)) {
      if (tmp && (await isThere(tmp))) await fsp.rm(final, { force: true });
      else await shredOwn(final);
    }
  }
  if (tmp) await shredOwn(tmp);
}

/**
 * Settles backups and prunes that were interrupted (a crash, or a failure this process could not
 * resolve), by what the audit log says (R125). Writable libraries only; each record is tried again
 * next time if settling it fails. Runs when a project opens or is unlocked and before every backup
 * operation.
 */
async function settlePending(repo: Repo): Promise<void> {
  if (!(await holdsLibrary(repoLibrary(repo)))) return;
  // R560 M1: not in a closed library (the interrupted record and its files are left for the next opening), unless the
  // close already waits for the caller; otherwise counted in the close's wait while it settles.
  await whileOpenOrWaited(repoLibrary(repo), () => settlePendingNow(repo));
}

function settlePendingNow(repo: Repo): Promise<void> {
  const dir = backupsDir(repo);
  const run = (settlings.get(dir) ?? Promise.resolve()).then(() => settleAll(repo));
  const tail = run.catch(() => {});
  settlings.set(dir, tail);
  void tail.then(() => {
    if (settlings.get(dir) === tail) settlings.delete(dir);
  });
  return run;
}

async function settleAll(repo: Repo): Promise<void> {
  await adoptStrays(repo).catch(() => {}); // tried again by the next backup operation or open
  const state = await readState(backupsDir(repo));
  for (const [id, op] of Object.entries(state.pending)) {
    if (activeOps.has(id)) continue;
    if (!(await holdsLibrary(repoLibrary(repo)))) return;
    try {
      if (op.kind === "create") await settleCreate(repo, id, op);
      else await settlePrune(repo, id, op);
    } catch {
      // stays pending: tried again by the next backup operation or open
    }
  }
}

/**
 * A backup whose `backup.create` event is in the audit log is finished: given its name (if the
 * crash came first), checked against the recorded sha256 (M2) and listed. One without it is not a
 * backup: its files are removed, and the project shows `backup-failed`. A finished one that got another name than its event
 * says is recorded once more under that name (`recovered`), before it is listed: what holds a destruction's list against
 * the log goes by the names there. A file under its name that is not the recorded archive (changed since, or another file
 * in its place) is neither listed nor removed: it stays, with the record, and a destruction finds it.
 * FR-1142: only when that is certain. Where it cannot be told, or the backup is finished and its project is not here (a
 * split took it), its archive and its record stay (this throws, so that it is looked at again), the archive under a
 * backup's name alone, where a destruction finds it: its own, or the next free one where another file has that. Of a
 * project that is not here an archive with only its temporary name keeps it (a split took it along by that name, and
 * "Delete the old copy" removes it by that name), and the record goes once nothing of the archive is left. An archive
 * with only its temporary name goes for good when the log says that its backup was removed since, or when it holds raw
 * data that was destroyed since.
 */
async function settleCreate(repo: Repo, id: string, op: Extract<PendingOp, { kind: "create" }>): Promise<"committed" | "dropped"> {
  const dir = backupsDir(repo);
  const known = projectExists(repo, op.projectId);
  const folder = known ? repo.getProject(op.projectId).folder : undefined;
  /** FR-1151: before anything of the archive is moved or removed. The looks before may have been slept through: then the rest is another's to settle. */
  const stillHeld = async () => {
    if (!(await holdsLibrary(repoLibrary(repo)))) throw new ReadOnlyLibraryError(repoLibrary(repo).readOnlyReason);
  };
  const backups = await withManifest(repo, async (m) => m.backups);
  const proofNow = () => proofOf(repoLibrary(repo).root, id, op, backups, folder);
  const tmp = op.tmp ? join(dir, op.tmp) : undefined;
  let proof = await proofNow();
  if (known && proof.finished !== true && !op.entry && tmp && (await isThere(tmp)) && (await strayIs(repo, op.tmp!)) === "torn") {
    // An archive is whole before it gets a backup's name: this one was never finished, whatever log is here.
    await stillHeld();
    await shredOwn(tmp);
    proof = await proofNow();
    if (!(op.file && (await isThere(join(dir, op.file))))) proof.finished ??= false;
  }
  const { finished, removed, destroyed, file, sha256, listed } = proof;
  // Its entry can only be read from the archive, which is sealed: once its project is unlocked (the file is not read before).
  if (known && finished === true && !op.entry && !listed && repo.getProject(op.projectId).encryption.enabled && !repo.isUnlocked(op.projectId)) {
    throw new Error("the finished backup cannot be read now: it stays");
  }
  const at = repoClock(repo)().toISOString();
  const drop = (reason?: string) =>
    withState(repo, (s) => {
      if (known && reason !== undefined) s.failures[op.projectId] = { at, reason };
      delete s.pending[id];
    });
  const seenOf = (st: { size: number; mtimeMs: number; ctimeMs: number }) => `${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
  /** Whether the file of that name is the recorded archive (one already seen to be another is not read again). */
  const holds = async (name: string): Promise<boolean> => {
    const st = await statMaybe(join(dir, name));
    return !!st?.isFile() && sha256 !== undefined && op.changed !== seenOf(st) && (await sha256Of(join(dir, name))) === sha256;
  };
  // The name that has the archive whole. The list may name an earlier one, which another file has now, and the record a later one, or none.
  let whole: string | undefined;
  let left = tmp !== undefined && (await isThere(tmp));
  if (finished === true || (finished === undefined && left)) {
    const other = left ? await otherName(dir, op.tmp!) : undefined;
    for (const name of new Set([listed?.file, op.file, file, other])) if (name !== undefined && whole === undefined && (await holds(name))) whole = name;
  }
  if (whole !== undefined && left) {
    await stillHeld();
    await discardTemp(dir, op.tmp!);
    left = false;
  }
  if (listed && left && (await sha256Of(tmp!)) !== listed.sha256) {
    // Not the listed archive. One that was cut off is no backup, and would stop every destruction (unresolvedBackupsOf); one of
    // its full length is damaged, may be all that is left, and stays.
    if (!known || (await fsp.stat(tmp!)).size >= listed.bytes || (await strayIs(repo, op.tmp!)) !== "torn") throw new Error("the listed backup's archive is not there as listed: what is there stays");
    await stillHeld();
    await discardTemp(dir, op.tmp!);
    left = false;
  }
  if (listed && !left && (whole === undefined || whole === listed.file)) {
    // Listed, so finished and settled before, whatever this record says (an older copy of it, FR-1142).
    await withState(repo, (s) => {
      s.owners[listed.file] = op.projectId;
      const failure = s.failures[op.projectId];
      if (failure && failure.at <= op.at) delete s.failures[op.projectId]; // a backup succeeded since
      delete s.pending[id];
    });
    return "committed";
  }
  if (known && whole !== undefined && (destroyed || (await holdsDestroyed(repo, op.projectId, op.entry ?? listed, join(dir, whole))))) {
    // Its file came back after data in it was destroyed: not offered as a backup again, and not removed here either. The
    // record keeps it among those that a destruction looks at, and it is not read again.
    const [back, seen] = [whole, seenOf(await fsp.stat(join(dir, whole)))];
    await withState(repo, (s) => {
      const p = s.pending[id];
      if (p?.kind === "create") Object.assign(p, { file: back, changed: seen });
    });
    throw new Error("the backup holds data destroyed since: it stays, unlisted");
  }
  if (known && finished !== false && whole === undefined) {
    if (left ? removed || (await holdsDestroyed(repo, op.projectId, op.entry ?? listed, tmp!)) : removed && !(file !== undefined && (await isThere(join(dir, file))))) {
      await stillHeld();
      if (left) await discardTemp(dir, op.tmp!);
      await drop();
      return "dropped";
    }
  }
  if (known && finished === true && file && sha256) {
    await stillHeld();
    const name = whole ?? (left ? await giveName(repo, id, file, tmp!) : file);
    const final = join(dir, name);
    if (!(await isThere(final))) {
      await drop(op.changed ? undefined : BACKUP_MISSING);
      return "dropped";
    }
    if (whole === undefined && !(await holds(name))) {
      // Never listed as a backup (it would not restore), and never removed: it may be another file.
      const seen = seenOf(await fsp.stat(final));
      if (op.changed !== seen) {
        await withState(repo, (s) => {
          if (!op.changed) s.failures[op.projectId] = { at, reason: BACKUP_MISSING };
          const p = s.pending[id];
          if (p?.kind === "create") p.changed = seen;
        });
      }
      throw new Error("the file under the backup's name is not the recorded archive: it stays");
    }
    // A record from before the archive was complete has no entry: it is read from the archive (once its project is unlocked).
    const from = op.entry ?? listed ?? (await readEntry(repo, name));
    if (!from || from.projectId !== op.projectId) throw new Error("the finished backup cannot be read now: it stays");
    const entry = { ...from, file: name };
    if (!makingOf(await AuditStore.read(join(repoLibrary(repo).root, ...folder!.split("/"), "audit")), id, sha256)?.all.some((d) => d.file === name)) {
      await appendLibraryEvent(repo, op.projectId, "backup.create", { backupId: id, file: name, sha256: entry.sha256, bytes: entry.bytes, encrypted: entry.encrypted, files: entry.files, recovered: true });
    }
    await withManifest(repo, async (m) => {
      if (listed && listed.file !== name) m.backups = m.backups.filter((b) => b.file !== listed.file || b.sha256 !== sha256);
      list(m, entry);
    });
    await withState(repo, (s) => {
      s.owners[name] = op.projectId;
      const failure = s.failures[op.projectId];
      if (failure && (failure.at <= op.at || failure.reason === BACKUP_MISSING || failure.reason === BACKUP_INTERRUPTED)) delete s.failures[op.projectId]; // a backup succeeded since
      delete s.pending[id];
    });
    return "committed";
  }
  if (finished !== false) {
    const final = file ? join(dir, file) : undefined;
    if (left && final) {
      if (known) {
        const twice = (await isThere(final)) && !(await isOurs(final, tmp, undefined)) && (await sha256Of(final)) === (await sha256Of(tmp!));
        await stillHeld();
        if (twice) await discardTemp(dir, op.tmp!); // the same bytes stand under its name already
        else await giveName(repo, id, file!, tmp!);
      }
      else if (await isOurs(final, tmp, undefined)) await fsp.rm(tmp!, { force: true });
    }
    const there = (final !== undefined && (await isThere(final))) || (tmp !== undefined && (await isThere(tmp)));
    if (known || there) throw new Error("the backup may be finished: it stays");
  }
  await stillHeld();
  await discardArchive(dir, op);
  // Nothing to say where a backup of the project was made since, and is there.
  const since = await Promise.all(backups.filter((b) => b.projectId === op.projectId && b.createdAt >= op.at).map((b) => isThere(join(dir, b.file))));
  await drop(since.includes(true) ? undefined : BACKUP_INTERRUPTED);
  return "dropped";
}

/** Whether the archive at `abs` (its entry, where it is recorded) holds raw data of the project that was destroyed. */
async function holdsDestroyed(repo: Repo, projectId: string, entry: BackupEntry | undefined, abs: string): Promise<boolean> {
  const destroyed = await destroyedAssetIds(repo, projectId);
  if (!destroyed.size) return false;
  const b = entry?.assets ? entry : await archiveEntry(repo, abs, nameOfTemp(basename(abs)));
  // Also what it calls absent: its bytes may be packed under another name (FR-1069).
  return b.assets !== undefined && mayHoldDestroyed(b, destroyed);
}

/** FR-1142: whether the split that this library is left from took the project away, by library.json (its folder here may be gone). */
async function takenBySplit(repo: Repo, projectId: string): Promise<boolean> {
  const meta = JSON.parse(await fsp.readFile(join(repoLibrary(repo).root, "library.json"), "utf8")) as Partial<LibraryJson>;
  return meta.splitFrom !== undefined && meta.movedAway?.includes(movedAwayKey(meta.splitFrom, { project: projectId })) === true;
}

/**
 * Removed files of an interrupted prune whose `backup.prune` event is missing are recorded now (`recovered`). FR-1142: of a
 * project that is not shown, they wait until it is again (this throws), unless a split took it: its record went along.
 */
async function settlePrune(repo: Repo, id: string, op: Extract<PendingOp, { kind: "prune" }>): Promise<void> {
  const dir = backupsDir(repo);
  const gone: string[] = [];
  for (const f of op.files) if (f === basename(f) && !(await exists(join(dir, f)))) gone.push(f);
  const known = projectExists(repo, op.projectId);
  if (gone.length && !known && !(await takenBySplit(repo, op.projectId))) throw new Error("the project is not shown: the entry waits");
  if (gone.length && known && !(await hasEvent(repo, op.projectId, "backup.prune", "pruneId", id))) {
    try {
      await appendLibraryEvent(repo, op.projectId, "backup.prune", { pruneId: id, files: gone, keep: op.keep, recovered: true });
    } catch (err) {
      await withState(repo, (s) => {
        const p = s.pending[id];
        if (p?.kind === "prune") p.auditFailed = true;
      });
      throw err;
    }
  }
  await withState(repo, (s) => {
    delete s.pending[id];
  });
}

/** Every kind of storage the Backups folder may be on (R125): its path and real path; an uncertain kind as every plausible one. */
async function backupDestinations(dir: string, env: LocationEnv): Promise<NonNullable<PolicyRequest["backup"]>["destinations"]> {
  const { destinations } = await locate(dir, env);
  return candidates(destinations).map(({ loc, guessed }) => ({
    destination: loc.kind,
    ...(loc.cloudFolderId ? { cloudFolderId: loc.cloudFolderId } : {}),
    ...(guessed ? { uncertain: true } : {}),
  }));
}

export interface BackupOptions {
  /** How many of the project's backups to keep (default: the project's setting, else 10). */
  keep?: number;
  /** False: no pruning after the backup (retention). */
  prune?: boolean;
  /** Where things are on this machine, to classify the library's folder (default: probed). */
  locationEnv?: LocationEnv;
  /**
   * R551 I2: the closing signal of the library's session (the service's). Once it is aborted the backup stops at its
   * next step, as when the library itself is closed: BackupCancelledError, nothing kept, nothing recorded.
   */
  signal?: AbortSignal;
}

/** The commit could not be appended (as opposed to a refusal or a discard at the commit point). */
class CommitAppendError extends Error {
  constructor(
    /** Nothing of the entry is in the log: it is as long as before (FR-1142). */
    readonly takenBack: boolean,
    options: { cause: unknown },
  ) {
    super("append failed", options);
  }
}

/** The length of the audit log in the folder `dir`, in bytes (undefined: it cannot be told). */
async function logBytes(dir: string): Promise<number | undefined> {
  try {
    let bytes = 0;
    for (const n of await auditSegments(dir)) bytes += (await fsp.stat(join(dir, n))).size;
    return bytes;
  } catch {
    return undefined;
  }
}

/**
 * Backs up the project to Backups/ and prunes its older backups to the newest `keep`
 * (default: the project's setting, else 10). Governed and audited (R125, R138; see the top of this
 * file): a refusal throws PolicyDeniedError and creates nothing. One at a time per project, with
 * pruning, restore and destruction (the maintenance lock). A failure or refusal is recorded as the
 * project's warning `backup-failed` (and thrown).
 */
export function backupProject(repo: Repo, projectId: string, opts: BackupOptions = {}): Promise<BackupResult> {
  return withProjectMaintenance(repo, projectId, (hold) => backupLocked(repo, projectId, opts, hold));
}

function backupLocked(repo: Repo, projectId: string, opts: BackupOptions, hold: MaintenanceHold): Promise<BackupResult> {
  const lib = repoLibrary(repo);
  return inFlight(lib, () => backupRun(repo, projectId, opts, hold, lib));
}

async function backupRun(repo: Repo, projectId: string, opts: BackupOptions, hold: MaintenanceHold, lib: Library): Promise<BackupResult> {
  // R551 I2: between its steps, up to its commit point, the backup stops once its library is closed or its session
  // closing (nothing is written by this check itself; what was written is taken back below).
  const projectName = repo.getProject(projectId).name;
  const cut = () => isClosed(lib) || opts.signal?.aborted === true;
  const step = () => {
    if (cut()) throw new BackupCancelledError(projectName);
  };
  step();
  const dir = backupsDir(repo);
  if (lib.mode === "read-write" && !(await holdsLibrary(lib))) throw new ReadOnlyLibraryError(lib.readOnlyReason);
  await makeBackupsDir(dir);
  await settlePending(repo);
  await sweepTemps(repo);
  const tz = repoTz(repo);
  const warnings: string[] = [];
  const backupId = newId();
  /** Set at the commit point: from there on the backup is made, whatever happens to its listing (FR-1142). */
  let made: { entry: BackupEntry; project: Project; absent: string[] } | undefined;
  /** FR-1069: this backup may not be a whole one, so no older backup is removed in this run. */
  let doubtful = false;
  /** The pending record exists. */
  let recorded = false;
  /** There was no state file before this backup's pending record (R560 M4). */
  let stateWasAbsent = false;
  /** The commit could not be confirmed either way: the pending record stays for the audit log to decide. */
  let undecided = false;
  const temps: string[] = [];
  try {
    step();
    if (backupSeams.failBackup) throw new Error("simulated backup failure");
    const destinations = await backupDestinations(dir, opts.locationEnv ?? (await defaultLocationEnv()));
    const request = { action: "backup" as const, backup: { destinations } };
    const entity = { type: "project" as const, id: projectId };
    // Recorded first, so an interruption from here on is settled (and shown) later.
    activeOps.add(backupId);
    stateWasAbsent = !(await exists(join(dir, BACKUPS_STATE)));
    await withState(repo, (s) => {
      s.pending[backupId] = { kind: "create", projectId, at: repoClock(repo)().toISOString() };
    });
    recorded = true;
    // 1. The decision, audited either way (a deny is audited and thrown by authorizeProcessing).
    const decision = await authorizeProcessing(repo, projectId, request, { op: "backup.create", entity, auditAllow: { details: { backupId } } });
    const mustSeal = decision.result === "allow_with_conditions" && decision.conditions.some((c) => c.type === "encrypt");
    crashPoint("after-decision");
    step();

    // 2. The zip, complete and fsynced under its temp name; the backup name reserved.
    let result: { snap: Snapshot; tmp: string; sha256: string; bytes: number; name: string; wanted: string } | undefined;
    for (let attempt = 0; attempt < 2 && !result; attempt++) {
      const snap = await snapshot(repo, projectId);
      try {
        // Never an unsealed backup of a project whose rules require encryption (the engine's condition).
        if (mustSeal && !snap.key) throw new PolicyDeniedError(GOVERNANCE_NEEDS_ENCRYPTION_REASON, "backup");
        await backupSeams.afterSnapshot?.();
        step();
        let wanted = datedFileName(`${snap.project.name} - backup`, new Date(snap.at), "zip", tz);
        if (snap.key) wanted = `${wanted}.enc`;
        const tmp = join(dir, `${wanted}.tmp-${randomBytes(6).toString("hex")}`);
        activeTemps.add(tmp);
        temps.push(tmp);
        const name = await reserveName(repo, backupId, wanted, basename(tmp));
        try {
          const header = { formatVersion: 1, projectId, projectName: snap.project.name, createdAt: snap.at, encrypted: !!snap.key, auditHead: snap.head, files: snap.files.length, assets: snap.assets, absent: snap.absent };
          const r = await writeZip(tmp, snap, header, step);
          if (await changedSince(snap.files)) {
            if (attempt === 0) {
              await shredPath(tmp);
              activeTemps.delete(tmp);
              continue;
            }
            doubtful = true;
            warnings.push("Some files changed while the backup was made, twice; this backup may not be one consistent state.");
          }
          result = { snap, tmp, name, wanted, ...r };
        } catch (err) {
          if (err instanceof SimulatedCrash) throw err;
          await shredPath(tmp).catch(() => {});
          activeTemps.delete(tmp);
          if (cutByClose(err)) throw err;
          // A file that changed size or went away while it was read: start again once.
          if (attempt === 0 && (await changedSince(snap.files))) continue;
          throw err;
        }
      } finally {
        snap.key?.key.fill(0);
      }
    }
    if (!result) throw new Error("the project kept changing while it was backed up");
    crashPoint("after-zip");
    const { snap } = result;
    const entryOf = (file: string): BackupEntry => ({
      file,
      projectId,
      createdAt: snap.at,
      sha256: result.sha256,
      bytes: result.bytes,
      encrypted: !!snap.key,
      files: snap.files.length,
      auditHead: snap.head,
      assets: snap.assets,
      absent: snap.absent,
      ...(snap.keyFile ? { keyFile: snap.keyFile } : {}),
    });
    await withState(repo, (s) => {
      const p = s.pending[backupId];
      if (p?.kind === "create") Object.assign(p, { tmp: basename(result.tmp), file: result.name, entry: entryOf(result.name), commits: false });
    });
    await backupSeams.beforeCommit?.(hold);
    step();

    // 3. Its name, never over an existing file (a taken name gets the next counter), then the
    // bytes under that name checked against what was recorded (R138 b).
    let name = result.name;
    while (!(await placeExclusive(repo, result.tmp, join(dir, name), backupId))) {
      name = await reserveName(repo, backupId, result.wanted);
      await withState(repo, (s) => {
        const p = s.pending[backupId];
        if (p?.kind === "create") Object.assign(p, { file: name, entry: entryOf(name) });
      });
    }
    const entry = entryOf(name);
    const final = join(dir, name);
    /** The attempt, so a refusal or a discard can be matched to its allow decision (N4). */
    const attempt = { op: "backup.create", backupId, file: name, at: "commit" };
    if ((await sha256Of(final)) !== result.sha256) {
      await withProjectQueue(repo, projectId, (ctx) => ctx.record("backup.discarded", { result: "deny", reason: CHANGED_ON_DISK }, attempt)).catch(() => {});
      throw new BackupDiscardedError(CHANGED_ON_DISK);
    }
    crashPoint("before-commit");
    step();

    // 4. The commit point, in one write-queue turn (R138 c, d): the decision again, against the
    // governance in force now (a deny is audited, with this attempt's id and name, and thrown); no
    // raw data destroyed since the snapshot (else audited as discarded); then the `backup.create` event.
    await withProjectQueue(repo, projectId, async (ctx) => {
      try {
        await ctx.decide(request, { op: "backup.create", entity, unaudited: true });
      } catch (err) {
        if (err instanceof PolicyDeniedError) await ctx.record("backup", { result: "deny", reason: err.reason }, attempt);
        throw err;
      }
      const destroyed = await destroyedAssetIds(repo, projectId);
      if ([...snap.assets, ...snap.absent].some((id) => destroyed.has(id))) {
        await ctx.record("backup.discarded", { result: "deny", reason: DESTROYED_MEANWHILE }, attempt);
        throw new BackupDiscardedError(DESTROYED_MEANWHILE);
      }
      // FR-1142: from here on only the log can tell, so the record says so first.
      await withState(repo, (s) => {
        const p = s.pending[backupId];
        if (p?.kind === "create") p.commits = true;
      });
      crashPoint("at-commit");
      const log = join(ctx.root, ...ctx.rel.split("/"), "audit");
      const before = await logBytes(log);
      try {
        await ctx.audit("backup.create", { backupId, file: name, sha256: result.sha256, bytes: result.bytes, encrypted: !!snap.key, files: snap.files.length });
      } catch (err) {
        throw new CommitAppendError(before !== undefined && (await logBytes(log)) === before, { cause: err });
      }
    }).catch(async (err: unknown) => {
      if (!(err instanceof CommitAppendError)) throw err;
      // Certainly not written: the backup is not kept, whatever the rest of the log says (FR-1142).
      if (err.takenBack) {
        await withState(repo, (s) => {
          const p = s.pending[backupId];
          if (p?.kind === "create") p.commits = false;
        }).catch(() => {});
        throw new BackupNotRecordedError({ cause: err.cause });
      }
      // Else the audit log decides: the event may have been written after all.
      activeTemps.delete(result.tmp);
      const outcome = await settleCreate(repo, backupId, { kind: "create", projectId, at: snap.at, tmp: basename(result.tmp), file: name, entry, commits: true }).catch(() => "unsettled" as const);
      if (outcome === "unsettled") undecided = true;
      if (outcome !== "committed") throw new BackupNotRecordedError({ cause: err.cause });
    });
    made = { project: snap.project, entry, absent: snap.absent };
    crashPoint("after-commit");

    // 5. The temp name goes; the manifest lists it.
    try {
      if ((await exists(result.tmp)) && (await isOurs(final, result.tmp, undefined))) await fsp.rm(result.tmp, { force: true });
    } finally {
      activeTemps.delete(result.tmp);
    }
    crashPoint("before-manifest");
    await withManifest(repo, async (m) => {
      const last = newestFirst(m.backups.filter((b) => b.projectId === projectId && b.file !== entry.file))[0];
      if (last && mayHold(last, snap.absent)) doubtful = true;
      list(m, entry);
    });
    await withState(repo, (s) => {
      s.owners[entry.file] = projectId;
      delete s.failures[projectId];
      delete s.pending[backupId];
    });
  } catch (err) {
    if (err instanceof SimulatedCrash) throw err; // tests: the process "died" here
    // FR-1142: committed, but it could not be listed (a full disk, a refused write): it is made. Its archive and its record
    // stay, and the next backup operation or opening lists it; the older backups are left for the next backup.
    if (made) return { path: join(dir, made.entry.file), sha256: made.entry.sha256, bytes: made.entry.bytes, pruned: [], warnings };
    // FR-1188: nor in a library that may be another computer's by now: its opening settles this backup, as after a crash.
    if (recorded && !undecided && (await holdsLibrary(lib))) {
      // Nothing was committed: anything left of it goes.
      const p = (await readState(dir)).pending[backupId];
      // Not all of it could go: the record stays, and the next backup operation or opening goes on by what the log says (FR-1142).
      const gone = p?.kind !== "create" || (await discardArchive(dir, p).then(() => true, () => false));
      // R560 M4: cut by the close where there was no state file before: none is left.
      if (gone) await withState(
        repo,
        (s) => {
          delete s.pending[backupId];
        },
        { dropIfEmpty: stateWasAbsent && cutByClose(err) },
      ).catch(() => {});
    }
    // R551 I2: cut by a close: neither a success nor a failure is recorded; whoever asked reads the one sentence.
    if (cutByClose(err)) throw err instanceof BackupCancelledError ? err : new BackupCancelledError(projectName);
    await recordFailure(repo, projectId, err);
    throw err;
  } finally {
    activeOps.delete(backupId);
    for (const t of temps) activeTemps.delete(t);
  }
  let pruned: string[] = [];
  // R551 I2: the backup is made and recorded; with the library closing, its older backups are left for the next one.
  if (opts.prune !== false && !doubtful && !cut()) {
    try {
      pruned = await pruneLocked(repo, projectId, opts.keep ?? made.project.backups?.keep ?? DEFAULT_KEEP, made.absent);
    } catch (err) {
      // The backup itself is made and recorded; a removal that could not be recorded is said, not hidden.
      if (!(err instanceof PruneNotRecordedError)) throw err;
      pruned = err.removed;
      warnings.push(err.message);
    }
  }
  return { path: join(dir, made.entry.file), sha256: made.entry.sha256, bytes: made.entry.bytes, pruned, warnings };
}

/** Ids of the project's destroyed assets (retention). */
async function destroyedAssetIds(repo: Repo, projectId: string): Promise<Set<string>> {
  const out = new Set<string>();
  for (const id of repo.listSourceIds(projectId)) {
    const sf = await repo.getSource(projectId, id);
    for (const a of sf.assets) if (a.status === "destroyed") out.add(a.id);
  }
  return out;
}

/**
 * Removes the project's backups beyond the newest `keep`: by the manifest's project id, backup-named
 * files only; a plain delete (R91). Audited by file name: one `backup.prune` event per run that
 * removed anything (R125). If that event cannot be written, the files stay removed and
 * PruneNotRecordedError is thrown; the removal is recorded later. Holds the maintenance lock (R138).
 */
export function pruneBackups(repo: Repo, projectId: string, keep: number): Promise<string[]> {
  if (!Number.isInteger(keep) || keep < 1) return Promise.reject(new TypeError("keep must be a whole number of at least 1"));
  return withProjectMaintenance(repo, projectId, () => pruneLocked(repo, projectId, keep));
}

/** Package-internal (retention): a backup made under the hold the caller's own section has on the project. */
export function backupProjectHeld(repo: Repo, hold: MaintenanceHold, projectId: string, opts: BackupOptions = {}): Promise<BackupResult> {
  return withProjectMaintenance(repo, projectId, (h) => backupLocked(repo, projectId, opts, h), hold);
}

/** Package-internal (retention): pruning under the hold the caller's own section has on the project. */
export function pruneBackupsHeld(repo: Repo, hold: MaintenanceHold, projectId: string, keep: number): Promise<string[]> {
  if (!Number.isInteger(keep) || keep < 1) return Promise.reject(new TypeError("keep must be a whole number of at least 1"));
  return withProjectMaintenance(repo, projectId, () => pruneLocked(repo, projectId, keep), hold);
}

const newestFirst = (backups: BackupEntry[]): BackupEntry[] => backups.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));

/** The stored files of the project that are not here now; undefined when that cannot be told (the project is locked, a record cannot be read). */
const absentNow = (repo: Repo, projectId: string): Promise<string[] | undefined> =>
  withProjectQueue(repo, projectId, async (ctx) => (await storedAssetIds(repo, projectId, ctx.rel, await filesOf(join(ctx.root, ...ctx.rel.split("/"))))).absent).catch(() => undefined);

/**
 * `missing` (FR-1069): the stored files that are not here (as the backup just made found them; else looked for now). For
 * each of them the newest backup that holds it is never removed, however old it is; the others go as always. So a
 * project that has lacked a file for a long time keeps `keep` backups and those few. A backup from before absent files
 * were noted may name one it does not hold: it stays, and so do the older ones up to the first that surely holds the file
 * (there are never more of those than there were then). When it cannot be told which files are missing, nothing goes.
 */
async function pruneLocked(repo: Repo, projectId: string, keep: number, missing?: readonly string[]): Promise<string[]> {
  const dir = backupsDir(repo);
  // Never in a library this computer does not hold for writing (R154 e): nothing is removed or noted.
  const lib = repoLibrary(repo);
  if (lib.mode !== "read-write") throw new ReadOnlyLibraryError(lib.readOnlyReason);
  if (isClosed(lib)) throw new LibraryClosedError(); // R551 I2: nothing removed from a closed library
  await settlePending(repo);
  const absent = missing ?? (await absentNow(repo, projectId));
  if (!absent) return [];
  const stillHeld = async () => {
    if (!(await holdsLibrary(lib))) throw new ReadOnlyLibraryError(lib.readOnlyReason); // FR-1151
  };
  await stillHeld();
  const pruneId = newId();
  activeOps.add(pruneId);
  try {
    const removed = await withManifest(repo, async (m) => {
      const mine = m.backups.filter((b) => b.projectId === projectId && BACKUP_NAME.test(b.file) && b.file === basename(b.file));
      newestFirst(mine);
      const last = new Set<BackupEntry>();
      for (const id of absent) {
        for (const b of mine) {
          if (!mayHold(b, [id])) continue;
          last.add(b);
          if (Array.isArray(b.assets) && Array.isArray(b.absent)) break;
        }
      }
      const doomed = mine.slice(keep).filter((b) => !last.has(b)).map((b) => b.file);
      const out: string[] = [];
      if (!doomed.length) return out;
      // Recorded before the first removal, so a crash cannot lose the record of it.
      await editStateNow(repo, dir, (s) => {
        s.pending[pruneId] = { kind: "prune", projectId, at: repoClock(repo)().toISOString(), files: doomed, keep };
      });
      try {
        for (const f of doomed) {
          await stillHeld();
          await fsp.rm(join(dir, f), { force: true });
          out.push(f);
        }
      } finally {
        m.backups = m.backups.filter((b) => !(b.projectId === projectId && out.includes(b.file)));
      }
      return out;
    });
    if (!removed.length) return removed;
    crashPoint("before-prune-audit");
    await backupSeams.beforePruneAudit?.();
    try {
      await appendLibraryEvent(repo, projectId, "backup.prune", { pruneId, files: removed, keep });
    } catch (err) {
      await withState(repo, (s) => {
        const p = s.pending[pruneId];
        if (p?.kind === "prune") Object.assign(p, { files: removed, auditFailed: true });
      }).catch(() => {});
      throw new PruneNotRecordedError(removed, { cause: err });
    }
    await withState(repo, (s) => {
      delete s.pending[pruneId];
    });
    return removed;
  } finally {
    activeOps.delete(pruneId);
  }
}


/**
 * Package-internal (retention, R147): removes backups named on a destruction's list (decided at the
 * destruction and recorded in the audit log), one by one, the manifest updated after each. A file
 * that is there is overwritten and removed (`removed`). One that is not there is `gone`: the app did
 * not remove it. Either way the manifest lists it no longer. A failure does not stop the others.
 * Only plain names of the backup pattern, inside Backups/, are ever touched. With `expect` (name →
 * sha256, for a list inherited through a restore, R175) a file is removed only when its bytes are
 * those: one of another content is `other` and is left alone, with its manifest entry. With `step`, it is called
 * before each file; what it throws ends the removals there (R554: the library's close), the ones made standing.
 */
export async function removeHoldingBackups(
  repo: Repo,
  files: string[],
  expect?: ReadonlyMap<string, string>,
  step?: () => void,
): Promise<{ removed: string[]; gone: string[]; other: string[]; failed: Array<{ file: string; error: unknown }> }> {
  const dir = backupsDir(repo);
  const removed: string[] = [];
  const gone: string[] = [];
  const other: string[] = [];
  const failed: Array<{ file: string; error: unknown }> = [];
  for (const f of files) {
    // R554: before each removal (never in the middle of one), the caller's step may stop the rest by throwing.
    step?.();
    if (!isBackupFileName(f) || (expect && !expect.has(f))) {
      failed.push({ file: f, error: new Error(isBackupFileName(f) ? "the making of this backup is not on record" : "this is not the name of a backup") });
      continue;
    }
    try {
      await withManifest(repo, async (m) => {
        const abs = join(dir, f);
        const present = await isThere(abs);
        // Another file under this name: not the backup that was meant. Left alone, with its manifest entry.
        if (present && expect && (await sha256Of(abs)) !== expect.get(f)) {
          other.push(f);
          return;
        }
        await holdLibrary(repoLibrary(repo)); // FR-1188
        if (present) await shredPath(abs);
        forget(m, f);
        (present ? removed : gone).push(f);
      });
    } catch (error) {
      // The others are still tried; each failure is reported with its file (N1).
      failed.push({ file: f, error });
    }
  }
  return { removed, gone, other, failed };
}

/** Package-internal (retention, R147): clears the manifest entries of backups that are no longer in Backups/ (and only of those). */
export async function forgetMissingBackups(repo: Repo, files: string[]): Promise<void> {
  const dir = backupsDir(repo);
  const names = files.filter(isBackupFileName);
  if (!names.length) return;
  await withManifest(repo, async (m) => {
    for (const f of names) if (!(await isThere(join(dir, f)))) forget(m, f);
  });
}

/**
 * Package-internal (move, R772 M1): after "Delete the old copy" of a split move removed `files` (moved projects' backups)
 * from this library's Backups/, this library — the one that stayed, open here — forgets them through its own writer: their
 * manifest entries, only where the file is really absent (forgetMissingBackups), and the state's notes of `projectIds`
 * (failures, destruction notes and problems, retries, old copies' notes), only of projects this library does not hold.
 * Owners are kept, as a prune keeps them. In a library this computer does not hold for writing, nothing is written.
 */
export async function forgetMovedAwayBackups(repo: Repo, files: string[], projectIds: string[]): Promise<void> {
  if (repoLibrary(repo).mode !== "read-write") return;
  await forgetMissingBackups(repo, files);
  await forgetNotesOfProjectsAway(repo, projectIds);
}

/** The state's notes of `projectIds` (failures, destruction notes and problems, retries, old copies' notes), only of projects this library does not hold. */
async function forgetNotesOfProjectsAway(repo: Repo, projectIds: string[]): Promise<void> {
  const here = new Set(repo.listProjects().map((p) => p.id));
  const gone = projectIds.filter((id) => !here.has(id));
  const isGone = (k: string) => gone.includes(k);
  const isGoneRetry = (k: string) => gone.some((id) => k.startsWith(`${id}:`));
  const has = (s: BackupState) =>
    [s.failures, s.undestroyed, s.destructionProblems, s.oldCopiesUndestroyed].some((x) => Object.keys(x).some(isGone)) || Object.keys(s.retries).some(isGoneRetry);
  if (!gone.length || !has(await readState(backupsDir(repo)))) return;
  await withState(repo, (s) => {
    for (const x of [s.failures, s.undestroyed, s.destructionProblems, s.oldCopiesUndestroyed]) for (const k of Object.keys(x)) if (isGone(k)) delete x[k];
    for (const k of Object.keys(s.retries)) if (isGoneRetry(k)) delete s.retries[k];
  });
}

/**
 * FR-799: the record a split move's "Delete the old copy" leaves in the Backups folder of the library that stayed, of the
 * moved backups it removes there: their file names (already in the manifest; never a path) and the moved projects' ids
 * (already in the state file beside it; never a project's name). Written before any of them is removed; the library's
 * next writable opening forgets those of them that are gone, through its own writers, then removes the record
 * (forgetRecordedMovedAwayBackups).
 */
export const MOVED_AWAY_RECORD = "backups-moved-away.json";

type MovedAwayRecord =
  | { state: "absent" }
  | { state: "unreadable" }
  | { state: "not-a-file" }
  | { state: "invalid" }
  | { state: "valid"; names: string[]; projects: string[]; raw: string };

/** R799 3: a record larger than this is not one the app wrote (invalid). */
const MOVED_AWAY_RECORD_MAX_BYTES = 1024 * 1024;
/** R799 3: a name with a control character (NUL included) is not a valid name: skipped. */
const CONTROL_CHARACTER = /\p{Cc}/u;

/**
 * The record in `dir`: valid (format 1, every name a backup's file name, names with a control character skipped; the
 * moved projects' ids, none for a record in the old form, which has no such field), invalid (torn, foreign, larger than
 * 1 MB, or with ids that are not a list of non-empty strings without control characters), absent, unreadable (cannot
 * tell), or not a file.
 * R799 3: something by that name that is not a file (a folder, a link) is not the app's: it is ignored and LEFT
 * (never read, never removed: the app never removes a folder it did not make), and nothing is forgotten.
 */
async function readMovedAwayRecord(dir: string): Promise<MovedAwayRecord> {
  const path = join(dir, MOVED_AWAY_RECORD);
  let raw: Buffer | null;
  try {
    const st = await fsp.lstat(path);
    if (!st.isFile()) return { state: "not-a-file" };
    if (st.size > MOVED_AWAY_RECORD_MAX_BYTES) return { state: "invalid" };
    raw = await readMaybe(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { state: "absent" };
    return { state: "unreadable" };
  }
  if (!raw) return { state: "absent" };
  if (raw.length > MOVED_AWAY_RECORD_MAX_BYTES) return { state: "invalid" };
  const text = raw.toString("utf8");
  try {
    const r = JSON.parse(text) as { formatVersion?: unknown; forget?: unknown; projects?: unknown };
    if (!isObject(r) || r.formatVersion !== 1 || !Array.isArray(r.forget)) return { state: "invalid" };
    const projects: unknown = Object.hasOwn(r, "projects") ? r.projects : [];
    if (!Array.isArray(projects) || !projects.every((id) => typeof id === "string" && id !== "" && !CONTROL_CHARACTER.test(id))) return { state: "invalid" };
    const names = r.forget.filter((f) => !(typeof f === "string" && CONTROL_CHARACTER.test(f)));
    if (!names.every((f) => typeof f === "string" && isBackupFileName(f))) return { state: "invalid" };
    return { state: "valid", names: names as string[], projects: projects as string[], raw: text };
  } catch {
    return { state: "invalid" };
  }
}

/**
 * Package-internal (move, FR-799): records, in the Backups folder of the library at `root` (the one that stayed after a
 * split), the names of the moved backups about to be removed there and the ids of the projects that moved (R803: the
 * only projects whose notes the record lets be forgotten), beside those of a record not yet acted on.
 * Atomic (written whole or not at all); throws when it cannot be written. `hold` (FR-1188) is asked before it goes to its place.
 */
export async function recordMovedAwayBackups(root: string, files: string[], projectIds: readonly string[], hold: () => Promise<void>): Promise<void> {
  const dir = join(root, "Backups");
  const earlier = await readMovedAwayRecord(dir);
  const names = [...new Set([...(earlier.state === "valid" ? earlier.names : []), ...files.filter(isBackupFileName)])].sort();
  if (!names.length) return;
  const projects = [...new Set([...(earlier.state === "valid" ? earlier.projects : []), ...projectIds])].sort();
  await writeFileAtomic(join(dir, MOVED_AWAY_RECORD), `${JSON.stringify({ formatVersion: 1, forget: names, projects }, null, 2)}\n`, { mode: 0o600, [beforePlace]: hold });
}

/**
 * Package-internal (FR-799): in a library this computer holds for writing, acts on the record of moved-away backups:
 * of the backups it names, those that are gone are forgotten (their manifest entries, and the notes of the projects they
 * belonged to, where the record names that project as moved and this library does not hold it; R803: a record in the old
 * form names none, so it forgets no notes); those still there are kept. Then the record is removed.
 * A torn or foreign record is removed and nothing is forgotten. Killed at any point, the next opening does it again.
 */
export async function forgetRecordedMovedAwayBackups(repo: Repo): Promise<void> {
  if (repoLibrary(repo).mode !== "read-write") return;
  const dir = backupsDir(repo);
  const rec = await readMovedAwayRecord(dir);
  if (rec.state === "absent" || rec.state === "unreadable" || rec.state === "not-a-file") return;
  if (rec.state === "valid") {
    const gone: string[] = [];
    const present: string[] = [];
    for (const n of rec.names) (await isThere(join(dir, n)) ? present : gone).push(n);
    if (gone.length) {
      // Whose they were, from this library's own books, before anything of them is forgotten.
      const m = await withManifest(repo, async (x) => x);
      const { owners } = await readState(dir);
      const ownerOf = (n: string) => m.backups.find((b) => b.file === n)?.projectId ?? (Object.hasOwn(owners, n) ? owners[n] : undefined);
      // R799 2: a project's notes are forgotten only when none of its recorded backups is still there.
      const stillThere = new Set(present.map(ownerOf));
      const ids = new Set<string>();
      for (const n of gone) {
        const owner = ownerOf(n);
        if (typeof owner === "string" && !stillThere.has(owner) && rec.projects.includes(owner)) ids.add(owner);
      }
      await forgetNotesOfProjectsAway(repo, [...ids]);
      await forgetMissingBackups(repo, gone);
    }
  }
  crashPoint("moved-away-before-record-removed");
  // Removed only while it is the record acted on (a later one is left for the next opening).
  await tidyWhileHeld(repoLibrary(repo), async () => {
    const now = await readMovedAwayRecord(dir);
    if (now.state === "absent" || now.state === "unreadable" || now.state === "not-a-file") return;
    if (rec.state === "valid" && (now.state !== "valid" || now.raw !== rec.raw)) return;
    if (rec.state === "invalid" && now.state !== "invalid") return;
    await holdLibrary(repoLibrary(repo));
    await fsp.rm(join(dir, MOVED_AWAY_RECORD), { force: true });
  });
}

/**
 * Lists a backup that was just made and recorded. A name is only ever given while no file has it
 * (R138 b), so an entry already under this name is of a backup removed outside the app: replaced.
 */
function list(m: BackupManifest, entry: BackupEntry): void {
  forget(m, entry.file);
  m.backups.push(entry);
}

function forget(m: BackupManifest, file: string): void {
  m.backups = m.backups.filter((b) => b.file !== file);
  if (m.unresolved) {
    m.unresolved = m.unresolved.filter((x) => x !== file);
    if (!m.unresolved.length) delete m.unresolved;
  }
}

/** Whether anything is at `path` (a link is not followed); an error other than "not there" is thrown. */
async function isThere(path: string): Promise<boolean> {
  try {
    await fsp.lstat(path);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
}

/**
 * Package-internal (retention, R147): how each named file in Backups/ stands now: whether it is
 * there, and its manifest entry when it can be read (one the manifest could not read before is
 * tried again). No entry: it cannot be read now.
 */
export async function backupFilesNow(repo: Repo, files: string[]): Promise<Map<string, { present: boolean; entry?: BackupEntry }>> {
  const dir = backupsDir(repo);
  await settlePending(repo);
  const m = await withManifest(repo, async (x) => x);
  const out = new Map<string, { present: boolean; entry?: BackupEntry }>();
  for (const f of files) {
    // Anything but a plain name is never looked for outside Backups/, and never counted as gone.
    const present = f === basename(f) ? await isThere(join(dir, f)) : true;
    let entry = present && isBackupFileName(f) ? m.backups.find((b) => b.file === f) : undefined;
    // One the manifest does not know at all (it was replaced, say) is read here; one it lists as unreadable was just tried.
    if (present && !entry && isBackupFileName(f) && !(m.unresolved ?? []).includes(f)) entry = await readEntry(repo, f);
    out.set(f, { present, ...(entry ? { entry } : {}) });
  }
  return out;
}

/** Package-internal (retention): what the state file notes of one destruction's backups still to remove, and why the app does not remove them by itself, if so. */
export interface DestructionNote {
  files: string[];
  problem?: string;
}

/**
 * Package-internal (retention, N1, R2-I2, R147): notes, for the warning `destruction-backups-pending`,
 * the backups one destruction (its certificate) still has to see removed. Kept per certificate, so
 * one destruction settling never clears another's.
 */
export function noteDestruction(repo: Repo, projectId: string, certificateRel: string, note: DestructionNote): Promise<void> {
  return withState(repo, (s) => {
    const mine = { ...(s.undestroyed[projectId] ?? {}) };
    const why = { ...(s.destructionProblems[projectId] ?? {}) };
    if (note.files.length) mine[certificateRel] = note.files;
    else delete mine[certificateRel];
    if (note.files.length && note.problem) why[certificateRel] = note.problem;
    else delete why[certificateRel];
    setOrDrop(s.undestroyed, projectId, mine);
    setOrDrop(s.destructionProblems, projectId, why);
  });
}

function setOrDrop<T>(all: Record<string, Record<string, T>>, projectId: string, mine: Record<string, T>): void {
  if (Object.keys(mine).length) all[projectId] = mine;
  else delete all[projectId];
}

/** Package-internal (retention, R147): the project's notes, by certificate (library-relative). */
export async function destructionNotes(repo: Repo, projectId: string): Promise<Record<string, DestructionNote>> {
  const s = await readState(backupsDir(repo));
  const files = Object.hasOwn(s.undestroyed, projectId) ? s.undestroyed[projectId]! : {};
  const why = Object.hasOwn(s.destructionProblems, projectId) ? s.destructionProblems[projectId]! : {};
  const out: Record<string, DestructionNote> = {};
  for (const [rel, list] of Object.entries(files)) out[rel] = { files: [...list], ...(Object.hasOwn(why, rel) ? { problem: why[rel]! } : {}) };
  return out;
}

/**
 * Package-internal (retention, R147): replaces the project's notes with what the audit log says
 * (every certificate at once: a stale or edited note does not survive a retry pass). Written only
 * when something differs.
 */
export async function setDestructionNotes(repo: Repo, projectId: string, notes: Record<string, DestructionNote>): Promise<void> {
  const wanted = Object.fromEntries(Object.entries(notes).filter(([, n]) => n.files.length));
  const same = (a: Record<string, DestructionNote>, b: Record<string, DestructionNote>) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
  const sorted = (x: Record<string, DestructionNote>) => Object.keys(x).sort().map((k) => [k, x[k]!.files, x[k]!.problem ?? null]);
  if (same(await destructionNotes(repo, projectId), wanted)) return;
  await withState(repo, (s) => {
    setOrDrop(s.undestroyed, projectId, Object.fromEntries(Object.entries(wanted).map(([k, n]) => [k, n.files])));
    setOrDrop(s.destructionProblems, projectId, Object.fromEntries(Object.entries(wanted).flatMap(([k, n]) => (n.problem ? [[k, n.problem]] : []))));
  });
}

/** Package-internal (retention, R379): the project's notes of old copies still holding destroyed files, by certificate (library-relative). */
export async function oldCopiesNotes(repo: Repo, projectId: string): Promise<Record<string, OldCopiesNote>> {
  const u = (await readState(backupsDir(repo))).oldCopiesUndestroyed;
  return Object.hasOwn(u, projectId) ? structuredClone(u[projectId]!) : {};
}

/**
 * Package-internal (retention, R379): replaces the project's notes of old copies (every certificate
 * at once, from the audit log, as setDestructionNotes does for backups). Written only when something differs.
 */
export async function setOldCopiesNotes(repo: Repo, projectId: string, notes: Record<string, OldCopiesNote>): Promise<void> {
  const wanted = Object.fromEntries(Object.entries(notes).filter(([, n]) => n.copies.length || n.unchecked));
  const key = (x: Record<string, OldCopiesNote>) => JSON.stringify(Object.keys(x).sort().map((k) => [k, x[k]!.copies.map((c) => [c.id, c.movedAt]), x[k]!.unchecked === true]));
  if (key(await oldCopiesNotes(repo, projectId)) === key(wanted)) return;
  await withState(repo, (s) => setOrDrop(s.oldCopiesUndestroyed, projectId, wanted));
}

/**
 * Package-internal (move, retention, R409 a): whether the notes in the Backups folder `dir` (any
 * project of that library) still name the old copy `id` as holding destroyed files. A note file
 * that is missing names none; one that cannot be read or parsed counts as naming it (the record of
 * the old copy is then kept: the warning errs toward staying, R147).
 */
export async function oldCopyNotedIn(dir: string, id: string): Promise<boolean> {
  let raw: string;
  try {
    raw = await fsp.readFile(join(dir, BACKUPS_STATE), "utf8");
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== "ENOENT";
  }
  let s: unknown;
  try {
    s = JSON.parse(raw);
  } catch {
    return true;
  }
  if (!isObject(s)) return true;
  const notes = oldCopiesNotesOf(s.oldCopiesUndestroyed);
  return Object.values(notes).some((per) => Object.values(per).some((n) => n.copies.some((c) => c.id === id)));
}

/** Package-internal: every backup of the project still to be removed for a destruction (all certificates). */
export async function holdingNotRemoved(repo: Repo, projectId: string): Promise<string[]> {
  const u = (await readState(backupsDir(repo))).undestroyed;
  return Object.hasOwn(u, projectId) ? [...new Set(Object.values(u[projectId]!).flat())].sort() : [];
}

/**
 * Package-internal (retention, R2-I1): the retry record of one destruction's backups step: when it
 * was last tried, and how many tries since the audit log last heard of it. Bookkeeping for the
 * back-off only; what is outstanding, and when it was last recorded, come from the audit log (R147).
 */
export interface RetentionRetry {
  firstFailedAt: string;
  lastAttemptAt?: string;
  lastRecordedAt: string;
  attemptsSinceRecord: number;
  lastFreshAt?: string;
}

export async function retentionRetry(repo: Repo, key: string): Promise<RetentionRetry | undefined> {
  const r = (await readState(backupsDir(repo))).retries;
  return Object.hasOwn(r, key) ? r[key] : undefined;
}

export function setRetentionRetry(repo: Repo, key: string, rec: RetentionRetry | undefined, opts: { dropIfEmpty?: boolean } = {}): Promise<void> {
  return withState(
    repo,
    (s) => {
      if (rec) s.retries[key] = rec;
      else delete s.retries[key];
    },
    opts,
  );
}

/** Package-internal: an error's message in plain words, paths in the library scrubbed (its class name when it has none). */
export function plainErrorText(repo: Repo, err: unknown): string {
  const msg = err instanceof Error ? scrubPaths(err.message, [repoLibrary(repo).root]).trim() : "";
  return msg || (err instanceof Error ? err.name : "unknown error");
}

/** Sets the project's backup settings (governed, audited): `automatic` daily backups, how many to `keep`. */
export function setBackupSettings(repo: Repo, projectId: string, settings: { automatic?: boolean; keep?: number }): Promise<Project> {
  return setProjectBackupSettings(repo, projectId, settings);
}

/**
 * For the daily scheduler (Task 30): backs the project up when automatic backups are on (default),
 * the project is open for writing and unlocked, and its last backup is at least a day old. Null
 * when nothing was due (or it could not run now). A failure or a refusal (R125) is thrown and stays
 * as the project's warning `backup-failed`, with its reason. A refused one is asked again a day
 * later, not at every pass of the scheduler (one denial in the audit log a day, not one an hour).
 */
export function backupIfDue(repo: Repo, projectId: string, now: Date, opts: Pick<BackupOptions, "locationEnv" | "signal"> = {}): Promise<BackupResult | null> {
  // Whether one is due is decided while holding the project (R138 a): a manual backup running at
  // the same time makes this one not due, instead of a second backup.
  return withProjectMaintenance(repo, projectId, (hold) => backupIfDueLocked(repo, projectId, now, opts, hold));
}

async function backupIfDueLocked(repo: Repo, projectId: string, now: Date, opts: Pick<BackupOptions, "locationEnv" | "signal">, hold: MaintenanceHold): Promise<BackupResult | null> {
  const p = repo.getProject(projectId);
  if (p.backups?.automatic === false) return null;
  if (!repo.isUnlocked(projectId)) return null;
  if (auditLogNotHere(repo, projectId)) return null;
  const [last] = await listBackups(repo, projectId);
  if (last && now.getTime() - Date.parse(last.createdAt) < DAY_MS) return null;
  const failed = await backupFailure(repo, projectId);
  if (failed?.refused && now.getTime() - Date.parse(failed.at) < DAY_MS) return null;
  try {
    return await backupLocked(repo, projectId, opts, hold);
  } catch (err) {
    // Cannot run now: locked, read-only, or the library closed under it (R551 I2: nothing kept, nothing recorded).
    if (err instanceof ProjectLockedError || err instanceof ReadOnlyLibraryError || cutByClose(err)) return null;
    throw err;
  }
}

// ------------------------------------------------------------------------------------------
// Restore

export interface RestoreResult {
  projectId: string;
  /** Library-relative folder of the new project. */
  folder: string;
  /** What the restore left out or changed, and why (plain text). */
  notes: string[];
  /**
   * `retention-due`: the restored project's retention date has passed.
   * `destruction-backups-pending`: it inherits backups a destruction still lists for removal (R175).
   * `destruction-old-copies-pending`: it inherits old copies of the library a destruction named as not destroyed (R379).
   */
  warnings: string[];
  /**
   * Files not brought back because a destruction recorded in this library destroyed them (R174 d):
   * the source and asset (by their ids in the new project, where the asset is marked destroyed) and
   * when it was destroyed. `unverified`: the file was left out only because records the app cannot
   * vouch for name it as destroyed (a log that does not verify, a folder that could not be loaded,
   * a certificate taken as it is); that it was destroyed is not established, and `destroyedAt` is
   * what those records say (R182 d).
   */
  leftOut: Array<{ sourceId: string; assetId: string; destroyedAt: string; unverified?: true }>;
  /**
   * Complete lines of the Find and acquire queue and of watch registers that the restore could not open
   * and copied through unchanged (still unreadable in the copy). Showing it is a later task's.
   */
  linesCopiedUnread: { findQueue: number; watchRegister: number };
}

export interface RestoreOptions {
  /** A sealed backup of a locked project: its passphrase (or recovery code). */
  passphrase?: string;
  /** Where things are on this machine, to classify the library's folder (default: probed). */
  locationEnv?: LocationEnv;
}

async function freeBytes(dir: string): Promise<number> {
  if (backupSeams.freeBytes) return backupSeams.freeBytes(dir);
  const s = await fsp.statfs(dir);
  return Number(s.bavail) * Number(s.bsize);
}

/** A backup's project.json is read whole to decide on it; larger than this it is not a backup the app made. */
const PROJECT_JSON_MAX = 256 * 1024 * 1024;

/** How a restore finds the key a sealed backup needs: from the key ring, or the one derived for this restore alone. */
type KeyOf = (keyId: string) => Uint8Array | undefined;

/** The answer for a sealed backup whose project is locked and no passphrase was given (as from the start). */
const lockedBackup = () => new RestoreError("This backup is encrypted: unlock its project, or give the project's passphrase");

/**
 * R435 b: a sealed backup refused for want of its key because ITS project (a project of this library with that key
 * id) was locked, or is being locked, while it was being read: a lock, never damage. Not the answer for a key id no
 * project here has, nor for any other failure (truncated, a flipped byte), which stay `UnreadableBackupError`.
 */
async function lockedMeanwhile(repo: Repo, abs: string, err: unknown, keyOf: KeyOf): Promise<boolean> {
  if (!(err instanceof KeyNotAvailableError)) return false;
  const keyId = await readKeyId(abs).catch(() => undefined);
  return keyId !== undefined && keyOf(keyId) === undefined && repo.listProjects().some((p) => p.encryption.keyId === keyId);
}

/** A backup file opened for reading single entries: as it is, or through the project key when sealed. */
async function openBackup(repo: Repo, abs: string, keyOf: KeyOf = (id) => keyFromRing(repo, id)): Promise<{ src: ZipSource; failure: () => unknown; close: () => Promise<void> }> {
  if (!abs.endsWith(".enc")) return { src: abs, failure: () => undefined, close: async () => {} };
  const z = await openSealedZip(abs, keyOf);
  return { src: { reader: z.reader, size: z.size }, failure: z.failure, close: z.close };
}

/**
 * The project a backup file says it is of (its backup.json, else its project.json), when it can be
 * read now: a sealed one only while its key is unlocked. Undefined otherwise.
 */
async function projectIdIn(repo: Repo, abs: string): Promise<string | undefined> {
  let z: Awaited<ReturnType<typeof openBackup>> | undefined;
  try {
    if (abs.endsWith(".enc") && !keyFromRing(repo, await readKeyId(abs))) return undefined;
    z = await openBackup(repo, abs);
    const header = await readArchiveEntry(z.src, "backup.json");
    const id = header ? (JSON.parse(header.toString("utf8")) as { projectId?: unknown }).projectId : undefined;
    if (typeof id === "string") return id;
    const pj = await readArchiveEntry(z.src, "project.json", PROJECT_JSON_MAX);
    const own = pj ? (JSON.parse(pj.toString("utf8")) as { project?: { id?: unknown } }).project?.id : undefined;
    return typeof own === "string" ? own : undefined;
  } catch (err) {
    // Locked meanwhile (R435 b): answered as for a project locked from the start, not run without its maintenance lock.
    // Defensive (R443 d, no test): without it the restore's key check answers locked too, but an unlock before that check would restore without the maintenance lock.
    if (await lockedMeanwhile(repo, abs, err, (id) => keyFromRing(repo, id))) throw lockedBackup();
    return undefined;
  } finally {
    await z?.close().catch(() => {});
  }
}

/**
 * What a restore is decided on (Task 50b), read from the archive itself before anything is
 * unpacked: the project it holds and the rules it carries (`governance.yaml`; none: the decision
 * is a refusal). The archive's names were checked already (extractArchive's first pass).
 */
async function restoreRequestOf(repo: Repo, abs: string, sealed: boolean, rest: Pick<RestoreRequest, "destinations" | "backupSha256" | "file">, keyOf: KeyOf): Promise<RestoreRequest> {
  const undecryptable = () => new UnreadableBackupError("This backup cannot be decrypted: it is damaged, or it was sealed with another key");
  const z = await openBackup(repo, abs, keyOf).catch(async (err: unknown) => {
    throw (await lockedMeanwhile(repo, abs, err, keyOf)) ? lockedBackup() : undecryptable();
  });
  try {
    const raw = await readArchiveEntry(z.src, "project.json", PROJECT_JSON_MAX);
    if (!raw) throw new UnreadableBackupError("This file is not a project backup (it has no project.json)");
    let project: Project;
    try {
      project = parseProjectJson(JSON.parse(raw.toString("utf8"))).project;
    } catch {
      throw new UnreadableBackupError("The backup's project.json cannot be read");
    }
    const rules = await readArchiveEntry(z.src, "governance.yaml");
    return {
      project: { id: project.id, name: project.name, encrypted: project.encryption.enabled, ...(project.timeZone ? { timeZone: project.timeZone } : {}) },
      governanceYaml: rules ? rules.toString("utf8") : null,
      sealed,
      ...rest,
    };
  } catch (err) {
    if (err instanceof RestoreError) throw err;
    if (z.failure()) throw undecryptable();
    throw new UnreadableBackupError("The backup could not be read; it was not restored");
  } finally {
    await z.close().catch(() => {});
  }
}

/**
 * Restores a backup made by backupProject as a NEW project of this library (never over an existing
 * one). A sealed backup needs the project's key: the project unlocked in this app, or `passphrase`
 * (or the recovery code), checked against the key file the backup manifest kept.
 *
 * A restore never changes any project's lock state (I1). The key derived from `passphrase` reads
 * the backup and seals the copy's files, is held by this call alone and never put in the key ring,
 * and is zeroed when the call ends: allowed, refused or failed, every project is as locked or
 * unlocked afterwards as before, and nothing is readable that was not. The copy made that way is
 * locked until it is unlocked itself (audited as `key.unlock`). A locked original whose audit log
 * records no destruction does not stand in the way: its rules and its audit log are not sealed, and
 * nothing needs its key. One whose log records a destruction refuses the restore (R182 a): its
 * destruction certificate is sealed, the backup cannot be checked against it, and a destroyed file
 * must not come back because a project happened to be locked. The refusal names both ways out:
 * unlock that project and restore again, or restore into another library. Any other locked
 * project's sealed certificates are not read: the files it destroyed are known by id from its
 * audit log, and the restore says that the certificates were not read (R182 b).
 *
 * Governed (Task 50b, R138): before anything is written, the policy engine decides
 * (`action: 'restore'`) on the rules the backup carries, which become the new project's, and on the
 * rules the project it was made from has now when that project is in this library; both must allow
 * it. Every kind of storage the library's folder may be on must be in their `residency.allowed`, and
 * `encryption.atRest: required` gives an `encrypt` condition that a project which is not encrypted
 * cannot honour (refused: nothing comes back unencrypted under such rules). Rules that are missing
 * or cannot be read refuse it too. The decision is made again in the commit turn, under the write
 * queue, against the rules as unpacked and the original's rules then in force; the allow is recorded with its conditions in the copy's
 * `project.restored` event. A refusal throws PolicyDeniedError and is audited as a `restore` deny:
 * in the log of the project the backup belongs to when it is in this library, else in the library's
 * own log (never a path: the backup's sha256, and its file name when it is one of this library's).
 *
 * What is not brought back (R174 d, R179): files a destruction recorded in this library destroyed,
 * read from the audit logs (restore-record.ts `destroyedOnRecord`) before anything is unpacked and
 * again in the commit turn. While the audit log of the project the backup belongs to does not
 * verify, the restore is refused (DestructionRecordError, audited the same way; the backup can be
 * restored into another library). Another project's log that does not verify does not stop it, nor
 * does a folder in `Projects/` that could not be loaded as a project: whatever can still be read of
 * its audit log and its certificate files is taken as it is, and whatever that names is left out
 * (unverified evidence excludes, whatever its form). The answer says what was left out, and why.
 *
 * A file that is not a readable backup (no project in it, damaged, unsafe, changed since it was
 * made, its own audit log not verifying) is refused and recorded in the library's audit log by its
 * base name and the sha256 of the whole file (R179).
 *
 * A copy that inherits backups a destruction still lists for removal has its
 * `destruction-backups-pending` warning from the moment it is live (R175): the note behind it is
 * written in the commit turn, last before the rename, and taken back if the rename fails. (The note
 * lives in `Backups/backups-state.json`, outside every project folder, so no project transaction
 * can hold it; and no retry pass is run here, because a pass makes a backup and removes files.)
 *
 * One at a time with a backup, a prune and a destruction of the project the backup belongs to (the
 * maintenance lock, R138 a): by the manifest for one of this library's backups, else by what the
 * file itself says it is a backup of.
 */
export async function restoreBackup(repo: Repo, path: string, opts: RestoreOptions = {}): Promise<RestoreResult> {
  const abs = resolve(path);
  const listed =
    resolve(dirname(abs)) === resolve(backupsDir(repo)) ? (await withManifest(repo, async (m) => m)).backups.find((b) => b.file === basename(abs))?.projectId : undefined;
  const owner = listed ?? (await projectIdIn(repo, abs));
  if (owner && projectExists(repo, owner)) return withProjectMaintenance(repo, owner, () => restoreLocked(repo, path, opts));
  return restoreLocked(repo, path, opts);
}

/** A refusal of the file itself: it is not a backup this app can read (not a backup, damaged, unsafe, or its own audit log does not verify). */
const notABackup = (err: unknown): err is Error => err instanceof UnreadableBackupError || err instanceof AuditChainInvalidError || err instanceof UnsafeFileError;

async function restoreLocked(repo: Repo, path: string, opts: RestoreOptions): Promise<RestoreResult> {
  const lib = repoLibrary(repo);
  if (lib.mode !== "read-write") throw new ReadOnlyLibraryError(lib.readOnlyReason);
  const abs = resolve(path);
  let backupSha256: string | undefined;
  try {
    // Of the whole file: what the restore records, and what a refusal of the file records (R179).
    backupSha256 = await sha256Of(abs).catch(() => {
      throw new UnreadableBackupError("This file could not be read; nothing was restored");
    });
    return await restoreHashed(repo, abs, backupSha256, opts);
  } catch (err) {
    // No refusal is silent (R154, R179): a file that is not a readable backup is recorded in the
    // library's own audit log by its base name and sha256, with the plain reason. Never its path.
    if (notABackup(err)) await refuseUnreadableBackup(repo, { file: basename(abs), ...(backupSha256 ? { sha256: backupSha256 } : {}), reason: err.message });
    throw err;
  }
}

async function restoreHashed(repo: Repo, abs: string, backupSha256: string, opts: RestoreOptions): Promise<RestoreResult> {
  const sealed = abs.endsWith(".enc");
  // The manifest entry, when the backup is one of this library's.
  const inBackups = resolve(dirname(abs)) === resolve(backupsDir(repo));
  const entry = inBackups ? (await withManifest(repo, async (m) => m)).backups.find((b) => b.file === basename(abs)) : undefined;
  if (entry && entry.sha256 !== backupSha256) throw new UnreadableBackupError("This backup was changed after it was made; it was not restored");

  /**
   * The key derived from the passphrase, for this restore alone (I1): it reads the backup and seals
   * the copy's files, and is never put in the key ring. So the restore unlocks nothing: the project
   * the backup was made from, and every other project, is as locked afterwards as before, whether
   * the restore is allowed, refused or fails; and the copy is locked until it is unlocked itself
   * (which is audited, as every unlock is). Zeroed when the restore ends.
   */
  let derived: { keyId: string; key: Uint8Array } | undefined;
  const keyOf: KeyOf = (id) => (derived && id === derived.keyId ? derived.key : keyFromRing(repo, id));
  try {
    if (sealed) {
      const keyId = await readKeyId(abs).catch(() => {
        throw new UnreadableBackupError("This backup cannot be decrypted: it is damaged, or it is not a backup made by this app");
      });
      if (!keyFromRing(repo, keyId)) {
        const kf = entry?.keyFile;
        if (!opts.passphrase || !kf || kf.keyId !== keyId) throw lockedBackup();
        let key: Uint8Array;
        try {
          key = await unwrapKey(kf.passphrase, opts.passphrase);
        } catch (err) {
          if (!(err instanceof WrongPassphraseError)) throw err;
          key = await unwrapWithRecovery(kf.recovery, opts.passphrase).catch(() => {
            throw new RestoreError("The passphrase does not open this backup");
          });
        }
        derived = { keyId, key };
      }
    }
    return await restoreOpened(repo, abs, backupSha256, opts, { sealed, inBackups, keyOf, ...(derived ? { key: derived } : {}) });
  } finally {
    derived?.key.fill(0);
  }
}

/** The restore itself, once the key a sealed backup needs is at hand (`keyOf`). */
async function restoreOpened(
  repo: Repo,
  abs: string,
  backupSha256: string,
  opts: RestoreOptions,
  how: { sealed: boolean; inBackups: boolean; keyOf: KeyOf; key?: { keyId: string; key: Uint8Array } },
): Promise<RestoreResult> {
  const lib = repoLibrary(repo);
  const { sealed, inBackups, keyOf } = how;
  let source: ZipSource = abs;
  let close: (() => Promise<void>) | undefined;
  let decryptFailure: (() => unknown) | undefined;
  if (sealed) {
    const z = await openSealedZip(abs, keyOf).catch(async (err: unknown) => {
      if (await lockedMeanwhile(repo, abs, err, keyOf)) throw lockedBackup(); // R435 b: locked, not audited as damage
      throw new UnreadableBackupError("This backup cannot be decrypted: it is damaged, or it was sealed with another key");
    });
    source = { reader: z.reader, size: z.size };
    close = z.close;
    decryptFailure = z.failure;
  }
  const projectsDir = join(lib.root, "Projects");
  const staging = join(projectsDir, `.creating-${newId()}`);
  const file = inBackups && isBackupFileName(basename(abs)) ? basename(abs) : undefined;
  /** Where the project would live, as the decision was asked: classified as for a backup (R125). */
  let destinations: RestoreRequest["destinations"] | undefined;
  /** The record of destructions as read before anything was unpacked; the commit turn reads again only what changed since. */
  let prior: DestroyedOnRecord | undefined;
  try {
    let entries;
    try {
      entries = await extractArchive(source, staging, BACKUP_LIMITS, undefined, {
        sparse: true,
        within: lib.root,
        beforeWrite: async (declared) => {
          // Nothing is written yet. The policy engine decides, on the backup's own rules, the rules
          // its project has now if it is in this library, and where the library is; and what was
          // destroyed in this library must be readable with certainty. A refusal of either is
          // audited and thrown from here: nothing is unpacked.
          destinations = await backupDestinations(projectsDir, opts.locationEnv ?? (await defaultLocationEnv()));
          const request = await restoreRequestOf(repo, abs, sealed, { destinations, backupSha256, ...(file ? { file } : {}) }, keyOf);
          await authorizeRestore(repo, request);
          try {
            prior = await destroyedOnRecord(repo, { own: request.project.id });
          } catch (err) {
            if (err instanceof DestructionRecordError) await refuseRestore(repo, request, err);
            throw err;
          }
          if ((await freeBytes(projectsDir)) < declared + FREE_MARGIN) {
            throw new RestoreError("There is not enough free space on this disk to restore this backup");
          }
        },
      });
    } catch (err) {
      if (decryptFailure?.()) throw new UnreadableBackupError("This backup cannot be decrypted: it is damaged, or it was sealed with another key");
      throw err;
    } finally {
      await close?.();
    }
    if (entries.some((e) => e.refused)) throw new UnreadableBackupError("The backup holds two files with the same name; it was not restored");
    const headerRaw = await readMaybe(join(staging, "backup.json"));
    let expectedHead: { seq: number; hash: string } | null | undefined;
    if (headerRaw) {
      try {
        expectedHead = (JSON.parse(headerRaw.toString("utf8")) as { auditHead?: { seq: number; hash: string } | null }).auditHead;
      } catch {
        throw new UnreadableBackupError("The backup's description (backup.json) cannot be read");
      }
    }
    // Decided before the first file was written, or nothing was unpacked at all.
    if (!destinations) throw new UnreadableBackupError("The backup could not be read; it was not restored");
    const date = formatModified(repoClock(repo)(), repoTz(repo)).slice(0, 10);
    await restoreSeams.beforeAdopt?.(staging);
    const { project, notes, leftOut, warnings: inherited, linesCopiedUnread } = await adoptRestoredProject(repo, {
      staging,
      backupSha256,
      ...(expectedHead !== undefined ? { expectedHead } : {}),
      date,
      sealed,
      destinations,
      ...(file ? { file } : {}),
      // The key derived for this restore alone, when the project's own is not in the key ring.
      ...(how.key ? { key: how.key } : {}),
      // In the commit turn (it holds the write queue): what was destroyed, as the audit logs say now.
      destroyed: (own) => destroyedOnRecord(repo, { own, inQueue: true, ...(prior ? { prior } : {}) }),
      // In the commit turn, last before the copy goes live: the backups it inherits as still to be
      // removed are noted, so its warning stands from that moment (R175); taken back if it does not go live.
      beforeLive: async (copy) => {
        const outstanding = inheritedOutstanding(copy.events, copy.folder);
        // The old copies of the library a destruction named as not destroyed are inherited the same way (R379).
        const copies = inheritedOldCopies(copy.events, copy.folder);
        const warnings: string[] = [];
        if (Object.keys(outstanding).length) {
          await setDestructionNotes(repo, copy.projectId, outstanding);
          warnings.push(DESTRUCTION_BACKUPS_PENDING_WARNING);
        }
        if (Object.keys(copies).length) {
          await setOldCopiesNotes(repo, copy.projectId, copies);
          warnings.push(DESTRUCTION_OLD_COPIES_PENDING_WARNING);
        }
        if (!warnings.length) return { warnings, undo: async () => {} };
        return {
          warnings,
          undo: async () => {
            if (Object.keys(outstanding).length) await setDestructionNotes(repo, copy.projectId, {});
            if (Object.keys(copies).length) await setOldCopiesNotes(repo, copy.projectId, {});
          },
        };
      },
    });
    const warnings: string[] = [...inherited];
    const { policy } = await lookupPolicyInfo(repo, project.id);
    const due = policy?.retention.rawDataDestroyAfter;
    if (due && isDue(due, repoClock(repo)(), projectTimeZone(repo, project.id))) warnings.push("retention-due");
    return { projectId: project.id, folder: project.folder, notes, warnings, leftOut, linesCopiedUnread };
  } catch (err) {
    await fsp.rm(staging, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

// Unresolved sealed backups are tried again as soon as a project is unlocked (R94).
onProjectUnlocked(async (repo) => {
  await withManifest(repo, async () => {});
});

// FR-799: the backups a split move removed from this library's Backups/ are forgotten at its next writable opening.
onLibraryOpened(async (repo) => {
  await forgetRecordedMovedAwayBackups(repo);
});

// Backups and prunes interrupted by a crash are settled when the library opens (R125).
onProjectOpened(async (repo) => {
  await settlePending(repo);
});
