/**
 * The single write path. Every repository change runs through `runMutation`:
 *
 *   0. read-only library → ReadOnlyLibraryError; locked encrypted project →
 *      ProjectLockedError (nothing evaluated, nothing written)
 *   1. policy: each request is evaluated with the researcher's tz and `now`
 *      (R17). Conditions the project cannot honour (encrypt / pseudonymize
 *      without project encryption) turn the decision into a deny. A deny is
 *      audited and thrown as PolicyDeniedError; nothing else is written.
 *   2. `fn(tx)` writes files to their final names, each atomically. Before
 *      each step (file created/replaced, folder created, folder trashed) it is
 *      recorded in the write-ahead marker `.tmp/txn-<id>.json` (see txn.ts).
 *   3. the change log is appended (fsync), recorded in the marker first.
 *   4. the "allow" audit event(s), carrying `details.txn = <id>`, are all
 *      appended (fsync): the commit point. Then the marker is deleted.
 *   If 2–4 fail in-process, every marker step is undone in reverse (audit and
 *   change log lines truncated away, files removed or restored), so no partial
 *   state remains and no "allow" event exists for a change that did not happen.
 *   If the process dies instead, the marker survives and openRepo finishes or
 *   rolls back the transaction (recoverTransactions), with a warning.
 *   5. after commit: external audit anchor, in-memory state, trash purge, and
 *      finally the index sink (R22). Failures here never undo the commit.
 */
import { createHash, randomBytes } from "node:crypto";
import * as fsp from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  LOCATION_NEEDS_ENCRYPTION,
  LOCATION_NEEDS_ENCRYPTION_UNREAD,
  diffToChanges,
  evaluate,
  parseGovernance,
  type Change,
  type Condition,
  type EntityType,
  type GovernanceConfig,
  type PolicyDecision,
  type PolicyRequest,
} from "@ao/core";
import { GOVERNANCE_NEEDS_ENCRYPTION_REASON, GOVERNANCE_NEEDS_PSEUDONYM_MAP_REASON } from "@ao/shared";
import type { Readable } from "node:stream";
import { decryptStream, encryptStream } from "../crypto/format.js";
import { beforePlace, copyFileAtomic, renameWithRetry, writeFileAtomic, writeSmallFileAtomic } from "../fs/atomic.js";
import { shredPath } from "../fs/shred.js";
import { giveUpLock } from "../library.js";
import { currentSourceStop, withSourceWaitReport } from "../fs/source-stop.js";

const SMALL_FILE_BYTES = 256 * 1024;
import type { AuditInput, Head, PictureCommentUpdate } from "./audit-store.js";
import { appendChanges } from "./changelog-store.js";
import { AuditStore } from "./audit-store.js";
import { GovernanceViolationError, PolicyDeniedError, ReadOnlyLibraryError, RecoveryPendingError } from "./errors.js";
import { appendDurable, assertContained, encryptBytes, exists, makeInside, readMaybe, sealLine, type AppendUndo, type ContainmentCache } from "./io.js";
import { SimulatedCrash, maybeCrash, seams } from "./seams.js";
import { AUDIT_REASONS_FILE, reasonMac, sealedReasonLine } from "./audit-reasons.js";
import { TxnLog, copyKeptOf, identityOf, markerPaths } from "./txn.js";
import { incompleteDetail, stateOf } from "./pending-writes.js";
import { pendingReason, type IndexSink, type ProjectState, type RepoCore } from "./state.js";
import type { LegalChoice } from "../capture/legal-basis.js";
import { manifestTime, stampFor, type ChangeStamps, type Stamp } from "../index/changes.js";

/** A policy request without the fields the repository fills in (projectId; actor, now and tz by default). */
export type MutateRequest = Omit<PolicyRequest, "projectId" | "actor" | "now" | "tz"> &
  Partial<Pick<PolicyRequest, "actor" | "now" | "tz">>;

export interface MutateOptions {
  /** Operation name recorded in audit details, e.g. "source.create". */
  op?: string;
  /** Entity for the audit events, when known before `fn` runs (deny events). */
  entity?: { type: EntityType; id: string };
}

/**
 * Package-internal: turns an allowed decision the caller cannot honour into a deny with the returned
 * reason, e.g. attach refusing media whose store carries a location condition until coarsening
 * exists (R56). It receives frozen deep copies, so it cannot change the decision; a hook that
 * throws is a deny too (fail closed), always with REFUSED_GENERIC as its reason (R58). The deny is
 * audited and thrown like any other, before anything is written.
 */
export type RefuseHook = (d: Readonly<PolicyDecision>, req: Readonly<PolicyRequest>) => string | undefined;

/** The prior anchor is populated by the verifier only for a successful carry check. */
export interface GovernanceEditGuard {
  baseSha256: string;
  carry: boolean;
  conflict: () => Error;
  prior?: { head: Head; pin: Head };
}

/** Options of the package-internal write path; the public `Repo.mutate` takes only MutateOptions. */
export interface InternalMutateOptions extends MutateOptions {
  publicMutation?: true;
  governanceEdit?: GovernanceEditGuard;
  /** A pasted page remains cancellable until the last allow entry is appended. */
  pageCaptureStop?: AbortSignal;
  refuse?: RefuseHook;
  /** Finalize a new browser source's store request against this turn's governance, before either decision. */
  prepareBrowserCapture?: (policy: GovernanceConfig | undefined) => LegalChoice["category"];
  /**
   * The entity each allow event is about, by request index (one change storing several sources,
   * Bulk Import): consulted when the events are written, after `fn` ran. Default: the change's entity.
   */
  entityFor?: (index: number) => { type: EntityType; id: string } | undefined;
  /**
   * A deny is thrown but NOT audited: only for a caller that then retries each request in a change
   * of its own (which audits it), so every refusal is audited exactly once (Bulk Import groups, R62).
   */
  unauditedDeny?: boolean;
  /** More details recorded on the allow audit event(s), e.g. the reason given for loosening governance; a function is called once `fn` has run. */
  auditDetails?: Record<string, unknown> | (() => Record<string, unknown>);
  /**
   * R362 b: the reason the researcher typed, whose audit details (`auditedReason`) record only that it was given and
   * its keyed digest (`reasonMac`, R369 b) in an encrypted project. There its text is sealed into `<Project>/audit-reasons/reasons.jsonl`, keyed by the
   * entry's seq and hash, in this change, under the write-ahead marker and before the entry (the commit point): a
   * crash before the entry undoes the line with the change, a crash after it keeps both. Ignored in a project that is
   * not encrypted (the details carry the reason as typed) and when empty.
   */
  sealedReason?: string;
  /**
   * Only for repairing an unreadable governance.yaml (governance edit, R98): the policy evaluated
   * when the file cannot be read or parsed, instead of denying everything.
   */
  unreadablePolicyFallback?: GovernanceConfig;
}

export const REFUSED_GENERIC = "Refused by an internal check";

function deepFreeze<T>(v: T): T {
  if (v && typeof v === "object" && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const x of Object.values(v as Record<string, unknown>)) deepFreeze(x);
  }
  return v;
}

function runRefuse(refuse: RefuseHook | undefined, d: PolicyDecision, req: PolicyRequest): string | undefined {
  if (!refuse || d.result === "deny") return undefined;
  try {
    return refuse(deepFreeze(structuredClone(d)), deepFreeze(structuredClone(req)));
  } catch {
    // Never the error's message: it may name files or data.
    return REFUSED_GENERIC;
  }
}

export interface FileOptions {
  /** Encrypt with the project key (v1 format). */
  encrypt?: boolean;
  /** POSIX mode, e.g. 0o600 for unencrypted identifiable files (R19). */
  mode?: number;
  /** copyFile: the source is already in the project's encrypted format (decrypted on the way; hash of the plaintext). */
  sourceEncrypted?: boolean;
  /** copyFile: open the source without following a symbolic link (O_NOFOLLOW where available). */
  noFollow?: boolean;
}

export interface Tx {
  readonly projectId: string;
  readonly state: ProjectState;
  /** Conditions from the policy decisions (deduplicated). */
  readonly conditions: Condition[];
  readonly encrypted: boolean;
  /** True when the decision requires pseudonymized file and folder names. */
  readonly pseudonymize: boolean;
  readonly now: Date;
  /** `now` as ISO UTC with milliseconds. */
  readonly at: string;
  readonly actor: string;
  readonly device: string;
  key(): { key: Uint8Array; keyId: string };
  exists(rel: string): Promise<boolean>;
  mkdir(rel: string): Promise<void>;
  writeFile(rel: string, data: Uint8Array | string, opts?: FileOptions): Promise<void>;
  /**
   * FR-780 (R715): the stop a read of a source inside this change carries: the turn's own (a lock of any project, the
   * library's close) and the caller's (`withSourceStop`). Undefined when there is neither.
   */
  sourceStop(): AbortSignal | undefined;
  /** Copies (or encrypts) a file to a new library path; refuses to overwrite. Given up as `CopyOptions.stop` says (FR-780). */
  copyFile(src: string, rel: string, opts?: FileOptions): Promise<{ sha256: string; bytes: number }>;
  /** Appends one line (a newline is added) to a project file, durably; undone on rollback. */
  appendLine(rel: string, line: string, opts?: { mode?: number }): Promise<void>;
  /** Moves a file or folder to `.tmp/` (restored on rollback, purged after commit). */
  trash(rel: string): Promise<void>;
  /**
   * Like `trash`, but the file or folder is destroyed once the change commits (R90 d): overwritten,
   * then removed, before the write-ahead marker goes (a crash after the commit finishes it on the
   * next open). Restored on rollback like trash.
   */
  destroy(rel: string): Promise<void>;
  /** Records the change(s) between `before` and `after` (null = create/delete). */
  record(type: EntityType, id: string, before: object | null, after: object | null): void;
  /** The entity the audit events are about. */
  entity(type: EntityType, id: string): void;
  /** Runs after commit, before the index (in-memory state updates). Must not throw. */
  onCommit(fn: () => void): void;
  /** Index work after commit. */
  index(fn: (sink: IndexSink) => void | Promise<void>): void;
}

class TxImpl implements Tx {
  readonly changes: Change[] = [];
  readonly commitHooks: Array<() => void> = [];
  readonly indexHooks: Array<(sink: IndexSink) => void | Promise<void>> = [];
  readonly trashed: string[] = [];
  /** Trash entries to overwrite before they are removed (`destroy`). */
  readonly shred: string[] = [];
  auditEntity?: { type: EntityType; id: string };
  /** FR-1108 (4): the time of the project's `manifest.json` just before this change's first write of it; undefined while it wrote none. */
  manifestBefore: number | undefined;

  constructor(
    private readonly core: RepoCore,
    readonly state: ProjectState,
    readonly conditions: Condition[],
    readonly now: Date,
    readonly log: TxnLog,
    private readonly publicMutation: boolean,
    private readonly governanceEdit?: GovernanceEditGuard,
  ) {}

  get projectId() {
    return this.state.project.id;
  }
  get encrypted() {
    return this.core.encrypted(this.state);
  }
  get pseudonymize() {
    return this.conditions.some((c) => c.type === "pseudonymize-names");
  }
  get at() {
    return this.now.toISOString();
  }
  get actor() {
    return this.core.actor;
  }
  get device() {
    return this.core.device;
  }
  key() {
    return this.core.key(this.state);
  }
  private readonly containment: ContainmentCache = { dirs: new Set() };
  /** PathEscapeError unless `abs` stays inside the project folder (no symlink escapes). */
  async guard(abs: string, inPlace = false): Promise<void> {
    await this.core.holdLock(); // FR-1151: every step of a change begins here
    const base = this.core.abs(this.state.rel);
    await assertContained(base, abs, this.containment);
    // Public callers may choose their own op name. Only the internal rules editor may replace
    // governance.yaml. Resolve aliases, including hard links for writes that affect the inode.
    if (!this.publicMutation) return;
    const name = basename(abs).toLowerCase();
    const windowsAlias = process.platform === "win32" && (name.includes("~") || name.startsWith("governance.yaml"));
    if (!inPlace && name !== "governance.yaml" && !windowsAlias) return;
    const rules = join(base, "governance.yaml");
    if (abs === rules) throw new GovernanceViolationError(REFUSED_GENERIC);
    try {
      const target = await fsp.stat(abs, { bigint: true });
      const original = await fsp.stat(rules, { bigint: true });
      if (target.dev === original.dev && target.ino === original.ino) throw new GovernanceViolationError(REFUSED_GENERIC);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
  }
  exists(rel: string) {
    return exists(this.core.abs(rel));
  }
  sourceStop(): AbortSignal | undefined {
    const stops = [this.core.turnStop(), currentSourceStop()].filter((x): x is AbortSignal => x !== undefined);
    return stops.length <= 1 ? stops[0] : AbortSignal.any(stops);
  }

  async mkdir(rel: string): Promise<void> {
    const abs = this.core.abs(rel);
    await this.guard(abs);
    // Record the outermost folder this call will create, before creating it. That folder is created
    // on its own (not recursively): EEXIST means someone else made it, so it is not ours to remove
    // on undo; its step is taken back and the next missing folder below it is tried.
    for (;;) {
      let first: string | undefined;
      for (let cur = abs; !(await exists(cur)); cur = dirname(cur)) first = cur;
      if (!first) return;
      await this.log.createdDir(first);
      await seams.beforeMkdir?.(first);
      await this.core.holdLock();
      try {
        await fsp.mkdir(first);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
        await this.log.retractDir(first);
        continue;
      }
      // Made: its completion line records its identity, so that an undo removes only this folder (R526 M2).
      await this.log.dirMade(first);
      if (first !== abs) await makeInside(this.core.root, abs);
      return;
    }
  }

  private async payload(data: Uint8Array | string, opts: FileOptions): Promise<Uint8Array | string> {
    if (!opts.encrypt) return data;
    const { key, keyId } = this.key();
    return encryptBytes(key, keyId, data);
  }

  async writeFile(rel: string, data: Uint8Array | string, opts: FileOptions = {}): Promise<void> {
    const abs = this.core.abs(rel);
    await this.guard(abs);
    const bytes = await this.payload(data, opts);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const expected = this.governanceEdit && rel === `${this.state.rel}/governance.yaml` ? this.governanceEdit : undefined;
    if (expected || await exists(abs)) {
      try {
        await this.log.replaced(abs, (await fsp.stat(abs)).mode & 0o777, sha256, expected);
      } catch (err) {
        if (expected && (err as NodeJS.ErrnoException).code === "ENOENT") throw expected.conflict();
        throw err;
      }
    } else await this.log.created(abs, sha256);
    // Small files (source.json, project.json, batch records) are written synchronously: cheaper
    // than the thread-pool round trips of the asynchronous path, with the same guarantees.
    await this.core.holdLock();
    if (this.manifestBefore === undefined && rel === `${this.state.rel}/manifest.json`) this.manifestBefore = await manifestTime(this.core.root, this.state.rel);
    if (bytes.length <= SMALL_FILE_BYTES) await writeSmallFileAtomic(abs, bytes, { mode: opts.mode });
    else await writeFileAtomic(abs, bytes, { mode: opts.mode, [beforePlace]: () => this.core.holdLock() });
    // Inside a folder this change created there is no line before the write: its completion line says the file
    // holds these bytes once they are durable (R503 c 1, R519 (2)).
    if (this.log.inCreatedDir(abs)) await this.log.completed(abs, sha256);
  }

  async copyFile(src: string, rel: string, opts: FileOptions = {}): Promise<{ sha256: string; bytes: number }> {
    const abs = this.core.abs(rel);
    await this.guard(abs);
    if (await exists(abs)) throw new Error(`refusing to overwrite ${rel}`);
    await this.log.created(abs);
    let decode: ((r: Readable) => Readable) | undefined;
    if (opts.sourceEncrypted) {
      const { key, keyId } = this.key();
      decode = (r) => r.pipe(decryptStream((id) => (id === keyId ? key : undefined)));
    }
    // FR-780: the copy reads the source inside the change: given up under a stop once its source stops answering.
    const stop = this.sourceStop();
    // FR-1151: a long copy may be slept through: the lock is asked again before the file goes to its place.
    const nf = { [beforePlace]: () => this.core.holdLock(), ...(opts.noFollow ? { noFollow: true } : {}), ...(stop ? { stop } : {}) };
    let copied: { sha256: string; bytes: number; storedSha256: string };
    if (!opts.encrypt) copied = await copyFileAtomic(src, abs, { mode: opts.mode, ...nf, ...(decode ? { decode } : {}) });
    else {
      const { key, keyId } = this.key();
      copied = await copyFileAtomic(src, abs, { mode: opts.mode, ...nf, ...(decode ? { decode } : {}), transform: (r) => r.pipe(encryptStream(key, keyId)) });
    }
    // The copy is durable (synced and renamed into place): its completion line carries the hash of the bytes as stored,
    // hashed in the same pass (R503 c 1, R519 (2)). Without it, the file at the path is the change's half-written copy.
    await this.log.completed(abs, copied.storedSha256);
    return { sha256: copied.sha256, bytes: copied.bytes };
  }

  async appendLine(rel: string, line: string, opts: { mode?: number } = {}): Promise<void> {
    if (line.includes("\n")) throw new TypeError("appendLine: the line must not contain a newline");
    const abs = this.core.abs(rel);
    await this.mkdir(rel.slice(0, rel.lastIndexOf("/")));
    await this.guard(abs, true);
    await appendDurable(abs, `${line}\n`, opts.mode, async (u) => {
      await this.log.append(u);
      await this.core.holdLock();
    }, () => this.core.keepsLock());
  }

  trash(rel: string): Promise<void> {
    return this.moveToTrash(rel, false);
  }

  destroy(rel: string): Promise<void> {
    return this.moveToTrash(rel, true);
  }

  private async moveToTrash(rel: string, shred: boolean): Promise<void> {
    const from = this.core.abs(rel);
    await this.guard(from, shred);
    this.containment.dirs.clear(); // folders move away: check again from here on
    const dir = join(this.core.root, ".tmp");
    await makeInside(this.core.root, dir);
    const to = join(dir, `trash-${this.log.id}-${randomBytes(8).toString("hex")}`);
    await assertContained(dir, to);
    // The original's identity (file number, time of birth) before it moves, on the line written before the rename
    // (R519 (3), R526); none when the file system gives no time of birth.
    const identity = await identityOf(from, "trash-before");
    await this.log.trashed(from, to, shred, identity);
    await this.core.holdLock();
    await renameWithRetry(from, to);
    this.trashed.push(to);
    if (shred) this.shred.push(to);
    // Recorded only where it is seen to hold (R526): the kept copy is looked at once more; where the identity did not
    // survive the rename (or cannot be seen), a second line for the same move says so, after the step, as a completion
    // line is written.
    if (identity) {
      const after = await identityOf(to, "trash-after").catch(() => undefined);
      if (after?.ino !== identity.ino || after.birthtimeNs !== identity.birthtimeNs) await this.log.identityNotKept(from, to);
    }
  }

  record(type: EntityType, id: string, before: object | null, after: object | null): void {
    this.changes.push(
      ...diffToChanges(before, after, { at: this.at, author: this.actor, device: this.device, projectId: this.projectId, entity: { type, id } }),
    );
  }

  entity(type: EntityType, id: string): void {
    this.auditEntity = { type, id };
  }

  onCommit(fn: () => void): void {
    this.commitHooks.push(fn);
  }

  index(fn: (sink: IndexSink) => void | Promise<void>): void {
    this.indexHooks.push(fn);
  }
}

/** Change log files in unencrypted projects are always owner-only (R19). */
export const CHANGE_LOG_MODE = 0o600;

function denyOf(reason: string, warnings: string[] = []): PolicyDecision {
  return { result: "deny", reason, warnings };
}

/**
 * Conditions the project cannot honour make the decision a deny (fail closed). `locationUnread` (R770, FR-787): the
 * store's file is treated as located only because its details could not be read; the refusal says so (same decision).
 *
 * FR-1073: the location condition of an `export` is not honoured by encryption, so it is no refusal there: the export takes
 * the place out of its own copies, or leaves the file out, by the condition's mode, which the decision still carries
 * (export/project-export.ts, the only export that asks with `hasLocation: true`). Whoever adds another one must do the same.
 *
 * Exported (package-internal) only for `honouredDecision` (FR-1287: a Zotero Web import's preview); nothing here changes.
 */
export function enforceConditions(core: RepoCore, st: ProjectState, action: PolicyRequest["action"], d: PolicyDecision, locationUnread = false): PolicyDecision {
  if (d.result !== "allow_with_conditions") return d;
  const encrypted = core.encrypted(st);
  if (!encrypted && action !== "export" && d.conditions.some((c) => c.type === "location")) {
    return denyOf(locationUnread ? LOCATION_NEEDS_ENCRYPTION_UNREAD : LOCATION_NEEDS_ENCRYPTION, d.warnings);
  }
  for (const c of d.conditions) {
    if (c.type === "encrypt" && !encrypted) {
      return denyOf(GOVERNANCE_NEEDS_ENCRYPTION_REASON, d.warnings);
    }
    if (c.type === "pseudonymize-names" && !encrypted) {
      return denyOf(GOVERNANCE_NEEDS_PSEUDONYM_MAP_REASON, d.warnings);
    }
  }
  return d;
}

function auditDecision(d: PolicyDecision): AuditInput["decision"] {
  if (d.result === "deny") return { result: "deny", reason: d.reason };
  if (d.result === "allow_with_conditions") return { result: d.result, conditions: d.conditions };
  return { result: "allow" };
}

async function governanceOf(core: RepoCore, st: ProjectState) {
  const raw = await readMaybe(core.abs(`${st.rel}/governance.yaml`));
  if (!raw) throw new Error("governance.yaml is missing");
  return parseGovernance(raw.toString("utf8"));
}

/**
 * Step 1 of a mutation: evaluates each request with the researcher's tz and `now` (R17). A
 * governance file that cannot be read or parsed denies (fail closed); conditions the project cannot
 * honour deny. A deny is audited and thrown as PolicyDeniedError. Caller holds `core.serial`.
 * Exported (package-internal) only so a backup can be decided again at its commit point (R138), in
 * the same write-queue turn as its commit; nothing else here changes.
 */
export async function decide(
  core: RepoCore,
  st: ProjectState,
  reqs: MutateRequest | MutateRequest[],
  at: string,
  op: string,
  entity: MutateOptions["entity"],
  refuse?: RefuseHook,
  unauditedDeny = false,
  fallback?: GovernanceConfig,
  prepareBrowserCapture?: InternalMutateOptions["prepareBrowserCapture"],
): Promise<Array<{ req: PolicyRequest; d: PolicyDecision }>> {
  let cfg: ReturnType<typeof parseGovernance> | undefined;
  try {
    cfg = await governanceOf(core, st);
  } catch {
    // Diagnostics can contain paths or excerpts of the rules. Neither belongs in the audit or refusal.
    cfg = fallback;
  }
  const legalCategory = prepareBrowserCapture?.(cfg);
  const allowed: Array<{ req: PolicyRequest; d: PolicyDecision }> = [];
  for (const r of Array.isArray(reqs) ? reqs : [reqs]) {
    const req: PolicyRequest = { ...r, projectId: st.project.id, actor: r.actor ?? core.actor, now: r.now ?? at, tz: r.tz ?? core.zoneOf(st.project) };
    let d = enforceConditions(core, st, req.action, cfg ? evaluate(cfg, req) : denyOf("Policy could not be evaluated"), req.store?.locationUnread === true);
    const refused = runRefuse(refuse, d, req);
    if (refused) d = denyOf(refused, d.warnings);
    if (d.result === "deny") {
      if (unauditedDeny) throw new PolicyDeniedError(d.reason, req.action);
      await core.auditNow(st, {
        ...core.auditBase(st, at),
        action: req.action,
        entity,
        decision: auditDecision(d),
        details: { op, ...(legalCategory ? { legalCategory } : {}), ...(d.warnings.length ? { warnings: d.warnings } : {}) },
      });
      throw new PolicyDeniedError(d.reason, req.action);
    }
    allowed.push({ req, d });
  }
  return allowed;
}

/**
 * Package-internal: a policy decision for work that writes nothing to the library by itself (local
 * processing by the media worker). Same guards and evaluation as `runMutation` step 1: a deny is
 * audited and thrown as PolicyDeniedError; an allow is returned (not audited; whatever the work
 * produces is stored, and audited, through `runMutation`).
 */
export async function authorizeOnly(
  core: RepoCore,
  projectId: string,
  req: MutateRequest,
  opts: InternalMutateOptions & {
    /** Recheck capture permission under the same rules as the preflight's store decision. */
    recheckCapture?: NonNullable<PolicyRequest["capture"]>;
    /** Also audit an allow, as this one event (the caller then skips re-evaluating the request when storing). */
    auditAllow?: { details: Record<string, unknown> };
  } = {},
): Promise<PolicyDecision> {
  core.assertWritable();
  return core.serial(async () => {
    core.assertWritable();
    const st = core.state(projectId);
    if (st.recoveryPending) throw new RecoveryPendingError(projectId, pendingReason(st));
    core.assertUnlocked(st);
    const at = core.clock().toISOString();
    const op = opts.op ?? "authorize";
    const requests: MutateRequest[] = opts.recheckCapture ? [{ action: "capture", capture: opts.recheckCapture }, req] : [req];
    const allowed = await decide(core, st, requests, at, op, opts.entity, opts.refuse, false, undefined, opts.prepareBrowserCapture);
    const decision = allowed.at(-1)!.d;
    if (opts.auditAllow) {
      await core.auditNow(st, {
        ...core.auditBase(st, at),
        action: req.action,
        entity: opts.entity ?? { type: "project", id: projectId },
        decision: auditDecision(decision),
        details: { op, ...opts.auditAllow.details, ...(decision.warnings.length ? { warnings: decision.warnings } : {}) },
      });
    }
    return decision;
  });
}

/** Inspect only the sealed input to this commit. The rules editor decides whether to stamp it. */
function stampedPictureComments(input: AuditInput, projectId: string, edit: GovernanceEditGuard): boolean {
  if (input.action !== "store" || input.projectId !== projectId || input.entity?.type !== "project" ||
      input.entity.id !== projectId || input.details?.op !== "project.governance" ||
      (input.decision?.result !== "allow" && input.decision?.result !== "allow_with_conditions")) return false;
  const stamp = input.details.pictureComments;
  if (!stamp || typeof stamp !== "object" || Array.isArray(stamp) || Object.keys(stamp).length !== 4) return false;
  const { v, action, beforeSha256, afterSha256 } = stamp as Record<string, unknown>;
  return v === 1 && typeof beforeSha256 === "string" && /^[0-9a-f]{64}$/.test(beforeSha256) &&
    typeof afterSha256 === "string" && /^[0-9a-f]{64}$/.test(afterSha256) &&
    beforeSha256 === edit.baseSha256 && (edit.carry ? action === "carry" : action === "enable" && beforeSha256 !== afterSha256);
}

export async function runMutation<T>(
  core: RepoCore,
  projectId: string,
  reqs: MutateRequest | MutateRequest[],
  fn: (tx: Tx) => Promise<T>,
  opts: InternalMutateOptions = {},
): Promise<T> {
  core.assertWritable();
  // FR-783: a source read of the change that falls silent is reported to this turn (`RepoCore.sourceWait`).
  return core.serial(() => withSourceWaitReport(core.sourceWaitReport(projectId), async () => {
    core.assertWritable();
    const st = core.state(projectId);
    if (st.recoveryPending) throw new RecoveryPendingError(projectId, pendingReason(st));
    core.assertUnlocked(st);
    const now = core.clock();
    const at = now.toISOString();
    const op = opts.op ?? "mutate";

    // 1. Policy (a deny is audited and thrown).
    const allowed = await decide(core, st, reqs, at, op, opts.entity, opts.refuse, opts.unauditedDeny === true, opts.unreadablePolicyFallback, opts.prepareBrowserCapture);
    const conditions: Condition[] = [];
    for (const { d } of allowed) {
      if (d.result !== "allow_with_conditions") continue;
      for (const c of d.conditions) if (!conditions.some((x) => JSON.stringify(x) === JSON.stringify(c))) conditions.push(c);
    }

    // Before the change's marker: a roll-back expects only the change's own entries after its start. The log's end is known
    // after this too (FR-989): the marker and the roll-back below keep it.
    await core.recordLogFinding(st, at);

    // 2–4. Files, change log, audit (commit point); roll everything back on failure.
    const headBefore = st.audit.head;
    const log = new TxnLog(core.root, projectId, st.rel, allowed.length, st.audit.head?.seq ?? 0, () => core.holdLock());
    const tx = new TxImpl(core, st, conditions, now, log, opts.publicMutation === true, opts.governanceEdit);
    if (opts.entity) tx.entity(opts.entity.type, opts.entity.id);
    // appendDurable writes synchronously after recording the undo. Check even between the two
    // decisions, while throwing still undoes the source, changes and any first audit entry together.
    const onPlan = async (u: AppendUndo) => {
      await log.append(u);
      await core.holdLock(); // FR-1151: the commit point; nothing is awaited between this and the line
      opts.pageCaptureStop?.throwIfAborted();
    };
    let result: T;
    // FR-897: the project's stamp before this change's own lines, read from the files (not from memory).
    let stampBefore: Stamp | undefined;
    let pictureComments: PictureCommentUpdate | undefined = op === "project.governance" ? "clear" : undefined;
    try {
      result = await fn(tx);
      const seal = core.encrypted(st)
        ? (() => {
            const { key, keyId } = core.key(st);
            return (json: string) => sealLine(key, keyId, projectId, json);
          })()
        : undefined;
      maybeCrash("before-changes");
      // Unencrypted change logs hold entity values in the clear: always 0600 (R19).
      // The change log and audit folders must be real folders inside the project too.
      await tx.guard(core.abs(`${st.rel}/changes/x`));
      await tx.guard(join(st.audit.dir, "x"));
      if (core.index.forChange && (tx.changes.length || tx.indexHooks.length)) {
        stampBefore = await stampFor(core.root, st.rel, st.data, core.keyRing).catch(() => undefined);
        // FR-1108 (4): an encrypted project's stamp holds its manifest's time. A change that wrote the manifest itself
        // (`putManifest`) reads its own write here: in its place goes the time the file had just before that write, so
        // that the stamp moves only when the manifest was the recorded one until then. A change that wrote none keeps
        // this reading: when the manifest was rewritten from outside before its time was read here, the stamp does not
        // move; when after that, until the reading after the commit has read the time, it moves and takes the rewritten manifest's time (FR-1220 (3)).
        if (stampBefore?.mode === "changes" && stampBefore.mtimeMs !== undefined && tx.manifestBefore !== undefined) stampBefore = { ...stampBefore, mtimeMs: tx.manifestBefore };
      }
      await appendChanges(core.abs(`${st.rel}/changes`), tx.changes, seal, seal ? undefined : CHANGE_LOG_MODE, onPlan, () => core.keepsLock());
      maybeCrash("before-audit");
      const sealedReason = seal && opts.sealedReason ? opts.sealedReason : undefined;
      for (const [i, { req, d }] of allowed.entries()) {
        if (i > 0) maybeCrash("between-audit");
        const input: AuditInput = {
          ...core.auditBase(st, at),
          action: req.action,
          entity: opts.entityFor?.(i) ?? tx.auditEntity,
          decision: auditDecision(d),
          details: { op, ...(typeof opts.auditDetails === "function" ? opts.auditDetails() : opts.auditDetails), txn: log.id, changes: tx.changes.length, ...(d.warnings.length ? { warnings: d.warnings } : {}) },
        };
        if (sealedReason !== undefined) {
          // Only for an entry that records the reason by its keyed digest (R369 b); never beside the text or an unkeyed digest.
          const { key, keyId } = core.key(st);
          const d = input.details as Record<string, unknown>;
          const mac = d.reasonMac;
          if (mac !== reasonMac(key, sealedReason) || d.reason !== undefined || d.reasonSha256 !== undefined) throw new Error("a sealed reason needs an audit entry that records only its keyed digest");
          const next = await st.audit.peek(input);
          await tx.appendLine(`${st.rel}/${AUDIT_REASONS_FILE}`, sealedReasonLine(key, keyId, projectId, { seq: next.seq, hash: next.hash, reasonMac: mac, text: sealedReason }));
          maybeCrash("after-sealed-reason");
        }
        const { event } = await st.audit.append(input, onPlan, () => core.keepsLock());
        const edit = opts.governanceEdit;
        if (edit && op === "project.governance" && allowed.length === 1 && stampedPictureComments(event, projectId, edit)) {
          pictureComments = edit.carry ? edit.prior ?? "clear" : "enable";
        }
      }
      maybeCrash("before-marker-delete");
    } catch (err) {
      if (err instanceof SimulatedCrash) throw err; // tests: the process "died" here
      // FR-1151: the library is another computer's by now. This change is not undone here: what it did is undone (or has
      // been already) by the opening of whoever holds the library, from the marker; an undo here could cut that one's lines.
      // A step refused for want of an answer has asked already: not a second time.
      const undone = (err instanceof ReadOnlyLibraryError ? core.lockHeld() : await core.keepsLock()) ? await log.undo(() => core.keepsLock()) : undefined;
      if (undone === undefined || undone.stopped) {
        giveUpLock(core.library);
        st.audit.head = headBefore;
        st.recoveryPending = true;
        throw new ReadOnlyLibraryError(core.library.readOnlyReason);
      }
      if (undone.ok) {
        st.audit.head = headBefore;
        await log.finish().catch(() => {});
      } else {
        // Keep the marker so the next open can finish the rollback, and stop writing to this
        // project until then: later writes could otherwise be undone by that recovery.
        st.recoveryPending = true;
        // FR-736: said at once, with its state, so that the researcher is offered the list of interrupted changes
        // (the refusal of every later write points to this warning); resolving the change takes it away.
        const attempt = { causes: undone.causes, stepFailed: undone.stepFailed === true, ...((await copyKeptOf(core.root, log.marker, undone)) ? { copyKept: true as const } : {}) };
        core.rollbackAttempts.set(log.id, attempt);
        const state = stateOf(attempt);
        core.integrityWarnings.push({
          projectId,
          kind: "rolled-back-incomplete-write",
          // R528 M5: the command line's detail is true of the state (never a retry where retrying cannot help).
          detail: `${incompleteDetail(state, "in-process")} (transaction ${log.id})`,
          ...(undone.causes.length ? { causes: undone.causes } : {}),
          rollback: state,
        });
        // The paths it names stay half changed until then: a read of a source among them says so (R473 I1).
        st.unfinished = new Set([...(st.unfinished ?? []), ...markerPaths(log.marker)]);
        st.audit.head = (await AuditStore.load(st.audit.dir).catch(() => null))?.store.head ?? headBefore;
      }
      throw err;
    }
    // Destroyed files are overwritten before the marker goes; if that fails the marker stays, and
    // the next open (which resolves it as committed) overwrites them then.
    let shredded = true;
    for (const t of tx.shred) {
      try {
        await shredPath(t);
      } catch {
        shredded = false;
      }
    }
    if (shredded) await log.finish().catch(() => {}); // a leftover marker is resolved as committed on next open

    // 5. Committed.
    await core.updateAnchor(st, at, pictureComments);
    for (const h of tx.commitHooks) h();
    for (const t of tx.trashed) if (shredded || !tx.shred.includes(t)) await fsp.rm(t, { recursive: true, force: true }).catch(() => {});
    const wants = core.index.forChange !== undefined && (tx.changes.length > 0 || tx.indexHooks.length > 0);
    // Called as a method: the view passes calls on to `core.index` itself. `after` is read at the change's end.
    const view = wants ? core.index.forChange!(projectId, () => changeStamps(core, st, stampBefore, tx.changes)) : undefined;
    let hookFailed = false;
    for (const h of tx.indexHooks) {
      try {
        await h(view ?? core.index);
      } catch (error) {
        hookFailed = true;
        core.indexErrors.push({ op, error });
      }
    }
    // FR-897: one stamp move per change, after every row it owes the index is written, never after a failed one; then
    // the checkpoint a hook asked for, whatever happened (R868 1).
    if (view) {
      try {
        await view.finish(!hookFailed);
      } catch (error) {
        core.indexErrors.push({ op, error });
      }
    }
    return result;
  }));
}

/** FR-897: what a committed change read of its project's stamp; `after` is read from the files, as the staleness check reads it. */
async function changeStamps(core: RepoCore, st: ProjectState, before: Stamp | undefined, changes: readonly Change[]): Promise<ChangeStamps | undefined> {
  if (!before) return undefined;
  const after = await stampFor(core.root, st.rel, st.data, core.keyRing).catch(() => undefined);
  return after ? { before, after, own: new Set(changes.map((c) => c.id)) } : undefined;
}
