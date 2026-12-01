# Round 19, batch H (FR-781, R715): review

Worktree `.claude/worktrees/kg-3b`, branch `r19-h-purge`, range `605215c..9ef4591`. Reviewer: did not build it. Every probe was removed and every mutation restored. `git status --short` is empty.

## Verdict: READY WITH FIXES

One Important finding (I1). The purges themselves hold: lock, paused run and close.

## Important

**I1. After a lock, "Cancel import" on the paused batch now answers "This import is not running."**
- **Where:** `apps/library-service/src/routes/import.ts:165`; the screen is `packages/ui/src/screens/import/StepRun.tsx:74, 191–202`.
- **What happens:** before the mend, the paused run stayed in memory through the lock, so after the unlock Cancel cancelled it in place. Now the run ends at the lock. The route finds no handle, and for any action other than resume it answers 409 CONFLICT "This import is not running." (reason `paused`).
- **Why it matters:** StepRun shows a paused (or interrupted) batch as "Paused." with Resume and **Cancel import**. The researcher presses Cancel on a batch the screen calls paused and is told it is not running. This breaks rule 3 of the brief: what the person sees after the unlock must stay true.
- **How I know:** a probe in the service.
  - An unlocked paused batch: cancel answers 200.
  - Encrypted A paused, then lock and unlock: cancel answers `409 {"code":"CONFLICT","message":"This import is not running.","reason":"paused"}`. Pause gives the same.
  - The same gap already existed after a close and reopen, and for "interrupted" batches. The lock path now joins it, and a lock is an everyday act.
- **Smallest fix:** in the route, a cancel of a batch that is paused or interrupted on disk with no run in memory sets its record to "cancelled", by a governed save as a run's own cancel leaves it, and answers 200. That needs a small engine function, since `BulkImport` has no record-level cancel. Failing that, ask for a ruling: either hide Cancel for a batch with no run, or accept and list the gap with the close case.

## Minor (5)

**M1. The service test for "late store" does not test a late store.**
- **Where:** `lock-clears-import-memory.test.ts:191`.
- **What happens:** the test remembers the scan before the lock. The `freeSpace` gate sits after `rememberScan`, so the test passes even with the `if (lockStop.aborted) return;` guard removed (mutation M5 below).
- **What does guard it:** the remember-after-lock case is guarded only by the unit test in `space.test.ts`.
- **By reading, the code is right:** `lockProject` aborts the stop synchronously (projects.ts:538–540), and `rememberScan` checks `aborted` synchronously (space.ts:152). Every path of `dryRun` reaches the remember only through `spaceOfScan` (run.ts:2927). So a dry run that finishes after the lock remembers nothing.
- **Fix:** rename the test, or add a gate before the remember (for example a Zotero dry run held in `anyImportedBefore`).

**M2. The close's `!isClosed(lib)` guard is untested.**
- **Where:** run.ts:2767. The report says so.
- **By reading:** `lib.close` sets `closed` synchronously (library.ts:497) before `forgetLibraryScans` runs (state.ts:1599). A remember made before that is cleared, and one made after is refused.
- **Mutation:** not run.

**M3. After the unlock, the wizard's old preview still shows its room warning ("This import needs about …"), and Start now runs anyway.**
- **Where:** StepScan.tsx:101.
- **Is it allowed:** yes. R436 b says that with no dry run in the last half hour "the start is not refused — the check before each item's files (R413 b) protects". That per-item check keeps the margin, so the disk is not filled. The batch stops with the disk-full sentence and can be resumed.
- **Status:** this is the same answer as for a scan older than 30 minutes, and the same gap as FR-704 / J4 (a warning the start does not enforce). No change is asked of this batch. If one is wanted, the wizard can ask for a new preview with its existing scan step.

**M4. A deleted project's remembered scans stay until the library closes.**
- No delete path calls `forgetScans`.
- The house rule names only lock and close, so this is only listed.

**M5. A paused Zotero Web import now releases its Zotero library claim at the lock** (`h.done.then(release)`, import.ts:180), as a close already did. A sync of that Zotero library can then run while the batch is paused. This is consistent with the close, and only noted.

## Checked and holding

- **Table (Q1).** I searched every module-level and service-level structure in `import/bulk/*`, `routes/import.ts` and `state.ts`. That covered `activeBatches`, `unsavedStops`, `runListeners`, `lastScans`, `numbering`, `zipCounter`, `activeTemp`, `pendingResume`, `settledHandles`, `s.batches`, the Run's maps, `ProgressFeed.last.current` (inside the Run), the `EventBus` (no replay buffer), `PatternWatchdog` (closed in `finally`) and approved-folders (on disk). I found no 14th structure. `unsavedStops` holds only fixed sentences and an error class or code; `pendingResume` holds only ids.
- **Paused batch (Q3).** Probe: 6 files, paused after 2 items were done (3 in the record), then lock, unlock and resume. Result: 6 sources, `items 6`, `needsReview 6`, `duplicates 0`, `failed 0`, state finished. Nothing was imported twice and nothing was lost.
  - The resume is a new Run, so it reads the project's rules again.
  - Another project's paused run is untouched (tested).
  - The screen gets a `paused` event, and StepRun shows "Paused." as before. The exception is I1.
- **Plain projects (Q5).** Their stop never ends (`lockStopOf`), and the lock route answers `{unlocked:false}`. They keep their scans and paused run, the same as their lookups and captures. At a close they are cleared too.
- **The seam (Q6).** `rememberedScanKeysOf` returns `[]` unless `NODE_ENV === "test"`. It has no caller outside tests.
- **Log lines (Q8).** The mend adds none. `rememberScan` and `forgetScans` log nothing, and the import's notes go through `errorForLog`.

## Mutations (each restored)

| Mutation | Result |
|---|---|
| The lock's purge removed (no abort listener) | lock-clears test: 3 failed (scans go; just-before-lock; Start after unlock) |
| The purge clears every project's scans | 1 failed: the other project's scans must stay. The guard is real. |
| The paused run's wake and suspend line removed | the paused test failed (timed out at 30 s) |
| The close's `forgetLibraryScans` call removed | 2 failed (Close; move) |
| The early return in `rememberScan` removed | service test 8/8 still passed; `space.test.ts`: 1 failed (see M1) |

## Runs (`nice -n 10`, one file at a time)

| Package | File | Result |
|---|---|---|
| library-service | `lock-clears-import-memory.test.ts` | 8/8 passed |
| library-service | `lock-during-zotero.test.ts` | 15/15 passed |
| library-service | `lock-during-lookups.test.ts` | 8/8 passed |
| library-service | `move-finish.test.ts` | 48/48 passed |
| library-service | `zotero-web-resume.test.ts` | 2/2 passed |
| library | `space.test.ts` | 18/18 passed |
| library | `bulk.test.ts` | 103/103 passed |
| library | `bulk-closing.test.ts` | 2/2 passed |

## Could not check

- Whether StepRun is actually on screen for that batch after a lock and unlock in the real app, which decides how often I1 is met. That needs the app or an end-to-end run.
- The `!isClosed` guard, by mutation.
- The Zotero sync's own test files: I did not run them.
- Anything only a real Mac shows.
