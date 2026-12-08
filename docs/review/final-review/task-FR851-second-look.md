# FR-851 second look: the fix round (rulings R919) on branch `fr-851-overwrite-guard`

**Verdict: READY WITH FIXES.** Every ruled point is done as ruled. One Important finding needs one more test (no product code): the ruling's "any other error is refused as built" is pinned for `NotTheCheckedFile` but not for a system error at the walk's re-check. Two Minor findings follow.

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-837`, head fdc2385 (fix commits 617709c and fdc2385 on 0694459).
Logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/b27/` and are named `FR851-look-*.log`. Paths below are under `packages/library/src/` unless written in full.
At the end `git status --short` was empty and HEAD was still fdc2385. I committed nothing. My probe file `zz-probe2-FR851-mend.test.ts` was removed by its exact name.

## 1. The ruled points

The fix round changed two files only: `fs/shred.ts` (7 lines in, 1 out, in `shredPath`'s folder loop) and `fs/fr851-overwrite-opens-what-was-checked.test.ts`. Nothing else changed. No existing assertion was weakened. The typecheck exits 0 (`FR851-look-typecheck.log`).

| Ruled point | State | Checked how |
|---|---|---|
| Q-A (a): the press point accepted; the Mac run and the cloud-synced folder go into the build's notes | Done (nothing for the fixer; the coordinator's) | No product or test change for it |
| Q-B (b): a walked folder whose name is gone (ENOENT) ends its walk without an error; any other error and a name that is now something else are refused as built; a test like P3 first, failing at 0694459 | Done as ruled. The "any other error" half is pinned only for `NotTheCheckedFile`, not for a system error (finding L-1) | `FR851-fix-1-red.log` shows NF13 failing at 0694459 with `expected 'ENOENT' to be 'resolved'`. The mend is a try/catch around `folderStill` that returns on ENOENT only |
| Q-C (a), in part: every library test file that mocks `node:fs` or `node:fs/promises` and was not yet run, one at a time | Done | My own grep finds the same 26 files. Each of the 26 has a `FR851-fix-run-*.log`, and every one reports only passed tests |
| Q-D F1, `shredPath` ancestor swap (P1) | Done (NF14) | Fails under M-13 (my re-run) |
| Q-D F1, the sweep's `overwriteEach` ancestor swap (P2) | Done (NF15) | Fails under M-13 (my re-run) |
| Q-D F3, seam first in `openForOverwrite` | Done (NF16) | Fails under M-12 and under "seam removed" (my re-runs) |
| Q-D F4, the device half of the compare | Done (NF17) | Fails under M-16 (my re-run) |
| Q-D F4, the open's flags (no link followed, non-blocking) | Done (NF18) | Fails under M-17 and under O_RDWR changed to O_WRONLY (my re-runs). The fixer's M-1 log shows it fails without O_NOFOLLOW too |
| Q-D F5, NF9 asserts `instanceof NotTheCheckedFile` and kind "other" | Done | The fixer's CLASS log shows only NF9 fails when the mismatch is a plain `Error` |
| Q-D F5, NF3 asserts kind "other" | Done | The fixer's KIND log. The fixer says plainly that no mutation is caught by NF3 alone; I agree this is fine |
| Each new test shown to fail under its mutation | Done | Logs present; I repeated M-12, M-13, M-16 and M-17 |
| The builder's deviations stay as accepted | Done (unchanged) | Diff |

## 2. Findings

### L-1. Important: "any other error is refused as built" has no test for a system error at the re-check
- **What is wrong.** The mend's boundary is pinned only for `NotTheCheckedFile`: the fixer's BROAD mutation (every refusal ends the walk) is caught by NF4 and NF14. A widening to every error that carries a system code (`code !== undefined` in place of `code === "ENOENT"`) leaves all 19 tests green (`FR851-look-L3.log`).
- **Effect if it ever happened.** An ENOTDIR, EACCES or EIO at the walk's re-check would end the walk quietly. `shredPath` would resolve, and the transaction's `finishCommittedSteps` would then remove its marker, so the files left in the folder would never be overwritten on a later pass. At fdc2385 the product is right: it refuses.
- **Evidence.** Probe PA (`zz-probe2-FR851-mend.test.ts`, removed): `shredPath(T/F)`. After F's first child is removed, T is renamed away and a plain file is put at T's name, so the re-check of `T/F` meets ENOTDIR. At head the result is "ENOTDIR", refused (`FR851-look-probe-head.log`). Under L3 it resolves (`FR851-look-L3-probe.log`).
- **What a fix must do.** Add a test like PA to the branch's file. It should assert that the walk rejects with the system error (for example ENOTDIR), and it should fail under L3.
- **Code change needed:** tests only.

### L-2. Minor: the mend's choice to skip the folder's own removal ("a missing name follows nothing") has no test
- **What is wrong.** The mend returns, so the gone folder's own `fsp.rm(path, { recursive: true })` is not run. With `break` (L1) or `continue` (L2) instead, all 19 tests still pass (`FR851-look-L1.log`, `FR851-look-L2.log`). NF13 cannot tell them apart, because the name stays gone.
- **Evidence.** Probe PB: `shredPath(T)` at the walk's start. T is renamed away after its first child, and once the re-check has failed with ENOENT a person's real folder is renamed in at T's name. At head the person's file is present and identical (`FR851-look-probe-head.log`). Under L1 and L2 the person's folder is removed (`FR851-look-L1-probe.log`, `FR851-look-L2-probe.log`: "person's notes at T: false").
- **Why Minor.** The same harm is already reachable at 0694459 through the gap the papers accept (Node's own recursive removal, FR-858). Something renamed into or at a walked tree just before its recursive `rm` is removed. The mend's `return` is the safer form, but it does not close a gap that is open elsewhere.
- **What a fix would do.** Add PB as a test, which pins `return` over `break`/`continue`.
- **Code change needed:** tests only.

### L-3. Minor: a name gone at the re-check and back a moment later leaves a file never overwritten, and the walk resolves
- **Evidence.** Probe PC: `shredPath(T)` with `x.bin` and `y.bin`. After the removal of x, T is renamed away, and it is renamed back right after the re-check's ENOENT. At head the walk resolves, and T is back at its name holding `y.bin` with its bytes never overwritten (`FR851-look-probe-head.log`: "left at the name: [ 'y.bin' ] not overwritten: [ 'y.bin' ]").
- **What follows, by caller.**
  - `destroyAside`: the name is a set-aside name, so the next sweep overwrites it (`removeStaleEntry`). The leftover is bounded.
  - The transaction's `finishCommittedSteps` and `mutate.ts`'s commit: the walk counts as done, so the recursive `rm` removes the folder by name without overwriting `y.bin`, and the marker goes. At 0694459 the ENOENT kept the marker and a later open retried.
- **Why Minor, and why it is what was ruled.** Another program of the same user gets nothing new from it. Renaming the folder away before the walk starts gives the same outcome through the start's ENOENT, which has returned quietly since the base. Such a program can also read the files directly. The ruling chose this behaviour ("as at the base"). It is not named among the cases the module comment says are not closed.
- **What a fix would do.** Either (a) name it in the papers beside "a timed swap there and back", or (b) after an ENOENT at the re-check, `lstat` the name once more and refuse if anything is there again. Option (b) is about 3 lines of product code with a test like PC.
- **Code change needed:** none for (a); product code for (b). See question Q-1.

### What I attacked and found sound
- **Does every other error still refuse?** Yes. The try/catch wraps only `folderStill`, never the child's own `shredPath`, so a child's errors propagate as before. ENOTDIR is refused (PA at head). A name that is now a link or another folder is refused as `NotTheCheckedFile("folder")` (NF4, NF14).
- **A swap hidden behind the quiet end (name gone at the re-check, back as a link a moment later).**
  - At the walk's start: nothing follows the link, because the walk returns without its `rm`.
  - Inside the walk: the parent's next re-check meets the link and refuses. If only the inner name comes back as a link, the parent's recursive `rm` removes a link as a link and does not follow it.
  - A person's real folder renamed in inside the walk is removed by the parent's recursive `rm`. That is the accepted FR-858 gap, and it was already reachable at 0694459 by renaming the folder in under a new name after the `readdir`.
- **The press point: can a file that was NOT swapped be refused anywhere after this round?** No. The one product change only turns a refusal (ENOENT) into a quiet end, and the new tests add no product code. The only `lstat` against `fstat` compare is still `openChecked`, which is unchanged. NF12 passes at head.
- **Windows.** A folder removed while another program holds a handle can answer EPERM ("delete pending") rather than ENOENT. That is refused, as at 0694459: it is not a false refusal of an unswapped file.

## 3. The new tests (step 4)

| Test | Asserts what its name says? | Could it pass for the wrong reason? | Fixed wait? |
|---|---|---|---|
| NF13 | Yes: the hook fired, the walk resolves, the folder is gone | It does not tell `return` from `break`/`continue` (L-2). It is not skipped on Windows, unlike the report's list; that is harmless | No |
| NF14 | Yes: it is refused as "folder", and the person's two files are present and identical | No. M-13 and L4 (identity reduced to the device) both fail it | No |
| NF15 | Yes: it resolves, the person's files are identical, and the entry's name is gone | No. M-13 and L4 fail it | No |
| NF16 | Yes: the seam's own error, not `NotTheCheckedFile`, and zero opens | No. M-12 and "seam removed" fail it | No |
| NF17 | Yes: device + 1 is refused as "other", nothing written, opens = closes | Its device number is made up (the fixer says so). M-16 fails it | No |
| NF18 | Yes: exactly one open each for a, b and c, in order, each O_RDWR with O_NOFOLLOW and O_NONBLOCK | It shows the flags, not their effect on a FIFO (the fixer says so). M-17 and L5 fail it | No |
| NF3, NF9 (strengthened) | Yes | No | No |

The slowest test of `fs/fr851-overwrite-opens-what-was-checked.test.ts` at head is NF11 at 118 ms (19 of 19 pass, `FR851-look-0-head.log`). The slowest test of my probe file was PA at 8 ms.

## 4. Mutation table

Each mutation was made alone in `fs/shred.ts`, the named test file was run, and the file was restored with `git checkout -- packages/library/src/fs/shred.ts`. Every catch was by an assertion, not by a time-out.

| # | Mutation | Test file | Result | Caught by | Log |
|---|---|---|---|---|---|
| M-12 (review) | seam moved after `openChecked` (handle closed before the throw) | fr851 | caught | NF16 | FR851-look-M12.log |
| M-13 (review) | `folderStill` checks only `isDirectory()` | fr851 | caught | NF14, NF15 (person's files gone or changed) | FR851-look-M13.log |
| M-16 (review) | device never compared (`true \|\| st.dev === id.dev`) | fr851 | caught | NF17 | FR851-look-M16.log |
| M-17 (review) | O_NONBLOCK dropped | fr851 | caught | NF18 | FR851-look-M17.log |
| L1 (own) | mend's `return` changed to `break` (the gone folder's recursive `rm` runs) | fr851; probe | **NOT caught** by the branch; caught by probe PB (person's folder removed) and PC | none (L-2) | FR851-look-L1.log, FR851-look-L1-probe.log |
| L2 (own) | mend's `return` changed to `continue` | fr851; probe | **NOT caught** by the branch; caught by probe PB and PC | none (L-2) | FR851-look-L2.log, FR851-look-L2-probe.log |
| L3 (own) | mend ends the walk on any error with a system code (`code !== undefined`) | fr851; probe | **NOT caught** by the branch; caught by probe PA | none (L-1) | FR851-look-L3.log, FR851-look-L3-probe.log |
| L4 (own) | `folderStill` compares the device only, not the inode | fr851 | caught | NF14, NF15 | FR851-look-L4.log |
| L5 (own) | O_RDWR changed to O_WRONLY in `OVERWRITE_FLAGS` | fr851 | caught | NF18 | FR851-look-L5.log |
| L6 (own) | seam removed from `openForOverwrite` | fr851 | caught | NF16 | FR851-look-L6.log |

## 5. Questions for the coordinator

**Q-1. L-1 and L-2, the mend's two untested edges.**
- (a) The fixer adds probes PA (a system error at the re-check is refused) and PB (a person's folder renamed in at a gone start's name is left alone) as tests on this branch, each shown to fail under L3 and L1 respectively. No product change.
- (b) Add PA only (the ruled half); list PB.
- (c) Add neither.

**Recommendation: (a).** Both are small and tests only. PA pins the half of Q-B that the ruling states in words; PB pins the `return` the fixer chose for safety.

**Q-2. L-3, a name gone and back around the re-check.**
- (a) Accept as ruled, and name it in the papers beside "a timed swap there and back" (no code).
- (b) After an ENOENT at the re-check, `lstat` the name once more and refuse if anything is there again, so the transaction keeps its marker and retries (about 3 lines plus a test like PC, test first).

**Recommendation: (a).** The same outcome is already reachable by renaming the folder away before the walk starts, which the base has always allowed. Such a program can read the files anyway. (b) only narrows one timing among several.
