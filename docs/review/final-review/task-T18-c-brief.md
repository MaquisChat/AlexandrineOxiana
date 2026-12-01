# Round 18, batch C — find out why a watched-folders test hangs under load (FR-776)

This is a DIAGNOSIS first and a mend second. Do not mend anything you have not explained.

## What happened
The test "FR-741 (2): an act asked for while the watch runs, and refused because the watch stopped before it ran, says that and asks for another try; nothing is changed" in `apps/library-service/src/watched-folders-routes.test.ts` (≈ line 971) has twice run into its time limit in a full test run on a loaded machine, each time taking the next test with it; alone it passes in about 5 seconds.
- First time: `/home/user/AlexandrineOxiana/docs/review/final-review/task-KG3a-fix-report.md` (grep "FR-741 (2)"): 150 s limit, load average 3.7.
- Second time (Ruling R699 in `/home/user/AlexandrineOxiana/docs/handoff/LEDGER.md`): the test timed out at 90 s; then its `afterEach` (≈ line 168, `await svc?.close()`) timed out at 60 s — the service's own close did not return; then the next test failed on `svc` being undefined. The output of that run: `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/verify-N18-root-test.out` (grep "watched-folders-routes" and "FR-741").

The test holds back the register's writes (`repo.recordWatchedFiles` waits on a promise the test releases in `onTestFinished`), notes a change in the watched folder, asks for two acts, and stops the watch after the second act's look has been answered and its job queued. The engine is `packages/library/src/import/watch.ts` (`WatchStoppedError`, the watch's job queue, its stop); the route is `apps/library-service/src/routes/` (watched folders).

## The question
Is it only the test (its ordering assumes something a slow machine does not give: for example the counted looks, a wait that can be passed before it is armed, the held promise never released on a path), or can the PRODUCT hang: can stopping a watch (and so closing the service, locking the project, quitting the app) wait for ever while an act's job waits on a register write, or while a job is queued behind one? A close that does not return within 60 s is not explained by slowness alone.

## How to work
1. Read the test, the route and `watch.ts` until you can say, step by step, which promise each party waits on at the moment of the hang. Write the candidate interleavings down.
2. Make the hang happen ON PURPOSE: a test (or a temporary probe) that forces the interleaving with held promises — not by loading the machine and running the file again and again. If you need to slow one step to open the window, inject the delay at that one step. Running the file a few times alone to learn its normal timing is fine; a loop of blind re-runs is not a method.
3. Say which it is, with the evidence: the test, the product, or both.
4. Mend:
   - **The test:** make its ordering deterministic (wait for the true state, not for a count that can be overtaken); the test keeps asserting everything it asserts today.
   - **The product:** a stop of a watch always returns: an act's job that waits on a write the stop can never see finish is refused with the existing `WatchStoppedError` path (its existing sentence, "Watching of this folder stopped before this could be done, so nothing was changed. Try again."), nothing half-written, the register true. First a test that hangs (bounded by a short limit of its own) on today's code, then the mend. Every library mutation stays governed, audited and crash-safe.
   - If the product mend would change what a person sees or what is stored beyond the stop path, stop and put it under NEEDS A RULING with your recommendation.
5. Also say whether the `afterEach` close can hang for a reason of its own (a held promise the test releases only later), and whether any OTHER test in this file or in `packages/library/src/import/watch*.test.ts` has the same shape.

## Proof
Your new test fails (hangs to its own limit) before the mend and passes after; the whole file `watched-folders-routes.test.ts` passes alone three times in a row; `packages/library`'s watch test files pass. Report the timings.

## Not yours
Anything outside watched folders. No change to sentences. No change to the test's time limits as a "mend" (raising a limit explains nothing).
