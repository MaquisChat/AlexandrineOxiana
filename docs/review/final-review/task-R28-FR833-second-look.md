# Round 28, FR-833 (the index's log): the second look after the fix round

**Verdict: READY WITH FIXES.** No product fault was found. Two guards still have no test (S-1, S-2); both can be pinned
by tests alone.

Branch `fr-833-index-log`, worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-821`. At the start the head was
8967fcb and `git status --short` was empty. At the end the head is still 8967fcb and `git status --short` is empty.
Nothing was committed or pushed. Logs, probe sources and the mutation script are in
`/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28full/` under names that
start with `FR833-look-`. The two probe test files (`zz-probe-FR833-look-1.test.ts`, `zz-probe-FR833-look-2.test.ts`)
were copied there (`FR833-look-probe1-source.ts`, `FR833-look-probe2-source.ts`) and then removed from the worktree by
their exact names. No command was refused.

I read the fix rulings (rules, Part 2, the last section), the first review, the fixer's report, the design, the fix
round's diff and log (00db0a4..8967fcb), and the parts of 4a42077..HEAD that the mends touch (`scrubLog`,
`IndexHandle`, `shredIndexFile`, `openToOverwrite`, `overwriteAndClose`, the swap in `rebuildOnce`).

## Ruled points

| Point | Ruling | State | Notes |
|---|---|---|---|
| F-1 | product, own commit, L8b variant in the B6 state, only `scrubLog` | done | Commit 8342826 holds `db.ts` and the test only. The steps moved unchanged into a private helper `scrubSteps` in the same file; the old busy-wait block around the TRUNCATE is gone. One behaviour change beside the mend: a throw from the steps is now answered `busy` (S-5; no product step throws). L8b is red with `db.ts` at 00db0a4 (my M9: "expected 1008 to be less than 200"). |
| F-2 | tests only: one timer | done | L6b. O3 caught ("expected 3 to be 1"). |
| F-3 | tests only: `busy_timeout` 1000 after each tick | done | L7 and L8b. O12 caught by both. |
| F-4 | tests only: the re-check of the name after the overwrite | done | H3b. O5 caught (ENOENT on the kept-aside name); my M4 (the identity half of the re-check removed) caught too. |
| F-5 | tests only: H4 asserts nothing opened on `library.sqlite` while it has two names | STOPPED, allowed by the rules | The account is correct (probe F5a, below). But the guard CAN be pinned without a product change (S-2). |
| F-6 | tests only: `reopen()` owes, the retry clears it | done | L9b. O16 caught; my M6 (owed set without a timer) caught. |
| F-7 | rename the test | done | `destroyed-text-files.test.ts:195`, body unchanged; the file passes 14/14. |
| F-8 | one cross-process test | done | X1: a real child process (`spawn(process.execPath, ["-e", ...])`), 125 ms. The parent opens only the `-wal` by name. It pins the press point, not the F-1 mend (S-3). |
| F-9, Q3, Q4 | nothing built | nothing built | Confirmed: the two commits touch only `db.ts`, `fr833-index-log.test.ts` and the name in `destroyed-text-files.test.ts`. |

Each product change is in a commit of its own with its test, inside the bound (scrubLog and its own steps). The
tests-only commit 8967fcb touches no product file.

## Attacks on the mends

1. **Can a waiting scrub run with `busy_timeout` 0, or a later statement keep 0?** No path does, in the product. Probe 1
   (`FR833-look-probe1.log`), P1: after a `wait: false` scrub on the success path, the refused-switch-then-TRUNCATE-busy
   path, the B6 path (switch back refused), a throw inside the steps (a throwing seam), and the in-transaction early
   return, `busy_timeout` reads 1000 each time. P2: after five `wait: false` scrubs, a waiting scrub with a reader in a
   read still takes 1003 ms (it waits its second). There is no product nesting of `scrubLog`; only the test seam
   `betweenSwitches` runs inside the steps, and it sees 0 there during a `wait: false` scrub. A tick cannot run during
   `reopen()` (both synchronous; `close()` clears the timer first). The only caller of `wait: false` is `tick()`. BUT no
   test pins that the waiting form still waits: S-1.
2. **Is the debt always kept, and is a tick fast in the B6 state?** Yes. Probe 1, P3: 14 ticks in 300 ms in the
   WAL-busy state (each `busy`, longest 0.38 ms) and 14 in the B6 state (each `emptied` with `walRestored` false, longest
   0.42 ms); owed throughout, `busy_timeout` 1000, mode back to `wal` and nothing owed once the reader ended. A
   `busy_timeout` read that fails under the wait off (`modeOf` busy) reads back as "not restored" and owes, so the
   debt is never dropped on an error.
3. **X1.** It is really cross-process (a separate `node` process; better-sqlite3 resolved by the test's
   `createRequire`). It is bounded: the refused scrub under 200 ms (measured about 1 ms), the retry within `until`'s
   2 s; the child's start and end are bounded only by the package's 30 s time-out. The parent's only open by name is
   `hold(walPath())`; `mode()`, `integrity()` and the final read go through the handle's connection. On an assertion
   failure the `finally` kills the child. If the test were abandoned by a time-out while waiting for "reading", the
   `finally` would not run; the child then ends when the worker's pipes close (its only pending handle is stdin), so
   none outlives the run.
4. **H3b.** It fails when the re-check is removed (O5) and when its identity half is removed (M4). It cannot pass for
   the wrong reason: it asserts exactly two `lstat`s of the name (so the re-check ran) and that the name holds the
   person's bytes. It uses no timing.

## Findings

### S-1 (Important, tests only): no test pins that a waiting scrub still waits
- **What is wrong.** The mend widened the `opts.wait === false` guard from the TRUNCATE to the whole scrub. Under
  mutation M2 (`opts.wait !== true`: every scrub without the busy wait, the destruction's, the close's, the open's and
  the swap's included), every test passes. In the product the line is right (probe P1, P2).
- **Evidence.** `FR833-look-M2.log` (fr833-index-log 31/31), `FR833-look-M2-destroyed-text.log` (destroyed-text 26/26).
- **What it would break.** A destruction's scrub against a short outside read would be refused at once (three tries
  over about 400 ms instead of up to three seconds), the log owed for a whole retry interval; a swap's scrub would abort
  the rebuild against any read in progress.
- **Fix, tests only.** Deterministic: read `busy_timeout` inside `indexSeams.betweenSwitches` during `handle.scrubLog()`
  (expect 1000) and during `handle.scrubLog({ wait: false })` (expect 0). This also catches M1. Or P2's lower bound: a
  waiting scrub against a reader in a read, after a `wait: false` one, takes more than 900 ms.

### S-2 (Important, tests only): F14a is still caught by no test, but it can be pinned without a product change
- **The fixer's account is correct.** Probe 2, F5a (`FR833-look-probe2.log`): with `library.sqlite` hard-linked to a
  backup, a forced rebuild's `openForOverwrite` records an open on `library.sqlite` (paths: the pass's `-wal`, then
  `library.sqlite`). `openToOverwrite` `lstat`s, opens through the guarded open, reads the link count on the handle
  (2), and closes it.
- **Can that open harm the person's file?** No. The flags are `O_RDWR | O_NOFOLLOW | O_NONBLOCK`: no `O_TRUNC`, no
  `O_CREAT`, no `O_APPEND`, and nothing is written before the close. Probe F5b: at the rename the backup has the same
  bytes, the same size and the same mtime as at `afterClose`. At that moment `handle.close()` has run and the
  `IndexHandle` is the only code that opens `library.sqlite` (`grep new Database(`), so closing the descriptor drops no
  POSIX lock of a live connection of this process (locks of another process are not affected by our close). What
  remains: a watcher of the person's file (inotify) sees an open and a close-after-write event with nothing changed;
  an unwritable file makes the open fail, which is caught. On Windows `openToOverwrite` returns before any open.
- **Evidence that F14a is still uncaught.** `FR833-look-F14a.log`: fr833-index-log 31/31.
- **The smallest test, no product change (described, not built).** In H4, use the existing seam
  `rebuildSeams.renameFails`, which runs right after `openToOverwrite(dest)`: record the handles `spy.opened` holds for
  `dbPath()` and how many are still open (`fh.fd !== -1`), return `false`. Assert one was opened (the check is not
  vacuous) and none is still open at the rename; optionally the backup's bytes, size and mtime there equal those at
  `afterClose`. I ran it as probe F5b: it passes on 8967fcb and fails under F14a, "expected 1 to be +0"
  (`FR833-look-F14a-probe2.log`). About ten lines.

### S-3 (Minor, tests only, no action needed): X1 pins the press point, not the F-1 mend
- With `db.ts` back at 00db0a4 (M9) X1 passes; only L8b fails. In X1's state (WAL, a reader in another process) the
  switch is refused and the TRUNCATE was already without the wait. The ruling asked X1 for the press point, so this is
  as ruled; the F-1 mend is pinned in-process only (L8b).

### S-4 (Minor, question, no product change proposed): a tick now leaves rollback mode where the old one waited
- Under `wait: false` the switch back to WAL is refused at once. A tick whose switch back meets an outside reader that
  slipped in between the two switches leaves the index in rollback mode (B6) until the next tick, where before the
  mend it waited up to a second and usually outlasted a short read. The design (C, "Tick, outside reader still in its
  read: switch refused at once") expects exactly this, and B6 is named and bounded by one retry interval. Same
  microsecond window as before; the reader no longer needs to read for more than a second.

### S-5 (Minor, nothing needed): the outer catch answers a throw as `busy` with `walRestored: true`
- Probe P1: a seam that throws between the switches gives `{ busy, walRestored: true }` while the mode is `delete`. The
  debt is kept (busy owes, the tick restores WAL). No product step between the switches throws today (each is wrapped);
  only the test seam can. Noted in case a later step is added there.

### S-6 (Minor, nothing needed): `reopen()`'s clearing of `owed` has no test
- M5 (the `else this.owed = false` removed) passes 31/31. `owed` has no reader in product code (only `logOwed`, read by
  tests) and `close()` has already cleared the timer, so the mutant changes nothing a person or the product sees.

### Noticed outside the fix round (not ruled, not new)
- `rebuild.ts:440` (present at 4a42077): in the catch, `openToOverwrite(tmp + "-shm")` runs while the pass's
  connection is open; when that `-shm` has a second name the handle is closed at once, before `nextDb.close()`, which
  drops this process's POSIX locks on the pass's own `-shm`. A pass's private file, and a hard link by a program of the
  same user is needed. No exposure seen; only noted.

## Mutations (each alone; the product file restored with `git checkout -- <file>` after each; `git status` clean)

| Id | Mutation | Caught | By | Log |
|---|---|---|---|---|
| F14a (repeat) | `openToOverwrite` returns the handle without its `nlink === 1n` check | **NO** (31/31) | nothing in the branch; the proposed F5b catches it | `FR833-look-F14a.log`, `FR833-look-F14a-probe2.log` |
| O3 (repeat) | `owe()` without `this.timer !== undefined` | yes | L6b | `FR833-look-O3.log` |
| O5 (repeat) | `shredIndexFile` removes the name without the re-check | yes | H3b | `FR833-look-O5.log` |
| O12 (repeat) | the `finally`'s restore of `busy_timeout` removed | yes | L7, L8b | `FR833-look-O12.log` |
| O16 (repeat) | `reopen()` never owes, always clears | yes | L9b | `FR833-look-O16.log` |
| F12, F17 | (first review) | equivalent | accepted as equivalent by the first review and the design; not repeated | - |
| M1 | the line `busy_timeout = 0` removed | yes | L8, L8b, X1 | `FR833-look-M1.log` |
| M2 | `opts.wait !== true` (every scrub without the wait) | **NO** (31/31; destroyed-text 26/26) | nothing: S-1 | `FR833-look-M2.log`, `FR833-look-M2-destroyed-text.log` |
| M3 | the previous value read after setting 0 (restores 0) | yes | L7, L8b | `FR833-look-M3.log` |
| M4 | the re-check keeps `isFile()` and drops `sameFile` | yes | H3b | `FR833-look-M4.log` |
| M5 | `reopen()` no longer clears `owed` on a clean open | NO (31/31) | equivalent in product: `owed` has no product reader (S-6) | `FR833-look-M5.log` |
| M6 | `reopen()` sets `owed` without starting the timer | yes | L9b | `FR833-look-M6.log` |
| M9 | `db.ts` back to 00db0a4 (the busy wait off for the TRUNCATE only) | yes | L8b only (X1 passes: S-3) | `FR833-look-M9.log` |

## The new tests

- **L6b** asserts what its name says, with fake timers: no timing dependence.
- **L7's added reads**: deterministic (fake timers).
- **L8b** asserts the B6 state first (mode `delete`, owed), then at least two ticks in the window, the gap, the reads of
  `busy_timeout`, the debt kept, and recovery. It cannot pass with no tick (tick count). It depends on timing: a gap
  under 200 ms on a shared machine, against measured ticks of 0.4 ms; it waits a fixed 300 ms window.
- **L9b** asserts owed false before and true after `reopen()`, so the owe is the reopen's. Real timers, `until` 2 s.
- **H3b**: deterministic (the `lstat` hook), see attack 4.
- **X1**: see attack 3; timing bound 200 ms for the refused scrub.

## Runs (foreground, one file at a time, `nice -n 10`; nothing timed out)

| File | Result | Duration | Slowest test | Log |
|---|---|---|---|---|
| index/fr833-index-log.test.ts | 31 / 0 | 21.1 s | L5, 3.2 s | `FR833-look-base-fr833.log` |
| index/destroyed-text-files.test.ts | 14 / 0 | 5.1 s | "the destruction's checkpoint is awaited ...", 1.3 s | `FR833-look-base-dtf.log` |
| index/destroyed-text.test.ts | 26 / 0, under M2 only (not run unmutated) | | | `FR833-look-M2-destroyed-text.log` |
| probe 1 (3 tests) | 3 / 0 | | P3, 2.8 s | `FR833-look-probe1.log` |
| probe 2 (2 tests) | 2 / 0 | | F5a, 140 ms | `FR833-look-probe2.log` |

`src/repo/lock-mid-read.test.ts` was not run.

## Questions for the coordinator

**Q1. S-1, the waiting form's busy wait.** (a) A tests-only test now: `busy_timeout` read inside the seam between
the switches, 1000 for a waiting scrub and 0 for `wait: false` (deterministic, catches M1 and M2). (b) A list entry.
**Recommend (a):** a few lines, no timing, and the mend widened this guard.

**Q2. S-2, F14a.** (a) Tests only: H4 gains the `renameFails` assertion (one handle on `library.sqlite` was opened,
none is open at the rename), as probe F5b shows it, passing on 8967fcb and failing under F14a. (b) Leave F14a uncaught
and listed. (c) A product change (link count on the `lstat` before the open, as `shredIndexFile` has) with the ruled
assertion. **Recommend (a):** no product change is needed to pin the guard, and the open does no harm to the person's
file (no truncation, no write, bytes, size and mtime unchanged).

**Q3. S-4, a tick refused at the switch back.** (a) Accept: it is the design's "refused at once"; the B6 window is
bounded by one retry interval and named in H. (b) Let the tick wait for the switch back only (a short busy wait for
that one pragma). **Recommend (a):** (b) brings back a wait on the main thread, which F-1 removed.
