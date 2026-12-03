# FR-834 — fix round after the adversarial review (a destruction ends the jobs on its files). FULL process.

You are a FRESH fixer: you built none of this. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-834`, branch `fr-834-destroy-ends-jobs`, head 915df41 (the build is `d1053bb..915df41`). Work only there. A fresh second look will check your round with mutations: every rule needs a test that fails, by an ASSERTION and not by a time-out, without the line that keeps it.

What the code is: a local-first research app for social scientists (TypeScript monorepo: pnpm 10, Node 22, strict ESM, Vitest; the engine is `packages/library`, the service `apps/library-service`). A researcher can DESTROY the raw data of a source (a participant withdrew; a retention date passed); a certificate then says the files are overwritten and gone. Media jobs (transcription, OCR, viewing copies) work on COPIES of a file in work folders under `<library>/.tmp/`. This branch makes a destruction end every job that works on one of its files, set the job's folder aside, overwrite and remove it, and refuse new jobs on those files while it runs (`packages/library/src/destroy-jobs.ts` is the registry). A hole means: the certificate says destroyed while a copy or a text made from the file lies on disk, or a damaged file is stored for a file that is still live.

## Read first, in this order
1. `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/r21-common.md` IN FULL, then `r22-common.md` and `r23-common.md` in the same folder: every working rule in them binds you (tests first and seen failing; single test files in the FOREGROUND at `nice -n 10`, one command at a time, each run under ten minutes, the tool call's own time-out raised so that nothing goes to the background; no background processes; never `git stash`; never push; do not edit anything under `docs/`; remove only files you created, by exact name, never a wildcard; a command a permission check refuses is NOT tried again in another spelling or with another tool; no model name anywhere but the two commit trailers).
2. In `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/`: the review `task-FR834-review.md` IN FULL (I-1, M-1 to M-6, its mutation table, its probes PA1, PA5, PB1), then `task-FR834-report.md` (what was built, with its follow-up) and `task-FR834-brief.md` (the first rulings).
3. The code: `packages/library/src/destroy-jobs.ts` whole; `packages/library/src/worker-client.ts` around the job's run, publish, finish, catch and `finally` (about :560–:860); `packages/library/src/import/ocr.ts` and `import/proxies.ts` (the queue items: `enterJob`, the store, the `finally`); `packages/library/src/retention.ts` (`destroyRawLocked`, `destroyRawPlanned`); `apps/library-service/src/transcriptions.ts` about :420–:435; the test file `packages/library/src/fr834-destroy-ends-jobs.test.ts`.

## The coordinator's rulings (Ruling R891): build these, and nothing else

**1. (I-1, with the mend already owed by Ruling R884.) Nothing is overwritten under work that is still running, and work that was cut never stores.** One rule for a queue item (OCR, viewing copy) and for a worker job (transcription and every other `WorkerClient` job):
   a. **A cut job or item does not start its store.** A worker job that a destruction has cut does not call its finish step (`job.finish`): the check stands right before the call. A queue item that was cut does not call its store. Each ends as it does today when cut (`JobEndedByDestructionError` for a job; pending for an item).
   b. **A set-aside folder is not overwritten while its job or item has not ended.** At the bound, `endJobsOn` overwrites and removes the folders of the jobs and items that HAVE ended (or whose worker has confirmed the cancel); a folder whose job or item has NOT ended stays set aside, its name held, and is overwritten and removed when that job or item ends (by the registry, not by the job's own plain removal).
   c. **After a destruction whose change went through,** the destruction waits for those remaining ends before it returns, at most one more bound in all (not per job), and then overwrites and removes what is still there regardless. So when a successful destruction has returned, every covered folder is overwritten and gone, as today.
   d. **After a destruction whose change failed,** it does not wait and never overwrites under a running job or item: each such folder is overwritten and removed when its job or item ends. The refusal is lifted and the records are told as today.
   e. **A finish step or store that had begun before the cut and returns normally ends as today** (`done`; the item's result stored): its bytes are intact by construction, because nothing was overwritten under it before the change, and a store that comes after the change is refused for the destroyed parent. One that throws after the cut ends as cut, as today. (This is where the ruling departs from the review's option (a), third clause: a transcript that was stored whole is not reported as "stopped, nothing saved".)
   Tests (each seen FAILING on 915df41):
   - the review's probe PA1 as a test: a finish step that has opened the transcript, reads a few bytes, and reads the rest after the bound; the destruction's change then FAILS (the seam the existing tests use): the transcript stored for the live original is byte-identical to what the worker made (no zero run), the record is `done`, and the folder is overwritten and gone once the job has ended (hard links taken before read as zeros over their full length);
   - the same with a destruction that SUCCEEDS without derived files and a finish step that enters its store only after the change: the store is refused, nothing is stored, the folder is overwritten and gone when `destroyRaw` has returned;
   - a job cut BEFORE its finish step never calls it (a spy; mutation: the check removed);
   - the same three for an OCR queue item and one for a viewing-copy item (the store spied);
   - after a failed destruction a folder whose job is still running is NOT overwritten while it runs (the hard link still reads the bytes at that moment) and IS when the job ends;
   - after a successful destruction with a job that never ends (a worker that never answers and a finish step that never returns): `destroyRaw` returns within two bounds plus a margin of its own (an assertion on the measured time, not the test's time-out), and the folder is overwritten and gone.
   The existing test 13 pins the OLD rule (overwritten at the bound while the finish step runs): change it to the new rule and say so in your report, line by line.

**2. (M-1) When the folder cannot be moved aside, the job does not remove it plainly.** The job's own `finally` (and a queue item's) leaves the folder to the destruction when it was cut by a destruction and the move aside failed; the destruction overwrites it in place and removes it, under rule 1's timing. Test: the review's probe PB1 as a test (`renameSync` mocked to fail with EPERM for that folder, a worker that confirms the cancel): hard links taken before read as zeros over their full length after `destroyRaw` has returned. Correct the sentence in `task-FR834-report.md`'s successor (your own report) that said this path "shreds in place".

**3. (M-2, M-3, M-4) Tests the review asks for, no product change expected** (if one of them shows a fault, mend it and say so):
   - the service shows an ended transcription as "stopped, nothing saved" AT ONCE, before the destruction has returned (mutation N22 fails it);
   - after a successful destruction the job's record is ended BEFORE the refusal is lifted: a re-offer or `resumePending` fired at the moment the refusal lifts finds no pending record of the ended job, and no rerun starts on another recording of the source (mutation N9 fails it);
   - three queue items stuck in the write queue on files of one destruction: `destroyRaw`'s wait for them is ONE bound in all, asserted on the measured time (mutation N11, the bound multiplied by the number of hits, fails it);
   - a queue folder's held empty file is still there while its item has not ended and is gone when it has (mutation N25 fails it).

**4. Listed, not built (say nothing more about them):** M-5 (a job given its file through a symbolic link inside the library is not matched; no door builds such a path); M-6 (the transcript edit's `worker-edit-*` folder is removed without being overwritten and is not ended by a destruction; listed with FR-837); the review's PA5 (after a FAILED overwrite of a set-aside folder the destruction fails, and the later sweep removes the folder without overwriting; listed with FR-837); the survivors N3, N4, N16, N17, N19, N20 (equivalent or near-equivalent).

**5. Nothing else changes.** A destruction with no job near it is as fast and as ordered as before (the retention test files pass unedited). No test that existed at d1053bb is changed. Of the tests added in `d1053bb..915df41`, list every changed line and what replaced it; an assertion weakened is a fault. No new sentence a person reads; no new dependency; the lockfile unchanged; the Python worker unchanged.

## If a ruling cannot be built as written
Do not work around it: write NEEDS A RULING in your report (what the ruling says, what you found with file:line, the options, your recommendation) and build the rest.

## Mutations (each alone, restored with `git -C <worktree> checkout -- <file>`; table in your report)
At least these, each failing at least one test by an assertion: the check before `job.finish` removed; the check before a queue item's store removed; a not-ended folder overwritten at the bound again; the wait after a success removed; the wait after a success unbounded (a test with a bound of its own must fail, not hang); the wait made after a FAILED destruction too (say which test tells); overwritten under a running job after a failed destruction; the wait multiplied per job; the `finally` removes plainly again when the move aside failed; N9; N11; N22; N25.

## Runs to report (the package's OWN test time-outs: never pass `--testTimeout`; name each file's slowest test)
Each alone, in the foreground: `NODE_OPTIONS="--use-openssl-ca" nice -n 10 pnpm --filter @ao/library exec vitest run <file>` for `src/fr834-destroy-ends-jobs.test.ts` (three times at the end: steady?), `src/fr825-worker-lock.test.ts`, `src/import/bulk/fr825-bulk-lock.test.ts`, `src/worker-client.test.ts`, `src/job-journal.test.ts`, `src/retention.test.ts`, `src/retention-plan-stale.test.ts`, `src/retention-plan-review.test.ts`, `src/retention-ocr-pending.test.ts`, `src/repo/destroy-rule.test.ts`, and the OCR and proxy queues' own test files (find them by name); `--filter @ao/library-service` for `src/fr834-service-destroy.test.ts` and `src/fr825-service-lock.test.ts`; `nice -n 10 pnpm --filter @ao/library typecheck` and `--filter @ao/library-service typecheck`. If your change makes a test of the suite run longer than a third of the package's time-out (30 s), say so. The machine is shared (4 cores, little disk) and may restart: commit as soon as a part is green, and write your report early. `git status --short` empty at the end.

## Commit
`fix(library): nothing is overwritten under a running job, and a job cut by a destruction never stores (FR-834 review)` (several commits are fine). Each message ends with exactly:

```
Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01JfZFTcXP1442Jh7BrkG3hS
```

No model name anywhere else. Do not push.

## Report
`/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-FR834-fix-report.md`: per ruling what you built with file:line; each test and that it failed first; the mutation table; every changed line of a test from `d1053bb..915df41`; the timing of a destruction in each case (no job; jobs that end; a job that never ends, success and failure); NEEDS A RULING items; the runs with counts and each file's slowest test. Final message: at most 150 words — the head commit, the counts, what is uncertain or needs a ruling.
