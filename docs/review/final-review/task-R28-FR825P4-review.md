# Round 28, FR-825 point 4: the adversarial review

**Verdict: READY WITH FIXES.** The fixes are test-only; no product code needs to change.

Branch `fr-825-transcript-memory`, worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-825`, HEAD 4d157b3, base
4a42077. I read the whole diff (`r28full/FR825P4-rev-diff.txt`), the rulings (Rules for all four builders, Part 1), the judged
design and the builder's report. Logs are in
`/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28full/`, named
`FR825P4-rev-*.log`.

## 1. Does the change do what the design and the rulings say?

I went through section C step by step. Every step is built as written:

- C.1: `DEFAULTS` has `returnText: False`. Both texts are computed once with the same expressions. They are encoded strictly
  and the results discarded. Nothing is written: there is no `mkdir` and no file. The return carries `texts`, and the path
  without the flag is unchanged. The log line names counts only. The docstring has one developer sentence.
- C.2: `returnText` is in the `_bool` loop.
- C.3: the README row is updated.
- C.4:
  - N1 (`worker-client.ts:647`) is the only place where `inMemory` is decided, and only from `dataKey !== null`.
  - N2 (`:752`) touches the send only. `stored` and `job.params` are not changed.
  - N3 (`:799`) runs after the cancelled and failed throws and before `endIfCut`.
  - N4 (`:807`) runs after `endIfCut`.
  - N5 (`:829`) is inside the existing `try`, followed by `texts = undefined`.
  - N6 `takeTexts` (`:1349-1361`) follows steps 1 to 5. It deletes the texts first, returns undefined when none came, and
    fails `FAILED` when texts came that were not asked for. It also fails when the value is not a plain object or not
    exactly the set of asked names, and when a value is not a string. The pairs come from the allowlist, in its order.
  - N7 `sealTexts` (`:1367-1382`) runs, for each text: `mkdir`, `encryptBytes`, `writeFileAtomic` with mode 0600, `fill(0)`
    in a `finally`, `written.push`, then the seam.
  - The imports and the head comment are as the design says.
- C.5: the stand-ins are built. `capture/testing.ts` keeps its default path: the two texts are byte-identical to the old
  `JSON.stringify(segments)` and VTT string.
- Section "Unchanged on purpose": no other engine file changed. Nothing under `apps/` or `packages/ui` changed.

The rulings, point by point:

- Q1 (a): encrypted projects only. Built.
- Q2 (a) and Q5 (a): nothing extra was built.
- Q3 (a): the job fails `FAILED`; test 35 shows it.
- Q4 (a): the fallback publishes the files; test 36 shows it.
- Q6 (a): the in-memory mode is opt-in (`textInMemory`).
- Q7: this is the coordinator's paper.
- R-1: I checked the builder's reading of `jobs.py`. `_run` at :286-329 logs ids, exception class names and codes only, and
  the INTERNAL error text is `f"{type(e).__name__} in {job.type}"` (:309). A `UnicodeEncodeError`, whose `repr` would hold
  the whole text, is therefore never put into an error or a log. The R-1 test is present in `test_api.py`.
- R-2: the virtual environment exists and is ignored by git.
- No sentence a person sees was added. No schema change was made.
- The commits carry only the given trailers. The diff names no model.

Section E: every test E1 to E15 and P1 to P6 is present, with the design's assertions or stricter ones. I checked the
builder's eight named deviations, and each is harmless:

- **1. Test 32 (E5).** A lock in the stand-in's GET handler aborts the poll's fetch, because `request` is given `lockStop`
  (`:916`). The answer then never reaches `takeTexts`, so the design's E5 could not tell the order apart. The lock in
  `onProgress(1)` does: my mutation O1, which removes the `endIfCut` before the write, fails it. The design's own moment is
  B3, which is listed as FR-863.
- **2 and 3. Tests 31 and E14.** Inside the work folder, the lock's `holdPlace` (or the destruction's set-aside) removes
  everything at once, so M5 and M6 would be invisible there. Publishing outside the work folder is what a capture does
  (`link-capture.ts:429`), and it lies inside `.tmp`, so `outputInWork` holds. The planted folder is the only way to make
  sealing from memory fail after a lock.
- **4. Test 40.** The crash model leaves the same state that a crash before the store leaves: the job is recorded `running`
  and a leftover `worker-<uuid>` folder holds sealed files only.
- **5. Test 29.** Its change sits in its own test-only commit. It now catches M8 by an assertion.
- **6. P3.** The extra assertion `not out.exists()` only makes the test stricter.
- **7. Test 33.** It also lets the audit files and the index change. The store audit entry and the versions are asserted
  separately (`stores` is empty, `versionsOf` is empty). `escape.txt` is searched for under the whole test folder, `.tmp`
  included.
- **8. The fr834 stand-in.** It gained `texts` but writes files as before unless it is asked for text.

I found one change the report does not name: `StandInModel` and `run_job` in `test_transcribe_cancel.py` gained the `texts`
and `params` keywords. This is a helper change and harmless; the existing tests' defaults are unchanged.

## 2. Findings

### F1. Important (test only): nothing pins that the new `FAILED` guard (N4) applies only to a job that was asked for text

- **What is wrong.** N4 at `worker-client.ts:807` reads
  `if (inMemory && !texts && (await walkFiles(outDir).catch(() => [])).length === 0) throw new WorkerJobError("FAILED", ...)`.
  The `inMemory &&` part is what keeps every other job as before. Those jobs are a plain project's transcription, OCR, the
  viewing copies and the captures; for them, an answer of `done` with an empty output stays `done`, as at the base.
- **The mutation.** My mutation O5 drops `inMemory &&`. No test fails. I ran `fr825-worker-lock.test.ts` (55 passed),
  `worker-client.test.ts` (32 passed), `capture/download-run.test.ts` (37), `capture/link-capture.test.ts` (72) and
  `capture/profile-capture.test.ts` (69), all under O5. Logs: `FR825P4-rev-O5.log` and `FR825P4-rev-O5-*.log`.
- **The probe.** `packages/library/src/zz-probe-FR825P4-1.test.ts` (now removed) has three cases:
  - (1) a plain project's transcription answered `done` with an empty output;
  - (2) an encrypted project's `capture.download` answered `done` with an empty output;
  - (3) the fallback, described below.

  Cases 1 and 2 pass on the branch (`FR825P4-rev-probe1.log`). Under O5 both fail with `WorkerJobError: the job failed`
  (`FR825P4-rev-probe1-O5.log`). So a capture that downloaded nothing would fail without any test noticing, for example a
  download whose archive file says that everything is already there. That is one of the things that must never happen,
  item (e): "a link capture that now fails". The product code is correct today; the guard has no test.
- **What a fix must do.** Add a test (cases 1 and 2 of the probe are enough) in the "FR-825 point 4" describe or in
  `worker-client.test.ts`. A plain project's transcription and a job of another type in an encrypted project, each answered
  `done` with an empty output, both resolve with `files` equal to `[]` and are recorded `done`. Test code only.

### F2. Minor (test, or paper only): mutation M3 is not caught, and the design's claim that P2 catches it does not hold

- **The mutation.** M3 returns the texts before the last `check_cancelled` (`transcribe.py:255`). It leaves
  `test_transcribe_cancel.py` at 10 passed (`FR825P4-rev-M3.log`).
- **Why it is harmless today.** The transcription manager is `JobManager(HANDLERS)` with `cancel_after_return=True`
  (`app.py:254`, `jobs.py:207`), and `jobs.py:292` turns a handler that returns after a cancel into `cancelled` with no
  result. The flag is pinned by `test_tools.py:1058`. So the builder's account holds: no caller can see M3 today.
- **What a fix would do.** Either correct the design's section F claim (paper only), or add a P2 variant that runs the
  handler on a `JobManager(..., cancel_after_return=False)` and asserts that the cancel is seen before any text is returned.
  That would be a test change only.

### F3. Minor (test only): three small guards of N6 and N7 have no test

- **The mutations.** None of these fails a test (`FR825P4-rev-O3.log`, `-O4.log`, `-O6.log`):
  - O3 removes `plain.fill(0)` (`:1376`). This is the design's H5: the byte buffer is zeroed.
  - O6 changes the sealed file's mode from 0600 to 0644 (`:1374`).
  - O4 removes `delete state.result.texts` (`:1351`) on its own. M13, which also copies the result into `meta`, is caught
    by test 38.
- **Why this is Minor.** All three concern bytes that are already sealed, or the engine's own memory. None of them reaches
  the never-list.
- **What a fix could do.** A test could assert the mode of each sealed file (0600) in test 28, as test 1 does for the input
  copy. The zeroing and the `delete` are hard to observe from a test; listing them is enough.

### F4. Minor (test only): in test 32 the "at the lock" look is taken concurrently

- **The evidence.** Test 32 starts `plainFiles` inside `onProgress(1)` with `void ... .then(...)` (diff lines 425-428). The
  walk runs while the job goes on, so it does not show the state at the instant of the lock.
- **Why it is harmless.** It cannot pass because of what it is meant to see. Nothing plain is ever written on this path,
  and the test's real guard, `atSeams` equal to `[]`, is deterministic and caught O1.
- **What a fix could do.** Await the walk inside a seam, or drop the `atLock` assertion. Test code only.

### Shown harmless (no finding)

- **O8.** `written.push` moved after the seam is not caught. In production nothing runs between the sealed write and the
  push but the test-only seam, so the two orders are the same.
- **O13.** Deciding `inMemory` by `job.inputEncrypted` instead of by the project's key is not caught. It is the same in
  practice, because an encrypted project refuses linked files (`repo/sources.ts:610`), so every recording in an encrypted
  project is sealed.
- **Probe case 3.** An encrypted transcription whose worker both writes its files and hands the texts over (the fallback):
  the texts are sealed, the plain files lie in `out/` only until `finally`, as ruled in Q4 (a), and nothing plain is left
  after `submit` (`FR825P4-rev-probe1.log`).

## 3. Attacks: what I tried and what I saw (none reached the never-list)

- **(a) A plain copy on disk.**
  - The worker writes nothing with the flag. The R-1 test shows it, and M1 is caught by P1 and by the R-1 test.
  - The engine writes only `sealTexts` output, which is sealed. M7 is caught by six tests.
  - A lock or a destruction during the sealing removes or shreds only sealed files (tests 31 and E14).
  - A crash at any step leaves sealed files only (test 40).
  - The input copy is decision 38, not this change.
- **(b) One of the two files stored without the other.** `takeTexts` demands the exact set (M10 is caught by test 34; under
  M10 the job succeeded with one file). `sealTexts` returns only after both files are written, and `storeTranscript` runs
  once on `files`. A failed second write ends the job before `finish`, and nothing is stored.
- **(c) A transcript stored twice, or lost though the job reads `done`.**
  - The texts are sealed once inside the one guarded write, and nothing is retried from memory.
  - N4 prevents a `done` with nothing (M14a and M14b are caught by test 35).
  - The second store after a crash between the commit and the `done` line is FR-864, which is not widened.
  - A capture's `done` before its own store is as at the base.
- **(d) The words in a journal, log, error, audit entry or answer.**
  - `meta` is built from `state.result.meta` only (`:837`), and M13 is caught by test 38.
  - The errors are the fixed "the job failed".
  - `request` errors quote `err.message` from fetch, never the body (`:956`).
  - The worker's INTERNAL error and logs name the class only (`jobs.py:309-310`).
  - `log_message` logs the method and the path.
  - The only other readers of a worker job's answer, `endForLock` and the tail, read `status` alone (`:1022-1029`,
    `:1059-1062`).
- **(e) Another kind of job behaving differently.** A plain project sends no flag (test 29; M8 is caught). An answer with
  texts that were not asked for fails (test 37). Other job types never get the flag. The one unpinned guard is F1.
- **(f) A job pending for ever or rerun at every launch.**
  - A malformed answer or an empty answer ends `FAILED`.
  - A lock that cuts it ends it cancelled-locked and kept, and the rerun at the unlock ends it.
  - A worker crash leaves the job pending, as at the base.
- **The worker's whole surface.** I grepped every `/jobs` request in `packages` and `apps`. Only `worker-client.ts` talks to
  the media worker's job routes, and no service route forwards a worker answer.

I found no sequence that reaches the never-list, so there is no Critical finding.

## 4. The tests themselves

- Each new test asserts what its name says.
- The waits are `until(...)` polls on observable state, with no sleeps. No test depends on the order of files in a folder:
  the walks are sorted or compared as sets.
- Every seam is reset: `publishSeams.afterFile` in the describe's `afterEach` (fr825), in the file's `afterEach` (fr834) and
  in `onTestFinished` (link capture); `shredSeams.failFor` in the fr834 `afterEach`.
- Every worker and client is closed through `closers`. Test 40 closes its first client itself and reassigns `lib`, `repo`
  and `db`; the file's `afterEach` then closes the new ones.
- The weaker points are F4 (a concurrent walk in test 32) and P5's 202 case, which leaves a real transcription job on the
  test worker. That job fails quickly on a missing input, and the worker fixture shuts it down.

## 5. The runs (each in the foreground, alone, at `nice -n 10`; no time-out, nothing run twice)

| File | Result | Duration | Slowest test |
| --- | --- | --- | --- |
| `services/media-worker/tests/test_transcribe_cancel.py` (`-m "not slow"`) | 10 passed | 0.25 s | `test_uncancelled_stand_in_writes_its_outputs`, 0.07 s |
| `services/media-worker/tests/test_api.py` (`-m "not slow"`) | 33 passed | 25.4 s | `test_refuses_when_no_token_arrives_in_time`, 10.04 s |
| `src/fr825-worker-lock.test.ts` | 55 passed | 74.4 s | "25c. (R866 2) a lock while the job is being sent ...", 5.15 s |
| `src/fr834-destroy-ends-jobs.test.ts` | 28 passed | 31.1 s | "13. a job held in its finish step ...", 4.1 s |
| `src/capture/link-capture.test.ts` | 72 passed | 18.1 s | "I7/M5: 'public' only for a post the platform marks public ...", 0.89 s |
| `src/capture/testing.test.ts` | 6 passed | 1.0 s | "without ffmpeg a download in better quality is refused ...", 0.46 s |
| `pnpm --filter @ao/library typecheck` | exit 0 | | |

While O5 was applied I also ran `worker-client.test.ts` (32 passed, 12 s), `capture/download-run.test.ts` (37 passed) and
`capture/profile-capture.test.ts` (69 passed). I did not run `repo/lock-mid-read.test.ts` (see Q3).

## 6. Mutation table

Each mutation was made alone in the product file, the named test file was run, and the file was restored with
`git checkout --`. Engine runs used `-t "FR-825 point 4"` of the named file unless the file is named in full.

| # | Mutation | Test file run | Caught? | By |
| --- | --- | --- | --- | --- |
| M1 | `transcribe.py`: write the files as well as returning the texts | test_transcribe_cancel.py, test_api.py | caught | P1 (`assert not out.exists()`); the R-1 test (word found on disk) |
| M2 | no strict encode | test_transcribe_cancel.py | caught | P3 (`done` instead of `failed`) |
| M3 | texts returned before the last `check_cancelled` | test_transcribe_cancel.py | **NOT caught** | F2 (harmless: `jobs.py:292`) |
| M4 | `returnText` out of the `_bool` loop | test_api.py | caught | P5 |
| M5 | `sealTexts` outside the `try` | fr825 | caught | test 31 (`['segments.json']` left) |
| M6 | `sealTexts` without `written.push` | fr825, fr834 | caught | test 31; E14 (the shred seam never saw the file) |
| M7 | `sealTexts` writes `plain` instead of `sealed` | fr825 | caught | tests 28, 30, 31, 38, 39, 40 |
| M8 | N1: `inMemory` for every project | fr825 | caught | tests 29, 37 (`returnText` sent) |
| M9 | the flag added to `stored` (the journal) | fr825 | caught | test 28 (d) |
| M10 | N6 accepts any subset of the names | fr825 | caught | test 34 (the job succeeded with one file) |
| M11 | N6: both names required, extra keys allowed, iterating `Object.keys(raw)` | fr825 | caught | test 33 ("a third key") |
| M12 | N6 skips a non-string | fr825 | caught | test 33 ("a number as a value") |
| M13 | `texts` not deleted, and copied into `meta` | fr825 | caught | test 38 |
| M14a | N4 removed | fr825 | caught | test 35 |
| M14b | N4 throws `WorkerUnavailableError` | fr825 | caught | test 35 |
| M15 | N6 step 3 removed (texts that were not asked for are accepted) | fr825 | caught | test 37 |
| M16 | `Buffer.from(text, "latin1")` | fr825 | caught | test 30 |
| M17 | the worker keeps a finished job after the GET | test_api.py | caught | P6 |
| O1 | the `endIfCut` between `takeTexts` and the write removed | fr825 | caught | test 32 (`[[], []]` seams) |
| O3 | `plain.fill(0)` removed | fr825 | **NOT caught** | F3 |
| O4 | `delete state.result.texts` removed on its own | fr825 | **NOT caught** | F3 |
| O5 | N4 without `inMemory &&` (applies to every job) | fr825 (all), worker-client, download-run, link-capture, profile-capture | **NOT caught** | F1; the probe catches it |
| O6 | the sealed files' mode 0644 instead of 0600 | fr825 | **NOT caught** | F3 |
| O7 | the check before `finish` (`:836`) removed | fr825, fr834 | caught | E14 (fr834) |
| O8 | `written.push` after the seam | fr825, fr834 | not caught | harmless (the same in production) |
| O9 | the catch cleans up only after a destruction, not a lock | fr825 | caught | test 31 |
| O11 | N4 without the files check (an older worker that writes files fails) | fr825 | caught | test 36 |
| O13 | `inMemory` decided by `job.inputEncrypted` | fr825, link-capture | not caught | the same in practice (`repo/sources.ts:610`) |

## 7. Questions for the coordinator

- **Q1. F1: the missing test for N4's scope.**
  - (a) A test-only commit on this branch before the join (cases 1 and 2 of my probe).
  - (b) Add it at the join.
  - (c) List it.

  **Recommendation: (a).** It is a few lines, and it pins item (e) of the never-list for captures.
- **Q2. F2: M3.**
  - (a) Correct the design's section F on paper ("caught by `jobs.py:292`, pinned by `test_tools.py:1058`"), with no test.
  - (b) Add a P2 variant on a `JobManager(cancel_after_return=False)`, so that the handler's own order is pinned.

  **Recommendation: (b).** It is cheap and does not rest on a manager flag that another change could turn off.
- **Q3. `repo/lock-mid-read.test.ts` was not run to its end by the builder.** I did not run it either: it calls neither
  `submit` nor the capture stand-in, and on this machine it ran past ten minutes under contention.
  - (a) Run it once, alone, at the join.
  - (b) Leave it out, since it does not touch the changed path.

  **Recommendation: (a).**
- **Q4. F3: the zeroing, the `delete` and the mode of the sealed files are untested.**
  - (a) Add the mode assertion (0600) to test 28 and list the other two.
  - (b) Leave all three.

  **Recommendation: (a).**

## 8. State at the end

- The probe `packages/library/src/zz-probe-FR825P4-1.test.ts` was removed by its exact name.
- Every mutated file was restored with `git checkout --`.
- `git -C /home/user/AlexandrineOxiana/.claude/worktrees/fr-825 status --short` is empty, and HEAD is 4d157b3.
- I committed nothing.
- In the scratch folder I created `FR825P4-rev-*.log`, `FR825P4-rev-diff.txt` and the helper `FR825P4-rev-mut.py`. The
  helper was not used, and I removed it by its exact name; the logs and the diff stay.
