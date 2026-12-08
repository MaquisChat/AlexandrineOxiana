# FR-849 — second look (after the fix round, Ruling R919)

Looked at: worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-833`, branch `fr-849-bulk-copies`, head cce9ce5 (fix round 7d11494..cce9ce5; whole branch 85f70f9..cce9ce5). Logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/b27/`, files `FR849-look-*.log`. The mutation helpers I wrote are `fr849look-mut.py` and `fr849look-mut.sh` in the same folder. At the end `git status --short` is empty and HEAD is still cce9ce5. Nothing was committed. My probe file was removed by its exact name.

**Verdict: READY WITH FIXES**

The I1 mend is right and does what R919 1 asks: the real path is read once from the work folder, nothing is asked of the path being judged, and no path of a person's own file can pass the filter (argued below, and probe OWN3L in a linked library passes). Every ruled point given to the fixer is done as ruled, and every mutation the first review left uncaught (F8, O3, O5, F9c) is now caught by the test named for it. Two things remain: the outstanding-read guard of `dropItemCopies` does not hold in a library reached through a symbolic link (proven by a probe; code from 7d11494, not from the fix round), and the mend's fallback has no test.

## Ruled points (R919, the FR-849 part)

| point | ruled | state | evidence |
|---|---|---|---|
| 1 | I1 mended: filter keeps a path inside the work folder as spelled OR inside its real path; real path read once from the work folder; fallback to the spelled path; test first (root behind a link) that fails at 7d11494; OWN3 still passes | done as ruled | `run.ts` diff (`workReal` read in `ensureWorkDir` after mkdir and chmod, `.catch(() => dir)`; `inWork` in `dropStored`). SL1 red at 7d11494 (`FR849-fix-1-red.log`: `expected true to be false`). OWN3 passes at head (`FR849-look-0-head.log`). SL1 asserts the file is gone at the end of the store's turn, not literally that `dropStored` hands the entry over; it discriminates (I1m, L1, L2, L3 caught). |
| 2 | I2, I3 as tests; a test against the owner check on the spelled path (M2); section F in full with a table | done as ruled | TH1 catches F8 (`FR849-look-1-F8.log`), MF1 catches O5 (`-3-O5`), T9L catches O3 (`-2-O3`). The fixer's table is in the fix report; I re-ran the not-caught ones. |
| 3 | T15 gains a lock taken inside the drop | done as ruled | T15D; catches F9c (`-4-F9c`: `expected [ Array(1) ] to deeply equal []`, a system call on the work folder after the lock). |
| 4 | Windows note to FR-825's entry | the coordinator's; not done on the branch (correct) | |
| 5 | second look limited to the I1 mend and the new tests | this paper | |

Nothing else changed: the fix round touches only `run.ts` (5 code lines, 3 comment lines) and `fr837-bulk-copies.test.ts` (T9 and T15 turned into loops with unchanged names and bodies for the old cases; the harness's `Entry` gained `extra`). The commit message has no model name outside the trailers. No file under `docs/`.

## Findings

### SL-1 — Important — In a library reached through a symbolic link, the outstanding-read guard of `dropItemCopies` does not hold
- **What is wrong.** `dropItemCopies` skips a file when `sourceFolderOutstanding(p)` holds, with `p` the SPELLED path (`run.ts:2340`). `sourceFolderOutstanding` compares folder names exactly (`fs/source-stop.ts:489-493`). The run's own reads of a work file register the REAL path when given up: `prepareFiles` hashes `real` (`this.read("hash", real, …)` and `sha256File(real, { stop })`, which registers through `fs/atomic.ts:366`). In a library reached through a symbolic link the two spellings differ, so a read given up under the real path never holds the drop. This is the design's own case for the guard (design line 105: a read given up in an earlier run of the same batch, still outstanding on the same `zotero-web/<att>/` folder, with the item then found unchanged). The I1 mend made the same spelling question right for `dropStored`; this sibling was not in the review and is code from 7d11494, not from the fix round.
- **Evidence.** Probe `zz-probe2-FR849-linked.test.ts` (removed), log `FR849-look-probe2-linked.log`. T16 run in a linked library:
  - abandoned read registered under the spelled folder: the download is still there at the batch's end (passes);
  - the same registered under the real folder (`…/real-place/Lib/.tmp/batch-…/zotero-web/<att>`): the download is gone (`expected [] to deeply equal [ 'zotero-web/22222KM4/survey.bin' ]`).
  In a library at its real path both spellings are one and T16 holds.
- **Consequence.** A removal (an overwrite during a destruction) is made in a folder where a given-up read is still outstanding, which is what the guard exists to prevent (R729 N1: no new call into a folder that has not answered). No person's file is reached: the path is still filtered by spelling and the helper still checks the real path against the work folder.
- **Fix.** Product code plus a test. Also skip when `sourceFolderOutstanding(join(this.workReal, relative(work, p)))` holds (the real spelling worked out from the work folder's real path, with no system call on `p`), and add T16 in a linked library with the read registered under the real path (the probe's case). It needs a coordinator's word because ruling 5 limits this look to the mend.

### SL-2 — Important (a guard has no test) — The mend's fallback is untested
- **What is wrong.** "A work folder whose real path cannot be read falls back to the spelled one" (`.catch(() => dir)`) is part of R919 1, and no test runs it. Mutation L8 (`.catch(() => "/")`, which would let every path through the filter whenever the real path cannot be read) passes all 45 tests (`FR849-look-15-L8.log`). The fixer said so in his report.
- **How bad.** In that case the helper itself (`stored-copies.ts:31-33`) reads the work folder's real path first and returns if it cannot. So a wrong fallback reaches a person's file only when the read fails in `ensureWorkDir` and succeeds later. Mutation L5 (the read made to fail and the fallback widened to `/`) is caught by OWN3 (`FR849-look-12-L5.log`), so OWN3 would pin the fallback if a test made that read fail.
- **Fix.** Tests only: a test in which the `fs/promises` mock makes the `realpath` of the work folder fail once, in `ensureWorkDir`, running OWN3's case (no call on the person's files) and asserting that the batch still finishes and the entries go.

### SL-3 — Minor — A file whose real path cannot be read ends the loop for nothing, and no test notices a `break`
Mutation L7 (`if (real === null) continue;` → `break;` in `dropItemCopies`) passes all 45 tests (`FR849-look-14-L7.log`). MF1 pins "every file goes" only when every file still exists. Reachable: an item whose first file was already removed (for example by FR-837's `dropStored`) and whose second file was left out (a Zotero Web item with a stored PDF and an attachment of a type not kept). Under `break` the second file waits for `cleanup`. Code from 7d11494. Tests only: MF1 with the first file already removed before the item's outcome.

### SL-4 — Minor — The real-path half is pinned only against being too narrow
Mutation L4 (the work folder's real path widened to the library root's real path) passes all 45 tests (`FR849-look-11-L4.log`). It is harmless: the library holds no person's file, and the helper checks again that the real path lies in the work folder's real path. No fix needed; listed for completeness.

### SL-5 — Minor — SL1 depends on the order of the project's store queue
As the fixer says, SL1's check runs in the queue right behind the batch's turn and before the run's next drop, which first waits on the disk. It uses no fixed wait and it discriminates (I1m, L1, L2, L3 each make it fail). A later change that removed the file without any disk wait after the turn would let it pass without the mend. Accept.

### Attacks on the mend (task section 3)
- **A path of a person's own file through the real-path half.** A person's file reaches `dropStored` only as the real path of an item's file. To pass, that real path would have to lie inside the folder `ensureWorkDir` has just removed and made again. An import from inside the library is refused (`insideLibrary`), and a person's link pointing into the work folder resolves to the run's own copy, which the helper then removes (not the link). Probe OWN3L (a linked library, the person's folder also reached through the link): no realpath, lstat, stat, open or rm on the person's files after the group store; passes.
- **A work folder that is itself a link into a person's folder.** `ensureWorkDir` removes the batch folder and makes it again, so the batch folder is never a link. If `.tmp` itself were a link, the work folder's real path is a folder the run has just made; only files inside it pass. Unchanged from FR-837 (the helper's `.tmp` check).
- **A real path read once that goes stale.** If the library's link is pointed elsewhere during a run, the inputs' real paths no longer lie in the old real path nor in the spelled one, so the filter passes nothing (the safe side); the helper re-reads the real paths anyway.
- **`..` and a trailing separator.** `within` uses `path.relative`, which normalises both; the inputs are `resolve`d. Nothing new.
- **A case-insensitive disk.** On macOS `within` compares case-sensitively; both sides come from `realpath`, so they agree. A mismatch can only make the filter pass less (the copy then goes at (b) or (c), as at 7d11494). On Windows `path.relative` ignores case.
- **A system call on a person's file.** None new: `inWork` is purely lexical; the only new call is one `realpath` on the work folder in `ensureWorkDir`.
- **A library behind a symbolic link behaves as one at its real path?** For `dropStored` and the owner check, yes (SL1, T9L, OWN3L). For the outstanding-read guard, no (SL-1).

### The new tests (task section 4)
- SL1: asserts what its name says (gone at the end of the store's turn; both stored). See SL-5.
- TH1: the item's files are read again by the drop (`reads > 1`) and the batch finishes; fails under F8 and L6 (the files read outside the `try`). Right reason.
- MF1: both of b's files gone when the scan asks for c; fails under O5. See SL-3 for what it does not pin.
- T9L: the stored file's bytes in a linked library; fails under O3.
- T15D: the lock really is taken inside b's drop (`lockedAt` matches `zip-1/b.pdf`; under F1 it stays undefined), and no system call on the work folder after the lock; fails under F9c. The `onCall` hook fires before `beforeRm`, so the removal in flight at the lock is not counted, which is intended. F10b is still not caught, as design F10 accepted.
- None uses a fixed wait.

## Mutations

Each applied alone to `packages/library/src/import/bulk/run.ts`, `fr837-bulk-copies.test.ts` run alone (45 tests), restored with `git checkout --`; `git status --short` empty after each.

| # | mutation | caught? | by | log |
|---|---|---|---|---|
| F8 | the drop's catch rethrows (review: NOT caught) | caught | TH1 | FR849-look-1-F8 |
| O3 | owner looked up by the spelled path (review: NOT caught) | caught | T9L | FR849-look-2-O3 |
| O5 | only an item's first file handed over (review: NOT caught) | caught | MF1 | FR849-look-3-O5 |
| F9c | a drop on the throw path without the `cutAtLock` return (review: NOT caught by fr825-bulk-lock) | caught | T15D | FR849-look-4-F9c |
| F9b | a drop on the throw path, `cutAtLock` kept | not caught (expected: the guards hold) | none | FR849-look-5-F9b |
| F10b | only the `cutAtLock` return removed | not caught (expected, design F10) | none | FR849-look-6-F10b |
| O9 | resume drop only for items not passed by the adapter | not caught (equivalent, as the review found) | none | FR849-look-7-O9 |
| L1 | `workReal = dir` (no real path read) | caught | SL1 | FR849-look-8-L1 |
| L2 | real path read before the folder is removed and made (a fresh run falls back to the spelled path) | caught | SL1 | FR849-look-9-L2 |
| L3 | `within(work, p) && within(real, p)` in place of `\|\|` | caught | SL1 | FR849-look-10-L3 |
| L4 | real path widened to the library root's real path | NOT caught (harmless; SL-4) | none | FR849-look-11-L4 |
| L5 | the work folder's real path made unreadable and the fallback widened to `/` | caught | OWN3 | FR849-look-12-L5 |
| L6 | `item.files` read before the `try` of `dropItemCopies` | caught | TH1 | FR849-look-13-L6 |
| L7 | `if (real === null) continue` becomes `break` | NOT caught (SL-3) | none | FR849-look-14-L7 |
| L8 | fallback `.catch(() => "/")` alone | NOT caught (SL-2) | none | FR849-look-15-L8 |

Slowest test of each file run:
- `fr837-bulk-copies.test.ts` at head: A1 (FR-837 R896 1a), 1009 ms; 45 passed, 15.3 s (`FR849-look-0-head.log`).
- Probe file (`-t PROBE2`): OWN3L, 729 ms.

## Questions for the coordinator

1. **SL-1, the outstanding-read guard in a linked library.**
   - (a) Mend here: the guard also asks of the real spelling worked out lexically from `workReal` (no call on the path), plus T16 in a linked library with the read registered under the real path (red first).
   - (b) List it as a new entry and merge as is.
   - (c) Accept it: no person's file is reached.

   **Recommend (a).** One line on the machinery R919 1 just added, and the probe is the test.
2. **SL-2, the untested fallback.**
   - (a) Add the test (realpath of the work folder fails once in `ensureWorkDir`; OWN3's case; the batch finishes).
   - (b) Accept: the helper re-reads the work folder's real path and returns if it cannot.

   **Recommend (a).** Tests only.
3. **SL-3, the `break` mutation.**
   - (a) Add MF1's variant with the first file already gone.
   - (b) Accept.

   **Recommend (a)** if the fixer is already at work for 1 or 2; otherwise (b).
