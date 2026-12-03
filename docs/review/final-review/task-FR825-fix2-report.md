# FR-825 second fix round report (Ruling R866)

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-825`, branch `fr-825-lock-ends-jobs`, from eaa590c. **Head 28bd381.** Not pushed. Nothing under `docs/` edited. No new dependency, lockfile unchanged, no new sentence a person reads. `git status --short` is empty.

Status: DONE_WITH_CONCERNS (one pre-existing failing test, below; one adjacent order under NEEDS A RULING).

Commits (each with the two trailers):
- 6117c3f `fix(library): a lock during the send still cancels the job once after a close; tests the second look asked for (FR-825)`: rulings 1, 2, 3 (engine code and tests).
- ef8bfda: test 25d (close() does not wait for a late tail); 25c closes between two status requests.
- 9ed643c: Bulk Import test 5f (ruling 4).
- 28bd381: worker pytest (ruling 5).

## Per ruling

### 1. (I-1) The place stays held when the worker is gone or never confirms
- No product change.
- **Test 24** (`fr825-worker-lock.test.ts:1246`, existing, additions only): the work folder's name is taken before the lock. After the existing asserts it now runs `client.tailsEnded()` and then asserts:
  - the place is `held`;
  - the stand-in's late `writeTranscript` rejects;
  - nothing is plain;
  - there is still one cancel.
- **New test 24b** (`:1310`): the lock lands inside the stand-in's POST handler, and after the bound the stand-in destroys the socket of the POST (new stand-in option `dropPost`). After the tails end:
  - there is no cancel and no status request;
  - the place is `held`;
  - the late write fails;
  - nothing is plain and `heldKeys` is 0;
  - nothing is unhandled or logged.
- **Mutations:**
  - S5 (the tail frees the place when it gives up on the GETs): 1 failed (24).
  - S6 (frees it when the late send fails): 2 failed (24b, 25b).

### 2. (M-1) A lock while the job is being sent, then a close within the bound: still the one cancel
- **Built** in `packages/library/src/worker-client.ts`:
  - `tail()` (`:885-891`): `const closed = ending.aborted`. If the cancel has not been sent yet, it is sent by the id the send answered with, using `AbortSignal.timeout(LOCK_CANCEL_BOUND_MS)` alone when the client is closed (otherwise as before). Then `if (closed) return`, so the polling is skipped and the place stays held. The tail still holds only the folder's path, the id, the `LockCut` flags and the project id: no key.
  - A tail that begins after the close goes into a new private set `lateTails` (`:347`, chosen at `:912`). `close()` does not wait for it. The test seam `tailsEnded()` (`:373`) waits for both sets.
  - Its doc comment says so (`:864`).
  - It never rejects (`.catch`) and logs nothing.
  - If the send fails, the existing `catch { return; }` applies: no id, no cancel, the place stays held.
- **Test 25 (probe P1)** (`:1340`): lock inside the POST handler, the answer after 3 s, `client.close()` 100 ms after the lock.
  - `close()` had returned before the send answered.
  - Requests: exactly `["POST /jobs/h1/cancel"]` and no GET.
  - The place is `held`, the late write fails, nothing is plain, `heldKeys` is 0.
  - `unhandledRejection` and `uncaughtException` saw nothing, and console log/info/warn/error/debug were not called.
  - **Seen failing before the change:** it timed out waiting for a cancel (0 cancels).
- **Test 25b** (`:1380`): the same order, but the send fails (`dropPost` after 3 s). No cancel request of any path, no GET, the place `held`, quiet.
- **Test 25c** (`:1415`): the tail has sent its cancel and is between two status requests when the client is closed. Still exactly one cancel; the place `held`.
- **Test 25d** (`:1440`): `close()` is still waiting for another job's write (a plain project's finish step) when A's bound ends. The late tail begins, then the write is let go. `close()` resolves before A's late cancel is sent. Then one cancel, and the place is `held`.
- **Own mutations** (each alone, restored with `git checkout --`; runs were the tail-related tests 12, 13, 14, 14b, 14c, 23, 24, 24b, 25, 25b, 25c, 26, plus 25d for N6):

| # | Mutation | Result |
|---|---|---|
| N1 | the cancel sent although the send failed (`catch` falls through with a made-up id) | killed: 24b, 25b |
| N2 | the polling not skipped after close (the late tail polls on with its own time-outs) | killed: 25 |
| N3 | the place freed after that cancel | killed: 25 |
| N4 | the cancel sent twice when close() comes after the tail started (a cancel on close in the loop) | killed: 14c, 25c |
| N5 | the late cancel still tied to `ending` (the old behaviour) | killed: 25 |
| N6 | the late tail put in `tails` (close() would wait for it) | killed: 25d (survived the other tests, see 25d) |
| N7 | no cancel when closed (`!cut.cancelSent && !closed`) | killed: 25 |

- The first version of N2 left the GET tied to the aborted `ending`, so it never reached the stand-in and the mutation survived. I corrected the mutation, and it was then killed.
- 25c first let N4 survive because its close could land during a GET. I added `pause(LOCK_TAIL_POLL_MS / 2)` before the close (in my own new test), and it then killed N4.

### 3. (M-2) A plain project's job is as before
- **Test 26 (probe P2)** (`:1486`): a project that is not encrypted, and a stand-in in "never" mode. The caller aborts.
  - 3.5 s after the cancel: not settled, with no poll since the cancel (it still waits on its cancel), `heldTemp` without the name, `tails` empty, and the place a real `folder`.
  - When the worker goes (the new `close` on the stand-in), it settles with `WorkerUnavailableError`, no held name, no work folder left.
- **Mutation S8** (`lockBound` bounds a plain cancel too): 1 failed (26).
- An assertion of "unsettled" alone does not kill S8: the poll then hangs on the "never" stand-in. That is why the test also pins "no poll since the cancel".

### 4. (M-3) Bulk Import: releasing a held name leaves a resumed run's folder
- **Test 5f** (`fr825-bulk-lock.test.ts:279`):
  1. The first unpacking of `b.zip` is held at its room check, and the lock lands. The run ends `failed` and the place is `held`.
  2. Unlock, then `resumeBatch` in the same `batch-<id>`. The run is held at its store, with a `zip-<n>/notes.pdf` in a real folder.
  3. The old unpacking is let go. Its release fires, and `heldTemp` drops the name.
  4. The folder and the resumed run's files are unchanged.
  5. The resumed run ends `finished` with 0 failed, and no `batch-*` is left.
- The resume reads a copy of the source folder (`src2`). The first folder still has the given-up read outstanding, and `scanRead` refuses a folder in that state (`scan-read.ts:21`, R729 N1). With the same folder the resumed run never reached its store; my first version timed out at 120 s.
- **Mutation S16** (`releasePlace` ignores `activeTemp`): 1 failed (5f, `'none'` where `'folder'` was expected).

### 5. (M-4) The worker's check before it writes
- **Test** `test_cancel_in_the_last_flagging_call_stops_before_anything_is_written` (`services/media-worker/tests/test_transcribe_cancel.py:148`):
  - A spy wraps the real `flag_segments` and its check. In the last segment the real check passes, and then the cancel is asked.
  - The test asserts that the flagging ran to its end, the job is `cancelled`, and no output folder exists (so no output file).
- No worker code was changed.
- **Mutation S17** (the check before `out.mkdir` removed): 1 failed (this test).

### 6. Not built (as ruled)
M-5, one re-offer per project, and S18.

## Changed lines of tests that existed at eaa590c
- `fr825-worker-lock.test.ts`, two lines replaced, both widened only:
  - the import line gained `WorkerUnavailableError`, and a new `heldTemp` import line was added;
  - `heldWorker`'s `opts` type `{ dropPolls?: boolean }` became `{ dropPolls?: boolean; dropPost?: boolean }`.
- The stand-in gained a `requests` log, the `dropPost` branch (off by default), and returns `close`. Existing modes are unchanged.
- Test 24 gained `const [dir] = await workDirs();` before the lock and the asserts after `tailsEnded()`. Nothing in it was removed.
- No other existing test line changed. The bulk and Python test files only gained new tests.

## NEEDS A RULING
1. **A close AFTER the tail began, while the send is still pending.**
   - The order: a lock while the job is being sent, the bound passes (the tail begins and waits for the send), then the client is closed before the worker answers.
   - `close()` aborts `ending`, and the tail's `onEnd` aborts the POST (`worker-client.ts` tail, `postStop.abort()`). The send then fails, no id arrives, and no cancel is sent.
   - If the worker had already taken the job, it runs to its end. It can write nothing, because the place stays held.
   - R866 2 names only the order where the close comes before the tail starts. I left this one unchanged.
   - **Options:** (a) accept it, as now; (b) on close, do not abort a pending send, and move that tail to `lateTails` so that `close()` does not wait, then send the one bounded cancel when an id arrives.
   - **Recommendation:** (b), for the same reason as M-1. It is a small change.
2. **A pre-existing failing test (not caused by this round): `job-journal.test.ts` "R142 fix round 2 › unlock, lock, unlock in quick succession".**
   - It fails at head: `expected [ 1 ] to deeply equal [ +0, 1 ]`.
   - It fails the same way with eaa590c's `worker-client.ts` put back (checked, then restored with `git checkout --`).
   - It failed four times in a row today. The second look saw 28/28.
   - **Cause** (a temporary probe log, then restored):
     - The job the lock cut is confirmed within the bound, so R857's re-offer (`reofferIfFree` → the default `resumePending`) runs it again.
     - That re-offer is not awaited by the test, and the stand-in records a job only after its 80 ms `onSubmit`.
     - So the test's assertion can come before job 0's rerun is recorded. With a little extra time before the assertion, it passed.
   - It is a timing race between the test and R857's re-offer, made visible under this machine's load (load average about 2.5–3).
   - **Options:** have the test wait for the re-offer (for example, until `w.jobs` holds the rerun, or spy on `resumePending` and await its result); or accept it as flaky.
   - **Recommendation:** fix the test (test only). Not done here: outside R866.

## Runs (foreground, `nice -n 10`, one at a time)
- **Three times each:**
  - `@ao/library src/fr825-worker-lock.test.ts`: 39 passed (39), ×3 (about 62 s each). Steady.
  - `src/import/bulk/fr825-bulk-lock.test.ts`: 6 passed (6), ×3.
  - `@ao/library-service src/fr825-service-lock.test.ts`: 8 passed (8), ×3.
- **Earlier, under load:** one full engine run before the commit had test 5 time out waiting for three jobs to start. Test 5 passed alone right after, and in all three later full runs.
- **Once each:**
  - `src/worker-client.test.ts`: 30 passed, 2 skipped (32).
  - `src/job-journal.test.ts`: 27 passed, 1 failed (28). The failure is NEEDS A RULING 2, and it is the same at base.
  - `src/import/bulk/bulk.test.ts`: 134 passed (134).
  - `@ao/library-service src/transcription-jobs.test.ts`: 40 passed (40).
  - Media worker, `pytest tests -q`: 430 passed, 6 skipped. It ran from the worktree's `services/media-worker` with the main checkout's interpreter `/home/user/AlexandrineOxiana/services/media-worker/.venv/bin/python`. It imports the worktree's code: S17 failed the new test.
- **Typecheck:** `@ao/library` and `@ao/library-service` are both clean.

## Housekeeping
- The mutation helper is in my own folder `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/fr825-fix2/mut.py`.
- Every mutation and the base check were restored with `git checkout --`, and so was the temporary probe edit of `job-journal.test.ts`.
- pytest makes folders under `/tmp/pytest-of-root/`. I left them, because they are shared.
