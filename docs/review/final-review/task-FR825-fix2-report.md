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

## Follow-up (Ruling R869)

**Head 7bbfe9f.** Not pushed. `git status --short` is empty.

Commits:
- e041713 `fix(library): a close never cuts a lock-cut job's pending send or its one cancel (FR-825)`.
- 7bbfe9f: the test-only fix (R869 2).

### 1. A close never cuts the pending send or the one cancel
**Built** in `packages/library/src/worker-client.ts`:
- **The tail** (`:866-918`):
  - It no longer aborts a pending send at a close. The `onEnd`/`postStop.abort()` listener is gone.
  - Its one cancel always carries `AbortSignal.timeout(LOCK_CANCEL_BOUND_MS)` alone (`:885`), in every order. A close never cuts it.
  - After the cancel, `if (ending.aborted) return;` (`:888`): if the client was closed, nothing more is asked and the place stays held.
  - The polling is unchanged, and a close still ends it at once (`:893-895`).
- **The POST's `postStop` controller** (in `runClaimed`) is removed. Only the tail ever aborted it, so the send now carries no signal.
  - A worker that never answers a send leaves that fetch pending. `close()` does not wait for it.
- **How the tail is moved:**
  - A tail starts in `lateTails` (`:912`), which `close()` never waits for.
  - It moves to `tails` (`:889-890`) only once its send has answered and its cancel is done, and only if the client is not closed. That is the start of its polling, which `close()` ends at once and waits for.
  - So a tail is "late" for the whole time it waits for its send or its cancel. This covers both a close before the tail starts (R866) and a close after it (R869).
  - `await null` (`:871`) makes sure the promise handle is set before the move.
  - `finally` removes the tail from both sets.
  - The comments on `lateTails` (`:343-347`) and on `tail()` say so.
- No key, no logging, and no unhandled rejection (`.catch`).

**Tests** (`fr825-worker-lock.test.ts`):
- The stand-in gained a `cancelAnswerMs` option (a slow cancel answer). It records `cancelOutcomes` (`"answered"`, or `"cut"` when the client closed the request before the answer).
- A helper `sendHeldOpen` holds the send open until the test answers it.
- **27** (`:1518`): the lock lands while the job is being sent; the bound passes and the tail begins; then `client.close()`; the send is answered 1 s later.
  - `close()` had returned before the send was answered (`worker.jobs` was empty).
  - Exactly `["POST /jobs/h1/cancel"]`, no GET, the place `held`, the late write fails, nothing plain, `heldKeys` 0.
  - Nothing unhandled and nothing logged.
  - **Failed first:** it timed out waiting for the cancel.
- **27b** (`:1543`): the same order, but the send fails after the close. No cancel, no GET, the place `held`, and quiet.
  - It **passed before the change** as well. The old close also ended in "no cancel", by aborting the send.
  - It pins the new path, where the send is not aborted and fails on its own. Mutation P3 fails it.
- **27c** (`:1566`): the send is answered after the bound. The tail's cancel is answered 1 s late by the stand-in (the only request in flight), and `client.close()` lands 100 ms into it.
  - `close()` returned while the cancel was still unanswered.
  - The stand-in saw the cancel complete (`["answered"]`).
  - There was one cancel, no GET, and the place stays `held`.
  - **Failed first:** `["cut"]`.

**Mutations** (each alone, restored with `git checkout --`; run on tests 12, 13, 14, 14b, 14c, 23, 24, 24b, 25, 25b, 25c, 25d, 26, 27, 27b, 27c):

| # | Mutation | Result |
|---|---|---|
| P1 | the pending send given up at close as before (the tail stops waiting for the send at the close) | killed: 25, 25d, 27 |
| P2 | the cancel tied to the client's closing again (`AbortSignal.any([ending, timeout])`) | killed: 25, 25d, 27, 27c |
| P3 | `close()` waits for the tail with the pending send (it starts in `tails`) | killed: 25d, 27, 27b, 27c |
| P4 | a second cancel when the close lands between the send's answer and the end of the cancel | killed: 25, 25d, 27, 27c |
| P5 | the tail moved to `tails` before its cancel (`close()` waits for the cancel) | killed: 27c |
| P6 | the place freed after the cancel when closed | killed: 25, 25d, 27, 27c |

**Changed lines of existing tests.** One line was widened: `heldWorker`'s `opts` type gained `cancelAnswerMs?: number`. Otherwise there are additions only: the `cancelOutcomes` record and its branch (off by default), and the three new tests with their helper.

### 2. `job-journal.test.ts` "unlock, lock, unlock in quick succession" (test only)
- **At `:626-632`:** after the last `resumePending`, the test waits until the stand-in records job 0's rerun (not cancelled) and the journal shows both jobs `done`, then asserts.
  - The wait checks every 5 ms and gives up after 10 s, with no fixed sleep. It then makes the same asserts as before, unchanged (`[0, 1]`, `["done", "done"]`).
  - Waiting on the journal too keeps the second assert from racing the rerun's `done` line.
- **Before:** it failed four times in a row today, at head and with eaa590c's client.
- **After:** **ten separate runs of `-t "quick succession"`**, one after another: 10 passed in a row (load average about 2).
- No product change.

**Other tests that assert right after an unlock**, checked for a re-offer race in `job-journal.test.ts`, `worker-client.test.ts` and the three `fr825-*` files:
- The re-offer fires only when a job the lock cut ends, or its tail frees the place, while the project is unlocked.
- In these tests the cut job has settled while the project is still locked, and its worker confirmed within the bound (no tail). So no re-offer comes:
  - `job-journal.test.ts:194`, `:369`, `:437`, `:467`;
  - `worker-client.test.ts:598`, `:626`, `:736`;
  - `fr825-worker-lock.test.ts` 7, 8, 13 (the tails free the places while it is locked again), 20.
- The ones that unlock before the cut job's end already wait for the offer: `fr825-worker-lock.test.ts` 18 (`tailsEnded` and a spy), 19 (`until` on the spy), 21 (closed: no offer), 22 (`until` on the spy).
- 12 unlocks another project only.
- `fr825-bulk-lock.test.ts:308` (5f): Bulk Import has no re-offer.
- Service 3g waits for its rerun.
- I found none failing, so none were changed.

### Runs (foreground, `nice -n 10`, one at a time)
- `@ao/library src/fr825-worker-lock.test.ts`: 42 passed (42), three times. One more full run right after the change also gave 42/42.
- `src/job-journal.test.ts`: 28 passed (28).
- `src/worker-client.test.ts`: 30 passed, 2 skipped (32).
- `@ao/library-service src/fr825-service-lock.test.ts`: 8 passed (8).
- `@ao/library` typecheck: clean.

### Uncertain
- The send no longer has an abort signal. A worker that takes a send and never answers it leaves one pending fetch, and its tail, for the life of the process. The place stays held. Nothing waits for it, and it holds no key.

## Diagnosis of test 5 (coordinator's request)

**Head 705bbea.** Not pushed. `git status --short` is empty.

**The cause is in the test file (its stand-in worker), not in the product.**

### Evidence
- I put a temporary log in test 5 at the 20 s time-out. It recorded what `a1`, `a2` and `b` had settled to, the stand-in's jobs with their input and `polls`, its request log, `heldTemp`, `activeTemp`, the client's `tails`, `lateTails`, `active` and `records`, and the work folders.
- **Smallest sequence first:** tests 1, 2a, 2b, 3, 3b, 4 and 5 with `-t`, three runs: 3 passed. It did not reproduce.
- **Whole-file runs:** 10 runs in all (4, then 6). Two of them timed out:
  - first: jobs `[["h1","A-interview.m4a",3587 polls],["h1","B-interview.m4a",0 polls],["h3","A-interview.m4a",1793]]`;
  - second: `[["h1","A",1811],["h2","A",3622],["h2","B",0]]`.
- In both:
  - two jobs had the SAME id;
  - the requests were only `POST /jobs` ×3, then GETs of the two distinct ids;
  - none of `a1`, `a2` or `b` had settled;
  - `tails` and `lateTails` were 0, and nothing of an earlier test was held.
- The job whose id was a duplicate and that came second in the list had 0 polls. Its twin had double polls: the client's GETs for both reached the first job with that id.

### Cause
- The stand-in `heldWorker` named a job `h${jobs.length + 1}` when its POST arrived (`fr825-worker-lock.test.ts`, the POST branch). It pushed the job into `jobs` only after `await onPost(job)` (`writeTranscript`, which is asynchronous).
- Test 5 sends three jobs at once. When a second POST arrived before the first had been pushed, both got the same id.
- `jobs.find(id)` then always answered for the first, so the other job's `polls` stayed 0. `until(... every polls > 0)` timed out after 20 s.
- It depends on how the three POSTs interleave with the file writes. That is timing, not an earlier test's state: that is why `-t` did not reproduce it and the whole file did now and then.
- The second look's probe P3 ("ten jobs to start") is the same race.
- **The product is right:** it polls by the id the worker answered with. The real worker's ids are unique.

### Fix
- `fr825-worker-lock.test.ts:105` and `:124`: a counter `lastId`, taken when each POST arrives (`h${++lastId}`).
- Ids are unchanged for sends one at a time, so no assertion changed.
- The temporary log was removed (the file was restored with `git checkout --` before the fix).

### Found, not changed
- `apps/library-service/src/fr825-service-lock.test.ts:95` has the same pattern: the id is taken from `jobs.length + 1`, and the job is pushed after `await writeOutputs(job)`. It can race the same way when sends arrive together.
- The stand-ins of `transcription-jobs.test.ts:83` and `transcription-list-routes.test.ts:96` push synchronously, so they are safe.
- **Recommendation:** the same one-line fix in the service file.

### Runs (foreground, `nice -n 10`)
- Before the fix, whole file with the log: 10 runs, 2 failed (test 5, duplicate ids as above). With `-t` on tests 1–5: 3 of 3 passed.
- After the fix, whole `src/fr825-worker-lock.test.ts`: 5 runs, each 42 passed (42).
