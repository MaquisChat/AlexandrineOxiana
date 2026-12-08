# Round 28, branch `fr-831-856-bulk` (FR-831 the lock half, FR-856, R928 Q1, Q4 points 2-4): the adversarial review

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-1b`, head 2f5f272 on base 4a42077. Reviewed 8 December 2026.
Logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28full/`, all
named `FR831-856-rev-*`. The probe's source is kept there as `FR831-856-rev-probe1-source.txt`. The probe file itself was
removed, every mutation was undone, `git status --short` is empty, and HEAD is still 2f5f272. Nothing was committed.

**Verdict: READY WITH FIXES**

FR-831 and FR-856 are built as the design says, in the order of its section C, and every mutation in section F that
targets them is caught, apart from one test gap (F15). Q1 and the three Q4 points are each in their own commit, in the
ruled order, and each probe fails by an assertion before its mend. One finding reaches a thing that must never happen:
the point 4 mend holds a name for the life of the process (attack (g)). The builder reported this as "uncertain", and I
proved it with a probe. Under the ruling it cannot be mended inside this branch without a step after `cleanup`, so the
coordinator has to decide (question 1). The other findings are test gaps.

---

## Findings

### F-1 (Critical): Q4 point 4's mend leaves the real run's work-folder name held for the life of the process

- **What is wrong.** The lock listener now stays registered through `Run.cleanup`'s asynchronous
  `fsp.rm(this.workDir)` (`run.ts:1066`, called at `:1165` and `:1363`). A lock during that removal runs `cleanupAtLock`.
  That puts the name into `heldTemp`, removes the folder and writes the empty file. The removal already under way then
  removes the empty file as well. After that, `cleanup` has returned through its non-held branch, and nothing ever
  releases the name. The name `batch-<id>` stays in `heldTemp` with nothing at its path until the process ends, or until
  a resume of the same batch ends. Attack (g).
- **What causes it.** The mend causes it. With the point 4 listener move undone (mutation O3), the same probe passes:
  the name is not held. Before the mend this window was attack (a): plain copies could lie on disk after the lock had
  answered. The mend fixes (a) and opens (g).
- **Evidence.** Probe `zz-probe-FR831-856-1.test.ts` PR1: a finished run in an encrypted project, the adapter's
  `copy.bin` at the work folder's root, `fsp.rm` of the work folder held, then `lockProject`, then the removal let go.
  `placeOf(name)` is "none", and `isStaleWorkDir(name)` is false where true was expected (log
  `FR831-856-rev-probe1.log`, line 285 of the probe). Under O3 PR1 passes (`FR831-856-rev-O3-probe.log`). The builder saw
  the same in `FR831-856-19-p4held.log`.
- **Harm.** Nothing lies at the path, so nothing plain is exposed. What is lost is the sweeps: they skip the name until
  the process ends. A later run cannot take the same name, since batch ids are fresh, except on a resume, and a resume's
  own `cleanup` releases it.
- **What a fix would have to do.** After `cleanup()` returns, and in the same `finally` (as the dry scan's C.1.6d does),
  release a place the lock took during that removal: if `this.cutAtLock` is set, `heldTemp` has the name and no unpacking
  into it is in flight, call `releasePlace`. Ruling R928 Part 4 says a point 4 mend that needs more than keeping the
  listener is not built, so this needs the coordinator's word. It is a change of product code, with probe PR1 as its
  test.

### F-2 (Important, tests only): the placeholder rule of FR-856 has no test; design F's "R1 first with q2 sharing q1's DOI" was not built

- **What is wrong.** Design section F says to put the placeholder back in the catch, and that R1 "first", with q2
  sharing q1's DOI, must catch this ("q2 must still be stored"). The builder's R1 gives each queued item its own DOI.
  Mutation F15 (`dedupe.addPending(q.placeholder, …)` before `itemError` in the new catch) passes all 71 tests of
  `fr837-bulk-copies.test.ts` (`FR831-856-rev-F15.log`) and all 134 tests of `bulk.test.ts` (`FR831-856-rev-F15b.log`).
- **Why it matters.** With the placeholder put back, a later item of the same group that has the same DOI can be judged
  a duplicate of an item that was never stored. That item would be lost from the run (attack (c)). The product code at
  HEAD does not put the placeholder back (`run.ts:2194-2201`). The gap is in the tests only.
- **Fix.** Add the design's variant of R1 "first": q2 carries q1's DOI. Assert that q2 is stored once, has its own
  `created`/`needs-review` line, and is not a `duplicate`. Tests only.

### F-3 (Important, tests only): the R928 Q1 mapping in `stopCondition` is tested only through `itemError`

- **What is wrong.** Mutation F17 moves the `KeyWipedError` mapping from `stopCondition` into `itemError` alone. It
  passes `fr837-bulk-copies.test.ts` (`FR831-856-rev-F17.log`) and `readers-locked.test.ts`
  (`FR831-856-rev-F17b.log`). R2K throws through the recheck's catch, so `itemError` covers it either way. Design F
  foresaw this ("then the reviewer should check the run's catch too").
- **Proof that the mapping matters outside `itemError`.** Probe PR3 makes the GROUP store throw `KeyWipedError` in an
  encrypted project. At HEAD the batch ends `failed` with the lock's note. Under F17 the group catch does not rethrow
  (the error is not a `ProjectLockedError`), the items are stored one by one, and PR3 fails
  (`FR831-856-rev-F17-probe.log`). That would be a lock turned into an item-by-item retry, and with a real wiped key into
  items' failed lines (attack (d)).
- **Fix.** Add the group-store twin of R2K (`hooks.groupThrows = () => new KeyWipedError(...)`, in an encrypted project):
  the batch ends `failed` with the lock's note, the group has no line, and there is no "group store failed" debug line.
  Tests only.

### F-4 (Important, tests only): Q4 point 4's listener on the SUSPENDED end has no test

- **What is wrong.** The mend moves `removeEventListener` after `cleanup()` at two places: the suspended end
  (`run.ts:1165-1166`) and the usual end (`:1363-1364`). P4 covers only the usual end. Mutation O4 puts the removal back
  before `cleanup()` on the suspended end only. It passes `fr831-dry-lock.test.ts` (`FR831-856-rev-O4.log`) and
  `fr825-bulk-lock.test.ts` (`FR831-856-rev-O4b.log`).
- **Proof.** Probe PR2 suspends a run whose adapter left `copy.bin`, holds the suspended end's removal, and locks. At
  HEAD nothing plain remains once `lockProject` has returned (PR2 passes). Under O4, PR2 fails with the copy still listed
  (`FR831-856-rev-O4-probe.log`).
- **Fix.** Add P4's twin for the suspended end (PR2 as written in `FR831-856-rev-probe1-source.txt`). Tests only.

### F-5 (Minor): smaller deviations from design E, each harmless

- **R8 not built (STOP).** I checked the engine and the STOP is justified. `namedTags` for an item's own tags runs at
  import time (`run.ts:2062`, in `create`, before the item is queued). The `projectTags` cache then holds the tag, so
  `mergeInner`'s `namedTags` (`:2517`) creates nothing and calls no checkpoint. Attack A19's nested checkpoint cannot
  happen for a queued item. Nothing is left to test.
- **R2 leaves out `BatchSuspendedError`.** It is the same `isClosingCut` branch as `LibraryClosedError` and
  `LookupCancelledError`, which R2 covers. Harmless. (A test could reach it through `h.suspend()` during a copy inside
  the merge's change, with no export needed.)
- **D3 holds `readFile` on `governance.yaml`, not `getGovernance`.** This is correct: `dryRunPolicy` reads through
  `projectPolicyOrDefault` (`repo.ts:1284-1288`), and mutation F4 shows D3 catches its line.
- **R6 checks `batchDirs()`, not "nothing under .tmp".** This is narrower than the design's assertion. R2L checks that a
  remaining work folder is an empty file.
- **R2L's "gone or held" loop passes when no `batch-*` entry exists.** It is meant that way ("gone").
- **R3 does not check the person's own files.** As the builder says, there are none outside the library in this set-up.

### F-6 (Minor): in `Run.ensureWorkDir`, a failed `mkdir` under the lock's empty file keeps its own error

The design's C.1.4b turns a failed `mkdir` into the lock's reason when `cutAtLock` is set. The dry scan has this. The
real run's `ensureWorkDir` (`run.ts:1017-1018`) does not: a lock that lands during its `rm`/`mkdir` and leaves the empty
file makes `mkdir` fail with EEXIST/ENOTDIR. Ruling R928 Q4 point 3 asked only for C.1.4c's re-check, so this is not a
deviation. I did not probe it; it is listed under question 3. In the dry scan the same mapping is redundant: mutation
O5 survives because the dry scan's own catch answers `locked()` whenever the stop has aborted. O5 is an equivalent
mutant there.

---

## Mutation table

Each mutation was made alone in `packages/library/src/import/bulk/run.ts`, its test file was run, and the file was
restored with `git checkout`. Logs are `FR831-856-rev-<id>.log`.

| Id | Mutation | Test file | Caught | By |
|---|---|---|---|---|
| F1 | drop `lockStop.addEventListener(atLock)` | fr831-dry-lock | yes | D1, D2, D6, D7, D8 |
| F2 | `rmSync` instead of `holdPlace` in `atLock` | fr831-dry-lock | yes | D1, D2, D6, D7 |
| F3 | release unconditionally in `finally` | fr831-dry-lock | yes | D2 |
| F4 | drop the `try`-top lock check | fr831-dry-lock | yes | D3 |
| F5 | drop the `workDir` guard | fr831-dry-lock | yes | D3b |
| F6 | drop the post-`mkdir` re-check | fr831-dry-lock | yes | D8 |
| F7 | `removeEventListener` before the removal | fr831-dry-lock | yes | D7 |
| F8 | drop the after-`finally` lock check | fr831-dry-lock | yes | D7 |
| F9 | drop `removeEventListener` | fr831-dry-lock | yes | D5, D6 |
| F10 | keep the name active in `atLock` | fr831-dry-lock | yes | D1 |
| F11 | `cutAtLock` module-level | fr831-dry-lock | yes | D6 |
| F12 | remove the new catch | fr837-bulk-copies | yes | R1 x3, R3, R4, R5, R7 |
| F13 | bare `queue(failed)` in the catch | fr837-bulk-copies | yes | R1 x3, R2 x9, R2K, R2L, R4, R5 (R6 survives, as the builder said) |
| F14 | count `denies` in the catch as well | fr837-bulk-copies | yes | R1 x3, R4 |
| F15 | placeholder put back in the catch | fr837-bulk-copies; bulk.test.ts | **NO** | none (F-2) |
| F16 | failed item pushed into `still` | fr837-bulk-copies | yes | R1 x3, R4 |
| F17 | `KeyWipedError` mapped in `itemError` only | fr837-bulk-copies; readers-locked | **NO** (as the design foresaw) | none; probe PR3 catches it (F-3) |
| O1 | drop `ensureWorkDir`'s re-check (Q4 point 3) | fr831-dry-lock | yes | P3 |
| O2 | `cleanup` re-holds whatever lies at the path (Q4 point 2 undone) | fr831-dry-lock | yes | P2 |
| O3 | listener removal back in `run`'s main `finally` (Q4 point 4 undone) | fr831-dry-lock | yes | P4 |
| O4 | listener removed before `cleanup()` on the suspended end only | fr831-dry-lock; fr825-bulk-lock | **NO** | none; probe PR2 catches it (F-4) |
| O5 | dry `workDir`: a failed `mkdir` rethrown as is | fr831-dry-lock | no (equivalent: the dry scan's catch maps every error after a lock) | none |
| O6 | dry `finally`: remove the folder even when cut by the lock | fr831-dry-lock | yes | D2 |
| O7 | a failed recheck line not put into `latest` | fr837-bulk-copies | yes | R1 x3 |
| O8 | `ensureWorkDir` re-check holds but does not throw | fr831-dry-lock | yes | P3 |
| O9 | `ensureWorkDir` re-check throws but does not hold | fr831-dry-lock | yes | P3 |
| O10 | dry post-`mkdir` re-check throws but does not hold | fr831-dry-lock | yes | D8 |
| O11 | listener removed before `cleanup()` on the usual end only | fr831-dry-lock | yes | P4 |
| O12 | dry catch: drop `if (lockStop.aborted) throw locked()` | fr831-dry-lock | yes | D2 |

Probe-backed reruns: O3 against the probe (PR2 fails; PR1 passes, which shows F-1 comes from the mend), O4 against the
probe (PR2 fails), and F17 against the probe (PR3 fails).

## Test runs at HEAD (step 5)

- `fr831-dry-lock.test.ts`: 12 passed, 3.96 s. Slowest test: D1, 544 ms (`FR831-856-rev-base-831.log`).
- `fr837-bulk-copies.test.ts`: 71 passed, 20.42 s. Slowest test: Z1 ("an item stored in a group, then an item stored on
  its own…"), 697 ms (`FR831-856-rev-base-837.log`).
- Typecheck `pnpm --filter @ao/library typecheck`: exit 0 (`FR831-856-rev-typecheck.log`).
- `readers-locked.test.ts` (4 tests), `fr825-bulk-lock.test.ts` (6) and `bulk.test.ts` (134) passed under the
  mutations they were run with.
- No test timed out, and nothing was run again.

## Tests themselves (step 4)

- The D tests call `lockProject` without awaiting it and check the place at once. This is deterministic, because the
  encrypted lock aborts its stop synchronously inside the call.
- D2 and P2 hold the unpacking through the `freeSpace` seam. D7 and P4 hold it through a `beforeRm` seam. No test uses a
  timer.
- P2 disarms its `afterRmSync` seam once the run has ended, and it cannot pass for the wrong reason: at HEAD nothing calls
  `rmSync` on the held name, and its assertions are about the place and the plain files.
- R2L polls with `until`. That is the only test here that depends on timing, and it uses a polling bound, not a sleep.
- D6 picks names by difference from those already seen, so it does not depend on the order of `readdir`.
- `afterEach` in the new file clears every seam and opens every gate. I saw no leftover handle or file, and every run
  exited by itself.
- The R2 names say "no item of the group gets a line", and the test checks only keys starting with `synthetic:`, which
  are exactly q1-q3 (a4's key is an archive key).

---

## Questions for the coordinator

1. **F-1: the held name after a lock during `Run.cleanup`'s own removal.**
   - (a) Mend it now, in its own commit: after `cleanup()`, if `cutAtLock`, the name is held and no unpacking is in
     flight, call `releasePlace` (the dry scan's C.1.6d). The test is probe PR1. This goes beyond "keeping the listener",
     so it needs your word.
   - (b) Keep the point 4 commit as it is and list the held name as a new entry.
   - (c) Drop the point 4 commit (2f5f272) and list point 4 again, whole.

   Recommendation: (a). It is one condition, the same rule the dry scan already uses, and without it the mend trades (a)
   for (g).
2. **F-2, F-3, F-4: the three missing tests.**
   - (a) The builder adds them in this branch (R1 "first" with a shared DOI, the group-store twin of R2K, and P4's
     suspended twin), each seen to fail under its mutation (F15, F17, O4).
   - (b) List them.

   Recommendation: (a). They are tests only, and each guards a line that this branch added.
3. **F-6: `ensureWorkDir`'s failed `mkdir` under the lock's empty file keeps its EEXIST/ENOTDIR instead of the lock's
   reason, so the batch's note could be "stopped" and not the lock's.**
   - (a) Probe it first; if it shows a wrong note, map the error as C.1.4b does, in its own commit.
   - (b) List it.

   Recommendation: (b). It is outside Q4's three points, and I did not prove it.
4. **A suspicion I did not prove.** A cancel that leaves an unpacking in flight, followed by a lock during `cleanup`'s
   removal: the held empty file is deleted by that removal (as in F-1), so the late unpacking's `mkdir -p` can write
   plain entries of an encrypted project's import after the lock has answered. Before the mend the place was not held
   at all.
   - (a) The builder probes it together with question 1 (a) and mends it only if the probe shows it.
   - (b) List it with FR-825.

   Recommendation: (a). The mend of question 1 (a) does not cover it, but the probe is cheap.
