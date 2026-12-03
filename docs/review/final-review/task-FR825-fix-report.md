# FR-825 fix round report (Ruling R852)

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-825`, branch `fr-825-lock-ends-jobs`, from 399acce. **Head 03077ce.** Not pushed. Nothing under `docs/` was edited. No new dependency. No new sentence a person reads. `git status --short` is empty.

Status: DONE_WITH_CONCERNS (three points under NEEDS A RULING).

Commits:
- 74ea8e2 `fix(library): the place of a work folder a lock removed is held until the worker has stopped; the caller's cancel and the decryption are bounded by the lock (FR-825 review)`. Covers rulings 1–6 in the engine, the engine tests, and `job-journal.test.ts`.
- c0c6bff: service test 3f (ruling 6).
- 86d54ad: Bulk Import (ruling 7) and its tests.
- 6038a7d `fix(worker): a cancelled transcription stops between its stages and windows (FR-825 review)` (ruling 8).
- 03077ce: `server.test.ts` follows ruling (A).

## Per ruling (file:line at head)

### 1. The place of a removed folder is held (I-1, option (a))
- **The held set.** `packages/library/src/tmp-registry.ts:17` adds `heldTemp`, a process-wide `Set` like `activeTemp`.
- **Holding a place.** `holdPlace(path)` (`:34`) adds the name to the set, removes the folder synchronously, then writes the empty file (0600, `wx`). It replaces the old `cutWorkFolder`. Bulk Import uses the same helper.
- **Releasing a place.** `releasePlace(path)` (`:53`) removes the file and drops the name. It leaves alone a folder that work of this process holds again by now (`activeTemp`).
- **Sweeps skip held names.** `isStaleWorkDir` (`:24`) now skips names in `heldTemp`, which covers every sweep (listed below).
- **The job's `finally`.** `worker-client.ts:726-733` leaves the empty file and the name while the worker has not said the job ended (`cut.at && cut.posted && !cut.ended`), and starts the tail (ruling 2). Otherwise it removes the folder or file and drops the name.
- **A rerun under a held name waits.** At `worker-client.ts:503`, a job whose `worker-<id>` place is held does not run yet: `ALREADY_RUNNING`, which `resumePending` already treats as "held here" (not failed, not reported). It is needed because a transcription reruns under the same id and the same folder. Without it, the rerun's own `fsp.rm(tmp)` would undo the hold (mutation M18).
- **Test 12 (probe PA)** in `fr825-worker-lock.test.ts`:
  1. Project A's job is cut while the worker is slow to stop.
  2. Project B is locked and unlocked, and `resumePending(B)` runs.
  3. The library is closed and re-opened writable in the same process.
  - A's place stays held, A's late `mkdir -p` and writes fail, and nothing is plain.
- **Test 13:** lock → unlock → lock of the SAME project, with an OCR and a transcription.
  1. Both places stay held. The OCR has no journal rerun (A). The transcription's rerun waits.
  2. Late writes fail.
  3. Once the worker says the jobs stopped, the tail frees both places.
  4. The transcription then runs again once.
- Both tests failed on 399acce: 12 with `'none'` where `'held'` was expected; 13 timed out.

### 2. The tail (I-1, M-3)
- **Where.** `WorkerClient.tail` is at `worker-client.ts:826`. `LOCK_TAIL_POLL_MS = 1_000` is at `:240`.
- **The send is no longer aborted at the bound.** `POST /jobs` (`:622`) runs on. The job waits for `Promise.race([posting, bound])` (`:634`). At the bound the job ends as before (cancelled-locked, `ProjectLockedError`), and its key copy is dropped in `finally` as before.
- **What the tail does:**
  1. If the send is still pending, it waits for the send to finish.
  2. It sends the ONE cancel by the id that arrives, unless `cut.cancelSent` is already set.
  3. It asks `GET /jobs/<id>` every `LOCK_TAIL_POLL_MS`. Each request times out after `LOCK_CANCEL_BOUND_MS` and is also aborted at the client's close.
  4. When the worker reports a terminal state, it calls `releasePlace`.
- **What the tail holds in memory:** the work folder's path, the `LockCut` flags (no key, no content), the worker's job id or the pending POST promise, and that POST's `AbortController`. The POST body holds the decrypted input's path and the params, as before. It holds no key and no project content.
- **When the tail ends:**
  - the worker says the job ended (the place is freed);
  - the client is closed (`close()` aborts `ending` and waits for the tails, `:329`);
  - the worker is gone: the POST fails, a GET answers an error (`WorkerJobError`, for example an unknown job), or more than `POLL_RETRIES` GETs in a row fail.
  - In the last two cases the name stays held until the process ends.
- It never rejects (`.catch(() => {})`) and logs nothing.
- **Tests (exactly one cancel in every order):**
  - lock while polling, slow worker: 13 (`[1, 1]` after the tails end);
  - being sent, answered AFTER the bound: 14 (one cancel by the late id; the place is freed; `heldKeys` is 0 while the tail runs);
  - being sent, answered within the bound: 14b;
  - the caller's abort, then the lock: 8b;
  - the lock and the caller's abort in the same turn: 8 (existing);
  - the close ends the tail and the place stays held: 14c.
- 14 failed on 399acce (`cancelAsks` was 0; there were no work folders to find).

### 3. The caller's own cancel is bounded (I-2)
- At `worker-client.ts:747`, for a job of an encrypted project the cancel in `poll` carries `AbortSignal.any([lockStop, AbortSignal.timeout(LOCK_CANCEL_BOUND_MS)])`. Plain projects are unchanged (no signal).
- **Test 15 (probe PG):** the caller aborts, the worker never answers the cancel, then the lock. The job has settled and `heldKeys` is 0 within `LOCK_CANCEL_BOUND_MS + 3 s`, with one cancel. It failed on 399acce: the job never settled.

### 4. The decryption stops at the lock (M-2)
- At `worker-client.ts:607`, the decrypting stream is wrapped by `endsAtLock` (`:1100`), which destroys it when the lock stop aborts. The copy then rejects at its next chunk, and the job ends cancelled-locked through the catch.
- This is NOT done through `copyFileAtomic`'s `stop`: see NEEDS A RULING 1.
- **Test 16:** an endless, generated, encrypted input (a named pipe fed in-process) and a lock after more than 2 MB has been decrypted. The job settles within the bound, `heldKeys` is 0, and nothing was sent to the worker. It failed on 399acce: the job never settled.

### 5. The tests the review asks for (I-3, M-4)
- **10d (probe PF):** a lock in the copy seam's `after` hook for `ocr.pdf.txt`, the last output, before finish and `done`. Nothing stays published, the row is `cancelled`, and the line has no job. It kills R9 (my M11).
- **8b:** the caller's abort, then the lock, with a worker that answers. One cancel. It kills R3 (M12) and R4 (M13).

### 6. Ruling (A)
- `cancelForLock(id, projectId, job, guarded)` (`worker-client.ts:813`) keeps the job only when `job.finish` is set.
- The catch that converts a cut job's other errors does the same (`:711`).
- The finish step's own catch (`:686` area, `transition(..., true, false)`) is unchanged: only jobs with a finish step reach it.
- I found no other path that writes the lock's line.
- **Test 9b:** an OCR cut during its decryption (the catch's path) is written without its job, while a transcription cut the same way keeps its job. It failed on 399acce.
- Engine tests 2b, 10, 10b and 10c: `kept` changed to `false`.
- **Service 3f** (`fr825-service-lock.test.ts`): exactly two worker jobs of each kind, OCR text stored once, `cancelAsks` `[1, 0]`, and no `worker-*`/`capture-*` leftover in `.tmp`. It failed on 399acce with three jobs.

### 7. Bulk Import (M-5)
- **At the lock.** `cleanupAtLock` (`run.ts:1028`) sets `cutAtLock`, drops the `activeTemp` name, and calls `holdPlace(.tmp/batch-<id>)`. It does so even when no folder has been made yet.
- **After the lock.** `ensureWorkDir` refuses (`ProjectLockedError`, `:1010`).
- **At the run's end.** `cleanup` (`:1039-1049`) re-holds the place if an unpacking is still in flight (`unpackingInFlight`); otherwise it releases the place.
- **In `scan.ts`.** Each unpacking is counted (`unpacking` map, `unpackingInFlight` at `:304`). `removeLateUnpacking` (`:289-296`) releases a held place once no unpacking into it is in flight.
- **Tests in `fr825-bulk-lock.test.ts`:**
  - **5 (changed):** right after the lock the place is an empty file, the name is held and is no longer in `activeTemp`; after the run, nothing is left. Failed on 399acce.
  - **5c:** a lock while an unpacking is held at its room check. The place stays held after the run has ended (the sweep predicate says not stale). When the unpacking answers, its write fails and the place is freed. Failed on 399acce.
  - **5d:** a run that ended before any lock leaves no stray file at a later lock (B4).
  - **5e:** a lock while the run builds its look-ups: the place is held at once (B5). Failed on 399acce.

### 8. The worker (press point 6)
- **`services/media-worker/ao_worker/transcribe.py`** checks `ctx.check_cancelled()`:
  - before decoding (`:195`) and after it (`:201`, existing);
  - before loading the model (`:204`) and after it (`:206`, existing);
  - before each language window (`window_languages(..., check_cancelled=None)`, `:144-154`);
  - before the flagging (`:240`);
  - in each segment of the flagging (`hallucination.flag_segments(..., check_cancelled=None)`, `hallucination.py:64-85`);
  - before anything is written (`:252`).
- Both new parameters are optional, and behaviour without them is unchanged.
- **New `tests/test_transcribe_cancel.py`** (6 tests): a stand-in model and audio in the worker's own `JobManager`, cancelled with `JobManager.cancel`.
  - A cancel during the second of eight language windows ends the job `cancelled` after exactly two detections, and the output folder is never made.
  - Separate tests cover a cancel during decoding (pin; the check after decoding already existed), before the model loads, after the last window (before the flagging), and in the flagging between segments.
  - 4 of 6 failed before the change.
- The existing tests pass unedited.

### 9–10.
- M-1 and the notes were not built.
- **Interface changes:**
  - New exports: `LOCK_TAIL_POLL_MS` (`worker-client.ts`); `heldTemp`, `holdPlace`, `releasePlace` (`tmp-registry.ts`); `unpackingInFlight` (`bulk/scan.ts`).
  - New test seam: `WorkerClient.tailsEnded()`.
  - `WorkerClient.close()` now also ends the tails.
  - Private: `cancelForLock` takes the job; `tail`; `endsAtLock`.
  - Python: optional `check_cancelled` on `window_languages` and `flag_segments`.
  - Behaviour: a rerun or submit under a held id ends with `ALREADY_RUNNING`.

## Every sweep of `worker-*` and `batch-*`, and what each does now
1. `WorkerClient.removeStaleTemp` (`worker-client.ts`, called by `resumePending`) uses `isStaleWorkDir`, so it skips held names.
2. The writable open's `sweep` (`repo/repo.ts:595-597`) uses `isStaleWorkDir`, so it skips held names. Test 12 covers both sweeps.
3. The job's own `fsp.rm(tmp)` at its start (`worker-client.ts` ~`:588`) cannot reach a held name: the run is refused first (`:503`).
4. `Run.ensureWorkDir`'s `fsp.rm` (`bulk/run.ts:1012`):
   - not reached after this run's lock (`cutAtLock`);
   - a RESUMED run of the same batch may remove the empty file and make its folder while an old unpacking is still out (unlocked project). That run's `cleanup` then holds the place again.
5. `removeLateUnpacking` (`bulk/scan.ts:289`) releases a held place once nothing is in flight. Otherwise it keeps the old `rmdir`, which fails on a file anyway.
6. Dry scan `batch-dry-*` (`run.ts:3224`) is not touched. See "Found outside the rulings".

Not sweeps of these names: `project-export.ts` (`worker-export-*`, its own folder) and `move.ts` (never copies `.tmp`).

## Mutation table (each alone, restored with `git checkout -- <file>`)

| # | Mutation | Result |
|---|---|---|
| M1 | a sweep does not skip the set (`isStaleWorkDir` without `heldTemp`) | killed: 12, 13 |
| M2 | the name dropped from the set at the bound (in `finally`) | killed: 12, 13 |
| M3 | the tail sends a second cancel (ignores `cancelSent`) | killed: 13 |
| M4 | the tail holds the key (`finally` keeps the key copy while the tail runs) | killed: 12, 13, 14, 15 |
| M5 | the caller's cancel without the lock stop and time-out | killed: 15 |
| M6 | the decrypt without its lock stop (`endsAtLock` removed) | killed: 16 |
| M7 | (A) only in `cancelForLock` (the catch keeps the job) | killed: 9b |
| M8 | (A) only in the catch (`cancelForLock` keeps the job) | killed: 2b, 10, 10b, 10c, 10d, 13 |
| M9 | the Bulk placeholder not written (name held, async removal) | killed: 5, 5c, 5e |
| M10 | the worker's cancel check removed from the window loop | killed: `test_cancel_during_the_language_windows_…` |
| M11 | (R9) the check after `publish` removed | killed: 10d |
| M12 | (R3) `endForLock` always sends a cancel | killed: 8b, 15 |
| M13 | (R4) `poll` does not set `cancelSent` | killed: 8b, 15 |
| M14 | (R15) `onLock` not removed in `finally` | killed: 17 |
| M15 | (B4) the Bulk listener not removed in `finally` | killed: 5d |
| M16 | (B5) the Bulk listener registered after `buildLookup` | killed: 5e |
| M17 | (B3) `cleanupAtLock` keeps the `activeTemp` name | killed: 5 (by its assertion on `activeTemp`; see below) |
| M18 | a rerun under a held name not refused | killed: 13 |
| M19 | Bulk `cleanup` releases even with an unpacking in flight | killed: 5c |
| M20 | the tail never frees the place | killed: 13, 14 |
| M21 | the worker's check before the flagging removed | killed: `test_cancel_after_the_last_window_…` |
| M22 | the worker's check before the model load removed | killed: `test_cancel_before_the_model_is_loaded_…` |
| M23 | `ensureWorkDir` not refused after the lock | **survived** |

**M17 (B3).** With the place held by the empty file and its name in `heldTemp`, which every sweep and late writer consult, the `activeTemp` entry no longer changes the end state on any path I could hold. I tried to hold the run between the late unpacking's answer and its `cleanup`: its last store is never reached after a lock. So M17 is killed only by asserting the registry directly (`activeTemp.has(dir) === false` right after the lock, test 5). Treat it as close to equivalent.

**M23.** After the lock the scan's stop has aborted, so no reachable path asks for the work folder again. The line is defensive.

## NEEDS A RULING
1. **Ruling 4 says "`copyFileAtomic`'s `stop` (FR-780)". That stop cannot end a decryption that keeps reading.**
   - `fs/atomic.ts:214-220`, FR-780/R715: the stop gives up a copy only once the source has given nothing for `SOURCE_STALL_MS` (30 s). "A copy that keeps answering, however slowly, finishes."
   - A large local file would therefore decrypt to its end, which is exactly M-2.
   - **Built:** the decrypting stream itself is destroyed at the lock (`endsAtLock`). The `stop` is NOT also passed. It would add nothing, and it would register the source as having an abandoned read on a stall.
   - **Options:** (a) keep it as built; (b) also pass `stop` for form's sake; (c) give `copyFileAtomic` an "at-once" rule like `hashSource`'s (a change to FR-780's shared code).
   - **Recommendation: (a).**
2. **A transcription whose worker never confirms is not rerun until the next start.**
   - Ruling 1 keeps the place while the worker has not confirmed. A rerun of the same job reuses the same `worker-<id>` folder, and its output folder lies inside it (`transcription-jobs.ts:40`).
   - So the rerun waits (`ALREADY_RUNNING`, not failed). It runs at the first unlock or start after the tail has freed the place.
   - If the worker is gone or the client closed, that is the next process start. The service then shows it as pending, not running.
   - This extends M-1, which was not built.
   - **Options:** (a) keep it; (b) run a rerun in a fresh folder name (it needs `transcription-jobs.ts`' output path changed); (c) after the tail frees a place, re-offer the job if the project is unlocked.
   - **Recommendation: (a) now, and (c) with M-1.**
3. **The tail's "worker is gone".** It ends after `POLL_RETRIES + 1` GETs in a row fail (each times out at 2 s), or on an error answer (for example, the worker no longer knows the job after a restart). The name then stays held until the process ends, which is harmless: the empty file holds nothing. A worker restarted under a new process could arguably count as "ended" (its jobs died with it). I did not treat it so, to keep the ruling's "only when the worker has reported that job ended".

## Existing tests changed (each named)
- **`packages/library/src/job-journal.test.ts`:**
  - "R142: a lock while a job runs › a lock while the job runs…": renamed. Under (A) it now asserts no journal rerun and a line without its job (image proxy, no finish step).
  - "a lock before the job runs…": the job is given `finish: async () => {}`, so it still pins R142's resubmission.
  - "R142 fix round 2 › unlock, lock, unlock in quick succession": the reruns get a finish step through `prepare`, so a rerun the lock cuts keeps its job.
- **`apps/library-service/src/server.test.ts`, "worker jobs rerun at an unlock (Task 51 N-2)", helper `lockCancelledJob`:** the job is given a finish step (same reason). All four tests pass.
- **`apps/library-service/src/fr825-service-lock.test.ts` 3f:** three jobs → two (ruling 6).
- **This branch's own `fr825-worker-lock.test.ts`:** 2b, 10, 10b and 10c `kept` → `false`. The stand-in gained a `"slow"` cancel mode and `stop(job)`.
- **This branch's own `fr825-bulk-lock.test.ts` test 5:** "gone" → "an empty file holds its place" (ruling 7).

## Found outside the rulings (not built)
- **The dry scan's folder.** Bulk Import's dry scan (`run.ts:3224`, `.tmp/batch-dry-<id>`) unpacks archives in the clear and is not removed at a lock; it goes only at the scan's end. Same family as M-5.
- **Two cancels without a signal.** The `transition("running")` failure's cancel (`worker-client.ts` ~`:650`) and `poll`'s give-up cancel carry no signal. For an encrypted project's job these could hang. Unchanged.

## Runs (foreground, `nice -n 10`, last line of each)
- **Three times each:**
  - `@ao/library src/fr825-worker-lock.test.ts`: 26 passed (26), three times (≈25 s each).
  - `@ao/library src/import/bulk/fr825-bulk-lock.test.ts`: 5 passed (5), three times.
  - `@ao/library-service src/fr825-service-lock.test.ts`: 7 passed (7), three times.
- **`@ao/library`:**
  - `src/worker-client.test.ts`: 30 passed, 2 skipped (32)
  - `src/job-journal.test.ts`: 28 passed (28)
  - `src/job-journal-paths.test.ts`: 26 passed (26)
  - `src/import/bulk/bulk.test.ts`: 134 passed (134)
  - `src/import/bulk/bulk-abandon.test.ts`: 50 passed (50)
  - `src/find/fetch-file.test.ts` (imports `isStaleWorkDir`): 44 passed (44)
  - `src/import/attach.test.ts`: 82 passed (82)
  - `src/repo/lock-stop.test.ts`: 5 passed (5)
  - `src/transcription-jobs.test.ts`: 15 passed (15)
  - `src/capture/link-capture-locked.test.ts`: 3 passed (3)
  - `src/capture/download-run.test.ts`: 37 passed (37)
  - `src/import/queues-closed.test.ts`: 2 passed (2)
  - `src/import/attach-closing.test.ts`: 5 passed (5)
  - `src/service-support.test.ts`: 31 passed (31)
  - There are no OCR- or proxies-only test files. The queues are exercised by attach, service 3c, 3d and 3f, and `server.test.ts`.
- **`@ao/library-service`:**
  - `src/transcription-jobs.test.ts`: 40 passed (40)
  - `src/transcription-list-routes.test.ts`: 24 passed (24)
  - `src/lock-clears-import-memory.test.ts`: 15 passed (15)
  - `src/capture-queues.test.ts`: 33 passed (33)
  - `src/server.test.ts`: 167 passed, 1 skipped, 2 failed. The 2 are POST /cite and POST /bibliography: the environmental CSL bundle, as in the earlier rounds.
- **`services/media-worker`:**
  - `pytest tests -q -k "transcrib or cancel"`: 23 passed, 5 skipped, 407 deselected.
  - Whole `pytest tests -q`: 429 passed, 6 skipped. This used the main checkout's `.venv` Python, which imports the worktree's `ao_worker`.
- **Typecheck:** `@ao/library` clean; `@ao/library-service` clean.

## Housekeeping
- **Two commands were moved to the background.** Twice the tool's default 2-minute limit moved a foreground command to the background, because I had not set a longer limit:
  - the whole pytest run, which completed: 429 passed;
  - a loop of mutations, which I stopped. Its mutated `worker-client.ts` was restored with `git checkout --`.
  - No two of my runs overlapped. Every later run was given an explicit limit and ran in the foreground.
- **Scratch files** (mutation runner, saved copies) are in my own scratchpad, `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/fr825-fix/`.
- **Base-check file.** A temporary base-check test file I made in the worktree (`packages/library/src/fr825-base-check.test.ts`) was removed by name.

## Follow-up (Ruling R857)

Head: `eaa590c` (on 03077ce). Points 1 and 2 of R857 (the "as built" ones) are unchanged. The dry scan `batch-dry-<id>` is not built.

### Point 3: a lock-cut job is offered again (option (c); closes M-1)
- **Where (`packages/library/src/worker-client.ts`):**
  - `reofferIfFree(projectId)` (:357) offers again only if the client is not closed, `ending` is not aborted, and `repo.isUnlocked(projectId)` holds at that moment. Otherwise it does nothing. It never throws and logs nothing.
  - The default offer (:349) is `void this.resumePending(projectId).catch(() => {})`. `setReoffer(fn)` (:352) lets the app give its own.
  - It fires once per lock-cut job, at the end of that job's life:
    - **with a tail:** after `releasePlace(tmp)` in `tail()` (:893). The tail now holds the project id, never the key.
    - **without a tail** (the worker confirmed within the bound, or the lock cut before the POST): `finally` sets `life.cutEnded` when `cut.at` is set (:766). `run()` offers again after `claimed.delete(id)` (:539), so the rerun is not refused as "already running".
- **Service (`apps/library-service/src/state.ts:2166`):** `attachWorker` sets the offer to `resumeWorkerJobs(s, projectId)`, the same path the unlock uses. So a transcription reruns with its `prepare` and finish step, as registered work. The call is `setReoffer?.(…)` because several test stand-ins for the client do not have the method.
- **The race with the unlock's own `resumePending`:** the existing `claimed` set, the journal claim and `ALREADY_RUNNING` keep it to one run. Test 22 shows this.
- **A worker that never confirms:** nothing is offered. The job runs at the next start, as R857 says.

### Point 4: the two cancels without a signal
- The cancel after a failed `transition("running")` (:681) and poll's give-up cancel (:799) now set `cut.cancelSent = true` and carry `lockBound(lockStop)` (:255). For an encrypted project that is `AbortSignal.any([lockStop, AbortSignal.timeout(LOCK_CANCEL_BOUND_MS)])`; for a plain project it is `undefined`, as before.
- The caller's cancel in poll now uses the same helper; its behaviour is the same.
- **Is the place held, and does a tail run?** In both new tests (23, 24), yes. The lock cuts while the cancel hangs, so `cut.at` and `cut.posted` are set and `cut.ended` is not. The catch turns the job into cancelled-locked, and `finally` holds the place and starts the tail.
  - This is right because the worker has never confirmed that the job stopped, so it may still write into the place.
  - Because `cancelSent` is set, the tail sends no second cancel. It only polls, frees the place on a terminal state, and gives up (leaving the place held) when the worker is gone.
  - If no lock comes, both paths behave as before: the bound ends a hanging cancel after 2 s for an encrypted project. A failed `transition` then records failed; the give-up leaves the job pending.

### New tests
- **`packages/library/src/fr825-worker-lock.test.ts`:**
  - 18: case (i).
  - 19: case (ii).
  - 20: case (iii), both by the tail and at once. It spies on `resumePending`, which is the only path that asks for the key: it is never called.
  - 21: case (iv).
  - 22: the race. One rerun, never two at once (`most === 1`), and no errors.
  - 23: the `transition("running")` path. The private `transition` is spied to reject only for "running".
  - 24: the give-up path. A new `dropPolls` option on the stand-in worker cuts the connection of every poll.
  - Before the build: 18, 19, 22, 23 and 24 failed; 20 and 21 passed. 20 and 21 guard against an offer, which did not exist yet, so they are proved by M25 and by the closed check instead.
- **`apps/library-service/src/fr825-service-lock.test.ts`:**
  - 3g: lock, unlock through the routes, then the worker confirms. The transcription reruns once and its transcript is stored. A new `slowCancel` option was added to the service's stand-in worker.
  - With the service's hook made a no-op, 3g timed out (seen failing).
- **Existing tests:** none changed. Test 13 still passes as it was: its places are freed while the project is locked again, so nothing is offered.

### Mutations (each alone, restored with `git checkout -- <file>`, after the commit)
| # | Mutation | Result |
|---|---|---|
| M24 | the re-offer removed | killed: 18, 19, 22 |
| M25 | re-offer although the project is locked | killed: 20, and 11 (the offer's sweep removed a crash leftover while the project was locked) |
| M26 | the re-offer made twice | killed: 18, 19, 22 |
| M27 | `transition`-failure cancel without its stop | killed: 23 |
| M28 | give-up cancel without its stop | killed: 24 |
| M29 | `transition`-failure cancel not setting `cancelSent` | killed: 23 |
| M30 | give-up cancel not setting `cancelSent` | killed: 24 |

### Runs (foreground, `nice -n 10`)
- `fr825-worker-lock.test.ts` ×3: 33 passed (33), each time.
- `fr825-bulk-lock.test.ts` ×3: 5 passed (5), each time.
- `fr825-service-lock.test.ts` ×3: 8 passed (8), each time.
- `worker-client.test.ts`: 30 passed, 2 skipped (32).
- `job-journal.test.ts`: 28 passed (28).
- Service `transcription-jobs.test.ts`: 40 passed (40).
- Typecheck: `@ao/library` clean; `@ao/library-service` clean.

### Uncertain
- The service offers again only while `this.session === s` and `s.workerClient === client`. A client replaced by a new library open offers nothing, which is right, because that open resumes every pending job itself.
- The offer goes through `resumeWorkerJobs`, which already declines during a move (`startsHeld`) or in read-only mode.
