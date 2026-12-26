/**
 * The destruction record as the audit log gives it (R147, R174, R175): how a project's audit events
 * fold into its destructions, and how the certificate and amendment files beside them are read.
 *
 * This is the part of retention.ts that only reads. It was moved here, unchanged, so that a restore
 * (export/backup.ts) can read the same record without importing the module that imports it: the
 * retry in retention.ts and the readers for a restore (restore-record.ts) both build on it, and it
 * imports neither of them.
 */
import { createHash } from "node:crypto";
import * as fsp from "node:fs/promises";
import { join } from "node:path";
import type { AuditEvent } from "@ao/core";
import { DESTRUCTION_CERTIFICATE } from "./repo/destroy.js";
import { decryptBytes } from "./repo/io.js";
import { ProjectLockedError, isLockedRefusal } from "./repo/errors.js";
import { projectDataKey, repoLibrary, type Repo } from "./repo/repo.js";

/** `Backups/<file>`: how certificates, amendments and audit events name a backup. */
export const backupRel = (file: string) => `Backups/${file}`;
export const fileOf = (rel: string) => rel.slice("Backups/".length);
export const isBackupRel = (v: unknown): v is string => typeof v === "string" && /^Backups\/[^/\\]+$/u.test(v);
export const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
export const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");

/** A destruction as the audit log records it: its fixed list, and what later events say became of each entry. */
export interface Audited {
  /** The certificate's file name in the project's `retention` folder, and its sha256 as written. */
  certificate: string;
  certificateSha256: string;
  at: string;
  /**
   * The project the data was destroyed in: this one, or, in a restored copy, the project the copy
   * was made from (the destruction is then inherited with the audit log, R175).
   */
  projectId: string;
  /** Listed backup → the sha256 the audit log recorded when that backup was made (none: the log does not record its making). */
  made: Map<string, string>;
  /** Decided at the destruction: backups that hold the destroyed files. */
  toRemove: string[];
  /** Backups that could not be read then and may hold them. */
  unreadable: string[];
  /** Listed backup → when the app removed it. */
  removed: Map<string, string>;
  /** Of those: removed by the app for another destruction of this project → that destruction's certificate (M3). */
  removedUnder: Map<string, string>;
  /** Listed backup → when it was noticed to be gone. */
  gone: Map<string, string>;
  /** Unreadable backup → when it was read and found to hold none of the destroyed files. */
  notHolding: Map<string, string>;
  /** Amendments written beside the certificate, oldest first. */
  amendments: Array<{ name: string; sha256: string; at: string }>;
  freshBackup?: string;
  freshBackupFailed?: string;
  /** When the audit log last heard of this destruction's backups (an amendment, a report or a summary). */
  lastRecordedAt?: string;
  /** The disagreement its last report gave, if that is what it was about. */
  reportedProblem?: string;
  /** Listed names a later backup was given: the listed file is gone (a name is never given while a file has it, R138 b). */
  reused: Set<string>;
  /**
   * Old copies of the library left by a move that still held destroyed files at the destruction
   * (R379): the id of this computer's record of each → when the move that left it was made, and its
   * move id. Never a path: the old copy's place is only in this computer's list.
   */
  oldCopies: Map<string, OldCopyRef>;
  /** This computer's list of old copies could not be read at the destruction: whether one held the files was not checked. */
  oldCopiesUnchecked: boolean;
  /** When the list was read and checked since (what it found is in `oldCopies`). */
  oldCopiesCheckedAt?: string;
  /** Listed old copy → when the app deleted it (the "Delete the old copy" after a move). */
  oldCopiesRemoved: Map<string, string>;
  /** Listed old copy → when it was found to hold none of the destroyed files any more (deleted by hand, or no longer listed). */
  oldCopiesGone: Map<string, string>;
}

/** An old copy of the library as a destruction records it (R379). */
export interface OldCopyRef {
  movedAt: string;
  moveId: string;
}

export const newAudited = (projectId: string, certificate: string, certificateSha256: string, at: string, toRemove: string[], unreadable: string[]): Audited => ({
  certificate,
  certificateSha256,
  at,
  projectId,
  made: new Map(),
  toRemove,
  unreadable,
  removed: new Map(),
  removedUnder: new Map(),
  gone: new Map(),
  notHolding: new Map(),
  amendments: [],
  reused: new Set(),
  oldCopies: new Map(),
  oldCopiesUnchecked: false,
  oldCopiesRemoved: new Map(),
  oldCopiesGone: new Map(),
});

/** Old copies (record ids) a destruction lists that are not yet recorded as deleted or as no longer holding the files (R379). */
export const oldCopiesOutstandingOf = (a: Audited): string[] => [...a.oldCopies.keys()].filter((id) => !a.oldCopiesRemoved.has(id) && !a.oldCopiesGone.has(id));
/** Whether the destruction still has old copies to see gone, or a list it could not check yet: the warning `destruction-old-copies-pending`. */
export const oldCopiesPending = (a: Audited): boolean => oldCopiesOutstandingOf(a).length > 0 || (a.oldCopiesUnchecked && a.oldCopiesCheckedAt === undefined);

/** `[{ id, movedAt, moveId }]` as an audit event carries it; anything else is ignored. */
function oldCopyRefs(v: unknown): Array<[string, OldCopyRef]> {
  if (!Array.isArray(v)) return [];
  return v.flatMap((x) => {
    const o = (x ?? {}) as Record<string, unknown>;
    return typeof o.id === "string" && typeof o.movedAt === "string" ? [[o.id, { movedAt: o.movedAt, moveId: typeof o.moveId === "string" ? o.moveId : "" }] as [string, OldCopyRef]] : [];
  });
}

export const listedIn = (a: Audited, f: string) => a.toRemove.includes(f) || a.unreadable.includes(f);
export const settledIn = (a: Audited, f: string) => a.removed.has(f) || a.gone.has(f) || a.notHolding.has(f);
/** The listed backups not yet verifiably gone (nor found not to hold the files). */
export const outstandingOf = (a: Audited): string[] => [...new Set([...a.toRemove, ...a.unreadable])].filter((f) => !settledIn(a, f));

/**
 * Folds audit events (in order) into the destructions they record. Only events written in the R147
 * form count: a destruction is its change's `delete` event naming the certificate, its sha256 and
 * the list; an entry leaves the list only by a later `delete` event (op `retention.backups`) for
 * the same certificate. The first record of a file stands: nothing is counted twice.
 */
export function auditedDestructions(events: Iterable<AuditEvent | null>): { list: Audited[]; certificateHashes: Set<string> } {
  const bySha = new Map<string, Audited>();
  const list: Audited[] = [];
  const certificateHashes = new Set<string>();
  /** Backup → the sha256 recorded when the backup of that name was last made. */
  const made = new Map<string, string>();
  for (const e of events) {
    if (!e || typeof e !== "object") continue;
    const d = (e.details ?? {}) as Record<string, unknown>;
    if (e.action === "retention.destroyed" && typeof d.certificateSha256 === "string") certificateHashes.add(d.certificateSha256);
    if (e.action === "delete" && d.op === "retention.destroy") {
      if (typeof d.certificate !== "string" || !DESTRUCTION_CERTIFICATE.test(d.certificate) || typeof d.certificateSha256 !== "string") continue;
      certificateHashes.add(d.certificateSha256);
      if (bySha.has(d.certificateSha256)) continue;
      const a = newAudited(e.projectId ?? "", d.certificate, d.certificateSha256, e.at, strings(d.backupsToRemove).filter(isBackupRel), strings(d.backupsUnreadable).filter(isBackupRel));
      // Which file each listed name stood for at that moment: the backup last made under it.
      for (const f of a.toRemove) if (made.has(f)) a.made.set(f, made.get(f)!);
      for (const [id, ref] of oldCopyRefs(d.oldCopiesNotDestroyed)) a.oldCopies.set(id, ref);
      a.oldCopiesUnchecked = d.oldCopiesUnchecked === true;
      bySha.set(a.certificateSha256, a);
      list.push(a);
      continue;
    }
    const a = typeof d.certificateSha256 === "string" ? bySha.get(d.certificateSha256) : undefined;
    if (a && e.action === "delete" && d.op === "retention.backups") {
      const at = typeof d.stepAt === "string" ? d.stepAt : e.at;
      const under = (d.removedUnder && typeof d.removedUnder === "object" ? d.removedUnder : {}) as Record<string, { certificate?: unknown; at?: unknown } | undefined>;
      for (const f of strings(d.removed)) {
        if (!listedIn(a, f) || settledIn(a, f)) continue;
        // Removed for another destruction of this project: at the time that one's record gives.
        const u = Object.hasOwn(under, f) ? under[f] : undefined;
        const elsewhere = typeof u?.certificate === "string" && typeof u.at === "string" ? { certificate: u.certificate, at: u.at } : undefined;
        a.removed.set(f, elsewhere?.at ?? at);
        if (elsewhere) a.removedUnder.set(f, elsewhere.certificate);
      }
      for (const f of strings(d.noLongerPresent)) if (listedIn(a, f) && !settledIn(a, f)) a.gone.set(f, at);
      for (const f of strings(d.notHolding)) if (a.unreadable.includes(f) && !settledIn(a, f)) a.notHolding.set(f, at);
      // The old copies of the library (R379): a list checked later, and copies seen gone.
      // FR-1132: also a copy found later for a destruction that had not seen it, listed under the library's id before a split.
      const foundLater = oldCopyRefs(d.oldCopiesFound);
      if (typeof d.oldCopiesCheckedAt === "string" && ((a.oldCopiesUnchecked && a.oldCopiesCheckedAt === undefined) || foundLater.length)) {
        a.oldCopiesCheckedAt = d.oldCopiesCheckedAt;
        for (const [id, ref] of foundLater) if (!a.oldCopies.has(id)) a.oldCopies.set(id, ref);
      }
      const settledCopy = (id: string) => !a.oldCopies.has(id) || a.oldCopiesRemoved.has(id) || a.oldCopiesGone.has(id);
      for (const id of strings(d.oldCopiesRemoved)) if (!settledCopy(id)) a.oldCopiesRemoved.set(id, at);
      for (const id of strings(d.oldCopiesNoLongerHolding)) if (!settledCopy(id)) a.oldCopiesGone.set(id, at);
      if (typeof d.amendment === "string" && typeof d.amendmentSha256 === "string") a.amendments.push({ name: d.amendment, sha256: d.amendmentSha256, at: e.at });
      if (typeof d.freshBackup === "string" && isBackupRel(d.freshBackup)) a.freshBackup ??= d.freshBackup;
      if (a.freshBackup) delete a.freshBackupFailed;
      else if (typeof d.freshBackupFailed === "string") a.freshBackupFailed = d.freshBackupFailed;
      a.lastRecordedAt = e.at;
      delete a.reportedProblem;
    } else if (a && e.action === "retention.backups") {
      a.lastRecordedAt = e.at;
      if (typeof d.problem === "string") a.reportedProblem = d.problem;
      else delete a.reportedProblem;
    } else if (e.action === "backup.create" && typeof d.file === "string") {
      const f = backupRel(d.file);
      // FR-1142: an interrupted backup recorded under the name it was given (`recovered`) may have been named by a destruction
      // before that: then the listed file is this one, not an earlier one of the name.
      const same = (x: Audited) => d.recovered === true && (!x.made.has(f) || x.made.get(f) === d.sha256);
      for (const x of list) if (listedIn(x, f) && !settledIn(x, f) && !same(x)) x.reused.add(f);
      if (typeof d.sha256 === "string") made.set(f, d.sha256);
      else made.delete(f);
    }
  }
  return { list, certificateHashes };
}

/** A file in the retention folder as it is (decrypted when sealed): null when it is not there, "unreadable" when it cannot be opened. */
export async function readPlain(repo: Repo, projectId: string, rel: string): Promise<Buffer | null | "unreadable"> {
  let raw: Buffer;
  try {
    raw = await fsp.readFile(join(repoLibrary(repo).root, ...rel.split("/")));
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT" ? null : "unreadable";
  }
  if (!rel.endsWith(".enc")) return raw;
  // Throws ProjectLockedError while the project is locked: nothing of it can be read then.
  const k = projectDataKey(repo, projectId);
  if (!k) return "unreadable";
  try {
    return await decryptBytes((id) => (id === k.keyId ? k.key : undefined), raw);
  } catch (err) {
    if (isLockedRefusal(err)) throw new ProjectLockedError(projectId); // locked mid-read, never "unreadable" (R404)
    return "unreadable";
  }
}

export function parseObject(buf: Buffer): Record<string, unknown> | undefined {
  try {
    const v: unknown = JSON.parse(buf.toString("utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** File names in the project's retention folder (none when it does not exist). */
export async function retentionNames(repo: Repo, dirRel: string): Promise<string[]> {
  try {
    return (await fsp.readdir(join(repoLibrary(repo).root, ...dirRel.split("/")))).sort();
  } catch {
    return [];
  }
}
