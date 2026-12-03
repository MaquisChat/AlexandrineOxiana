# FR-833 fix round after the review (Ruling R874): report

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-833`, branch `fr-833-index-destroyed-text`, base d2ddc76.
Commits (not pushed): 7d0915e (the fix and its tests), e44c337 (the coordinator's search-loop test), 50f3de8 (that test made sharper). Head **50f3de8**. `git status --short` is empty.
Status: **DONE_WITH_CONCERNS** (two NEEDS A RULING points below).

Changed files: `packages/library/src/fs/shred.ts`, `packages/library/src/index/rebuild.ts`, and a new test file `packages/library/src/index/destroyed-text-files.test.ts` (14 tests). No existing test was changed. There is no new dependency, the lockfile is unchanged, and no sentence a person reads is new. The only `process.env.NODE_ENV === "test"` seams added are listed under ruling 4.

## Per ruling

### 1. A rebuild pass's file is never removed without being overwritten
- **One helper.** `shredIndexFiles(base)` (rebuild.ts:133) runs `shredIndexFile` (rebuild.ts:122) on the file and on its `-wal`, `-shm` and `-journal`. `shredIndexFile` takes a regular file (or a symbolic link) through `shredPath` and never throws.
- **Its three uses:**
  - the removal of older leftovers at the start of a rebuild (rebuild.ts:223–225; the base names are de-duplicated);
  - the overtaken branch (rebuild.ts:276–277);
  - the catch of `rebuildOnce` (rebuild.ts:320). The catch shreds whether or not the pass was overtaken.
- **A further finding, built because the catch needs it.** When the catch closes the pass's still-open connection (`nextDb.close()`), SQLite itself checkpoints the `-wal` and UNLINKS the `-wal` and `-shm` without overwriting them. My first run showed this: the hard link to the `-shm` was not zeros.
  - So, before that close, the catch opens the pass's `-wal` and `-shm` (rebuild.ts:311–312).
  - After the close, it overwrites them through those handles (rebuild.ts:318). This uses the same mechanism as ruling 2.
- **A failed overwrite, here and in the three places:**
  - It is caught and never replaces the rebuild's own error. The test "overtaken, then the pass fails with another error" asserts that the thrown message is the pass's own.
  - It never fails a close.
  - The file is LEFT IN PLACE, not removed without its overwrite. The next destruction (`shredIndexCopies`) or the next rebuild's start tries it again.
  - At the start, a plain removal that failed used to throw out of `rebuildOnce`. It is now caught as well.
  - In the overtaken branch, a failed shred used to throw and fail the rebuild. Now the pass returns `overtaken` as usual, and the file is left.

### 2. The index that a rebuild replaces is overwritten
- **At every swap:**
  1. After the live connection is closed and the old `-wal`/`-shm` are removed, `openToOverwrite(dest)` (rebuild.ts:165, called at :290) opens the old `library.sqlite` with `r+`. It does so only when lstat says it is a regular file.
  2. Then comes the atomic `renameWithRetry`, unchanged.
  3. Then `handle.reopen()` onto the new file.
  4. Then, in a `finally` (so it runs even if the reopen throws), `overwriteAndClose(replaced)` (rebuild.ts:176). It writes zeros over the old file's whole length through the handle, runs fsync, and closes the handle.
  5. Only then does `settle()` (rebuild.ts:300) release a waiting destruction. The rebuild returns after that.
- **One implementation.** `fs/shred.ts` now has `overwriteThrough(fh)` (shred.ts:19, zeros plus fsync through a handle) and `openForOverwrite(path)` (shred.ts:33, which honours the existing `shredSeams.failFor`). `overwriteFile` (shred.ts:38) is now open + `overwriteThrough` + close.
- **A failed open, overwrite or close** is caught: `openToOverwrite` returns undefined, and `overwriteAndClose` swallows the error. It never fails the rebuild or the swap. It is **not logged**: the library package has no logger, and `result.errors` is shown to people. No sentence is added.
- **If the rename fails,** the catch closes the handle WITHOUT writing (rebuild.ts:322), so the old index is intact.
- **Windows (listed for the Windows app).** On `win32`, `openToOverwrite` returns undefined. No handle is held, so the swap is as before and the old file is not overwritten. A comment at rebuild.ts:158–164 says so. The same applies to the catch's `-wal`/`-shm` handles: there, SQLite's own removal fails while a handle is open, so on Windows those files are left to the path-based shred.
- **The coordinator's addition: no connection reads the old file while it is overwritten.**
  - The handle's only connection is closed at rebuild.ts:282, before the open of the old file and before the rename. The reopen onto the new file (:296) comes before the overwrite (:298).
  - The service has one connection per process (`IndexHandle`; review M5), and the rebuild's own new-file connection is on another file.
  - So at the moment of the overwrite, no connection of this process has the old file open. A search in that window reads the NEW index.
  - Test: "searches in a loop across a forced rebuild's swap". The old connection's page cache is set to 1 page, so that it reads its pages from the file, as in a large index.
  - Mutation "overwrite-while-open" (the close moved after the overwrite) is killed by that test. Without the small cache it survived, because the pages came from SQLite's cache.
  - See NEEDS A RULING 1 about searches that throw while the handle is closed.

### 3. `shredIndexCopies` touches regular files only
`shredIndexCopies` now calls `shredIndexFile` (rebuild.ts:112):
- a folder (or any other type that is neither a regular file nor a symbolic link) is left alone: not walked, not removed;
- symbolic links are removed and never followed (`shredPath` uses lstat), as built.

The hard-link guard is not built (listed). The same rule applies, through the helper, to leftovers at a rebuild's start. At d2ddc76, a FOLDER named `library.sqlite.rebuild-x` made every rebuild throw (`fsp.rm` without `recursive`). Now it is left alone.

### 4. The review's tests
All are in `destroyed-text-files.test.ts`. Two seams were added beside `rebuildSeams` (rebuild.ts:72), honoured only under `NODE_ENV === "test"`:
- `renameFails`: makes the swap's rename throw, after the old index was opened (:291);
- `onSwapSettled`: called as a swap settles, before a waiting re-index is released (inside `settle`).

| Test | On d2ddc76 |
|---|---|
| G4 window (the reviewer's probe): fails under G4 by `afterReturn` `[1]` ≠ `[0]` (search found the word after `destroyRaw` returned) | passed (a guard of R871) |
| Near names: `library.sqlite.corrupt`, `.corruptx`, `.rebuild`, `Library.sqlite.corrupt-9`, `LIBRARY.SQLITE.REBUILD-1` untouched | passed (guard) |
| Another library's pass in the same process is not overtaken | passed (guard) |
| A swap whose rename fails while a destruction waits: the destruction returns within its own 20 s bound; the word is not found; the live word is found in the old index; the failed pass's file is gone and its hard links read as zeros; no byte of the word in the index files | **failed** (no seam yet; and the pass's file was plain-removed) |
| The checkpoint is awaited: a busy first try; the injected sleep ends the reader and resolves on a timer of the asked 200 ms; `-wal` read at `destroyRaw`'s return holds no destroyed byte | passed (guard) |

### 5. Tests for rulings 1 to 3 (each seen FAILING on d2ddc76)
| Test | On d2ddc76 |
|---|---|
| Overtaken, then aborted: hard links to the pass's files (main, `-wal`, `-shm`) read as zeros | failed |
| Overtaken, then another error: that error is thrown; the links read as zeros | failed |
| Aborted, not overtaken: the links read as zeros; the old index still finds the word | failed |
| A leftover `library.sqlite.rebuild-0190deadbeef` with a `-wal`, overwritten at the next rebuild's start | failed |
| Replaced index: a link to `library.sqlite` taken before a forced rebuild reads as zeros when it returns; the new index finds the word and the title; the mark is cleared | failed |
| Same, with a destruction waiting for the swap: zeros at `onSwapSettled`, zeros and the word not found at `destroyRaw`'s return | failed |
| The old index cannot be opened (`shredSeams.failFor`): the rebuild succeeds and the new index is in place | passed (a guard of the new behaviour; killed by "open-failure-uncaught") |
| A folder `library.sqlite.corrupt-x` keeps its file; `library.sqlite.corrupt-y` is gone and its link reads as zeros | failed |
| (the coordinator's addition) The search loop across the swap | failed on d2ddc76's `rebuild.ts` (the link was not zeros); its loop there also met "The database connection is not open" 6 times |

## Mutations
Each was applied alone. For each, `src/index/destroyed-text-files.test.ts` was run, then the file was restored with `git checkout -- <file>`.

| Mutation | Killed by |
|---|---|
| The catch uses the plain removal again | 4 tests (assertion: link not zeros) |
| The catch overwrites only when overtaken | 2 tests: "aborted, not overtaken" and the failed swap. A test can tell the two apart: an un-overtaken aborted pass's file holds the library's text, and the link shows it |
| The catch does not overwrite the side files it held (closes them only) | 3 tests (the `-shm` link) |
| The start's leftover removal plain again | the leftover test |
| The old index not overwritten | 2 tests (replaced index; destruction waiting) |
| The old index overwritten BEFORE the rename | the failed-swap test (the zeroed old index makes the destruction's re-index fail: `indexErrors` not empty) |
| The overwrite after `swapped?.()` (`settle`) | the waiting-destruction test (`onSwapSettled` saw no zeros) |
| The overwrite through a fresh open of the path after the rename | 5 tests (the new index zeroed: "vtable constructor failed", links not zeros) |
| The old connection kept open across the overwrite (the coordinator's addition) | the search-loop test (an answer other than found or closed) |
| A failed open of the old index not caught | the cannot-open test |
| A folder walked again | the folder test (the inner file is gone: ENOENT thrown by the test's read inside its expect) |
| R8 (the corrupt prefix without `-`) | near names (ENOENT reading `library.sqlite.corrupt` in the expect) |
| R13 (the mark ignores the root) | other library (`n` 2 ≠ 1) |
| R15 (no `settle()`/`swapped?.()` in the `finally`) | the failed-swap test, by its own 20 s bound ("still waiting after 20 s" ≠ "returned"); the hung destruction then times out the after-hook too |
| R20 (`void sink.checkpointLog?.()`) | the awaited-checkpoint test (`-wal` holds the word) |
| G4 (the mark as an index hook after the re-index) | the G4-window test by assertion; also 2 other tests by time-out |

## Existing tests changed
None. `destroyed-text.test.ts`, `index.test.ts` and `rebuild-interrupted.test.ts` were not edited.

## NEEDS A RULING
1. **"Searches never throw" across the swap cannot be guaranteed without a larger change.**
   - Order of events, unchanged from d2ddc76:
     1. `handle.close()` (rebuild.ts:282);
     2. `afterClose`, then removing the old `-wal`/`-shm` (:283–285);
     3. [new] open the old index (:290);
     4. the rename (:292);
     5. `handle.reopen()` (:296).
   - Between steps 1 and 5, `handle.db` is a closed connection. A search there throws "The database connection is not open". The service's search route calls `search(s.index.db, …)` directly (`apps/library-service/src/routes/sources.ts:185`).
   - Measured with the loop test on d2ddc76's `rebuild.ts`: 6 such errors among 64 searches. With this branch: 9 among 68. The window is two file-system calls longer (lstat and open).
   - The test therefore asserts what d2ddc76 did: every answer is either the live word's source or that one error, never an empty or wrong result and never another error.
   - Options:
     - (a) accept, as at d2ddc76;
     - (b) the route treats a closed index as "rebuilding" (the existing `findIndexState` already says "needs-rebuild" when `!isOpen`);
     - (c) keep a read connection on the old file across the rename and switch it afterwards. That conflicts with overwriting the old file while a connection can still read it.
   - Recommendation: (a) for this round, and (b) as a listed item.
2. **The `-wal` of a pass that completes and is then overtaken** is truncated by `checkpointTruncate(nextDb)` (rebuild.ts:266) and then deleted by `journal_mode = DELETE` (:267). This happens before the overtaken check, so its blocks are freed without an overwrite.
   - This is reasoned from the code, not measured: the truncation happens before any handle could be taken.
   - For a pass that is then put in place this does not matter (the same text is live). For an overtaken pass, that log held the destroyed text.
   - Options:
     - (a) accept (the bytes are only in freed blocks, never in a file);
     - (b) hold the `-wal` open before the checkpoint, use a non-truncating checkpoint, then overwrite through the handle before `journal_mode = DELETE`. This changes every rebuild's close sequence.
   - Recommendation: (a), listed with M5.

## Runs (each alone, in the foreground, `nice -n 10`)
| Run | Result |
|---|---|
| `src/index/destroyed-text.test.ts`, three times | 26/26 each time (11.1 s, 11.1 s, 11.0 s): steady |
| `src/index/destroyed-text-files.test.ts`, three times | 14/14 each time (6.3 s, 5.9 s, 6.0 s): steady |
| `src/index/index.test.ts` | 60 passed |
| `src/index/rebuild-interrupted.test.ts` | 13 passed |
| `src/index/annotations-cap.test.ts` | 6 passed |
| `src/retention.test.ts` | 23 passed |
| `src/retention-closing.test.ts` | 10 passed |
| `src/retention-plan-stale.test.ts` | **not found** anywhere in the worktree (searched by name); not run |
| `src/repo/lock-mid-read.test.ts -t "index/"` | 3 passed, 41 skipped |
| Service `src/open-library.test.ts` | 28 passed |
| `pnpm --filter @ao/library typecheck` | exit 0 |
| `pnpm --filter @ao/library-service typecheck` | exit 0 |

**Process note.** My first batch of five mutation runs (one foreground command running them one after another) was moved to the background by the harness when the coordinator's message arrived. I did not ask for this. I started nothing else until it finished, and it completed normally. The mutation driver lived in a scratch folder of my own (`fr833fix` in my session scratchpad); it and the folder were removed by exact name. The reviewer's probe file was not touched.
