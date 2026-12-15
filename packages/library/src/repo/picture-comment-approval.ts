import { join } from "node:path";
import { blank, verifyChain, type AuditEvent } from "@ao/core";
import { AUDIT_REASONS_FILE, readProjectReasons, reasonKey, reasonMatches } from "./audit-reasons.js";
import { AuditStore, auditSegments, type Head } from "./audit-store.js";
import { incompleteTail } from "./io.js";
import type { ProjectState, RepoCore } from "./state.js";

const CONTROL = "consent.instagramPictureComments";
const sameHead = (a: Head, b: Head | null | undefined) => a.seq === b?.seq && a.hash === b.hash;
const digest = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const visible = (value: unknown): value is string =>
  typeof value === "string" && !/\p{Cs}/u.test(value) && !blank(value.replace(/\p{Cc}/gu, ""));

/** Only the original enable supplies the reason. A carry may have its own unrelated reason. */
async function reasonVerified(core: RepoCore, st: ProjectState, event: AuditEvent): Promise<boolean> {
  const d = event.details!;
  if (d.reasonSha256 !== undefined) return false;
  if (!core.encrypted(st)) {
    return d.reasonGiven === undefined && d.reasonMac === undefined && visible(d.reason) && d.reason.length <= 2000;
  }
  if (d.reason !== undefined || d.reasonGiven !== true || !digest(d.reasonMac)) return false;
  const { key, keyId } = core.key(st);
  if (!core.keyRing.isPubliclyUnlocked(keyId)) return false;
  const path = core.abs(`${st.rel}/${AUDIT_REASONS_FILE}`);
  if (await incompleteTail(path)) return false;
  const id = reasonKey(event.seq, event.hash);
  const reasons = await readProjectReasons(path, key, st.project.id, id);
  const sealed = reasons.get(id);
  return core.keyRing.isPubliclyUnlocked(keyId) && sealed?.seq === event.seq && sealed.hash === event.hash &&
    sealed.reasonSha256 === undefined && sealed.reasonMac === d.reasonMac &&
    visible(sealed.text) && sealed.text.length <= 2000 && reasonMatches(d, sealed.text, key);
}

/** Walk back through every governance commit, including byte-identical saves by older clients. */
function originalEnable(events: AuditEvent[], projectId: string, pin: Head, expected: string): AuditEvent | undefined {
  const transactions = new Set<string>();
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.projectId !== projectId || e.action === "project.restored" || e.action === "txn.resolve" || e.action.startsWith("audit.")) return;
    const d = e.details;
    if (d?.op !== "project.governance") {
      if (d?.pictureComments !== undefined) return;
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
export async function verifyPictureCommentApproval(core: RepoCore, st: ProjectState, currentSha256: string): Promise<boolean> {
  try {
    if (!digest(currentSha256) || st.auditUnverified || st.recoveryPending || st.reopenToResume || st.unfinished?.size ||
        core.library.anchorsNotCompared || core.library.staleMoveOf !== undefined) return false;
    if (core.encrypted(st) && !core.keyRing.isPubliclyUnlocked(core.key(st).keyId)) return false;
    const events = await AuditStore.read(st.audit.dir);
    if (!events.every((e): e is AuditEvent => e !== null)) return false;
    const verified = verifyChain(events);
    if (!verified.ok || !verified.head || !sameHead(verified.head, st.audit.head)) return false;
    // AuditStore.read omits an interrupted last line.
    const last = (await auditSegments(st.audit.dir)).at(-1);
    if (!last || await incompleteTail(join(st.audit.dir, last))) return false;

    const id = st.project.id;
    const anchor: (Head & { pictureComments?: Head }) | undefined = (await core.anchors.readAll())[core.anchorKey(id)];
    const pin = anchor?.pictureComments;
    if (!sameHead(verified.head, anchor) || !pin || Object.keys(pin).length !== 2) return false;
    const enable = originalEnable(events, id, pin, currentSha256);
    return !!enable && await reasonVerified(core, st, enable);
  } catch {
    return false;
  }
}
