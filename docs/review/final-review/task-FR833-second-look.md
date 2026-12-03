# FR-833 second look at the fix round (d2ddc76..50f3de8, worktree `fr-833`)

**Verdict: READY WITH FIXES.** 0 Critical, 0 Important, 4 Minor, 1 point NEEDS A RULING.

Rulings 1 to 5 of R874 are built as ruled. Ruling 6's items are not built, and nothing else changed. In none of my probes did search find a destroyed word after `destroyRaw` returned. Every discarded or replaced index file read as zeros over its full length through a hard link taken beforehand. The one point that matters is the ruling below: while a rebuild pass that a destruction overtook is still running, its own file holds the destroyed words after the destruction has returned. This was already so at d2ddc76; the round did not cause it.

I changed no product code and committed nothing. `git status --short` is empty in `fr-833` and in `kg-join`. My probe file `packages/library/src/index/zz-second-look-probe.test.ts` was run and then removed by its exact name; a copy is kept at `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/fr833-second/zz-second-look-probe.test.ts`, with the mutation driver (`mut.py`, `run-mut.sh`) beside it. One temporary folder that a hung probe of mine left (`/tmp/ao-sl833-0DHdDK`) was removed by its exact name.

## NEEDS A RULING

**N1. The file of an overtaken pass that is still running holds the destroyed words after `destroyRaw` has returned, until the pass reaches its check.**
- Where:
  - `rebuild.ts:276–278`: the overtaken pass destroys its file only at its check, after `populate` has walked every remaining source.
  - `rebuild.ts:109–110`: `shredIndexCopies` skips a running pass's files, as R868 3 rules.
- Probe ("whole picture", destruction in `beforeComplete` and in `beforeRename`): at the moment `destroyRaw` returned, `library.sqlite.rebuild-<id>-wal` (first case) or `library.sqlite.rebuild-<id>` (second case) held the Latin word, the Cyrillic word and all three CJK bigrams in UTF-8. Once the rebuild returned, no file held any of them. With the destruction during the swap (`afterClose`) or after the rebuild, nothing was held at the return.
- How long: the rest of one pass. On a large library under a forced rebuild or the one-time repair, that can be minutes.
  - If the app closes meanwhile, the abort's catch now overwrites the file (this round).
  - If the process crashes, the file stays until the next rebuild's start or the next destruction, which both overwrite it.
- This is what the brief's check 8 asks against ("no file under the library whose name starts with `library.sqlite` holds a destroyed-only word"). R871 3 promises less: "a live index file", which the pass's file is not. Search never finds the words meanwhile.
- Options:
  - (a) Accept: it is the pass's own file and is overwritten when the pass ends. List it beside M5.
  - (b) The destruction aborts every pass it overtakes, and waits for that pass to finish overwriting its files before it returns. To build this, an `AbortController` goes in each `RUNNING_REBUILDS` entry; `markRebuildsOvertaken` triggers it; `populate` already checks the signal between sources; the catch's overwrite (this round) then runs, and the destruction awaits the pass's settled promise. The wait is about one source's indexing plus the overwrite. `rebuildIndexIfNeeded` then starts the next pass as it does today.
  - (c) The same as (b) without the wait. This bounds the window but does not close it.
- Recommendation: (b). It makes check 8 hold as written, and it reuses the code this round built.

## Minor

**m1. No test asserts that a symbolic link with one of the two prefixes is removed** (R874 3: "removed, never followed").
- Mutation S12 (symbolic links left in place) survives both the fixer's tests and mine. So does S8 (`stat` in place of `lstat` in `shredIndexFile`, which leaves links to folders and dangling links in place).
- No bytes are at stake: a link holds none. My probe confirms that the targets are untouched (an outside file, an outside folder, the live index) and that the links are gone.

**m2. A failed rename's handle on the old index: no test notices if it is not closed** (`rebuild.ts:322`, mutation S5).
- The handle would leak until garbage collection. No bytes are written: my probe shows the old index intact, still holding its words, and in use after the failure.

**m3. The removal of leftovers at a rebuild's start does not skip passes running in this process** (`rebuild.ts:223–225`; mutation S16 survives).
- `shredIndexCopies` does skip them (:110). A second rebuild of the same library started in the same process would overwrite the first pass's file under its open connection; that pass would then fail at its rename.
- This cannot happen through the service: one rebuild runs at a time (`state.ts:1113`), and there is the library lock. At d2ddc76 the same code removed that file plainly. No destroyed bytes are at stake.

**m4. A comment names a function that does not exist:** "see openOldIndex" (`rebuild.ts:289`). The function is `openToOverwrite` (:165).

## Ruling by ruling (check 1)
- `--stat`: `fs/shred.ts` (28 lines changed), `index/rebuild.ts` (110 lines changed), and the new `index/destroyed-text-files.test.ts` (438 lines, 14 tests). All three are needed.
  - No test that existed at d2ddc76 is changed.
  - No new sentence: the only new strings are the seams' "simulated …" errors, honoured only under `NODE_ENV === "test"`.
  - No dependency is added, and the lockfile is unchanged.
- **Ruling 1:** one helper, `shredIndexFiles` (:133), is used by all three discarders: the start (:225), the overtaken branch (:277) and the catch (:320, always). A failed overwrite is caught and leaves the file in place; my seam probe confirms this, and the next destruction removes the file.
- **Ruling 2:**
  - The handle is opened after the live connection's close and before the rename (:290). The rename is unchanged and runs once on Linux (`renameWithRetry` retries only on win32).
  - The reopen onto the new file comes before the overwrite through the handle (:295–299), and `settle()` comes after it (:300).
  - On a failed rename, the handle is closed without a write (:322).
  - On Windows nothing is held (:166), and the comment says so.
- **Ruling 3:** `shredIndexFile` (:122) acts only on a regular file or a symbolic link.
- **Ruling 4:** the five tests are present; see check 5.
- **Ruling 5:** the tests are present and read zeros through hard links.
- **Ruling 6** (M5, the hard-link guard, R2/R34) is not built.

## Removals table (check 2): every place that removes, renames or truncates a `library.sqlite*` file

| file:line | What | Bytes overwritten first? |
|---|---|---|
| `index/rebuild.ts:112` (`shredIndexCopies` → `shredIndexFile`) | `corrupt-*` and unowned `rebuild-*` at every destruction | yes (regular files); a link is removed and not followed; folders, FIFOs and sockets are left alone |
| `index/rebuild.ts:225` | leftovers at a rebuild's start | yes (m3: running passes are not skipped) |
| `index/rebuild.ts:277` | overtaken pass | yes |
| `index/rebuild.ts:314` (SQLite's own close) | the pass's `-wal`/`-shm` unlinked by SQLite | yes, through the handles opened at :312 and overwritten at :318 (SQLite deletes the log at close without truncating it first: the links read zeros over 197,792 and 32,768 bytes) |
| `index/rebuild.ts:320` | catch: the pass's files | yes |
| `index/rebuild.ts:266–268` | a completing pass's `-wal`: TRUNCATE checkpoint, then `journal_mode = DELETE` | no: truncated (ruled R878) |
| `index/rebuild.ts:281–285` | live `-wal`: TRUNCATE (an error aborts the rebuild before the close), then plain `rm` of an empty `-wal` and of the `-shm` | no: truncated (ruled R868/R878); the `-shm` holds no text |
| `index/rebuild.ts:292` | the rename over `library.sqlite` | yes, through the handle (ruling 2) |
| `index/rebuild.ts:561` | `-wal`/`-shm` without a database at open | no (unchanged; a log without its database) |
| `index/rebuild.ts:575–576` | unreadable index renamed to `.corrupt-<time>`; its `-wal`/`-shm` removed plainly | the renamed file: overwritten at the next destruction. Its side files: no (unchanged since 56dbf89; not in this round's rulings) |
| `index/db.ts:68` (`conn.close()`) | SQLite deletes the live `-wal`/`-shm` | after a TRUNCATE checkpoint (R868) |
| `move.ts:1795` | the OLD copy's `-wal`/`-shm` after a move | no (the move's own rules; not FR-833) |

Nothing in `apps/library-service/src` removes or renames such a file.

## Checks 2 to 4 and 8: probes (all passed on 50f3de8)
- **Abort with a destruction first, at each point** (`beforeComplete`: connection open; `beforeRename`: file closed; `afterClose`: during the swap, with the destruction waiting):
  - the links to the pass's main file, `-wal` and `-shm` read as zeros over 253,952, 197,792 and 32,768 bytes;
  - no descriptor of the process is left on a deleted index file;
  - the live index passes `integrity_check` and the FTS5 `integrity-check`, and finds the live word.
- **A locked refusal restarts the pass** (a `ProjectLockedError` thrown in the first pass): the first pass's three links read zeros, and the second pass succeeds.
- **Leftovers:**
  - Two leftovers, each with `-wal`, `-shm` and `-journal`: the first leftover's four links read zeros.
  - The other is under the failure seam: it is left whole, and the rebuild succeeds; a later destruction (seam off) removes it.
  - A 200 MB leftover is overwritten in 1 MB chunks. Its link reads zeros over the full 200 MB. The rebuild took 484 ms against 101 ms without it.
- **The replaced index:**
  - A forced rebuild without a checkpoint of mine: the main link reads zeros; the `-wal` link is 0 bytes.
  - A staleness rebuild after a "crash" between the change and the hook (the destruction made with no index sink): the link reads zeros, the word is gone, and the index is sound.
  - The one-time repair of an index built by 56dbf89: kg-join's index code is unchanged (the brief's `diff --stat` is empty). I ran a copy of the earlier reviewer's builder there, writing only into my scratch folder. After the repair: the link reads zeros over 253,952 bytes; `integrity_check` and the FTS5 check pass; the destroyed word and its bigrams are gone from every file; the live word is found.
  - The destruction waiting for the swap: covered by the fixer's test (zeros at `onSwapSettled` and at the destruction's return). I re-checked it with S14 and S15.
- **The rename fails:** the old index's link is NOT zeros and still holds the word; the index works; no descriptor is left on a deleted file.
- **A crash between the rename and the end of the overwrite** (by reading the code): the next open finds the new, complete index with no mark and does nothing more. The old inode's bytes remain only in freed blocks, never in a named file. This is the same class as R878.
- **The search loop across the swap:**
  - 60 large sources plus 2, and the default cache: 608 found and 7 "The database connection is not open"; no empty answer, no wrong row, no other error, no crash.
  - By reading the code: the old connection is the only one this process has on that file (the only opener is `IndexHandle`, `db.ts:85`). It is closed (:282) before the handle is opened. `handle.reopen()` onto the new file runs before the overwrite. A holder of the old `Database` object gets "not open" from better-sqlite3 and never reads zeros.
- **Special files with each prefix**, at a destruction and at a rebuild's start: a folder, a FIFO, a socket, and symbolic links to an outside file, an outside folder, the live index, and nowhere (dangling).
  - Folders keep their content, FIFOs and the socket stay, and the links are removed.
  - Nothing outside the library is touched, and the live index is sound.
  - `openToOverwrite` never opens a FIFO: it checks with lstat first.
- **Whole picture:** the destruction placed in `beforeComplete`, `beforeRename`, `afterClose`, and after the rebuild, then a close.
  - Every `library.sqlite*` file was checked for the Latin word, the Cyrillic word and the CJK bigrams, in UTF-8 and UTF-16LE.
  - Clean in all four orders after the rebuild and after the close.
  - At the destruction's return, clean except the running pass's own file (N1).

## Check 5: the tests of ruling 4 (each mutation applied alone to `destroyed-text-files.test.ts`)

| Mutation | Result |
|---|---|
| G4 | 3 failed: the G4 window by assertion (`[1]` ≠ `[0]`); the waiting-destruction and failed-swap tests by time-out |
| R8 | 1 failed (near names; ENOENT read inside the expect) |
| R13 | 1 failed (`2` ≠ `1`) |
| R15 | 1 failed by its own bound ("still waiting after 20 s" ≠ "returned"); the hung destruction then also times out the after-hook |
| R20 | 1 failed (`-wal` holds the word) |

- The R15 bound is sound: the test takes about 0.4 s unmutated, against a 20 s bound.
- The R20 test passed 10 times out of 10 on 50f3de8. Under R20 it fails by design: the retry is on a 200 ms timer.

## Check 6
R2 and R34 still survive both destruction test files (14 and 26 tests). They are still equivalent in practice: the round changes neither the readers of the text nor the timing of the mark.

## Check 7: my own mutations (each alone; F = `destroyed-text-files.test.ts`, P = my probe)

| # | Mutation | Result |
|---|---|---|
| S1 | old index overwritten only under the `destroyed-text` mark | killed, F 3 |
| S2 | only the first 1 MB overwritten | survived F; killed by P (200 MB leftover link not zeros). Bytes past 1 MB would stay |
| S3 | no fsync | survived (not observable without a power cut); the zeros could stay in the page cache only |
| S4 | handle opened read-only | killed, F 6 |
| S5 | handle not closed when the rename throws | survived F and P (m2); a leaked descriptor, no bytes |
| S6 | the catch overwrites the `-shm` but not the `-wal` | killed, F 3 |
| S7 | `-journal` dropped from the helper's suffixes | survived F; killed by P (the `-journal` link not zeros) |
| S8 | `stat` in place of `lstat` in `shredIndexFile` | survived (m1); links to folders and dangling links left in place, no bytes |
| S9 | the side handles only when overtaken | killed, F 1 |
| S10 | `overwriteAndClose` never closes | survived F; killed by P 2 (a descriptor left on a deleted file) |
| S11 | the catch shreds before closing the connection | survived F and P. Equivalent: the zeroed `-wal`/`-shm` leave SQLite's close nothing to copy back; the links read zeros |
| S12 | symbolic links left in place | survived (m1); no bytes |
| S13 | the catch overwrites the old index on a failed rename (it would zero the live index) | killed, F 1 (the destruction's re-index fails) |
| S14 | `settle()` before the overwrite | killed, F 1 |
| S15 | the overwrite not awaited | killed, F 1 |
| S16 | the start skips running passes | survived (m3); this would be the safer code |

## Runs (each alone, in the foreground, `nice -n 10`)

| Run | Result |
|---|---|
| `src/index/destroyed-text-files.test.ts`, three times | 14/14 each time (8 s, 12 s, 10 s) |
| `src/index/destroyed-text.test.ts`, three times | 26/26 each time (12 s, 23 s, 12 s) |
| `src/index/index.test.ts` | 60 passed |
| `src/index/rebuild-interrupted.test.ts` | 13 passed |
| `src/index/annotations-cap.test.ts` | 6 passed |
| `src/retention.test.ts` | 23 passed |
| `src/retention-closing.test.ts` | 10 passed |
| `src/repo/lock-mid-read.test.ts -t "index/"` | 3 passed, 41 skipped |
| service `src/open-library.test.ts` | 28 passed |
| typecheck, library and service | exit 0 |
| my probe file | 17/17 (after two faults of my own probe were mended: a destruction awaited inside `afterClose` deadlocks by design, as R871 3 rules) |

## What I could not check
- A real power cut, so not fsync (S3).
- Windows: by reading the code only.
- `reopen()` throwing after a successful rename: by reading only. There, the `finally` overwrites the old file, and the catch reopens.
- A swap reached with the live handle already closed (no `checkpointTruncate` at :281, so a non-empty `-wal` would be removed plainly at :284): I found no path that reaches it, and did not probe it.
- The old-library repair used a library built afresh by kg-join's code. I did not take the earlier reviewer's copy.
