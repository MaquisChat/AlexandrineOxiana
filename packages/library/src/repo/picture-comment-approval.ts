import { isUtf8 } from "node:buffer";
import { timingSafeEqual } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { dirname, join } from "node:path";
import { blank, verifyChain, type AuditEvent } from "@ao/core";
import { AUDIT_REASONS_FILE, readProjectReasons, reasonKey, reasonMac, reasonMatches, reasonSha256 } from "./audit-reasons.js";
import { AuditStore, type Head } from "./audit-store.js";
import type { ProjectState, RepoCore } from "./state.js";

const CONTROL = "consent.instagramPictureComments";
const sameHead = (a: Head, b: Head | null | undefined) => a.seq === b?.seq && a.hash === b.hash;
const digest = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const visible = (value: unknown): value is string =>
  typeof value === "string" && !/\p{Cs}/u.test(value) && !blank(value.replace(/\p{Cc}/gu, ""));

/** Bind the two trimmed inputs without disclosing even the split position on an encrypted project. */
export function pictureCommentFields(core: RepoCore, st: ProjectState, why: string, by: string): string {
  const fields = JSON.stringify(["pictureComments.v1", why, by]);
  return core.encrypted(st) ? reasonMac(core.key(st).key, fields) : reasonSha256(fields);
}

function fieldsVerified(core: RepoCore, st: ProjectState, text: unknown, expected: unknown): boolean {
  if (!digest(expected) || typeof text !== "string" || text.length > 2000 || !text.endsWith(")")) return false;
  // Both fields may contain parentheses. Only the original split has the committed digest.
  for (let i = text.indexOf(" ("); i !== -1; i = text.indexOf(" (", i + 2)) {
    const why = text.slice(0, i), by = text.slice(i + 2, -1);
    if (!visible(why) || !visible(by) || why.trim() !== why || by.trim() !== by) continue;
    if (timingSafeEqual(Buffer.from(pictureCommentFields(core, st, why, by)), Buffer.from(expected))) return true;
  }
  return false;
}

/** Approval reads cannot use the tolerant audit reader's incomplete last record or follow links. */
async function readEvidence(path: string): Promise<Buffer> {
  if (!(await lstat(dirname(path))).isDirectory()) throw Error();
  const seen = await lstat(path, { bigint: true });
  if (!seen.isFile() || seen.nlink !== 1n) throw Error();
  const sameFile = (s: BigIntStats) => s.isFile() && s.nlink === 1n && seen.dev === s.dev &&
    seen.ino === s.ino && seen.ctimeNs === s.ctimeNs && seen.size === s.size;
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!sameFile(await file.stat({ bigint: true }))) throw Error();
    const bytes = await file.readFile();
    if (BigInt(bytes.length) !== seen.size || bytes.at(-1) !== 0x0a || !isUtf8(bytes) ||
        !sameFile(await lstat(path, { bigint: true })) || !(await lstat(dirname(path))).isDirectory()) throw Error();
    return bytes;
  } finally {
    await file.close();
  }
}

/** Only the original enable supplies the reason. A carry may have its own unrelated reason. */
async function reasonVerified(core: RepoCore, st: ProjectState, event: AuditEvent): Promise<boolean> {
  const d = event.details!;
  if (d.reasonSha256 !== undefined) return false;
  if (!core.encrypted(st)) {
    return d.reasonGiven === undefined && d.reasonMac === undefined && fieldsVerified(core, st, d.reason, d.pictureCommentFields);
  }
  if (d.reason !== undefined || d.reasonGiven !== true || !digest(d.reasonMac)) return false;
  const { key, keyId } = core.key(st);
  if (!core.keyRing.isPubliclyUnlocked(keyId)) return false;
  const path = core.abs(`${st.rel}/${AUDIT_REASONS_FILE}`);
  const id = reasonKey(event.seq, event.hash);
  const reasons = await readProjectReasons(path, key, st.project.id, id, readEvidence);
  const sealed = reasons.get(id);
  return core.keyRing.isPubliclyUnlocked(keyId) && sealed?.seq === event.seq && sealed.hash === event.hash &&
    sealed.reasonSha256 === undefined && sealed.reasonMac === d.reasonMac &&
    fieldsVerified(core, st, sealed.text, d.pictureCommentFields) && reasonMatches(d, sealed.text, key);
}

/** Walk back through every governance commit, including byte-identical saves by older clients. */
function originalEnable(events: AuditEvent[], projectId: string, pin: Head, expected: string): AuditEvent | undefined {
  const transactions = new Set<string>();
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.projectId !== projectId || e.action === "project.restored" || e.action === "txn.resolve" || e.action.startsWith("audit.")) return;
    const d = e.details;
    if (d?.op !== "project.governance") {
      if (d?.pictureComments !== undefined || d?.pictureCommentFields !== undefined) return;
      continue;
    }
    // Refusals carry no transaction and never wrote the rules.
    if (e.decision?.result === "deny" && d.txn === undefined && d.changes === undefined && d.pictureComments === undefined) continue;
    if (!transactions.size && !sameHead(e, pin)) return;
    if (e.action !== "store" || e.entity?.type !== "project" || e.entity.id !== projectId ||
        (e.decision?.result !== "allow" && e.decision?.result !== "allow_with_conditions")) return;
    if (!visible(d.txn) || transactions.has(d.txn) || d.repairedUnreadable !== undefined || d.rulesFile !== undefined) return;
    transactions.add(d.txn);

    const proof = d.pictureComments;
    if (!proof || typeof proof !== "object" || Object.keys(proof).length !== 4 ||
        !("v" in proof) || proof.v !== 1 || !("action" in proof) ||
        !("beforeSha256" in proof) || !digest(proof.beforeSha256) ||
        !("afterSha256" in proof) || proof.afterSha256 !== expected) return;
    const changed = proof.beforeSha256 !== expected;
    if (d.changes !== (changed ? 1 : 0)) return;
    if (proof.action === "carry") {
      if (d.pictureCommentFields !== undefined) return;
      if (d.loosened !== undefined && (!Array.isArray(d.loosened) || d.loosened.includes(CONTROL))) return;
      expected = proof.beforeSha256;
      continue;
    }
    if (proof.action !== "enable" || !changed || d.violations !== undefined ||
        !Array.isArray(d.loosened) || d.loosened.length !== 1 || d.loosened[0] !== CONTROL) return;
    // An old event copied and re-sealed at a later position is not a new edit.
    for (let j = 0; j < i; j++) {
      const txn = events[j]!.details?.txn;
      if (typeof txn === "string" && transactions.has(txn)) return;
    }
    return e;
  }
}

/** Caller holds the repository's serial turn and has parsed a true request from these exact bytes. */
export async function verifyPictureCommentApproval(
  core: RepoCore, st: ProjectState, currentSha256: string, onVerified?: (head: Head, pin: Head) => void,
): Promise<boolean> {
  try {
    if (!digest(currentSha256) || st.auditUnverified || st.recoveryPending || st.reopenToResume || st.unfinished?.size ||
        core.library.anchorsNotCompared || core.library.staleMoveOf !== undefined) return false;
    if (core.encrypted(st) && !core.keyRing.isPubliclyUnlocked(core.key(st).keyId)) return false;
    // Check every project directory before listing the segments.
    let dir = core.root;
    for (const part of [...st.rel.split("/"), "audit"]) {
      if (!(await lstat(dir)).isDirectory()) return false;
      dir = join(dir, part);
    }
    if (dir !== st.audit.dir || !(await lstat(dir)).isDirectory()) return false;
    const events = await AuditStore.read(dir, readEvidence);
    if (!events.every((e): e is AuditEvent => e !== null)) return false;
    const verified = verifyChain(events);
    if (!verified.ok || !verified.head || !sameHead(verified.head, st.audit.head)) return false;

    const id = st.project.id;
    const anchor: (Head & { pictureComments?: Head }) | undefined = (await core.anchors.readAll())[core.anchorKey(id)];
    const pin = anchor?.pictureComments;
    if (!sameHead(verified.head, anchor) || !pin || Object.keys(pin).length !== 2) return false;
    const enable = originalEnable(events, id, pin, currentSha256);
    if (!enable || !(await reasonVerified(core, st, enable))) return false;
    onVerified?.(verified.head, pin);
    return true;
  } catch {
    return false;
  }
}
