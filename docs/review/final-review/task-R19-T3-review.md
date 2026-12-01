# Review — R19 T3: Bulk Import lets go of a file that stops answering (FR-780)

Worktree `.claude/worktrees/kg-3b`, branch `r19-t3-bulk`, range `7725cf0..ca356b2`. I did not build it. Probes removed, nothing committed, `git status --short` empty.

## Verdict: READY WITH FIXES

The reads that `run.ts` itself makes follow R715 and R721, and I could not break them. The four existing tests R721 names pass unchanged: `git diff --stat` shows only `run.ts` and the new test file. Two Important findings are about reads `run.ts` does not make: every adapter's scan reads each file itself, before `prepareFiles`, with no wrapper. The third Important is the withdrawn suspend the implementer already flagged; I proved it can happen and it still needs a ruling.

## Important

**I1. The adapters' scans read every file with no wrapper, so a cancel during those reads still hangs the batch for ever. Plan §2 A ("their FILES are covered by the Bulk Import task") does not hold.**
- Where each adapter reads, before the run sees the item:
  - Folder walk: `import/bulk/scan.ts:248-252` (`sniff`: `lstat`/`stat` + `fileTypeFromFile` of each file), and `readdir` at `:256`.
  - Zotero desktop: `import/zotero-local.ts:558` → `refman.ts:343-378` (`checkFiles`: `fsp.stat` + `fileTypeFromFile` of each attachment).
  - RIS: `refman.ts:402` → `checkFiles`.
  - Calibre: `calibre.ts:181` (`realpath` of each book file), then `checkFiles` through `recordItem`.
- None of these goes through `abandonable`. The scan's `signal` (cancel + lock) is checked only between entries (`throwIfAborted`).
- With a folder on a share that dies mid-batch, the next read to reach the dead drive is about as likely to be the walk's (for the next file) as `prepareFiles`' (for the current one). In the walk's case Cancel does nothing, and the batch stays "running" until the service's close gives up on it (60 s suspend, then 60 s after its cancel).
- These reads are before any change, so they hold neither a lock nor the library's close. That is the same consequence as before T3.
- The plan's file list for T3 is `run.ts` only, so this needs the coordinator's word.
- Smallest fix: give `checkFiles`, scan.ts's `sniff`/`readDirSorted` and Calibre's `locate` the scan's `signal` through `abandonable(signal, "stat"|"sniff"|"realpath", path, …)`, and map `SourceAbandonedError` to the existing `AbortError` path. Or list it as a follow-up FR.

**I2. A resume while its folder has an outstanding read DOES read that folder before it stops.** The test "…reads nothing" passes only because the seam cannot see the folder adapter's walk.
- Probe P5: cancel while alpha's hash is held, then resume, with `fs/promises` instrumented. The resumed run did `stat <dir>` ×2, `readdir <dir>` ×2, `lstat /000-alpha.pdf` and `open /000-alpha.pdf` (the sniff of the very file whose read is outstanding). Only then did `Run.notAnswering` (`run.ts:1585`) stop the batch with the sentence.
- On a real stalled drive, that `readdir` or `open` hangs, so the resume never reaches the check: the batch hangs instead of stopping with "The import stopped because a folder it imports from did not answer; …". This defeats plan §2 C ("Bulk Import stops the batch, resumable, before reading").
- Test `bulk-abandon.test.ts:325` asserts only on the seam's `seen` list.
- Smallest fix, in `run.ts`: at the start of `run()`, before the adapter's scan is asked for anything, throw `SourceFolderNotAnsweringError` when `sourceReadsOutstandingUnder(root)` is defined for any `this.adapter.roots`. Pin it with a test that counts real fs calls under the folder, or that holds the walk.

**I3. A suspend that the service withdraws (`handle.resume()`) leaves the stall rule armed for the rest of the run** (`run.ts:778`, `:787`, `:888`). This is the implementer's own NEEDS-A-RULING item 2; R721 did not settle it.
- The path is real. `quiesce` (apps/library-service/src/state.ts:1409-1420), when a library move is refused because a batch did not reach a safe point in 60 s, calls `b.handle.resume()`. A batch slowly copying a large answering file is exactly such a batch.
- Probe P6: alpha's copy held, `suspend()`, `resume()`, alpha released, then beta's copy held. One limit was still armed. After `fire()` the batch ended **`paused`**, although nobody had asked for a stop.
- In production, any later file that is silent for 30 s (a cloud file still being fetched, which ruling 1 cites) is cut, and the running batch silently becomes paused. Nothing is lost (it resumes), but it breaks ruling 1 and the owner's promise in plan §1 ("Nothing is given up unless someone asked for a stop").
- Smallest fix: give each suspend its own controller, which `resume()` replaces when it withdraws the suspend, and enter `withSourceStop` per flush with the current stop rather than once around the whole loop. Or the coordinator accepts it as it is.

## Minor (5)

- **M1.** The outstanding-folder check in `revalidate` (`run.ts:1881`) is pinned by no test: with it removed, all 9 tests pass.
- **M2.** Only the hash's "cancel lets go at once" is pinned by a test of what happens.
  - Unwrapping the in-library check (`run.ts:1597`) survives every test.
  - Unwrapping the sniff fails only test 5's "the seam saw it" list.
  - The behaviour itself is right: my probe P3 showed stat, realpath, sniff and metadata each held, then cancelled. Each ended `cancelled` before release, with no limit armed, and the resume imported 3.
  - Fix: `it.each` the plan's steps in test 1.
- **M3.** The listener guard (`bulk-abandon.test.ts:377-386`) watches `lockStop`, but every read before a cancel adds its listener to `atOnce`, a composite built by `AbortSignal.any`. Node links composites internally, not through `abort` listeners. Mutation: one never-removed listener on `atOnce` per read, and the guard still passes. Fix: also assert `getEventListeners(atOnce)` after the run (through a test seam), or count listeners on the signal handed to the seam.
- **M4.** Each wrapped read is registered as outstanding under the folder of only ONE of the files it reads:
  - `planProxies` registers `media[0]` but reads every media file (`run.ts:1666`);
  - the "metadata" read registers the real path, but reads the sidecars beside the path as found (`run.ts:1714`, `findSidecars(names[0])`).
  - A hang in the other folder is registered under the wrong one, so a later item there starts a new stuck read.
- **M5.** No test drives the merge/update hash (`addFiles`, `run.ts:2522`) or `linkedAsset`'s stat (`:2644`) under a held read. This is the implementer's own deferred item.

## Pressed and held

**Each read's rule (my table):**

| Read | Where | Cancel | Lock (encrypted) | Suspend |
|---|---|---|---|---|
| stat, realpath/`outside.check`, in-library check, sniff, metadata (sidecars + `resolveItem`), `planProxies` | before the change | under way: at once; started after: stalled | at once | nothing |
| hash | before the change | at once (stream destroyed); started after: stalled (stream left to finish) | at once | nothing |
| `revalidate` (one "realpath" read) | before the change, in the store turn | under way: at once; started after (group in hand): stalled | at once | nothing |
| group copy, single copy | inside the change (`Tx.copyFile`, `withSourceStop(ownStop)`) | stalled | stalled (via the turn stop) | stalled |
| merge hash, `linkedAsset` stat | inside the change | stalled | stalled | stalled |
| store at the run's end | `withSourceStop(ownStop)` | as above | as above | does not run (returns earlier when paused) |

- It matches the report. The exception is I1: the adapters' scans got no rule at all.
- "At once" before a cancel and "stalled" after it, with the lock raced at once (`Run.read`, `run.ts:1248ff`), is exactly R721.

**Other checks:**
- **R721:**
  - Cancel with a read under way: the batch ends `cancelled` before release (test 1; P3).
  - Cancel, then `revalidate` answers: the group is stored, and `bulk.test.ts` passes 103/103 unchanged.
  - Cancel, then `revalidate` held: `cancelled` after `fire()`, with no source, no line and no marker, and the resume imports each item once.
  - After a cancel, every read that starts is bounded by 30 s, and the first one given up ends the store (`this.group` is cleared before `revalidate`, so nothing is retried).
- **A group:** probe P1 held beta's copy after alpha's had been copied in the same change, then cancelled and fired the clock.
  - The result was `cancelled`, with no source, no journal line, no marker and no `.tmp-` file anywhere under the library: alpha was taken back with the change.
  - The resume imported 3, with exactly one copy per file in each run.
- **Another project's lock:** probe P2 locked B (encrypted) while A's copy was held. After `fire()`, A was `failed` with no item failed, and its report note was exactly the ruling 5 sentence (`stopCause` `SourceFolderNotAnsweringError`). One copy, no marker, and the resume imported 3.
- **The lock:** test 2's assertions hold. The lock note's absence from the report is the pre-existing R706 picture: the record cannot be saved while the project is locked.
- **An unencrypted lock:** nothing is armed (test 7, R717).
- **Suspend:**
  - With a read held before the change, a suspend gives up nothing (P4: no limit armed, not settled).
  - A later cancel lets the read go at once, and the batch ends `cancelled`, resumable. That is the plan's "then cancels".
  - With a copy held, the batch is left paused after `fire()` (test 3).
- **The sentences:** the `CAUSE_TEXTS` entry is word for word ruling 5. The batch note is exact (P2, test 4). `STOPPED_NOTE` drops it on resume.
- **Batch H:** `lock-clears-import-memory.test.ts` 15/15 (its paused batch ended at a lock resumes and finishes); `space.test.ts` 18/18; `cancel-saved.test.ts` 4/4.

## Mutations (each restored)

| Mutation | Result |
|---|---|
| unwrap the in-library check (a read before the change) | survives (M2) |
| unwrap the sniff | test 5 fails (only its seen-list) |
| reads after a cancel "at once" (`abandonable` always) | 2 R721 tests fail; in bulk.test.ts "cancel after 7 items" and the three Zotero Web resume tests fail |
| an abandoned copy retried item by item (no `stopCondition` in `flushInner`'s catch) | tests 2 and 3 fail |
| drop the outstanding check in `prepareFiles` | test 4 fails |
| drop the outstanding check in `revalidate` | survives (M1) |
| one listener leaked per read on `atOnce` | survives (M3) |

## Runs (single files, `nice -n 10`)

| File | Result |
|---|---|
| bulk-abandon | 9/9 |
| bulk | 103/103 |
| bulk-closing | 2/2 |
| disk-full | 14/14 |
| zotero-web | 95/95 |
| space | 18/18 |
| cancel-saved | 4/4 |
| service lock-clears-import-memory | 15/15 |

`@ao/library` typecheck is clean.

## Not checked
- Whether `AbortSignal.any` composites made per change (`Tx.sourceStop`) on the long-lived per-run `ownStop` are released in Node 22 over thousands of changes. `getEventListeners` cannot see them.

## What only a real Mac with a real stalled drive can show
- Which call a stalled SMB, NFS, iCloud or File Provider mount blocks in first:
  - the walk's `readdir` or `lstat`;
  - the sniff's `open`;
  - `realpath`;
  - or the copy.
- And whether it blocks rather than failing with EIO or ETIMEDOUT. This decides how often I1 and I2 bite.
- Whether a "dataless" cloud file is silent for more than 30 s while it is fetched (I3's harm).
- The service's behaviour once the 16 file threads are all held by abandoned reads.
