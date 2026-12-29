/** Projects: creation, project.json persistence, key files, lock/unlock. */
import { createHash, timingSafeEqual } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import * as fsp from "node:fs/promises";
import { join } from "node:path";
import {
  type AuditEvent,
  diffToChanges,
  effectivePolicy,
  evaluate,
  newId,
  parseGovernance,
  sanitizeSegment,
  withCollisionSuffix,
  type Project,
} from "@ao/core";
import { beforePlace, removeTempFilesOf, renameWithRetry, writeFileAtomic } from "../fs/atomic.js";
import {
  WrongPassphraseError,
  createRecoveryFile,
  generateProjectKey,
  normalizeRecoveryCode,
  unwrapKey,
  unwrapWithRecovery,
  wrapKey,
  type WrappedKey,
} from "../crypto/keys.js";
import { holdLibrary } from "../library.js";
import { AuditStore } from "./audit-store.js";
import { appendLibraryRefusal } from "./library-audit.js";
import { appendChanges } from "./changelog-store.js";
import { GovernanceViolationError, InvalidInputError, KeyFileChangedError, PolicyDeniedError, ProjectLockedError, ReadOnlyLibraryError, RecoveryPendingError } from "./errors.js";
import { GOVERNANCE_LOOSENING_REASON } from "./governance-edit.js";
import { decryptBytes, foldName, makeInside, namesIn, openLine, readMaybe, sealLine } from "./io.js";
import { CHANGE_LOG_MODE, runMutation, type Tx } from "./mutate.js";
import { SimulatedCrash, failLookIn, maybeCrash, seams } from "./seams.js";
import { lockPurges, pendingReason, severalComputers, type Manifest, type ProjectJson, type ProjectState, type RepoCore } from "./state.js";

export interface CreateProjectInput {
  name: string;
  governanceYaml: string;
  encryption: { enabled: boolean; passphrase?: string };
  targetLanguages?: string[];
}

/** `<Project>/keys/project-key.json`. The recovery code itself is never stored. */
export interface ProjectKeyFile {
  keyId: string;
  passphrase: WrappedKey;
  recovery: WrappedKey;
}

const KEY_FILE_MODE = 0o600;

/**
 * Records a refused project creation in the library's audit log (Task 50): who, what (the name
 * asked for, whether encrypted) and the rule's reason; never the passphrase. If it cannot be
 * written the refusal still stands, and the library warns (`refusal-unrecorded`, library-wide).
 * Repeats of the latest entry on the same day are counted, not appended (R154 a).
 */
async function recordCreateRefusal(core: RepoCore, at: string, name: string, encrypted: boolean, reason: string): Promise<void> {
  try {
    await appendLibraryRefusal(core, {
      at,
      actor: core.actor,
      device: core.device,
      action: "store",
      decision: { result: "deny", reason },
      details: { op: "project.create", name, encrypted },
    });
  } catch (err) {
    core.integrityWarnings.push({
      projectId: "*",
      kind: "refusal-unrecorded",
      detail: `a refused project creation could not be recorded in the library's audit log (${err instanceof Error ? err.name : "Error"})`,
    });
  }
}

/**
 * Creates `Projects/<name>/` with project.json, governance.yaml (verbatim),
 * keys/project-key.json (encrypted projects), audit/0001.jsonl and
 * changes/<YYYY-MM>.jsonl. Everything is written into a hidden staging folder
 * that is renamed into place last, so a failure leaves no half-made project.
 */
export async function createProject(
  core: RepoCore,
  input: CreateProjectInput,
): Promise<{ project: Project; recoveryCode?: string }> {
  core.assertWritable();
  const { governanceYaml } = input;
  return core.serial(async () => {
    core.assertWritable();
    if (typeof input.name !== "string" || input.name.trim() === "") throw new TypeError("project name is required");
    const cfg = parseGovernance(governanceYaml);
    const { policy } = effectivePolicy(cfg);
    const enc = input.encryption;
    const now = core.clock();
    const at = now.toISOString();
    // A refusal has no project log to go to: it is recorded in the library's audit log (Task 50).
    const refuse = async (err: GovernanceViolationError | PolicyDeniedError): Promise<never> => {
      await recordCreateRefusal(core, at, input.name, enc.enabled === true, err.message);
      throw err;
    };
    if (!enc.enabled) {
      if (policy.identifiability.containsIdentifiable && policy.identifiability.pseudonymizeFileNames) {
        await refuse(
          new GovernanceViolationError(
            "This project contains identifiable data and pseudonymizes file names; the pseudonym map must be stored encrypted, so enable encryption for this project",
          ),
        );
      }
      if (policy.encryption.atRest === "required") {
        await refuse(new GovernanceViolationError("Governance requires encryption at rest; enable encryption for this project"));
      }
    } else if (typeof enc.passphrase !== "string" || enc.passphrase === "") {
      throw new TypeError("an encrypted project needs a passphrase");
    }
    // Only a governed edit can record the reason for turning this on.
    if (cfg.consent.instagramPictureComments === true) {
      await refuse(new GovernanceViolationError(`${GOVERNANCE_LOOSENING_REASON}.`));
    }

    const id = newId();
    const decision = evaluate(cfg, {
      action: "store",
      projectId: id,
      actor: core.actor,
      now: at,
      tz: core.zoneOf({}), // a new project has no time zone yet (R160)
      store: { identifiable: false, hasLocation: false },
    });
    if (decision.result === "deny") await refuse(new PolicyDeniedError(decision.reason, "store"));

    const projectsDir = join(core.root, "Projects");
    await makeInside(core.root, projectsDir); // never the library's own folder (FR-795)
    const taken = await namesIn(projectsDir);
    // A leading dot would hide the folder (and mark it as staging), so prefix it.
    const base = sanitizeSegment(input.name).replace(/^\./, "_.");
    const folderName = withCollisionSuffix(base, (n) => taken.has(foldName(n)), { isFile: false });
    const rel = `Projects/${folderName}`;
    const staging = join(projectsDir, `.creating-${id}`);

    let keyMaterial: { key: Uint8Array; keyId: string } | undefined;
    let recoveryCode: string | undefined;
    try {
      await makeInside(projectsDir, join(staging, "Sources"));
      await makeInside(projectsDir, join(staging, "keys"));
      const project: Project = {
        id,
        name: input.name,
        folder: rel,
        createdAt: at,
        targetLanguages: input.targetLanguages ?? [],
        encryption: { enabled: enc.enabled },
      };
      if (enc.enabled) {
        keyMaterial = generateProjectKey();
        const wrapOpts = core.scryptN ? { N: core.scryptN } : {};
        const passphrase = await wrapKey(keyMaterial.key, enc.passphrase!, keyMaterial.keyId, wrapOpts);
        const recovery = await createRecoveryFile(keyMaterial.key, keyMaterial.keyId, wrapOpts);
        recoveryCode = recovery.recoveryCode;
        const keyFile: ProjectKeyFile = { keyId: keyMaterial.keyId, passphrase, recovery: recovery.file };
        await writeFileAtomic(join(staging, "keys", "project-key.json"), JSON.stringify(keyFile, null, 2), { mode: KEY_FILE_MODE });
        project.encryption.keyId = keyMaterial.keyId;
        const manifest: Manifest = { formatVersion: 1, sources: [] };
        await writeFileAtomic(join(staging, "manifest.json"), JSON.stringify(manifest, null, 2));
      } else {
        await fsp.rmdir(join(staging, "keys"));
      }
      const data: ProjectJson = { formatVersion: 1, project, collections: [], tags: [], participants: [], sessions: [], consents: [] };
      await writeFileAtomic(join(staging, "governance.yaml"), governanceYaml);
      await writeFileAtomic(join(staging, "project.json"), JSON.stringify(data, null, 2));

      const changes = diffToChanges(null, project, {
        at,
        author: core.actor,
        device: core.device,
        projectId: id,
        entity: { type: "project", id },
      });
      const seal = keyMaterial
        ? (json: string) => sealLine(keyMaterial!.key, keyMaterial!.keyId, id, json)
        : undefined;
      await appendChanges(join(staging, "changes"), changes, seal, seal ? undefined : CHANGE_LOG_MODE);
      const audit = new AuditStore(join(staging, "audit"), null, core.auditSegmentSize);
      await audit.append({
        at,
        actor: core.actor,
        device: core.device,
        projectId: id,
        action: "store",
        entity: { type: "project", id },
        decision: decision.result === "allow_with_conditions" ? { result: decision.result, conditions: decision.conditions } : { result: "allow" },
        details: { op: "project.create", encrypted: enc.enabled },
      });

      await core.holdLock(); // FR-1151
      await renameWithRetry(staging, join(projectsDir, folderName));
      audit.dir = join(projectsDir, folderName, "audit");
      if (keyMaterial) core.keyRing.add(keyMaterial.keyId, keyMaterial.key);
      const st: ProjectState = { project, rel, data, audit, sources: new Map(), manifest: { formatVersion: 1, sources: [] } };
      core.projects.set(id, st);
      await core.updateAnchor(st, at);
      try {
        await core.index.indexProject(project);
      } catch (error) {
        core.indexErrors.push({ op: "project.create", error });
      }
      return recoveryCode ? { project, recoveryCode } : { project };
    } catch (err) {
      await fsp.rm(staging, { recursive: true, force: true }).catch(() => {});
      throw err;
    } finally {
      keyMaterial?.key.fill(0);
    }
  });
}

async function readKeyFile(core: RepoCore, st: ProjectState): Promise<ProjectKeyFile> {
  const raw = await readMaybe(core.abs(`${st.rel}/keys/project-key.json`));
  if (!raw) throw new Error(`project ${st.project.id} has no key file`);
  return JSON.parse(raw.toString("utf8")) as ProjectKeyFile;
}

/**
 * Unlocks with the passphrase or, failing that, the recovery code. While it runs it is the project's pending unlock.
 * R435 a: a lock asked meanwhile takes effect at once and OVERTAKES this unlock: the unlock then rejects with
 * `ProjectLockedError` (its caller is told the project is locked and resumes nothing), its key is not added, its
 * index reload is not run, and the project ends locked. An unlock asked after a lock waits for it and wins.
 * R443 a: `lockAsksAtRequest`, when given, is the project's count of locks asked (`lockAsksOf`) noted when the
 * unlock's request arrived, before it waited its turn: every lock asked after that overtakes this unlock.
 */
export function unlockProject(core: RepoCore, projectId: string, secret: string, lockAsksAtRequest?: number): Promise<void> {
  return asPendingUnlock(core, projectId, unlockNow(core, projectId, secret, lockAsksAtRequest));
}

/** `run` is the project's pending unlock while it runs (a lock asked meanwhile waits for it: `lockProject`). */
function asPendingUnlock(core: RepoCore, projectId: string, run: Promise<void>): Promise<void> {
  const mark = run.then(
    () => undefined,
    () => undefined,
  );
  core.pendingUnlocks.set(projectId, mark);
  void mark.then(() => {
    if (core.pendingUnlocks.get(projectId) === mark) core.pendingUnlocks.delete(projectId);
  });
  return run;
}

async function unlockNow(core: RepoCore, projectId: string, secret: string, lockAsksAtRequest?: number): Promise<void> {
  const st = core.state(projectId);
  if (!core.encrypted(st)) return;
  // A lock asked from here on (R435 a), or since the request arrived when its count is given (R443 a), overtakes this unlock.
  const asked = lockAsksAtRequest ?? core.lockAsks.get(projectId) ?? 0;
  const overtaken = () => (core.lockAsks.get(projectId) ?? 0) !== asked;
  // Unlocking is audited; that append must wait until the interrupted write is resolved.
  if (st.recoveryPending && core.writable) throw new RecoveryPendingError(projectId, pendingReason(st));
  const file = await readKeyFile(core, st);
  let key: Uint8Array;
  try {
    key = await unwrapKey(file.passphrase, secret);
  } catch (err) {
    if (!(err instanceof WrongPassphraseError)) throw err;
    try {
      normalizeRecoveryCode(secret);
    } catch {
      throw err;
    }
    key = await unwrapWithRecovery(file.recovery, secret);
  }
  let addedAt: string | undefined;
  try {
    addedAt = await addUnlockedKey(core, projectId, file.keyId, key, overtaken);
  } finally {
    key.fill(0);
  }
  await finishUnlock(core, st, projectId, addedAt, overtaken);
}

/**
 * The unlock's add of the key to the ring (a copy: the ring keeps its own buffer), unless a lock overtook the unlock
 * (R435 a). Returns when the key entered the ring, or undefined when it did not. Never zeroes `key`.
 */
async function addUnlockedKey(core: RepoCore, projectId: string, keyId: string, key: Uint8Array, overtaken: () => boolean): Promise<string | undefined> {
  /** When the key entered the ring: told in the `key.unlock` entry of an unlock a lock overtakes after it (R445). */
  let addedAt: string | undefined;
  // Checked in the same step as the add: a lock asked before it means the key never enters the ring (R435 a).
  const add = () => {
    if (overtaken()) return;
    core.keyRing.add(keyId, key);
    addedAt = core.clock().toISOString();
  };
  // A lock asked before this unlock is done first: then the key is added again (R386 b).
  if (!overtaken()) for (let p = core.pendingLocks.get(projectId); p; p = core.pendingLocks.get(projectId)) await p.catch(() => {});
  // An unlocked project's key is replaced only between turns of the write queue (R379); the same key again
  // changes nothing (KeyRing.add keeps the buffer a change may be sealing with).
  if (core.keyRing.has(keyId) && !core.queueIdle()) await core.serialNext(async () => add());
  else add();
  return addedAt;
}

/** What an unlock does once its key is in the ring (or was refused by a lock): the audit entry, then the index's reload. */
async function finishUnlock(
  core: RepoCore,
  st: ProjectState,
  projectId: string,
  addedAt: string | undefined,
  overtaken: () => boolean,
  how: Record<string, unknown> = {},
): Promise<void> {
  if (addedAt === undefined) throw new ProjectLockedError(projectId);
  // The unlock took effect (the key was in the ring), so it is audited even when a lock overtakes it now.
  if (core.writable) {
    const recorded = core.serial(async () => {
      if (!core.writable) return; // FR-1151: lost meanwhile: unlocked, and not recorded, as in any read-only library
      // Timed when written, as every entry (R445); one a lock overtook says so, and when its key entered the ring.
      const at = core.clock().toISOString();
      // R801: an unlock by a key carried over a reopen says so (`how`): no passphrase was entered.
      const details = { ...how, ...(overtaken() ? { overtakenByLock: true, keyAddedAt: addedAt } : {}) };
      const late = Object.keys(details).length ? { details } : {};
      await core.auditNow(st, { ...core.auditBase(st, at), action: "key.unlock", entity: { type: "project", id: projectId }, ...late });
    });
    // FR-1151: an unlock that cannot be recorded (the lock file gives no answer) is no unlock: refused, and locked again.
    await recorded.catch(async (err: unknown) => {
      if (err instanceof ReadOnlyLibraryError) {
        if (!core.writable) return; // lost in that very moment
        await lockAtOnce(core, projectId, st).catch(() => {});
      }
      throw err;
    });
  }
  // Overtaken by a lock: no reload (a reload a lock cuts short ends as a locked project's, R404), and locked.
  if (overtaken()) throw new ProjectLockedError(projectId);
  try {
    await core.index.projectUnlocked?.(projectId, () => holdLibrary(core.library));
  } catch (error) {
    core.indexErrors.push({ op: "project.unlock", error });
  }
  // FR-1042: what a lock took out of the index for a project that shares this key is put back, and nothing else: no
  // audit entry, no unlock of that project (it counts as unlocked by the key alone, as before).
  for (const o of sharersOf(core, st)) {
    if (overtaken()) break;
    try {
      await core.index.sharerUnlocked?.(o.project.id, () => holdLibrary(core.library));
    } catch (error) {
      core.indexErrors.push({ op: "project.unlock", error });
    }
  }
  if (overtaken()) throw new ProjectLockedError(projectId);
}

/** R796 (ruling 16): a key carried over the reopen does not fit the project as it is on disk now. Carries no key material. */
export class CarriedKeyDoesNotFitError extends Error {
  override name = "CarriedKeyDoesNotFitError";
  constructor() {
    super("the key carried over does not fit this project as it is on disk");
  }
}

/**
 * R796 (ruling 16): unlocks with a key the caller already holds (the service carries it over the reopen of a library
 * whose folder was gone). It is `unlockProject` from the point where the passphrase has given the key — the lock
 * counting (R435 a, R443 a), the `recoveryPending` refusal, the add, the `key.unlock` audit entry (its details say
 * `keyCarriedOverReopen`: no passphrase was entered, R801) and the index's reload — with the passphrase's check
 * replaced by a check of the key against the project as it is on disk NOW: the key file is read as an unlock reads it,
 * it and `project.json` must name `keyId`, and the key must open (AES-GCM's tag) the project's first sealed change line. Otherwise `CarriedKeyDoesNotFitError`, and the project stays locked. The caller's
 * buffer is neither zeroed nor kept: the ring stores its own copy, and the caller zeroes its own.
 */
export function unlockProjectWithKey(core: RepoCore, projectId: string, keyId: string, key: Uint8Array, lockAsksAtRequest?: number): Promise<void> {
  return asPendingUnlock(core, projectId, unlockWithKeyNow(core, projectId, keyId, key, lockAsksAtRequest));
}

async function unlockWithKeyNow(core: RepoCore, projectId: string, keyId: string, key: Uint8Array, lockAsksAtRequest?: number): Promise<void> {
  const st = core.state(projectId);
  if (!core.encrypted(st)) return;
  const asked = lockAsksAtRequest ?? core.lockAsks.get(projectId) ?? 0;
  const overtaken = () => (core.lockAsks.get(projectId) ?? 0) !== asked;
  if (st.recoveryPending && core.writable) throw new RecoveryPendingError(projectId, pendingReason(st));
  const file = await readKeyFile(core, st);
  if (file.keyId !== keyId || st.project.encryption.keyId !== keyId) throw new CarriedKeyDoesNotFitError();
  if (!(await keyOpensProject(core, st, keyId, key))) throw new CarriedKeyDoesNotFitError();
  const addedAt = await addUnlockedKey(core, projectId, keyId, key, overtaken);
  await finishUnlock(core, st, projectId, addedAt, overtaken, { keyCarriedOverReopen: true });
}

/** Whether `key` opens the project's first sealed change line on disk (one is written when an encrypted project is made). */
async function keyOpensProject(core: RepoCore, st: ProjectState, keyId: string, key: Uint8Array): Promise<boolean> {
  try {
    const dir = core.abs(`${st.rel}/changes`);
    const months = (await fsp.readdir(dir)).filter((n) => n.endsWith(".jsonl")).sort();
    for (const m of months) {
      const fh = await fsp.open(join(dir, m), "r");
      let head: string;
      try {
        const buf = Buffer.alloc(1024 * 1024);
        const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
        head = buf.subarray(0, bytesRead).toString("utf8");
      } finally {
        await fh.close();
      }
      const line = head.split("\n").find((l) => l.trim() !== "");
      if (line === undefined) continue;
      const o = JSON.parse(line) as { keyId?: unknown };
      if (o.keyId !== keyId) return false;
      openLine(key, st.project.id, line); // throws unless the key opens it (and for a wiped key)
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** The staged key file of a new recovery code (R141), beside the active one until it is activated. */
const STAGED_KEY_FILE = "keys/project-key.next.json";
/** Present while a new recovery code was activated on open and may never have been shown (R141 b). */
const UNSHOWN_FILE = "keys/recovery-code-unshown.json";
/** The key files: each holds wrapped keys of the project key (the active one, and the staged one of R141). */
const KEY_FILES = ["keys/project-key.json", STAGED_KEY_FILE] as const;

/**
 * FR-784 (R736 3): removes the temporary files a kill left beside the key files (`<key file>.tmp-<16 hex>`). Such a
 * leftover is a copy of wrapped keys of the same project key: after a later new recovery code it would still give the
 * project key to the revoked code. Run in the write queue's turn (or by the open, before any turn), so no writer of a key
 * file is live. Throws when one cannot be removed (the act then writes nothing).
 */
async function removeKeyFileTemps(core: RepoCore, st: ProjectState): Promise<void> {
  for (const f of KEY_FILES) await removeTempFilesOf(core.abs(`${st.rel}/${f}`), { beforeLook: failLookIn(core.root) });
}

/** The project warning while UNSHOWN_FILE is present. */
export const RECOVERY_CODE_UNSHOWN_WARNING = "recovery-code-unshown";
const ISSUE_OP = "project.recovery-code";

/** `keys/project-key.next.json`: the key file to activate once issue `issueId` is committed. Wrapped keys only. */
interface StagedKeyFile {
  formatVersion: 1;
  issueId: string;
  keyFile: ProjectKeyFile;
}

/**
 * Issues a new recovery code for an unlocked encrypted project (Task 61, R134 c, R141). The researcher
 * gives the passphrase again; it is proved by unwrapping the stored passphrase wrapping (not only by
 * the key being in the key ring). The project key does not change: only the recovery wrapping is
 * replaced, so the old code stops working and the passphrase keeps working.
 *
 * Through the governed write path (`runMutation`): policy `store` of the project (as for its other
 * settings), then the new key file is STAGED as keys/project-key.next.json beside the active one, then
 * the allow audit event carrying this issue's id (the commit point, R26). Only after that is the staged
 * file made active (replacing keys/project-key.json atomically, then removing the staged file), still
 * inside the library's write queue. The active key file is never replaced before the commit point, so
 * an uncommitted change is invisible to every open, read-only included. A crash between the commit
 * and the end of activation is completed by the next writable open (`completeRecoveryActivation`),
 * which raises the project warning `recovery-code-unshown`. The code is returned only once it is
 * active, and is never stored, audited or logged.
 */
export async function issueRecoveryCode(core: RepoCore, projectId: string, passphrase: string): Promise<{ recoveryCode: string }> {
  core.assertWritable();
  const st = core.state(projectId);
  if (!core.encrypted(st)) throw new InvalidInputError("This project is not encrypted, so it has no recovery code");
  if (st.recoveryPending) throw new RecoveryPendingError(projectId, pendingReason(st));
  core.assertUnlocked(st);
  if (typeof passphrase !== "string" || passphrase === "") throw new InvalidInputError("Enter the project's passphrase");

  // The slow key derivations run outside the library's write queue; the file is checked unchanged inside it.
  const rel = `${st.rel}/keys/project-key.json`;
  const raw = await readMaybe(core.abs(rel));
  if (!raw) throw new Error("this project's key file is missing");
  const file = JSON.parse(raw.toString("utf8")) as ProjectKeyFile;
  const key = await unwrapKey(file.passphrase, passphrase); // WrongPassphraseError: nothing written
  let next: { recoveryCode: string; file: WrappedKey };
  try {
    const { key: ringKey, keyId } = core.key(st);
    // Compared in place (no copies of the key are made).
    const same = key.length === ringKey.length && timingSafeEqual(key, ringKey);
    if (file.keyId !== keyId || file.passphrase.keyId !== keyId || !same) {
      throw new Error("this project's key file does not hold the key the project is unlocked with");
    }
    next = await createRecoveryFile(key, keyId, core.scryptN ? { N: core.scryptN } : {});
  } finally {
    key.fill(0);
  }
  seams.onRecoveryCode?.(next.recoveryCode);
  const issueId = newId();
  const keyFile: ProjectKeyFile = { keyId: file.keyId, passphrase: file.passphrase, recovery: next.file };
  const staged: StagedKeyFile = { formatVersion: 1, issueId, keyFile };
  const stagedRel = `${st.rel}/${STAGED_KEY_FILE}`;
  const stagedBytes = JSON.stringify(staged, null, 2);
  const stagedSha256 = sha256Hex(stagedBytes);
  const unshownRel = `${st.rel}/${UNSHOWN_FILE}`;

  /** What stopped activation after the commit (a simulated crash in tests, or a real failure). */
  let activation: unknown = null;
  await runMutation(
    core,
    projectId,
    { action: "store", store: { identifiable: false, hasLocation: false } },
    async (tx) => {
      const now = await readMaybe(core.abs(rel));
      if (!now || !now.equals(raw)) throw new KeyFileChangedError();
      // FR-784 (R736 3): no copy of a wrapped key outlives this change; one that cannot be removed stops it here.
      await removeKeyFileTemps(core, st);
      maybeCrash("recovery-before-stage");
      // A staged file left by an earlier issue whose activation failed is superseded by this one.
      await tx.writeFile(stagedRel, stagedBytes, { mode: KEY_FILE_MODE });
      // A new code supersedes one that was activated on open and may not have been shown.
      if (await tx.exists(unshownRel)) await tx.trash(unshownRel);
      // Activation runs after the commit, still inside the write queue. `tx.index` is the only
      // asynchronous after-commit step mutate.ts offers; its failures never undo the commit.
      tx.index(async () => {
        try {
          maybeCrash("recovery-before-activate");
          await activateStaged(core, st, staged);
        } catch (err) {
          activation = err;
        }
      });
    },
    // The staged file's sha256 binds it to this event (R148): only these exact bytes are ever activated.
    { op: ISSUE_OP, entity: { type: "project", id: projectId }, auditDetails: { issueId, stagedSha256 } },
  );
  if (activation instanceof SimulatedCrash) throw activation; // tests: the process "died" here
  if (activation instanceof ActivationIncomplete) {
    // The new file is active but the staged one could not be removed (M-b): the new code works and
    // was not shown; the old one no longer works. The next writable open finishes it, with a warning.
    throw new Error("A new recovery code was put in place, but the app could not finish, so it could not be shown. The earlier recovery code no longer works; the passphrase still does. Ask for a new recovery code again");
  }
  if (activation !== null) {
    // Committed but not active: the old code still works, and this code would not. Asking again supersedes it.
    throw new Error("The new recovery code was recorded but could not be put in place, so it was not shown. The current recovery code still works. Ask for a new recovery code again");
  }
  maybeCrash("recovery-after-activate");
  return { recoveryCode: next.recoveryCode };
}

const sha256Hex = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex");

/** The new key file is active, but a later step failed (M-b). */
class ActivationIncomplete extends Error {
  override name = "ActivationIncomplete";
}

/** Makes a staged key file active: the active file replaced atomically (0600), then the staged one removed. Idempotent. */
async function activateStaged(core: RepoCore, st: ProjectState, staged: StagedKeyFile): Promise<void> {
  // FR-1151: lost here, the code is not in place: the computer that took the library over leaves it waiting (FR-1181).
  await writeFileAtomic(core.abs(`${st.rel}/keys/project-key.json`), JSON.stringify(staged.keyFile, null, 2), { mode: KEY_FILE_MODE, [beforePlace]: () => core.holdLock() });
  maybeCrash("recovery-mid-activate");
  if (!(await core.keepsLock())) throw new ActivationIncomplete("the library is no longer this computer's");
  try {
    if (seams.failRecoveryCleanup) throw new Error("simulated failure removing the staged key file");
    await fsp.rm(core.abs(`${st.rel}/${STAGED_KEY_FILE}`), { force: true });
  } catch (err) {
    if (err instanceof SimulatedCrash) throw err;
    throw new ActivationIncomplete(err instanceof Error ? err.message : String(err));
  }
  // FR-784 (R736 3): again after the last write (best effort: the new file is in place either way).
  await removeKeyFileTemps(core, st).catch(() => {});
}

/**
 * Writable open, for a project with no unresolved interrupted change (R141 b, R148). A staged key
 * file is activated only if ALL hold:
 *   1. its sha256 equals `stagedSha256` in the allow event of its issue;
 *   2. that event is the newest allowed issue of the project, and no `key.recovery-activated` event
 *      follows it;
 *   3. its key id and passphrase wrapping are identical to the active key file's;
 *   4. the audit chain verifies (`chainOk`).
 * Then the persistent warning that the code may never have been shown is raised (UNSHOWN_FILE, until
 * another code is issued), the active file is replaced and the completion audited. Otherwise the active
 * file is untouched: with a chain that verifies the staged file is not the committed one, so it is
 * removed and reported ('recovery-staging-discarded'); with a chain that does not verify nothing can
 * be decided, so it is left in place and reported ('recovery-staging-unverifiable'). The replaced
 * active file is never kept aside: that would keep a revoked code usable. Throws when the audit
 * append fails (the caller blocks the project, R28); the activation and warning are then already done.
 */
export async function completeRecoveryActivation(
  core: RepoCore,
  st: ProjectState,
  events: ReadonlyArray<AuditEvent | null>,
  chainOk: boolean,
  at: string,
): Promise<void> {
  const stagedAbs = core.abs(`${st.rel}/${STAGED_KEY_FILE}`);
  const raw = await readMaybe(stagedAbs);
  if (!raw) return;
  const report = (kind: "recovery-staging-discarded" | "recovery-staging-unverifiable", detail: string) =>
    core.integrityWarnings.push({ projectId: st.project.id, kind, detail });
  if (!chainOk) {
    report("recovery-staging-unverifiable", "a new recovery code waiting to be put in place was left as it is, because the project's audit log does not verify, so it cannot show whether that code was really issued; the current recovery code is unchanged");
    return;
  }
  const why = await stagedProblem(core, st, raw, events);
  if (why) {
    await core.holdLock();
    await fsp.rm(stagedAbs, { force: true });
    report("recovery-staging-discarded", `a key file waiting to be put in place was removed and not used (${why}); the current recovery code and passphrase are unchanged`);
    return;
  }
  const staged = JSON.parse(raw.toString("utf8")) as StagedKeyFile;
  if (await othersToFinish(core, st, staged, events, at)) return;
  // FR-784 (R736 3): before anything is written; one that cannot be removed fails the activation as a file it cannot
  // write does (the caller keeps the project from changes until the next open, which tries again).
  await core.holdLock();
  await removeKeyFileTemps(core, st);
  const place = { mode: KEY_FILE_MODE, [beforePlace]: () => core.holdLock() }; // FR-1151
  await writeFileAtomic(core.abs(`${st.rel}/${UNSHOWN_FILE}`), JSON.stringify({ formatVersion: 1, issueId: staged.issueId, activatedAt: at }), place);
  await writeFileAtomic(core.abs(`${st.rel}/keys/project-key.json`), JSON.stringify(staged.keyFile, null, 2), place);
  await core.auditNow(st, {
    ...core.auditBase(st, at),
    action: "key.recovery-activated",
    entity: { type: "project", id: st.project.id },
    details: { issueId: staged.issueId, reason: "a new recovery code was issued, but the app stopped before it could be shown; it was put in place when the library was next opened" },
  });
  await core.holdLock();
  await fsp.rm(stagedAbs, { force: true });
  await removeKeyFileTemps(core, st).catch(() => {}); // FR-784 (R736 3): again after the last write (best effort)
}

/**
 * Fault 34: another computer issued the code, and its files arrive one by one. Is its key file in use already, that computer
 * finishes the rest, or the removal of the waiting one is still to arrive: the code was shown there. Has only the waiting one
 * arrived, it gets a day. A code this computer issued is finished here: it was never shown.
 */
async function othersToFinish(core: RepoCore, st: ProjectState, staged: StagedKeyFile, events: ReadonlyArray<AuditEvent | null>, at: string): Promise<boolean> {
  const issue = events.find((e) => e?.details?.op === ISSUE_OP && e.details.issueId === staged.issueId && e.decision?.result !== "deny");
  if (!issue || issue.device === core.device || !severalComputers(core)) return false;
  const active = await readMaybe(core.abs(`${st.rel}/keys/project-key.json`));
  return (active !== null && isDeepStrictEqual(JSON.parse(active.toString("utf8")), staged.keyFile)) || Date.parse(at) - Date.parse(issue.at) < 86_400_000;
}

/** Why a staged key file is not the committed one (R148 conditions 1–3), or null when it is. */
async function stagedProblem(core: RepoCore, st: ProjectState, raw: Buffer, events: ReadonlyArray<AuditEvent | null>): Promise<string | null> {
  let staged: StagedKeyFile;
  try {
    staged = JSON.parse(raw.toString("utf8")) as StagedKeyFile;
  } catch {
    return "it could not be read";
  }
  if (staged?.formatVersion !== 1 || typeof staged.issueId !== "string" || typeof staged.keyFile !== "object" || staged.keyFile === null) return "it is not in the expected form";
  // 2. The newest allowed issue, with no activation recorded after it.
  let newest = -1;
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    const d = e?.details as { op?: unknown } | undefined;
    if (e && e.decision?.result !== "deny" && d?.op === ISSUE_OP) newest = i;
  }
  if (newest < 0) return "no new recovery code was recorded as issued";
  const issue = events[newest]!.details as { issueId?: unknown; stagedSha256?: unknown };
  if (issue.issueId !== staged.issueId) return "it belongs to an earlier new recovery code, not the latest one recorded";
  if (events.slice(newest + 1).some((e) => e?.action === "key.recovery-activated")) return "the latest new recovery code was already put in place";
  // 1. Exactly the bytes recorded with the issue.
  if (typeof issue.stagedSha256 !== "string" || issue.stagedSha256 !== sha256Hex(raw)) return "its content is not what was recorded when the code was issued";
  // 3. Same key, same passphrase wrapping as the active file.
  const activeRaw = await readMaybe(core.abs(`${st.rel}/keys/project-key.json`));
  let active: ProjectKeyFile | undefined;
  try {
    active = activeRaw ? (JSON.parse(activeRaw.toString("utf8")) as ProjectKeyFile) : undefined;
  } catch {
    active = undefined;
  }
  if (!active) return "the project's key file could not be read";
  if (staged.keyFile.keyId !== active.keyId || staged.keyFile.keyId !== st.project.encryption.keyId) return "it is for another key";
  if (!isDeepStrictEqual(staged.keyFile.passphrase, active.passphrase)) return "its passphrase wrapping differs from the project's";
  return null;
}

/** Whether the project carries the warning that a new recovery code may never have been shown (R141 b). */
export async function recoveryCodeUnshown(core: RepoCore, st: ProjectState): Promise<boolean> {
  return core.encrypted(st) && (await readMaybe(core.abs(`${st.rel}/${UNSHOWN_FILE}`))) !== null;
}

/**
 * Locks the project: its in-memory content (index, kept registers and queues) is dropped and its key zeroed in the
 * key ring. R379: the key is wiped only between turns of the write queue, never under a change being saved: at once
 * when no write is running, else as the next turn (after the change in progress, ahead of those waiting, which then
 * find the project locked). R386 b: locking is immediate for everyone but that change: before this returns, the
 * project counts as locked for every read and every new change (the key ring answers only the turn running now);
 * the returned promise settles when the key is wiped. An unknown project is a rejected promise, never a throw.
 */
export function lockProject(core: RepoCore, projectId: string): Promise<void> {
  let st: ProjectState;
  try {
    st = core.state(projectId);
  } catch (err) {
    return Promise.reject(err);
  }
  // R435 a: a lock takes effect at once, an unlock in flight included: that unlock is overtaken (it adds no key and
  // ends as locked), and the returned promise settles once it has ended and the key is wiped.
  core.lockAsks.set(projectId, (core.lockAsks.get(projectId) ?? 0) + 1);
  // FR-769 (R641 A1): the lookups of the project's running imports and attaches end now; nothing more is sent for it.
  if (core.encrypted(st)) {
    // FR-1042: the key goes for every project it opens, so their stops end too, each with its own project named.
    for (const id of [projectId, ...sharersOf(core, st).map((o) => o.project.id)]) {
      core.lockStops.get(id)?.abort(new ProjectLockedError(id));
      core.lockStops.delete(id);
    }
  }
  const unlocking = core.pendingUnlocks.get(projectId);
  const done = lockAtOnce(core, projectId, st);
  return unlocking ? unlocking.then(() => done) : done;
}

/**
 * FR-1042: the other encrypted projects opened by this project's key (a restored copy carries its original's key id).
 * Looked up anew at each call: a copy can come into being while a lock waits.
 */
function sharersOf(core: RepoCore, st: ProjectState): ProjectState[] {
  const keyId = st.project.encryption.keyId;
  if (keyId === undefined || !core.encrypted(st)) return [];
  return [...core.projects.values()].filter((o) => o !== st && core.encrypted(o) && o.project.encryption.keyId === keyId);
}

function lockAtOnce(core: RepoCore, projectId: string, st: ProjectState): Promise<void> {
  const pending = core.pendingLocks.get(projectId);
  if (pending) return pending;
  const keyId = st.project.encryption.keyId;
  const purgeOf = (id: string, of: ProjectState, withSharer: boolean) => {
    // A failure must not keep the project unlocked.
    try {
      if (withSharer) core.index.purgeProject?.(id, true);
      else core.index.purgeProject?.(id);
    } catch (error) {
      core.indexErrors.push({ op: "project.lock", error });
    }
    for (const p of lockPurges) {
      try {
        p(core, of);
      } catch (error) {
        core.indexErrors.push({ op: "project.lock", error });
      }
    }
  };
  const purge = () => {
    purgeOf(projectId, st, false);
    // FR-1042: the key is wiped for every project it opens: what is held in memory of the others goes with it.
    for (const o of sharersOf(core, st)) purgeOf(o.project.id, o, true);
  };
  const lock = () => {
    purge();
    if (keyId) core.keyRing.remove(keyId);
  };
  if (core.queueIdle()) {
    lock();
    return Promise.resolve();
  }
  // FR-780 (R717): only a lock with a key to wipe (an encrypted project whose key is in memory) asks the change in
  // progress to end; a lock of any other project arms nothing (asked before the key is marked, which hides it).
  const hasKey = keyId !== undefined && core.encrypted(st) && core.keyRing.has(keyId);
  // Locked for everyone at once but the turn running now, which may still be sealing with the key.
  if (keyId) core.keyRing.markLocking(keyId, core.admitsOnlyRunningTurn());
  purge();
  // FR-780 (R715): the change in progress (of any project: the queue is library-wide) is asked to end: a copy in it whose
  // source stopped answering is given up after SOURCE_STALL_MS without a chunk; a change that answers finishes first (R379).
  if (hasKey) core.askRunningTurnToEnd(new ProjectLockedError(projectId));
  const done = core.serialNext(async () => lock()).finally(() => core.pendingLocks.delete(projectId));
  core.pendingLocks.set(projectId, done);
  return done;
}

/** The project's count of locks asked so far (R443 a): read-only, for an unlock to note when its request arrives. */
export function lockAsksOf(core: RepoCore, projectId: string): number {
  return core.lockAsks.get(projectId) ?? 0;
}

/**
 * FR-769 (R641 A1): the stop a project's running imports and attaches carry in their lookup context
 * (`LookupContext.signal`). It is aborted, with ProjectLockedError as its reason, at the lock of the project when it is
 * encrypted (a project that is not encrypted has nothing to lock: its stop never aborts); already aborted while the
 * project is locked or a lock of it is pending. Other projects' stops are untouched, and the lookup client itself is never halted.
 */
export function lockStopOf(core: RepoCore, projectId: string): AbortSignal {
  // A lock asked and waiting for the running write turn counts too: inside that turn the key is still visible, and a
  // stop made then would never be aborted (the lock has already aborted and dropped the project's stop).
  // FR-1042: so does the waiting lock of another project opened by the same key (read only: nothing of either is set).
  const st = core.state(projectId);
  const waiting = core.encrypted(st) && (core.pendingLocks.has(projectId) || sharersOf(core, st).some((o) => core.pendingLocks.has(o.project.id)));
  if (waiting || !isUnlocked(core, projectId)) return AbortSignal.abort(new ProjectLockedError(projectId));
  let c = core.lockStops.get(projectId);
  if (!c) core.lockStops.set(projectId, (c = new AbortController()));
  return c.signal;
}

/**
 * FR-783 (R752 M4): a lock of this encrypted project has been asked and waits for the change in progress (the key is
 * then still visible inside that change's turn). Only reads: unlike `lockStopOf`, it creates nothing.
 */
export function lockPending(core: RepoCore, projectId: string): boolean {
  return core.pendingLocks.has(projectId) && core.encrypted(core.state(projectId));
}

export function isUnlocked(core: RepoCore, projectId: string): boolean {
  const st = core.state(projectId);
  return !core.encrypted(st) || core.keyRing.has(st.project.encryption.keyId ?? "");
}

// ---- project.json and fieldwork secrets ------------------------------------------------

/** `<Project>/fieldwork.json.enc` (encrypted projects): identifying fieldwork fields. */
interface FieldworkSecrets {
  formatVersion: 1;
  participants: Record<string, Record<string, string>>;
  sessions: Record<string, { place?: string; notes?: string }>;
  /** Withdrawal reasons of consent records (R117). */
  consents?: Record<string, { withdrawnReason?: string }>;
}

async function readSecrets(core: RepoCore, st: ProjectState): Promise<FieldworkSecrets> {
  const raw = await readMaybe(core.abs(`${st.rel}/fieldwork.json.enc`));
  if (!raw) return { formatVersion: 1, participants: {}, sessions: {} };
  const { key, keyId } = core.key(st);
  const plain = await decryptBytes((id) => (id === keyId ? key : undefined), raw);
  return JSON.parse(plain.toString("utf8")) as FieldworkSecrets;
}

/**
 * The full project data, with identifying fieldwork fields merged back from
 * fieldwork.json.enc when the project is encrypted. When `allowLocked` and the
 * project is locked, those fields are left out instead of throwing.
 */
export async function readFullData(core: RepoCore, st: ProjectState, allowLocked = false): Promise<ProjectJson> {
  const data = structuredClone(st.data);
  if (!core.encrypted(st)) return data;
  if (allowLocked && !isUnlocked(core, st.project.id)) return data;
  const secrets = await readSecrets(core, st);
  for (const p of data.participants) {
    const d = secrets.participants[p.id];
    if (d) p.details = d;
  }
  for (const s of data.sessions) Object.assign(s, secrets.sessions[s.id] ?? {});
  for (const c of data.consents) {
    const r = secrets.consents?.[c.id]?.withdrawnReason;
    if (r && c.withdrawn) c.withdrawn.reason = r;
  }
  return data;
}

/**
 * Writes project.json. In encrypted projects, participant details and session
 * place/notes go to fieldwork.json.enc and never into project.json. Unencrypted
 * project.json holding participant details or session place/notes is written 0600 (R19).
 *
 * FR-1065: in a folder that a sync program fills, fieldwork.json.enc can be here before the project.json that names the
 * people in it. An entry whose id `full` does not name is therefore kept as it is (nothing shows it until the record
 * names it), and so is the reason of a withdrawal that `full` does not know of. A deletion says which entry goes: `deleted`;
 * and an entry that `full` does not name because the project's log says it was deleted (the sealed file is then the late
 * one) goes too: a deletion stays a deletion.
 */
export async function writeProjectData(core: RepoCore, tx: Tx, full: ProjectJson, deleted?: { participant?: string; session?: string }): Promise<void> {
  const st = tx.state;
  const plain = structuredClone(full);
  if (core.encrypted(st)) {
    const before = await readSecrets(core, st);
    const gone = new Set([deleted?.participant, deleted?.session]);
    const named = new Set([...plain.participants, ...plain.sessions].map((x) => x.id));
    // The log is read only when the sealed file holds someone the record does not name.
    if ([...Object.keys(before.participants), ...Object.keys(before.sessions)].some((id) => !named.has(id) && !gone.has(id))) {
      for (const e of (await AuditStore.readMatching(st.audit.dir, ['"participant.delete"', '"session.delete"'])).events) {
        if ((e.details?.op === "participant.delete" || e.details?.op === "session.delete") && e.decision?.result !== "deny") gone.add(e.entity?.id);
      }
    }
    const unnamed = <T>(entries: Record<string, T>, known: Array<{ id: string }>): Record<string, T> => {
      const ids = new Set([...known.map((x) => x.id), ...gone]);
      return Object.fromEntries(Object.entries(entries).filter(([id]) => !ids.has(id)));
    };
    const secrets: FieldworkSecrets = {
      formatVersion: 1,
      participants: unnamed(before.participants, plain.participants),
      sessions: unnamed(before.sessions, plain.sessions),
      consents: unnamed(before.consents ?? {}, plain.consents.filter((c) => c.withdrawn)),
    };
    for (const c of plain.consents) {
      if (c.withdrawn?.reason) secrets.consents![c.id] = { withdrawnReason: c.withdrawn.reason };
      if (c.withdrawn) delete c.withdrawn.reason;
    }
    for (const p of plain.participants) {
      if (p.details) secrets.participants[p.id] = p.details;
      delete p.details;
    }
    for (const s of plain.sessions) {
      const sec: { place?: string; notes?: string } = {};
      if (s.place !== undefined) sec.place = s.place;
      if (s.notes !== undefined) sec.notes = s.notes;
      if (Object.keys(sec).length) secrets.sessions[s.id] = sec;
      delete s.place;
      delete s.notes;
    }
    const hasSecrets = Object.keys(secrets.participants).length + Object.keys(secrets.sessions).length + Object.keys(secrets.consents!).length > 0;
    if (hasSecrets || (await tx.exists(`${st.rel}/fieldwork.json.enc`))) {
      await tx.writeFile(`${st.rel}/fieldwork.json.enc`, JSON.stringify(secrets), { encrypt: true });
    }
  }
  const identifying =
    !core.encrypted(st) &&
    (plain.participants.some((p) => p.details && Object.keys(p.details).length > 0) ||
      plain.sessions.some((s) => !!s.place?.trim() || !!s.notes?.trim()) ||
      plain.consents.some((c) => !!c.withdrawn?.reason));
  await tx.writeFile(`${st.rel}/project.json`, JSON.stringify(plain, null, 2), identifying ? { mode: 0o600 } : {});
  pendingRecord.set(tx, structuredClone(full));
  tx.onCommit(() => {
    st.data = plain;
  });
}

/** The full record a running change wrote last (state is only updated on commit). */
const pendingRecord = new WeakMap<Tx, ProjectJson>();

/** FR-1181: `readFullData` within a change that may have written the record before: then from what it wrote last. */
export async function fullDataInChange(core: RepoCore, tx: Tx): Promise<ProjectJson> {
  const written = pendingRecord.get(tx);
  return written ? structuredClone(written) : readFullData(core, tx.state);
}
