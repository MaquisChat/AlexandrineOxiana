# Round 28, branch `r28-small-engine` (worktree fr-833): fix report on the coordinator's rulings

Head: f3e560b, one commit on 04372e8 that holds all the test-only points. Nothing was pushed. No product line was changed, and no sentence a person sees was added or changed. All the logs are under `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28/`, with names that begin `r28-small-engine-fix-`.

Each mutation below was made in the product file and the test was run against it. It failed by an assertion. The mutation was then undone with `git checkout -- <file>`, and `git status --short` showed only the test files.

## The ruled points (all tests only)

**F1 (taken): the service hands its index to the rerun.**
- Test: `apps/library-service/src/transcription-jobs.test.ts`, describe "FR-838 (3), through the service: ...", test "a transcription left pending, its recording destroyed: the service's rerun leaves the index's jobs row cancelled, not queued".
- What it does:
  1. A run is started and the service is closed, so the record stays pending.
  2. The service is opened without the media helper. The recording is destroyed through `POST /projects/:id/retention/destroy`. The row still reads pending: "queued" or "running". It reads "running", because the claim was recorded before the close.
  3. The service is opened with the media helper. Its own rerun (`resumeWorkerJobs` calls `transcriptions.rerun`) ends the record. The test asserts that the index's `jobs` row reads "cancelled" and that nothing more was sent to the worker.
- Seen failing under M12 (`s.index` removed from the `transcriptionRerun` call in `apps/library-service/src/transcriptions.ts`): "expected 'running' to be 'cancelled'". Log: `r28-small-engine-fix-5-f1-m12.log`.

**F2 (taken): no asset found for the path, so the record behaves as today.** Both tests are in `packages/library/src/fr838-destroyed-input-rerun.test.ts`, describe "FR-838 (1): a pending record whose input is missing but not destroyed is settled as before". Each one asserts that the record fails once with INPUT_NOT_FOUND and that a second resume does nothing.
- "a record naming only a path that matches no asset, whose file is gone: fails once as a missing input".
  - Seen failing under M8 (in `inputDestroyed`, "no asset found" made to return `true`): "expected [] to deeply equal [ 'INPUT_NOT_FOUND' ]". Log: `r28-small-engine-fix-7-m8.log`.
- "a record naming only a path, whose file was removed outside the app while its asset is live: fails once as a missing input".
  - This case does not reach the "no asset found" line, because the asset is found. M8 therefore cannot catch it, and it passed under M8.
  - It was seen failing under another mutation, `if (asset) return true` (the status check dropped): the same assertion message. Log: `r28-small-engine-fix-11-status.log`.

**F3 (taken): the `extras.input === undefined` guard.**
- Test: same file and describe, "a transcription naming no recording, whose stored path is a destroyed copy, is rerun on the source's other recording and not cancelled".
- The source has two copied recordings. The pending job is built with `transcriptionJob` and has its `entity` removed. The first recording is destroyed. The rerun sends the second recording to the worker, and the record ends "done".
- Seen failing under M6 (the guard removed): "expected [] to deeply equal [ Array(1) ]", because nothing was sent and the record was cancelled. Log: `r28-small-engine-fix-10-m6.log`.

**F4, M9 (taken): a failed read settles the record as before.**
- Test: same file and describe, "a record naming only a path whose file is gone, when reading the sources fails: settled as before (fails once as a missing input)".
- `getSource` is a spy that throws once. The test asserts that the spy was called.
- Seen failing under M9 (`catch` made to return `true`): "expected [] to deeply equal [ 'INPUT_NOT_FOUND' ]". Log: `r28-small-engine-fix-8-m9.log`.

**F4, M4 (taken: the kit's helpers can make it).**
- Test: same file and describe, "a record naming only a path whose file is gone, at which a LINKED asset (destroyed) lies: not taken for a destroyed copy, fails once as a missing input".
- A file inside the library root is linked with `addSource` (handling "link"), and a path-only record names it. The file is then removed, and the asset is read as destroyed through the file's existing `readAsDestroyed` spy.
- Seen failing under M4 (`!a.linked &&` removed): "expected [] to deeply equal [ 'INPUT_NOT_FOUND' ]". Log: `r28-small-engine-fix-9-m4.log`.
- This test also fails under M8. The linked asset is skipped, so no asset is found.

**F5 (taken): an index open during a rebuild.**
- Test: `apps/library-service/src/fr835-sources-during-swap.test.ts`, "a rebuild running with the index handle open: the items are listed, with the rebuilding status".
- Seen failing under M18 (`!s.index.isOpen` removed from the route's new guard in `apps/library-service/src/routes/sources.ts`): "expected +0 to be 1". Log: `r28-small-engine-fix-1-f5-m18.log`. It passed after the undo (`r28-small-engine-fix-2-f5-pass.log`).

**F6:** this was a note, and it was accepted, so there was nothing to do. I did not run `repo/lock-mid-read.test.ts`, as ruled.

## Stopped
None. No test showed the product code to be wrong.

## Type checks
- `npx tsc --noEmit -p packages/library`: exit 0 (`r28-small-engine-fix-tsc-1.log`).
- `npx tsc --noEmit -p apps/library-service`: exit 0 (`r28-small-engine-fix-tsc-2.log`).

## Test results (final runs, one file at a time, nice -n 10, unmended code)
No product file was changed, so no other importer had to be run. No run timed out.

| File | Result | Duration | Slowest test |
|---|---|---|---|
| packages/library `src/fr838-destroyed-input-rerun.test.ts` (log 12) | 9 passed | 3.12 s (tests 997 ms) | "a record whose input still exists (by path, or linked) runs as before", 160 ms |
| apps/library-service `src/fr835-sources-during-swap.test.ts` (log 13) | 4 passed | 4.37 s (tests 498 ms) | "the index handle closed while a rebuild runs: ...", 199 ms |
| apps/library-service `src/transcription-jobs.test.ts` (log 14) | 41 passed | 43.89 s (tests 39.98 s) | N-5 "a close in the middle of a rerun of many jobs: ...", 3688 ms (the new FR-838 test took 876 ms) |

## Worktree state
`git status --short` in the worktree is empty after the commit. Nothing was pushed or stashed.
