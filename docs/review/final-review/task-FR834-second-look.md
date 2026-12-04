# FR-834 — second look at the fix round (915df41..c6765a5)

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-834`, branch `fr-834-destroy-ends-jobs`, head c6765a5. No product code changed, nothing committed. A fresh reviewer (second attempt; the first was cut off by a restart, its notes in `task-FR834-second-look-attempt1.md`).

## Verdict: READY WITH FIXES

Rulings 1 to 3 and R892 are built as ruled. Ruling 4's items are not built, and nothing else changed. "Intact by construction" held in every case I could build: nothing damaged was stored in any probe. Every rule the fix round added has a test that fails by an assertion without its line. One Important finding: a second destruction does not take over a job that an earlier, FAILED destruction cut. It needs a small ruling. There are two Minor findings. Check 4b's failure did not come back in 65 runs of B1. On the path of `destroyRaw`, the registry's own waits are all bounded.

## Findings

### Important

**I-1. A successful destruction does not cover a job that an earlier, failed destruction of the same file cut and that is still running. NEEDS A RULING.**
- Where:
  - `destroy-jobs.ts:205`: `endJobsOn` takes only hits with `!j.ended`.
  - `destroy-jobs.ts:232-235`: `endDestruction` waits for and overwrites only its own `d.ended`.
  - `destroy-jobs.ts:242`: the earlier destruction's `void j.done.then(() => told(j))`.
- Probe X1, a plain project with a second recording in the source:
  - A transcription is in its finish step (held).
  - Destruction 1 fails at its seam and returns after one bound.
  - Destruction 2 of the same original then succeeds at once (2034 ms from the start). Its certificate names the original as destroyed.
  - When it returns, the job's set-aside folder `.tmp/worker-<id>-<uuid>/transcript/transcript.vtt` still holds the plain transcript. The hard link is intact, not zeros. It is overwritten only when the job ends, and never if the step hangs.
  - When the job ends (`JobEndedByDestructionError`), only destruction 1's "failed" message reaches it. Its record stays pending (`running`), and the project is offered again.
  - `resumePending` with `transcriptionRerun` then started a rerun on the source's OTHER recording, which stored a transcript of that recording (`done`). This is the rerun that test N9 says must not happen after a successful destruction.
- Origin:
  - The folder part is new in this round. At 915df41, destruction 1 overwrote the folder at its bound regardless, which was the old I-1's damage.
  - The rerun part existed at 915df41 too, argued from the same filter and the same binding of `after`.
- Reach: destruction 1 must fail while a job is in a step that outlasts the bound, and the person must retry before that job ends. That is narrow, but a retry right after a failure is the natural next step.
- Options:
  - (a) `endJobsOn` also takes a running job whose destruction is no longer registered (it failed). It sets `j.ended = d` and adds the job to `d.ended`, so the success wait, the overwrite and `after(true)` apply. The earlier destruction's late `told` skips a job that a later destruction took. Test: X1 as a test.
  - (b) Refuse the second destruction while a job that an earlier one cut still runs. This needs a new sentence.
  - (c) List it.
- I recommend (a).

### Minor

**M-a. After a SUCCESSFUL destruction, a lock during the second wait leaves the cut job's record pending (probe P7, encrypted project).**
- The job ends while the project is locked. `cancelPending` cannot write the end and fails quietly (`worker-client.ts:574`, `.catch(() => false)`).
- At the unlock, `resumePending` prepared the record once. It did not start, because the place was still held (the worker never confirmed).
- Once the place is freed, the same rerun on another recording as in I-1 is possible. I did not show it starting.
- The same shape existed at 915df41 for a job in a finish step that ends after a lock. The longer wait makes it a little more reachable.
- I recommend listing it with FR-838.

**M-b. Test gaps (mutation survivors; see the table).**
- Rule 2 is pinned only for a worker job whose worker confirms the cancel:
  - No test has a queue item whose rename fails. Under S20, an OCR item's own plain removal of a folder that could not be moved aside would go unseen. The text and the copy would be removed without being overwritten, and the certificate would be untrue.
  - No test has a worker that does not confirm. Under S8 (no empty file put back), a late write could recreate the folder in the clear.
  - Under S10 (the place released before the overwrite), a rerun of the same job after a failed destruction could start in the folder while it is being overwritten.
- No test has two jobs still running that end at different times within the success's second wait. Under S6 (`Promise.race`), a running job's folder is overwritten under it before its end. Its store is refused, so nothing damaged is stored and nothing is left on disk.
- S13 (an `activeTemp` name never freed; memory only) and S14 (the bound on a left job's journal write) are unpinned. Both lines were already in 915df41.
- Suggested tests: PB1 for an OCR item, PB1 with a never-answering worker, and two finish steps released at 300 ms and 1500 ms after the change.

## Mutation table (each alone, `--bail=1` on both FR-834 library files, 43 tests, unless named; restored with `git checkout -- <file>`)

| # | mutation | result |
|---|---|---|
| N22 | service: no immediate cancelled | killed, 1 (R891 3 service), assertion |
| N9 | refusal lifted before the record ends | killed, 1 (N9), assertion |
| N11 | first bound × hits | killed, 1 (N, own race "still waiting", assertion); N11 alone: assertion (6006 ≥ 3800) |
| N25 | queue empty file freed at once | killed, 1 (N25), assertion |
| N3, N4, N16, N17, N19, N20 | the first review's survivors | all survive (43/43): still equivalent or near-equivalent (see the log) |
| S1 | `busy` never set (= MF11) | killed, F, assertion |
| S2 | R892 wait also for busy jobs | killed, F, assertion (4014 ≥ 3800) |
| S3 | R892 wait also for queue items | killed, 2 (N11, ocr (iii)), assertion |
| S4 | an ended job's overwrite not awaited before the change | killed, 10a, assertion |
| S5 | the success's overwrite not awaited before the return | killed, W2, assertion |
| S6 | success wait `Promise.race` | **survived**: a running job's folder is overwritten under it early after a success; its store is refused, nothing left |
| S7 | a not-ended folder never overwritten at its end | killed, W1, the test's own `until` (not the package time-out) |
| S8 | in-place: empty file not put back | **survived**: an unconfirmed worker's late write could recreate the folder in the clear |
| S9 | `markShredded` before the overwrite | killed, PB1, raw ENOENT (destroyRaw rejects) |
| S10 | in-place: place released before the overwrite | **survived**: a rerun of the same id could start under the overwrite |
| S11 | OCR abort check before the seam | killed, Q3 ocr, assertion |
| S12 | finish check only for a lock | killed, W3, assertion |
| S13 | aside's `activeTemp` name never freed | **survived**: a name leaked in memory, nothing on disk |
| S14 | a left job's journal write unbounded | **survived**: a hung journal write would hang a destruction (none in tests) |
| S15 | jobs ended after the seam | killed, W1, own `until` |
| S16 | proxy abort check removed | killed, Q3 proxy, assertion |
| S17 | `leftInPlace` also when moved aside | survived, equivalent (empty file removed after the overwrite instead of at once) |
| S18 | failed rename treated as no folder | killed, PB1, assertion |
| S20 | OCR `finally` removes a cut folder plainly | **survived**: with a failed rename, the item's text is removed without being overwritten |
| S21 | `markShredded` never called | killed, PB1, own `until` |

## Check 4b (B1's one failure): ruled out, not found
Every `await` from `beginDestruction` to the return is listed below, with what bounds it.
- `withProjectMaintenance` waits for another holder. That is unbounded, as before, and nothing in B1 holds it.
- The plan's reads, `strayCopies`, `holdingBackups` and `holdingOldCopies` are file I/O.
- `endJobsOn` makes two `within` calls per hit, all hits in parallel. Each has its own timer, and `j.done` is a fixed promise that is never replaced. An ended job's `destroyAside` is file I/O.
- The seam: none is set in B1. `afterEach` clears every seam, and test A awaits all its jobs.
- The change is a write-queue turn, then I/O with fsync. Nothing else in B1 holds the write queue; the job journal has its own per-file queue.
- After the change: the audit append, the notes and `settleBackups`, which are I/O.
- `endDestruction`: one `within`, then `shredPath` (I/O). `tell` waits only for jobs that have left (`within`). A hung job is told later and is not waited for.
- A leftover job from an earlier test cannot be hit: `covers` checks the library root, which differs per test.

Probe T4b on an idle machine: 4014 ms to the change, 2027 ms after it, 41 ms beyond three bounds. Runs: B1 alone 10 times, plus the first attempt's 30; the R892 three together 20 times; the whole file 5 times. All passed, and the slowest B1 was 6308 ms. The only waits not bounded by time are disk flushes (fsync in `shredPath` and the transaction), the maintenance hold and the write-queue turn. My best explanation is a disk stall on the shared machine; I did not show it.

## What I could not check
- Windows: M-1's path is argued from a mock rename.
- A busy machine: I had no way to load it without a background process. The load average was 0.4 to 3.5.
- The real media worker.
- A process killed with a folder still set aside: the next start's sweep removes `worker-*` names that are not held, plainly and without overwriting (`tmp-registry.ts:25`; listed). I argued this from the code and did not run it.
- The service's view after X1's rerun.

## Runs (foreground, `nice -n 10`, the package's own time-outs; slowest test)
- `fr834-review-fix.test.ts`: 16/16 six times (36.5-40.1 s); slowest B1, 6.1 s.
- `fr834-destroy-ends-jobs.test.ts`: 27/27 three times (29.0-29.7 s); slowest 13, 4.1 s.
- `fr825-worker-lock.test.ts`: 42/42 (71.2 s); slowest R866 "a close right after a lock", 5.2 s.
- `import/bulk/fr825-bulk-lock.test.ts`: 6/6 (slowest 5, 4.5 s).
- `worker-client.test.ts`: 30 passed, 2 skipped (slowest "not ready in time", 1.2 s).
- `job-journal.test.ts`: 28/28 (slowest R672 compaction, 9.8 s).
- `retention.test.ts`: 23/23 (0.26 s).
- `retention-plan-stale.test.ts`: 14/14.
- `retention-ocr-pending.test.ts`: 5/5.
- `retention-plan-review.test.ts`: 5/5.
- `repo/destroy-rule.test.ts`: 10/10.
- The queues have no test file of their own. `import/queues-closed.test.ts` 2/2, `import/attach.test.ts` 82/82, `service-support.test.ts` 31/31.
- Service: `fr834-service-destroy.test.ts` 2/2 (0.5 s); `fr825-service-lock.test.ts` 8/8 (slowest 3g, 4.2 s).
- Both typechecks clean.
- The probe file `packages/library/src/zz-fr834-second-look-2.test.ts` was put in the worktree only for each run and removed by name. Its copy and the helpers `mut.py`, `muts.json` and `mkmuts.py` are in my scratchpad.
- `git status --short` is empty.

## Progress log
- Read the brief, the review, the fix brief and the fix report with its R892 follow-up.
- Read the diff 915df41..c6765a5 in full, `destroy-jobs.ts` whole, `worker-client.ts` :561-:870 and :1028-:1049, `ocr.ts` runJob, `retention.ts` :336-:510, `repo/assets.ts` deriveAssets, `transcription-jobs.ts`, `link-capture.ts` runTranscription, `fs/shred.ts`.
- `fr834-review-fix.test.ts` once: 16/16, 40.1 s; slowest B1 6137 ms.
- Check 4b, B1 alone ten times (`-t "B1\."`, which also picks PB1): 10/10, B1 6123 to 6151 ms; none over 7 s. With the first attempt's thirty: 40 runs, none failed.
- Check 4b, the three R892 tests together twenty times (`-t "R892 1"`): 20/20. A 2466-2548 ms, B1 6123-6308 ms, B2 4062-4091 ms; none over 7 s.
- Check 4b, the whole file five times: 16/16 each, 36.5 to 36.9 s; B1 6099 to 6136 ms; no test over 7 s.
- Probe file `packages/library/src/zz-fr834-second-look-2.test.ts` (the first attempt's probes P1-P10 copied and checked, plus my own X1, C5a, C5b, M1a-c, T4b), run once; to be removed by name. Results:
  - P1 (PA1, failed change): stored transcript equals the worker's, no zeros, journal `done`; link overwritten once the job ended. Holds.
  - P2 (PA1, success): at return the link is zeros and the job has not settled; the reader read all zeros, its store was refused (`DestroyedParentError`), nothing stored, job `JobEndedByDestructionError`, record left `running` until told. Holds (nothing damaged stored).
  - P4: three jobs ending 300 ms after their deadline, success: 2344 ms, all settled, all links zero, nothing set aside left.
  - P5: twenty jobs, three never end, success: 6079 ms, 40/40 links zero, nothing set aside left, 17 settled, one cancel each, the three places still held afterwards (worker never confirmed: FR-825 tail, as ruled), nothing unhandled.
  - P6: close of the client and library during the second wait: destruction returned at 6043 ms, close finished, everything zero, nothing unhandled.
  - P7: lock of an encrypted project during the second wait: links zero; the job ended while locked and its record stayed `running` (pending) after a SUCCESSFUL destruction (the record's end could not be written while locked); at the unlock the rerun was prepared once and not started (its place still held). See finding list.
  - P8: second destruction during the first's second wait: waits for the maintenance hold, then refused "already destroyed" at 6040 ms; refusal lifted afterwards.
  - P9: stale plan retried (attempts 0, 1) while the first attempt's jobs have not ended: 6068 ms, all links zero, nothing set aside left.
  - P10: 200 destructions with no job: 5354 ms (26.8 ms each), no timer started from `destroy-jobs.ts`.
  - **X1: a FAILED destruction, then a SUCCESSFUL second destruction of the same file while the job is still in its finish step: the second returns (2034 ms from the start) with the certificate naming the original as destroyed, while the job's set-aside folder still holds the plain transcript (`plainInTmp` finds `worker-<id>-<uuid>/transcript/transcript.vtt`, hard link intact, not zeros).** It is overwritten only when the job ends. The record then stays `running` (pending) and the project is offered again (the first destruction's "failed" message).
  - C5a: two jobs in finish steps that never return and two OCR items whose stores never return, success: 4049 ms (two bounds), all six links zero.
  - C5b: the same plus polling jobs (R892): 6048 ms (three bounds).
  - M1a: two jobs, the rename fails for one: both folders' links zero at return; a third job on another file untouched (links intact, folder there) and ends `ok` with its folder removed.
  - M1b: a job not cut, every rename failing: ends `ok`, folder removed, name not held.
  - M1c: a lock cut with renames failing: `ProjectLockedError`, folder removed, name not held (the lock's own path; `onLock` does not rename and never sets `leftInPlace`).
  - T4b: a B1-like destruction: 4014 ms to the change, 2027 ms after it, 41 ms beyond three bounds.
- X1 again (the rerun): after the second, SUCCESSFUL destruction and the job's end, `resumePending` with `transcriptionRerun` prepared the record once and STARTED a rerun on the source's other recording (`Interview one (2).mp3`); released, it ended `done` and stored a transcript of that recording. This is the rerun the N9 test says must not happen after a successful destruction.
- Check 7 mutations (helper `mut.py` in my scratchpad; each alone, `--bail=1`, so "killed" names the first failing test; restored with `git checkout -- <file>`, status empty after each):
  - N22: killed, service R891 3 test, by assertion (`toMatchObject`).
  - N9: killed, N9, by assertion (`refusedAtEnd` false).
  - N11: killed first by N (its own race, "still waiting", an assertion); with only N11 run, N11 fails by assertion (6006 not < 3800).
  - N25: killed, N25, by assertion (empty file gone).
- Check 8, the first review's survivors, each alone against both FR-834 files (43 tests): N3, N4, N16, N17, N19, N20 all SURVIVE (43/43). Still equivalent or near-equivalent: N3 (ids and paths unique per project), N4 (no planned path a prefix of another file's), N16/N17 (differ only when the destruction aborts before the job's listeners are registered; then N17 would write the record `failed` instead of leaving it pending: a race window the fix round did not touch), N19 (race only), N20 (the outer catch converts; differs only for a destruction and a lock together in a finish step).
- Own mutations so far: S1 (busy never set; same as the fixer's MF11) killed F by assertion; S2 (R892 wait also for busy jobs) killed F by assertion (4014 not < 3800); S3 (R892 wait also for queue items) killed N11 and ocr (iii) by assertion; S4 (an ended job's overwrite not awaited before the change) killed 10a by assertion; S5 (the success's overwrite not awaited before the return) killed W2 by assertion; **S6 (success wait `Promise.race` instead of `Promise.all`) SURVIVED**; S7 (a not-ended folder never overwritten at its job's end) killed W1 by the test's own `until` (15 s), not by the package time-out; **S8 (in-place folder: empty file not put back) SURVIVED**.
- S9 (markShredded before the overwrite) killed PB1 by a raw error: the place was released (and the folder removed plainly by `releasePlace`) under the shred, whose `readdir` then threw ENOENT and the destruction rejected. **S10 (leftInPlace: place released at once, not after the overwrite) SURVIVED** (activeTemp still holds the name at that moment, so `releasePlace` only drops the held name). S11 (OCR abort check before the seam instead of after) killed Q3 ocr by assertion. S12 (check before the finish step only for a lock) killed W3 by assertion. **S13 (a set-aside folder's `activeTemp` name never freed) SURVIVED.** **S14 (a left job's journal write no longer bounded by `within`) SURVIVED.**
- S15 (end the jobs after the seam, just before the change) killed W1 by the test's own `until`. S16 (proxy: abort check before the store removed) killed Q3 proxy by assertion. **S17 (`leftInPlace` also when the folder was moved aside) SURVIVED** (equivalent: the empty file is then removed after the overwrite instead of at once). S18 (a failed rename treated as no folder) killed PB1 by assertion. **S20 (an OCR item's `finally` removes its folder plainly even when cut) SURVIVED.** S21 (`markShredded` never called) killed PB1 by the test's own `until`.
- Check 10 (probe W10, plain project; a transcription, an OCR item and a viewing-copy item on three originals):
  - Success, all ending in time: 85 ms; at return nothing under `.tmp` at all, all four links zero, the certificate names exactly the three originals; the transcription `JobEndedByDestructionError`, both items PENDING; the three journal records `cancelled CANCELLED`; pending OCR and proxy lists emptied; `transcriptionJob` on the source then refused with the existing "This source has no video or audio file to transcribe." (NoMediaError).
  - Success, all never ending (finish step and both items held at their store seam): 4046 ms; at return nothing plain, all links zero, only the three empty files holding names; released, the finish step returns and the record is `done` (ruled 1e, nothing stored); both items PENDING, nothing stored.
  - A raw `WorkerClient.submit` on the destroyed path afterwards is NOT refused by the library (the stand-in worker got it); no door of the product submits a raw path of a destroyed original (the transcription door refuses as above). Not a finding.
  - Failed destruction, ending in time: the three originals byte-identical; the transcription `JobEndedByDestructionError`, both items PENDING, the three records pending (`running`) and three offers; pending OCR and proxy entries kept; nothing under `.tmp`. Then a new transcription, the OCR queue and the proxy queue run again: all `ok`; the stored transcript, OCR text and viewing copy are whole (the worker's bytes, no zero byte).
- Check 7 steadiness: N9, N11, N25 together ten times: 10/10 (N9 163-260 ms, N11 2209-2300 ms against its limit 3800, N25 4099-4143 ms); the service R891 3 test ten times: 10/10 (458-542 ms). Load average was low (0.4-0.9): I could not load the machine without a background process, so "busy machine" is argued, not shown.
- Check 1: `git diff --stat 915df41..c6765a5`: product `destroy-jobs.ts`, `worker-client.ts`, `import/ocr.ts`, `import/proxies.ts`; tests `fr834-review-fix.test.ts` (new), `fr834-destroy-ends-jobs.test.ts` (13 lines), `apps/library-service/src/fr834-service-destroy.test.ts` (+25). Each is needed by rulings 1-3 and R892. No change to `pnpm-lock.yaml`, any `package.json`, `services/` or `docs/`. All three test files are new since d1053bb, so no test that existed at d1053bb changed. Changed lines of tests that existed at 915df41: test 13's name, and its `< 2B - 200` replaced by `>= 2B - 50` and `< 2B + 1000` (the new rule waits one more bound after a success; the overwrite assertion is kept); ocr/proxy (iii): name, a comment, `seen` true to false (the new rule) and a new assertion that the links are zeros at return. No assertion weakened beyond what the new rule requires. No new sentence a person reads (the only new strings are comments). The check before `job.finish` (ruling 1a) is the line that existed (`worker-client.ts:815`); the queues' checks are new (`ocr.ts:261-262`, `proxies.ts:353-354`). Ruling 4's items are not built (no symlink resolution, `worker-edit-*` untouched, PA5 path unchanged).
