# Fix report: round 29, stage S4 (a lock's working copies are zeroed): the review's fixes

Fixer, fresh. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-22`, branch `r29-s4-held-copies`. Start head
317bf09 (status clean). **New head: 0991cf4** (one commit, tests and comments together, "FR-828 Part 0: the review's
fixes for the lock's held copies (tests and comments)", with the two trailer lines). Not pushed. `git status --short`
is empty. No process of mine is left (checked with `ps`).

Logs and scripts are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/`,
all named `S4-fix-…`. The mutation scripts are `S4-fix-mut.py` and `S4-fix-mut.sh` (copied from the reviewer's and the
builder's, without the pipe into `head`).

The product's behaviour is unchanged. The product files only gained comments, plus one test-only function inside the
existing seams object (R-9).

## 1. The rulings

| Ruling | Result | Where (at 0991cf4) |
|---|---|---|
| R-1 (S4-F1) | done | new unit test "the close's drain takes only the entries of ITS OWN library …", `packages/library/src/fr828-lock-overwrite.test.ts` lines 306-350 |
| R-2 (S4-F2) | done | unit drain test line 295 (`within(drains[0]!(), 600 + 1_000)` must be `"drained"`); W9 line 746 (`within(kit.lib.close(), LOCK_CANCEL_BOUND_MS + 1_000)` must be `"closed"`) |
| R-3 (S4-F3) | done differently (a better way) | new file `packages/library/src/fr828-fill-syncs-and-closes-once.test.ts`, test "each held descriptor is closed exactly once" |
| R-4 (S4-F4) | done | W5 line 724: `expect(lockMs).toBeLessThan(1_000)`, with a one-line comment; the two lines about the pauses are unchanged |
| R-5 (S4-F5) | done | (a) `lock-overwrites.ts` drain comment, lines 209-210; (b) `worker-client.ts` lines 398-401, at `watchClose` |
| R-6 (S4-F6) | done | `lock-overwrites.ts` lines 174-175, at the timer |
| R-7 (S4-F7) | done | `fs/shred.ts` lines 174-175, comment of `holdTreeForOverwriteSync` |
| R-8 (S4-F8) | done by the second way (order through `beforeFill`) | W12, lines 761-787 |
| R-9 (S4-F9) | done | `afterEach` of both library test files and the service file; `lockOverwriteSeams.settle` in `lock-overwrites.ts` lines 66-86 (the member at line 72, its body from line 74) |
| R-10 (S4-F10) | done | `fs/shred.ts` lines 175-177 |
| R-11 | nothing to do | — |
| R-12 (S4-F12) | done | `fs/shred.ts` lines 239-241, comment of `overwriteDetached` |
| R-13 (R27) | done | the new file, test "fsync is called for each held descriptor after its last write and before its close" |

Details:

- **R-1.** Two roots (`library-a`, `library-b`), bound 3 000 ms for every entry. Each work folder has one file whose
  size says whose it is (B held 333 bytes, B later 222, A 111); `beforeFill` records the size (`fstatSync(fd).size`)
  and holds only the 333-byte fill. B's first entry is due at once (its `at` is one bound in the past), so its fill
  starts and is held. Then B's later entry and A's entry, both due a minute away. A's drain must answer within bound +
  1 000 ms; then the fill order must be `[333, 111]` (A started by A's close, B's later entry NOT started) and A's drain
  must have taken less than bound / 2 (it did not wait for B's held fill). Then B's own drain (after the release)
  starts B's later entry, and everything is zeroed and closed (`[333, 111, 222]`).
- **R-2.** Both waits are raced against bound + 1 000 ms; the test asserts the answer is not the timer's.
- **R-3, done differently.** The review's proposal (open a fresh file during the second file's fill and check that it
  still reads its file) cannot catch R09 as R09 is written: the second close follows the first right away, before any
  other open can take the freed number, and the fresh file opened during the next fill is never closed by it (the
  doubled close of the second file also happens straight after its first close). So it would pass under R09. Instead,
  the new file replaces `node:fs`'s `close` (and `write`, `fsync`) with spies that call the real functions, and the test
  asserts that each held descriptor (taken from `beforeFill`) got exactly one `close` call. The spy is in a file of its
  own, so it touches no other test. The spies copy the real functions' own symbol properties, because `promisify(write)`
  reads one of them (`customPromisifyArgs`) to resolve `{ bytesWritten, buffer }`; without it the fill would break.
- **R-4.** Which test catches a zeroing that runs inside the lock's own call: **W4b does**, by assertion. I ran a
  mutation that starts the entry (with the synchronous zeroing of M8) inside `own`, that is inside `lockProject`
  (`INCALL` in `S4-fix-mut.py`). W4b failed with `expected 1 to be greater than or equal to 1950`. The unit test "opens
  before the removal … not before" (`expected [ false, false ] to deeply equal [ true, true ]`), "an entry not yet
  started" and W5's ratio failed too.
- **R-8.** The decrypted copy is made by the job's own start, before the test writes the small files, so it cannot
  simply be "written after" them. More important: this disk is ext4, where a directory lists its entries in hash order,
  not in the order they were made, so "written after" would not pin the order on every file system. W12 now makes the
  twenty small files with twenty different sizes (100 to 290 bytes, size `100 + ((i * 7) % 20) * 10`, so neither the
  order they are made in nor its reverse is the order by size). It records the order of the fills by size through
  `beforeFill` and asserts it is `[copySize, 290, 280, 270, 260, 250, 240, 230]`. The other assertions are kept.
- **R-9.** `afterEach(async (ctx) => …)` builds the message with `ctx.task.name`. Then it calls
  `lockOverwriteSeams.settle()`, then does the rest of the cleaning, and throws last. `settle` is a member of the
  existing seams object (no new export). It does nothing outside NODE_ENV "test". It drops every entry that has not
  started: its timer is cleared, its descriptors are closed with `closeSync` through the existing `giveUp`, which also
  lowers the held count, and its waiters are released. An entry whose fill has started is left to that fill, which closes
  its own descriptors. When no entry is left, the held count goes back to 0. The service file's `afterEach` runs in a
  `try` and removes its temporary folder in a `finally`. **Demonstration (not committed):** a test "LEAK-DEMO
  deliberately leaves one entry" was put second in the file. Result: `Tests 1 failed | 28 passed (29)`, and the only
  failure is `Error: the test "LEAK-DEMO deliberately leaves one entry" left the lock-overwrite registry not empty: 1
  entries, 2 descriptors` (`S4-fix-leak-demo.log`). The test was then removed. The same thing shows under the
  mutations: each failing test is named for its own leak, and nothing cascades (below).
- **R-13.** It runs cleanly in this runner (vitest 3.2.7, `vi.mock("node:fs", …)`, the same mechanism as the FR-851
  file). The test has two files under one hold: 3 MB (three 1 MB writes) and 5 bytes. For each held descriptor it
  takes vitest's `invocationCallOrder` of the `write`, `fsync` and `close` calls on that descriptor. It asserts exactly
  one `fsync`, after the last `write` and before the first `close`, and that the 3 MB file (the first one, largest
  first) had 3 writes.

## 2. New and changed tests, each with its first failure under its mutation

| Test | Mutation | First failure (the assertion's words) | Log |
|---|---|---|---|
| unit "the close's drain takes only the entries of ITS OWN library …" (new) | R12 (the drain takes every library's entries) | `expected [ 333, 222, 111 ] to deeply equal [ 333, 111 ]` | `S4-fix-mut-R12-lib-1.log` |
| same | R12w (my own: starts only its own entries but WAITS for every library's: the waiting half of R12 alone) | `expected 3003 to be less than 1500` | `S4-fix-mut-R12w-lib-1.log` |
| unit "the close's drain starts what has not started …" (changed) | R21 (the drain without a bound) | `expected 'late' to be 'drained'` | `S4-fix-mut-R21-lib-1.log` |
| W9 (changed) | R21 | `expected 'late' to be 'closed'` | same |
| new file: "each held descriptor is closed exactly once" | R09 (a second close in the fill's `finally`) | `expected [ 2, 2 ] to deeply equal [ 1, 1 ]` | `S4-fix-mut-R09-fill-1.log` |
| new file: "fsync is called … after its last write and before its close" | R27 (no `fsync`) | `expected [] to have a length of 1 but got +0` | `S4-fix-mut-R27-fill-1.log` |
| W5 (changed: 100 to 1 000 ms) | M8 (the synchronous fill) | `expected 438 to be less than 147` (largest pause × 3 against the whole zeroing) | `S4-fix-mut-M8-lib-1.log` |
| W12 (changed) | X2 (directory order) | `expected [ 4038, 100, 170, 200, 270, 140, …(2) ] to deeply equal [ 4038, 290, 280, 270, 260, 250, …(2) ]` | `S4-fix-mut-X2-lib-1.log` |
| `afterEach` (changed) | deliberate leak (above) | `the test "LEAK-DEMO deliberately leaves one entry" left the lock-overwrite registry not empty: 1 entries, 2 descriptors` | `S4-fix-leak-demo.log` |

Under X2 the decrypted copy happened to come first in the directory's order in this run (4038 first). So W12's old
assertions alone would have passed again. The new order assertion is the one that failed.

## 3. Every timing bound (milliseconds) and why it is safe and still bites

- **R-1 test.** The bound is 3 000. A's drain must answer within 4 000 (bound + 1 000) and take less than 1 500 (bound
  / 2). A's drain zeroes one 111-byte file and syncs it, which takes milliseconds here. 1 500 leaves well over a second
  for a slow, loaded disk's `fsync`. The mutant waits the whole bound: measured 3 003, twice the limit. The first wait
  for B's fill to start is up to 3 000 ms; its timer is due at once.
- **Unit drain test.** The drain must answer within 1 600 (bound 600 + 1 000). The kept bounds are ≥ 590 and < 1 600.
  An unbounded drain never answers while the fill is held, so it gets "late" at 1 600 whatever the machine's speed.
- **W9.** The close must answer within 3 000 (LOCK_CANCEL_BOUND_MS 2 000 + 1 000). The kept bounds are ≥ 1 900 and
  < 2 500. A close that waits for the held fill never answers until the test releases it, so it gets "late".
- **W5.** The lock's synchronous part must be < 1 000. Measured 5 ms by the builder; 246 ms once under load (the
  review), so 1 000 has four times that margin. This bound no longer bites M8 by itself. The speed-independent ratio
  (largest pause × 3 < the whole zeroing, unchanged) does: 438 against 147 under M8, and again 468 against 158 under
  INCALL. `maxGap < 100` is unchanged.
- **W12, R-3, R-13.** No new timing bound. The new file waits at most 10 000 for the zeroing to settle (a hang
  detector; the clean run takes about 30 ms).
- **`afterEach`.** The wait for an empty registry is unchanged (10 000, raced at 11 000).

## 4. Mutations (each alone; restored with `git checkout --`; `status` empty after each)

| Id | Mutation | Test file run | Result |
|---|---|---|---|
| R12 | the drain takes every library's entries | lib | ASSERTION: new R-1 test |
| R12w | (extra) the drain waits for every library's entries | lib | ASSERTION: new R-1 test (`3003 < 1500`) |
| R21 | the drain without a bound | lib | ASSERTION: unit drain and W9 (`'late'`) |
| R09 | a held descriptor closed twice | fill (new file) | ASSERTION: "closed exactly once" |
| R27 | no `fsync` | fill (new file) | ASSERTION: "fsync … after its last write and before its close" |
| M8 | the synchronous fill | lib | ASSERTION: W5 ratio |
| INCALL | (extra, R-4) the zeroing inside the lock's call | lib | ASSERTION: W4b `expected 1 to be ≥ 1950`; also unit "opens before…", unit "not yet started", R-1 test, W5 |
| X2 | directory order | lib | ASSERTION: W12 (fill order), W13 `expected +0 to be 1` |
| M2 | hold after the removal | lib | ASSERTION: W1, W1b, W2, W3, W4b, W5, W9, W12, W13, W14, W6 (11 tests) |
| M3b | link-count check at the write removed | lib | ASSERTION: unit "the removal throws" `expected [ false, false ] to deeply equal [ true, true ]` (the shred unit catches it too, per the review) |
| M6 | no timer | lib | ASSERTION: 20 tests, among them W4b `{ pending: 1 }`; each test that failed by the registry check is named for its OWN entry (no cascade) |
| M10 | no wait in the destruction | lib | ASSERTION: W6 `[ 'change' ]`, W7 `'resolved'` |
| M13b | the drain closes without zeroing | lib | ASSERTION: unit drain `expected +0 to be 1`, W9 `expected [] to have a length of 1`, R-1 test; W8 only by its registry check (`-1 descriptors`) |
| R01 | write when link count ≤ 1 | shred | ASSERTION: "writes nothing while a name still reaches the file" `expected true to be false` |
| R11 | `started` guard removed | lib | ASSERTION: W9 `… to have a length of 1 but got 2`, R-1 test `[ 333, 111, 333, 222 ]`; W8 by its registry check |
| R13 | `overwritesSettled` always `pending: 0` | lib | ASSERTION: unit P0-8, unit not-started, W7 |
| R15 | removal before the opens | lib | ASSERTION: 21 tests |
| R20 | `heldNow` not decremented | lib | ASSERTION: 22 tests (4 by an in-test `heldCount` check, the rest by their own named registry check) |

**None was missed, and none was caught only by a time-out.** No run printed "Test timed out". Compared with the
review: R11 now fails 3 tests instead of 9. This is not a loosening: the other 6 were the cascade of a negative held
count into later tests, which `settle` now stops. W9 still catches R11 by assertion.

## 5. Final runs (head 0991cf4)

| Run | Result | Log |
|---|---|---|
| `src/fr828-lock-overwrite.test.ts` ×3 | 28 passed, 28 passed, 28 passed | `S4-fix-final-lib-1.log`, `-2`, `-3` |
| `src/fr828-fill-syncs-and-closes-once.test.ts` (new) ×3 | 2 passed each time | `S4-fix-final-fill-1.log`, `-2`, `-3` |
| `src/fs/fr828-held-copies.test.ts` | 15 passed | `S4-fix-final-shred.log` |
| `src/fs/fr851-overwrite-opens-what-was-checked.test.ts` | 24 passed | `S4-fix-final-f851.log` |
| `src/fr825-worker-lock.test.ts` | 56 passed | `S4-fix-final-f825.log` |
| `src/fr828-own-process.test.ts` | 69 passed, 1 skipped (K20: no Python for the media worker here, expected) | `S4-fix-final-own.log` |
| `src/fr834-destroy-ends-jobs.test.ts` | 39 passed | `S4-fix-final-f834.log` |
| `src/fr837-working-copies.test.ts` | 25 passed | `S4-fix-final-f837.log` |
| service `src/fr828-service-lock-overwrite.test.ts` ×3 | 2 passed each time | `S4-fix-final-svc-1.log`, `-2`, `-3` |
| service `src/fr825-service-lock.test.ts` | 10 passed | `S4-fix-final-svc825.log` |
| typecheck `packages/library` (includes the tests) | clean | `S4-fix-final-tc-lib.log` |
| typecheck `apps/library-service` | clean | `S4-fix-final-tc-svc.log` |

No test failed by a time-out in any run, so none had to be run again.

## 6. `git diff --stat 317bf09..HEAD`

```
 .../src/fr828-service-lock-overwrite.test.ts       | 38 +++++----
 .../src/fr828-fill-syncs-and-closes-once.test.ts   | 93 ++++++++++++++++++++++
 packages/library/src/fr828-lock-overwrite.test.ts  | 75 +++++++++++++++--
 packages/library/src/fs/shred.ts                   |  8 +-
 packages/library/src/lock-overwrites.ts            | 27 ++++++-
 packages/library/src/worker-client.ts              |  6 +-
 6 files changed, 222 insertions(+), 25 deletions(-)
```

`shred.ts` and `worker-client.ts`: comments only. `lock-overwrites.ts`: comments, plus `settle` inside
`lockOverwriteSeams` (test only).

## 7. Met outside the rulings (reported, not mended)

- The reviewer's `S4-rev-mut.sh` pipes into `head`, which the standing rules forbid. I did not run it; my copy
  `S4-fix-mut.sh` has no such pipe.
- Under M13b and R11, W8 fails only by its registry check (a negative held count: a closed-by-the-mutant descriptor is
  closed again by its fill). Those are consequences of the mutants, not gaps; each mutant is caught by assertion
  elsewhere.
- The R-12 comment carries a short "(listed for later)" after the sparse-file sentence, as the coordinator lists it.

## 8. What I am unsure of

- **The close spy (R-3, R-13)** counts `close` calls by descriptor number between `mockClear` and the end of the
  zeroing. If other code in the test process closed a reused number with the callback `fs.close` in that window, the
  count could read 2. Nothing in the test does, and three clean runs gave `[1, 1]`.
- **`settle`** cannot drop an entry whose fill has started and hangs; it leaves that entry to its fill, so a hung fill
  would still fail the tests after it. It also cannot close descriptors that were leaked outside any entry (an R22-type
  fault), because it does not know them; it only sets the held count back to 0 when no entry is left. Both are within
  the ruling ("close every descriptor it drops").
- **R-1's 1 500 ms limit** for A's drain assumes one small file's `fsync` takes well under 1.5 s. Measured: milliseconds.
- R-3 was done in the new file with a spy rather than the review's fresh-file check, for the reason given in section 1.
  If the coordinator wants a test in `fr828-lock-overwrite.test.ts` itself, it would need a seam between the two
  closes, which would mean changing product code.
