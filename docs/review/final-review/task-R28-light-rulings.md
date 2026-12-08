# Round 28, the four lighter branches: the coordinator's rulings on the reviews (8 December 2026)

Each branch was built with tests first and then reviewed once by a fresh reviewer who broke the mend on
purpose (workflow `round-28-light`, run `wf_9023451d-1a6`). The reviews are `task-R28-<branch>-review.md`
beside this paper; the builders' reports are `task-R28-<branch>-report.md`. I read each review, and the whole
product change of `r28-jobs-line`.

Rules for every fixer: work only in the branch's worktree; a test is written first and seen to fail (for a
test that pins code which is already right: seen to fail under the named mutation, then the mutation undone);
no sentence a person sees is added or changed; nothing beyond what is ruled here; one commit per ruled point
or one for all, with the two trailer lines; the worktree clean at the end; nothing pushed.

## 1. `r28-jobs-line` (worktree `.claude/worktrees/fr-832`, head dff5db7) — review verdict NOT READY

| Finding | Ruling |
|---|---|
| 1 (important): the reported case, a line made by an EVENT and then "Lock project", has no test; the mutation U5 (`touched` = any event ever) survives | **Taken, test only.** A test in which a `job.progress` event makes the line, the project is locked, `/jobs` answers no transcription, and the line goes. It must fail under U5. |
| 2 (important): an earlier read that answers late brings a locked project's line back, and nothing removes it | **Taken, product change.** Each read takes a number (`const n = ++readSeq.current`); an answer whose number is no longer the newest is dropped (neither seeds nor prunes). With the reviewer's probe P2 as a test: the open read is held, the lock's read answers `[]`, the held read then answers with the run: no line. A failed read drops nothing and changes nothing. |
| 3 (small): the service's own "unlocked" check in `running()` has no test | **Taken, test only**: one unit test on `Transcriptions.running` (or through the route with a stand-in) where `unlocked()` is false, and one where the job belongs to another library object (finding 4): neither is listed. If `running` cannot be reached from a test without new product code, say so and leave both as second guards. |
| 4 (small): the library check survives removal | With finding 3. |
| 5 (small): "only transcription lines are pruned" survives removal | **Taken, test only.** A line of ANOTHER kind made by an event (a `job.progress` with done and total and another `kind`), then a read that answers `[]`: the other line stays. This is the round's hard bound (transcriptions only). |
| 6 (small): `listed.has(j.key)` in `kept` is redundant in what a person sees | **Not taken.** It keeps the line's place in the list; no test is asked for it. |
| 7 (small): the type guard in `api.runningTranscriptions` has no test | **Taken, test only.** `/jobs` answers without `transcriptions`, and with a malformed one (a string; an entry without `jobId`): no line is added, none is removed, nothing throws. |
| 8: the read rides on GET /jobs, which also reads every unlocked project's failure lists | **Accepted and named**: a failure there falls back to the events, as before this branch. |
| 9: a failed read is swallowed | Intended. |

## 2. `r28-transcript-start` (worktree `.claude/worktrees/fr-834`, head e8a68d6) — review verdict NOT READY

| Finding | Ruling |
|---|---|
| F1 (important): the guard `refusedModel !== undefined` (every OTHER refusal line stays) has no test; mutation M8 survives | **Taken, test only.** Tools with tiny and medium installed; the start is refused 403 POLICY_DENIED; the line shows; the list moves to tiny; the line is still there. It must fail under M8. |
| F2 (small): an answer without a tools list must still settle the read; mutation M5 survives | **Taken, test only.** The catalogue answers `{}`: the button is enabled and the list shows “medium”. |
| F3 (small, scope): the line of a run that ENDED with "not installed" stays beside another model | **Not in scope.** That line is the record of the last run and shows when the screen opens; FR-862 is about the refused press. Noted on FR-862. |
| F4 (small): after the clear, an older failed run's line shows again | **Accepted.** The screen returns to what it showed before the press; existing words. Noted on FR-862. |
| F5 (nit, but a regression): the tools read has no time limit, so a read that never ends leaves “Re-transcribe” off for good with no words, where before it worked | **Taken, product change.** The wait is bounded by the screen's EXISTING first-read bound (the `firstReadMs` the screen's other first reads use; find it, use the same value and the same test seam). When the bound passes with no answer, the read counts as "not known": the button is enabled and Ruling R908's start rule holds (“medium”). An answer that comes later still moves the list and marks the models, as today. No words. Tests: (i) the read never answers: off before the bound, on after it, the list shows “medium”; (ii) the answer comes after the bound: the list moves to the installed model. If the screen has no such bound to reuse, STOP and report; do not invent a number. |
| F6 (nit): two equivalent mutants; one commit instead of two | Accepted. |

## 3. `r28-small-screens` (worktree `.claude/worktrees/fr-837`, head ae18deb) — review verdict READY with small findings

| Finding | Ruling |
|---|---|
| F1 (small): the extension's `e.code === "POLICY_DENIED"` guard has no test; mutation m4 survives | **Taken, test only.** An `ApiError("UNAVAILABLE", "<the existing sentence>", 503, "extension-pairings")` reads the message alone. |
| F2 (small): the `.trim()` of the reason has no test; m5 survives | **Taken, test only.** A reason of two spaces: no bracket. |
| F3 (small): a POLICY_DENIED whose message is blank; m7 survives | **Taken, test only.** A message of two spaces and a reason: the lead and the reason. |
| F4: the popup names a refusal's reason in two forms (capture: the service's sentence and the reason in brackets; link list: after a colon) | **The bracket form is confirmed.** It is the form the desktop app's screens use, and both are made of existing words. The next rehearsal re-reads card T5's "known small fault". |
| F5: three commits, not adjacent; the report omits the slowest tests | Accepted (the review gives them). |

## 4. `r28-small-engine` (worktree `.claude/worktrees/fr-833`, head 04372e8) — review verdict NOT READY

All rulings here are tests only; no product line changes. If a test shows the product code to be wrong, STOP
and report: do not mend it.

| Finding | Ruling |
|---|---|
| F1 (important): the service's hand-over of the index to the rerun (`apps/library-service/src/transcriptions.ts`, `rerun` passes `s.index`) has no test; mutation M12 survives | **Taken.** One service-level test (in `apps/library-service/src/transcription-jobs.test.ts` or a file beside it): a transcription is left pending, its recording is destroyed, the service's own resume or rerun path runs, and the index's `jobs` row reads cancelled, not queued. It must fail under M12. |
| F2 (small): "no asset found for the path: as today" is not asserted; M8 survives | **Taken.** A path-only pending record whose file was removed outside the app while its asset is live, and one whose path matches no asset: each still fails once with INPUT_NOT_FOUND. Must fail under M8. |
| F3 (small): the `extras.input === undefined` guard; M6 survives | **Taken.** The fallback case: a transcription record that names no recording, whose stored path is a destroyed copy, is rerun on the source's other recording and is NOT cancelled. Must fail under M6. |
| F4 (small): M9 (`catch` returns true) and M4 (`!a.linked &&`) survive | **M9 taken**: a read that throws (a spy, as the builder's own test uses) leaves the record handled as before. **M4**: one test if the kit's existing helpers can make a linked asset at that path; if not, accepted and named in the fix report. |
| F5 (small): FR-835's "index open during a rebuild" is pinned only by older tests; M18 passes the new file | **Taken.** In the fr835 file: the status is rebuilding with the handle OPEN: the items are listed. Must fail under M18. |
| F6 (note) | Read. The existing "being rebuilt" sentence shows for the moment of the swap; accepted. |
| `repo/lock-mid-read.test.ts`: two failures from the missing citation styles in the worktree; the file ran close to and once over ten minutes under load | Not this branch's. The fixer does NOT run that file; the whole verification on the join runs it. |
