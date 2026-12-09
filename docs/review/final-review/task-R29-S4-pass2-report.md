# Round 29, stage S4, pass 2: tests and comments only (branch `r29-s4-held-copies`)

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-22`. At the start: HEAD 41b6968, branch `r29-s4-held-copies`,
`status --short` empty. At the end: HEAD **8cd58f5** (one commit, "FR-828 Part 0: pin both kinds of close, test the
settle seam, correct four comments", with the two trailer lines), `status --short` empty. Not pushed. All logs and
scripts are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/`
under names starting `S4-pass2-`.

## 1. Rulings

| Ruling | Result | Where (at 8cd58f5) |
|---|---|---|
| L-1 | done | `packages/library/src/fr828-fill-syncs-and-closes-once.test.ts`: header lines 6-17, mock line 35 (`closeSync: spy(real.closeSync)`), `closeSyncSpy` line 42, `holdEnded` and `closesOn` lines 51-54, `heldAndFilled` lines 57-80, order test line 101, once-test lines 111-116 |
| L-2 | done, with the optional second case for L03 | `packages/library/src/fr828-lock-overwrite.test.ts` lines 371-423 (the settle test) and 425-443 (the L03 case) |
| L-3 (a) | done, the brief's text word for word | `packages/library/src/lock-overwrites.ts` lines 174-177 |
| L-3 (b) | done, word for word | `packages/library/src/fs/shred.ts` lines 240-242 |
| L-3 (c) | done, word for word, wrapped to the file's own width (the line breaks differ from the brief's) | `packages/library/src/worker-client.ts` lines 399-401 |
| L-3 (d) | done, word for word (the sentence now runs over three lines) | `packages/library/src/fr828-lock-overwrite.test.ts` lines 835-837 |
| L-4 | not built, as ruled | the `afterEach` is unchanged |

Product files: comments only (`git diff 41b6968..HEAD` on the three product files shows only comment lines). `settle`
is unchanged. Nothing under apps/, packages/ui or docs/ was touched.

## 2. L-1 in detail

The mock now spies `closeSync` exactly as it spies `close` (calls the real function, copies its own symbol
properties). `closesOn(fd)` merges the order numbers of `close` and `closeSync` calls on `fd` (vitest's
`invocationCallOrder` is one counter across all spies, so the two kinds compare). The once-test asserts
`closesOn(fd).length` is `[1, 1]`; the order test takes `closes[0]` as the first close of either kind and asserts it
comes after the sync.

**Callers of `closeSync` that can run between the clearing of the spies and the end of the zeroing:**

- The hold: `openForOverwriteSync` (shred.ts:139) closes a descriptor it refuses; the walk's catch in
  `holdTreeForOverwriteSync` (shred.ts:221) closes what it opened when something throws. Both use the `closeSync` that
  shred.ts imports from `node:fs`, which vitest transforms, so they DO go through the spy.
- `giveUp` (lock-overwrites.ts:162): also the spied `closeSync`. It runs only when the hold or the registration fails
  (and under mutation L04b).
- The removal: the test's `fs.rmSync` is the real function (spread from the real module). Node's `rmSync` and
  `writeFileSync` close through Node's internal `fs` module object, not through the mock's object, so they do NOT go
  through the spy. `writeFileSync` also runs before the clearing.
- `fs/promises` `rm` (in `afterEach`, outside the window) uses `FileHandle`/the binding, not `closeSync`. Vitest's own
  file access gets the real, unmocked `node:fs`.

**Why none can be counted for a held number by mistake.** In this test none of the spied callers runs in the window:
both files are regular with one name, so nothing is refused, and nothing fails. The one way a count could go wrong is
a refusal: the refused number is freed and the next open can take it and hold it, so the refusal's close would be
counted for a held number. I made the test safe against that: the `onHold` seam now calls a marker spy (`holdEnded`)
at the end of the hold, and `heldAndFilled` asserts that no close of ANY number, of either kind, has an order number
before that marker (fill test lines 73-75). That proves nothing was closed in the hold, so every counted close came
after the hold, when every held number is open until its own close and no other file can take it. This is an added
assertion, not a filter, so nothing is loosened.

**Fifteen runs at the end:** `S4-pass2-final-fill-1.log` to `-15.log`, 2 passed each time.

## 3. L-2 in detail

Test 1 (lines 371-423), one entry of two files, `at = Date.now()`, `boundMs = 300`:

- The held numbers are taken inside the hold through the existing `onHold` seam: `fdsOn(ino)` over `/proc/self/fd`
  for the two files' inodes (the test has opened nothing on them, so the descriptors found are exactly the held ones).
  Asserted to be 2. Linux only, like the file's other `/proc` checks; on another system those checks are skipped.
- (i) `process.env.NODE_ENV` is set to "production" around the ONE call of `settle` and put back in a `finally`
  (deleted if it was unset). Then: `entryCount()` 1, `heldCount()` 2, and each held number still open on one of the two
  inodes (`fstatSync(fd, { bigint: true }).ino` in the inode list).
- (ii) A waiter `overwritesSettled("PS", Date.now() + 5_000)` is started, then `settle()` under "test". **Closed is
  proven** by `fstatSync(fd)` on each held number throwing `EBADF`, done synchronously right after the synchronous
  call, so nothing else can open a file and take one of these numbers in between. Then `entryCount()` 0,
  `heldCount()` 0, and `within(waiter, 200)` gives `{ pending: 0 }`.
- The timer: the test waits until `at + 300 + 300` ms (the bound plus 300 ms) and asserts `beforeFill` was never
  called.

Test 2 (lines 425-443), the L03 case: entry "PH" of two files with its bound already past and its fill held by
`holdFills` at its first file (waited up to 3 000 ms for that); entry "PL" of one file with a 60 000 ms bound. Before
`settle`: 2 entries, 3 held. After: 1 entry, 2 held (not 0). Then the hold is released, `overwritesSettled("PH", +5 000)`
gives `{ pending: 0 }`, the held count is 0, and `beforeFill` was called exactly twice (the dropped entry never
started). Cheap (it takes a few milliseconds) and passed in all runs.

**Timing bounds (ms):** test 1: entry bound 300; waiter limit 5 000, must answer within 200; timer check waits to
`at + 600`. Test 2: wait for the held fill to start 3 000; dropped entry's bound 60 000; final wait 5 000.

## 4. Mutations

Each run alone with `S4-pass2-mut.sh` / `S4-pass2-mut.py` (edits copied from `S4-look-mut.py`), on top of 8cd58f5,
restored with `git checkout -- packages/library/src/lock-overwrites.ts packages/library/src/fs/shred.ts`; after every
run `status --short` was empty and HEAD 8cd58f5. Logs `S4-pass2-mut-<id>-<file>-1.log`.

| Id | Mutation | File | Result |
|---|---|---|---|
| L04 | second close by `closeSync` in the fill's `finally` | fill | ASSERTION: once-test `[2, 2]` vs `[1, 1]` |
| L04b | second close by `giveUp` | fill | ASSERTION: once-test `[2, 2]`, plus the registry check (`-2 descriptors`) in both tests |
| R09 | second callback close | fill | ASSERTION: once-test `[2, 2]` |
| R27 | no `fsync` | fill | ASSERTION: order test `expected [] to have a length of 1` |
| L01 | `settle` without the `testing()` guard | lib | ASSERTION: settle test `expected +0 to be 1` (step i) |
| L02 | `settle` does not close what it drops | lib | ASSERTION: settle test `['open','open']` vs `['EBADF','EBADF']` |
| L03 | held count set to 0 also with entries left | lib | ASSERTION: second settle test `expected +0 to be 2`; also the registry check (`-2`) |
| L12 | `settle` does not release waiters | lib | ASSERTION: settle test `'late'` vs `{ pending: 0 }` |
| R12 | the drain takes every library's entries | lib | ASSERTION: R-1 `[333, 222, 111]` |
| M8 | synchronous fill | lib | ASSERTION: W5 `378 < 128` |

Nothing was caught only by a time-out, and nothing was left uncaught. (Under L03 the second settle test ran about 10 s
because the `afterEach` waited for the registry; it still failed by its own assertion first.)

## 5. Final runs

| What | Runs | Result | Logs |
|---|---|---|---|
| `src/fr828-fill-syncs-and-closes-once.test.ts` | 15 | 2 passed ×15 | `S4-pass2-final-fill-1..15.log` |
| `src/fr828-lock-overwrite.test.ts` | 3 | 30 passed ×3 (39.3 s, 39.5 s, 39.6 s) | `S4-pass2-final-lib-1..3.log` |
| `src/fs/fr828-held-copies.test.ts` | 1 | 15 passed | `S4-pass2-final-shred.log` |
| `src/fs/fr851-overwrite-opens-what-was-checked.test.ts` | 1 | 24 passed | `S4-pass2-final-f851.log` |
| library `typecheck` | 1 | exit 0 | `S4-pass2-final-typecheck.log` (also `S4-pass2-3-typecheck.log` before the commit) |
| apps/library-service `src/fr828-service-lock-overwrite.test.ts` | 1 | 2 passed | `S4-pass2-final-svc.log` |

Earlier runs while working: `S4-pass2-1.log` (fill, 2 passed), `S4-pass2-2.log` (lib, 30 passed). No test failed by a
time-out. All runs were in the foreground and one after another (several were chained in one shell call, still one at
a time).

## 6. `git diff --stat 41b6968..HEAD`

```
 .../src/fr828-fill-syncs-and-closes-once.test.ts   | 36 ++++++++--
 packages/library/src/fr828-lock-overwrite.test.ts  | 76 +++++++++++++++++++++-
 packages/library/src/fs/shred.ts                   |  3 +-
 packages/library/src/lock-overwrites.ts            |  6 +-
 packages/library/src/worker-client.ts              |  4 +-
 5 files changed, 113 insertions(+), 12 deletions(-)
```

## 7. Every test line removed or changed

| File | Removed line | What stands in its place | Stronger or equal? |
|---|---|---|---|
| fill | header comment: "`write`, `fsync` and `close` are replaced …" (2 lines) | the same, with `closeSync`, plus the paragraph on callers | comment |
| fill | `const mocked = { …, close: spy(real.close) };` | the same plus `closeSync: spy(real.closeSync)` | stronger |
| fill | `const closes = callsOn(closeSpy(), fd);` | `const closes = closesOn(fd);` (callback and synchronous closes) | stronger: a superset of the calls, so the first close can only come earlier |
| fill | the once-test's name `… (R09: …)` | `… by close or closeSync (R09, L04: …)` | name only |
| fill | `expect(held.map((fd) => callsOn(closeSpy(), fd).length)).toEqual([1, 1]);` | `expect(held.map((fd) => closesOn(fd).length)).toEqual([1, 1]);` | stronger: counts both kinds |
| lib | W12 comment "that no order of the directory's entries is also the order by size; …" | the ruled wording (L-3 d) | comment |

Added, not replacing anything: in the fill file the `onHold` marker, `heldAndFilled`'s two new assertions (the marker
called once; no close before it), and `onHold` reset in `afterEach`; in lib the two settle tests.

## 8. What I am unsure of

- The settle test's descriptor checks (the held numbers, "still open", `EBADF`) rely on `/proc/self/fd`, so they run
  only on Linux; elsewhere the rest of the test still runs (counts, waiter, timer) but those checks are empty.
- That Node's `rmSync` and `writeFileSync` close through Node's internal module object and not the mocked export rests
  on my knowledge of Node's `lib/fs.js`, not on reading Node's source here. The new "no close before the end of the
  hold" assertion and the once-test passing ×15 are consistent with it; a close of a held number by them in the window
  would make the once-test fail, not pass.
- Several final runs were chained in one shell call (still serial, in the foreground).

## 9. State at the end

HEAD 8cd58f5, `status --short` empty, not pushed. `ps` shows no vitest, tsc or kg-22 process of mine. My scratch files
(`S4-pass2-mut.py`, `S4-pass2-mut.sh` and the `S4-pass2-*.log` files) are left as evidence; I removed none and changed
no other file there.
