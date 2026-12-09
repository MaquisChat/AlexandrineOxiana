# Review: round 29, stage S4 — a lock's working copies are zeroed, not only deleted (FR-828 Part 0, Ruling R882)

**Verdict: READY WITH FIXES.** No Critical finding. One Important finding (a ruled guard with no test: the close's
drain is scoped to its own library, but nothing fails when that scope is removed). The rest are Minor (tests that bite
only by a time-out or by chance, one timing bound that failed once under load, comments and listed limits). Every
probe I made of the safety rule (zeros go only into files no name reaches) held: the write-time link-count check is the
last line of defence and it is tested by assertion.

Adversarial reviewer, fresh, read only. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-22`, branch
`r29-s4-held-copies`, head 317bf09 (checked at the start and at the end; `status --short` empty both times). Logs:
`/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/S4-rev-*.log` (below
written as `S4-rev-…`). This machine runs as root (see section 9).

## 1. The twelve rulings

| # | Ruling | Built | Where |
|---|---|---|---|
| 1 | ONE timer at `cut.at + bound`; no `writerEnded`, no `lockOwn`; `add` returns nothing | as ruled (the timer is not `unref`ed: see F6) | `lock-overwrites.ts:154`; `holdRemoveAndOwn` returns `void` (:100) |
| 2 | ONE call that holds, removes, registers, never throws; removal always runs | as ruled | `lock-overwrites.ts:100-135`; `worker-client.ts:804` |
| 3 | largest first under the cap; W12's extra assertion | as ruled (W12 does not pin it by itself: F8; the unit F2 does) | `shred.ts:207-209` |
| 4 | caps 64 / 512, exported | as ruled | `lock-overwrites.ts:21-23` (probe P7 with the real caps) |
| 5 | destruction's wait keyed by project id alone | as ruled | `lock-overwrites.ts:208-213` |
| 6 | not held / not zeroed: counted, closed, one line of numbers only | as ruled; the line goes to the service's standard error, which `service.rs:254-259` writes to the app's log (read, not run) | `lock-overwrites.ts:73-82` |
| 7 | wait in `retention.ts` after `endJobsOn`, before the change; internal error; not a stale plan; no new sentence | as ruled | `retention.ts:458`; retry loop `:508` passes only `DestroyPlanStaleError` |
| 8 | close drain: starts that library's entries, waits ≤ bound, rest in background; true comment (F9) | as ruled, with two gaps: the library scope has no test (F1); the comment says the close "awaited their exits", which is true only within the bound (F5) | `lock-overwrites.ts:183-196`; `worker-client.ts:398-404` |
| 9 | the judge's F6 test fixes (W2, W3, W1b, W13, W14) | as ruled | test file lines 591-630, 566-575, 729-779 |
| 10 | not built: bulk import, `destroy-jobs.ts`, route wait; nothing awaited by `lockProject` / `processesEnded` / `settledFor` | as ruled (diff touches 7 files only) | `git diff --stat f71f98b..317bf09` |
| 11 | Windows opens nothing | as ruled | `shred.ts:176` |
| 12 | W5b in a new service file; `fr825-service-lock.test.ts` untouched | as ruled | `apps/library-service/src/fr828-service-lock-overwrite.test.ts` |

## 2. Findings

**S4-F1 — Important — tests.** The ruled scope of the close's drain ("every entry of THAT library") has no test.
Mutation R12 (the drain takes every library's entries: `const mine = [...entries];`) passes all 27 tests
(`S4-rev-mut-R12-drain-every-library-lib.log`, "27 passed"). With that fault, closing library A starts library B's
zeroings up to 2 s early (while B's job processes may still run) and makes A's close wait for B's fills. Fix (tests):
one unit test with two roots (two `watchClose` drains, or `root` differing in `meta`): A's drain starts only A's entry
(B's `beforeFill` not called before its own bound) and A's drain does not wait for B's held fill.

**S4-F2 — Minor — tests.** The drain's bound is guarded only by a time-out. Mutation R21 (the drain awaits its
entries without a bound) fails the unit "the close's drain …" test and W9 only by "Test timed out in 30000ms", twice
(`S4-rev-mut-R21-drain-unbounded-lib-2.log`; the first run gave the same result, its log was overwritten by the
second). Fix (tests): wrap `await drains[0]!()` and `await kit.lib.close()` in `within(…, bound + 1 000)` and assert
the answer is not `"late"`.

**S4-F3 — Minor — tests.** Nothing would catch a descriptor closed twice. Mutation R09 (a second `closeFd` in the
fill's `finally`) passes every test (`S4-rev-mut-R09-closed-twice-lib.log`). Mutation R10 (the timer not cleared when
the drain starts the entry) also passes (`S4-rev-mut-R10-timer-not-cleared-lib.log`); that one is harmless because
`start` returns at once when `started` is set, and removing that guard (R11) is caught by assertion. I read every path
in the product code: a held descriptor is closed exactly once (by its own fill, or by `giveUp` before it is
registered; `entries.add` is the last step of `own`, `start` runs once). No use after close exists today. A test that
would catch a double close: in `beforeFill` of the second file, open a fresh file and check after the fill that its
descriptor still reads that file.

**S4-F4 — Minor — tests.** W5's `expect(lockMs).toBeLessThan(100)` (test file line 675) failed once with
`expected 246 to be less than 100` in a run whose mutation (B-M17a: the fill does not close) does not touch the lock's
synchronous path (`S4-rev-mut-B-M17a-lib.log`, the failure points at `fr828-lock-overwrite.test.ts:675:22`). The
builder measured 5 ms; my clean runs passed (`S4-rev-1.log`, `S4-rev-14.log`). The bound can fail on a loaded machine.
Fix (tests): raise it (M8 is already caught by the speed-independent ratio on line 678) or take the smallest of a few
measured locks.

**S4-F5 — Minor — product (comment) and untested case.** (a) The drain's comment says the worker client's close "has
killed the job processes and awaited their exits"; `close()` awaits the exits only until the bound
(`allUntil(…, Date.now() + LOCK_CANCEL_BOUND_MS)`, `worker-client.ts` `close`), so a process that has not exited by
then is not awaited. Wording: "… and waited at most the bound for their exits". (b) A lock that arrives while the
library's close is already running registers its drain after `close` has mapped `ctl.drains`
(`library.ts:494-499`, `:568-569`): that drain never runs (it does not throw and does not leak beyond the library's own
lifetime). The entry still starts at its timer; if the process ends within those 2 s the copy is left un-zeroed where
the ruled drain would have started it at once. Not tested. Narrow (a lock during a close); I would list it with P0-5.

**S4-F6 — Minor — product (design deviation).** The timer is not `unref`ed (design C.2 said `unref()`). Effect: a
process that would otherwise end stays alive until the bound plus the fill (seconds for a large copy); nothing holds it
for ever except a write that hangs on a dead disk (H6). This is arguably better for the zeroing; it should be said in
the code comment or the timer `unref`ed. Question Q3.

**S4-F7 — Minor — product.** The walk has no bound on the number of entries: every file is `lstat`ed (to sort by size)
even far beyond the cap. Probe P9 (`S4-rev-13.log`): the lock's synchronous part for 1 000 small files 13 ms (removal
alone) against 15 ms (hold and removal); for 20 000 files 197 ms against 323 ms (+126 ms). So the synchronous part grew
by the walk as well as by the opens. A job folder with tens of thousands of files is rare. Fix, if wanted: stop
collecting after a fixed number of entries and count the rest as plain. Question Q4.

**S4-F8 — Minor — tests.** W12's name says the decrypted copy is among the zeroed ones, but W12 passes with the walk in
directory order (builder's X2, re-run: `S4-rev-mut-B-X2-lib.log`, only W13 fails, by `expected +0 to be 1`). "Largest
first" is pinned by the shred unit F2 (`S4-rev-mut-B-X2-shred.log`) and by W13's order. Fix: in W12, write the copy
after the 20 small files, or assert the order through `beforeFill`.

**S4-F9 — Minor — tests.** The registry has no reset, so one leaked entry fails EVERY later test at its `afterEach`
check (seen under B-M6, R20, R22: 25 to 26 failures each, e.g. `S4-rev-mut-B-M6-lib.log`). Loud, but it hides which
test leaked. In the service file, an `afterEach` that throws skips `rm(tmp)`. Fix: name the leaking test in the message
and drain the registry after the throw (a test-only reset), and put `rm` in a `finally`.

**S4-F10 — Minor — product (listed limit, observation).** The guarded open checks the file against an `lstat` it makes
itself, not against the identity the walk saw. A folder inside the work folder swapped for a link to an outside folder
between the walk and the open (probe P1, through the `failFor` seam as a hook) makes the hold open a person's file
OUTSIDE the work folder (`heldCount` 2). It is never written (its link count is 1 at the write: bytes unchanged, read
back by name and through a descriptor); it is counted as a failed overwrite, takes a place under the cap and is held
open for 2 s. This is the class `shred.ts:15-21` already names (a folder in the middle of the path swapped by a program
of the same user); the write-time link-count rule makes it harmless. No fix needed; the comment of
`holdTreeForOverwriteSync` could add "a folder swapped mid-path can make it hold an outside file, which is then never
written". Also: the walk descends into a mount point inside the work folder (no `st.dev` check); the removal deletes
those files anyway, so only files the removal unlinked are zeroed.

**S4-F11 — Minor — product (listed limit, observation).** A file with two names BOTH inside the work folder (a job's
own hard link) is refused at the open (link count 2) and only deleted, although after the removal no name reaches it.
It is counted and logged (P0-4 covers it). Not likely for today's job types.

**S4-F12 — Minor — product (listed limit, observation).** The zeroing writes the file's whole logical size. For a
sparse nameless file (or on a copy-on-write disk with snapshots) this allocates new blocks: a sparse 5 GiB working file
would write 5 GiB and could fill the disk until ENOSPC for the fill's duration, which can make other writes of the
library fail in that window. Reasoned, not measured (the disk had 6.6 GB free; I zeroed a real 1 GiB file only, P11).
Design B20 names ENOSPC as "counted failed"; the effect on the library's other writes is not named. Question Q5.

## 3. Point 1 — zeros go only into files no name reaches (what I tried)

What guards the write: at the open (`openForOverwriteSync`, FR-833, `shred.ts` 118-145): `lstat`, regular file,
`open(O_RDWR|O_NOFOLLOW|O_NONBLOCK)`, `fstat` regular, same device and inode as that `lstat`, link count exactly 1. At the
write (`overwriteDetached`, `shred.ts:236-249`): `fstat`, link count must be 0, else nothing is written. There is no
identity check at the write, and none is needed: a descriptor cannot change the file it refers to. Linux refuses to
give a file with link count 0 a new name (`linkat` returns ENOENT except for `O_TMPFILE`), so the count read before the
first chunk cannot rise during the fill; macOS has no way to link an open descriptor at all.

Probes (`zz-S4-rev-probes.test.ts`, run once as `S4-rev-13.log`, removed by exact name right after; a copy kept as
`S4-rev-probes.test.ts.txt`; every folder under a `mkdtemp` named `S4-rev-probe-…` in the scratch folder, removed by the
test):
- P1 folder swapped for a link to an outside folder between walk and open: the outside file is held but never written
  (F10). Its bytes unchanged; the moved-away job file keeps its name and bytes.
- P2 a file renamed OUT of the folder after the hold (as a still-running job could): link count 1 at the bound, not
  written, its bytes intact; counted `0 deleted, 1 failed`; the other file zeroed.
- P3 a FIFO, a socket, a character device (made with `mknod`, as root), a dangling link, a link to itself, a directory
  named `copy.m4a`, a 0-byte file: the call took 1 ms, nothing hung, only the 2 regular files held (the 0-byte one and
  the one inside `copy.m4a/`), every name gone, no line (nothing refused).
- P13 a hard link to a library file placed in the work folder: not held (`1 deleted` counted), the library file keeps
  its bytes. W2 covers the same with an assertion.
- Symbolic link out of the folder (to a file, to a folder): W3 and unit B2 (walk uses `lstat`; mutation B-M4 to `stat`
  is caught, `S4-rev-mut-B-M4-lib.log`).
- P4 a file that GROWS after the hold: the length is taken at the bound (the `fstat` at the start of the fill): 3 MiB
  written after the removal but before the bound were zeroed; bytes written after the zeroing stay ("AFTER-BOUND" read
  back). That is the listed H3 limit (a writer alive at the bound).
- P15 a 0-byte nameless file: `overwriteDetached` returns true, writes nothing.
- Sparse and larger than 4 GiB: P10 holds a 5 GiB sparse file first (largest first) at no extra synchronous cost; the
  zeroing is in 1 MiB `write`s with explicit positions (numbers, exact up to 2^53), not interrupted by the close (the
  drain only starts it and waits 2 s; the rest goes on in the background, lost at a quit). Cost measured at 1 GiB real
  (P11): 1 044 ms, largest event-loop pause 4 ms; so about 4 s for 4 GiB here. See F12 for sparse files.
- The walk never leaves the folder by `..` (`readdirSync` does not list it) or a link; it does enter a mount (F10). Depth
  is bounded at 16 (a deeper folder counts as one plain file). Today's work folders are `in/`, `out/` and the helper's
  `tmp/`; I found no job that writes a tree 16 levels deep, but a job that mirrors a web site's paths under `out/`
  could; such files would only be deleted, counted as ONE. The number of entries is NOT bounded (F7).
- 1 000 / 20 000 files: see F7.

## 4. Point 2 — the names always go (what I tried)

- The hold throws (seam `onHold`): names gone, descriptors closed, nothing registered, one line (unit test and W1b
  second case; mutation X1 caught by the builder).
- The removal throws: no throw; names that stay are never written (unit test; caught B-M3b by assertion,
  `S4-rev-mut-B-M3b-lib.log`).
- The timer's creation throws (P8, `setTimeout` made to throw once inside `own`): the call does not throw, the names are
  gone, `heldCount` 0, no entry, no descriptor of the process on the files, one line `2 deleted`.
- An open refused (ENOENT, ELOOP, EMFILE, EACCES): `openForOverwriteSync` catches every open error and returns
  `undefined`, counted plain (unit tests with the `failFor` seam and the refused-does-not-use-a-place test). As root I
  could not produce EACCES (root opens a 0444 file for writing: on a person's machine such a file is refused and only
  deleted; here it would be held and zeroed).
- The walk failing: an `lstat` or `readdir` error ends that branch quietly; the removal still runs. An unreadable
  folder's files are not counted at all (they are not seen); the removal cannot remove them either (that is today's
  behaviour of `holdPlace`, not this branch's).
- The registry: `entries.add` is the last step; nothing after it can fail. `watchClose` throwing is swallowed (the timer
  still runs). `onLock` goes on: the call is the last statement of `onLock`, and it never throws; the lock's promise is
  settled as before (W1, W1b).

## 5. Point 3 — the timer and the bound (what I tried)

- `cut.at` 10 s in the past (P5): the delay is 0; right after the call the files still read their bytes (not zeroed
  inside the call); zeroed 3 ms later.
- The delay is computed once, from `Date.now()` microseconds after `cut.at`; then `setTimeout` runs on the monotonic
  clock, so a clock set back or forward after the lock does not move it.
- Two locks of one run: the second `onLock` returns at `if (cut.at) return`. Lock, re-made folder of a NEW job under the
  same path, lock again within the bound (P6): no inode in common; the first entry's fill touched exactly its own two
  inodes; the second job's files still read their bytes after the first fill and were zeroed only at their own bound.
- Two projects, one library: W8. Same project id in two roots: waited for (unit P0-8), an over-wait only.
- Ten locks at once with the REAL caps (P7, 10 folders × 64 files): 512 held in 8 entries, the last 2 folders held
  nothing, 2 lines summing 128 deleted; after release `heldCount` 0.
- `unref`: no (F6). The drain starts the entry and `start` clears the timer; removing `clearTimeout` is harmless (R10),
  removing the `started` guard is caught (R11).
- Use after close: none found (F3).

## 6. Points 4 to 11 (short)

- **4.** Close-on-exec: P12 read `/proc/self/fdinfo` of a held descriptor: flags `02504002` (O_CLOEXEC, O_NOFOLLOW,
  O_NONBLOCK, O_RDWR). W14 lists the CHILD's own `/proc/self/fd` (a `node -e` spawned during a held fill) and checks
  the held inode is absent: yes, the child's table. Leaks: B-M17a, R08, R22 caught by assertion. Caps: R14 off-by-one and
  R17b not counted caught (the builder's X3 and M16 I did not re-run). Equal sizes keep directory order (P14, stable sort).
- **5.** The wait (`retention.ts:458`) is after `endJobsOn` and before `betweenPlanAndChange` and
  `destroyProjectAssets`; the only caller of `destroyProjectAssets` is `destroyRawPlanned` (`retention.ts:460`), and the
  certificate is written only there. W7 checks: plain `Error`, not stale, no certificate, not destroyed, no audit entry,
  one attempt (`changes` 0 and the time < bound + 1 s), then success. The service half gives status 500 and exactly
  "Something went wrong. Nothing was changed by this request unless it says otherwise." (`errors.ts:250`). Mutations
  B-M10, B-X6, R19 (result ignored), R26 (bound 0), R13 caught. A lock that arrives between the wait and the change can
  only cut jobs on OTHER files (the plan's jobs were ended by the destruction, so their `onLock` returns at once).
- **6.** Close: ends in its old time when nothing is pending (`drain` returns at once when no entry of the root); a close
  twice returns the first promise (`library.ts:494`); a library reopened at the same root: its close drains the old
  library's entries too (same root string) and its destructions wait for them (same project id): harmless. Order in the
  service: `stopSessionWork` closes the worker client (kills, waits ≤ bound) before `lib.close` (`state.ts`
  `stopSessionWork`, then `closeLibrary`). Gaps: F1, F5.
- **7.** Nothing of the branch is awaited by `lockProject`, `processesEnded` or `settledFor` (grep). The synchronous
  cost: P10 (64 × 1 MiB and a 5 GiB sparse file) 7 ms for the removal alone against 2 ms with the hold (noise: both
  tiny); W5 5 ms (builder) and once 246 ms under load (F4); 20 000 files +126 ms (F7). W5b holds the zeroing for ever and
  the route answered (`S4-rev-9.log`, 3.5 s in all, most of it setup).
- **8.** The line: numbers only ("A lock deleted N working files of a job without overwriting them, and M overwrites of
  working files failed (FR-828)."); no error message is ever passed on (the `catch` blocks keep nothing). It goes to
  `process.stderr` when `NODE_ENV` is not "test"; the shell writes each standard error line to its log and shows a line
  only when it starts with "The library service will not start:" or "could not start:" (`service.rs:165-168`). No
  test of the shell for this line (read only).
- **9.** See section 9.
- **10.** Test honesty: W2 and W3 assert a zeroed ordinary file; W1b uses seams; W13 and W14 use inodes; afterEach checks
  are loud (F9); timing bounds: F2, F4; W12: F8.
- **11.** `git diff --stat f71f98b..317bf09`: the 4 product files and the 3 test files only; `import/bulk` and
  `destroy-jobs.ts` untouched. String literals the diff adds to product code: `"nothing was written"` (internal Error,
  `shred.ts`), the log line above (`lock-overwrites.ts`), `"a working copy of this project is still being
  overwritten"` (internal Error, `retention.ts`; never shown: W7 service). None is shown to a person. Stage-2 files
  green (below).

## 7. Test runs (clean head 317bf09)

| Run | Result | Log |
|---|---|---|
| `src/fr828-lock-overwrite.test.ts` | 27 passed (twice) | `S4-rev-1.log`, `S4-rev-14.log` |
| `src/fs/fr828-held-copies.test.ts` | 15 passed | `S4-rev-2.log` |
| `src/fs/fr851-overwrite-opens-what-was-checked.test.ts` | 24 passed | `S4-rev-3.log` |
| `src/fr825-worker-lock.test.ts` | 56 passed | `S4-rev-4.log` |
| `src/fr828-own-process.test.ts` | 69 passed, 1 skipped (K20, needs the worker's Python) | `S4-rev-5.log` |
| `src/fr834-destroy-ends-jobs.test.ts` | 39 passed | `S4-rev-6.log` |
| `src/fr834-review-fix.test.ts` | 26 passed | `S4-rev-7.log` |
| `src/fr837-working-copies.test.ts` | 25 passed | `S4-rev-8.log` |
| service `src/fr828-service-lock-overwrite.test.ts` | 2 passed | `S4-rev-9.log` |
| service `src/fr825-service-lock.test.ts` | 10 passed | `S4-rev-10.log` |
| typecheck `packages/library` / `apps/library-service` | clean / clean | `S4-rev-11.log`, `S4-rev-12.log` |
| reviewer probes P1-P15 (removed after) | 15 passed; values in the `PROBE-OUT` line | `S4-rev-13.log` |

No test failed by a time-out in any clean run.

## 8. Mutations (each alone; the file restored with `git checkout --`, `status` empty after each)

Scripts `S4-rev-mut.py`, `S4-rev-mut.sh`; logs `S4-rev-mut-<id>-<file>.log` (lib = `fr828-lock-overwrite.test.ts`,
shred = `fs/fr828-held-copies.test.ts`, f851 = `fs/fr851-overwrite-opens-what-was-checked.test.ts`).

The builder's, again (it reported none as missed; X2 not caught by W12):

| Id | Mutation | Result |
|---|---|---|
| B-X2 | directory order, not largest first | ASSERTION: W13 (lib), unit F2 (shred). W12 passes (F8) |
| B-M2 | hold after `holdPlace` | ASSERTION: W1, W1b, W2, W3, W4b, W5, W9, W12-W14, W6 |
| B-M3b | link-count check at the write removed | ASSERTION: unit "writes nothing while a name …" (shred); unit "the removal throws" (lib). W2 does not catch it (its open refuses first) |
| B-M4 | the walk follows links | ASSERTION: W3 `expected 3 to be 2` |
| B-M6 | no timer | ASSERTION: W4b and 25 others (cascade, F9) |
| B-M10 | no wait in `retention.ts` | ASSERTION: W6, W7 |
| B-M13b | drain closes without zeroing | ASSERTION: unit drain, W9 |
| B-M17a | no close in the fill | ASSERTION: unit fill-failure, W13 (W5 also failed on its 100 ms bound: F4) |
| B-X6 | the error as a stale plan | ASSERTION: W7 `expected 'late' to be an instance of Error` |

My own:

| Id | Mutation | Result |
|---|---|---|
| R01 | write when link count ≤ 1 (`> 1n`) | ASSERTION: unit "writes nothing while a name …" |
| R02 | identity check at the open removed | NOT by this branch's files (shred passes); ASSERTION by FR-851 H6 (f851) |
| R03 | regular-file checks at the open removed | ASSERTION by FR-851 H6 (f851) |
| R04 | the walk collects non-files (links, FIFOs) | ASSERTION: unit B2, FIFO (counts) |
| R05 | `O_NOFOLLOW` removed | NOT by this branch's files; ASSERTION by FR-851 NF1, NF18 (f851) |
| R06 | length taken as 0 | ASSERTION: unit "zeros over the size found at the write" |
| R07 | only the first chunk zeroed | ASSERTION: same unit |
| R08 | no close after a failed zeroing | ASSERTION: unit fill-failure `[1,2,1]`, W13 |
| R09 | descriptor closed twice | **NOT caught** (F3) |
| R10 | timer not cleared by the drain | **NOT caught** (harmless: the `started` guard) |
| R11 | `started` guard removed (fill twice) | ASSERTION: W9 and 8 others (heldNow negative) |
| R12 | drain takes every library's entries | **NOT caught** (F1) |
| R13 | `overwritesSettled` always `pending: 0` | ASSERTION: unit P0-8, unit not-started, W7 |
| R14 | per-folder cap off by one | ASSERTION: 4 shred unit tests |
| R15 | removal before the opens | ASSERTION: 20 tests (W1, W1b, unit "opens before the removal" …) |
| R16 | a folder with one file not held | ASSERTION: W1, W1b, W4b, W9, … |
| R17b | files beyond the cap not counted | ASSERTION: unit per-process cap, P0-4, stderr test, W12 `[[13,0]]` |
| R18 | win32 branch inverted | ASSERTION: 25 tests incl. W16 `expected 1 to be +0` |
| R19 | the wait's result ignored | ASSERTION: W7 `'resolved'` |
| R20 | `heldNow` not decremented | ASSERTION: many (`expected 2 to be +0` …) |
| R21 | drain unbounded | **only by TIME-OUT**, twice: unit drain test, W9 (F2) |
| R22 | the hold's catch leaks descriptors | ASSERTION: unit "the hold throws" and others |
| R23 | the line written even with nothing to count | ASSERTION: unit "opens before …", W1 `lines` |
| R24 | `watchClose` never called | ASSERTION: unit drain, W9 |
| R25 | no depth bound | ASSERTION: unit "stops descending at 16" |
| R26 | the destruction's wait bounded at 0 | ASSERTION: W6 (rejects), W7 `expected 6 to be ≥ 1950` |
| R27 | no `fsync` | **NOT caught** (cannot be seen without a power cut; noted only) |

(R17, a first form of R17b that pushed `undefined` into the descriptors, was caught: `S4-rev-mut-R17-…-lib.log`.)
Not applicable: "the identity check at the write removed" (there is none; a descriptor's file cannot change).

## 9. Measured times against each bound

| Bound | Measured |
|---|---|
| lock's synchronous part (W5 < 100 ms) | builder 5 ms; once 246 ms under load (F4); P10 2-7 ms with a 5 GiB sparse file and 64 × 1 MiB; P9 +2 ms at 1 000 files, +126 ms at 20 000 |
| zeroing starts at the bound (W4b ≥ 1 950, < 3 500 ms) | passes; P5 shows 0 delay when `cut.at` is old, never inside the call |
| zeroing does not block (W5 pause < 100 ms) | P11: 1 GiB in 1 044 ms, largest pause 4 ms |
| close ≤ bound + 500 ms (W9) | passes; unbounded drain only caught by time-out (F2) |
| destruction fails within bound + 1 000 ms (W7) | 4 138 ms test in all (`S4-rev-1.log`), rejection after ≥ 1 950 ms |
| lock route ≤ bound + 500 ms (W5b) | passes on this branch (answers at once) |

## 10. What I could not check

- **macOS (the app's first platform).** Product code uses no `/proc`; `/proc` appears in tests only, gated
  `runIf(linux)` or `if (linux)`. `O_NOFOLLOW` and `O_NONBLOCK` exist on macOS. Not checked here: that `fstat` reads
  link count 0 for an open unlinked file on APFS and that zeros written through it read back (the design's PP-A, a STOP
  point; I found no record that it ran on a Mac). If it does not read 0, nothing is ever written (fail-safe) and every
  lock writes a failure line. Node's `fsync` on macOS is `fsync(2)`, not `F_FULLFSYNC`: the zeros may sit in the drive's
  cache. On APFS with snapshots, on clones, and on any SSD the old bytes can survive physically; the zeroing promises
  only that the file's content through the file system is zeros. No comment of this branch claims more
  (`shred.ts:6-8` says best effort). The Mac workflow (`desktop-macos.yml`) runs no unit tests; CI runs them on Ubuntu
  only (`ci.yml`).
- **Windows.** Read only: `shred.ts:176` returns before any open; W16 fakes `process.platform` with
  `Object.defineProperty` and every place that reads it reads it at call time.
- **Root.** This machine runs as root: P3's `mknod` needed it; EACCES (a 0444 file, a read-only subfolder) could not be
  produced; on a person's machine a 0444 file is refused at the open and only deleted.
- **The shell's log** for the new line (read `service.rs`, not run). **The joined build** (S3's route wait) for W5b's
  500 ms margin.

## 11. Questions for the coordinator

- **Q1 (F1).** Add the two-library drain test before merging? Recommendation: yes; it is a ruled scope with no test.
- **Q2 (F2, F3, F4, F8, F9).** Fold these test fixes into the same fixer pass? Recommendation: yes; all are small and
  test-only.
- **Q3 (F6).** `unref` the timer, or keep it holding the process until the zeroing? Recommendation: keep it (it serves
  the ruling at a clean exit and cannot hold for ever), and say so in the code comment.
- **Q4 (F7).** Bound the walk's entry count? Recommendation: list it (rare); bound it only if PP-C on the Mac shows a
  large lock for a real job folder.
- **Q5 (F12).** Name the sparse / copy-on-write allocation (and its brief ENOSPC effect on the library's other writes)
  in the listed limits? Recommendation: yes, one line under H2.
- **Q6.** PP-A on the Mac runner (link count 0 after unlink on APFS, zeros visible): has it run? Recommendation: run it
  before this ships on macOS; the code is fail-safe either way, but the feature does nothing there if it fails.

## 12. State at the end

Head 317bf09, branch `r29-s4-held-copies`, `status --short` empty. The probe file `zz-S4-rev-probes.test.ts` was removed
by exact name right after its run; its folders were removed by the test. No process of mine is left (`ps`: the only
vitest running at the end was another agent's, in `.claude/worktrees/rehearsal`). My scratch files (all `S4-rev-…`)
are left in the scratch folder as evidence.
