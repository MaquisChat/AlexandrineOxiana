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
