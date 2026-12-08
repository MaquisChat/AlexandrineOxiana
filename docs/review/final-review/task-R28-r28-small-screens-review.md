# Review of branch r28-small-screens (worktree fr-837, 4a42077..ae18deb)

Verdict: READY with small findings. Both mends are present, minimal, type-check clean and green. No new words. One guard condition in the extension mend (and two smaller ones) can be removed without any test failing.

Commits: b66f028 (a: shared.tsx + shared.test.ts), 81ec964 (b: background.ts + new background.errorText.test.ts), ae18deb (a: ImportWizard.test.tsx expectation). Each ends with the two trailer lines; no model name elsewhere in the diff. No innerHTML, no colour.

## Findings

F1 (small, test gap). Extension: the `e.code === "POLICY_DENIED"` guard in `errorText` (apps/browser-extension/src/background.ts:103) is not tested. Mutation m4 (drop the guard, so any ApiError with a reason gets the bracket) leaves all 3 tests green, and no other extension test imports background.ts. Without the guard a person would see code words or internal notes in the popup, e.g. a PROJECT_LOCKED or UNAVAILABLE answer whose reason is "extension-pairings" (apps/library-service/src/errors.ts:129, :158). Mend: one more case in background.errorText.test.ts, e.g. `errorText(new ApiError("UNAVAILABLE", "The list of paired browsers could not be read, so it was not changed.", 503, "extension-pairings"))` reads the message alone.

F2 (small, test gap). Extension: the `.trim()` of the reason is not tested (mutation m5, `e.reason !== undefined`, survives). A blank reason would show "… that. (  )". Mend: a case with reason "  ".

F3 (small, test gap). UI: a POLICY_DENIED whose message is blank ("  ") is not tested; mutation m7 (use `err.message` instead of `messageOf(err)` for POLICY_DENIED) survives, and would show "(reason)" with no sentence before it. Mend: a case with message "  " and a reason, expecting the lead.

F4 (small, brief vs code). The brief asks (b) to use "exactly the form the other path uses"; that path (background.ts:207, `refusalReason`) reads "the project's rules do not allow it: <reason>", not brackets. The builder followed the brief's own test text (brackets) and said so. Result: the popup now names a refusal's reason in two forms (capture: "… that. (<reason>)"; link list: "…: <reason>"). Not wrong behaviour, but the orchestrator should confirm the bracket form.

F5 (small, process). Item (a) was asked as one commit; it is two, and not adjacent (b66f028, then 81ec964, then ae18deb). At b66f028 ImportWizard.test.tsx "shows a service error in plain words" fails (confirmed by mutation m1 below). The builder's report also omits each file's slowest test, which the brief requires.

Checked and fine: the ImportWizard expectation was flipped from toContain(lead) to not.toContain(lead), which only changes the expected text. No UI test or e2e spec pins the doubled sentence ("do not allow this. This": no hits). errorText of shared.tsx is also used by KeyField.tsx and routes/import.tsx; there POLICY_DENIED now also drops the lead, which is the same rule and no test pins it. ProjectReviewQueue's POLICY_DENIED test (regex on "A reason is required") still passes. In the extension, an empty message cannot reach the new line for a service answer (api.ts:133 substitutes "The desktop app answered 403."); errors.ts always sends "This project's rules do not allow that.". A 401 still wins over the new line.

## Mutations (one at a time, file restored with git checkout after each)

| # | Change | Test file run | Result |
|---|---|---|---|
| m1 | shared.tsx: drop `|| err.code === "POLICY_DENIED"` | shared.test.ts | caught (1 failed) |
| m1b | same | ImportWizard.test.tsx | caught ("shows a service error in plain words") |
| m2 | shared.tsx: POLICY_DENIED drops the lead even with no message | shared.test.ts | caught (expected the lead + reason) |
| m7 | shared.tsx: POLICY_DENIED tested on `err.message` not `messageOf(err)` | shared.test.ts | SURVIVED (F3) |
| m3 | background.ts: remove the new POLICY_DENIED line | background.errorText.test.ts | caught |
| m4 | background.ts: drop the `e.code === "POLICY_DENIED"` guard | background.errorText.test.ts | SURVIVED (F1) |
| m5 | background.ts: `e.reason?.trim()` to `e.reason !== undefined` | background.errorText.test.ts | SURVIVED (F2) |
| m6 | background.ts: drop the reason check entirely | background.errorText.test.ts | caught ("(undefined)") |

## Words

No string is added or changed. Changes in when existing words show:
- Import screens (and KeyField, routes/import, which share errorText): for POLICY_DENIED with a service message, the lead "The project's rules do not allow this." no longer shows; the service's "This project's rules do not allow that." and its reason in brackets show as before.
- Extension popup: for a refused capture (POLICY_DENIED with a reason), the service's reason now shows after "This project's rules do not allow that." in brackets.
Added comments and test names are not seen by a person.

## Runs (foreground, one file at a time, nice -n 10; logs in scratchpad/r28/r28-small-screens-review-*)

Type check: packages/ui `tsc --noEmit` clean; apps/browser-extension `tsc --noEmit` clean.

| File | Tests | Slowest test |
|---|---|---|
| ui shared.test.ts | 9/9 | 2 ms (a full disk is shown in the service's own words) |
| ui ImportWizard.test.tsx | 64/64 | 925 ms (a stream that closes after connecting does not leave the screen on Starting…) |
| ui ImportWizard.firstReads.test.tsx | 20/20 | 3137 ms (R658: more silences in a row than the step's tries) |
| ui ProjectReviewQueue.test.tsx | 27/27 | 726 ms (lists every pending entry of the project, grouped) |
| ui ReviewQueue.test.tsx | 130/130 | 6203 ms (loads titles six at a time) |
| ui ReviewQueue.firstReads.test.tsx | 19/19 | 973 ms (a read that never settles is given up at the limit) |
| ui ReviewQueue.look.test.tsx | 18/18 | 492 ms (a found PDF's card offers "Look at the file") |
| ui ReviewQueue.lookUp.test.tsx | 31/31 | 2174 ms (keeps "Looking this up again…" with no second press) |
| ui StepReport.test.tsx | 25/25 | 149 ms (says nothing for zero or an older report) |
| ui StepScan.test.tsx | 3/3 | 33 ms (shows the service's sentence as a warning) |
| ui StepSource.shell.test.tsx | 7/7 | 399 ms ('Folder': the picker fills the path) |
| ext background.errorText.test.ts | 3/3 | 1 ms (a refusal with a reason) |

The worktree shows no change after the review (git status --short empty); no probe file was needed.
