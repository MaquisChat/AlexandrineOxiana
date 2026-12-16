/**
 * How complete a saved comment thread is (comment-completeness.ts). Only a total that is known to count
 * replies, equals the rows saved and comes with a count of zero rows left out verifies a thread. Every
 * other answer is partial or uncertain: a missing total gives no evidence of completeness, and a
 * reported total is never assumed to include replies.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { commentCompleteness, type CommentCompleteness, type CommentCountEvidence } from "./comment-completeness.js";
import { parseSavedComments } from "./comment-original.js";

const ALL = "comments-and-replies", TOP = "top-level-comments", UNKNOWN = "unknown";

const CASES: Array<[evidence: CommentCountEvidence, expected: CommentCompleteness]> = [
  [{ saved: 2, leftOut: 0, reported: { total: 2, scope: ALL } }, { kind: "complete", saved: 2 }],
  [{ saved: 2, leftOut: 0 }, { kind: "uncertain", saved: 2 }],
  [{ saved: 2, leftOut: 0, reported: { total: 1, scope: TOP } }, { kind: "uncertain", saved: 2 }],
  [{ saved: 2, leftOut: 0, reported: { total: 2, scope: TOP } }, { kind: "uncertain", saved: 2 }],
  [{ saved: 2, leftOut: 0, reported: { total: 2, scope: UNKNOWN } }, { kind: "uncertain", saved: 2 }],
  [{ saved: 2, reported: { total: 2, scope: ALL } }, { kind: "uncertain", saved: 2 }],
  [{ saved: 2, leftOut: 1, reported: { total: 2, scope: ALL } }, { kind: "uncertain", saved: 2 }],
  [{ saved: 2, leftOut: 0, reported: { total: 5, scope: ALL } }, { kind: "partial", saved: 2, total: 5 }],
  [{ saved: 2, leftOut: 3, reported: { total: 5, scope: ALL } }, { kind: "partial", saved: 2, total: 5 }],
  [{ saved: 3, leftOut: 0, reported: { total: 2, scope: ALL } }, { kind: "uncertain", saved: 3 }],
  [{ saved: 0, leftOut: 0, reported: { total: 0, scope: ALL } }, { kind: "verified-none" }],
  [{ saved: 0, reported: { total: 0, scope: ALL } }, { kind: "uncertain", saved: 0 }],
  [{ saved: 0, leftOut: 0 }, { kind: "uncertain", saved: 0 }],
  [{ saved: 0, leftOut: 0, reported: { total: 0, scope: TOP } }, { kind: "uncertain", saved: 0 }],
  [{ saved: 0, leftOut: 0, reported: { total: 0, scope: UNKNOWN } }, { kind: "uncertain", saved: 0 }],
  [{ saved: 0, leftOut: 0, reported: { total: 4, scope: ALL } }, { kind: "partial", saved: 0, total: 4 }],
  // Only a total known to count replies is compared with the saved rows, a larger one included.
  [{ saved: 2, leftOut: 0, reported: { total: 5, scope: TOP } }, { kind: "uncertain", saved: 2 }],
  [{ saved: 2, leftOut: 0, reported: { total: 5, scope: UNKNOWN } }, { kind: "uncertain", saved: 2 }],
  [{ saved: 0, leftOut: 0, reported: { total: 4, scope: TOP } }, { kind: "uncertain", saved: 0 }],
  // The count of rows left out decides only between a matching total and an unverified one.
  [{ saved: 2, reported: { total: 5, scope: ALL } }, { kind: "partial", saved: 2, total: 5 }],
  [{ saved: 3, reported: { total: 2, scope: ALL } }, { kind: "uncertain", saved: 3 }],
  [{ saved: 0, leftOut: 1, reported: { total: 0, scope: ALL } }, { kind: "uncertain", saved: 0 }],
  // Rows saved and rows left out together above the total contradict it, so the total proves nothing.
  [{ saved: 2, leftOut: 4, reported: { total: 5, scope: ALL } }, { kind: "uncertain", saved: 2 }],
  [{ saved: 0, leftOut: 5, reported: { total: 4, scope: ALL } }, { kind: "uncertain", saved: 0 }],
  [{ saved: 2, leftOut: Number.MAX_SAFE_INTEGER, reported: { total: Number.MAX_SAFE_INTEGER, scope: ALL } }, { kind: "uncertain", saved: 2 }],
  // Up to the total, rows left out are consistent with it and the thread is partial.
  [{ saved: 2, leftOut: 2, reported: { total: 5, scope: ALL } }, { kind: "partial", saved: 2, total: 5 }],
  [{ saved: 0, leftOut: 4, reported: { total: 4, scope: ALL } }, { kind: "partial", saved: 0, total: 4 }],
  // One row more or fewer than the total, and the largest total that is still exact.
  [{ saved: 1, leftOut: 0, reported: { total: 1, scope: ALL } }, { kind: "complete", saved: 1 }],
  [{ saved: 2, leftOut: 0, reported: { total: 3, scope: ALL } }, { kind: "partial", saved: 2, total: 3 }],
  [{ saved: 0, leftOut: 0, reported: { total: 1, scope: ALL } }, { kind: "partial", saved: 0, total: 1 }],
  [{ saved: 1, leftOut: 0, reported: { total: 0, scope: ALL } }, { kind: "uncertain", saved: 1 }],
  [{ saved: 2, leftOut: 0, reported: { total: Number.MAX_SAFE_INTEGER, scope: ALL } }, { kind: "partial", saved: 2, total: Number.MAX_SAFE_INTEGER }],
];

function told({ saved, leftOut, reported }: CommentCountEvidence): string {
  return `${saved} saved, ${leftOut === undefined ? "left-out rows not counted" : `${leftOut} left out`}, ` +
    (reported ? `total ${reported.total} (${reported.scope})` : "no total");
}

it.each(CASES.map(([evidence, expected]): [string, string, CommentCountEvidence, CommentCompleteness] =>
  [told(evidence), expected.kind, evidence, expected]))("%s: %s", (_told, _kind, evidence, expected) => {
  const answer = commentCompleteness(evidence);
  expect(answer).toEqual(expected);
  // toEqual lets a field that holds undefined through. An answer carries exactly the fields of its kind.
  expect(Object.keys(answer).sort()).toEqual(Object.keys(expected).sort());
});

it("distinguishes a verified total of two from an unknown or parent-only total", () => {
  // The worker's rows for one invented picture-post comment and its reply, as the reader returns them.
  const file = fileURLToPath(new URL("../../../../services/media-worker/tests/fixtures/instaloader-comments/thread.rows.json", import.meta.url));
  const rows = parseSavedComments(JSON.parse(readFileSync(file, "utf8")));
  const saved = rows.length, topLevel = rows.filter((row) => !row.parentId).length;
  expect([saved, topLevel]).toEqual([2, 1]);
  expect(commentCompleteness({ saved, leftOut: 0, reported: { total: 2, scope: ALL } })).toEqual({ kind: "complete", saved: 2 });
  expect(commentCompleteness({ saved, leftOut: 0 })).toEqual({ kind: "uncertain", saved: 2 });
  expect(commentCompleteness({ saved, leftOut: 0, reported: { total: 2, scope: UNKNOWN } })).toEqual({ kind: "uncertain", saved: 2 });
  expect(commentCompleteness({ saved, leftOut: 0, reported: { total: topLevel, scope: TOP } })).toEqual({ kind: "uncertain", saved: 2 });
  // Nor does a parent-only total verify the thread when it happens to equal the rows saved.
  expect(commentCompleteness({ saved, leftOut: 0, reported: { total: 2, scope: TOP } })).toEqual({ kind: "uncertain", saved: 2 });
});

/** Evidence of the wrong types, as it can reach the function from outside the type checker. */
const loose = (evidence: { saved: unknown; leftOut?: unknown; reported?: unknown }) => evidence as CommentCountEvidence;

it.each<[string, unknown]>([
  ["NaN", NaN], ["Infinity", Infinity], ["-1", -1], ["2.5", 2.5], ["2 ** 53", 2 ** 53], ['the string "2"', "2"],
  ["null", null], ["undefined", undefined], ["true", true], ["the array [2]", [2]], ["the big integer 2n", 2n],
])("a total of %s is no evidence, whatever was saved", (_, total) => {
  for (const saved of [0, 1, 2]) {
    expect(commentCompleteness(loose({ saved, leftOut: 0, reported: { total, scope: ALL } }))).toEqual({ kind: "uncertain", saved });
  }
});

it.each<[string, unknown]>([
  ["another word", "all"], ["the right words in other capitals", "Comments-And-Replies"],
  ["the right words and a space", "comments-and-replies "], ["an empty string", ""], ["undefined", undefined], ["null", null],
  ["true", true], ["an array holding the right words", ["comments-and-replies"]],
])("a scope that is %s is not known to count replies", (_, scope) => {
  for (const [saved, total] of [[2, 2], [2, 5], [0, 0]] as const) {
    expect(commentCompleteness(loose({ saved, leftOut: 0, reported: { total, scope } }))).toEqual({ kind: "uncertain", saved });
  }
});

it.each<[string, unknown]>([
  ["null", null], ["undefined", undefined], ["a bare number", 2], ["a bare scope", "comments-and-replies"], ["true", true],
  ["an array of a total and a scope", [2, "comments-and-replies"]], ["an object without a scope", { total: 2 }],
  ["an object without a total", { scope: "comments-and-replies" }], ["an empty object", {}],
  ["a function that carries a total and a scope", Object.assign(() => 0, { total: 2, scope: "comments-and-replies" })],
])("a reported total that is %s is no evidence", (_, reported) => {
  for (const saved of [0, 2]) {
    expect(commentCompleteness(loose({ saved, leftOut: 0, reported }))).toEqual({ kind: "uncertain", saved });
  }
});

it.each<[string, unknown]>([
  ["undefined", undefined], ["null", null], ["NaN", NaN], ["-1", -1], ["0.5", 0.5], ['the string "0"', "0"],
  ["an empty string", ""], ["false", false], ["an empty array", []], ["the big integer 0n", 0n],
])("a count of rows left out that is %s leaves a matching total unverified", (_, leftOut) => {
  for (const saved of [0, 2]) {
    expect(commentCompleteness(loose({ saved, leftOut, reported: { total: saved, scope: ALL } }))).toEqual({ kind: "uncertain", saved });
  }
});

it.each<[string, unknown]>([
  ["undefined", undefined], ["null", null], ["NaN", NaN], ["-1", -1], ["0.5", 0.5], ['the string "9"', "9"], ["Infinity", Infinity],
])("a count of rows left out that is %s is no count, so a larger total still means partial", (_, leftOut) => {
  expect(commentCompleteness(loose({ saved: 2, leftOut, reported: { total: 5, scope: ALL } }))).toEqual({ kind: "partial", saved: 2, total: 5 });
});

it("takes negative zero for zero, as the comparisons of the rule do", () => {
  expect(commentCompleteness({ saved: 2, leftOut: -0, reported: { total: 2, scope: ALL } })).toEqual({ kind: "complete", saved: 2 });
  expect(commentCompleteness({ saved: -0, leftOut: -0, reported: { total: -0, scope: ALL } })).toEqual({ kind: "verified-none" });
});

const BAD_SAVED: Array<[string, unknown]> = [
  ["-1", -1], ["1.5", 1.5], ["NaN", NaN], ["Infinity", Infinity], ["2 ** 53", 2 ** 53], ['the string "2"', "2"],
  ["null", null], ["undefined", undefined], ["true", true], ["the big integer 2n", 2n],
];

it.each(BAD_SAVED)("a saved count of %s is a programming error, whatever else is given", (_, saved) => {
  expect(() => commentCompleteness(loose({ saved }))).toThrow(RangeError);
  expect(() => commentCompleteness(loose({ saved, leftOut: 0, reported: { total: 2, scope: ALL } }))).toThrow(RangeError);
  expect(() => commentCompleteness(loose({ saved, leftOut: 0, reported: { total: 2, scope: TOP } }))).toThrow(RangeError);
  expect(() => commentCompleteness(loose({ saved, reported: null }))).toThrow(RangeError);
});

it("words that error the same way for every value, so the message holds none of them", () => {
  function refusal(evidence: CommentCountEvidence): string {
    try {
      commentCompleteness(evidence);
    } catch (error) {
      if (error instanceof RangeError) return error.message;
    }
    throw Error("expected a RangeError");
  }
  const fixed = refusal(loose({ saved: -1 }));
  expect(fixed).toMatch(/\S/);
  BAD_SAVED.forEach(([, saved], i) => {
    expect(refusal(loose({ saved, leftOut: 20 + i, reported: { total: 40 + i, scope: ALL } }))).toBe(fixed);
  });
});

it("leaves the evidence as it was given", () => {
  for (const [evidence, expected] of CASES) {
    const given: CommentCountEvidence = { ...evidence };
    if (given.reported) given.reported = Object.freeze({ ...given.reported });
    // Frozen in depth: a write would throw, because modules run in strict mode.
    expect(commentCompleteness(Object.freeze(given))).toEqual(expected);
    // An input that could be written to, compared with a copy taken before the call.
    const open = structuredClone(evidence), before = structuredClone(evidence);
    expect(commentCompleteness(open)).toEqual(expected);
    expect(open).toStrictEqual(before);
    expect(Object.getOwnPropertyNames(open)).toEqual(Object.getOwnPropertyNames(before));
    if (open.reported) expect(Object.getOwnPropertyNames(open.reported)).toEqual(Object.getOwnPropertyNames(before.reported));
  }
});

it("gives every call an answer of its own, which a later call does not change", () => {
  const first = commentCompleteness({ saved: 1 });
  const second = commentCompleteness({ saved: 2 });
  expect(first).toEqual({ kind: "uncertain", saved: 1 });
  expect(second).toEqual({ kind: "uncertain", saved: 2 });
  expect(first).not.toBe(second);
  const evidence: CommentCountEvidence = { saved: 2, leftOut: 0, reported: { total: 5, scope: ALL } };
  const again = commentCompleteness(evidence);
  expect(commentCompleteness(evidence)).not.toBe(again);
  expect(again).toEqual({ kind: "partial", saved: 2, total: 5 });
});

it("answers with zero, not negative zero, for a saved count of negative zero", () => {
  for (const evidence of [{ saved: -0 }, { saved: -0, leftOut: 0, reported: { total: 3, scope: ALL } }] as CommentCountEvidence[]) {
    const answer = commentCompleteness(evidence);
    expect("saved" in answer && Object.is(answer.saved, 0)).toBe(true);
  }
});

it("reads evidence and a report that have no prototype", () => {
  const reported = Object.assign(Object.create(null) as object, { total: 2, scope: ALL });
  const evidence = Object.assign(Object.create(null) as object, { saved: 2, leftOut: 0, reported }) as CommentCountEvidence;
  expect(commentCompleteness(evidence)).toEqual({ kind: "complete", saved: 2 });
  const partial = Object.assign(Object.create(null) as object, { saved: 1, reported }) as CommentCountEvidence;
  expect(commentCompleteness(partial)).toEqual({ kind: "partial", saved: 1, total: 2 });
});

it("takes no count, total or scope from a prototype", () => {
  const inherited = <T extends object>(fields: T): T => Object.create(fields) as T;
  expect(commentCompleteness(loose({ saved: 2, leftOut: 0, reported: inherited({ total: 2, scope: ALL }) }))).toEqual({ kind: "uncertain", saved: 2 });
  expect(commentCompleteness(loose({ saved: 2, leftOut: 0, reported: Object.assign(inherited({ scope: ALL }), { total: 2 }) }))).toEqual({ kind: "uncertain", saved: 2 });
  expect(commentCompleteness(loose({ saved: 2, leftOut: 0, reported: Object.assign(inherited({ total: 2 }), { scope: ALL }) }))).toEqual({ kind: "uncertain", saved: 2 });
  expect(commentCompleteness(loose(Object.assign(inherited({ leftOut: 0 }), { saved: 2, reported: { total: 2, scope: ALL } })))).toEqual({ kind: "uncertain", saved: 2 });
  expect(commentCompleteness(loose(Object.assign(inherited({ reported: { total: 0, scope: ALL } }), { saved: 0, leftOut: 0 })))).toEqual({ kind: "uncertain", saved: 0 });
  expect(() => commentCompleteness(inherited({ saved: 2 }))).toThrow(RangeError);
});

it("takes no count, total or scope from a polluted Object.prototype", () => {
  const fields = { reported: { total: 2, scope: ALL }, total: 2, scope: ALL, leftOut: 0 };
  const answers: unknown[] = [];
  try {
    for (const [name, value] of Object.entries(fields)) {
      Object.defineProperty(Object.prototype, name, { value, configurable: true, writable: true });
    }
    answers.push(commentCompleteness({ saved: 2 }));
    answers.push(commentCompleteness(loose({ saved: 2, leftOut: 0, reported: {} })));
    answers.push(commentCompleteness(loose({ saved: 2, reported: { total: 2, scope: ALL } })));
  } finally {
    for (const name of Object.keys(fields)) delete (Object.prototype as Record<string, unknown>)[name];
  }
  expect(Object.keys(fields).filter((name) => name in {})).toEqual([]);
  expect(answers).toEqual([{ kind: "uncertain", saved: 2 }, { kind: "uncertain", saved: 2 }, { kind: "uncertain", saved: 2 }]);
});
