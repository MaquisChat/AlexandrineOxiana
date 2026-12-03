/**
 * Internal test seams. Not exported from the package; tests reach them through
 * `./testing.js`.
 */
import { relative, sep } from "node:path";

/** Points in a mutation where a simulated crash can be injected. */
export type CrashPoint =
  | "before-changes"
  | "before-audit"
  | "between-audit"
  | "before-marker-delete"
  | "torn-audit"
  /** FR-833 (R868 1): a destruction's index has been written, its checkpoint not yet made. */
  | "before-index-checkpoint"
  /** Issuing a new recovery code (R141): before the staged key file is written. */
  | "recovery-before-stage"
  /** After the commit point, before the staged key file is made active. */
  | "recovery-before-activate"
  /** The active key file replaced, the staged one not yet removed. */
  | "recovery-mid-activate"
  /** Activation finished, before the code is returned. */
  | "recovery-after-activate"
  /** Task 50: an audit append failed after the action, before the project is marked as needing attention. */
  | "before-attention-mark"
  /** R362 b: a reason's sealed text is written (under the marker), its audit entry not yet. */
  | "after-sealed-reason"
  /** R362 b: the library's log: a reason's sealed text is written, the library's entry not yet. */
  | "library-reason-before-entry";

/** Where the transaction looks at an identity (R526): a trashed original before and after its rename, a folder it made. */
export type IdentityLookAt = "trash-before" | "trash-after" | "dir-made";

export const seams: {
  crashAt?: CrashPoint;
  /** Makes every undo step of this kind fail (until cleared). */
  failUndo?: "created" | "replaced" | "dir" | "trashed" | "append";
  /**
   * Cuts the next roll-back off after this many of its steps (as a crash would: nothing more is undone, the marker is
   * kept), then clears itself. Honoured only when NODE_ENV is "test" (R47).
   */
  stopUndoAfter?: number;
  /** Makes the roll-back's look at this library-relative path fail, as a permission or I/O error would (R519; until cleared). */
  failLook?: string;
  /**
   * Replaces the identity (file number, time of birth) the file system gives at one of the transaction's looks (R526),
   * as a file system with no time of birth, or one whose rename does not keep it, would give it. Honoured only when
   * NODE_ENV is "test" (R47).
   */
  identityLook?: (at: IdentityLookAt, real: { ino: bigint; birthtimeNs: bigint }) => { ino: bigint; birthtimeNs: bigint };
  /** Runs after a new folder is recorded in the marker and before it is created (a racing writer, R62). */
  beforeMkdir?: (abs: string) => Promise<void>;
  /** Makes every audit append for this project id fail (until cleared). */
  failAuditAppendFor?: string;
  /** Receives a newly issued recovery code before the change is written (crash tests, Task 61). */
  onRecoveryCode?: (code: string) => void;
  /** Makes removing the staged key file fail after the new one is active (M-b, Task 61). */
  failRecoveryCleanup?: boolean;
} = {};

/**
 * The look seam of a sweep of temporary files (FR-784, R736): the look at the library-relative path `seams.failLook`
 * fails, as a permission or I/O error would. Honoured only when NODE_ENV is "test" (R47).
 */
export function failLookIn(root: string): (abs: string) => void {
  return (abs) => {
    if (process.env.NODE_ENV === "test" && seams.failLook !== undefined && seams.failLook === relative(root, abs).split(sep).join("/")) throw new Error("simulated read failure");
  };
}

/** Thrown at a crash point; the mutation does NOT roll back (as if the process died). */
export class SimulatedCrash extends Error {
  override name = "SimulatedCrash";
}

export function maybeCrash(point: CrashPoint): void {
  if (seams.crashAt === point) {
    seams.crashAt = undefined;
    throw new SimulatedCrash(`simulated crash at ${point}`);
  }
}

/** Options that only tests may set (fast scrypt, small audit segments). */
export interface InternalOptions {
  scryptN?: number;
  auditSegmentSize?: number;
}
