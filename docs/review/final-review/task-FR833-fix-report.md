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

## Follow-up (Ruling R880)

Commits (not pushed): f7801c3 (the fix, its tests, one changed line of an existing test) and cea04b0 (two new tests sharpened so that a fault fails an assertion, not a throw). Head **cea04b0**. `git status --short` is empty.

### What was built
- **A stop for each pass.** Each entry of the running-pass registry (`RunningPass`, rebuild.ts:64–71) carries:
  - its own `stop` (an `AbortController`);
  - an `ended` promise, which resolves in the pass's `finally` once its files are discarded or in place (rebuild.ts:407).
- **The pass's signal.** It combines the close (`opts.signal`) and `stop` (`AbortSignal.any`, rebuild.ts:297). It is checked:
  - between sources (`populate`);
  - before and after `beforeComplete`;
  - after `beforeRename`.

  The two seams are handed the signal. That is the only change to the `RebuildOptions` seam types, and existing callers ignore the argument.
- **The trigger.** `markRebuildsOvertaken(root)` (rebuild.ts:111) marks each pass of THAT library that is not swapping, stops it with a `RebuildOvertaken` reason (rebuild.ts:78), and returns the passes' `ended` promises.
- **How a stopped pass ends.** The catch discards its files as before (shred, plus the side handles of R874). When the error is that pass's own `RebuildOvertaken` reason and the library is not closing (rebuild.ts:380), the pass returns `{ indexed: 0, lockedProjects: [], errors: [], overtaken: true }` (:399). `rebuildIndexIfNeeded` then starts the next pass exactly as after an overtaken pass today.
  - **Overtaken and closed at once: the close wins.** The rebuild rejects with the close's own reason, as today (:400–401). The files are discarded either way.
- **The bounded wait.** `REBUILD_DISCARD_WAIT_MS = 10_000` is exported (rebuild.ts:88). `rebuildDiscardsSettled(passes, ms)` (rebuild.ts:129) waits for those passes to end, or until the bound. It never rejects, and it clears its timer.
- **destroy.ts:117–124.** The commit hook keeps the overtaken passes' promises. The first index hook awaits `rebuildDiscardsSettled(overtook)` and then `rebuildSwapsSettled` as before.
- **(m3)** The start's leftover removal skips files owned by a pass running in this process (rebuild.ts:280).
- **(m4)** The comment now names `openToOverwrite`.
- **Test seam `rebuildSeams.beforeDiscard`**, honoured only under `NODE_ENV === "test"`. It holds an overtaken pass's discard (:335, :381).

### What the destruction holds during its index hooks, and why the wait cannot deadlock
- Index hooks run inside `runMutation`'s `core.serial(...)` (repo/mutate.ts:504, hooks at :610–616), so the destruction holds the library's write queue.
- `destroyRaw` runs inside `withProjectMaintenance` (retention.ts:334), so it also holds that project's maintenance hold.
- The txn marker is finished before the hooks (`log.finish`, mutate.ts:601). No job-journal turn is held: `serialize` in job-journal.ts covers only an append or a compaction call.
- A rebuild pass takes none of these:
  - `rebuild.ts` reads files by root (`readSource`, `readJobJournal`, `computeStamps`) and never goes through `core.serial` or a maintenance hold;
  - the service runs it as a plain promise outside the queue (`state.ts:1110–1136`).
- From its next check, a stopped pass needs only its own connection and its own files to discard: `nextDb.close()`, `shredIndexFiles`, then `finally`.
- So no production order deadlocks. The bound covers a pass stalled elsewhere (a slow disk) and test seams that hold the pass while waiting on the destruction.
  - That last order is tested by the bound test.
  - It is also met by five older tests whose seam awaits the destruction inside the pass. They now pass after the bound (about 10 s each, unedited).

### Tests (new file `src/index/destroyed-text-overtaken.test.ts`, 10 tests)
Each seam races the destruction against the pass's signal, as a busy pass meets its next check.

| Test | On 50f3de8 |
|---|---|
| Whole picture, destruction at `beforeComplete`: at `destroyRaw`'s return no `library.sqlite*` file holds the Latin, Cyrillic or CJK forms; the rebuild resolves with 2 passes, not overtaken, mark cleared | failed (5 forms in the pass's `-wal`) |
| The same at `beforeRename` | failed (5 forms in the pass's file) |
| Overtaken and closed: rejects (abort); 1 pass; nothing left at the return | failed |
| Two destructions during one pass | failed |
| A destruction during the second pass | failed |
| Another library's pass: has its signal, not aborted, the destruction returns in under half the bound; 1 pass | failed (no signal handed) |
| A pass at its rename when the destruction commits: the swap wins; nothing in any file at the return | passed (guard) |
| The bound: discard held; the destruction returns after ≥ bound − 50 ms; no index error; the pass's file still there; after release the rebuild resolves (2 passes) and the links read as zeros | failed (no constant; returned at once) |
| (m3) A second rebuild started inside a running pass (its own pass stops by a throw): the first pass completes | failed ("file is not a database") |
| (m1) Symbolic links with each prefix (to an outside file, an outside folder, the live index, and a dangling one) are removed; targets intact; live index sound | passed (a guard of R874 3; killed by S12 and S8) |

### Existing tests
- **Changed: one line, plus its comment.** In `destroyed-text.test.ts`, the R871 test "a destruction inside the pass":
  - before: `expect(seen).toEqual(["complete-1", "rename-1", "complete-2", "rename-2", "closed-2"])`
  - after: `["complete-1", "complete-2", "rename-2", "closed-2"]`

  The overtaken pass now stops at the check after `beforeComplete`, so it never reaches its rename seam. The claim that the first pass never closed or renamed is unchanged.
- **Unedited but slower (about 10 s each), because their seam awaits the destruction while holding the pass**, so the destruction proceeds only after the bound:
  - R868 3 "a rebuild running during the destruction" (its check that the pass's own file still exists at the return holds there for that reason);
  - R871 "overtaken on every pass" (3 × 10 s);
  - in `destroyed-text-files`: the abort-after-destruction test, the fails-with-another-error test, and the G4-window test.

  `destroyed-text.test.ts` now takes about 61 s, and `destroyed-text-files.test.ts` about 36 s.

### Mutations (each alone on `destroyed-text-overtaken.test.ts`, restored with `git checkout`)

| Mutation | Killed by |
|---|---|
| No abort (today's behaviour) | 6 tests (forms in the pass's file at the return; the bound test's link not zeros) |
| Abort without the wait | 5 tests (forms at the return; the bound test: 34 ms < bound) |
| The wait unbounded | the bound test, by its own bound ("still waiting after 3 bounds" ≠ "returned") |
| An overtaken stop treated as a close | 5 tests (the whole-picture tests by `toMatchObject` on "rejected: …") |
| Another library's pass aborted | the other-library test (2 passes ≠ 1) |
| S16 (the start does not skip running passes) | the m3 test (`toMatchObject` on "rejected: file is not a database") |
| S12 (symbolic links left in place) | the m1 test (8 links remain) |
| S8 (`stat` in place of `lstat`) | the m1 test (4 links remain) |

### Runs (each alone, in the foreground, `nice -n 10`)

| Run | Result |
|---|---|
| `destroyed-text.test.ts`, three times | 26/26 each time (60.7 s, 60.6 s, 60.5 s): steady |
| `destroyed-text-files.test.ts`, three times | 14/14 each time (35.9 s, 35.8 s, 35.8 s): steady |
| `destroyed-text-overtaken.test.ts`, three times | 10/10 each time (15.1 s, 15.0 s, 14.7 s): steady |
| `index.test.ts` | 60 passed |
| `rebuild-interrupted.test.ts` | 13 passed |
| `retention.test.ts` | 23 passed |
| `retention-closing.test.ts` | 10 passed |
| `lock-mid-read.test.ts -t "index/"` | 3 passed, 41 skipped |
| Service `open-library.test.ts` | 28 passed |
| Typecheck, library and service | exit 0 |

### Uncertain / for a ruling
- **Five older tests now take the 10 s bound.** Their seams hold the pass while they await the destruction. Making them race the pass's signal would bring them back to under 1 s, but it would edit five existing tests. I left them unedited, as the brief prefers.
- **An overtaken pass stopped mid-walk returns `indexed: 0`** (no partial count). Nothing reads that field for an overtaken result.
- **m2 is not built (listed).**
- My mutation driver was kept in a scratch folder of my own (`fr833r880`), which was removed by its exact names. The second look's probe file was not touched.

## Follow-up (Ruling R885)

Commit c453a1f, on top of cea04b0. Test-only: no product code changed. Not pushed. `git status --short` is empty.

### 1. "overtaken on every pass up to the limit" (`src/index/destroyed-text.test.ts`)
- **The fault.** Its `beforeComplete` seam awaited the destruction while holding the pass. Each of the three passes therefore cost the 10 s bound: about 30 s, over the default limit.
- **Lines changed:**
  - **Added before the rebuild:** `const returned: Promise<void>[] = [];`
  - **The seam now takes `signal: AbortSignal`.** It starts the destruction for `list[passes]` and pushes `destruction.then(() => clean(words.slice(0, k)))` (with `k = passes + 1`). That is the same live-index check as before (found and bytes, for the words destroyed so far), still made the moment each destruction returns.
  - **The seam continues with `passes++`, then:** `await Promise.race([destruction, <the pass's signal aborted>])`. This replaces `await destroyRaw(…); passes++; await clean(words.slice(0, passes));`.
  - **Added after the rebuild:** `await Promise.all(returned);` and `expect(returned).toHaveLength(3);`. Every destruction and its check are awaited before the assertions and before the clean-up.
- **Unchanged:** `passes` 3, `overtaken: true`, the mark `"forced"`, no pass file, `clean(words)`, and all titles found.
- **Now:** 476 ms alone (from about 30 s). The four other one-bound tests are unedited (about 10.2 s each).

### 2. `src/job-journal.test.ts`, "migration 0003 drops import_batches…"
- **Lines changed:**
  - added imports: `readdirSync` from `node:fs` and `migrationsUrl` from `./resources.js`;
  - added `newest`: the largest number among the `NNNN.sql` files in the migrations folder, with `expect(newest).toBeGreaterThanOrEqual(3)`;
  - both `toBe("3")` assertions (before and after the schema-2 downgrade) are now `toBe(String(newest))`.
- **What it still says about 0003** is unchanged: `import_batches` is gone, a new database is not marked `jobsLegacy`, and the downgraded database's rows are marked `"1"`.

### 3. The search (`packages/` and `apps/`)
Other test lines that pin the schema version:
- `src/index/index.test.ts:137`, `:146`, `:1146` (`"4"`): the test "records the latest schemaVersion", and a migration from schema 1;
- `src/index/destroyed-text.test.ts:258` (`"4"`): the repair test, after 0004.

Nothing in `apps/` pins it. `src/resources.test.ts` only checks that `0001.sql` exists.

None of these fail now, and I did not change them (not in this ruling). They will need the same mend at the next migration: NEEDS A RULING on whether to mend them now in the same way.

### Runs (each alone, foreground, `nice -n 10`, default time-outs: NO `--testTimeout`)

| File | Result | Slowest test |
|---|---|---|
| `src/index/destroyed-text.test.ts` (1) | 26 passed | 10,260 ms: R871 "a destruction inside the pass…" |
| `src/index/destroyed-text.test.ts` (2) | 26 passed | 10,218 ms: the same |
| `src/index/destroyed-text.test.ts` (3) | 26 passed | 10,237 ms: the same (a 4th run, made to read the names: 10,251 ms; then R868 3 "a rebuild running during the destruction", 10,197 ms) |
| `src/index/destroyed-text-files.test.ts` | 14 passed (twice) | 10,351 ms / 10,252 ms: R874 1 "a destruction overtakes the pass, then the pass is aborted"; then the G4 window, 10,225 ms |
| `src/index/destroyed-text-overtaken.test.ts` | 10 passed | 10,302 ms: R880 "the wait is bounded" |
| `src/job-journal.test.ts` | 28 passed | 14,373 ms: "updateJobRecords compacts a mostly superseded journal in its own turn (R672)" (not FR-833's) |
| `src/index/index.test.ts` | 60 passed | 1,122 ms |
| `src/resources.test.ts` | 9 passed | 3 ms |
| `pnpm --filter @ao/library typecheck` | exit 0 | |

The margin to 30 s is about 19.6 s for each FR-833 test (one bound each), and 15.6 s for the journal file's own slowest test.
