# Round 19, batch H — report (FR-781)

Branch `r19-h-purge`, worktree `.claude/worktrees/kg-3b`, base 605215c. Two commits: **434c56b** `fix(library): FR-781 — at a project's lock, its remembered dry runs and a paused batch's run leave memory`, and after the coordinator's ruling (R715) **9ef4591** `fix(library-service): R715 — a close of the library drops the dry runs remembered for its projects`. Head **9ef4591**. Not pushed. `git status --short` is empty.

## What I found: the import's in-memory structures

These are the structures of the bulk import, its routes and the service's import state that hold something of a project between requests.

| # | Structure (file:line at 605215c) | What it holds | Identifying? | Cleared by a lock before the mend? | Now | Cleared at a close? |
|---|---|---|---|---|---|---|
| 1 | `lastScans`, `packages/library/src/import/bulk/space.ts:120` (written by `rememberScan` :126 from `spaceOfScan`, run.ts:2755) | The latest dry run of each source. The key is projectId, kind, **location (the folder or file path)** and **the approved folders and files as plain paths** (`approvalsKey` :116). The value is byte totals and a time. | **Yes**: the folder path and the approved paths. This covers both items FR-781 names. The "approved file paths" in memory are these keys. | **No.** They stay until 64 newer scans push them out. A dry run that finished its scan just before the lock also remembered the scan and then was refused (`spaceOfScan` remembers before the `lockStop.aborted` check at run.ts:2916). | **Dropped at the encrypted project's lock** (see below). | **No** before 9ef4591 (module-level map, keyed by project id; a close clears the key ring without the lock stop). **Now yes** (R715). |
| 2 | A **paused** batch's `Run` object (run.ts:750–830; kept alive by the service's `session.batches`, state.ts:203, by `runListeners` batch.ts:34 and by `activeBatches` batch.ts:25) | `rec` (source.location path, `secret`, outsideApprovals HMACs), `latest` (journal lines; for a folder import each item key is the file's relative path), `fileOwners` (real paths), `fileNotes`, `known`, `OutsidePolicy` (roots), `dedupe`, `lookup`. | **Yes** | **No.** A run waiting at its pause gate (run.ts:1069) was never woken by the lock: it held all of this until someone resumed it, and after the unlock "Resume" carried on in place with that memory. | **Ends at the encrypted project's lock**, left paused on disk. | Yes, already: `closeLibrary` → `suspendBatches` ends a paused run (suspend wakes its gate), left paused on disk. |
| 3 | A **running** batch's `Run` (same fields), `session.batches`, `runListeners`, `activeBatches` | as #2 | Yes | **Yes, already** (FR-769/FR-771, round 18): the lock stop ends its lookups and its scan, its next write is refused, and the run ends. `followBatch` (state.ts:1357) and the run's `finally` (run.ts:1162–1166) let it go. Covered by `lock-during-zotero.test.ts`. | unchanged | Yes, already: suspended (paused on disk); one that cannot reach a safe point is cancelled and its next write is refused (LibraryClosedError). |
| 4 | `unsavedStops`, batch.ts:31 | batch id → a stopping sentence (one of the fixed `STOPPED_NOTE` sentences) | No (a random id and a fixed sentence) | No | Left as is: the report shows it after the unlock (round 18's accepted "interrupted" picture, R706/R708). | No; not identifying (a random id and a fixed sentence), kept so the report says why the batch stopped (R413 b). Left as is, as at a lock. |
| 5 | `activeBatches` / `active`, batch.ts:25 | batch ids running in this process | No (random ids) | Emptied when the run ends (#3, and #2 now) | unchanged | Emptied as each run ends (#2, #3). |
| 6 | `runListeners`, batch.ts:34 | batch id → a closure over the Run | Holds #2/#3 | As #3, and #2 now | unchanged | As #2, #3. |
| 7 | `session.batches` (service), state.ts:203 | batch id → {projectId, handle} | Keeps the Run reachable | As #3, and #2 now | unchanged | Dropped with the session (`this.session = undefined`). |
| 8 | `activeTemp` (work folder names `batch-<id>`, `batch-dry-<id>`) | names made of random ids | No | Emptied at the run's or dry run's end | unchanged | Emptied as runs and dry runs end. |
| 9 | `numbering` (run.ts:2545), approved-folders `lock` (approved-folders.ts:82), `project-queue.ts` tails and turn counts | promise chains, counters by project id | No | n/a | unchanged | n/a (no data). |
| 10 | The library's approved import folders (approved-folders.ts) | absolute paths, per library | Yes, but **on disk in the device's settings**, read on each use, not kept in memory. They are per library, not per project. | n/a (not memory) | unchanged (not this item) | n/a (on disk, device settings). |
| 11 | Dry run locals (`dryRun`, run.ts:2777: summary, dedupe, OutsidePolicy, throwaway secret, `shas`, `fileOwners`) | paths, titles | Yes | Dropped with the request (R708 I1 stops a dry run at the lock) | unchanged | Dropped with the request. |
| 12 | Zotero claims (`state.zoteroSync.claim`) | "user:42"-style library refs | No | n/a | not mine (R706) | Released when the batch ends (not mine). |
| 13 | The wizard's preview, source choice and approvals | the dry-run summary, paths | Yes | This is the interface's React state, not the service's | not mine (the interface is out of scope beyond rule 3) | Interface state (not mine). |

**Count:** 13 structures. Before the mend, a lock left identifying data in **2** of them (#1 and #2). A close left it in **1** (#1, the remembered scans, for encrypted and plain projects alike). After both commits, neither a lock nor a close leaves any.

**Log lines (rule 4):** these paths write only `deps.debug` notes that start with "bulk import" and use `errorForLog`: kind, class, code, syscall, errno and the program's own stack frames, never the message (run.ts:353). The service's `importLog` (state.ts:1825) passes on only those notes. The dry run and `rememberScan` write nothing. The mend adds no log line.

## What I built

1. **Remembered scans under the lock stop.** `rememberScan` now takes the project's lock stop (space.ts:140). It is the same `Repo.lockStopOf` signal that the dry run already carries (run.ts:2781), passed through `spaceOfScan` (run.ts:2762–2764, 2924).
   - If the stop has already ended (the project is locked, or a lock of it is pending), nothing is remembered.
   - Otherwise the scan is remembered, and the stop is told once (`forgetAtLock`, a WeakSet, space.ts:126) to drop every scan of that project when it ends (`forgetScans`, space.ts:129).
   - `lockProject` ends an encrypted project's stop synchronously, before the purge and the key's removal. So every scan of that project, the paths in their keys included, goes at that moment. A scan that ends after the lock is not kept.
   - Other projects' scans are not touched.
   - There is no new mechanism. I did not use `lockPurges`, because its entries run for plain projects too. The lock stop is the one the lookups, the import, the sync and the dry run already use.
2. **A paused run ends at the lock.** At its pause gate the run also wakes when the project's lock stop ends (run.ts:1069–1077). The listener is removed after each wake. Locked while paused, it takes the suspend path (run.ts:1079–1081): the record was just checkpointed "paused", nothing more is written, `done` settles with `paused`, and the service lets the handle go. After the unlock the batch is listed "paused" and "Resume" resumes it from its record.
3. **Test seam:** `rememberedScanKeysOf(projectId)` (space.ts:163), exported from `@ao/library`. It returns the keys only when `NODE_ENV === "test"` (R47) and an empty list otherwise. It is new: no seam to read `lastScans` existed.

**A project that is not encrypted** has nothing to lock: its stop never ends (`lockStopOf`, projects.ts:593). Its lock route answers 200 `{ unlocked: false }`, its remembered scans stay, and a paused run of it stays paused and resumes in place. This is the same as its lookups, captures and downloads today. A test asserts it.

## What the person sees after the unlock (rule 3)

- **A batch that was running:** unchanged from round 18. It is shown "interrupted" and is resumable (R706, R708).
- **A batch that was paused:** shown "paused", and Resume finishes it, each item once (tested).
- **A preview that was remembered:** the existing path for "no scan remembered" is R436 b (space.ts:7–8, `preflightSpace` run.ts:645–646). The start is not refused and is not checked for room; the run's check before each item's files still protects.
  - So a **Start** from the wizard's earlier preview, sent after lock and unlock, answers 200, and the batch runs to "finished". Before the mend it was refused with the forgotten scan's room sentence. That is the same answer as for a scan older than 30 minutes.
  - **A preview asked again** gives exactly the same summary, is remembered again, and the next Start goes by it: 400, with the scan's own sentence as the message.
  - Nothing breaks, and no new sentence is needed.

## Tests (each failed first)

`apps/library-service/src/lock-clears-import-memory.test.ts` (new, 6 tests):

1. The locked project's scans go, together with its folder and approved folder and file paths (asserted present first). Another encrypted project's scans stay the same. Nothing comes back at the unlock. **Failed first:** `expected [ Array(1) ] to deeply equal []`.
2. A dry run whose scan was remembered just before the lock (held at the free-room question through `bulkSpaceSeams.freeSpace`) is refused 423 with "The project is locked. Unlock it, then try again." and remembers nothing. **Failed first** (the entry stayed).
3. After lock and unlock, a Start from the earlier preview: 200, "finished", 2 sources. **Failed first:** 400 VALIDATION with the forgotten scan's sentence.
4. After lock and unlock, the preview asked again equals the first, is remembered again, and the Start is refused 400 with that same `spaceWarning`. **Guard:** it passed before the mend, as expected, since it pins the "ask again" path.
5. A paused batch of an encrypted project ends at the lock with "paused"; `session.batches` no longer holds it. Another encrypted project's paused run is still held, and resumes in place to "finished". After the unlock A is "paused", resumes from its record and finishes with 3 sources and 0 failed. **Failed first** by the time limit: the run never ended at the lock. With only the wake kept and the suspend line removed, it fails with `expected 'failed' to be 'paused'`.
6. Plain project: the lock answers `{ unlocked: false }`, its scans stay the same, and its paused run stays and resumes in place. **Guard:** it passed before the mend.

`packages/library/src/import/bulk/space.test.ts` (2 added, as unit guards on the two halves of the mend; I checked them by mutation):
- "a scan whose project is already locked … is not remembered": fails without the early return.
- "the end of a project's stop drops every scan remembered for it, and no other project's": fails without the abort hook.

**How the paused test reaches the pause:** it starts the batch through `session.bulk.startBatch` and pauses it synchronously, before any item is done. It then follows the batch with `state.followBatch`, as the route does. To know when the paused record is saved, it wraps `repo.mutate` and watches the `import.batch.save` call, restoring the wrapper afterwards and in `onTestFinished`. It then waits one `setImmediate` turn so that the run's own continuation, which does no I/O, reaches the gate. Every held promise is released in `onTestFinished`.

**Researcher-visible sentences:** none new or changed.

**Existing tests changed:** none.

## NEEDS A RULING

None open. The point I raised (a library close did not clear the remembered scans) was ruled by the coordinator (R715): **at a library close, clear them**, along with any other structure in the table that a close leaves standing. Built in 9ef4591; see below.

## R715 — a close of the library (9ef4591)

**What a close does (checked against each structure; see the table's last column).** `closeLibrary` (state.ts:1525) is the one path for every close:
- the researcher's Close (`/libraries/close`);
- opening or creating or reconnecting another library;
- a move (`runMove`, routes/libraries.ts: `quiesce` suspends the batches, the library is moved, the new place is opened, then `state.closeLibrary()` closes the old session);
- the service's end (`shutdown`).

It already ended every Run (paused or running) by suspending it, and dropped the session's registry. Before 9ef4591 the only structure it left standing was #1, the remembered scans. These are a module-level map that outlived the session, keyed under the folders' and approved files' paths, for encrypted and plain projects alike. `unsavedStops` (#4) also outlives it, but holds a random batch id and one of the fixed stopping sentences, nothing identifying. I kept it, as at a lock, because the report shows it to say why a batch stopped (R413 b).

**Built.**
- Each remembered scan now carries the id of the library it was made in: `rememberScan` takes `libraryId` (space.ts:140ff), and the value is `{ …, at, libraryId }` (space.ts:122).
- `forgetLibraryScans(libraryId)` (space.ts:174) drops every scan of that library, whatever its project, and no other library's.
- It is called where the close clears the keys, right after `s.ring.clear()` (state.ts:1599). That is the close path's own clearing, not a second mechanism.
- A dry run that ends while its library is closing is not remembered: `spaceOfScan` remembers only when `!isClosed(lib)` (run.ts:2765–2767). The library's handle is marked closed at the start of its close, before the clearing runs, so no scan can land after it.
- The service holds one library at a time. Another library's scans, if any were left, are not touched (unit test).
- After a move, the library at its new place has the same id. The old session's clearing runs after the new place is opened, but before it is adopted, so nothing can be remembered in between.

**What the person sees after reopening:** as after an unlock. The scan must be asked again. A Start from the wizard's earlier preview answers 200 and runs to "finished" by the rule for none (R436 b). A paused batch is still "paused" and resumes from its record.

**Tests (R715), in `lock-clears-import-memory.test.ts`. Each failed first: `expected [ Array(1) ] to deeply equal []`.**
7. Close. Encrypted A and plain C each have a tight dry run remembered (with approved folder and file paths), and C has a paused folder batch. After `/libraries/close`, the seam shows nothing for A or C, and the paused batch's run settles "paused". Reopened with `/libraries/open`, there is still nothing. After unlocking A, a Start for A and for C each answers 200 and finishes, where before the mend it was refused 400 with the forgotten scan's sentence. C's paused batch is listed "paused", resumes, and finishes (5 sources).
8. Move (it goes through `closeLibrary`; path above). Plain C has a tight scan remembered. `/libraries/move` ends `"done":true`, the session is at the new root, and the seam shows nothing for C. A Start answers 200 and finishes. The scan asked again is remembered again.

**Unit test** in `space.test.ts`: "R715: a close of a library drops every scan remembered in it, whatever its project; another library's stay." It is new together with the function it tests.

**Not tested:** the `!isClosed(lib)` guard, for a dry run that ends while its library is closing. I found no seam to hold a folder dry run between its scan and the remembering. It is one line, read with the close's order above.

## Found beyond the brief

- See NEEDS A RULING above.
- **A paused Zotero sync batch** would also now end at its project's lock with "paused". As far as I can read, the sync never pauses its own batch: it suspends and stops through other paths, and the route refuses Pause for it (R250 k). So I expect no change for the sync. I did not run the sync's test files.
- In the room sentence of test 3, 1.5 MB is shown as "2 MB of files to copy". That is existing rounding (`sizeWords`) and not changed.

## Runs (last summary line of each)

After 9ef4591 (R715):
- `vitest run src/lock-clears-import-memory.test.ts`, before the R715 mend (`-t R715`): `Tests 2 failed | 6 skipped (8)`.
- `vitest run src/lock-clears-import-memory.test.ts`, after the R715 mend: `Tests 8 passed (8)`.
- The move test re-run alone: `Tests 1 passed | 7 skipped (8)`.
- `vitest run src/import/bulk/space.test.ts` (library): `Tests 18 passed (18)`.
- `vitest run src/move-finish.test.ts`: `Tests 48 passed (48)`.
- `pnpm --filter @ao/library typecheck`: no errors.
- `pnpm --filter @ao/library-service typecheck`: no errors.

At 434c56b (FR-781):

- `vitest run src/lock-clears-import-memory.test.ts`, before the mend: `6 tests | 4 failed`.
- `vitest run src/lock-clears-import-memory.test.ts`, after the mend: `Tests 6 passed (6)`.
- `vitest run src/import/bulk/space.test.ts` (library): `Tests 17 passed (17)`.
- `vitest run src/lock-during-zotero.test.ts`: `Tests 15 passed (15)`.
- `vitest run src/lock-during-lookups.test.ts`: `Tests 8 passed (8)`.
- `vitest run src/import/bulk/bulk.test.ts` (library): `Tests 103 passed (103)`.
- Mutation checks:
  - early return removed: 1 failed.
  - abort hook removed: 1 failed.
  - suspend line removed: 1 failed (`expected 'failed' to be 'paused'`).
- `pnpm --filter @ao/library typecheck`: no errors.
- `pnpm --filter @ao/library-service typecheck`: no errors.

## Fix round (R716)

A fresh implementer. Two commits on `r19-h-purge`: **87d738b** `fix(library-service): R716 I1 — Cancel on a paused batch with no run in memory cancels it from its record` and **f378a46** `test(library-service): R716 M1, M2 — …`. Head **f378a46**. Not pushed. `git status --short` is empty. Nothing in `import/attach.ts`, `repo/` or `fs/` was touched.

### I1 — "Cancel import" on a paused batch with no run in memory

**What a running batch's cancel leaves (found in `Run.run`, run.ts):** the run wakes at its pause gate, stops, flushes, sets `cancelled`, then writes the end's notes over all of the batch's journal lines (deleted-here, deleted-in-Zotero, removed-here, file-name patterns switched off), syncs the record (`state` "cancelled"; `counts` and `countsDetail` from the journal; `createdSourceIds`; `governance` unchanged), and saves it with `finishedAt` (`checkpoint("cancelled", true)`, op `import.batch.save`, governed by the bookkeeping request). Then it writes the report (op `import.report`) and the audit event `import.batch` (state "cancelled", counts only). The batch stays resumable (a cancelled batch can be resumed, R99 I3). Each run also drops an earlier run's stop note and `stopCause` when it begins.

**Built:**
- `cancelSavedBatch(deps, projectId, batchId)`, packages/library/src/import/bulk/run.ts:2740. It is exported as `BulkImport.cancelSavedBatch` (index.ts:28, :47), next to `resumeBatch`.
  - It takes the batch into the running set before anything is awaited, so a resume at the same time is refused, and it is refused itself while a run of the batch is in this process (R61).
  - It refuses: a locked project (`LOCKED_REFUSAL`, kind `locked`, and also when a lock lands during the change); unknown (`NotFoundError`); finished or undone ("This import has already finished.", kind `finished`); any other state, such as cancelled or failed ("This import is not running.", kind `running` → 409, as the route says it).
  - It then drops the stop note and `stopCause` as a run's start does, and computes the record with **the same functions the run now uses**. I took these three out of `Run`, unchanged in substance: `createdIdsOf` (:2670, used by the constructor :832), `recordCounts` (:2677, used by `syncRecord` :911) and `endNotes` (:2709, used at the run's end :1118). It sets `finishedAt`, saves through `saveRecord` (one governed change, `repo.mutate`, crash-safe through the transaction marker), then `writeBatchReport` (the report and the `import.batch` audit event).
  - It returns `{ batchId, state: "cancelled", counts }`, the same as the run's `done`.
- The route, apps/library-service/src/routes/import.ts:165–173. A **cancel** of a batch shown as `paused` or `interrupted` with no run in memory calls it. It publishes the `import.progress` event the screen would get from a running batch's end (`state`, `counts`) and `publishState`, and answers `{ batchId, action: "cancel" }` (200), as for a running batch. Every other case keeps the route's existing answers. Pause is unchanged; StepRun shows no Pause for a paused batch (StepRun.tsx:191–199: Resume replaces Pause).

**The record comparison** (test 1). B is cancelled with its run in memory; A is cancelled from its record after a lock and unlock. Both are paused after one item, from the same folder. The records are equal in every field except `id`, `projectId`, `startedAt`, `finishedAt` (present in both), `secret` and `createdSourceIds` (compared by number). The fields compared are `number`, `dir`, `source`, `options`, `state`, `counts`, `createdCollectionIds`, `createdTagIds`, `governance`, `notes`, `total` and `ocrQueued`. The approvals outside the folder are left empty in these batches, because their HMACs are keyed by the batch's secret. The reports are equal too, without batch id, times and review ids. I checked by mutation that the comparison is live: without the `finishedAt` line it fails.

**Tests (each failed first unless said):**
- apps/library-service/src/lock-clears-import-memory.test.ts, describe "R716":
  1. ":514" Encrypted A, paused after an item, then locked and unlocked. Pause stays 409 `{"code":"CONFLICT","message":"This import is not running.","reason":"paused"}` and writes nothing. Cancel answers 200 `{batchId, action:"cancel"}`. The record and report equal B's (above), and the audit has `import.batch` with state cancelled. **Failed first:** 409 "This import is not running." reason paused.
  2. ":566" The cancel's answer and its `import.progress` event equal a running batch's. **Failed first** (409).
  3. ":591" Close and reopen (plain C against plain D): the same answer, record, report and audit. **Failed first** (409).
  4. ":623" Locked project: see NEEDS A RULING. **Passed before the mend** (it pins the existing answer).
  5. ":641" The race, both orders, each held at its first record save.
     - Cancel first: the resume gets 409 `{"code":"CONFLICT","message":"This import is already running."}`, the cancel gets 200, the batch is cancelled, and the sources stay at 1.
     - Resume first: the cancel gets the same 409, and the resume finishes (3 sources).
     - **Failed first** (timed out: the cancel never saved).
- packages/library/src/import/bulk/cancel-saved.test.ts (new, 4 tests): a paused batch with no run is cancelled through exactly two governed changes (`import.batch.save`, then `import.report`, each with the bookkeeping request), with the audit event, counts unchanged and nothing more imported; an interrupted batch (the record left "running", as a crash leaves it) likewise; it refuses finished, undone, cancelled, running in this process and unknown batches, writing nothing (record and audit unchanged); a locked project is refused with the locked refusal and its batch is cancelled once unlocked. **All 4 failed first** (`cancelSavedBatch is not a function`).

**Sentences a person can see on these paths (none new or changed):**
- "This import is not running.": routes/import.ts:174 (pause; a cancel of a cancelled or failed batch), and the engine's refusal run.ts:2750.
- "This import is already running.": run.ts:2741 (the sentence `resumeBatch` already has, run.ts:2617).
- "This import has already finished.": routes/import.ts:175; run.ts:2749.
- "The project is locked. Unlock it, then try again.": `LOCKED_REFUSAL`, run.ts:659, as the reason under errors.ts:124's "This project is locked. Its passphrase is needed." (423).
- "That import was not found.": errors.ts:95 through routes/import.ts:75.

### Minors
- **M1:** test ":219" is renamed to say what it shows: "a dry run locked while it asks for the free room (its scan already remembered) is refused as locked and keeps nothing". Before, it was "a dry run whose scan ended just before the lock remembers nothing of it, and is refused as locked". The new test ":244" uses an honest gate: a folder adapter whose scan, after its last item, waits before it ends (`heldAtScanEnd`, :170). The dry run's next step is the remembering. The test locks, then releases: the dry run is refused (`BatchRefusedError`, locked, "The project is locked. Unlock it, then try again.") and nothing is remembered. It goes through the session's engine, since the route cannot take a test's adapter. **With `if (lockStop.aborted) return;` removed (space.ts:152) it fails:** `expected [ Array(1) ] to deeply equal []`.
- **M2:** test ":420". The same hold is used across `/libraries/close`, with a plain project. The summary is still answered, and nothing is remembered. **With the `!isClosed(lib)` guard removed (run.ts:2833) it fails:** `expected [ Array(1) ] to deeply equal []`.
- **M3, M5:** no change, as ruled.
- **M4: not built.** See NEEDS A RULING.

### NEEDS A RULING
1. **M4: no path deletes a project.** There is no project-delete route in the service (routes/projects.ts has create, unlock, lock, recovery code, backups, acknowledge), and no engine function removes a project (no `deleteProject`; nothing removes a project's state in `repo/`). "Retention destroy" destroys assets, not the project. So nothing can be hooked and nothing can be tested.
   - Options: (a) list M4 as void until a project delete exists, and note that its path must then call the forgetting; (b) export `forgetScans` now with no caller.
   - I recommend (a).
2. **The locked project's cancel answers the existing 404, not 423.** The brief says "refused with the existing locked refusal". But `batchProject` (routes/import.ts:64–76) skips locked projects, so every request about a locked project's batch (cancel, resume, pause, report) answers 404 `{"code":"NOT_FOUND","message":"That import was not found."}`. That is what test 4 asserts, and nothing is written.
   - The engine refuses with the locked refusal (423 through errors.ts:124) only when a lock lands between the route's lookup and the change.
   - Changing `batchProject` would change every import action's answer for a locked project, which is beyond I1.
   - I recommend keeping it as is.
3. **For information: the cancel that loses the race answers 409 "This import is already running."** That is the engine's existing refusal of a second start. Before this round, a cancel at that moment answered "This import is not running."

### Found beyond the brief
- These are in-memory parts of a paused run that its record does not hold, so a cancel from the record cannot reproduce them. The same parts are already lost by a lock or close followed by a resume (R715/FR-781 behaviour, older for a close):
  - (a) `restored`, the Zotero items imported again although deleted here, whose deletion records an in-place cancel clears (`clearRestored`). It is only used with `includeDeleted` on incremental imports.
  - (b) `watchdog.disabled`, the file-name patterns switched off, whose note a run writes at its end.
  - Neither occurs in a folder batch.

### Runs (last summary line of each, `nice -n 10`, one file at a time)
- Before the I1 mend: `lock-clears-import-memory.test.ts -t R716`: `Tests 4 failed | 1 passed | 8 skipped (13)`; `cancel-saved.test.ts`: `Tests 4 failed (4)`.
- After: `lock-clears-import-memory.test.ts`: `Tests 15 passed (15)`; `cancel-saved.test.ts`: `Tests 4 passed (4)`.
- Mutations: M1 guard removed: 1 failed. M2 guard removed: 1 failed. Cancel without `finishedAt`: the comparison failed. Each was restored.
- `lock-during-zotero` 15/15, `lock-during-lookups` 8/8, `move-finish` 48/48, `zotero-web-resume` 2/2, `zotero-sync-routes` 43/43, `space` 18/18, `bulk` 103/103, `bulk-closing` 2/2, all passed. `server.test.ts`: `Tests 160 passed | 1 skipped (161)`.
- `pnpm --filter @ao/library typecheck` and `pnpm --filter @ao/library-service typecheck`: no errors.
