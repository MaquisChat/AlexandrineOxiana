# Round 19, batch H — second look at the fix round (R716)

Range `9ef4591..f378a46` (87d738b I1, f378a46 M1/M2). Same reviewer. Probes removed, mutations restored, `git status --short` empty.

## Verdict: READY

## Earlier findings

| Finding | Status |
|---|---|
| I1 Cancel on a paused batch with no run in memory | **Closed** |
| M1 late-store test | **Closed** |
| M2 close guard untested | **Closed** |
| M3, M5 | No change, as ruled |
| M4 deleted project | Void (see point 1) |

### I1, as I checked it

**Lock, then unlock, then cancel.** The probe paused encrypted A after 2 of 6 items, with approvals outside the folder. Cancel answers 200 `{batchId, action:"cancel"}`.

**A compared with B,** where B is the same folder cancelled in place with its run in memory:
- Both reports: state `cancelled`, the same counts (items 3, needsReview 3, failed 0), notes `[]`, 3 sources.
- A second cancel of either answers 409 "This import is not running." (reason `cancelled`). That is the answer for an already cancelled batch in both paths.
- A Resume of each answers 200 and finishes: items 6, needsReview 6, duplicates 0, 6 sources. Nothing was imported twice and nothing was lost.

**Close, then reopen, then cancel:** covered by the new service test (record, report and audit equal to an in-place cancel). I read it and ran it.

**The test's comparison of the records:**
- It compares every field except `id`, `projectId`, `startedAt`, `finishedAt` (its presence is compared) and `secret`; `createdSourceIds` is compared by number.
- The journal: neither path writes a line, because the paused checkpoint has already flushed. I checked this by reading `cancelSavedBatch`, which writes no journal, against `Run.run`'s cancel, whose flush has nothing left to write.
- The counts, notes and created ids come from the same functions the run now uses (`recordCounts`, `endNotes`, `createdIdsOf`), which were moved out of `Run` unchanged. `bulk.test.ts` 103/103 and `zotero-gone.test.ts` 26/26 still pass.

**Governed, audited, crash-safe (by reading; I did not kill it mid-change):**
- The record goes in one `repo.mutate` with `BOOKKEEPING` and op `import.batch.save`. That is the same `saveRecord` as every checkpoint, under the same transaction marker.
- Then `writeBatchReport` writes the report and the `import.batch` audit event.
- A crash between the two leaves a cancelled record with an older report, which is the same as at a run's own end.

**Refusals:**
- Finished, undone, cancelled, failed, running in this process, unknown and locked are refused, with nothing written (unit test).
- Mutation: with the `active` take removed, the unit test fails, and so does the race test (resume answered 200 where 409 was expected).

**The race, both ways (test):**
- Cancel first: the resume gets 409 "This import is already running.", the batch is cancelled, and the sources stay at 1.
- Resume first: the cancel gets the same 409, and the batch finishes with 3 sources.
- Both functions take `active` synchronously before any await, so they exclude each other.

**A locked encrypted project:** the route's `batchProject` skips locked projects and answers 404 before anything is read or written. The record stays `paused` (test).

**M1 and M2:**
- With `if (lockStop.aborted) return;` removed, only the new M1 test fails.
- With the `!isClosed(lib)` guard removed (run.ts:2833), only the new M2 test fails.
- Each was restored.

## The implementer's three points

1. **M4 is void: agreed.** No route or engine function deletes a project. My grep found deletes only for fieldwork, sources, collections, annotations, find entries, pairings, fonts and secrets.
2. **404 "That import was not found." for a locked project: agreed.**
   - To say "locked", the route would first have to look among the locked project's batches. It does not, and it should not: it reveals nothing about a locked project.
   - Every import action has answered this way for locked projects since before this round, and a locked project's screen does not offer its imports.
   - The sentence is slightly imprecise, but it is honest from the service's point of view. Changing it would mean revealing more.
3. **409 "This import is already running." when the resume wins: agreed.** It is true at that moment; the batch goes on, as the test shows.

## New findings

**Minor (1):**
- Where: `cancelSavedBatch`, run.ts ≈ 2740.
- What happens: a cancel from the record cannot redo two in-memory steps that an in-place cancel takes: `clearRestored` (Zotero items brought back with `includeDeleted`) and the note on file-name patterns switched off (`watchdog.disabled`).
- Status: the implementer reports it themselves, and the same parts are already lost by any lock or close followed by a resume. Neither occurs in a folder batch.
- Smallest fix: none needed now. List it with FR-781's history.

## Runs (`nice -n 10`, one file at a time)

| Package | File | Result |
|---|---|---|
| library-service | `lock-clears-import-memory.test.ts` | 15/15 passed |
| library | `cancel-saved.test.ts` | 4/4 passed |
| library | `bulk.test.ts` | 103/103 passed |
| library | `zotero-gone.test.ts` | 26/26 passed |
| library | `zotero-conflict.test.ts` | 41/41 passed |

Mutations: M1 guard → 1 failed; M2 guard → 1 failed; `active` take in `cancelSavedBatch` → 1 failed in the unit file and 1 in the service file.

## Could not check

- A kill in the middle of the cancel's change: I found no crash seam in the test kit, so this is by reading only.
- What the real screen shows for a locked project's import.
- Anything only a real Mac shows.
