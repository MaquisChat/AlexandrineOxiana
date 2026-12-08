# Round 28, FR-825 point 4: the fixer's report

Branch `fr-825-transcript-memory` in `/home/user/AlexandrineOxiana/.claude/worktrees/fr-825`. The round started at 4d157b3
with a clean worktree. HEAD is now cf2ee22. Nothing was pushed.

The rulings are in `task-R28-fix-rulings.md`, Part 1. Every point was ruled as tests only, and that is all this round
changed.

## Commits

- cf2ee22 "Tests for the review of the in-memory transcript (no product change)". It touches two test files only:
  `packages/library/src/fr825-worker-lock.test.ts` and `services/media-worker/tests/test_transcribe_cancel.py`. The
  diff is 74 lines added and 10 removed.

There is no product commit, and no product line changed.

## Per ruled point

Each mutation was made by hand in the product file and the one test file was run. The file was then restored with
`git checkout --`, and `git diff` was empty afterwards. Every mutation was run after cf2ee22 was committed. The logs
are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28full/`.

### F1 (taken, Q1 a)

New test "41. a job not asked for text and answered done with an empty output is done as before (a plain project's
transcription; an encrypted project's capture download)". It is in the describe "FR-825 point 4" of
`fr825-worker-lock.test.ts` and is built from the reviewer's probe cases 1 and 2. A stand-in worker writes nothing and
hands nothing over.

- **Case 1.** A plain project's real `transcriptionJob`, with its finish step replaced by one that keeps `r.files`. The
  test asserts:
  - no `returnText` was sent;
  - `submit` resolves (it is not an error) with `files` equal to `[]`;
  - the finish step got `[]`;
  - the journal record is `done`.
- **Case 2.** An encrypted project's `capture.download`, with a URL input and a finish step that does nothing. The test
  asserts:
  - no `returnText` was sent;
  - `submit` resolves with `files` equal to `[]` and `encrypted` true;
  - the journal record is `done`.

Two mutations were run against it:

- **O5**, the ruled mutation. It removes `inMemory &&` from N4, so the FAILED guard applies to every job. Test 41 fails
  at case 1 with "expected WorkerJobError: the job failed … to not be an instance of Error" (line 2114). Log:
  `FR825P4-fix-mut-O5.log`.
- **O5b**, my own extra mutation, to show that case 2 guards something on its own. N4 is changed to
  `(inMemory || dataKey !== null) &&`, which applies the guard to every job of an encrypted project. Case 1 then
  passes, and case 2 fails with the same error at line 2126. Log: `FR825P4-fix-mut-O5b.log`.

### F2 (b)

New pytest `test_return_text_the_handler_itself_sees_the_cancel_before_returning_text` in `test_transcribe_cancel.py`.

- **The helper change.** The `run_job` helper gains a keyword `cancel_after_return` (default `True`, as before) that is
  passed to `JobManager`. No existing test changes its behaviour.
- **What the test does.** It is P2's pattern: the cancel arrives inside the last segment of the flagging, with the flag
  set, on `JobManager(..., cancel_after_return=False)`.
- **What it asserts:**
  - the manager's flag is `False`;
  - the flagging ran to its end;
  - `status == "cancelled"`;
  - `result is None`;
  - no output folder.
- **Size.** The test is 30 lines, and the helper change is 2 lines. That is under the ruling's bound of about 40, so
  there was no STOP.
- **Mutation M3.** M3 moves the last `ctx.check_cancelled()` in `transcribe.py` below the in-memory return. Under it the
  new test fails with "assert 'done' == 'cancelled'", and the other 10 tests pass, P2 included. Log:
  `FR825P4-fix-mut-M3.log`.

### F3 (a)

Test 28 now records, inside its finish step, the mode of each sealed file in `r.files`. It asserts
`{ "segments.json": "600", "transcript.vtt": "600" }`, and the check is skipped on Windows as the other mode checks in
the file are.

- **Mutation O6.** O6 writes the sealed files with mode 0644. Test 28 fails with
  "expected { 'segments.json': '644', … } to deeply equal { 'segments.json': '600', … }". Log: `FR825P4-fix-mut-O6.log`.
- **Left untested, as ruled.** The zeroing (`plain.fill(0)`) and the lone `delete state.result.texts` still have no
  test.

### F4

I looked for a seam already there at which the walk could be awaited at the lock:

- `lockProject` (`repo/projects.ts:636`) awaits nothing that a test can hook into.
- The lock stop's `abort` listeners and `lockPurges` are synchronous, and the client does not await them.
- `onProgress` is called synchronously and is not awaited (`worker-client.ts:935`).
- Between the lock in `onProgress(1)` and the job's end there is no other test seam (`publishSeams.afterFile` is not
  reached on this path, and `copySeam` only wraps `copyFileAtomic`).

There is no such seam, so I took the ruling's other branch:

- **Removed:** the racy `atLock` look, its variable and its `until` wait.
- **Kept:** the rest of the test (`ProjectLockedError`, `atSeams` equal to `[]`, nothing under `finalBase`, nothing
  plain afterwards, cancelled-locked and kept).
- **Added:** a code comment that says why.

Mutation O1 removes the `endIfCut` between `takeTexts` and the write. The changed test still fails under it with
"expected [ [], [] ] to deeply equal []" (line 1883). Log: `FR825P4-fix-mut-O1.log`.

### Q3 (a)

`repo/lock-mid-read.test.ts` was not run, as ruled. It is the coordinator's, at the join.

## Probes

The rulings named no new probe for this part. The reviewer's probe cases 1 and 2 are now test 41. Under O5 they fail,
as the review's `FR825P4-rev-probe1-O5.log` showed, and they pass on the branch.

## Test results

Each file was run alone, in the foreground, at `nice -n 10`. Nothing timed out and nothing was run twice. The Python
files were run as the builder ran them in this worktree: `.venv/bin/python -m pytest tests/<file> -m "not slow"
--durations=3`, from `services/media-worker`.

| File | Result | Duration | Slowest test | Log |
| --- | --- | --- | --- | --- |
| `services/media-worker/tests/test_transcribe_cancel.py` | 11 passed | 0.30 s | `test_uncancelled_stand_in_writes_its_outputs`, 0.07 s | `FR825P4-fix-py-cancel-1.log` |
| `services/media-worker/tests/test_api.py` | 33 passed | 25.0 s | `test_refuses_when_no_token_arrives_in_time`, 10.06 s | `FR825P4-fix-py-api-1.log` |
| `src/fr825-worker-lock.test.ts` (all the "FR-825 point 4" tests, 28 to 41) | 56 passed | 74.7 s | "25c. (R866 2) a lock while the job is being sent …", 5.2 s | `FR825P4-fix-fr825-1.log` |
| `src/fr834-destroy-ends-jobs.test.ts` (E14) | 28 passed | 30.5 s | "13. a job held in its finish step …", 4.1 s | `FR825P4-fix-fr834-1.log` |
| `src/worker-client.test.ts` | 32 passed | 10.2 s | "a parent killed with SIGKILL leaves no worker …", 2.7 s | `FR825P4-fix-worker-client-1.log` |
| `src/capture/link-capture.test.ts` (E15) | 72 passed | 16.4 s | "C1: signed, expiring and tracking URLs …", 0.76 s | `FR825P4-fix-link-capture-1.log` |
| `src/capture/testing.test.ts` | 6 passed | 1.1 s | "without ffmpeg a download in better quality is refused …", 0.46 s | `FR825P4-fix-testing-1.log` |
| `pnpm --filter @ao/library typecheck` | exit 0 | | | `FR825P4-fix-typecheck.log` |

`src/fr825-worker-lock.test.ts` was run once before the commit, with the same content as cf2ee22. Every mutation run
came after the commit.

## Not done or STOPPED

- Nothing was STOPPED.
- F4 took the ruling's second branch: the `atLock` assertion was dropped, because no awaitable seam exists.
- As ruled, `plain.fill(0)` and `delete state.result.texts` stay untested.

## Uncertain

- **F4.** A synchronous walk inside `onProgress(1)`, right after `lockProject`, would show the state at the instant of
  the lock without any seam. I did not build it, for two reasons. The ruling asks for an awaited seam or the drop. And
  I found no single product mutation that such an assertion would catch: the lock's own `holdPlace` removes the work
  folder synchronously before the walk, and with the flag sent nothing plain is written at all. The coordinator may
  want to look at this.
- **Test 41, case 1, uses a stand-in finish step.** The real transcription finish step is not called with an empty
  file list, because N4's scope is what is under test, not the transcript store.

## Worktree state

- `git -C /home/user/AlexandrineOxiana/.claude/worktrees/fr-825 status --short` is empty, and HEAD is cf2ee22.
- In the scratch folder I created the `FR825P4-fix-*.log` files, which stay, and two helper diff files
  (`FR825P4-fix-pydiff.txt`, `FR825P4-fix-fr825diff.txt`), which I removed by their exact names.
