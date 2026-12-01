# Round 19, batch H — report (FR-781)

Branch `r19-h-purge`, worktree `.claude/worktrees/kg-3b`, base 605215c. One commit: **434c56b** `fix(library): FR-781 — at a project's lock, its remembered dry runs and a paused batch's run leave memory`. Not pushed. `git status --short` is empty.

## What I found: the import's in-memory structures

These are the structures of the bulk import, its routes and the service's import state that hold something of a project between requests.

| # | Structure (file:line at 605215c) | What it holds | Identifying? | Cleared by a lock before the mend? | Now |
|---|---|---|---|---|---|
| 1 | `lastScans`, `packages/library/src/import/bulk/space.ts:120` (written by `rememberScan` :126 from `spaceOfScan`, run.ts:2755) | The latest dry run of each source. The key is projectId, kind, **location (the folder or file path)** and **the approved folders and files as plain paths** (`approvalsKey` :116). The value is byte totals and a time. | **Yes**: the folder path and the approved paths. This covers both items FR-781 names. The "approved file paths" in memory are these keys. | **No.** They stay until 64 newer scans push them out. A dry run that finished its scan just before the lock also remembered the scan and then was refused (`spaceOfScan` remembers before the `lockStop.aborted` check at run.ts:2916). | **Dropped at the encrypted project's lock** (see below). |
| 2 | A **paused** batch's `Run` object (run.ts:750–830; kept alive by the service's `session.batches`, state.ts:203, by `runListeners` batch.ts:34 and by `activeBatches` batch.ts:25) | `rec` (source.location path, `secret`, outsideApprovals HMACs), `latest` (journal lines; for a folder import each item key is the file's relative path), `fileOwners` (real paths), `fileNotes`, `known`, `OutsidePolicy` (roots), `dedupe`, `lookup`. | **Yes** | **No.** A run waiting at its pause gate (run.ts:1069) was never woken by the lock: it held all of this until someone resumed it, and after the unlock "Resume" carried on in place with that memory. | **Ends at the encrypted project's lock**, left paused on disk. |
| 3 | A **running** batch's `Run` (same fields), `session.batches`, `runListeners`, `activeBatches` | as #2 | Yes | **Yes, already** (FR-769/FR-771, round 18): the lock stop ends its lookups and its scan, its next write is refused, and the run ends. `followBatch` (state.ts:1357) and the run's `finally` (run.ts:1162–1166) let it go. Covered by `lock-during-zotero.test.ts`. | unchanged |
| 4 | `unsavedStops`, batch.ts:31 | batch id → a stopping sentence (one of the fixed `STOPPED_NOTE` sentences) | No (a random id and a fixed sentence) | No | Left as is: the report shows it after the unlock (round 18's accepted "interrupted" picture, R706/R708). |
| 5 | `activeBatches` / `active`, batch.ts:25 | batch ids running in this process | No (random ids) | Emptied when the run ends (#3, and #2 now) | unchanged |
| 6 | `runListeners`, batch.ts:34 | batch id → a closure over the Run | Holds #2/#3 | As #3, and #2 now | unchanged |
| 7 | `session.batches` (service), state.ts:203 | batch id → {projectId, handle} | Keeps the Run reachable | As #3, and #2 now | unchanged |
| 8 | `activeTemp` (work folder names `batch-<id>`, `batch-dry-<id>`) | names made of random ids | No | Emptied at the run's or dry run's end | unchanged |
| 9 | `numbering` (run.ts:2545), approved-folders `lock` (approved-folders.ts:82), `project-queue.ts` tails and turn counts | promise chains, counters by project id | No | n/a | unchanged |
| 10 | The library's approved import folders (approved-folders.ts) | absolute paths, per library | Yes, but **on disk in the device's settings**, read on each use, not kept in memory. They are per library, not per project. | n/a (not memory) | unchanged (not this item) |
| 11 | Dry run locals (`dryRun`, run.ts:2777: summary, dedupe, OutsidePolicy, throwaway secret, `shas`, `fileOwners`) | paths, titles | Yes | Dropped with the request (R708 I1 stops a dry run at the lock) | unchanged |
| 12 | Zotero claims (`state.zoteroSync.claim`) | "user:42"-style library refs | No | n/a | not mine (R706) |
| 13 | The wizard's preview, source choice and approvals | the dry-run summary, paths | Yes | This is the interface's React state, not the service's | not mine (the interface is out of scope beyond rule 3) |

**Count:** 13 structures. Before the mend, a lock left identifying data in **2** of them (#1 and #2). After the mend, a lock leaves it in **none**.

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

**A library close also locks every encrypted project, but it does not end their lock stops.** `closeLibrary` empties the key ring (`s.ring.clear()`, state.ts:1596) without calling `lockProject`. A scan remembered for an encrypted project before a close therefore stays in `lastScans` (a module-level map) after the close, until 64 newer scans push it out or it is replaced.

- Running and paused runs are not affected: the close suspends or cancels them.
- This is outside the brief's "at the lock" and outside the lock stop.
- Options:
  - (a) Leave it as a residual.
  - (b) Drop all remembered scans at a library close: one call from the close path.
  - (c) Key `lastScans` by repository and drop it with the repository.
- My recommendation is **(b)**: smallest, and it keeps the house rule true after a close.

## Found beyond the brief

- See NEEDS A RULING above.
- **A paused Zotero sync batch** would also now end at its project's lock with "paused". As far as I can read, the sync never pauses its own batch: it suspends and stops through other paths, and the route refuses Pause for it (R250 k). So I expect no change for the sync. I did not run the sync's test files.
- In the room sentence of test 3, 1.5 MB is shown as "2 MB of files to copy". That is existing rounding (`sizeWords`) and not changed.

## Runs (last summary line of each)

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
