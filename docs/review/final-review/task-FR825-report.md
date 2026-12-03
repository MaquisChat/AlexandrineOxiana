# FR-825 report — a lock ends an encrypted project's worker jobs and removes their unsealed working copies

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-825`, branch `fr-825-lock-ends-jobs` from 991bd4a. **Head 399acce.** Not pushed. Nothing under `docs/` edited. The Python worker is untouched. No new dependency. No new sentence a person reads. `git status --short` is empty.

Status: DONE_WITH_CONCERNS (one NEEDS A RULING, about ruling 3).

Commits:
- e8404fd: the engine mend and the engine tests.
- 392c5ed: the service tests.
- 3101e88: Bulk Import.
- 59702ae: more engine tests, and R142's old "may finish" test brought in line with the new rule.
- 0263ac0: two transcription tests brought in line with the new rule.
- a0bbaeb: a lock while a job is being sent waits at most the bound.
- 02f4168: a test stand-in made tolerant of a write the lock refuses.
- 399acce: more tests, and synchronous checks.

## The mechanism at the lock, and the bound

**The mechanism: `Repo.lockStopOf(projectId)`.** This is the lock's own existing stop (FR-769). Imports, attaches and lookups already carry it.
- For an encrypted project, `lockProject` aborts it **synchronously at its start** (`repo/projects.ts:647-650`). That happens before any key is wiped and before the promise is returned.
- A plain project's stop never aborts.
- An `abort` listener runs inside the `lockProject` call. Work it does synchronously is therefore finished when `lockProject` returns. That covers the service's lock route too: `state.ts:lockEncryptedNow` calls `lockProject` first and answers afterwards.

**Why not `lockPurges`.** Those hooks receive `(core, st)` and know nothing of running jobs. Using them would need a new registry of work folders in the repo core. `lockStopOf` is already per project and carries `ProjectLockedError`. It is also the stop the project's other running work uses. Each job adds one listener and removes it in its `finally`.

**The bound: `LOCK_CANCEL_BOUND_MS = 2_000`** (`packages/library/src/worker-client.ts:233`, exported).
- It is counted from the lock. It bounds how long the **job** (the `submit` promise) waits for the worker:
  - to answer `POST /jobs`, when the lock lands while the job is being sent;
  - to answer its single cancel;
  - to report the job ended.
- **The lock itself waits for none of this.** The folder goes inside `lockProject`.
- With a worker that never answers, `submit` rejects with `ProjectLockedError` once the bound has passed (each request carries `AbortSignal.timeout(remaining)`). The lock had already answered long before.

**An empty file takes the folder's place.** After the folder is removed, a worker that has not yet acted on the cancel may recreate its folders (`mkdir -p`) and write plain output.
- So the removal (`rmSync`) is followed by `writeFileSync(.tmp/worker-<id>, "", {flag: "wx", mode: 0o600})`.
- Anything the worker then writes under `.tmp/worker-<id>/…` fails with `ENOTDIR`.
- Writes into a file descriptor the worker already had open go to an unlinked inode, which nothing under the library's folder can reach.
- The job's `finally` removes the file once the worker has reported the job ended, or when the job was never sent.
- If the worker has not reported it within the bound, the empty file stays. It holds nothing, and its name is the job's UUID. The next sweep of `worker-*` removes it: a writable open, or `removeStaleTemp` when jobs are resubmitted at the unlock.

## What changed, per ruling (file:line at head)

### `packages/library/src/worker-client.ts`
- **Helpers, :227-283:**
  - `LOCK_CANCEL_BOUND_MS`.
  - `LockCut`, kept per run: when the lock cut the job, whether the job was sent, whether the cancel was sent, whether the worker reported the job ended.
  - `cutWorkFolder`: synchronous removal, then the empty file.
  - `sleepUnless`: a poll interval that ends at the lock.
- **:547-549 (rulings 1 and 4):** only a job of an **encrypted** project (`dataKey !== null`) takes the lock stop, and `lockedNow` is also true once the stop is aborted. A plain project takes no stop, and its job runs exactly as before.
- **:580-588 (ruling 1):** the listener `onLock` is registered right after the private work folder is made. A lock that lands before that is caught by the existing check at :591, before anything is decrypted.
- **:608-636:**
  - `cut.posted` is set before `POST /jobs`.
  - The POST is aborted `LOCK_CANCEL_BOUND_MS` after a lock that lands while the job is being sent.
  - A lock seen after the POST leads to `endForLock`: the single cancel and the bounded wait. Before this change there was a cancel and no wait.
- **:641-648 (ruling 1):** `poll` returns `undefined` at the lock. It checks the stop before and after each interval, the interval itself ends at the lock, and the lock aborts the `GET` in flight. Then comes `endForLock`, then cancelled-locked. The exception: if the caller's own signal was aborted too, the caller's outcome stands as before (CANCELLED, or the interrupt).
- **:656-658 (ruling 2):** a job the worker reported ended, on a project that is locked by now, is cancelled-locked whether or not it has a finish step. Before, only a job with a finish step was; a job without one published its outputs and wrote `done`.
- **:664-682 (ruling 2):** a lock while the outputs are being sealed removes the folder they are read from. The outputs already written are removed again, and the job is cancelled-locked. The same check runs again right after `publish`.
- **:696-703 (ruling 2):** any other error of a job the lock cut ends as a lock ends it: cancelled-locked, `ProjectLockedError`. An example is a step refused in the removed folder, such as the decryption.
- **:712-718 (`finally`):** the listener is removed. The folder, or the file in its place, is removed unless the worker may still be writing.
- **:723-760:** `poll(workerId, job, cut, lockStop)`. The caller's abort and the lock share one "cancel sent" flag, so the worker is asked only once.
- **:762:** `request(..., signal?)` gains an optional signal. Reading the body moved inside the same `try`, so an abort while reading is a `WorkerUnavailableError`, like any unreachable worker.
- **:791, :801:** `cancelForLock(id, projectId, guarded = true)` (called unguarded from inside the guarded publishing step), and `endForLock`.
- **:1061:** `publish(..., written = [])` records each file as it is written, for the removal above.

### `packages/library/src/import/bulk/run.ts` (ruling 6)
- **`cleanupAtLock`, about :1019-1034:** drops the name from `activeTemp` and removes the work folder **synchronously**, as `cleanup` does.
- **About :1121:** registered on the run's lock stop at the point where the run takes it (`lockStopOf`, as before).
- **About :1309:** removed in the run's `finally`.
- The run then ends as at any lock; its `cleanup` finds nothing left to remove.

### Ruling 7
Ruling 1 covers it, because the capture's download is a worker job of the encrypted project. Service test 3e proves it.

### Ruling 8, the items not built here
- **Crash leftovers:** engine test 11 keeps asserting today's behaviour, now labelled ruling 8.
- **Where the working copy lives:** not moved.
- **ExifTool check copies, Find's downloads, the worker itself:** untouched.
- **Windows:**
  - `rmSync` of a folder holding a file another process has open fails there with `EBUSY`/`EPERM`, whereas POSIX unlinks it at once. The worker holds its input and outputs open while it works, so on Windows the plain folder could outlive the lock until the worker lets go.
  - In that case the empty file cannot be created either (`EEXIST`). Both failures are caught and the job still ends.
  - The job's `finally`, or the next sweep, retries the removal.
  - Bulk Import has the same limit; the run's own `cleanup` retries at its end.
  - Not tested: there is no Windows machine here.

## Interface changes (ruling 9)
- **New export:** `LOCK_CANCEL_BOUND_MS` from `packages/library/src/worker-client.ts`. Nothing else public changed: `WorkerClient.submit`, `WorkerJob` and `JobResult` are unchanged, and `request`, `poll`, `cancelForLock` and `publish` are private.
- **Behaviour that callers of `submit` will see, for an encrypted project:**
  - At a lock, `submit` rejects at once with `ProjectLockedError` instead of running on. If the caller's own signal was aborted too, the caller's CANCELLED or interrupt is returned instead.
  - A job without a finish step no longer resolves after a lock.
  - This replaces R142's sentence "a job that started while its project was unlocked may finish", as rulings 1-2 say.
- **The service:** no code changed.

## Existing tests changed (each named)
1. **`packages/library/src/job-journal.test.ts`, "R142: a lock while a job runs > a lock while the job runs: it finishes with the key it captured…".**
   - It asserted the old R142 "may finish" behaviour.
   - It is renamed and now asserts: the job ends, nothing is published, the key is dropped, a cancel is sent, the job is cancelled-locked, and it runs once at the unlock.
2. **`apps/library-service/src/transcription-jobs.test.ts`, "I2: lock, unlock, lock, unlock in quick succession, and a restart".**
   - It expected ≥2 non-cancelled worker runs, because the first used to run on through the lock.
   - It now expects the first run to be cancelled and ≥1 non-cancelled run. "Stored exactly once" is unchanged.
3. **`apps/library-service/src/transcription-jobs.test.ts`, "R466 M6 (FR-392): a run that goes on after a lock and an unlock…".**
   - That situation can no longer happen for an encrypted project.
   - Rewritten as: the lock ends the run, it runs again at the unlock (R142), it is shown running (not waiting), and the jobs indicator follows it. Renamed "…, after FR-825: …".
4. **`apps/library-service/src/server.test.ts`, "worker jobs rerun at an unlock (Task 51 N-2)", helper `lockCancelledJob`.**
   - Its stand-in locks the project while taking the first job, then writes into the job's output, which the lock has now removed. Its handler threw and never answered.
   - The write is now wrapped in `try/catch`, as the real worker's tool would fail and the worker still answer.
   - All four tests are otherwise unchanged and pass.

## Tests

The three probe files were renamed with `git mv` (git records the engine file as a delete plus an add, because its content changed so much). Every `FR-825: this is the fault` assertion now asserts the rule.

All tests except the pins (engine 1, 6, 7 and 11; Bulk Import 5b) were seen FAILING against 991bd4a's `worker-client.ts` / `run.ts` and passing at head. The base file was put in place by `git show 991bd4a:… >` and restored with `git checkout --`.

### Engine: `packages/library/src/fr825-worker-lock.test.ts`, 15 tests
- **1** (pin of ruling 5): during the job, unlocked. Same files and modes as before; no cancel after 50 polls; gone once the job ends. Passes on base too.
- **2a:** a job with a finish step. Synchronously after `lockProject` returns, `in` and `out` are gone, and nothing plain remains. `ProjectLockedError`; one cancel; finish not called. The only change in the project's folder is the journal (sealed). The row is `cancelled` / `PROJECT_LOCKED`. No further cancel afterwards.
- **2b:** a job without a finish step (OCR). Nothing plain, nothing published (not even sealed), no `done`; cancelled-locked with the job kept.
- **3:** a worker that never answers the cancel (nor any poll). The lock answers and nothing is plain. `submit` ends no earlier than the bound and not much later. An empty file holds the folder's place.
- **3b:** a lock while the job is being sent, with a worker that never answers the POST. Ends within the bound; nothing plain.
- **4:** a worker that writes into `out` again after the cancel (it recreates the folders). Its late write fails; nothing plain after the job ends, nor 20 polls later.
- **5:** two jobs of the locked project and one of another encrypted, unlocked project. Only the locked project's two end. The other's input stays in place, its job is not cancelled, and it finishes.
- **6** (ruling 4): a plain project. A lock call during the job leaves the published contents and meta, the audit entries and the journal statuses the same as a run without one. Passes on base too.
- **7:** at the unlock, the transcription cut by the lock runs again exactly once (R142), then never again. Passes on base too: it is a pin.
- **8:** the caller's own abort still gives CANCELLED as before. A caller's never-aborted signal plus a lock gives `ProjectLockedError`. A lock plus the caller's abort in the same turn (as captures are ended) gives CANCELLED and a single cancel request.
- **9:** a lock just before the input is decrypted. Nothing decrypted under the library's folder; nothing sent to the worker; cancelled-locked.
- **10:** a lock after the job ended, before the first output is sealed. Nothing published; cancelled-locked; no cancel (the worker had already ended the job).
- **10b:** a lock at the moment the worker reports "done", before publishing.
- **10c:** a lock between two sealed outputs. The output already sealed is removed again.
- **11** (ruling 8, not built): crash leftovers. Same behaviour as today.

### Service: `apps/library-service/src/fr825-service-lock.test.ts`, 7 tests (all 7 failed on base)
- **3a:** a single transcription.
- **3b:** a transcription from the transcription list.
- **3c:** OCR.
- **3d:** image and video viewing copies.
- **3e:** a link capture's download (ruling 7).

For each of these, nothing is plain when the lock route has answered, nor three polls later, and the cancel is asked exactly once.

- **3f** (ruling 3), the unlock afterwards: an OCR and a viewing copy cut by the lock are not failed, are still pending in their sources, and run again at the unlock. The OCR text is stored exactly once.

### Bulk Import: `packages/library/src/import/bulk/fr825-bulk-lock.test.ts`, 2 tests
- **5:** synchronously after `lockProject` returns, `.tmp/batch-<id>/` is gone. The run then ends as at a lock: `failed`, 0 item failures. Failed on base.
- **5b** (ruling 4): a plain project. The folder stays through a lock call and the run finishes. Passes on base too.

## Mutation table (each alone, run against the engine or Bulk Import test file, restored with `git checkout -- <file>`)

| # | Mutation (file) | Result |
|---|---|---|
| M1 | no lock listener (worker-client) | killed: 2a, 2b, 3, 3b, 4, 5, 8, 9, 10 |
| M2 | no empty file in the folder's place | killed: 3, 4 |
| M3 | poll blind to the lock | killed: 2a, 2b, 3, 4, 5, 8 |
| M4 | no cancel sent at the lock | killed: 2a, 2b, 3, 4, 5, 8 |
| M5 | cancel request without a timeout | killed: 3 |
| M6 | the pre-publish lock check only for jobs with a finish step (the old line) | **survived** (equivalent here, see below) |
| M7 | a publish error during a lock not converted (no removal of what was written) | survived at first; **killed by 10c** (added) |
| M8 | the catch does not turn a cut job's other errors into cancelled-locked | killed: 3b, 9 |
| M9 | `finally` always removes (ignores whether the worker reported the end) | killed: 3 |
| M10 | no wait for the worker's report (`ended` set at once) | killed: 4 |
| M11 | the caller's own abort ignored when the lock cut | killed: 8 |
| M12 | `posted` never set | killed: 3 |
| M13 | `lockedNow` reads only the stop (drops `isUnlocked`) | **survived** (equivalent: for an encrypted project the stop is aborted exactly when the project is locked) |
| M14 | the POST not bounded at a lock | killed: 3b |
| M15 | the lock cuts the job but does not remove the folder | killed: 10 tests |
| M16 | published files not removed at a lock | killed: 10c (5 also failed in that run) |
| M17 | the engine's removal at the lock made asynchronous | killed: 2a, 3, 4 (after synchronous checks were added) |
| B1 | Bulk: no listener on the lock stop (run.ts) | killed: 5 |
| B2 | Bulk: the removal at the lock made asynchronous | survived at first; **killed by the synchronous check** added to 5 |

**M6 is a defensive line no test can tell apart.** Whenever the line would act (the project is locked after the worker has reported the end), the lock has already removed the folder. `publish` then fails, and the publish catch (:672-674) leads to cancelled-locked anyway. The line is kept so that ruling 2 is stated where it applies, and so that nothing is sealed in vain.

## NEEDS A RULING

### 1. Ruling 3: OCR and viewing copies cut by a lock are run TWICE at the unlock

**What the ruling says.** Make OCR and viewing copies come back the way a transcription does, IF the existing machinery allows it.

**What I found.** They do come back, through their queues:
- A cut job surfaces to its queue as `ProjectLockedError`. The queue treats that as `"PENDING"`: `import/ocr.ts:300`, `import/proxies.ts:388` (`isLockedRefusal`).
- The job therefore stays in the source's `pendingOcr` / `pendingProxies`, is not failed, and has no "failed" entry for the researcher.
- At the unlock, the service calls `resumeProject(s, id, { workerJobs: true })` (`apps/library-service/src/state.ts:2838`). That runs `ocrQueueFor(...).resumePending` and `proxyQueueFor(...).resumePending` (`state.ts:2213-2214`).
- They run the job again and store its result. Service test 3f proves it: the OCR text is stored exactly once.
- So no new sentence or screen is needed.

**The duplicate.** Rulings 1-2 make the lock write R142's cancelled-locked line with the job kept. The same unlock also runs `resumeWorkerJobs` (`state.ts:2180-2205`), which reruns that journal record through `WorkerClient.resumePending`.
- `prepare` (`transcriptions.rerun`, `apps/library-service/src/transcriptions.ts:186-187`) returns `undefined` for anything that is not a transcription.
- The rerun therefore runs with no finish step, publishing its output (sealed) into the first caller's work folder (`.tmp/worker-ocr-<uuid>/`). That caller has gone, so nobody stores the output.
- The output stays until the next writable open sweeps `worker-*`.
- Test 3f sees three worker jobs of each kind: the cut one, the queue's, and the journal's.
- Nothing is readable: the output is sealed.
- The same happened before this change, but only when a lock landed just before or just after the job was sent (`worker-client.ts` :591/:631 paths). Now it happens for every lock during an OCR or a viewing copy.

**Options:**
- **(A)** For a job **without a finish step**, write the lock's line as cancelled with `PROJECT_LOCKED` but **without the job**, so it is not resubmitted from the journal. The queue's own record, in source.json, is what brings it back. This is one line in `cancelForLock`, plus test 2b's `kept` changing to `false`.
- **(B)** Keep it as built: wasted OCR or transcoding work at every such unlock, and a sealed leftover until the next open.
- **(C)** Make `resumePending` skip a no-finish record whose output folder belonged to a caller that is gone. That is a new mechanism.

**Recommendation: (A).** A job without a finish step has no caller to take its output on a rerun, so its journal rerun can never be stored. For these kinds the queues are already the record. I did not build it, because ruling 2 names the cancelled-locked line "so that the job is not lost", and (A) changes what that line keeps.

### 2. Smaller points, for the coordinator to know

- **The worker that never confirms.** If the worker has not reported the job ended within 2 s, the empty file stays in the folder's place. The next sweep removes it, and `removeStaleTemp` runs at the unlock's resubmission. A worker still writing after that sweep (more than 2 s after the cancel, at least until the unlock) could recreate the folder and write plain. The real worker kills its tools on cancel. Its reaction time was not measured here, because the real worker was not started.
- **Captures.** If the caller's own signal is aborted in the same turn as the lock (as `endCaptures` does), the job ends with the caller's CANCELLED and a `cancelled` line, not cancelled-locked. This keeps a capture's outcome as it was ("the caller's own abort still works as before"). Both lines are sealed.

## Runs (last summary line of each, single files in the foreground, `nice -n 10`)

The machine was shared. My first loop over the engine files ran past the tool's 600 s foreground limit and was moved to the background by the tool. It was one sequential loop with no parallel runs. After that, every run was kept under the limit in the foreground.

**The three renamed files, three times each at the end — steady:**
- `@ao/library src/fr825-worker-lock.test.ts`: 15 passed (15), three times.
- `@ao/library src/import/bulk/fr825-bulk-lock.test.ts`: 2 passed (2), three times.
- `@ao/library-service src/fr825-service-lock.test.ts`: 7 passed (7), three times.

**`@ao/library`:**
- `src/worker-client.test.ts`: 30 passed, 2 skipped (32).
- `src/job-journal.test.ts`: 28 passed (28).
- `src/repo/lock-stop.test.ts`: 5 passed (5).
- `src/repo/lock-pending.test.ts`: 3 passed (3).
- `src/import/bulk/bulk-abandon.test.ts`: 50 passed (50).
- `src/job-journal-paths.test.ts`: 26 passed (26).
- `src/import/attach.test.ts`: 82 passed (82).
- `src/import/attach-closing.test.ts`: 5 passed (5).
- `src/import/queues-closed.test.ts`: 2 passed (2).
- `src/import/bulk/bulk.test.ts`: 134 passed (134).
- `src/import/bulk/readers-locked.test.ts`: 4 passed (4).
- `src/repo/lock-guards.test.ts`: 7 passed (7).
- `src/service-support.test.ts`: 31 passed (31).
- `src/capture/download-run.test.ts`: 37 passed (37).
- `src/capture/link-capture-locked.test.ts`: 3 passed (3).
- `src/capture/link-capture.test.ts`: 70 passed, 1 skipped (71).
- `src/capture/profile-capture.test.ts`: 69 passed (69).
- `src/transcription-jobs.test.ts`: 15 passed (15).
- `src/transcript-store.test.ts`: 6 passed (6).
- `src/import/device.test.ts`: 14 passed, 14 skipped (28).
- `src/import/watch.test.ts`: 149 passed (149).
- `src/import/zotero-local.test.ts`: 85 passed (85).
- `src/export/project-export.test.ts`: 24 passed (24).
- `src/worker-tools.test.ts`: 10 passed (10).
- `src/capture/estimate.test.ts`: 3 passed (3).
- `src/repo/lock-mid-read.test.ts`: 2 failed (exportBibliography, citeSources), all else passed. **Environmental:** `CslBundleMissingError: No citation styles are available (the CSL bundle is not set up)`. `pnpm fetch-csl` has not been run in this worktree.
- The capture, transcription-jobs and attach files were run again after the last product change: same counts.
- No OCR- or proxies-only test file exists in `packages/library`. The queues are exercised by attach, watch, bulk, zotero-local, device, queues-closed and attach-closing above.

**`@ao/library-service`:**
- `src/transcription-jobs.test.ts`: 40 passed (40).
- `src/transcription-list-routes.test.ts`: 24 passed (24).
- `src/lock-clears-import-memory.test.ts`: 15 passed (15).
- `src/lock-during-change.test.ts`: 3 passed (3).
- `src/capture-queues.test.ts`: 33 passed (33).
- `src/downloads-routes.test.ts`: 47 passed (47).
- `src/lock-during-lookups.test.ts`: 8 passed (8).
- `src/media.test.ts`: 35 passed (35).
- `src/server.test.ts` (holds OCR, proxies, locks and the rerun at an unlock): 167 passed, 1 skipped, 2 failed. The 2 are POST /cite and POST /bibliography: the same environmental CSL bundle.

**Typecheck:**
- `nice -n 10 pnpm --filter @ao/library typecheck`: clean.
- `nice -n 10 pnpm --filter @ao/library-service typecheck`: clean.

## Scratch files
`/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/` holds the mutation runner (`mut/`) and the run logs. All are mine, in the session's own scratchpad. Nothing was written to a shared folder.
