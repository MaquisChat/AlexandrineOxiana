# FR-825 review (adversarial): a lock ends an encrypted project's worker jobs

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-825`, range `991bd4a..399acce`. No product code was changed and nothing was committed. Each probe file was run and then removed by its exact name. Each mutation was applied on its own and restored with `git checkout -- <file>`. At the end `git status --short` is empty. Nothing under `docs/` was touched.

## Verdict: READY WITH FIXES

The mend works for every case the brief names, and the folder really does go inside `lockProject`, synchronously. The listener is registered at the right point. The bound holds when the lock comes alone. Plain projects are untouched. Bulk Import's folder goes at the lock.

Three Important findings remain:
- **I-1** needs a ruling: plain bytes of a LOCKED project can reappear after a sweep.
- **I-2** is a path where the job never ends and its key copy stays in memory.
- **I-3** is a ruling-2 line that no test covers.

**Counts:** 0 Critical, 3 Important, 6 Minor.

## Findings

### I-1 (Important, NEEDS A RULING): a sweep removes the empty file that holds a folder's place while the worker has not confirmed the job ended, so the worker's late write lands plain, even in a project that is still locked

**Where:**
- `worker-client.ts:717` keeps the empty file only until something sweeps it.
- `removeStaleTemp` (`:984-997`) removes every `worker-*` entry this client is not running, for ALL projects.
- `resumePending(projectId)` calls it first (`:384`), so the unlock of ANY project sweeps every project's empty files (`state.ts:2180` `resumeWorkerJobs`). The writable-open sweep also removes them.

**Probe PA (engine, stand-in worker that never answers):**
1. Project A's transcription is cut by a lock. The job ends after the bound, and the empty file stays.
2. Project B is locked and unlocked, and then `client.resumePending(B)` runs. A's empty file is gone.
3. The old job's late write (`mkdir -p out` plus two files) succeeds. `.tmp/worker-<id>/out/segments.json` and `transcript.vtt` are plain (0644) while A is LOCKED.
4. Nothing removes them until the next writable open.

**The real worker writes late (press point 6).** I started `ao_worker.app.make_server` in-process from a script in my scratchpad, with system Python and nothing installed. I registered one handler with a 4 s stage that has no cancel check, as `transcribe.py` has in `decode_audio`, `_load_model`, and `window_languages`/`flag_segments` after the last segment.
- The cancel was answered in 2 ms.
- The job was still `running` at the 2 s bound, and `cancelled` only at 3.7 s.
- Its write then failed with `NotADirectoryError` while the empty file was in place.
- With the empty file removed (as a sweep does), `segments.json` appeared plain.
- A handler whose work is a child tool (`sleep 30`) was cancelled within 4 ms.

So jobs whose work is a child tool are safe. The in-process transcriber is not, and its stage after the last segment (one language detection per 30 s window) can last minutes on a long recording.

**The same happens** with lock → unlock → lock of the SAME project, for any job that has no rerun under the same id: after ruling (A), that means OCR, viewing copies and captures.

**What a researcher would meet:** after locking interview A and opening project B, a plain transcript of A in `.tmp/` until the library is next opened writable.

**Options:**
- **(a)** A process-wide `unconfirmed` set, like `activeTemp`. Every `worker-*` sweep (`removeStaleTemp`, the writable-open sweep in `tmp-registry`) skips the names in it. A name is dropped from the set when a later GET (or `endForLock` continuing in the background) shows the worker job terminal, or when the process ends. The file is 0 bytes.
- **(b)** Sweeps skip zero-byte regular files named `worker-<uuid>` while the service runs.
- **(c)** Accept.

**Recommendation: (a).** It is small, and it states the rule ("the place is held until the worker says it stopped") where it acts. Add PA as a test.

### I-2 (Important, R50, the bound): the caller's abort first, then the lock, with a worker that does not answer the cancel. The job never ends and the key copy stays in memory.

- **Where:** `worker-client.ts:728-731`. The caller's cancel in `poll` is `await this.request("POST", …/cancel)`, with no signal and no timeout (unchanged from base). While that request hangs, the lock's stop is not looked at.
- **Probe PG:** caller aborts, the cancel hangs, then `lockProject`. 4.0 s after the lock, `submit` is still unsettled and `keys.size` is 1. Nothing is plain, because the folder went at the lock.
- My first run, which awaited the job, timed out at 120 s.
- **Fix:** give that request `AbortSignal.any([lockStop, AbortSignal.timeout(…)])`, or route the caller's cancel through `endForLock`'s bounded send. Add PG as a test.

### I-3 (Important, tests): ruling 2's check after `publish` (`worker-client.ts:678`) is covered by no test

- Mutations R9 (the line removed) and R5 (`unpublish` without `cancelForLock`) survive the whole engine file.
- The order is reachable: the lock lands after the LAST output has been sealed and before finish/`done`. With R9 the job writes `done` and its outputs stay published after the lock.
- **Probe PF** (lock in the copy seam's `after` hook for `ocr.pdf.txt`, which is the last output) passes at head and fails under R9. Add it as test 10d.

### M-1 (Minor): a lock and an unlock within the bound mean the transcription is not run again at that unlock

**Probe PB:**
1. Lock, then unlock 100 ms later.
2. The unlock's `resumePending` returns nothing, because the job is still claimed.
3. The job then ends cancelled/`PROJECT_LOCKED`, with its job kept and `stored: 0`.

It waits for the next unlock or launch, although the person is told "It runs again when the project is unlocked" (`transcriptions.ts:44`). Before FR-825 it ran on and was stored. This needs a worker that confirms slowly, which is what the real transcriber does (see I-1).

**Fix:** after the cancelled-locked line, if the project is unlocked again, resubmit (or have the service's unlock re-check once the claimed job ends).

### M-2 (Minor, R50): decrypting a large input goes on after the lock, holding the key copy

- **Where:** `worker-client.ts:598`. `copyFileAtomic` gets no stop.
- **Probe PC** (150 MB input, lock in the middle of decryption):
  - `lockProject` took 0.5 ms, and nothing was plain right after.
  - The job and its key copy lived 1174 ms past the lock, writing into a deleted file.
  - This is not bounded by `LOCK_CANCEL_BOUND_MS` and grows with the file. A multi-GB video means tens of seconds.
- **Fix:** pass `stop: lockStop` (FR-780).

### M-3 (Minor): a lock while the job is being sent, with the worker answering after the bound. The worker's job is never cancelled.

- **Probe PE:** the stand-in accepted the job late. `submit` had ended with `ProjectLockedError`, and `cancelAsks` was 0. The job runs unobserved.
- Its writes fail on the empty file only until a sweep (I-1).
- For `capture.download` the worker downloads the whole file.
- **Fix:** stop waiting at the bound, but let the POST finish in the background and cancel by the id when it arrives.

### M-4 (Minor, tests): "exactly one cancel" is not pinned for the order "caller's abort, then lock"

Mutations R3 (`endForLock` sends without checking `cancelSent`) and R4 (`poll` does not set `cancelSent`) survive. The code itself is right. Add a test in that order with a worker that answers.

### M-5 (Minor): Bulk Import has no empty file holding the folder's place and no synchronous stop of the unpacking

- **How plain files could come back:** `extract/zip.ts:290` awaits a recursive `mkdir` for each entry, after the per-entry signal check. If that mkdir is still queued in the threadpool when `cleanupAtLock` runs, it re-creates `batch-<id>/zip-n/…` (0700). The entry is then written plain until the unpacking answers. `removeLateUnpacking` removes it then.
- **The window** is at most one entry's write, and only in that race. This is by reading; I did not probe it.
- **Writes already open** go to deleted inodes, as for worker jobs.
- **Mutations that survive:**
  - B3: `cleanupAtLock` keeps the name in `activeTemp`, so a late unpacking would then leave the batch folder behind.
  - B4: the listener is not removed in `finally`.
  - B5: the listener is registered after `buildLookup`.
  - R15: the engine's `onLock` is not removed in `finally`. A later lock would then write a stray empty file `worker-<id>`.

### M-6 (Minor, for the fixer of ruling (A)): one other path also writes the lock line with the job kept

Not every lock line goes through `cancelForLock`.
- `:700`: the catch that converts a cut job's other errors, for example a lock during decryption. It calls `transition(…, LOCKED_CODE, true)` directly.
- `:686` does the same, but only for jobs with a finish step, where keeping the job is right.

If (A) is made only in `cancelForLock`, an OCR or viewing copy cut during its decryption still keeps its job and runs twice at the unlock.

### Notes (no weight)

- **Link capture's own transcription step and the CLI** (`link-capture.ts:425`, no finish step and no `about`): a job cut by a lock is lost both before and after this change. The capture shows "The source was saved, but the transcript could not be stored." (`:446`), because `ProjectLockedError` is not mapped. This is not new.
- **An unwritable folder:** if `rmSync` fails (on POSIX, a read-only subfolder the worker made), the error is swallowed and the empty file cannot be written. Nothing logs it, and `finally` does not retry while the worker is unconfirmed. This is theoretical on POSIX.

## Ruling (A): can it lose a job?

**No, not for any caller.** Callers of `submit` that pass no finish step, and what brings their job back after a lock:

| Caller | What brings the job back |
|---|---|
| `import/ocr.ts:244` (OCR) | The queue: `ProjectLockedError` becomes `PENDING` (`:280`), which is never recorded as a failure. The source's pending record stays, and `ocrQueueFor().resumePending` runs at the unlock (`state.ts:2213`). Service test 3f proves it. |
| `import/proxies.ts:323` (image and video viewing copies) | The same, through `isLockedRefusal` (`:375`) and `proxyQueueFor().resumePending`. |
| `capture/link-capture.ts:382` (`capture.download`) and `capture/profile-capture.ts:994` (listing) | The journal never reruns them anyway: `resumePending` fails them as INTERRUPTED (`worker-client.ts:416`). The person captures again. A capture ended by a lock is also normally ended by its own signal in the same turn, which is CANCELLED and not cancelled-locked. |
| `capture/link-capture.ts:425` (`runTranscription`: the capture's transcription step and the CLI's `transcribeSource`) | Nothing. The journal rerun (`prepare` → `transcriptions.rerun` returns `undefined`, since there is no `about.sourceId`) runs the whole transcription and stores nothing. So (A) drops only wasted work. The person transcribes the source again. |

Jobs with a finish step (the service's single transcription and the transcription list, `transcriptions.ts:172`) are not affected by (A).

`isPending` (`job-journal.ts:480`) needs `r.job !== undefined`, so a line without its job is neither resubmitted nor failed as UNRECOVERABLE. See M-6 for the second write path that (A) must cover.

## The four existing tests that were changed (press point 8)

- **`job-journal.test.ts`, R142:** follows from rulings 1 and 2. It now asserts the cancel, that nothing is published, that the key is dropped, and that the job runs once at the unlock. Under (A) the last part becomes "no rerun", because image.proxy has no finish step.
- **`transcription-jobs.test.ts`, I2:** "stored exactly once" (`versions() === 2`) is kept. Weakening ≥2 to "first cancelled + ≥1" follows from ruling 1.
- **`transcription-jobs.test.ts`, R466 M6:** it follows the rulings, and still checks "running, not waiting" and the jobs indicator after the unlock. What the person sees between the lock and the unlock (cancelled, with the PROJECT_LOCKED message) is no longer asserted. That is a small loss.
- **`server.test.ts`, helper:** a `try/catch` around the stand-in's write. Fair, because the real tool fails the same way.

All four still assert "stored exactly once" where they did before. None is a hidden weakening.

## Mutation table (each alone; engine file unless named)

| # | Mutation | Result |
|---|---|---|
| R1 | `onLock` registered after `cut.posted` (after decryption) | killed (9) |
| R2 | `endForLock` sets `cut.ended` even on time-out | killed (3) |
| R3 | `endForLock` always sends a cancel (no `cancelSent` guard) | **survived** (M-4) |
| R4 | `poll`'s caller-cancel does not set `cancelSent` | **survived** (M-4) |
| R5 | `unpublish` does not call `cancelForLock` | **survived**; killed by probe PF (I-3) |
| R6 | the lock stop taken for plain projects too | survived: equivalent (a plain project's stop never aborts) |
| R6+R17 | R6, plus `lockProject` aborts plain projects' stops | killed (6) |
| R7 | `cut.ended = true` right after the POST | killed (3) |
| R8 | the send bound ×10 | killed (3b) |
| R9 | the check after `publish` removed (`:678`) | **survived**; killed by probe PF (I-3) |
| R10 | `sleepUnless` ignores the lock | survived: equivalent at a 10 ms poll (the folder goes synchronously anyway) |
| R11 | `poll`'s GET not aborted by the lock | survived: same reason |
| R12 | the catch converts to locked despite the caller's abort | killed (8) |
| R13 | `onLock` does not set `cut.at` | killed (3, 3b, 9) |
| R14 | `endForLock` does not wait for the worker's end | killed (2a, 4, 5, 11) |
| R15 | `onLock` not removed in `finally` | **survived** (M-5) |
| R16 | the cut catch writes no cancelled-locked line | killed (9) |
| R17 | `lockProject` aborts plain projects' stops (engine file) | survived: equivalent, because of the engine's own guard |
| R17b | the same, Bulk file | killed (5b) |
| B3 | `cleanupAtLock` keeps the `activeTemp` name | **survived** (M-5) |
| B4 | the Bulk listener not removed in `finally` | **survived** (M-5) |
| B5 | the Bulk listener registered after `buildLookup` | **survived** (M-5) |
| B6 | the Bulk removal made asynchronous | killed (5) |

That is 23 mutations: 12 killed, and 11 survived, of which 4 are equivalent. 2 of the survivors are killed by my probe PF.

## Per press point

1. **Folder gone at `lockProject` and stays so.**
   - Listener order: correct. A lock before registration is caught at `:591` before decryption.
   - A pending lock aborts the stop when the lock is ASKED (`projects.ts:648`), not when it proceeds.
   - Decryption under way: the open handle writes into a deleted inode and the commit's rename fails. Nothing reappears (PC). The job lives on (M-2).
   - Two locks: harmless. Lock, unlock, lock: M-1. Publishing: I-3.
   - A throw inside a listener: none possible, because all three listeners catch.
   - Closed right after the lock: the line may stay "running", and it is pending at the next open. The folder had already gone.
   - The order that breaks "stays so" is I-1.
2. **The empty file in the folder's place:** it holds against `mkdir -p` (real worker: `NotADirectoryError`) and against handles already open. What removes it too early: I-1. The rerun reuses the same `worker-<id>` name, so an old worker job may write into the rerun's `out` while the project is unlocked.
3. **The bound:**
   - `lockProject` takes 0.5-2 ms, also with a 4 GiB sparse file held open in `in/` (PD: 2.1 ms).
   - Removal errors are swallowed.
   - Exactly one cancel in every order (code). The test gap is M-4.
   - A job being sent when the lock lands: M-3.
   - Unbounded path: I-2.
4. **Key (R50):** it lives for the bound plus whatever is left of the decryption (M-2). It is unbounded in I-2. It is zeroed on every other path. Only the path of the decrypted input stays in memory, not its bytes beyond stream chunks.
5. **Nothing published after the lock:**
   - Holds, including the order in PF.
   - Stored once at the unlock (I2 and 3f).
   - `.tmp` after the lock and unlock: empty files (I-1), and sealed duplicate outputs from the journal rerun of OCR and viewing copies (removed by (A)). The writable-open sweep removes both.
6. **Real worker:** see I-1. Child tools end in ms. In-process stages do not.
7. **Bulk:** M-5. Removed synchronously. There is no empty file in its place. Plain could reappear only through the queued-mkdir race, for one entry.
8. **Plain and unlocked projects untouched:** tests 1 and 6 and Bulk 5b, plus R6+R17. Changed tests: see above.
9. **Callers:**
   - Single transcription: cancelled with the "runs again when unlocked" message (but see M-1).
   - Transcription list: waits.
   - OCR and viewing copies: `PENDING`, not failed.
   - Captures: stopped by the lock.
   - Capture's transcription step: the "could not be stored" note, not new.
   - CLI: `ProjectLockedError`.
   - No unhandled rejection was found.
10. **Mutations:** table above.
11. **Windows (by reading):** `rmSync` fails with EBUSY/EPERM while the worker or ffmpeg holds files open, so the plain folder stays until they let go. The empty file cannot be created (EEXIST). `finally` then skips the removal when the worker is unconfirmed, and the next sweep retries. Bulk is the same. On Windows the "gone when the lock answers" promise does not hold for files in use.

## Runs (foreground, `nice -n 10`)

- `fr825-worker-lock.test.ts` 15/15 ×3.
- `fr825-bulk-lock.test.ts` 2/2 ×3.
- service `fr825-service-lock.test.ts` 7/7 ×3. Steady: 9 s, 4 s and 15 s.
- `worker-client.test.ts` 30 passed and 2 skipped.
- `job-journal.test.ts` 28/28.
- service `transcription-jobs.test.ts` 40/40.
- Both typechecks: clean.
- No OCR- or proxies-only test file exists in `packages/library`.
- `pnpm fetch-csl` was not run.

## Not checked

- The real transcriber with a model (no model here). The worker probe used its real `JobManager` with stand-in handlers.
- Windows.
- The Bulk queued-mkdir race (read only).
- The service's lock route with I-1's sweep (engine-level only).
- `server.test.ts` and `lock-mid-read.test.ts` (not run).

## Housekeeping

- Probe files `packages/library/src/fr825-review-probe.test.ts` and `fr825-review-probe2.test.ts`, and `services/media-worker/tests/test_fr825_review_probe.py`, were removed by name.
- A pytest attempt (it failed at import, because pytest's own environment lacks PIL) left `/tmp/pytest-of-root/pytest-246` and `-247`. Both held only my probe's folders and were removed by name. pytest re-pointed `/tmp/pytest-of-root/pytest-current`; it was left as it is.
- The scratch scripts are in my own scratchpad.
