# FR-834 — fix round after the adversarial review (Ruling R891): report

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-834`, branch `fr-834-destroy-ends-jobs`, from 915df41. Not pushed.

**Status: DONE_WITH_CONCERNS.** Head **633be2e** `fix(library): nothing is overwritten under a running job, and a job cut by a destruction never stores (FR-834 review)` (one commit). `git status --short` is empty.

Diff 915df41..633be2e: product `destroy-jobs.ts` (+75/−34), `worker-client.ts` (+13/−1), `import/ocr.ts` (+2), `import/proxies.ts` (+2). Tests: a new file `packages/library/src/fr834-review-fix.test.ts` (13 tests), one new test in `apps/library-service/src/fr834-service-destroy.test.ts`, and the changed lines of `fr834-destroy-ends-jobs.test.ts` listed below. No new dependency. The lockfile, the Python worker and `docs/` are unchanged. No new sentence a person reads.

## What was built, per ruling (file:line at 633be2e)

### 1. Nothing is overwritten under work that is still running; work that was cut never stores
- **The overwrite, in one place.** `destroy-jobs.ts:164` `destroyAside(j)` overwrites and removes what a job or item set aside, at most once (`j.shred`). It also frees a queue folder's empty file and name once the item has ended (as before). It resolves the job's `shredded` promise (`:49`, `:73`).
- **(b) At the bound** (`endJobsOn`, `:204`): all hits are ended together and waited for at most `boundMs` together, as before. Then:
  - a job or item that has ended has its folder overwritten now (`:216`);
  - one that has not ended keeps its folder aside, name held. That folder is overwritten when the job ends: `void j.done.then(() => destroyAside(j))`, by the registry and not by the job's own plain removal.
- **(c) After a change that went through** (`endDestruction`, `:230-234`): the jobs not yet ended are waited for together, at most ONE more bound in all (`within(Promise.all(...), boundMs)`). Then what any of them set aside is overwritten and removed, whether it ended or not. A successful `destroyRaw` therefore returns with every covered folder overwritten and gone. Only the empty file of a job still running stays, as before.
- **(d) After a failure:** no wait, and no overwrite under a job still running. Each such folder is overwritten when its job ends. The refusal is lifted, and the records are told as before (unchanged code below `:234`).
- **(a) The check before the call.**
  - Worker job: `worker-client.ts:815` `if (endedBy()) await unpublish();`. This line existed already and sits right before the finish step: between it and `await job.finish(result)` (`:820`) there is only synchronous code. I added a comment to it and no new code. A cut job therefore never calls `job.finish`; it ends `JobEndedByDestructionError` through `unpublish`.
  - Queue items: `import/ocr.ts:261-262` and `import/proxies.ts:353-354`. Right before the store: `if (held.signal.aborted) return { …PENDING }`.
- **(e)** A finish step or store that began before the cut and returns normally ends as before (`done`, or the item's result stored). Its bytes are intact, because nothing is overwritten under it.
- **One addition the ruling does not spell out (see NEEDS A RULING 1).** Ruling (b) says to overwrite at the bound only what has ended. A worker job cut while it polls (or sends) a worker that has not confirmed the cancel ends at its OWN deadline: `cut.at + bound`, the same bound, a few milliseconds after the destruction's timer. Without help, which of the two comes first is a race.
  - When the job lost that race, test 10a failed: after a failed destruction the job had not settled and its folder was not yet overwritten.
  - So `endJobsOn` waits for such a job's end, at most one more bound (`destroy-jobs.ts:215`).
  - That wait applies only to a worker job outside a step that reads its folder. The job marks itself `busy` when it enters publishing and its finish step (`worker-client.ts:793`, `JobHandle.busy`, `destroy-jobs.ts:122`). A queue item is never waited for this way.
  - In practice the extra wait is a few milliseconds.

### 2. A folder that cannot be moved aside is left to the destruction
- `worker-client.ts:691-699`: `onDestroy` records `leftInPlace` when `setAsideAndHold` could not move the folder, that is, when it returns the path itself.
- `worker-client.ts:859-863` (the job's `finally`): such a folder is no longer removed plainly. The job leaves it to the destruction, which overwrites it in place under rule 1's timing and then puts the empty file there (`destroyAside`).
  - Once that is done (`ending.shredded`), the place is released with `releasePlace` if the worker confirmed the job ended.
  - If the worker did not confirm, the FR-825 tail starts as at a lock and releases the place when the worker confirms.
- A queue item's `finally` already left a cut folder to the destruction (`ocr.ts:297`, `proxies.ts:395`). Unchanged.
- **Correction to the earlier report** (`task-FR834-report.md`, ruling 4, "if the rename fails it shreds in place"): at 915df41 it did NOT. When the worker confirmed the cancel, the job's own `finally` removed the folder plainly before the destruction reached it (review M-1, probe PB1). From 633be2e on, it is overwritten in place (test PB1).

### 3. Tests the review asked for (no product change was needed; each passes on 915df41)
- N22: a service test. The ended transcription shows "stopped, nothing saved" while the destruction is still at its seam, before it returns.
- N9: the record is ended before the refusal is lifted.
- N11: three queue items stuck in the write queue cost one bound in all.
- N25: the queue folder's empty file stays while its item runs and goes when it ends.

## Tests (new file `packages/library/src/fr834-review-fix.test.ts`, 13; service file +1)
The file wraps `node:fs`'s `renameSync`, the queues' stores (`addOcrAsset`, `addProxyAsset`) and the journal's `claimJobRecord` with pass-through mocks; a hook is set only by the test that needs it. It is a separate file so that the existing file's module graph stays unmocked. Hard links taken beforehand are read as zeros over their full length.

| test | what it shows | on 915df41 (product unchanged) |
|---|---|---|
| W1 (PA1, worker) | finish step opened the transcript, read 8 bytes, reads the rest after the bound; change FAILS (seam): stored transcript byte-identical to the worker's (no zero), record `done`, folder overwritten and gone once the job ended | **failed** (`kept.equals(made)` false: zeros read) |
| W2 (worker) | SUCCESS without derived files; finish step enters its store 300 ms after the change: store refused, nothing stored, job settled and folder overwritten and gone when `destroyRaw` returns | **failed** (job not settled at return) |
| W3 (worker) | cut after the last published file, before the finish step: `job.finish` never called (spy) | passed (guard: the existing check at `worker-client.ts:815`); killed by removing that check |
| F (worker) | FAILED destruction, job in a finish step that does not return: the folder is NOT overwritten after `destroyRaw` returned (links intact; < 2 bounds − 200 ms), IS once the job ends | **failed** (overwritten at the bound) |
| N (worker) | SUCCESS with two jobs in finish steps that never return + one polling a worker that never answers: `destroyRaw` returns between 2 bounds − 50 ms and 2 bounds + 1 s (measured, with the test's own race at 3 bounds + 2 s so a hang fails by assertion); folders overwritten; only the two empty files left | **failed** (2046 ms < 2 bounds: no second wait) |
| Q1 (PA1, OCR) | store opened the text, read 8 bytes, reads the rest after the bound; change FAILS: stored text byte-identical, result ok, folder overwritten and gone once the item ended | **failed** (zeros read) |
| Q2 (OCR) | SUCCESS; store enters the write queue 300 ms after the change: refused, nothing stored, PENDING, folder and empty file gone when `destroyRaw` returns | **failed** (empty file still there at return) |
| Q3 ocr / Q3 proxy | an item cut before its store never calls it (store spy = 0), PENDING, nothing under `.tmp` | **failed** both (store called once) |
| PB1 (rule 2) | `renameSync` fails with EPERM for the job's folder, worker confirms: links read zeros when `destroyRaw` returned; place released after | **failed** (links intact) |
| N9 (rule 3) | at the moment the journal claims the ended job's `cancelled` line, the refusal still stands; a resubmission (with `transcriptionRerun`, a second recording in the source) fired the moment the refusal lifts prepares nothing and starts nothing; no re-offer; journal `cancelled CANCELLED` | passed (guard; no product change, as the ruling expected) |
| N11 (rule 3) | one OCR, one proxy and one OCR item, each store waiting behind a held write-queue turn: the destruction reaches its change after one bound (≥ bound − 50, < 2 bounds − 200) and returns < 2 bounds | passed (guard) |
| N25 (rule 3) | SUCCESS with an OCR item whose store does not return: at return the folder is overwritten, the queue folder's empty file is there and held; gone once the item ends | passed (guard) |
| service: R891 3 (M-2) | `GET …/transcription` from the seam (job ended, destruction not returned): `cancelled`, CANCELLED "The transcription was stopped before it finished. Nothing was saved." | passed (guard) |

## Changed lines of tests added in d1053bb..915df41 (`fr834-destroy-ends-jobs.test.ts`; no test that existed at d1053bb changed)
- **Test 13** pinned the old rule (the folder overwritten at the bound while the finish step runs, and the destruction returning within one bound).
  - :763, the name: "…the destruction waits no longer than the bound for it; …" → "…the destruction waits for it no longer than two bounds in all (R891 1); …".
  - :786 `expect(Date.now() - t0).toBeLessThan(2 * LOCK_CANCEL_BOUND_MS - 200);` → `const took = Date.now() - t0;` + `expect(took).toBeGreaterThanOrEqual(2 * LOCK_CANCEL_BOUND_MS - 50);` + `expect(took).toBeLessThan(2 * LOCK_CANCEL_BOUND_MS + 1_000);`. The new rule waits one more bound after a success. The lower limit is new, and the overwrite assertion (:789) is kept unchanged.
- **ocr (iii) / proxy (iii)** pinned the old rule too (the folder of an item whose store waits in the write queue overwritten at the bound). The brief did not name them. They are changed to the new rule:
  - :948, the name: "the folder overwritten within the bound, before the change; …" → "the folder is not overwritten under the waiting item (R891 1), and is once it has ended; …".
  - :966, a comment: "Before the change: the waiting item's folder is already overwritten." → "At the bound the item (its store waiting) has not ended: its folder is not overwritten under it (R891 1)."
  - :975 `expect(seen).toEqual(links.map(() => true));` → `expect(seen).toEqual(links.map(() => false));` and, new, :976 `expect(await overwritten(links)).toEqual(links.map(() => true));`. The overwrite is still required by the time `destroyRaw` returns. `< 2 × bound` and "nothing under .tmp" are kept.
- Nothing else in that file changed. Test 10a needed no change once the wait of ruling 1's addition was in.

## Mutations (each alone, restored with `git -C <worktree> checkout -- <file>`; new file unless named)
| # | mutation | result |
|---|---|---|
| MF1 | the check before `job.finish` removed (`worker-client.ts:815`) | killed: W3 (`toBeInstanceOf(JobEndedByDestructionError)`, the job went on to `done`) |
| MF2a / MF2b | the check before the store removed (OCR / proxy) | killed: Q3 ocr / Q3 proxy (store spy 1) |
| MF3 | a not-ended folder overwritten at the bound again | killed: W1, F, Q1 |
| MF4 | the wait after a success removed | killed: W2, N, Q2 |
| MF5 | the wait after a success unbounded | killed: N by its own race ("still waiting"); N25 also by the test time-out |
| MF6 | the wait made after a FAILED destruction too | killed: **F** (4018 ms, not < 2 bounds − 200) |
| MF7 | overwritten under a running job after a failed destruction | killed: F (links not intact) |
| MF8 | the success wait multiplied per job still running | killed: N (6081 ms) |
| MF9 | the `finally` removes plainly again when the move aside failed | killed: PB1 |
| N9 | refusal lifted before the record is ended | killed: N9 (`refusedAtEnd` false) |
| N11 | the bound multiplied by the number of hits | killed: N11 (6006 ms), N |
| N22 | service: the destruction branch of `failed()` removed | killed: service R891 3 (shows queued/waiting) |
| N25 | the queue folder's empty file freed at once | killed: N25 |
| MF10 (own) | the extra wait for a job outside a folder-reading step removed (`destroy-jobs.ts:215`) | **survived this run**. It is caught only by a race: test 10a failed this way once (before the line existed) and passed once under the mutation. See NEEDS A RULING 1. |
| MF11 (own) | `busy` never set | killed: F, N |

## Timing of a destruction (B = LOCK_CANCEL_BOUND_MS = 2 s)
- **No job on its files:** as before. `endJobsOn` has no hits, and `endDestruction` skips the wait (`d.ended` is empty): no timer. The retention files pass unedited.
- **Jobs that end** (the worker confirms the cancel): as soon as they end, typically about 100–200 ms. Example: tests 4–9 in 120–330 ms.
- **A worker that never answers or does not confirm:** about B. The job ends at its own deadline and the destruction waits those few milliseconds (tests 3 and 12: about 2.1–2.2 s).
- **A job that never ends** (finish step or store that does not return):
  - after a success: about 2B (tests 13 and N: 4.1–4.2 s), then its folder is overwritten regardless;
  - after a failure: about B, no second wait (test F), and the folder is overwritten when the job ends.
- **Several items stuck:** one bound in all (N11: about 2.25 s).

## NEEDS A RULING
1. **The wait for a job that ends at its own deadline** (`destroy-jobs.ts:215`).
   - What the ruling says: at the bound, overwrite only what has ended (or whose worker confirmed).
   - What I found: a worker job cut while it polls a worker that does not confirm ends at `cut.at + B`. That is the same bound, a few milliseconds after the destruction's own timer (`endForLock`, `worker-client.ts` about :1030).
     - Taken literally, the folder of such a job is then overwritten a few milliseconds after the bound.
     - After a failed destruction, that means after `destroyRaw` may already have returned.
     - Its promise may also settle only after that. Test 10a, written at 915df41, asserts both at the return, and failed once that way.
   - Built: for a worker job outside its publishing and finish steps (`busy`), the destruction waits for that end, at most one more bound. In practice this costs milliseconds. A job IN those steps, and a queue item, are not waited for at the bound.
   - Options:
     - (a) as built;
     - (b) the letter: no such wait, and test 10a's settle and overwrite assertions become "eventually" (a weakening);
     - (c) have the job's own deadline for a destruction cut end slightly before the destruction's timer.
   - Recommendation: (a). The only cost is that a hung job outside those steps (which should not happen) can make the destruction wait up to 2B before its change. MF10 is caught only by a race, so a test that pins it deterministically would need a timing seam.
2. **An overwrite that fails AFTER a successful change** (the success's overwrite of a folder whose job had not ended, `destroy-jobs.ts:234`) is swallowed. The change and its certificate stand. Throwing there would report a committed destruction as failed. This is the same family as PA5, which is listed with FR-837. Recommendation: list it with FR-837.

## Uncertain
- W2 and Q2 use a 300 ms pause inside the test's own finish step or store ("enters its store only after the change"). It is a model of a slow store, not a wait for a resting state. Their key assertion (settled and gone at return) does not depend on it beyond being under one bound.
- Under rule (c), a destruction that succeeds with a job still in its finish step overwrites that folder regardless after the extra bound, which can be while the finish step reads it. The finish step's store is then refused (the parent is destroyed), so nothing damaged is stored. Its journal ends `JobEndedByDestructionError` if the store throws, or `done` if the finish step returns without storing.

## Runs (each alone, foreground, `nice -n 10`, `NODE_OPTIONS=--use-openssl-ca`, the package's own time-outs; slowest test in brackets)
- `@ao/library` `src/fr834-destroy-ends-jobs.test.ts`: 27/27 three times (30.7 s, 30.8 s, 31.4 s), steady. Slowest: 13, 4.1 s. That test lengthened from about 2.1 s to about 4.1 s by the new rule; it is still under a third of the 30 s time-out.
- `src/fr834-review-fix.test.ts` (new): 13/13 three times (25.7 s, 25.7 s, 25.6 s), steady. Slowest: N, 4.2 s.
- `src/fr825-worker-lock.test.ts`: 42/42, 73.1 s (slowest 25c, 5.2 s).
- `src/import/bulk/fr825-bulk-lock.test.ts`: 6/6 (slowest 5, 3.5 s).
- `src/worker-client.test.ts`: 30 passed, 2 skipped (slowest "rejects and kills the worker when it is not ready in time", 1.2 s).
- `src/job-journal.test.ts`: 28/28 (slowest "updateJobRecords compacts a mostly superseded journal in its own turn", 12.9 s; unrelated to this change).
- `src/retention.test.ts`: 23/23 (slowest R94 restore, 0.28 s).
- `src/retention-plan-stale.test.ts`: 14/14 (0.30 s).
- `src/retention-plan-review.test.ts`: 5/5 (0.25 s).
- `src/retention-ocr-pending.test.ts`: 5/5 (0.17 s).
- `src/repo/destroy-rule.test.ts`: 10/10 (2 ms).
- The OCR and viewing-copy queues have no test file of their own (searched by name: only `retention-ocr-pending`). The files that drive them all passed:
  - `src/import/queues-closed.test.ts` 2/2 (0.13 s);
  - `src/import/attach.test.ts` 82/82 (1.6 s);
  - `src/service-support.test.ts` 31/31 (0.6 s);
  - `src/job-journal-paths.test.ts` 26/26 (0.17 s);
  - `src/repo/lock-guards.test.ts` 7/7 (0.25 s).
- `@ao/library-service` `src/fr834-service-destroy.test.ts`: 2/2 (slowest the original test, 0.7 s).
- `src/fr825-service-lock.test.ts`: 8/8 (slowest 3g, 4.4 s).
- `pnpm --filter @ao/library typecheck` and `--filter @ao/library-service typecheck`: clean.
- `git status --short`: empty.

## Permission refusals
None. Every run was in the foreground. The mutation helper `mutate.py` and the run helper `run.sh` are in my scratchpad, not in the worktree.

## Follow-up (Ruling R892)

Head **c6765a5** `test(library): the wait for a job ending at its own deadline is pinned (FR-834 review, R892)`. The only product lines that changed are the seam and a comment.

### What was added
- **Seam.** `worker-client.ts:1325` `cutSeams.afterDeadline`, called at `:1048`. It runs at the end of `endForLock` for a job a destruction cut, after the job's own deadline has passed with no confirmation from the worker, and before the job ends. It is inert outside NODE_ENV "test", in the style of `publishSeams` and `queueSeams`. A test sets it to a 300 ms delay, or to a promise it holds, which makes a job that does not end.
- **Comment.** `destroy-jobs.ts:213-215` now says the wait is "at most one more bound IN ALL". It is: every hit waits in parallel inside `Promise.all`, each starting its second wait from the same first bound. Test B1 checks this with three jobs.
- **Tests,** in `fr834-review-fix.test.ts:826ff` (3 new; the file now has 16). Each uses polling jobs on a worker that never confirms a cancel.

| test | what it shows | time |
|---|---|---|
| **A** | A FAILED destruction (seam throws), with three jobs each ending 300 ms after the destruction's first timer. When `destroyRaw` has rejected: all three have settled, the hard links read zeros, and the set-aside folders are gone. Time is ≥ bound + 250 ms and < 2 bounds. | about 2.3 s |
| **B1** | A SUCCESSFUL destruction, with three jobs that do not end. It returns between 3 bounds − 50 ms and 3 bounds + 1 s. The test races `destroyRaw` against its own timer of 4 bounds + 2 s. The folders are overwritten and gone; the jobs end once released. | 6.05–6.2 s |
| **B2** | A FAILED destruction, with one job that does not end. It returns between 2 bounds − 50 ms and 2 bounds + 1 s, again raced against the test's own timer. The links still read the original bytes after the return. Once the job is released and ends, its folder is overwritten and gone. | about 4.0 s |

### Mutation runs
| # | mutation | result |
|---|---|---|
| MF10 | the extra wait removed (`destroy-jobs.ts:216`) | **killed** by assertion, three tests: A (links `[false,false,false]`), B1 (4055 ms < 3 bounds − 50), B2 (2004 ms < 2 bounds − 50) |
| MF12 | that wait multiplied per job (`boundMs * hits.length`), three jobs that never end | **killed**: B1 by its own race ("still waiting"), not by the test time-out. Test N does NOT cover this mutation, because its stuck jobs are in their finish step and are not waited for there. |

For MF10 the file was restored from a copy I made, because the seam was not yet committed; the copy was then removed by name. MF12 was restored with `git checkout`.

### Runs (foreground, `nice -n 10`, the package's own time-outs)
- `src/fr834-review-fix.test.ts`: 16/16 three times (38.1 s, 38.1 s, 38.4 s), steady. Slowest test: B1, 6.2 s.
- `src/fr834-destroy-ends-jobs.test.ts`: 27/27 three times (30.9 s, 31.2 s, 31.0 s), steady. Slowest test: 13, 4.1 s.
- `src/fr825-worker-lock.test.ts`: 42/42, 73.1 s (slowest test: 25c, 5.2 s).
- Both typechecks clean.
- `git status --short`: empty.

### Uncertain
- The first run of the three new tests failed once in B1: its race said "still waiting" after more than 10 s. I added a timing log to find the stall and ran the three tests five more times, then the whole file three times: every run passed, with B1 at 6.05–6.2 s. I could not reproduce or explain that failure; machine load is possible. The log lines were removed before the commit.

## Follow-up (Ruling R894)

Head **46b2198** `fix(library): a later destruction takes over a job an earlier failed one cut; a rerun never moves to another recording (FR-834 second look)`. It is based on c6765a5.

### What was built
1. **The take-over (I-1, option a),** in `packages/library/src/destroy-jobs.ts`.
   - `:86-87`: a `WeakSet` `failedOnes` holds the destructions that have returned failed. They are added at `:254` (`endDestruction`, before `destructions.delete`).
   - `:207-210`: `endJobsOn` also takes a running job whose `ended` is a failed destruction that is over. It becomes this destruction's (`j.ended = d`, pushed to `d.ended`). After that it is waited for, overwritten and told like any job it cut itself.
   - `:213, :217`: the folder is not set aside again. The aside from the first cut is the one dealt with, and the abort is idempotent.
   - `:248`: the earlier destruction's late telling (`void j.done.then(...)`) tells only if `j.ended === d` still, so a job a later destruction took is skipped.
   - A job of a destruction that SUCCEEDED is never taken over: it was told and overwritten already.
2. **A rerun never moves to another recording,** in `packages/library/src/transcription-jobs.ts:85-111`.
   - When the record's `job.entity` names an asset of the source that is `destroyed`, `transcriptionRerun` ends the record by calling `cancelPendingJob(repo, projectId, id)`, which writes `cancelled` CANCELLED (the existing sentence). It then returns undefined.
   - **What the callers do with undefined.** In the library, `resumePending` runs the job as recorded. In the service, `rerun()` returns an already-aborted signal. In both, the run's journal claim (compare-and-set, the first step of `runClaimed`, before any folder, decryption or send) then finds the record ended: `NotClaimed`, nothing reported, nothing prepared or sent.
   - Neither caller's own undefined path ends the record before work begins. The service cancels only after the claim, the folder and an encrypted input's decryption. The library would fail it INPUT_NOT_FOUND or run it. So the end is written in `transcriptionRerun` itself, which is a small change, not a larger one.
   - The fallback to `recordingOf(sf)` stays for a record that names no recording, or one not in the source.
3. **Tests only (M-b).** No fault was found, so no product code was changed for them.

### Tests (`packages/library/src/fr834-review-fix.test.ts`, 9 new; the file now has 25)
The new tests start at `:925`; the helper `heldInFinish` is at `:927`.

| test | line | what it shows | on c6765a5 |
|---|---|---|---|
| **X1** | :952 | Destruction 1 fails at the seam; destruction 2 of the same original succeeds. At destruction 2's change the links still read the original bytes. `destroyRaw` returns within the test's own race (3 bounds + 2 s), taking between 2 bounds − 50 ms and 2 bounds + 1 s. At the return the links read zeros, nothing plain is in `.tmp`, and the certificate names the original. Once the job ends, its record is `cancelled` CANCELLED, nothing is offered, there is no second worker job and no transcript. | **failed** by assertion: took 35 ms, not ≥ 3950 (destruction 2 did not take the job) |
| **X2** | :989 | Both destructions fail. The job is not overwritten under it, and is once it ends. Its record stays pending (`running`) and is offered once. | passed (on c6765a5 only destruction 1 owned the job). Kills the "late telling not skipped" mutation (offered twice). |
| **X3** | :1013 | The job ended between the two destructions. The second succeeds and does not touch it: still offered once, and the record is as the first left it. | passed (a guard) |
| **R1** | :1040 | A pending record (a worker that was down) whose recording is then destroyed, with a second recording in the source. `resumePending` with `transcriptionRerun` (the test's race is 1.5 s): no worker job, no work folder, no transcript, the record `cancelled` CANCELLED, nothing offered. | **failed** by assertion: the worker got a job on the second recording |
| **P7** | :1063 | An encrypted project; a lock during the success's second wait (seam held); the job ends while locked. At the unlock, `resumePending` gives the record `cancelled` CANCELLED and no rerun. Once the held place is freed (`releasePlace`), a second `resumePending` still runs nothing. | **failed** by assertion: the journal record was not cancelled |
| **PB2 (OCR)** | :1102 | The rename of the item's folder fails with EPERM; the item ends during the destruction. When `destroyRaw` returns the links read zeros, nothing is stored, and the place is freed afterwards. | passed (kills S20) |
| **PB3** | :1134 | The rename fails with EPERM, and the worker never confirms. When `destroyRaw` returns the links read zeros; the place is an empty file whose name is held; a late `mkdir -p` of the worker's output folder fails. | passed (kills S8) |
| **PB4** | :1160 | The rename fails with EPERM, and the worker confirms at once. In the same tick as the job's end, the place is still held, because it is released only after the overwrite. Then the links read zeros, and the place is freed. | passed (kills S10) |
| **S6** | :1188 | Two jobs in finish steps, let go 300 ms and 1500 ms after a successful change. Polled every 5 ms: neither folder reads zeros before its own job has ended. At the return both jobs have ended and both folders read zeros. | passed (kills S6) |

Existing test showing that a record whose recording is NOT destroyed still reruns: `packages/library/src/transcription-jobs.test.ts:79`, "a transcription left pending is run again with its finish step: the transcript is stored once". It passes.

### Mutation table
Each mutation was applied alone, the whole file was run, and the file was restored with `git -C <worktree> checkout -- <file>`. Each one failed by an assertion.

| mutation | where | result |
|---|---|---|
| the take-over removed (filter back to `!j.ended`) | destroy-jobs.ts:210 | **killed**: X1 (took 26 ms, not ≥ 3950) |
| the earlier destruction's late telling not skipped | destroy-jobs.ts:249 | **killed**: X1 (offers `[p]`, not `[]`), X2 (offered twice) |
| a taken-over job overwritten under itself at once | destroy-jobs.ts:216 | **killed**: X1 and X2 (links not intact at the change / under the job) |
| the fallback to another recording put back | transcription-jobs.ts:105-108 | **killed**: R1 (a worker job on the second recording), P7 (record not cancelled) |
| S6: the success wait as `Promise.race` | destroy-jobs.ts:240 | **killed**: S6. Settled was `[true, false]`: the destruction returned at about 300 ms, before job 2 ended. The 5 ms poll did not catch the overwrite itself, because it came in the same moment as the return. |
| S8: no empty file after the in-place overwrite | destroy-jobs.ts:179 | **killed**: PB3 (no place-holding file left) |
| S10: the place released at once, not after the overwrite | worker-client.ts:863 | **killed**: PB4 (not held at the job's end) |
| S20: the OCR item's `finally` removes its folder plainly | import/ocr.ts:297 | **killed**: PB2 (links `[false, false]`) |

### Listed, not built
- S13: a set-aside folder's `activeTemp` name never freed. This is memory only.
- S14: a left job's journal write unbounded.
- OCR and proxy reruns shown as failed (FR-838).
- B1's one unexplained failure (FR-823).

### Runs (foreground, `nice -n 10`, the package's own time-outs)
| file or check | result | duration | slowest test |
|---|---|---|---|
| `src/fr834-review-fix.test.ts` (three runs) | 25/25 each time, steady | 63.1 s, 63.3 s, 62.8 s | P7, 7.05 s |
| `src/fr834-destroy-ends-jobs.test.ts` (three runs) | 27/27 each time, steady | 29.0 s, 28.8 s, 29.4 s | 13, 4.1 s |
| `src/fr825-worker-lock.test.ts` | 42/42 | 71.3 s | 25c, 5.2 s |
| `src/worker-client.test.ts` | 30 passed, 2 skipped | | |
| `src/job-journal.test.ts` | 28/28 | | |
| `src/job-journal-paths.test.ts` | 26/26 | | |
| `src/transcription-jobs.test.ts` (library) | 15/15 | | |
| Service `src/fr834-service-destroy.test.ts` | 2/2 | | |
| Service `src/fr825-service-lock.test.ts` | 8/8 | | |
| Service `src/transcription-jobs.test.ts` | 40/40 | | |
| Service `src/transcription-list-routes.test.ts` | 24/24 | | |
| Both typechecks | clean | | |

- **Changed test lines.** No test that existed at d1053bb changed. Of the tests added since, the only changed lines are the two imports in `fr834-review-fix.test.ts`: `:30` adds `releasePlace`, and `:32` adds `WorkerUnavailableError`.

### Uncertain / for a ruling
- **NEEDS A RULING (small).** `transcriptionRerun` now writes to the journal (`cancelPendingJob`), outside the client's write queue and without the client's index. The claim is compare-and-set, so it is safe against a concurrent rerun. The index row is set right at the next `resumePending` (`refreshJobRows`). If the index must change at once, `transcriptionRerun` would need the client, which is a larger change.
- X2 and X3 passed on c6765a5, as expected. They pin the telling and the take-over's limits, and X2 kills a mutation.
