# Round 29, stage S5: adversarial review of `r29-s5-in-place` (8cd58f5..a591dd2)

**Verdict: NOT READY.** One Critical finding (S5-F1): the new removal `removeHeldFolder` / `removeHeldFolderSync`
reads the folder through a symbolic link. If the path is swapped for a link at the wrong moment, it deletes the
CONTENTS OF ANOTHER DIRECTORY. The removal it replaced (`rm(path, { recursive: true })`) removes only the link. I
proved this for the asynchronous helper, the synchronous twin, `shredPath` (a subfolder and the top folder),
`removeBounded`, and the twin inside `endAtLock` and `asideAtLock`. In the same race the code at 8cd58f5 left the
other directory intact. Five findings are Important and five are Minor.

Worktree at the end: HEAD a591dd2, branch `r29-s5-in-place`, `git status --short` empty. No process of mine is left:
`ps` shows no vitest, tsc or node process. Logs and probe sources are in
`/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/`: `S5-rev-*.log`,
`S5-rev-probes1.ts.txt`, `S5-rev-probes2.ts.txt`, `S5-rev-probes3.ts.txt` and `S5-rev-mutations.py.txt`. The probe
files and every symbolic link they made were only ever under the tests' own temporary library folders, which
`kit.close` removed; `/tmp/ao-s5rev*` is empty.

## Checks before review
- `rev-parse --short HEAD` = a591dd2, branch `r29-s5-in-place`, status empty (checked first).
- `git diff --stat 8cd58f5..a591dd2`: exactly the five files named in the brief. The diff for `lock-overwrites.ts`,
  `tmp-registry.ts`, `worker-client.ts`, `retention.ts` and `repo/` is empty, so `lockProject`, the certificate, the
  audit entry and the journal are untouched.
- String literals the diff adds to product code: `"./fs/shred.js"`, `"./lock-overwrites.js"`, `"node:fs"`,
  `"abort"` (x2), `"folder"`, `"test"`, and the error codes `"ENOENT"`, `"ENOTDIR"`, `"ENOTEMPTY"`, `"EEXIST"`. None of
  them is a sentence a person sees.

## Ruled points and the builder's seven "built differently" points

| Point | Judgement | Where |
|---|---|---|
| P0-1: one timer, at `at + bound` | As ruled in the code. In `asideAtLock` it is NOT pinned by any test (mutation O12 not caught) | destroy-jobs.ts:349; S5-F4 |
| P0-4: a copy not held or not zeroed does not stop a certificate | As ruled (probes P4 and P7 show the counting) | lock-overwrites.ts unchanged |
| P0-7: F1 (a try in flight in its own field) and F7 | Differently and NOT sound in one reachable case: a lock and an unlock between the destruction's start and the cut leave a stale stop, and a later lock takes nothing | destroy-jobs.ts:295-296; S5-F2 |
| P0-8: wait keyed by project id; `LeftAside.projectId` | As ruled (O11, O22, O26 caught) | destroy-jobs.ts:273, 348, 553 |
| FR-868: helper with `rmdir`, its answers | As ruled at `rmdir`'s answers; NOT sound for a link at the path | fs/shred.ts:299-351; S5-F1 |
| FR-868: helper used in `removeBounded` and `shredPath`, twin in `endAtLock` and `asideAtLock` | As ruled, but see S5-F1 and S5-F6 | |
| FR-868: mutation "rmdir back to recursive" at each place, each alone | NOT met for the two twin places: MRL and MRA are caught by no test of the branch | S5-F6 |
| Built differently 1: lock drain through `lockWatch` / `drainRoot` | Differently and sound. The claim is checked: retention.ts `ownerEnds.watchClose` keeps the first drain per library (WeakSet). MW and O16 are caught | destroy-jobs.ts:591-613 |
| Built differently 2: an aborted stop arms nothing | Sound for a stop that is still aborted: arming then would be equivalent, O15 is not caught and changes nothing. NOT sound after an unlock, because the stop is a new object (S5-F2) | destroy-jobs.ts:296 |
| Built differently 3: folder in place taken during a try ends as at a folder that is gone | Differently and only partly sound. It holds at the folder checks. At a file's open or write the try throws a raw ENOTDIR (S5-F3). It also swallows an earlier failure that the lock could not hold either (S5-F9) | destroy-jobs.ts:268-272 |
| Built differently 4: two older tests edited | R6c: sound (the third ask is forced). 10a: NOT sound (S5-F5) | |
| Built differently 5: tests added after their part's commit | Sound as process: I re-ran M15, MARME and MCLR and each turns its test red | |
| Built differently 6: the helper used for every folder `shredPath` removes | NOT sound: this is what exposes every subfolder to S5-F1 (probe P1c) | fs/shred.ts:397 |
| Built differently 7: several test files run one after another in one call | No effect on the result | |

## Findings

### S5-F1 (Critical, product code): the new removal follows a symbolic link at its path and deletes another directory's contents
**What is wrong.** `removeHeldFolder(path)` does `fsp.readdir(path)`, then `fsp.rm(join(path, name), { recursive: true })`
for each entry, then `rmdir(path)`. The synchronous twin does the same. `readdir` follows a link at `path`, and so does
`join(path, name)`, so each entry of the link's TARGET is removed recursively. The final `rmdir` of the link answers
ENOTDIR, which the helper treats as "done", so it returns quietly and leaves the link. The removal before this branch,
`rm(path, { recursive: true })`, lstats `path` and unlinks a link as a link.

**Evidence** (S5-rev-4.log and S5-rev-7.log on the branch; S5-rev-6.log for the code at 8cd58f5 in the same race).
Each target directory held `keep.txt` and `keepdir/k.txt` inside the test's own folder.
- P1a: `removeHeldFolder(link)` resolved, target emptied, link left. Control `rm(link, recursive)`: target intact,
  link gone.
- P1b: `removeHeldFolderSync(link)` returned, target emptied.
- P1c: in `shredPath(top, …, carryOn)`, a SUBFOLDER `top/sub` was swapped for a link after its last child had been
  overwritten and removed, right before its last removal. Branch: target emptied, `shredPath` resolved. 8cd58f5 at
  the same moment (right before its `rm(sub, recursive)`): target intact.
- P1d: the same for the top folder (a set-aside name). Branch: emptied. 8cd58f5: intact.
- P1e: `removeBounded` (the owner's last try, `giveUp`) with the set-aside name swapped between its `sameId` check and
  the helper's `readdir`. Branch: emptied. 8cd58f5 (swap right before its `fsp.rm`): intact.
- P9a and P9b (S5-rev-10.log): inside `lockProject`, the folder in place swapped for a link between the hold's opens
  and the removal (seam `onHold`). In `endAtLock` and in `asideAtLock` the twin empties the target. With MRL or MRA
  applied (back to `rmSync` recursive) the target stays intact (S5-rev-mut-MRL-P9.log, S5-rev-mut-MRA-P9.log). So the
  builder's "MRL and MRA are equivalent" is false: they differ, and the branch's form is the dangerous one.

**Who could make the swap.** Another program of the same user, or a job process that is still alive and writing in its
work folder (the cut job may run up to the bound; a job left in place by a refused rename is the place itself). The
windows are: during the overwrite of the last file of any subfolder (as long as the file is large: gigabytes for a
decrypted recording) until the helper's `readdir`; between `removeBounded`'s synchronous check and its `readdir`; and
inside the lock between the hold and the removal. The cause need not be malicious: any process that replaces a folder
under `.tmp` with a link has its target's contents deleted. **This is a NEW way to lose data.** In every one of these
races the code before the branch removed only the link (proved for P1c, P1d and P1e).

**What a fix must do.** The helper must never read or remove through a link at `path`.
- Right before the `readdir`, before each entry's removal, and before `rmdir`: `lstat(path)` must be a directory with
  the identity the caller walked (pass that identity in; `shredPath` has `st`, `removeBounded` has `e.id`, the lock
  callers have `id`). The walk already does this with `folderStill`.
- Better: open the directory with `O_DIRECTORY | O_NOFOLLOW`, compare `fstat` with that identity, and remove the
  entries the lstat walk found.
- For `shredPath` the walk has already removed every child, so its last step needs only `rmdir(path)` (which cannot
  follow a link). On ENOTEMPTY it can walk again through `shredPath`'s own checked walk.
- Inside a lock, either drop the twin (MRL and MRA show it gains nothing there, the builder agrees) or give it the
  lstat walk of `holdTreeForOverwriteSync`.
- Tests: P1a to P1e and P9a/b as assertions, plus Windows junctions (see "What I could not check").

### S5-F2 (Important, product code): a lock and an unlock between the destruction's start and the cut leave a stale stop; a later lock takes nothing
**What is wrong.** `watchAside` arms on `j.ended.ends.lockStop`, the stop `ownerEnds` captured at `beginDestruction`.
`lockStopOf` aborts and DROPS a project's stop at its lock and gives a NEW one after the unlock (repo/projects.ts:648-649
and 708-715). If the project is locked and unlocked after the destruction began and before the cut, `watchAside` sees
the old, aborted stop and arms nothing. A job that entered after the unlock, before `coverPlan`, is then cut, and a
later lock (on the new stop) does not take its set-aside folder. The worker client's own `onLock` returns too
(`cut.at` was set by the destruction).

**Evidence.** P5 (S5-rev-4.log line 26): `s1Aborted=true sameStop=false listenersOnS2=0 plainAfterLock=true`. After
`lockProject` returned, the set-aside folder's file still held the marker by name.

**Reachability.** A destruction keeps going after a lock and an unlock if neither lands during one of its reads (plan,
backups, old copies). That is narrow but reachable, since an unlock is a passphrase typed in seconds.

**What a fix must do.** Arm on the project's CURRENT stop. For example, `Ends` gains `lockStopNow(): AbortSignal`
(retention.ts passes `() => repo.lockStopOf(projectId)`), and `watchAside` uses it when the captured stop is aborted.
Add a test as P5. (The owner's `leaveAside` uses the same stale stop, but there it ends at once through `endAtLock`,
which is safe.)

### S5-F3 (Important, product code and tests): a folder in place, taken by a lock while the first try has a file OPEN, does not end "as at a folder that is gone"
**What is wrong.** After overwriting a file through its handle, `shredPath` lstats the file's path. The place is now
the lock's empty file, so the answer is ENOTDIR, not ENOENT, and it is thrown. That is not
`NotTheCheckedFile("folder")`, so the special case at destroy-jobs.ts:272 is not reached. The try goes to `leaveAside`,
then `endAtLock` (which finds nothing), and the destruction's try rejects with a raw `ENOTDIR … lstat …/b.txt`.
- Data is safe: nothing plain at the lock's return, and both files read zeros after the settle.
- The comment at destroy-jobs.ts:270-271, the comment of `asideAtLock` ("A try in flight then meets a folder that is
  gone") and the builder's "built differently 3" are not true for this await.
- Before the change, this fails the destruction with the general sentence, while the same lock one await earlier lets
  it go on.

**Evidence.** Q1 inPlace (S5-rev-8.log line 8): `try=Error: ENOTDIR: not a directory, lstat '…/worker-…/b.txt'`,
`plainAtLock=[]`, zeros `[true,true]`. The set-aside form, Q1 aside, resolves.

**Fix.** Treat ENOTDIR at the lstats of `shredPath` (after a file's overwrite, and in `folderStill`) like ENOENT when
`taken && inPlace`. Or decide that every ending under `taken && inPlace` ends quietly (mutation O6 is not caught today,
so the exact condition is unpinned). Add a test for a lock at a file's open and at its write, in place.

### S5-F4 (Important, tests): the bound of `asideAtLock`'s zeroing is not pinned
Mutation O12 (`at: Date.now() - 1e9` in `asideAtLock`, so the zeroing starts AT ONCE while the cut job may still be
writing) passes all 25 tests (S5-rev-mut-O12.log). The same mutation in `endAtLock` (O24) is caught by the
owner-in-flight test.

**Fix.** A test in which a lock takes a set-aside folder of a job that has not ended, asserting that nothing is zeroed
before `at + bound` (for example, `beforeFill` records its time and the test asserts it is at least `at + B`).

### S5-F5 (Important, tests and a behaviour change): test 10a no longer pins what it pinned; a hard-linked working file is now left readable
**Before the branch**, 10a made hard links to the job's three files, and after a lock during the destruction it
asserted that the links read zeros. The destruction's try wrote zeros by name through `openChecked`, which writes
whatever the link count.

**Now** the lock takes the set-aside folder, and the lock's guarded open refuses a file with a second name (design B1).
The file is only deleted (counted), and its content stays readable through the other name. The builder replaced the
links with read descriptors, so the hard-link case is no longer tested at all.

**Evidence.** P8 (S5-rev-7.log line 35, against S5-rev-6.log line 14):
- On the branch, with a lock during the first try, the second name still holds the marker, and the lock's log line
  counts 1 file "deleted … without overwriting".
- At 8cd58f5, in the same sequence, the second name reads zeros.

This sits under P0-4 ("could not hold … does not stop a certificate"), but it is a real loss of overwrite compared
with the stage before, and the edit hides it.

**Fix.** Keep a 10a variant with a hard link that asserts the new contract explicitly (the second name is NOT zeroed,
the count is logged), or let the coordinator rule otherwise. See question Q2.

### S5-F6 (Important, tests): the ruled mutation "rmdir back to recursive, at each place" is caught by no test at the two twin places
MRL and MRA pass all 25 tests (S5-rev-mut-MRL.log, S5-rev-mut-MRA.log). They are not equivalent: P9 tells them apart,
and there the mutant is the safe one. Either the twin is removed from those two synchronous places (and the ruling's
wording is adjusted), or it is fixed (S5-F1) and pinned by a test that fails under MRL and MRA.

### S5-F7 (Minor, product code): a link to a file or a dangling link at the path is now left
P1f (S5-rev-4.log line 20): `removeHeldFolder` on a link to a file, or on a link to nothing, resolves and leaves the
link. The old `rm` removed it. For a held place this is harmless; for `shredPath` it leaves an entry under `.tmp` for
the next sweep. A FIFO at the path answers ENOTDIR to `readdir` and is left the same way (read, not run).

### S5-F8 (Minor, tests): redundant guards and unpinned conditions
These mutations are not caught (S5-rev-mut-<id>.log):
- O4 and O4b (`j.shredding` never cleared): equivalent, because the listener is removed in the `finally` in the same
  microtask chain, so a stale `shredding` is never read.
- O13 (`unwatchAside` dropped from `finishJob`) and O14 (dropped from the `finally`): each is covered by the other. With
  O14, a folder in place handed to the owner keeps its listener until the owner settles, which is harmless.
- O15 (arm also when aborted): equivalent, because a listener on an aborted signal never fires.
- O6 (the special case widened to every error under `taken && inPlace`): not pinned (see S5-F3).
- O9 and O10 (`inPlace` inverted in the removal ternary of `asideAtLock` / `endAtLock`): caught only by my P9.

### S5-F9 (Minor, product code): in place, the special case swallows an earlier failure the lock could not hold either
P7 (S5-rev-4.log line 32): `failFor` refuses `a.txt` both at the try and at the lock's guarded open. The try resolves,
`a.txt` is never zeroed (zeros `[false,true]`), and the log counts 1. For a set-aside name the same case throws the
earlier failure (the W11 test). This is within P0-4, but asymmetric and undocumented outside the report.

### S5-F10 (Minor, product code, by reading): an entry made after the destruction's wait is not waited for
`overwritesSettled` (retention.ts:458) runs after `endJobsOn`. `asideAtLock` for a job still running can fire after
that wait. If the project is unlocked again before the change, the certificate can be written while that entry's
zeroing is still pending (it happens at the bound unless the process quits). The same window already existed in S4
for the worker client's own lock entries. I did not probe it end to end.

### S5-F11 (Minor): a plain project keeps one listener per cut job until the job ends
P6 (S5-rev-4.log line 29): 200 cut jobs that had not ended put 200 listeners on the one stop. There were 0 after they
ended, and Node printed no warning. A job that never ends keeps its listener and record, as the owner already does.

## Point 1: everything tried
- **A link to a directory at `path`:** the async helper (P1a), the twin (P1b), a `shredPath` subfolder (P1c), the
  `shredPath` top (P1d), `removeBounded` (P1e), the twin in `endAtLock` (P9a) and in `asideAtLock` (P9b). In every
  case the other directory's contents are deleted. At 8cd58f5, in the same race, every case left the target intact
  (S5-rev-6.log). New, Critical, S5-F1.
- **A path that has become a FILE:** left alone (the builder's tests, and the mutation O18 run shows ENOTDIR is needed).
  A link to a file and a dangling link: left in place, nothing followed (P1f). A FIFO: ENOTDIR at `readdir`, so it is
  left (by reading).
- **`rmdir`'s answers:** ENOENT and ENOTDIR mean done. ENOTEMPTY and EEXIST mean another pass. EBUSY, EPERM, EACCES and
  EROFS are thrown at once (not `notEmpty`, not `goneOrFile`):
  - In `shredPath` that fails the try, which goes to the owner, as an `rm` failure did before.
  - In `removeBounded` it is swallowed and the name let go, as before.
  - In the twin inside a lock, `holdRemoveAndOwn` swallows it. `placeHolder` then cannot write the empty file (the
    folder is still there), and the held files keep a name, so they are not zeroed and are counted as failed. The old
    `rmSync` failure gave the same outcome.
- **A folder that something keeps refilling:**
  - The async helper with a bound stops at the bound (measured 315-320 ms against 300 ms, five runs).
  - Without a bound it makes two passes and then fails.
  - The twin inside a lock makes two passes and throws. The place stays a folder holding the refiller's new files,
    with no empty file written. The removed files' descriptors have no name and are zeroed; new files are not held.
    That is the same as the old `rmSync` failing.
- **Windows** (read, not run): Node's own documentation in `@types/node@22.20.5` (fs.d.ts:1611, 1629;
  fs/promises.d.ts:604-605) says `rmdir` on a file gives ENOENT on Windows and ENOTDIR on POSIX. Both are in
  `goneOrFile`, so this is handled. Junctions on Windows are followed by `readdir` too, and need no administrator
  right, so S5-F1 applies there as well. Not run.

## Point 2: the states, and what the branch's tests really cover
I asserted (or read off) at `lockProject`'s return that nothing named under `.tmp` holds the marker, and after
`overwritesSettled` that descriptors held by the test read zeros.

| State | Set-aside name | Folder in place |
|---|---|---|
| (a) cut, job not ended | covered ("lock before the first try") | covered ("lock before…, in place") |
| (b) ended, first try not begun | not a separate window: the try starts in the same microtask chain (`within` → `destroyAside`); same branch of `asideAtLock` as (a) | same |
| (c) first try at the folder check | covered (F1's probe, W11 both endings) | covered (W11 in place both) |
| (c) at a file's open | NOT in the branch. My Q1 aside: safe, the try resolves | NOT in the branch. My Q1 inPlace: data safe, but the try throws raw ENOTDIR (S5-F3) |
| (c) at a file's write | not reachable with the existing seams separately from the open (the write is inside `overwriteThrough`). Same path as the open after the handle is held | same |
| (c) at the last removal | NOT in the branch. My Q2: safe, resolves | covered ("lock during the first try's last removal") |
| (d) owner waiting | covered (W10) | covered (W10 in place) |
| (e) owner try in flight | covered (the in-flight test, at the open) | NOT in the branch. My Q3: safe; place is the empty file, name held, zeros |
| (f) owner at `giveUp` / `removeBounded` | not in the branch with a lock. The same `removeBounded` as (g) | B1 covers the owner's try's last removal; `giveUp` itself is not covered |
| (g) close under way | NOT in the branch. My Q4: safe, zeros | covered (A2) |

Every state where data is safe at the lock is safe on the branch. Only S5-F2 (a stale stop) leaves the plain words
named after the lock. "Only seem covered": F1's probe asserts only the names at the lock, not zeros or the outcome. The
W11-in-place test with an earlier failure uses `refuseFirstOnce`, so the lock's open succeeds. It never tests the case
where the lock cannot hold the failed file (my P7: that file is then only deleted, S5-F9).

## Point 4: the try in flight and what the destruction reports
- **With `carryOn`, which error does `shredPath` throw when an earlier file failed and the folder is then taken?** At
  the next folder check:
  - Set-aside name: ENOENT, so it throws the FIRST failure.
  - Folder in place: `NotTheCheckedFile("folder")` (`throw err`, not `first`), so it throws the folder error even after
    an earlier failure.

  So the special case is reached for a folder in place whenever the lock lands before a later folder check. The try
  still goes to `leaveAside`:
  - for a set-aside name with an earlier failure;
  - for a folder in place when the lock lands while a file is open (raw ENOTDIR, S5-F3);
  - when the taken subfolder was the last child and an earlier child had failed (the loop ends, `throw first`).
- **The endings:**
  - Set aside, no earlier failure: the try resolves, `endJobsOn` resolves, and the wait covers the lock's entry. The
    change then fails with ProjectLockedError while locked. After a lock and an unlock it goes through, with files over
    the cap or with a second name only deleted and counted (P4: zeros `[true,false,false]` with cap 1; P8).
  - Set aside, earlier failure: `endJobsOn` rejects with the earlier failure. Before the change that is "Something
    went wrong…" and `after(false)`; after the change it is swallowed.
  - In place, no earlier failure: at a folder check it resolves as above; at a file's open it rejects with ENOTDIR.
  - In place, earlier failure: resolves (S5-F9), and the failed file is only deleted when the lock cannot hold it.
- **Is the certificate's "overwrite-then-unlink" then true?** For every byte, one of these holds: zeroed by the try;
  held by the lock and zeroed at the bound; or counted by the log line. That is what P0-4 rules. The one exception in
  time is S5-F10.
- **Test 10a:** before the branch, the three files were overwritten by name and their hard links read zeros. Now, with
  hard links, nothing is overwritten: refused by the guarded open, deleted, counted (P8). The edited test avoids the
  case (S5-F5).
- **The wait:** it comes AFTER `endJobsOn` and BEFORE the change. An entry made by `asideAtLock` for a job still
  running can come after it (S5-F10). It is keyed by the same id: `projectId` of the destruction, and `covers()`
  forces `j.projectId` to be equal. O11 is caught.

## Point 3, 5, 6, 7, 8 in short
- **Point 3:**
  - Identity checks: O1 and O2 are caught (the swapped-name test).
  - `j.shredding` is cleared on success and failure, before `leaveAside`. A throw in `leaveAside` comes after the clear.
  - `inPlace` from `heldTemp` is right for both kinds, since set-aside names live in `activeTemp`. O23 (always false) is
    caught.
  - Double hold: P10 counts 1 `onHold` for a lock during a try with an earlier failure, both kinds (S5-rev-9.log).
- **Point 5:**
  - Both arming orders are pinned (MARME caught).
  - MARMS is truly equivalent: the only caller of `setAside` (worker-client.ts:820) runs inside the abort, and
    `endJobsOn` arms right after it.
  - Listener order: the worker client's `onLock` returns at once because `cut.at` was set by the destruction; a folder
    is never in `leftAside` and in `j.aside`/`j.shredding` at once. No order takes a folder twice (P10).
  - `asideAtLock` is one `try` whose first statement disarms, and `holdRemoveAndOwn` never throws, so nothing reaches
    `lockProject`.
  - A stale stop after an unlock: S5-F2.
- **Point 6:**
  - The claim is true: `ownerEnds.watchClose` keeps the first drain per library object.
  - `drainRoot` runs the owner's ends and the lock drain together in one `Promise.all`, so the close takes the larger
    bound, not their sum.
  - An entry with `ends` undefined is unreachable: without `ends` there is no stop, so no lock path.
  - `lockDrains` keeps a closure `() => drain(root)` per root. After a reopen at the same root it does the same thing,
    since `drain` filters by root, and the new library registers its own drain (new WeakSet key). So a stale closure
    does no harm.
  - Two libraries: separate keys.
  - MW (the brief's form) is caught.
- **Point 7:**
  - R6c: the third ask is forced (the lock's guarded open asks `failFor`). It still pins "nothing after the lock".
  - 10a: S5-F5.
- **Point 8:**
  - The 25 tests pass five times out of five (S5-rev-1.log, S5-rev-aside-2…5.log; tests 6.70-6.81 s, about 10 s per
    run).
  - The `afterEach` registry check is present.
  - No test passes by a fixed sleep alone; the sleeps (200 ms, 100 ms, 300 ms) follow conditions that are awaited.
  - Gaps: S5-F4, S5-F6, S5-F8.

## Mutation table (each alone, restored with `git checkout --`, status empty after each; file
src/fr828-lock-aside.test.ts unless said; logs S5-rev-mut-<id>.log)

| Id | Mutation | Result | Caught by |
|---|---|---|---|
| M14 (builder) | `endAtLock` plain `rmSync` | assertion | W10; close drain; W10 in place |
| MW (builder) | brief's `watchClose` | assertion | close drain test |
| M15 (builder) | no listener | assertion | 11 tests |
| MCLR (builder) | `asideAtLock` keeps `j.aside` | assertion | lock before, in place |
| MUW (builder) | listener never removed | assertion | lock after; plain project |
| MNTF (builder) | no in-place special case | assertion | W11 in place both |
| MRS (builder) | `shredPath` last removal recursive | assertion | B1; last removal in place |
| MRB (builder) | `removeBounded` recursive | assertion | A2 |
| MARME (builder) | no arming in `endJobsOn` | assertion | queue folder; setAside-before |
| MARMS (builder) | no arming in `setAside` | NOT caught | equivalent (only caller is inside the abort) |
| MRL (builder) | twin in `endAtLock` → recursive | NOT caught by the branch | caught by my P9a (S5-rev-mut-MRL-P9.log); not equivalent |
| MRA (builder) | twin in `asideAtLock` → recursive | NOT caught by the branch | caught by my P9b (S5-rev-mut-MRA-P9.log); not equivalent |
| O1 | identity dropped in `asideAtLock` | assertion | swapped-name |
| O2 | identity dropped in `endAtLock` | assertion | swapped-name |
| O3 | `asideAtLock` on `j.aside` only | assertion | 6 tests |
| O4 | `j.shredding` not cleared (failure) | NOT caught | equivalent (unwatch in `finally`) |
| O4b | `j.shredding` not cleared (success) | NOT caught | equivalent |
| O5 | `taken` never set | assertion | W11 in place both |
| O6 | special case widened to every error | NOT caught | unpinned (S5-F3) |
| O7 | `activeTemp.delete` dropped | assertion | lock before; queue; setAside-before |
| O8 | `placeHolder` dropped | assertion | 4 in-place tests |
| O9 | `inPlace` inverted in `asideAtLock`'s removal | NOT caught | only P9 would tell |
| O10 | `inPlace` inverted in `endAtLock`'s removal | NOT caught | only P9 would tell |
| O11 | other projectId in `asideAtLock` | assertion | 8 tests |
| O12 | `at` far in the past in `asideAtLock` | NOT caught | S5-F4 |
| O13 | `unwatchAside` dropped from `finishJob` | NOT caught | equivalent (finally) |
| O14 | `unwatchAside` dropped from `finally` | NOT caught | covered by `finishJob`; longer life in place |
| O15 | arm also when aborted | NOT caught | equivalent |
| O16 | `lockDrains.get(root)` dropped | assertion | close drain test |
| O17 | helper `rmdir` → recursive `rm` | assertion | 7 tests |
| O18 | ENOTDIR not "done" | assertion | last removal in place |
| O19 | bound ignored | assertion | helper bound test |
| O20 | passes 1 | assertion | 3 helper tests |
| O21 | no second pass after ENOTEMPTY (async) | assertion | 3 helper tests |
| O22 | other projectId in `endAtLock` | assertion | W10; W10 in place |
| O23 | `inPlace = false` from `j.aside` | assertion | lock before, in place |
| O24 | `at` far in the past in `endAtLock` | assertion | owner try in flight |
| O25 | twin `rmdirSync` → recursive | assertion | twin test |
| O26 | other projectId in `LeftAside` | assertion | W10; W10 in place |

No mutation hung, and none was caught only by a time-out.

## Measured times against each bound
- New file: 25/25 five times; tests 6.70-6.81 s; about 10 s wall time per run.
- Owner try in flight (lock bound 1 500 ms): the test takes 1 607-1 616 ms in all, and that includes waiting out the
  1.5 s bound. So the try's zeros came within roughly 100 ms of the release, a margin of about 1.4 s. Safe on a loaded
  machine unless it is more than 10x slower; still biting.
- Helper bound 300 ms: 315-320 ms (asserted 290 to 5 000 ms).
- Other files (logs S5-rev-<name>.log): fr828-lock-overwrite 30/30 (40 s); fill-syncs 2/2; held-copies 15/15; fr851
  24/24; destroy-jobs-retry 19/19; fr837-working-copies 25/25; fr834-destroy-ends-jobs 39/39 (66 s);
  fr834-review-fix 26/26 (66 s); fr825-worker-lock 56/56 (78 s); fr828-own-process 69 passed, 1 skipped (K20, no
  media-worker Python, expected); service fr828-service-lock-overwrite 2/2; service fr825-service-lock 10/10.
- Both typechecks are clean (S5-rev-tc-library.log, S5-rev-tc-service.log).
- No test failed by a time-out.

## What I could not check
- macOS (APFS `rmdir` answers, F_FULLFSYNC) and Windows: not run. On Windows, junctions under `.tmp` would trigger
  S5-F1 too, and `rmdir` of a file gives ENOENT there, which the code handles (from Node's documentation).
- A real queue item (OCR, viewing copy, transcript edit) cut and locked through the real queues: not driven. Only
  `enterJob` and the queue-folder test were.
- S5-F10 end to end, through `destroyRaw` with an unlock between the wait and the change: by reading only.
- Network shares.

## Questions for the coordinator
1. **S5-F1:** fix in this stage before anything else? Recommendation: yes. Make the helper identity-checked and
   link-safe (O_NOFOLLOW / lstat identity before every step). Make `shredPath`'s last step a plain `rmdir` with
   re-walk on ENOTEMPTY. Drop the twin from `endAtLock` and `asideAtLock`, or give it the lstat walk. Add P1a-e and
   P9a/b as tests.
2. **S5-F5 (hard links):** accept that a file with a second name in a set-aside folder is only deleted at a lock
   (P0-4), and pin that in 10a? Or keep the destruction's own by-name overwrite for such files? Recommendation: accept
   under P0-4, but restore a hard-link variant of 10a that asserts the new contract, and name it in the owner's list
   of limits.
3. **S5-F2 (stale stop):** mend now through a current-stop getter in `Ends`? Recommendation: yes, small, with a test.
4. **S5-F3 / S5-F9:** every ending of a try under `taken && inPlace` ends quietly (treat ENOTDIR as gone), or every
   such ending with an earlier failure throws as for a set-aside name? Recommendation: end quietly in both cases (the
   lock holds or counts what is left, as P0-4 rules) and say so in the comment, so that a lock one await later does
   not turn into a failed destruction.
5. **FR-868's ruling text** ("a synchronous twin in `endAtLock` and in Part 0's new call"): may it be relaxed to "no
   recursive removal of a held place's own path outside a synchronous lock step"? Recommendation: yes (MRL and MRA
   show the twin adds only risk there).
