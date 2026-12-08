# Round 28, branch `fr-831-856-bulk`: the second look at the fix round (rulings Part 4, key FR831-856)

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-1b`, branch `fr-831-856-bulk`. Checked at the start: HEAD
bc842e2, `git status --short` empty. Written 8 December 2026. Logs, the probe's source
(`FR831-856-look-probe-source.txt`), the mutation definitions (`FR831-856-look-muts.json`) and the mutation script
(`FR831-856-look-mut.py`) are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28full/`,
all named `FR831-856-look-*`. The probe file `zz-probe-FR831-856-look.test.ts` was removed by its exact name, every
mutation was undone with `git checkout -- packages/library/src/import/bulk/run.ts`, `git status --short` is empty at the
end and HEAD is still bc842e2. Nothing was committed or pushed.

**Verdict: READY WITH FIXES**

No product fault remains. Both product commits hold under every interleaving I could build, and they stay inside the
bound. One guard that the fix round added has no test (S-1, tests only).

---

## 1. The ruled points

| Point | Ruled | Status | Evidence |
|---|---|---|---|
| F-1 | (a) product, commit A: one private helper on `Run`, called at both ends directly after the listener's removal | done | 3725833. The helper `releaseAfterCleanup()` is called at the suspended end (`run.ts:1372`) and the usual end (`:1389`), each directly after `removeEventListener`. With `run.ts` put back to 2f5f272, P4b fails (`FR831-856-look-AB-undone.log`). Mutations L5, L8 and L9 are caught (table below). |
| Q4 | probe first, then commit B only if the probe shows it | done | Q4a and Q4b are kept as tests. Both fail with `run.ts` at 2f5f272 ("expected 'none' to be 'held'"), so the probe did show the fault. Commit 432ecab adds the in-flight arm to the helper and the same arm, written inline, at the dry scan's end. |
| Bound for F-1 and Q4 | only the helper, its two calls, the dry scan's arm; `cleanup()`, `cleanupAtLock`, `ensureWorkDir`, `tmp-registry.ts` unchanged; H2/H3/H4 tests and `fr825-bulk-lock.test.ts` unchanged and green | held | `git diff 2f5f272..HEAD -- run.ts` has three hunks: the helper, the two calls and the dry scan's arm. `tmp-registry.ts`, `scan.ts` and `fr825-bulk-lock.test.ts` have no diff. In `fr831-dry-lock.test.ts` the only lines removed are a doc comment and (in bc842e2) Q4b's own line. P2, P3 and P4 are unedited. All of them pass (`-base-831`, `-base-825`). |
| F-2 | test: R1 'first' in which q2 carries q1's DOI; fails under F15 | done differently (justified) | R1s. See section 2.4. F15 is caught by R1s (`FR831-856-look-F15.log`). |
| F-3 | test: the group-store twin of R2K; fails under F17 | done | R2K-group. F17 is caught by it ("expected 'finished' to be 'failed'", `FR831-856-look-F17.log`). |
| F-4 | test: P4's suspended twin (PR2), with PR1's last assertions after commit A; fails under O4 | done | P4c. O4 is caught by it (`FR831-856-look-O4.log`). P4c ends with place `none` and the name not held. |
| F-5 | optional: widen R6; `BatchSuspendedError` only if it takes a few lines | done in part, as allowed | R6 now also asserts that `.tmp` is empty. `tmpDir()` is `<lib>/.tmp`, so the check is not vacuous. The `BatchSuspendedError` case was left, as the ruling allows. |
| F-6 / Q3 (b) | one kept probe test of today's behaviour; no product change | done | F6 pins EEXIST, `failed`, the "stopped" debug line and not the lock's. Its comment names the list entry. There is no product change for it. |
| Commit rules | each product change in its own commit with its test; tests-only commits touch no product file | held, with one blemish | Commit A contains P4b. Commit B contains Q4a and Q4b. 46a4fb4, 675ed56 and bc842e2 touch test files only. The blemish is that 432ecab alone does not typecheck (S-2). |

Every ruled point is done, or was left where the rulings allow it to be left.

---

## 2. Attacking the mends

### 2.1 Can the helper release a place that a late unpacking still needs, or remove a resumed run's folder?

- **Release.** The helper releases only when `!unpackingInFlight(name)`. The count is taken synchronously when an
  unpacking starts. `answered()` drops it before `removeLateUnpacking` runs (`scan.ts:327-352`). So if the count is 0,
  no unpacking into the name can still write. A release while one is in flight is not possible.
- **Resumed run.** It is not reachable at the helper's moment. `resumeBatch` (and `cancelSavedBatch`) refuse while
  `active` has the batch id (`run.ts:3109`, `:3235`). `active.delete` comes after the helper at both ends, and in
  `start()`'s catch. Probe PR7 locks a run while its last removal is held, unlocks, and asks for a resume. The resume is
  refused with kind `running`, and `activeTemp` does not have the name. The other places a name is made are distinct:
  `startBatch` uses fresh ids and the dry scan uses `batch-dry-<newId>`.

### 2.2 Gaps, and whether `lockProject`'s abort can run in them

`lockProject` (`repo/projects.ts:636-654`) aborts an encrypted project's stop synchronously inside the call, before any
await. So the listeners run within the call itself. The call can come from any task that runs between two of the run's
awaits.

- **Between the helper's check and the listener's removal.** There is no such gap. The helper runs after the removal,
  and both are synchronous statements with nothing between them. Mutation L12 swaps the two lines; it is an equivalent
  mutant.
- **During cleanup's own `fsp.rm`.** This is the F-1/Q4 case. P4b, P4c, Q4a and Q4b cover it, and so do my PR1 and PR2.
- **Between cleanup's removal and the helper.** This is the microtask gap after `fsp.rm` resolves and before `run()`
  continues. The listener is still on. Probe PR4 locks inside that gap through an `afterRm` seam, with nothing in
  flight. The name was held at the lock, and after the end the place is `none`, the name is not held and nothing is
  plain. Probe PR5 does the same with a cancelled unpacking still in flight. After the end the place is the empty file
  and the name is held. When the unpacking answers, the place is released, and no `mkdir` under the name succeeded
  after the lock. PR8 is the dry scan's twin of PR4: it gets the locked answer, place `none`, name not held.
- **Order of answers (PR10).** A lock during cleanup's removal, after which the late unpacking answers BEFORE that
  removal ends. `removeLateUnpacking` releases the place, and the helper then finds the name not held and does nothing.
  The end state is place `none`, nothing plain, no late `mkdir`.
- **After the listener is gone (pre-existing, by reading, not probed).** Take a run that was cancelled with an
  unpacking still in flight. If the lock lands after the run's end, the unpacking's late `mkdir -p` can make an empty
  `batch-<id>/zip-<n>` after the lock has answered, until it answers itself. The extraction checks its stop before
  every entry (`extract/zip.ts`, `signal?.throwIfAborted()`), and that stop has aborted. So nothing plain is written.
  This was already so before this round (design D.1, "Lock after `dryRun` returned"). I note it here; it is not a
  finding.

Every lock in these gaps either leaves the name released at the end or leaves it held over the empty file until the
last unpacking answers. None leaves a plain file after the lock has answered (PR2/P4c, PR4, PR5, PR8, PR10).

### 2.3 Commit B: what `holdPlace` can remove (the coordinator's point 1)

The arm runs only when all of the following hold: the lock cut this run, the name is held, an unpacking into the name
is in flight, and `lstatSync` of `<lib>/.tmp/<name>` is not a regular file.

**Real run (`batch-<id>`).** The things that can lie at the path at that moment:
1. **Nothing.** The lock landed during cleanup's `fsp.rm`, its `holdPlace` wrote the empty file, and the removal still
   under way took that file with it. This is the case commit B exists for (Q4a).
2. **A folder made by this batch's own late unpacking.** The extraction's `mkdir(destDir, {recursive})` of
   `batch-<id>/zip-<n>` can land in case 1's empty spell. It can also land in `holdPlace`'s own gap between `rmSync`
   and `writeFileSync` (design A6). The folder holds nothing plain, because the extraction meets its aborted stop
   before the first entry. If the run is a resume, the unpacking in flight may be the earlier run's. It is still this
   batch's own work, under the same name.
3. **A link.** It is there only if something outside the app put a symbolic link at that path. `lstatSync` sees a link,
   not a file, so `holdPlace` runs. `rmSync` with `recursive` removes the link itself and does not follow it. Probe PR6
   puts a link to an outside "person" folder at the path just before the helper runs. Afterwards the person's file is
   still there, and the path is the empty file. Note that `cleanupAtLock`'s own `holdPlace` already acts on whatever
   is at the path, so the arm adds no new exposure. A link at `.tmp` itself is FR-858 and is outside this branch.
4. **A resumed run's folder.** Not possible (2.1, PR7).

**Dry scan (`batch-dry-<id>`).** The name is fresh and never used again, and only this dry scan adds it to
`activeTemp`. So only cases 1, 2 (its own abandoned unpacking) and 3 can be at the path. There is no resume of a dry
scan.

**Release.** The place is released when the late unpacking answers, in every order I could build:
- before the helper (PR10): the helper finds the name not held;
- after the helper's hold (Q4a, Q4b, PR5, PR6): `removeLateUnpacking` releases it;
- between `answered()` and `removeLateUnpacking`'s check: the helper sees the count at 0 and releases;
  `removeLateUnpacking` then finds the name not held and does nothing. This one is by reading.

The dry scan's arm is the same logic, written inline: the same conditions, the same `isFile` test, the same `holdPlace`.

One small difference from the ruling's words: "no regular file" includes a link, a socket and a FIFO, not only
"nothing, or a folder", and `cleanup()`'s own check is `isDirectory()`. This is harmless (PR6). I note it but do not
raise it as a finding.

### 2.4 F-2: R1s against the design's set-up (the coordinator's point 2)

R1s still pins the point: the refused item's placeholder is not put back.
- Under F15 (the placeholder put back in the catch), q2 is merged into q1's never-stored placeholder. q2 then reads
  `failed` (NotFoundError), and R1s fails at "expected ['created','needs-review'] to include 'failed'".
- At HEAD, q2 is `created`/`needs-review`, stored once, with `duplicates: 0`.

The design's literal set-up really cannot catch F15, for two reasons, both checked in the code:
- `recheck` filters placeholders out (`run.ts:2193`), so a placeholder put back cannot touch an item in the same
  recheck loop.
- An item whose DOI matches a queued placeholder makes the import flush the group first and look again
  (`run.ts:1977-1981`). So q2 can never sit in q1's group. If the other writer's source carries DOI D, q2 meets that
  source (it is refused too, or merged) whether or not F15 is applied, so both runs give the same result.

The fixer's set-up gives q1 the DOI and an ISBN, the other writer only the ISBN, and q2 q1's DOI. That is the smallest
change that makes F15 visible. The added optional `isbn` on the test adapter's `Entry` changes no other test.

### 2.5 432ecab against bc842e2 (the coordinator's point 3)

- `run.ts` is identical at 432ecab and bc842e2. No product line differs.
- Between them, the only pre-existing test line that changes is Q4b's
  `folderAdapter(src).scan(own.signal, ctx)` → `...scan(own.signal, ctx)[Symbol.asyncIterator]()`. An async
  generator's `[Symbol.asyncIterator]()` returns the generator itself, so the test runs the same at run time. One doc
  comment on `fsHooks` also changed (46a4fb4).
- Everything else between the two commits is additions: P4c, F6 and the `beforeMkdir` seam in 46a4fb4; R1s,
  R2K-group, R6's extra line and `Entry.isbn` in 675ed56.
- Typecheck at HEAD: exit 0 (`FR831-856-look-typecheck.log`). I did not check out 432ecab; the worktree's HEAD was
  not to move.

---

## 3. Findings

### S-1 (Important, tests only): the dry scan's new guard "an empty file at the path is not held a second time" has no test

- **What is wrong.** Commit B's dry-scan arm holds the place again only when no regular file lies at the path. That
  test is exactly what keeps the dry scan from opening the gap that design C.1.6d and H point 2 forbid: removing the
  empty file and writing it again while an unpacking is in flight. Mutation L6 drops the test, so the dry arm always
  calls `holdPlace`. All 17 tests of `fr831-dry-lock.test.ts` still pass (`FR831-856-look-L6.log`). The real run's
  twin of the same guard is pinned: L4 is caught by P2.
- **Evidence.** Probe PR11 is D2 with P2's technique. After the lock, the `afterRmSync` seam is armed to land a late
  `mkdir -p` and a MARK entry in any second hold's gap, and it is disarmed once the dry scan has answered. PR11 passes
  at HEAD (no second removal; the place is still the empty file). Under L6 it fails: the seam fired, "expected true to
  be false" (`FR831-856-look-L6-probe.log`).
- **What a fix would have to do.** Add PR11, or an equivalent, to `fr831-dry-lock.test.ts`, seen to fail under L6.
  Its source is in `FR831-856-look-probe-source.txt`. Tests only.

### S-2 (Minor, no product code): 432ecab alone does not typecheck

Bisecting through 432ecab would stop on a type error in Q4b. Nothing differs at run time (2.5). If the coordinator wants
every commit to typecheck, the bc842e2 line could be folded into 432ecab, but that rewrites the branch's history. Leaving
it, with the fixer's note, is enough.

### S-3 (Minor, tests only): R1s and R2K-group arm their hooks after `startBatch` has resolved

`refuseMerges(p)` and `hooks.groupThrows = …` are set after the handle is returned. This is R2's existing pattern, and
it relies on the run not reaching the merge or the group store before the next statement. Neither test can pass for the
wrong reason, because both fail loudly if the order slips:
- R2K-group asserts `thrown > 0`;
- R1s asserts one deny event and `merged: 0`.
There are no fixed waits, timers or sleeps in any new test. The only polling in the files is R2L's (`until`), which
was already there.

### S-4 (Minor): small notes

- Q4b lives in the "FR-825's real run" describe, although it is about the dry scan (the fixer says so).
- Neither arm's `lstatSync`-throws branch has a test. Changing the default to "hold" is equivalent in practice: no seam
  reaches it, and `cleanup` behaves the same.
- O5 is still an equivalent mutant, as the first review found. The rulings did not speak to it.
- The suspended end's in-flight arm has no test of its own (there is no Q4a twin for a suspend). The helper is shared,
  and a suspend does not leave an unpacking in flight (the loop breaks between items). Nothing to build.

---

## 4. Mutations

Each mutation was applied alone to `packages/library/src/import/bulk/run.ts`, one test file was run, and the file was
restored with `git checkout --`. Logs: `FR831-856-look-<id>.log`.

### The first review's mutations NOT caught

| Id | Mutation | File run | Caught now | By |
|---|---|---|---|---|
| F15 | placeholder put back in the recheck's catch | fr837-bulk-copies | yes | R1s |
| F17 | `KeyWipedError` mapped in `itemError` only | fr837-bulk-copies | yes | R2K-group (R2K still passes, as foreseen) |
| O4 | listener removed before `cleanup()` on the suspended end only | fr831-dry-lock | yes | P4c |
| O5 | dry `workDir`: a failed `mkdir` rethrown as is | fr831-dry-lock | no | equivalent (the dry scan's catch maps every error after a lock); the first review called it equivalent, and the rulings are silent on it |

### My own, on the lines the fix round added

| Id | Mutation | File run | Caught | By |
|---|---|---|---|---|
| L1 | helper: drop the `cutAtLock` guard | fr831-dry-lock | no | equivalent by reading: a run that was not cut finds its name held only through an earlier run's unpacking, and its `cleanup` has already left an empty file or released the place |
| L2 | helper: drop the `heldTemp.has` guard | fr831-dry-lock | no | equivalent by reading: cut, not held and in flight cannot happen together (an unpacking cannot start after the lock); not held and not in flight releases nothing |
| L3 | helper: hold again only over a folder (`isDirectory`) | fr831-dry-lock | yes | Q4a |
| L4 | helper: always `holdPlace` in the in-flight arm | fr831-dry-lock | yes | P2 |
| L5 | helper: drop `releasePlace` in the not-in-flight arm | fr831-dry-lock | yes | P4b, P4c (and probes PR1, PR2, PR4, PR7) |
| L6 | dry scan's arm: always `holdPlace` | fr831-dry-lock | **no** | none; probe PR11 catches it (S-1) |
| L7 | dry scan's arm: `releasePlace` instead of `holdPlace` when in flight | fr831-dry-lock | yes | Q4b |
| L8 | usual end: helper called before `cleanup()` | fr831-dry-lock | yes | P4b, Q4a |
| L9 | suspended end: helper call dropped | fr831-dry-lock | yes | P4c |
| L10 | dry scan's arm: drop `releasePlace` when not in flight | fr831-dry-lock | yes | D1, D7 (and later tests through the leaked name) |
| L11 | helper: `isFile() !== false` (nothing counts as a file) | fr831-dry-lock | yes | Q4a |
| L12 | usual end: helper before `removeEventListener` | fr831-dry-lock | no | equivalent: two synchronous statements, no lock can run between them |

Also run: `run.ts` put back whole to 2f5f272. P4b, P4c, Q4a and Q4b fail (`FR831-856-look-AB-undone.log`).

---

## 5. Test runs at HEAD (one file at a time, foreground, `nice -n 10`)

| File | Result | Slowest test | Log |
|---|---|---|---|
| `fr831-dry-lock.test.ts` | 17 passed, 4.36 s | D1, 637 ms | `FR831-856-look-base-831.log` |
| `fr837-bulk-copies.test.ts` | 73 passed, 16.42 s | Z1, 634 ms | `FR831-856-look-base-837.log` |
| `fr825-bulk-lock.test.ts` | 6 passed, 3.71 s | "5." (the only one over the reporter's threshold) | `FR831-856-look-base-825.log` |
| `bulk.test.ts` | 134 passed, 52.41 s | "dryRun > counts the folder (ZIP included) and writes nothing to the library", 4458 ms | `FR831-856-look-base-bulk.log` |
| probes `zz-probe-FR831-856-look.test.ts` (PR1, PR2, PR4-PR8, PR10, PR11) | 9 passed | (whole file 730 ms) | `FR831-856-look-probe-2.log` |
| typecheck `pnpm --filter @ao/library typecheck` | exit 0 | | `FR831-856-look-typecheck.log` |

No test timed out, and nothing was run a second time. `src/repo/lock-mid-read.test.ts` was not run.

## 6. The new tests (step 4)

- **P4b and P4c** assert what their names say: nothing at the path and the name not held after the end. P4c also
  asserts that nothing is plain at once after `lockProject` is called. Both are gated (`beforeRm`), with no timers.
- **Q4a and Q4b** assert the empty file and the held name after the end. Then, once the unpacking answers, they assert
  the release seam, no `mkdir` under the name after the lock, and place `none`. Both are gated through `freeSpace`,
  `beforeRm` and the release seam, with no timers.
- **F6** pins today's EEXIST behaviour on purpose, with its list entry named in the comment. The lock is triggered
  synchronously from `beforeMkdir`.
- **R1s** (2.4) and **R2K-group** (S-3) are as described above.
- **R6** gets a stricter end state, and its path is right.
- None depends on a fixed wait. None can pass for the wrong reason: each failed under its mutation, and each guard
  of the fix round fails under its own mutation, except S-1's.

---

## 7. Questions for the coordinator

1. **S-1: the dry scan's "not held a second time" guard has no test.**
   - (a) Add PR11 (D2 with P2's `afterRmSync` seam armed after the lock) to `fr831-dry-lock.test.ts` in a tests-only
     commit on this branch, seen to fail under L6.
   - (b) List it as a test gap with FR-831.

   Recommendation: (a). It is one test, the seams already exist, and it guards a line this round added.
2. **S-2: 432ecab does not typecheck on its own.**
   - (a) Leave the history as it is, with the fixer's note.
   - (b) Fold bc842e2's line into 432ecab (a history rewrite of the working branch).

   Recommendation: (a). Nothing differs at run time.
3. **The pre-existing window in 2.2.** A run ends after a cancel with an unpacking still in flight, and the lock lands
   afterwards. The late `mkdir -p` makes an empty folder after the lock has answered, holding nothing plain, until it
   answers.
   - (a) Note it on FR-825 or FR-831.
   - (b) Nothing; it is the design's accepted "lock after the run returned".

   Recommendation: (b), since it holds nothing plain.
