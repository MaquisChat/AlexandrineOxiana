# Round 29, stage S5: pass 2 (rulings N-1 to N-8)

Worktree /home/user/AlexandrineOxiana/.claude/worktrees/fr-833, branch `r29-s5-in-place`. At the start: HEAD 1e6b9e8 and
`status --short` empty (checked). At the end: HEAD **7db0dda** (one commit), `status --short` empty, and no vitest, tsc or
node process of mine left (`ps` checked). Nothing pushed, nothing stashed, no other worktree touched, nothing under docs/
edited, lock-overwrites.ts untouched.

Logs and scripts are in /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29:
all are named `S5-pass2-*`. The planted faults are in `S5-pass2-mutations.py.txt` (a copy of the second look's
`S5-look-mutations.py.txt` with X6 adapted and N1a and A2 added) and run with `S5-pass2-mut.sh`. I removed no file
there and changed none that was not mine.

## The rulings

**N-1: done.** packages/library/src/fs/shred.ts lines 374 to 382: in `shredPath`, a walk with `walk > 1` begins with
`folderStill(path, st)` before its `readdir`; ENOENT ends it with `return`; anything else is thrown as it is. The first
walk is unchanged. Tests (fr828-lock-aside.test.ts): line 1590 "N-1 (S5L-2a, set aside / in place)" (a loop of two:
the try resolves, nothing plain named when lockProject returns, the late file's held descriptor reads zeros after the
settle, nothing held by the owner; in place the place is the empty file and its name held), line 1637 "N-1 (S5L-2b)"
(another program removes the folder, no lock: the try resolves, the owner holds nothing).

**N-2: done.** Line 1668 "N-2 (S5L-1d, i)": the swap for a link right after the first `rmdir` (before the second walk's
check and readdir). Line 1697 "N-2 (S5L-1d, ii)": the swap at the first `lstat` of the folder or of a child of it after
the second walk's `readdir` has begun, so right after the names were read and before the first child. In (ii) the late
entries bear the target's names (`keep.txt`, `keepdir/k.txt`): without that, a walk that skips the per-child check
would only meet missing names through the link and would not touch the target, and the test could not catch X6. Both
run with `carryOn` false and true; both expect the target intact, the link left, and `NotTheCheckedFile`.

**N-3: done.** Line 1278: a loop giving "T6 (set aside)" (`endAtLock`) and "T7 (set aside)" (`asideAtLock`), from probe
S5L-7b: a set-aside name swapped for a link to a folder whose entries bear the job's name, at `onHold`. They expect
lockProject to resolve, the target intact, nothing at the set-aside name after the lock (the link removed as a link),
nothing held by the owner, the registry settled. The two lock comments (destroy-jobs.ts lines 363 and 589) now say
"(tests T6 and T7, in place and set aside)".

**N-4: done.** fr834-destroy-ends-jobs.test.ts line 766: "10a-stale" exactly as the second look printed it (copied
from its file by script), placed after 10a-link in the same describe.

**N-5: done, X3 included.** Lines 1736 (S5L-7a), 1765 (S5L-7c), 1796 (S5L-7d), with assertions on the try's outcome,
the other folder, the owner and the registry. X3: line 1828 "stillAt: an lstat error other than a missing name (EIO)".
The test file's existing `node:fs` mock had no `lstatSync` wrapper. I added one that passes through unless its hook
is set (lines 41 to 42 and 59 to 63). The hook throws EIO once, only for a `lstatSync` of the place whose call stack
holds `stillAt`. So no other call is touched: `idOf`, the lock's walk and the test's own reads are not affected. The
test asserts that the hook fired exactly once. Scenario: the folder is in place, an earlier file failed, and the lock
takes the folder while the try waits at its folder check. Then the try rejects with `NotTheCheckedFile` (the failure
goes to the owner, which ends at once because the project is locked), the place is the empty file with its name held,
and the held descriptors read zeros. On the product it passes. Under X3 the try resolves instead. `stillAt` is
unchanged. Whether adding a wrapper to the existing mock counts as "the existing mock lets" is the coordinator's call.
It adds no seam to product code.

**N-6: done.**
- (a) shred.ts line 307 (`removeHeldFolder`) now says "nothing is REMOVED through something put at the path (at most
  its names are read)". destroy-jobs.ts lines 554 to 555 (`removeBounded`) say "nothing is removed through it (at most
  its names are read; test T5)".
- (b) shred.ts lines 312 to 313: "Between a check and the step it guards a swap is still possible (a removal by path
  cannot close that); the checks close the long windows (a file's overwrite, a wait)."
- (c) shred.ts line 290: "Without a bound of time: the passes a removal makes, and the walks `shredPath` makes of a
  folder."
- (d) Done differently: I corrected the sentence instead of keeping it. After N-1 it is still not quite true. A
  set-aside name that goes between `shredPath`'s check of the folder and its `readdir` still gives a raw ENOENT. That
  window is the first walk's top `lstat` and its `readdir` (which the ruling leaves unchanged), or the new check and
  the second `readdir`. The sentence (destroy-jobs.ts lines 280 to 282) now reads: "For a set-aside name nothing
  changes: an earlier failure is thrown, otherwise the try resolves (a missing name ends a walk quietly), except when
  the name goes in the moment between shredPath's check of the folder and its reading of the names: that ENOENT is
  thrown, and the owner then finds nothing there." This comes from reading the code. No test stages that window.
- (e) shred.ts lines 357 to 359: "A walk after the first begins with the folder's check, before it reads the names: a
  missing name ends it quietly (as in the first walk), and a folder that is no longer the one walked is
  `NotTheCheckedFile`. Pinned by tests T3, T4 and T8, and the N-1 and N-2 tests."

No sentence about macOS, Windows or Node's own code was added. The two such Node claims were removed.

**N-7: done.** destroy-jobs.ts lines 452 to 473:
- `leaveAside` takes `const stop = e.ends?.lockStopNow?.() ?? e.ends?.lockStop`.
- `if (stop?.aborted) return endAtLock(e)`.
- The listener and its removal use the same `stop`.
- The comment sentence about the captured stop is replaced with one that says the owner reads the current stop. After
  a lock and an unlock it tries again by name, and the next lock ends it. While the project is locked, or its lock is
  pending, it ends at once.

Tests: line 1388 and line 1408, through a shared helper (`ownerAfterLockAndUnlock`, line 1364 onward) built from probe
S5L-4ii. The helper records the owner's state right when the try rejects. Between the owner taking the folder and that
point there are only microtasks, so the owner's 200 ms timer cannot have run.
- (1) Nothing held; one set-aside name held by the owner, still a folder; the refused file in it. Then the next try (200
  ms) removes it by name: name gone, still nothing held, all three descriptors read zeros, no log line, the name out of
  use.
- (2) The same start with long delays. lockProject while the owner waits: the name is gone and nothing plain is named
  when it returns; one hold (the set-aside name); zeros after the settle; nothing left.

**N-8: done.** `hooks.rmdirSync`, its `rmdirSync` wrapper in the `node:fs` mock and its reset in `afterEach` are
removed. Nothing used them (grep). The planted faults that call `rmdirSync` from product code (L1, L2, X11*) reach the
real one.

## Red before the product change (N-1, N-7)
S5-pass2-1-red.log (tests written, product unchanged): 4 failed, 49 passed (53).
- N-7 (1) and N-7 (2): "expected [ Array(1) ] to deeply equal []". The owner held the folder at once (`holdsThen`).
- N-1 (S5L-2a, set aside) and N-1 (S5L-2b): "expected Error: ENOENT: no such file or directory … to be 'resolved'".
- The N-2 to N-5 tests were green from the start, as the brief foresaw.

Green after it: S5-pass2-2-green.log, 53/53. 10a-stale on its own: S5-pass2-3-10a.log (with 10a and 10a-link, 3/3).
Typecheck: S5-pass2-4-tc.log, clean.

## Planted faults (one at a time, restored with `git checkout --` and `status --short` empty after each)
Each fault ran against src/fr828-lock-aside.test.ts (53 tests), except X1 and A1, which ran against
src/fr834-destroy-ends-jobs.test.ts with `-t 10a`. The logs are `S5-pass2-mut-<id>-<aside|fr834>.log`. Every fault
was caught, and every catch was an assertion. None was caught only by a time-out, and none hung.

| Id | Fault | Caught by (assertion) |
|---|---|---|
| N1a | the later walk's check dropped | N-1 (S5L-2a, set aside), N-1 (S5L-2b) |
| X6 (adapted) | the per-child `folderStill` only in walk 1 | N-2 (S5L-1d, ii): `intact(x)` false (the target was emptied) |
| X11b | `asideAtLock` entry-by-entry for a set-aside name | T7 (set aside): `intact(x)` false |
| X11c | `endAtLock` entry-by-entry for a set-aside name | T6 (set aside): `intact(x)` false |
| X1 | `ownerEnds` gives no `lockStopNow` | 10a-stale: set-aside name still there when lockProject returns |
| A1 | `watchAside` on the captured stop | 10a-stale: same |
| X10 | `shredPath` rmdir ENOENT not done | S5L-7a: ENOENT instead of "resolved" |
| X12 | `taken` set without the identity check | S5L-7c: "resolved" instead of NotTheCheckedFile |
| X4 | `stillAt` ignores identity | S5L-7d: NotTheCheckedFile instead of "resolved" |
| A2 | `leaveAside` back to the captured stop | N-7 (1) and N-7 (2): the owner held at once |
| X3 | `stillAt` false on an lstat error | the stillAt (EIO) test: "resolved" instead of NotTheCheckedFile |
| H1 | helper check before an entry dropped | T1, T2 link, T2 folder, T5 |
| H2 | helper check before rmdir dropped | T2 rmdir |
| H3 | helper ignores identity | T2 folder, T2 rmdir |
| S1 | last removal recursive `fsp.rm` | 12 tests: T3, T4, T8 x2, B1, W11 in place last removal, N-1 x3, N-2 x2, S5L-7a (11 distinct assertion errors; the two N-1 S5L-2a tests share one) |
| S2 | no second walk | T3, T8 x2, N-1 (2a set aside), N-1 (2b), N-2 x2 |
| S4 | no limit of walks | T8 (second) |
| L1 | `endAtLock` twin's way | T6, T6 (set aside) |
| L2 | `asideAtLock` twin's way | T7, T7 (set aside), M-3 (iii) |
| B1 | condition narrowed to the folder error | M-3 (i) |
| B2 | "really gone" dropped | M-3 (iii), stillAt (EIO) |
| O12 | `at` far in the past in `asideAtLock` | M-4 |

Adapted edit: only X6. Its old text now occurs twice in shred.ts, because N-1 adds a second `try { await folderStill`.
It is anchored on the per-child call by the comment that follows it. N1a and A2 are new edits, as defined in the
rulings. All the other edits applied unchanged (each script checks that its old text occurs exactly once).

## Final runs (foreground, nice 10, packages/library)
| File | Result | Log |
|---|---|---|
| src/fr828-lock-aside.test.ts, five times | 53/53 each; tests 11.76 to 11.94 s; wall 14.8 to 15.0 s | S5-pass2-final-aside-1..5.log |
| src/fr834-destroy-ends-jobs.test.ts, three times | 41/41 each; tests 68.2 to 68.4 s | S5-pass2-final-fr834-1..3.log |
| src/fr828-lock-overwrite.test.ts | 30/30 | S5-pass2-final-lockow.log |
| src/fs/fr828-held-copies.test.ts | 15/15 | S5-pass2-final-heldcopies.log |
| src/fs/fr851-overwrite-opens-what-was-checked.test.ts | 24/24 | S5-pass2-final-fr851.log |
| src/destroy-jobs-retry.test.ts | 19/19 | S5-pass2-final-retry.log |
| src/fr837-working-copies.test.ts | 25/25 | S5-pass2-final-fr837.log |
| src/fr834-review-fix.test.ts | 26/26 | S5-pass2-final-fr834rf.log |
| src/fr825-worker-lock.test.ts | 56/56 | S5-pass2-final-fr825.log |
| src/export/project-export.test.ts | 24/24 | S5-pass2-final-projexport.log |
| src/export/project-export-read-fails.test.ts | 4/4 | S5-pass2-final-projexport-rf.log |
| typecheck (tsc -p tsconfig.json) | clean | S5-pass2-final-tc.log |

No test failed, either by assertion or by a time-out, so none needed a second run.

## Timing bounds of the new tests (ms) and measured margins
Each figure is from the five final runs. Where a test is not listed by duration, it took under the reporter's 300 ms
listing threshold.
- **N-7 (1).**
  - The owner's first retry delay is 200. The state is read before any timer can run (microtasks only), so this is not a
    race.
  - It waits for the next try with `until(…, 5 000)`. The test takes under 300 in all, so the margin is above 4 700.
- **N-7 (2).**
  - Retry delays 60 000 (never reached).
  - `overwritesSettled(…, now + 5 000)` against the lock's bound B = 300. The test takes 349 to 375, so the margin is
    above 4 600.
- **N-1 (2a), T6/T7 (set aside), S5L-7d, stillAt (EIO).**
  - `within(h.shredded, 1 000)` and `overwritesSettled(…, now + 5 000)`, both against B = 300.
  - The tests take 332 to 375, so the margins are above 600 and above 4 600.
- **N-1 (2b), N-2, S5L-7a, S5L-7c.** Under 300 each, with the same waits (1 000; 5 000 where used).
- **10a-stale.** `overwritesSettled(…, now + 10 000)` against the lock's bound of 2 000. The test takes 3 105 to 3 132.
- **Unchanged, for reference.** The M-4 test takes 439 to 448 (its bound B = 300 and read at B − 100, as before).

## `git diff --stat 1e6b9e8..HEAD`
```
 packages/library/src/destroy-jobs.ts               |  22 +-
 packages/library/src/fr828-lock-aside.test.ts      | 428 ++++++++++++++++++++-
 .../library/src/fr834-destroy-ends-jobs.test.ts    |  48 +++
 packages/library/src/fs/shred.ts                   |  23 +-
 4 files changed, 498 insertions(+), 23 deletions(-)
```

## Every test line removed or changed
These are all in fr828-lock-aside.test.ts. fr834-destroy-ends-jobs.test.ts has additions only. No assertion was removed
or changed.
- `import { removeHeldFolder, shredPath, shredSeams, type FileId } from "./fs/shred.js";`: now also imports
  `NotTheCheckedFile`.
- The hook `rmdirSync` (its doc line and declaration), its wrapper in the `node:fs` mock (4 lines), its entry in `over`,
  and its reset in `afterEach` (N-8). In their place: the hook `lstatSync`, its wrapper and its reset (for X3).

## What I am unsure of
- **X3.** Pinning it needed an `lstatSync` wrapper added to the existing `node:fs` mock (a test-only change). The
  ruling may have meant only what the mock already wrapped.
- **N-6 (d).** I corrected the sentence instead of keeping it. The window it names (between a walk's check of the
  folder and its readdir, including the unchanged first walk) is found by reading the code. No test stages it.
- **N-2 (ii).** I put the target's names in the late entries, so that a walk without the per-child check would really
  damage the target. Without that, X6 would not be caught there.
- **N-7.** In both cases the shared helper's records are taken where only microtasks have run since the owner took the
  folder. I rely on that for the 200 ms delay of case (1).
- **Not measured.** I did not check whether `lockStopNow` can throw in some other caller. `ownerEnds` wraps it in
  try/catch, and the test `Ends` do not throw.
