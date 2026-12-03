# FR-834 — report: a destruction ends the worker jobs on its files and destroys their work folders

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-834`, branch `fr-834-destroy-ends-jobs`, from d1053bb. Not pushed.

Commits (d1053bb..HEAD):
- 97c549e fix(library): a destruction ends the worker jobs on its files and destroys their work folders (FR-834)
- 192c713 fix(library-service): a job refused or ended by a destruction is answered with existing words (FR-834)
- b8248f4 fix(library): a destruction does not wait a second time for a job still in its finish step (FR-834)
- 8007297 test(library): a resubmission during a destruction does not even prepare a pending job on a planned file (FR-834)
- 67afd80 refactor(library): drop a redundant overwrite in the worker job's end (FR-834) — **head**

`repo/destroy.ts` is not touched (FR-833's index hook is free of conflicts from here). No new dependency, lockfile unchanged, Python worker unchanged, nothing under `docs/` changed.

## What was built, per ruling (file:line at head)

New module `packages/library/src/destroy-jobs.ts` (the process-wide registry, beside `heldTemp`):
- `enterJob` :83 — check and register in one synchronous step; `null` = refused.
- `beginDestruction` :106, `coverPlan` :113, `endJobsOn` :136, `endDestruction` :165, `setAsideAndHold` :186, `covers` :67, `beingDestroyed` :74.

1. **Which jobs** — `destroy-jobs.ts:67` `covers`: same library root (resolved) and project, then by `inputAsset` (sourceId+assetId) when the job has one, else by `resolve(input)` equal to `resolve(root, plannedAsset.path)`. A capture's URL input is never matched (`worker-client.ts:570`). The covered set is every asset of the attempt's PLAN (originals, proxies, derived with `includeDerived`), fed from the plan loop (`retention.ts:~395 planned.push`, `coverPlan` at :407), accumulated across attempts.
2. **No new job starts** — the destruction registers before its plan (`retention.ts:353`), covers each attempt's files right after the plan (`:407`), and stays registered until `destroyRawLocked` returns (`finally` at :358). `WorkerClient.run` refuses a covered job before the claim, the policy, the journal or any folder (`worker-client.ts:567-571`, `DestructionInProgressError` :182). `resumePending` skips a covered pending record before `prepare` (left pending, nothing reported: `worker-client.ts:491-492`), and a refusal inside a rerun's `run` counts as "not taken" (`heldHere`). `transcriptionJob` refuses the same way before anything is recorded (`transcription-jobs.ts:57-59`), so the transcribe route can answer synchronously.
   - Typed refusal: `DestructionInProgressError extends WorkerUnavailableError` — the queues (OCR `ocr.ts:280`, proxies `proxies.ts:375`) treat it as PENDING (entry kept, neither failed nor dropped: the destruction may fail; on success the destruction's own change drops the entries, FR-832).
   - Service words (no new sentence): every route through `toApiError` answers **409 CONFLICT "The file this would be made from is no longer there."** (`apps/library-service/src/errors.ts:230-231`, the words of `DestroyedParentError`). Routes: `POST /projects/:id/sources/:sid/transcribe` (synchronously, via `transcriptionJob`); any other route that awaits a submit (link capture, downloads) through the global mapper. A transcription refused after its 202 (a destruction beginning between `transcriptionJob` and `submit`) shows failed with the same 409 words (`transcriptions.ts` `failed()` else-branch). A second transcription of a recording whose running transcription was just ended answers the existing busy words (409 "This recording is already being transcribed. …"), because its journal record is pending until the destruction returns (pinned in the service test).
   - After a destruction that went through, a job on a destroyed file is refused **as today**: `transcriptionJob` → `NoMediaError` (`transcription-jobs.ts:55`, `recordingOf` skips destroyed originals; test 6), the OCR queue → `ORIGINAL_GONE` (`ocr.ts:236`), proxies → `ORIGINAL_GONE` (`proxies.ts:308`), and a raw engine `submit` on the path reaches the worker's `INPUT_NOT_FOUND`; its result is refused by `addDerivedAssets` (R92 I4).
   - A later attempt's larger plan is covered from that attempt on (test 7).
3. **Running jobs are ended first** — `retention.ts:422` `endJobsOn` before the seam and the change. All hits together (`Promise.all`, `destroy-jobs.ts:136`); each: `stop.abort()`, wait for the job's run at most `LOCK_CANCEL_BOUND_MS` (`within`), then shred what it set aside. In the job (`worker-client.ts:638-660`): `stop = any(lockStop, destroyStop)` drives every wait the lock drove (send race :740-755, `poll` :865ff, decryption `endsAtLock`, `endForLock` deadline from `cut.at`); `cut.cancelSent` is shared, so ONE cancel in all (lock and destruction in either order). A plain project's caller cancel now also ends at a destruction (`cancelStop` :644: `lockBound(lockStop ? stop : undefined) ?? destroyStop` — no time-out of its own, so FR-825 test 26 and mutation S8 behave as before). The destruction does not fail when the worker does not answer (test 3).
4. **The work folder is destroyed** — `onDestroy` (`worker-client.ts:691-697`) runs synchronously at the abort: `setAsideAndHold` (`destroy-jobs.ts:186`) holds the name (`heldTemp`), renames `worker-<id>` to `worker-<id>-<uuid>` (in `activeTemp` meanwhile; a crash leaves a `worker-*` name the next sweep removes) and writes the empty placeholder `wx` 0600 at once, so the worker's late `mkdir -p`/writes fail. The destruction then overwrites and unlinks every file of the aside folder with its own `shredPath` (`destroy-jobs.ts` in `endJobsOn`); if the rename fails it shreds in place and puts the placeholder afterwards. The placeholder stays held until the worker confirms (the job's `finally` / the FR-825 tail, unchanged: `releasePlace`). The tail holds no key and no content (unchanged). All before the change; nothing is put back if the change fails. Outputs already published by a job a destruction ends during its publishing step are overwritten before removal (`worker-client.ts:794-797`; see "not pinned" below).
5. **Recording** — a job ended by a destruction writes NO journal line (`JobEndedByDestructionError extends WorkerUnavailableError`, the catch's "not recorded" branch; `worker-client.ts:830-833` keeps a destruction cut from being recorded cancelled-locked). Then (`worker-client.ts:572-576`, `destroy-jobs.ts:165`):
   - **success** (the governed change committed: `done.changed`, `retention.ts:463`): before new jobs are let in again, `cancelPending` claims the pending record and writes `cancelled` / `CANCELLED`, its job dropped — `isPending` false (never resumed, by this client, its re-offer or a new client after a restart), the service's `fromRecord` shows "stopped, nothing saved", never "failed" (tests 9, 10b, service test). A job still unsettled (held in its finish step) is told when it ends, the destruction not waiting for it (b8248f4).
   - **failure** (stale on every attempt, a lock, a crash, any error before the commit): the record stays as it was (`running`/`queued` with its job; a lock-cut one stays cancelled-locked) → pending; once the guard is gone the client re-offers the project (`reofferIfFree`, the R857 path; held places are freed and re-offered by the tail as before) and `resumePending` runs it again (tests 8, 11).
   - In the service, a transcription ended by a destruction shows `cancelled` with the existing CANCELLED words (`transcriptions.ts:424-431`).
6. **This process only** — the registry is module state of the process that holds the library lock. **The next start's sweep does NOT overwrite**: `repo/repo.ts:589` (`clear` → `fsp.rm`) and `worker-client.ts` `removeStaleTemp` (`fsp.rm`) only unlink. Not changed.
7. **Nothing else changes** — with no job on its files, a destruction only adds in-memory registration and an empty `endJobsOn` (the existing retention test files pass unedited: retention 23, plan-stale 14, plan-review 5, ocr-pending 5, destroy-rule 10). FR-825 files pass unedited (42, 6, service 8). No new sentence a person reads; no dependency; lockfile and worker unchanged.

## Tests (each seen failing first)

`packages/library/src/fr834-destroy-ends-jobs.test.ts` (16). Before any product code (only the two error classes added so it compiled) 12 of the first 13 failed for the right reason (job not settled, folder plain at crash, etc.); test 5 (jobs of other files left alone) passed then too, as it should — it is a guard, and mutation M11 kills it. Tests 12–14 were added for mutations that survived; 13 failed first (the destruction waited a second bound — a real fault, fixed in b8248f4); 12 and 14 pass on the fix and fail under M7b and M14.
1. plain, transcription, with derived: settled at return, folder files overwritten (hard links read zeros at full length; `shredSeams` records `shredPath` on each), placeholder empty and held, late write fails, nothing plain in `.tmp`, one cancel, certificate/audit chain right, released once the worker stops.
2. encrypted: the decrypted `in/` copy and outputs overwritten; no key copy left.
3. worker never answers, two jobs (original + proxy): returns ≥ bound−50 and < 2×bound−200 (together), folders destroyed, names held.
4a/4b. proxy and derived-text jobs ended with `includeDerived`; without it the text job runs on and stores its result.
5. another original of the same source, another source: untouched, finish, transcript stored.
6. a new job in the seam: `DestructionInProgressError` (submit and `transcriptionJob`), nothing sent, no folder, no record, nothing plain; after: `NoMediaError` (as today).
7. stale plan with a job on the late file: ended by attempt 1, folder overwritten.
8. every attempt stale: fails; record `running` (pending, kept); re-offered once; `resumePending` reruns it to `done`; a new job on the file runs.
9. success: record `cancelled CANCELLED` without job; no re-offer; `resumePending` (project and all) and a new client after a reopen run nothing; no failed record.
10a. lock during the destruction's end (from the worker's cancel handler): one cancel, nothing unhandled (`unhandledRejection`/`uncaughtException` listened), folder overwritten, held then released; destruction fails (locked); job pending.
10b. lock, unlock, destruction within the lock's bound: one cancel, nothing readable, released once, record ended cancelled.
11. crash (seam throws `SimulatedCrash`) after the jobs' end: nothing plain at the crash or after a reopen, the job reruns to its end.
12. plain project, caller's cancel never answered: the destruction still ends the job within the bound, no second cancel.
13. a job held in its finish step: the destruction waits no longer than the bound; its folder (the published transcript) destroyed.
14. a pending job on a planned file is not prepared nor run by a resubmission during the destruction.

`apps/library-service/src/fr834-service-destroy.test.ts` (1): seen failing first (503 WORKER_UNAVAILABLE "The media helper is not running." for the request during the destruction). Pins: destroy route 200 with its keys `amendments, certificate, certificateFile, original, status`; a transcription of the other destroyed recording asked in the seam → 409 CONFLICT "The file this would be made from is no longer there."; of the recording whose job was ended → 409 CONFLICT busy words; one cancel; nothing plain; the ended transcription → `cancelled`, CANCELLED "The transcription was stopped before it finished. Nothing was saved."

## Interface changes
- `@ao/library` exports `DestructionInProgressError`, `JobEndedByDestructionError` (both `extends WorkerUnavailableError`).
- New internal module `destroy-jobs.ts`; `LockCut.by`; `poll(…, stop, cancelStop)` (private); `retention.ts` split into `destroyRawLocked` (wrapper) + `destroyRawPlanned` (the old body, unindented change).
- `retention.ts` now imports `LOCK_CANCEL_BOUND_MS` from `worker-client.ts` (no cycle: nothing in worker-client's graph imports retention).
- Service: `errors.ts` maps `DestructionInProgressError`; `transcriptions.ts` `failed()` maps `JobEndedByDestructionError` to the CANCELLED state.

## Mutations (each alone, restored with `git checkout -- <file>`; FR-834 test file)
| # | mutation | result |
|---|---|---|
| M1 | jobs not ended (`endJobsOn` removed) | killed, 13 fail |
| M2 | ended after the change instead of before | killed (8, 10a, 11) |
| M3 | aside folder removed with `rm`, no overwrite | killed, 7 fail |
| M4 | no placeholder | killed (1, 2, 3) |
| M5 | name not held | killed (1, 3, 10a) |
| M6 | a second cancel when the destruction ends the poll | killed, 7 fail |
| M7 | destruction's wait unbounded (`await j.done`) | killed (13) |
| M7b | plain project's caller cancel not ended by a destruction | killed (12) |
| M8 | jobs ended one after another | killed (3) |
| M9 | refusal dropped in `enterJob` | killed (6) |
| M9b | refusal dropped in `transcriptionJob` | killed (6) |
| M10 | refusal kept after a failed destruction | killed (8, 11) |
| M11 | a job of another file ended too | killed (4b, 5, 7) |
| M12 | journal record left to rerun after a success | killed (9, 10b) |
| M13 | no re-offer after a failed destruction | killed (8) |
| M14 | `resumePending` pre-check removed | survived at first → test 14 added → killed |
| M15 | overwrite in the job's `finally` replaced by `rm` | survived: equivalent (that folder is always empty or the placeholder; no `await` between the listener's removal and that check) → the line was removed (67afd80) |

Not pinned by a test: the overwrite of outputs already published when a destruction lands during the publishing step itself (`worker-client.ts:797`, `shredPath` vs `rm`); it needs a copy seam inside `publish`; strictly safer than `rm`, left in.

## Ruling 8 — other places content can lie outside the stored files while background work runs (reported, not built)
| place | file:line | what lies where, how long | does a destruction end it? |
|---|---|---|---|
| OCR queue's own work folder `.tmp/worker-ocr-<uuid>/` | `import/ocr.ts:239-289` | after the worker job is done: `ocr.pdf` and its `.txt` (plain in a plain project, sealed otherwise) until `addOcrAsset` returns; removed by `fsp.rm` (no overwrite) in `finally` | Only while the job runs (now ended). If the worker job finished just before, the published text lies there until the store is refused; then unlinked, not overwritten. **NEEDS A RULING** |
| Viewing-copy queue `.tmp/worker-proxy-<uuid>/` | `import/proxies.ts:317-387` | same pattern: the proxy file until stored; `fsp.rm` | Same as OCR. **NEEDS A RULING** |
| Python worker's scratch `.work-<job id>` (TMPDIR of its tools) | `services/media-worker/ao_worker/jobs.py:125-138` | next to its output, i.e. INSIDE `worker-<id>/` | Yes: moved aside with the folder and shredded. A tool child still running with an open descriptor may go on writing into the unlinked inode (not readable by path). |
| Other worker temp files | `download.py:233` (`tools_dir`), `ocr.py:73`, `video_proxy.py:111`, `download.py:601` | stderr capture files (`TemporaryFile`, unlinked at creation) in the job's workdir; `.yt-dlp.sums.*` in the tools folder (no content) | Not content of a file; nothing to do. |
| Bulk Import `.tmp/batch-<id>/` | `import/bulk/run.ts:942, 1011-1040` | unpacked archive entries (the files being imported) for the life of the batch; `rm` | No. A file imported and then destroyed while its batch still runs leaves its unpacked copy until the batch ends, unlinked without overwrite. **NEEDS A RULING** |
| Link capture `.tmp/capture-<id>/` | `capture/link-capture.ts:344-361` | the downloaded media and metadata until the capture stores them; `rm` | The capture's own transcription step on the stored media IS a worker job on the stored path: now ended. The capture folder is not. Destroying a just-captured file mid-capture is an edge. **NEEDS A RULING** |
| Export in progress `.tmp/worker-export-<uuid>/` and its destination | `export/project-export.ts:582-584` | copies (decrypted for an export) of the files exported, then the export folder outside the library | No. An export of a file being destroyed can finish with a copy outside the library (outside what the certificate covers, as the notice says). **NEEDS A RULING** |
| Backup in progress | `export/backup.ts:968` | — | Yes (already): a destruction waits for a backup under `withProjectMaintenance` and then lists the backup among those that hold the data (R138 a). |
| Page-text worker thread | — | none found: PDF text is read in process (`extract/pdf.ts`, used by `find/file-check.ts`); worker threads exist only in `citation/sandbox.ts`, `capture/browser-capture.ts`, `import/bulk/patterns.ts` | n/a |
| The FR-825 lock's own removal | `tmp-registry.ts:34-46` (`holdPlace`) | at a lock, `worker-<id>/` is removed with `rmSync` (no overwrite) | Order "lock, then destruction" (test 10b): the decrypted copy was already unlinked by the lock without overwrite before the destruction began; the destruction finds only the placeholder. **NEEDS A RULING** (lock behaviour was to stay unchanged) |
| Crash sweep | `repo/repo.ts:589`, `worker-client.ts` `removeStaleTemp` | a crashed process's `worker-*` folders (incl. a `worker-<id>-<uuid>` aside folder a crash interrupted mid-shred) until the next writable open | Not in scope (ruling 6); the sweep unlinks, it does not overwrite. |

## NEEDS A RULING
1. **"The destruction never waits longer than that bound per job" vs "the job's promise settles".** Built: the destruction waits at most `LOCK_CANCEL_BOUND_MS` per job, all jobs together. The job ends at its own deadline (same instant), so in practice it has settled by the time the destruction returns (all tests assert it). A job inside a step that does not stop at a stop (its `finish` step, e.g. storing a transcript) is NOT waited for beyond the bound (test 13); its folder is destroyed all the same, and its journal outcome is settled when it ends. Options: (a) as built; (b) wait without bound for the job's promise. Recommend (a).
2. **The ended job's state in the service before the destruction returns.** The live transcription shows "stopped, nothing saved" as soon as it is ended; if the destruction then FAILS, the job is pending and runs again at the re-offer (and the service follows the rerun as a new run). Options: (a) as built; (b) show "waiting" (queued) until the destruction's outcome is known. Recommend (a): the common case is success.
3. **A second transcription of the recording during the destruction answers the busy words** (its ended job's record is pending until the destruction returns) rather than the "no longer there" words. Both existing; pinned. Recommend leaving.
4. **Unwritten end after success.** If the client is closed (or the journal write fails) before the success write, the ended record stays pending; a later rerun of a transcription is then cancelled by the service's rerun (recording gone), but a rerun of a job without a `prepare` (OCR, proxy, default re-offer) fails `INPUT_NOT_FOUND`, which is a failed record. Options: (a) leave (rare); (b) `resumePending` ends silently a record whose input is a destroyed asset. Recommend (b) in a later item.
5. The ruling-8 rows marked NEEDS A RULING above (OCR/proxy queue folders after the job, Bulk Import batch folder, link capture folder, export in progress, the lock's non-overwriting removal in the lock-then-destroy order).
6. `JobEndedByDestructionError`/`DestructionInProgressError` reaching a link capture or a profile capture are read there as "the media helper is not running" (`link-capture.ts:444`, `profile-capture.ts:1013`): existing words, not accurate. Only when a just-captured file is destroyed during its capture. Recommend leaving.

## Permission refusals
None. One test run was moved to the background by the tool's default 2-minute limit (I had not raised the call's time-out); I stopped it at once (TaskStop) and re-ran it in the foreground; every later run was in the foreground with a raised limit.

## Runs (each alone, foreground, `nice -n 10`, `NODE_OPTIONS=--use-openssl-ca`, `--testTimeout 120000`)
- `@ao/library` `src/fr834-destroy-ends-jobs.test.ts`: 16 passed ×3 (27 s each) — steady.
- `src/fr825-worker-lock.test.ts` 42 passed; `src/import/bulk/fr825-bulk-lock.test.ts` 6; `src/worker-client.test.ts` 30 passed, 2 skipped (as on base); `src/job-journal.test.ts` 28; `src/retention.test.ts` 23; `src/retention-plan-stale.test.ts` 14; `src/retention-plan-review.test.ts` 5; `src/retention-ocr-pending.test.ts` 5; `src/repo/destroy-rule.test.ts` 10; also `src/transcription-jobs.test.ts` 15, `src/job-journal-paths.test.ts` 26, `src/untranscribed.test.ts` 3, `src/import/queues-closed.test.ts` 2, `src/capture/link-capture.test.ts` 70 + 1 skipped, `src/import/attach.test.ts` 82.
- `@ao/library-service` `src/fr834-service-destroy.test.ts` 1; `src/fr825-service-lock.test.ts` 8; `src/transcription-jobs.test.ts` 40; `src/log-fields.test.ts` 13; destruction-route files `src/media.test.ts` 35, `src/fieldwork-governance.test.ts` 31, `src/close-during-attach.test.ts` 14, `src/server.test.ts` 167 passed, 1 skipped, 2 failed (the two known citation tests, no `pnpm fetch-csl` in the worktree).
- `pnpm --filter @ao/library typecheck` and `--filter @ao/library-service typecheck`: clean.
- `git status --short`: empty.

## Follow-up (Ruling R882)

Commit **915df41** `fix(library): a destruction covers the OCR and viewing-copy queues' own folders (FR-834)` (head). Product code: 69 changed lines (destroy-jobs.ts, import/ocr.ts, import/proxies.ts, worker-client.ts: test seam only). How the queues store their result is unchanged.

**Point 6, the order "destruction first, then a lock"**: test 10a already asserts the overwrite in that order with hard links: `fr834-destroy-ends-jobs.test.ts:658` `expect(await overwritten(links)).toEqual([true, true, true])`.

### A. What I chose, and why
The queue item registers itself and its own folder with the registry for the item's whole span. I did not add a separate `shredPath` in the queue's `finally`. That choice alone would leave the folder readable from the worker job's end until the store is refused. Because the store waits in the write queue, that refusal comes after the destruction has returned.
- `ocr.ts:243`, `proxies.ts:321`: `enterJob({ root, projectId, inputAsset: { sourceId, assetId }, folder: work })`, before the folder is made. The item matches by its original's asset, always (the asset rule of ruling 1). While a destruction of that file runs, `null` means the item does not start: no folder, result `PENDING`.
- `destroy-jobs.ts:154` (`endJobsOn`): at the abort, in the same tick, the folder is set aside with `setAsideAndHold`. An empty file holds its name, so a later write by the item's own steps fails. The destruction waits for the item at most the bound (the same `within` as for jobs, all together). It then overwrites and removes the aside folder with `shredPath`. Its empty file is removed and its name freed once the item has ended: at once, or when it ends (`destroy-jobs.ts:172`).
- `ocr.ts:286`, `proxies.ts:381`: an item cut by a destruction ends `PENDING`, whatever step failed. It is not recorded as failed. After a success the destruction's own change drops the entry (FR-832). After a failure it stays pending and runs again (test below).
- `ocr.ts:295`, `proxies.ts:393`: the `finally` leaves a cut folder to the destruction. Otherwise the folder is removed with `fsp.rm`, as today. Without a destruction there is no extra overwrite.
- **No deadlock**: `endJobsOn` runs before the destruction puts its change in the write queue. Its wait is bounded. A store waiting behind another change (test iii), or behind the destruction's own change, therefore costs at most the bound. That store then finds the empty file in place of its folder, fails, and the item ends `PENDING`.
- **What a store already copying keeps**: a store that opened its file before the cut finishes its copy from the open descriptor, because the folder is shredded only after the item ends or the bound expires. Its asset is then stored, just as if the store had finished first.
- Seams: `destroy-jobs.ts:68` `queueSeams.beforeStore` (`ocr.ts:260`, `proxies.ts:352`); `worker-client.ts:1306/1312` `publishSeams.afterFile`. Both run only when NODE_ENV is "test".

### Tests (`fr834-destroy-ends-jobs.test.ts:824ff`, 11 new; the file now has 27)
Hard links are taken beforehand and read as zeros over their full length.

| test | what it shows | before the change (seam only) |
|---|---|---|
| ocr (i), proxy (i) | Destruction while the worker job runs: the queue's own folder (a file put there) and the job's folder are overwritten; no queue folder; nothing readable under `.tmp`; only empty files left; all gone after the worker confirms. The entry is dropped; the result is PENDING; one cancel. | failed (the queue file was not overwritten) |
| ocr (ii), proxy (ii), proxy (ii) ENCRYPTED | After the worker job, before the store: the published files are overwritten (in the encrypted case, the decrypted `check.jpg` too); nothing under `.tmp` when `destroyRaw` returns; no derived asset; entry dropped. | failed (never held; timed out) |
| ocr (iii), proxy (iii) | Store waiting in the write queue (held by another turn): the folder is overwritten before the change (checked in `betweenPlanAndChange`); the destruction returns in < 2×bound; nothing under `.tmp`. | failed (not overwritten) |
| ocr, proxy: no destruction | Folder removed plainly: the links still hold the bytes; result stored. | passed (guard) |
| ocr: destruction fails | Entry stays pending, not failed; `resumePending` runs it to its end. | passed (guard) |
| B: during the publishing step | The first published file (linked when published) is overwritten and gone; result `JobEndedByDestructionError`. | passed (it tests code already there); killed by Q6 |

### Mutations (each alone, restored with `git checkout -- <file>`, whole FR-834 file)
| # | mutation | result |
|---|---|---|
| Q1a / Q1b | queue folder not covered (OCR / proxy) | killed: 4 / 4 |
| Q2 | registry removes the queue folder with `rm` (no overwrite) | killed: 7 |
| Q2b | the queue's `finally` removes plainly even when cut | **survived**: it removes only the empty file, because the content was already moved aside. It differs only when the move aside fails (the folder is then shredded in place), which no test reaches. |
| Q3a / Q3b | overwrite also without a destruction (OCR / proxy) | killed: 1 / 1 |
| Q4a / Q4b | cover dropped after the worker job | killed: 2 / 3 |
| Q5 | bound not applied to the queue item | killed: 2 (iii hangs) |
| Q6 | publishing-step overwrite replaced by `rm` | killed: 1 (B) |
| Q7 | cut item not mapped to PENDING (OCR) | killed: 2 |
| Q8 | queue folder's empty file never freed | killed: 8 |

### Runs (foreground, `nice -n 10`, one at a time)
- FR-834 file: 27/27 ×3 (≈28 s each).
- import/attach 82, import/queues-closed 2, service-support 31, job-journal-paths 26, repo/lock-guards 7. These are the files that drive the two queues; neither queue has a test file of its own.
- retention-ocr-pending 5, fr825-worker-lock 42.
- Service: fr834-service-destroy 1, fr825-service-lock 8.
- Both typechecks clean. `git status --short` empty.

### Needs a ruling or is uncertain
1. Q2b (above): keep the guard; no test pins it.
2. A store still copying when the bound expires (its write queue turn longer than 2 s) reads a file being overwritten. If the destruction then fails, that store could record zeros. This needs a store slower than the bound at that exact moment. Not built; options: an end check in the store (changes how the queues store, so it is out of scope here).
3. A tool still writing through an open descriptor after the cut writes into an unlinked inode (not readable by path), as for the worker's folder.
