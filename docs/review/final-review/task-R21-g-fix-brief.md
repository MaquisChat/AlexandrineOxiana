# Round 21, batch G — fix round (Ruling R767)

You are a FRESH implementer taking over batch G after its review. The branch `r21-g-find-screens` (worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-6`, head e10a394) already holds the batch as built: FR-617, FR-734's page part, FR-709, FR-717's remainder. You mend what the review found; you rebuild nothing.

## Read first, in this order
1. The common brief: `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/r21-common.md` (it binds you: tests first and seen failing, single test files at `nice -n 10`, the trailers, nothing under `docs/`, the rule on refused commands). House rules for Find and acquire: `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/impl-common-acquire.md`.
2. The batch's brief: `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R21-g-brief.md`.
3. The first implementer's report: `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R21-g-report.md`.
4. **The review, in full:** `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R21-g-review.md` (one Important, six Minors, and a table of every place a cancel is sent).
5. The diff so far: `git diff 7a7125e..e10a394` in your worktree.

## The coordinator's rulings on the review
**Important 1 (FR-734) — mend in the page, exactly as the reviewer specifies.** In `packages/ui/src/screens/FindAcquire.tsx`: each press of a start gets a sequence number per key AT THE MOMENT OF THE PRESS, and the presses still pending are recorded. When an older press reaches the point where it would send its cancel, it waits until every newer press of the same key has its start answer; if a newer start was answered, it sends nothing; if every newer start was refused, it sends the cancel (this keeps R510 I1, the "busy" case); the map of current starts is set only from a press that is newer than the one stored (a late answer of an older press never overwrites a newer one). The researcher's own "Cancel" and the window-closed path stay as they are. Tests, each seen failing first: (1) the reviewer's probe as a test — the first open held, the screen left and opened again, Cancel, start again, the second start's answer held, the first open released, then the second answer: exactly ONE cancel in all and the entry ends "waiting-sign-in"; (2) the second variant — the first press's own start answer arrives late, after the second start was answered: the map is not overwritten, the first press's cancel is not sent, and if the second open then does not open its own cancel IS sent; (3) every newer start refused: the older press's cancel is sent (R510 I1). No real timer; every held promise released when the test ends. What still remains after this (a cancel sent BEFORE the new press but handled by the service after the new start) is listed by the coordinator; do not touch the service.

**Minor 1 — mend the test** `FindAcquire.test.tsx` "Try again on a record waiting for a place among the waiting files sends one retry": the retry handler also updates the served queue to the "looking-for-copy" view, so that later reads agree and the state the test waits for lasts. Run that test file three times in a row.
**Minor 2 — move** the `currentStarts` doc block so that `sentenceOf`'s own comment sits over `sentenceOf` again.
**Minor 3 — mend:** write the condition at `packages/library/src/find/runner.ts` about :1801 as the plain `!providerAllowed(ctx, "openalex")` if it is truly the same (prove it by the existing tests and say so), and add the missing test for the added-work branch with both forbidden.
**Minor 4, first part — mend:** where Elicit is the only source on and allowed and there is no key, the rules check comes BEFORE "needs a key" (about :1786), so that a researcher is not sent to save a key and then told the rules forbid the step. A test with both (no key, rules forbid): the reason names the rules; with only the key missing: unchanged. **Second part — NOT yours:** a row refused by the rules is not woken when the rules are mended (listed by the coordinator).
**Minor 5 — NOT yours** (the list's entry is corrected by the coordinator).
**Minor 6 — mend:** `packages/ui/src/components/RecheckProject.tsx`: `apply()` sets `jobsRef` in its finished branch, so that a finish with its tallies is never replaced by "The project recheck is no longer running." A test with the finish event and the reconnect's answer handled before a render.

## Not yours
The service's routes, the shell, `SourceWaitNotice`, the App-level event stream, anything the review does not name.

## Runs and report
Run alone: `FindAcquire.test.tsx` (three times), the runner's test files, the recheck's test files, `pnpm --filter @ao/ui typecheck`, `pnpm --filter @ao/library typecheck`. One commit per finding mended. Append a section "Fix round (R767)" to `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R21-g-report.md`: per finding what changed with file:line, each test and that it failed first, existing tests changed and why, the runs.
Final message to the coordinator, at most 150 words, exactly one: status, head commit, tests added, anything refused or left, the runs in one line.
