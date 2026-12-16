/**
 * How complete a saved comment thread is, judged from explicit counts only. The rule, in this order:
 *
 * 1. `saved` must be a safe integer of at least 0. Anything else is a programming error.
 * 2. A reported total is used only when it is a safe integer of at least 0 whose scope is known to be
 *    "comments-and-replies". Without such a total the answer is "uncertain", also for a total of 0.
 * 3. Such a total above `saved` means "partial", unless `leftOut` is a count that brings the rows
 *    accounted for above the total. That, and a total below `saved`, means "uncertain", because the
 *    evidence contradicts itself. Equal to `saved` it means "complete" ("verified-none" for 0) only
 *    when `leftOut` is exactly the number 0, and "uncertain" otherwise.
 *
 * Two reasons: a missing total gives no evidence of completeness, and a reported total is never
 * assumed to include replies.
 */

/** What a reported comment total is KNOWN to count. It is never inferred from the number itself. */
export type CommentTotalScope = "comments-and-replies" | "top-level-comments" | "unknown";

export interface CommentCountEvidence {
  /** Rows the saved-comments reader returned: what a person will see counted. */
  saved: number;
  /** Rows left out on the way from the tool to the reader. Absent means nobody counted them. */
  leftOut?: number;
  /** The post's total as the tool reported it. Absent when the tool reported none. */
  reported?: { total: number; scope: CommentTotalScope };
}

export type CommentCompleteness =
  | { kind: "verified-none" }
  | { kind: "complete"; saved: number }
  | { kind: "partial"; saved: number; total: number }
  | { kind: "uncertain"; saved: number };

function isCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

/** An own field only: a value inherited from a prototype counts as absent. */
function own(object: object, name: string): unknown {
  return Object.hasOwn(object, name) ? (object as Record<string, unknown>)[name] : undefined;
}

export function commentCompleteness(evidence: CommentCountEvidence): CommentCompleteness {
  // Counts can arrive from outside the type checker, so no field is trusted to have its declared type.
  const counted = own(evidence, "saved"), leftOut = own(evidence, "leftOut"), reported = own(evidence, "reported");
  if (!isCount(counted)) throw new RangeError("saved must be a safe integer of at least 0");
  const saved = counted + 0; // negative zero becomes zero
  if (typeof reported !== "object" || reported === null) return { kind: "uncertain", saved };
  const total = own(reported, "total"), scope = own(reported, "scope");
  if (!isCount(total) || scope !== "comments-and-replies") return { kind: "uncertain", saved };
  // A difference keeps every intermediate value within the safe range; the sum form gives the same answers.
  if (total > saved) return isCount(leftOut) && leftOut > total - saved ? { kind: "uncertain", saved } : { kind: "partial", saved, total };
  if (total < saved || leftOut !== 0) return { kind: "uncertain", saved };
  return saved === 0 ? { kind: "verified-none" } : { kind: "complete", saved };
}
