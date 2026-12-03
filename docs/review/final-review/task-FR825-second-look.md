# FR-825 second look at the fix round (399acce..eaa590c)

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-825`, head eaa590c. No product code was changed and nothing was committed. The one probe file (`packages/library/src/fr825-second-look-probe.test.ts`, a copy of the engine test with a PROBE block) was run and then removed by name. Each mutation was applied alone and restored with `git checkout --`. `git status --short` is empty. Nothing under `docs/` was touched.

## Verdict: READY WITH FIXES

Rulings 1 to 8 and the R857 follow-up are built as ruled. Every surviving mutation from the review is now killed. No order I tried leaves anything of a locked project plain on disk, and no key copy outlives the bound.

What remains:
- **One Important finding, test only:** the rule "a gone worker leaves the place held" is pinned by no test. If that rule were broken, the I-1 exposure would come back.
- **Five Minor findings:** one is a behaviour (a close right after a lock skips the one cancel); the rest are test gaps and a leftover.

**Counts:** 0 Critical, 1 Important, 5 Minor.

## Findings

### I-1 (Important, tests): the tail's "worker gone, the place stays held" is pinned by no test

- **Where:** `worker-client.ts:871-872` (the late send fails) and `:897-898` (a GET answers an error, or `POLL_RETRIES + 1` GETs in a row fail). In both cases the tail returns without `releasePlace`.
- **Mutations that survive the whole engine file (33/33):**
  - S5: the tail calls `releasePlace(tmp)` when it gives up on the GETs.
  - S6: the tail calls `releasePlace(tmp)` when the late send fails.
- **What a locked project could expose:** with S5, a worker that is alive but busy has its place freed. A worker whose four status answers each take longer than 2 s is enough (probe P3b: such a tail gives up after 12 s). `releasePlace` removes the empty file itself. The job's late `out.mkdir(parents=True)` and writes (`transcribe.py:252-255`) then land plain in `.tmp/worker-<id>/` while the project is locked. That is the review's I-1 again, and only a test stands between it and a one-line change.
- **Fix:** add the checks below. With them, S5 and S6 are killed.
  - In test 24 (the worker that drops its polls), after `client.tailsEnded()`, assert `placeOf(dir) === "held"`.
  - Add a test where the late send is cut (`req.socket.destroy()` on POST after the bound), with the same assertion.
- The behaviour itself is right and was accepted by R857. This finding is the missing test, graded as the review graded its I-3.

### M-1 (Minor): a lock while the job is being sent, then the client closed within the bound, means the worker job gets NO cancel

- **Where:** `worker-client.ts:861-882` and `close()` at `:332-337`.
- **The order:**
  1. The job's `finally`, and with it `tail()`, runs only when the bound ends.
  2. If `close()` ran before that, `ending` is already aborted.
  3. The tail's `ending.addEventListener("abort", onEnd)` then never fires, so the POST is not aborted.
  4. Once the send answers, `if (!cut.cancelSent && !ending.aborted)` skips the one cancel.
  5. `close()` has already returned, because the tail did not exist yet. The tail is added after it.
- **Probe P1** (lock inside the stand-in's POST handler, answer after 3 s, `client.close()` 100 ms after the lock):
  - `close()` returned in 0 ms with no tail;
  - a tail appeared after the job settled;
  - the worker job got 0 cancels and 0 polls;
  - the place stayed held;
  - nothing was rejected unhandled.
- **What could be read:** nothing. The empty file stays held for the life of the process, and the real worker's write fails on it.
- **What is wrong:**
  - Ruling 2's "exactly one cancel in every order" does not hold in this order, which is the review's M-3 again: a download runs to its end.
  - `close()` does not wait for a tail that starts after it.
- **This happens** when a person locks and then closes or switches library within 2 s, while a job is being sent.
- **Fix (recommended):** when the tail starts with `ending` already aborted, still send the one bounded cancel by the id once the send answers (it has its own 2 s time-out), and skip only the polling. Alternatively, have `close()` wait for the jobs that are within their bound.

### M-2 (Minor, tests): ruling 3's "a plain project's job behaves exactly as before" is not pinned

- **Mutation S8:** `lockBound` returns `AbortSignal.timeout(LOCK_CANCEL_BOUND_MS)` for a plain project too. It survives the engine file and `worker-client.test.ts` (30 passed, 2 skipped).
- The behaviour is right today. Probe P2: a plain project's caller cancel that never answers is still unsettled 3.5 s later, as at 399acce, with no held name, no tail, and a real folder. It settles once the worker goes.
- **Fix:** add P2 as a test.

### M-3 (Minor, tests): Bulk Import: `releasePlace` leaving a folder that a resumed run holds is not pinned

- **Mutation S16:** `tmp-registry.ts:55`, the `activeTemp` check removed. It survives `fr825-bulk-lock.test.ts`.
- **Effect:** a late unpacking of a batch cut by a lock answers while the same batch, resumed after the unlock, works in `batch-<id>`. Its release then removes the resumed run's folder. That breaks the resumed run, but it exposes nothing.
- **Fix:** add a test, or accept it.

### M-4 (Minor, tests): two of the worker's new cancel checks are not pinned

Run with `pytest -k "transcrib or cancel or hallucin"` (34 tests):
- **S17 survives:** the check just before `out.mkdir` and the writes (`transcribe.py:252`). A cancel that arrives during the flagging's last segment, or during the ordering after it, would then still write the transcript. While the place is held the write fails, so this matters only if the place were freed (see I-1).
- **S18 survives:** the check before decoding (`:195`). It is nearly equivalent, because the check after decoding is pinned.
- **Fix:** add a test that cancels inside the stand-in's last `flag_segments` call (after its per-segment check) and asserts no output folder.

### M-5 (Minor, by reading, not probed): a library moved while a name is held leaves its old folder behind

- The move never copies `.tmp`. Removing the old copy `rmdir`s `.tmp` and then the root (`move.ts:1802-1803`, `:1822`). Both fail on the 0-byte `worker-<id>` file. The old root therefore stays with `.tmp/worker-<id>`, which no sweep ever visits again.
- That is safe: the worker's late `mkdir(parents=True)` meets the file, so nothing plain is written outside the library. The cost is a stray folder at the old place.
- **Should a move be held while a name is unconfirmed?** Not for safety. Remove the leftover at the old place once the tail releases, or accept it.

## The brief's checks

**1. The rulings as built, and the changed tests.** Every removed line of a test that existed at 399acce:
- **Engine 2b, 10, 10b, 10c:** `kept: true` became `false` (ruling 6).
- **The stand-in worker:** gained `slow` and `dropPolls`. The default modes are unchanged.
- **`job-journal.test` R142 "lock while the job runs":** it is an image proxy without a finish step. Its rerun assertion became "the line has no job, nothing reruns" (ruling 6).
- **"lock before the job runs" and "unlock, lock, unlock":** each gained a finish step, so they still pin R142's resubmission.
- **`server.test` helper:** gained a finish step.
- **Service 3f:** 3 jobs became 2.
- **Bulk 5:** "gone" became "an empty file holds the place".
- **No weakening** beyond what rulings 6 and 7 ask. Plain projects: test 6 is unedited and passes, and probe P2 shows no placeholder, no tail, no set entry, and a cancel that still waits.

**2. The review's mutations again.**

| Mutation | Result |
|---|---|
| R3 | killed (2: 8b, 15) |
| R4 | killed (2: 8b, 15) |
| R5 | killed (1: 10d) |
| R9 | killed (1: 10d) |
| R15 | killed (1: 17) |
| B3 | killed (1: 5) |
| B4 | killed (1: 5d) |
| B5 | killed (1: 5e) |

**3. Sweeps and other removals under `.tmp`.**

| Path | Skips a held name? |
|---|---|
| `WorkerClient.removeStaleTemp` (`worker-client.ts:1095-1107`, from `resumePending`, so also from every re-offer) | yes, through `isStaleWorkDir` (`tmp-registry.ts:24-25`) |
| The writable open's `sweep` (`repo/repo.ts:595-597`) | yes, the same predicate |
| The job's own `fsp.rm(tmp)` at its start (`worker-client.ts:623`) | not reached: `run()` refuses a held id first (`:530`); the names are `worker-<randomUUID or caller-chosen UUID used once>` |
| The job's `finally` (`:761-767`) | removes only when not cut, or cut and confirmed |
| `releasePlace` (tail `:892`; Bulk `scan.ts:293`, `run.ts:1046`) | it is the release itself |
| Bulk `ensureWorkDir` (`run.ts:1007-1013`) | removes a held `batch-<id>` for a RESUMED run (unlocked project; as reported); refused after this run's lock |
| Bulk `cleanup` (`run.ts:1037-1050`) | re-holds while an unpacking is in flight |
| Bulk `removeLateUnpacking` (`scan.ts:289-298`) | releases only when none is in flight |
| OCR / proxies `worker-ocr-*` / `worker-proxy-*`, export `worker-export-*`, captures `capture-*`, find `find-*` | other names, never held |
| Library move (`move.ts`) | never copies `.tmp`; the old `.tmp` is only `rmdir`ed (M-5) |
| Backup (`export/backup.ts:814`) | skips `.tmp` |
| Restore and project deletion | their own staging folders, not `.tmp/worker-*` |
| Close | removes nothing; the held name stays in the process set (test 12 re-opens and finds it held) |

Probe answers:
- **Lock → unlock → lock of the same project:** test 13.
- **Lock → unlock → the same source's job again:**
  - A new submit gets a new random id and its own folder; a held name is never given out again.
  - A journal rerun of the held id waits (`ALREADY_RUNNING`), as ruled.
- **Restart:**
  - The worker is started with a life line on stdin (`worker-client.ts:1397-1412`) and stops when the service's end closes, crash included (`__main__.py:156-159`).
  - Its shutdown cancels every job and waits at most `KILL_GRACE_SEC + 2` = 5 s. The job threads are daemons and die at exit (`jobs.py:266-274, 284`).
  - So an old worker can outlive a crashed service by at most about 5 s. Within that time, a cut job could write only past its final cancel check (`transcribe.py:252`), and the cancel was set at the lock.
  - I did not show a late write succeeding; the residual race is between that check and the writes.

**4. What the tail holds.**
- **Its parameters:** the folder path `tmp`, the `LockCut` flags, the worker's job id or the pending POST promise, `postStop`, and `projectId`. Its closure also holds `this` and `ending`.
- **What the POST promise holds:** the request body, which holds the decrypted input's path and the params, as before.
- **No key and no content.** `heldKeys` is 0 after the bound (tests 12, 14, 15, 23, 24). The decrypting stream's own key copy (`crypto/format.ts:362`) is zeroed at flush and destroy, so mutation S9 (the `endsAtLock` listener never removed) is equivalent for the key.

One cancel in every order:
- caller's abort then lock (8b, and R3/R4 killed);
- lock then the caller's abort (8);
- being sent, answered after the bound (14);
- the send failing after the bound: the place stays held, no cancel;
- worker gone or "unknown job": the place stays held (untested, I-1);
- client closed during the polling tail: it ends (14c);
- **client closed before the tail starts: zero cancels (M-1).**

No `unhandledRejection` or `uncaughtException` in any probe, and nothing is logged. Timers are not `unref`ed, but `close()` aborts every tail at once: ten tails against a silent worker closed in 0 ms (P3).

Pile-up: one tail per cut job, at 1 GET/s for as long as the worker answers "running". Ten tails gave 9.4 requests/s (P5). A worker that never answers ends each tail after about 12 s (P3b). A held id cannot get a second tail, so tails grow only with the number of distinct jobs cut. Accepted design; noted.

**4b. The re-offer.**
- Cases 18-22 pass.
- **Twenty cut jobs released together (P4):** 21 `resumePending` calls (one per released job, plus the unlock's own), 20 reruns, no error, each job once more, all done. The offers are redundant but harmless; one per project would do.
- **Product client:** `setReoffer?.` cannot be missing on a product client, because `ServiceWorker.clientFor` returns a real `WorkerClient` (`state.ts:132-142`, and `media-worker.ts:56`).
- **Session check:** the callback runs only while `this.session === s && s.workerClient === client`, and `reofferIfFree` also checks `closed` and `ending`. `resumeWorkerJobs` declines during a move and in read-only mode.
- **Locked again before the offer:** `resumePending` reports the locked project's rows with `ProjectLockedError`, and the service ignores the output.
- **Deleted project:** `isUnlocked` is inside the `try`, and `listProjects` excludes the project.
- **Other projects:** never offered (`resumePending(projectId)` filters by project).
- **Jobs the person cancelled:** not pending, so never offered.

**5. The bounded cancels and the decryption.**
- 23 and 24 settle within the bound plus 1 s, with one cancel, a held place and a tail. That is right, because the worker never confirmed.
- 15: the job settles and `heldKeys` is 0.
  - `heldKeys` is the size of the job-key map, and `dropKey` zeroes each copy (`worker-client.ts:1011-1013`).
  - The ring's copy is zeroed by the lock, and the stream's copy by `destroy`.
  - So the proof is real.
- 16: the decryption is cut. The partial file and `copyFileAtomic`'s `<dest>.tmp-<hex>` were both in `in/`, which `holdPlace` removed. The copy's catch also removes its temporary file. Not posted, so the place is freed.

**6. Ruling (A).**
- The paths that write the lock's line: `cancelForLock` (`:849`), the catch (`:744`), and the finish-step catch (`:730`, only jobs with a finish step).
- Killed by 9b and the fixer's M7/M8. Service 3f passes ×3.

**7. Bulk Import.**
- A batch resumed after the unlock uses the same `batch-<id>`. Its `ensureWorkDir` removes the empty file and makes the folder; the project is unlocked by then.
- A late unpacking then writes into its own `zip-n` beside the run's, and `removeLateUnpacking` removes that and releases the held name, leaving the in-use folder (M-3 for the test).
- The batch stays resumable.
- The listener that outlives its batch: 5d (B4 killed).

**8. The Python worker.**
- The checks are where the ruling says. Nothing else in the worker changed; the diff covers `transcribe.py`, `hallucination.py` and the new test only.
- The existing tests pass unedited: 429 passed, 6 skipped.
- The transcript's content is pinned by `tests/test_transcribe.py` (the stand-in run around `:218`, and the model tests at `:17-51`, skipped here without a model) and by the new `test_uncancelled_stand_in_writes_its_outputs`.
- A cancel during the windows ends the job within one window (S20 killed).

**9. Own mutations.**

| # | Mutation | Result | What a survivor could expose |
|---|---|---|---|
| S1 | `removeStaleTemp` does not skip held names | killed (3) | |
| S2 | the open sweep removes `worker-*` regardless | killed (1) | |
| S3 | tail retries "unknown job" like a failure | survived | nothing (near-equivalent; held either way) |
| S4 | tail frees the place on any answer | killed (1) | |
| S5 | tail frees the place when the worker is "gone" | **survived** | plain late write in a locked project (I-1) |
| S6 | tail frees the place when the late send fails | **survived** | the same (I-1) |
| S7 | `close()` does not end the tails | killed (2) | |
| S8 | cancel bounded for plain projects too | **survived** | nothing; behaviour of plain projects changes (M-2) |
| S9 | `endsAtLock` listener never removed | survived | equivalent for the key (zeroed) |
| S10 | name not dropped when confirmed within the bound | killed (3) | |
| S11 | no re-offer when confirmed within the bound | killed (2) | |
| S12 | re-offer although the client is closed | killed (1) | |
| S13 | `holdPlace` writes no empty file | killed (7) | |
| S14 | `removeLateUnpacking` never releases | killed (1) | |
| S15 | an answered unpacking never uncounted | killed (1) | |
| S16 | `releasePlace` ignores `activeTemp` | **survived** | nothing; a resumed batch's folder removed (M-3) |
| S17 | worker: check before writing removed | **survived** | a write after a cancel (M-4) |
| S18 | worker: check before decoding removed | survived | near-equivalent (M-4) |
| S19 | worker: per-segment flagging check removed | killed (1) | |
| S20 | worker: `run()` passes no check to `window_languages` | killed (1) | |

That is 20 mutations: 13 killed, 7 survived, of which 2 are equivalent or near it.

## Runs (foreground, `nice -n 10`)

- **Three times each:**
  - `@ao/library` `fr825-worker-lock.test.ts`: 33/33 (about 34 s each).
  - `fr825-bulk-lock.test.ts`: 5/5.
  - `@ao/library-service` `fr825-service-lock.test.ts`: 8/8 (20 s each).
  - Steady.
- **Once each:**
  - `worker-client.test.ts`: 30 passed, 2 skipped.
  - `job-journal.test.ts`: 28/28.
  - `bulk.test.ts`: 134/134.
  - Service `transcription-jobs.test.ts`: 40/40.
  - Media worker `pytest tests -q`: 429 passed, 6 skipped. This used the main checkout's `.venv` Python, which imports the worktree's `ao_worker`.
- **Typecheck:** `@ao/library` and `@ao/library-service` are both clean.
- **One probe flaked:** a first run of probe P3 timed out waiting for ten jobs to start, under machine load. Its rerun passed.

## Not checked

- The real transcriber with a model.
- Windows.
- The library move with a held name (by reading only, M-5).
- The restart window, by reading only: no probe killed a live old worker.
- The service lock route with M-1's order (engine only).
- `server.test.ts`, `bulk-abandon.test.ts`, `job-journal-paths.test.ts`: not run.

## Housekeeping

- The probe file was removed by name.
- The mutation helper scripts are in my scratchpad: `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/fr825-second/`.
- pytest made folders under `/tmp/pytest-of-root/` (`pytest-266` and `pytest-267` are present). I cannot tell which of them are mine, so I left them.
