# Round 28: the coordinator's rulings on the second looks of the three full-process branches

Written on 8 December 2026 (after Ruling R935). The second looks answer the fix round of `task-R28-fix-rulings.md`.
The owner's answer B holds: after these last changes no third fresh reviewer is sent; the coordinator checks each
change himself (the named mutation fails the named test; the files pass; the typecheck passes).

Rules for whoever does this work: exactly what is ruled here and nothing else; tests only unless a part says
PRODUCT; a test is seen to fail under its named mutation before it is committed; no existing assertion is weakened;
no sentence a person sees is added or changed.

## Part 1: `fr-833-index-log` (worktree `fr-821`, head 8967fcb). Second look: READY WITH FIXES

`task-R28-FR833-second-look.md`. No product fault. Every ruled point is done; F-5 was stopped as allowed.

- **S-1 (Important, tests only): TAKEN.** One test in `packages/library/src/index/fr833-index-log.test.ts`, next to
  L8b: through the existing seam `indexSeams.betweenSwitches`, read `busy_timeout` during `handle.scrubLog()` (it
  must read 1000) and during `handle.scrubLog({ wait: false })` (it must read 0), and after each call it reads 1000
  again. Its mutation: in `db.ts` the guard `opts.wait === false` becomes `opts.wait !== true` (the second look's
  M2); the test must FAIL under it. It must also fail when the line that sets `busy_timeout = 0` is removed (M1).
- **S-2 (Important, tests only): TAKEN, as the second look describes it (probe F5b).** In the existing test H4, use
  the existing seam `rebuildSeams.renameFails` (it runs right after `openToOverwrite(dest)`): record the handles the
  test's spy holds for the index's own path and how many of them are still open; assert that one was opened (so the
  check is not empty) and that none is still open at the rename; and that the hard-linked backup's bytes, size and
  modification time at that moment equal those at `afterClose`. Its mutation: `openToOverwrite` returns the handle
  without its `nlink === 1n` check (F14a); the test must FAIL under it. The source of the probe is
  `FR833-look-probe2-source.ts` in the shared scratch folder. If the seam or the spy turns out not to exist as
  described, STOP this point and report; no product change.
- **F-5 as first ruled is withdrawn** (it asserted that nothing is opened on the file while it has two names; the
  guarded open opens, reads the link count on the handle and closes, without `O_TRUNC`, `O_CREAT` or a write: the
  second look measured the backup unchanged). S-2 replaces it.
- **S-3** (X1 pins the press point, not the mend): as ruled; nothing to do. **S-4** (a tick may leave the index in
  rollback mode until the next tick): the design expects it; accepted. **S-5** (a throw between the switches is
  answered `busy` with `walRestored: true`): noted on FR-833's entry; no product step throws there. **S-6**
  (`reopen()` clearing `owed`): an equivalent mutant; nothing.
- **Noticed outside the round** (`rebuild.ts:440`, present at the base: in the catch a pass's own `-shm` that has a
  second name is opened and closed while the pass's connection is open): a pass's private file; noted on FR-833's
  entry, not built.

## Part 2: `fr-831-856-bulk` (worktree `kg-1b`, head bc842e2). Second look: READY WITH FIXES

`task-R28-FR831-856-second-look.md`. No product fault. Every ruled point is done or left where the rulings allow;
the bound held (`cleanup()`, `cleanupAtLock`, `ensureWorkDir`, `tmp-registry.ts` unchanged; with `run.ts` put back
to 2f5f272 the tests P4b, P4c, Q4a and Q4b all fail). Commit B stays: the ruled probe showed the fault, and the
second look's probes (a lock in each gap, each order of the late unpacking's answer, a link at the path, a resume
refused while the batch is active) found nothing held for good and nothing plain after the lock has answered.

- **S-1 (Important, tests only): TAKEN.** The second look's probe PR11 goes into
  `packages/library/src/import/bulk/fr831-dry-lock.test.ts` as a test of the dry scan: an empty file that already
  holds the place at the dry scan's end is NOT held a second time (it is left as it is). Its mutation: the dry
  scan's arm always calls `holdPlace` (the second look's L6); the test must FAIL under it. The probe's source is
  `FR831-856-look-probe-source.txt` in the shared scratch folder. In the same commit Q4b moves to the describe of
  the dry scan if that is a plain move with no other change (S-4); otherwise it stays.
- **S-2** (commit 432ecab alone does not typecheck): the history stays as it is; `run.ts` is identical in 432ecab
  and bc842e2. **S-3** (two tests set their hooks after `startBatch` has returned): they fail if the order slips;
  nothing. **S-4** (the branch where `lstatSync` throws has no test; O5, L1, L2, L12 equivalent): accepted.
- **F-2 done differently (R1s): ACCEPTED.** The design's literal set-up cannot catch the mutation (the recheck
  filters placeholders out, and a DOI that matches a queued placeholder makes the import store the group first);
  R1s pins what F-2 was meant to pin.
- **Question 3** (a cancelled run ends with an unpacking still in flight, and a lock lands after the run's end: the
  late `mkdir -p` makes an empty folder after the lock has answered, until the unpacking answers; read, not
  probed): noted on FR-831's entry as a known, bounded case (nothing plain is in it); not built.

### Part 1, closed (the coordinator's own check)

The two tests were added by a fresh fixer in one tests-only commit (0556ddb; `task-R28-FR833-fix3-report.md`): L8c
(S-1) and the added assertions in H4 (S-2). My own check at 0556ddb: the file passes 32 of 32; with the guard changed
to `opts.wait !== true` (M2) L8c fails alone ("expected [ +0 ] to deeply equal [ 1000 ]"); with the link-count check
taken out of `openToOverwrite` (F14a) H4 fails alone ("expected 1 to be +0"); the worktree is clean after each.
**`fr-833-index-log` is READY at 0556ddb** and pushed as `held/fr-833-index-log`.

### Part 2, closed (the coordinator's own check)

The test was added by a fresh fixer in one tests-only commit (08546a9; `task-R28-FR831-856-fix3-report.md`): D2b
(the probe PR11), and Q4b moved into the dry scan's describe as a plain move (every removed line is among the added
ones). My own check at 08546a9: the file passes 18 of 18; with the dry scan's arm calling `holdPlace` always (L6)
D2b fails alone ("expected true to be false"); the worktree is clean after it.
**`fr-831-856-bulk` is READY at 08546a9** and pushed as `held/fr-831-856-bulk`.

## Part 3: `fr-837-overwrite-retry` (worktree `kg-22`, head f0df1f7). Second look: NOT READY

`task-R28-FR837R892-second-look.md`. Every ruled point is done (I3 and M4 in part, as allowed). Two product faults
are shown by probes, both ONLY for a working folder left IN PLACE (its rename to a set-aside name was refused: a
disk that will not rename a folder with files in use, mostly Windows or a network share):

- **L-1** (opened by my own ruling M1): a lock that lands after the close's removal has started removes the folder
  and puts the empty file back; the removal already under way then deletes that empty file. The place holds nothing
  while its name is held (20 of 20 probe rounds). For a folder at a set-aside name M1 holds.
- **L-2** (in the branch since 2f9b255, needs no close): the same when a lock lands during a retry's own last
  removal of a folder in place (10 of 10 probe rounds).

What the empty file is for: a worker that has not stopped could then make the folder again and write plain output
under `.tmp` after the lock has answered. No sequence of the app was shown to reach either case.

**Ruling QA: (b), LISTED as FR-868; not mended in this branch.** Reasons. (1) The mend the second look proposes
(put the empty file back when the removal that was under way has ended) narrows the hole but does not close it:
between that removal's unlink and the continuation that puts the file back, the place is open, and a folder made
in that moment makes the `wx` write fail. By my own rule of Ruling R930 a mend goes into a branch only when a probe
has shown the fault AND the mend is complete in one place; this one is not complete. (2) A complete mend changes
shared code: no recursive removal may ever run against a held place's own path (remove what is inside, then
`rmdir` the path, which cannot remove a file; or the lock's end waits for the removal under way). That is the
subject of round 29's FR-828 Part 0, whose design already reworks the retry owner's lock end (design-FR828R882,
C.5.1), and it gets the full process there. (3) Reach: a refused folder rename AND a lock inside a window of
milliseconds AND a worker that never stopped; not reachable on a Mac's own disk. **FR-868 must be mended before any
Windows build and with round 29's Part 0.**
**M1 stays** (QA c is refused): without it a lock during a close leaves EVERY such folder, set aside or in place,
until the close's bounded removal has ended; with it only the in-place case above is left.
**QD: (a)** both stay Important.

**Ruling QB: (a), one tests-only commit:**
- **L-3:** a test that locks a folder IN PLACE while its timer waits (the second look's probe A1; source
  `FR837R892-look-*` in the shared scratch folder): after the lock the folder is gone and the place holds the empty
  file. Its mutation: in `endAtLock`, `settle(e)` runs before the `rmSync` (the second look's L7); the test must
  FAIL under it.
- **L-4:** I5 waits also until the owner has let the name go (the name is out of `activeTemp`) before it asserts;
  no assertion is weakened.
- **L-5:** the E file's wait for the next try becomes the first delay plus 3 seconds (it is the first delay plus 1
  second now), and R11's wait the first delay plus 4 seconds (plus 2 now). Nothing else changes in those tests.
  After it the E file is run three times in a row; every run must pass, apart from an older test that fails only its
  own speed limit under load and passes alone (said so if it happens).
**QC: (b)**: L-6 is left to FR-851's tests.

### Part 3, closed (the coordinator's own check)

The three test changes were made by a fresh fixer in one tests-only commit (ee66614;
`task-R28-FR837R892-fix3-report.md`): I7 (a folder left in place, locked while its timer waits: the folder is gone
and the place holds the empty file), I5's added wait, the longer next-try waits; the E file passed three runs in a
row (38 of 38 each). My own check at ee66614: the unit file passes 19 of 19; with `settle(e)` put before the
`rmSync` in `endAtLock` (L7) I7 fails alone; with `endAtLock`'s guard put back to `over` M1 fails alone; the
worktree is clean after each. **`fr-837-overwrite-retry` goes into build 28 at ee66614** (pushed as
`held/fr-837-overwrite-retry`), **with FR-868 listed and not mended.**

## The join

`r28-join` (worktree `kg-join`) from `r27-join` 4a42077, nine merges, head 183c299 (56 files, 6,676 lines added, 236
removed), pushed as `held/r28-join`. One collision, in `packages/library/src/fr834-destroy-ends-jobs.test.ts`
(`fr-825-transcript-memory` and `fr-837-overwrite-retry` each added a group of tests at the same place): both kept;
the file passes 39 of 39 on the join; the library's typecheck exits 0.
