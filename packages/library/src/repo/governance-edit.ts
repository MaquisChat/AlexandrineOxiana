/**
 * Editing a project's governance.yaml (Task 30, R96, R98, R99): the new text must parse with the
 * core schema; the edit names the version it was made from (`baseSha256`, the SHA-256 of the file
 * as read, "" bytes when there is none) and is refused with GovernanceConflictError when the file
 * changed since. Inside the governed change (under the repository's serial lock) the current file
 * is read again and compared: a change that loosens any control (`loosenedControls`) or asks for
 * less than a selected profile requires (a new effectivePolicy violation) needs a written reason,
 * recorded on the audit event.
 *
 * R397 a: a current file that is missing or that the engine cannot
 * read may be replaced by readable rules: the edit is then decided as a change from the default
 * rules (DEFAULT_GOVERNANCE, the strictest) to the new ones, ALWAYS needs a reason (whatever the new
 * rules say), and is audited with `rulesFile: "missing" | "unreadable"`. The write itself is
 * evaluated under the new rules (`unreadablePolicyFallback`): the engine has no rules of the project
 * to judge it by, and the defaults would refuse it in any project that is not encrypted (they ask
 * for encryption at rest). Every other change in the project stays refused until then.
 */
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { DEFAULT_GOVERNANCE, blank, effectivePolicy, instagramPictureCommentsAllowed, loosenedControls, parseGovernance, type GovernanceConfig, type Violation } from "@ao/core";
import { GOVERNANCE_NEEDS_ENCRYPTION_REASON } from "@ao/shared";
import { GovernanceViolationError, InvalidInputError, ProjectLockedError } from "./errors.js";
import { readMaybe } from "./io.js";
import { auditedReasonIn } from "./audit-reasons.js";
import type { Head } from "./audit-store.js";
import { runMutation, type GovernanceEditGuard } from "./mutate.js";
import { pictureCommentFields, verifyPictureCommentApproval } from "./picture-comment-approval.js";
import type { ProjectState, RepoCore } from "./state.js";

/** Longest governance.yaml accepted (bytes). */
export const GOVERNANCE_MAX_BYTES = 64 * 1024;
/** Why the current rules file is being replaced without rules to compare with (R397 a). */
export type GovernanceRepair = "missing" | "unreadable";

const PICTURE_COMMENTS = "consent.instagramPictureComments";
export const GOVERNANCE_LOOSENING_REASON = "This change loosens the project's rules, so it needs a reason";

export class GovernanceLooseningError extends Error {
  override name = "GovernanceLooseningError";
  constructor(
    /** Controls the edit makes looser than before. */
    readonly loosened: string[],
    /** Controls where the edit asks for less than a selected profile requires. */
    readonly violations: Violation[],
    /** Set when the current file is missing or cannot be read: the change is compared with the default rules (R397 a). */
    readonly repair?: GovernanceRepair,
  ) {
    // Keep the control and its exception in the structured details only.
    const display = (control: string) => control !== PICTURE_COMMENTS && control !== `exceptions.${PICTURE_COMMENTS}`;
    const parts = [
      ...loosened.filter(display).map((c) => `${c} is looser than ${repair ? "the strictest rules" : "before"}`),
      ...violations.filter((v) => display(v.control)).map((v) => `${v.control}: the ${v.profile} profile requires ${JSON.stringify(v.required)} (this asks for ${JSON.stringify(v.actual)})`),
    ];
    const head = repair
      ? `The project's rules file ${repair === "missing" ? "is missing" : "cannot be read"}, so putting rules back needs a reason`
      : GOVERNANCE_LOOSENING_REASON;
    super(parts.length ? `${head}: ${parts.join("; ")}` : `${head}.`);
  }
}

/** The rules file changed since the version the edit was made from. */
export class GovernanceConflictError extends Error {
  override name = "GovernanceConflictError";
  constructor() {
    super("The project's rules were changed since you opened them. Reload them and make your change again.");
  }
}

export interface GovernanceEditOptions {
  baseSha256: string;
  /** For ordinary edits, including unrelated changes during a carry. Never approves picture comments. */
  reason?: string;
  pictureComments?: { action: "enable"; reason: string; by: string } | { action: "carry" };
}

export interface GovernanceEditResult {
  /** Profile minimums the new text asks to go below (the effective policy still applies them). */
  violations: Violation[];
  /** Controls loosened by the edit (recorded with the reason). */
  loosened: string[];
  /** SHA-256 of the file now (the base for the next edit). */
  sha256: string;
}

export const sha256Of = (bytes: Buffer | string): string => createHash("sha256").update(bytes).digest("hex");

/**
 * The rules file as read: there, missing (no file; R397 a), or something that cannot be opened in
 * its place (a folder, a file without permission, R397 e; a link whose target is missing, R421 b).
 */
export type GovernanceFileState = "present" | "missing" | "unopenable";

/** Why a save cannot replace what is in the rules file's place (R397 e). */
export const GOVERNANCE_UNOPENABLE_SAVE =
  "The rules file could not be opened (something other than a readable file, such as a folder or a link to a file that is not there, is in its place), so it cannot be replaced from here. Remove it from the project's folder, then save the rules again.";

/**
 * The rules file's bytes, or null when nothing is in its place. A symbolic link whose target is
 * missing is not "nothing" (R421 b: a save could not replace it, the transaction refuses to write
 * through a link): it throws a file-system error, as a folder does.
 */
async function readRulesBytes(path: string): Promise<Buffer | null> {
  const buf = await readMaybe(path);
  if (buf) return buf;
  try {
    await lstat(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  throw Object.assign(new Error("governance.yaml is a link to a file that is not there"), { code: "ENOENT" });
}

/**
 * The file as written (the empty text when there is none), its SHA-256, and whether it is there at
 * all. Throws when something that cannot be opened is in its place (callers fail closed on that).
 */
export async function readGovernance(core: RepoCore, projectId: string): Promise<{ yaml: string; sha256: string; file: "present" | "missing" }> {
  const st = core.state(projectId);
  const buf = await readRulesBytes(core.abs(`${st.rel}/governance.yaml`));
  const raw = buf ?? Buffer.alloc(0);
  return { yaml: raw.toString("utf8"), sha256: sha256Of(raw), file: buf ? "present" : "missing" };
}

/**
 * As `readGovernance`, but something that cannot be opened in the file's place is answered as
 * `file: "unopenable"` with the empty text, never thrown (R397 e: the rules' screen says so).
 */
export async function readGovernanceFile(core: RepoCore, projectId: string): Promise<{ yaml: string; sha256: string; file: GovernanceFileState }> {
  try {
    return await readGovernance(core, projectId);
  } catch (err) {
    if (!isFsError(err)) throw err;
    return { yaml: "", sha256: sha256Of(Buffer.alloc(0)), file: "unopenable" };
  }
}

/** A file-system error (EISDIR, EACCES, ELOOP, …), not a project that is unknown or locked. */
const isFsError = (err: unknown): boolean => typeof (err as NodeJS.ErrnoException | null)?.code === "string" && /^E[A-Z]+$/.test((err as NodeJS.ErrnoException).code!);

/** The rules file's bytes for the edit; something that cannot be opened in its place refuses the save (R397 e). */
async function readForEdit(path: string): Promise<Buffer | null> {
  try {
    return await readRulesBytes(path);
  } catch (err) {
    if (isFsError(err)) throw new InvalidInputError(GOVERNANCE_UNOPENABLE_SAVE);
    throw err;
  }
}

const key = (v: Violation) => `${v.profile}\u0000${v.control}`;

const validField = (text: unknown): text is string =>
  typeof text === "string" && !/\p{Cs}/u.test(text) && !blank(text.replace(/\p{Cc}/gu, ""));

// R421 a: preserve the existing test for ordinary reasons, including repairs.
const ordinaryReason = (reason: unknown): string =>
  typeof reason === "string" && reason.replace(/[\s\p{Cf}]/gu, "") !== "" ? reason.trim() : "";

/** Read each field once before queuing. Never let the approver or an unrelated reason mask a blank. */
function editReason({ reason, pictureComments }: GovernanceEditOptions):
  | { action: "enable"; reason: string; why: string; by: string }
  | { action?: "carry"; reason: string } {
  if (pictureComments === undefined) return { reason: ordinaryReason(reason) };
  if (!pictureComments || typeof pictureComments !== "object") throw new GovernanceConflictError();
  const { action } = pictureComments;
  if (action === "enable") {
    const { reason: rawWhy, by: rawBy } = pictureComments;
    if (reason !== undefined || !validField(rawWhy) || !validField(rawBy)) throw new GovernanceLooseningError([PICTURE_COMMENTS], []);
    const why = rawWhy.trim();
    const by = rawBy.trim();
    return { action, reason: `${why} (${by})`, why, by };
  }
  if (action !== "carry") throw new GovernanceConflictError();
  return { action, reason: ordinaryReason(reason) };
}

/** A running turn can still see the key after a lock request. Do not report or grant approval then. */
function checkApprovalState(core: RepoCore, st: ProjectState, locks: number | undefined): void {
  const id = st.project.id;
  if (st.recoveryPending || st.auditUnverified || core.state(id) !== st) throw new GovernanceConflictError();
  if (!core.encrypted(st)) return;
  if (core.pendingLocks.has(id) || core.lockAsks.get(id) !== locks || !core.keyRing.isPubliclyUnlocked(core.key(st).keyId)) {
    throw new ProjectLockedError(id);
  }
}

/** A symlink can point to a file editable outside Governance, even when its bytes match the approval. */
async function readApprovalRules(core: RepoCore, st: ProjectState): Promise<Buffer> {
  const path = core.abs(`${st.rel}/governance.yaml`);
  try {
    const seen = await lstat(path, { bigint: true });
    if (!seen.isFile()) throw new GovernanceConflictError();
    const sameFile = (current: typeof seen) => current.isFile() && current.dev === seen.dev && current.ino === seen.ino;
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!sameFile(await file.stat({ bigint: true }))) throw new GovernanceConflictError();
      const raw = await file.readFile();
      if (!sameFile(await lstat(path, { bigint: true }))) throw new GovernanceConflictError();
      return raw;
    } finally {
      await file.close();
    }
  } catch (err) {
    if (isFsError(err)) throw new GovernanceConflictError();
    throw err;
  }
}

/** Caller holds the serial turn. Re-read the rules after checking the audit and sealed reasons. */
async function approvedRules(
  core: RepoCore,
  st: ProjectState,
  rules: GovernanceConfig,
  sha256: string,
  onVerified?: (head: Head, pin: Head) => void,
): Promise<boolean> {
  if (rules.consent.instagramPictureComments !== true) return false;
  const verified = await verifyPictureCommentApproval(core, st, sha256, onVerified);
  if (!instagramPictureCommentsAllowed(rules, verified)) return false;
  return sha256Of(await readApprovalRules(core, st)) === sha256;
}

export async function hasPictureCommentApproval(core: RepoCore, projectId: string, expectedSha256?: string): Promise<boolean> {
  try {
    const st = core.state(projectId);
    const locks = core.lockAsks.get(projectId);
    checkApprovalState(core, st, locks);
    const read = async () => {
      checkApprovalState(core, st, locks);
      const raw = await readApprovalRules(core, st);
      checkApprovalState(core, st, locks);
      const sha256 = sha256Of(raw);
      if (expectedSha256 !== undefined && expectedSha256 !== sha256) return false;
      return approvedRules(core, st, parseGovernance(raw.toString("utf8")), sha256);
    };
    const approved = await (core.inRunningTurn() ? read() : core.serial(read));
    checkApprovalState(core, st, locks);
    return approved;
  } catch {
    return false;
  }
}

export async function setGovernance(core: RepoCore, projectId: string, yamlText: string, opts: GovernanceEditOptions): Promise<GovernanceEditResult> {
  core.assertWritable();
  if (typeof yamlText !== "string") throw new InvalidInputError("the governance text must be text");
  if (Buffer.byteLength(yamlText, "utf8") > GOVERNANCE_MAX_BYTES) throw new InvalidInputError(`governance.yaml must be at most ${GOVERNANCE_MAX_BYTES} bytes`);
  const baseSha256 = opts?.baseSha256;
  if (typeof baseSha256 !== "string" || !/^[0-9a-f]{64}$/.test(baseSha256)) {
    throw new InvalidInputError("the version of the rules this change was made from (baseSha256) is required");
  }
  const fields = editReason(opts);
  const { action, reason } = fields;
  const governanceEdit: GovernanceEditGuard = { baseSha256, carry: action === "carry", conflict: () => new GovernanceConflictError() };
  const locks = core.lockAsks.get(projectId);
  const afterSha256 = sha256Of(yamlText);
  if (reason.length > 2000) throw new InvalidInputError("the reason must be at most 2000 characters");
  const next = parseGovernance(yamlText); // GovernanceParseError for invalid text
  const effective = effectivePolicy(next);
  const st = core.state(projectId);
  if (action) checkApprovalState(core, st, locks);
  // The project's own state must satisfy the new rules (as at creation).
  if (!st.project.encryption.enabled) {
    const p = effective.policy;
    if (p.encryption.atRest === "required") throw new GovernanceViolationError(GOVERNANCE_NEEDS_ENCRYPTION_REASON);
    if (p.identifiability.containsIdentifiable && p.identifiability.pseudonymizeFileNames) {
      throw new GovernanceViolationError("This project contains identifiable data and pseudonymizes file names; that needs an encrypted project");
    }
  }
  // Is the current file there and readable? (Decides the policy the write itself is evaluated under.)
  const pre = action
    ? { file: "present", yaml: (await readApprovalRules(core, st)).toString("utf8") }
    : await readGovernanceFile(core, projectId);
  if (pre.file === "unopenable") throw new InvalidInputError(GOVERNANCE_UNOPENABLE_SAVE);
  let repairing = pre.file === "missing";
  try {
    if (pre.yaml) parseGovernance(pre.yaml);
  } catch {
    repairing = true;
  }
  let result: { loosened: string[]; fresh: Violation[]; repair: GovernanceRepair | undefined } | undefined;
  await runMutation(
    core,
    projectId,
    { action: "store", store: { identifiable: false, hasLocation: false } },
    async (tx) => {
      // Under the serial lock: the file as it is now, and the decision made against it.
      const buf = action ? await readApprovalRules(core, st) : await readForEdit(core.abs(`${st.rel}/governance.yaml`));
      const raw = buf ?? Buffer.alloc(0);
      if (sha256Of(raw) !== baseSha256) throw new GovernanceConflictError();
      let cur: GovernanceConfig | undefined;
      let repair: GovernanceRepair | undefined = buf ? undefined : "missing";
      if (buf) {
        try {
          cur = raw.length ? parseGovernance(raw.toString("utf8")) : DEFAULT_GOVERNANCE;
        } catch {
          repair = "unreadable";
        }
      }
      // R397 a: no rules to compare with → compared with the default (strictest) rules, and a reason is always needed.
      const from = cur ?? DEFAULT_GOVERNANCE;
      const loosened = loosenedControls(from, next);
      const before = new Set(effectivePolicy(from).violations.map(key));
      const fresh = effective.violations.filter((v) => !before.has(key(v)));
      if (action) {
        checkApprovalState(core, st, locks);
        if (action === "enable") {
          if (repair || fresh.length || loosened.some((control) => control !== PICTURE_COMMENTS)) {
            throw new GovernanceLooseningError(loosened, fresh, repair);
          }
          if (from.consent.instagramPictureComments === true || next.consent.instagramPictureComments !== true || !loosened.includes(PICTURE_COMMENTS)) {
            throw new GovernanceConflictError();
          }
        } else {
          // The commit must still have the exact audit head and pin that established approval.
          const remember = (head: Head, pin: Head) => { governanceEdit.prior = { head, pin }; };
          if (!cur || next.consent.instagramPictureComments !== true || !(await approvedRules(core, st, cur, baseSha256, remember))) {
            throw new GovernanceConflictError();
          }
          checkApprovalState(core, st, locks);
        }
      }
      // Raw requests also need a visible UTF-8 reason, but never receive an approval marker.
      const invalidReason = loosened.includes(PICTURE_COMMENTS) && !validField(reason);
      if ((repair || loosened.length || fresh.length) && (!reason || invalidReason)) throw new GovernanceLooseningError(loosened, fresh, repair);
      await tx.writeFile(`${st.rel}/governance.yaml`, yamlText);
      tx.record("project", projectId, { governanceYaml: raw.toString("utf8") }, { governanceYaml: yamlText });
      result = { loosened, fresh, repair };
    },
    {
      op: "project.governance",
      ...(action ? { governanceEdit } : {}),
      entity: { type: "project", id: projectId },
      // Known once the decision inside the change is made.
      auditDetails: () => details(),
      ...(reason ? { sealedReason: reason } : {}),
      // The old rules are missing or cannot be read: the write is judged under the new ones (a reason is required).
      ...(repairing ? { unreadablePolicyFallback: next } : {}),
    },
  );
  function details(): Record<string, unknown> {
    if (!result) return {};
    if (action) checkApprovalState(core, st, locks);
    return {
      // FR-1065 (fault 22): the day of destruction these rules name (`destroyDay`); a day only, no checksum.
      destroyAfter: effective.policy.retention.rawDataDestroyAfter,
      ...(action ? { pictureComments: { v: 1, action, beforeSha256: baseSha256, afterSha256 } } : {}),
      // Keep the original field boundary even when either text includes " (".
      ...(fields.action === "enable" ? { pictureCommentFields: pictureCommentFields(core, st, fields.why, fields.by) } : {}),
      ...(result.loosened.length ? { loosened: result.loosened } : {}),
      ...(result.fresh.length ? { violations: result.fresh.map((v) => ({ control: v.control, profile: v.profile })) } : {}),
      // R397 a: the file was replaced while the engine could not read it, and why (a word, never a path).
      ...(result.repair ? { repairedUnreadable: true, rulesFile: result.repair } : {}),
      // R362 b: in an encrypted project only that a reason was given and its keyed digest (R369 b); the text is sealed in this change.
      ...(reason ? auditedReasonIn(core, st, reason) : {}),
    };
  }
  return { violations: effective.violations, loosened: result!.loosened, sha256: afterSha256 };
}
