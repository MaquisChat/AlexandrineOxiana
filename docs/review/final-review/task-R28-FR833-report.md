# Round 28, FR-833 (the index's log): the builder's report

Branch `fr-833-index-log`, in the worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-821`, from 4a42077.
Four commits, head 00db0a4. Not pushed. `git status --short` is empty.

| Commit | What |
|---|---|
| c9219ee | The press point: `scrubLog`, the retrying `IndexHandle`, the sink, the two synchronous twins in `shred.ts`; tests L1, L2, L3, L4, L15, L16 |
| f770a96 | The rest of the design: `rebuild.ts` (the pass's final step, the swap, point 3, the bound's seam); tests L5 to L14, H1 to H5, G1 to G3, H6; the observation change (Q6) and G4 |
| a443fb8 | Ruling Q4, its own commit: one of the three plain removals (the other two are not built; see "Not built") |
| 00db0a4 | Tests only: H1, H2 and H5 made to catch each of their guards alone (found by the mutations) |

Logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28full/`
(names `FR833-*.log`; the measuring and probe scripts in `fr833probe/` there).

## The press point (Ruling R-3) came first, and held

The six tests L1, L2, L3, L4, L15 and L16 were written first and run against today's code: all six failed
(`FR833-1-press-red.log`; L1 "the let-go log: size: expected 0 to be greater than 0", L3 "expected false to be true",
L4 "expected undefined to be false", the others on the missing `scrubLog`, `logOwed` and `indexSeams`). Then
`scrubLog` with the design's steps 1 to 8 (and the handle's owe and tick, which L4 and L15 need) was written, and
the six passed (`FR833-3-press-green.log`; L2 had first failed on my own test: the search matches word prefixes, so
`twohundredqz1` also found `twohundredqz10` to `...199`; the words now end in `x`).

What the bundled SQLite (3.53.2, better-sqlite3 12.11.1) did, also seen directly in a small probe
(`FR833-probe.log`):
- `PRAGMA main.journal_mode = DELETE` with another connection attached: refused at once, `SQLITE_BUSY` "database is
  locked", 0 ms (no busy wait); the mode stays `wal`; the other connection reads on as before.
- Alone: the switch takes 3 ms; the names `-wal` and `-shm` are gone; a descriptor held on the log reads link count
  0 and its full size (the bytes were not truncated first).
- The TEMP schema is untouched (its row still there; `temp.journal_mode` unchanged).
- `= WAL` creates no file; the first read of `main` creates `-wal` and `-shm`; `integrity_check` is `ok`.

So none of the press point's STOP conditions applied.

## What changed

`packages/library/src/fs/shred.ts`
- `openForOverwriteSync(path)`: the synchronous guarded open (seam `failFor`, `lstat`, open with FR-851's flags,
  `fstat`: a regular file, the same file, link count 1; else closed, undefined). Never throws.
- `overwriteDetachedSync(fd)`: writes zeros (1 MB chunks, then fsync) only when the file's link count is 0; false
  otherwise. Does not close.
- `hasNoName(fh)`: link count 0. `sameFile` is now exported (used by `shredIndexFile`). Module comment: two
  sentences on the twins and on writing only into a file no name reaches.

`packages/library/src/index/db.ts`
- `scrubLog(db, { wait })` and the type `LogScrub`, in the design's order (C.2 steps 1 to 8), with the test seam
  `indexSeams.betweenSwitches` (honoured only under NODE_ENV test).
- `IndexHandle`: `constructor(root, { logRetryMs })`, `LOG_RETRY_MS = 30_000` (Ruling Q2), `scrubLog()`, the single
  retry timer (`owe`, `tick` with the busy wait off), `close()` clears the timer first and scrubs, `reopen()`,
  `logOwed`.
- `openIndexAt` keeps its signature and scrubs through the internal `openIndexScrubbed`.
- `checkpointTruncateRetrying` removed (its one caller was the sink); `checkpointTruncate` kept for `move.ts`.

`packages/library/src/index/sink.ts`
- `checkpointLog`: three tries of `handle.scrubLog()`, 200 ms apart (the `sleep` seam); never throws.

`packages/library/src/index/rebuild.ts`
- `rebuildSeams.discardWaitMs` and `rebuildDiscardsSettled(passes, ms?)`: the seam is read only under NODE_ENV test.
- `shredIndexFile`: a symbolic link removed; a file with a second name: the name only removed, nothing opened; the
  guarded open, then the link count checked again on the handle (not 1: closed, the name removed); the overwrite;
  the name checked again before its removal. Never throws. (`shredPath` and its other callers unchanged.)
- `openToOverwrite` refuses a file whose link count is not 1; `overwriteAndClose` writes only when `hasNoName`.
- `emptyPassLog(db, base)`: the pass's final step (the guarded open of its log, the switch to DELETE, the zeros
  through the handle once no name is left); a refused switch throws the existing internal checkpoint text. Every
  handle it opens is closed.
- `rebuildOnce`: the final step is `emptyPassLog`; the swap's checkpoint is `handle.scrubLog()` (busy: the same
  internal error).
- `openIndexChecked`: a `-wal`/`-shm` found without their database are shredded (`shredIndexFile`), not removed
  (Ruling Q4, commit a443fb8).

No library mutation is added; no migration; no sentence a person sees; nothing under `apps/` changed.

## Ruling R-5 (every open the branch adds)
- `scrubLog` opens only the `-wal` (never the database or the `-shm`).
- `emptyPassLog` opens only the pass's `-wal`.
- `shredIndexFile` opens a kept-aside or leftover name only when its link count is 1: a name hard-linked to the live
  index or its `-shm` has a count of 2 and is never opened (H1 asserts that nothing is opened).
- `openIndexChecked`'s shredding (Q4) runs when the database is missing: no connection uses the side files.
- The swap's removal of the live `-wal`/`-shm` (:344-345) was NOT changed, because of this rule (see "Not built").

## Tests and what each pins

New file `packages/library/src/index/fr833-index-log.test.ts` (26 tests). "Held" is a read descriptor the test
takes; "reads zeros" is a size above 0 and every byte 0.
- L1: a destruction's held log reads zeros; mode `wal`; `-wal` and `-shm` present; `integrity_check` ok; live word
  found; no index error; and (R-4) the pragmas `openIndexAt` sets read the same after as before: `journal_mode`
  wal, `synchronous` 1, `secure_delete` 1, `temp_store` 2, `busy_timeout` 1000 (it sets no `foreign_keys` and no
  `wal_autocheckpoint`).
- L2: 200 sources through the sink, a scrub after every tenth; after close and reopen all 200 found, `ok`, `wal`.
- L3: a second name on the live log keeps exactly the bytes it had when the destruction's scrub began; index sound.
- L4: an idle outside connection: no byte of `library.sqlite*` holds the word; nothing owed; a later scrub returns
  `emptied`.
- L5: busy throughout (waits `[200, 200]`, owed, the word in the log); the reader ends; the background retry zeroes
  the held log with no destruction, close or open.
- L6: no timer survives a close (`vi.getTimerCount()` 0; ten intervals, no scrub).
- L7: one timer, one scrub per interval and none sooner, until the third succeeds; no timer left.
- L8: a tick never blocks: the event loop's longest gap stays under 200 ms with a reader held.
- L9: an open that finds the log busy owes it; the retry zeroes it.
- L10: a crash before the destruction's scrub: the next open zeroes the log.
- L11: the close zeroes the log.
- L12: the pass's own log is zeroed at its final step, put in place and when overtaken at its rename.
- L13: a refused final switch fails the pass with /checkpoint/; no pass file; old index works; every handle opened
  for an overwrite is closed (`fd === -1`).
- L14 (a pin: passes on today's code): the swap's busy scrub aborts with the old index intact and still marked.
- L15: a reader slipping in between the two switches: mode `delete` and owed after the destruction; the retry
  restores `wal`.
- L16: an unlocked encrypted project's word is in no byte of the index files, before and after a scrub, and is still
  found (TEMP survives).
- H1: a `corrupt-*` name hard-linked to the live index: the name is removed, nothing opened on it, the header intact,
  no all-zero page beyond the free pages, `integrity_check` ok on the connection and on a fresh one, live word found.
- H2: a `rebuild-*` name hard-linked to a person's file: the person's bytes kept after a destruction and after a
  rebuild's start; nothing opened on it.
- H3: a hard link made right after `shredIndexFile`'s `lstat` (a `node:fs/promises` passthrough mock): nothing
  written, the name removed.
- H4: a hard link to `library.sqlite` before a forced rebuild keeps its bytes; the new index is in place.
- H5: a failing pass's log that still has its name: no handle opened on it before its shredding is written while a
  name reaches it; the shredding by name writes it once; a held descriptor reads zeros.
- G1 (a pin): a failed rename leaves no handle open (`fd === -1`), through a passthrough mock of `../fs/shred.js`.
- G2 (a pin, two tests): one pass, a close wins over a destruction's stop, in both orders (`rejects.toBe(reason)`).
- G3: the bound's seam resolves within 1 s under test; with NODE_ENV "production" the bound is 10 000 ms (pending at
  9 999, resolved at 10 000).
- Q4a: a log found without its database: a held descriptor reads zeros after `openIndexChecked`.

`packages/library/src/fs/fr851-overwrite-opens-what-was-checked.test.ts`, three tests (H6), with a passthrough mock
of `node:fs` that hooks `lstatSync`:
- H6a: a symbolic link to a person's file, a folder, a FIFO, a second name and an absent path are refused; no
  descriptor left open; the person's files unchanged.
- H6b: a person's file renamed in between the check and the open is refused; the seam refuses before any open.
- H6c: an unswapped file with one name is opened; nothing is written while a name reaches it; after the unlink the
  whole 3 MB and 17 bytes read zeros.

Changed existing tests (Ruling Q6: the tests that watched an overwrite through an outside hard link now hold a read
descriptor taken at the same moment; each descriptor is closed in `afterEach`, after the handle):
- `destroyed-text-files.test.ts`: `linkOut` became `holdOpen`, `allZeros(paths)` became `allZeros(fds)` with the same
  checks, in the nine tests at the old lines 107, 127, 144, 163, 176, 189, 227, 272 and 374 (and the reads at
  :180, :200, :211).
- `destroyed-text.test.ts`: the corrupt copy's `outside` link (old :463-466, read at :483) and the overtaken pass's
  link (old :545-558, read at :580) became held descriptors; `afterEach` now clears every `rebuildSeams` key.
- `destroyed-text-overtaken.test.ts`: the bound test (old :277-323) holds descriptors on the pass's files; it still
  asserts the 10 000 ms bound.
- G4: the five slow tests set `rebuildSeams.discardWaitMs = 100` (destroyed-text.test.ts at the old :492 and :543;
  destroyed-text-files.test.ts at :107, :127, :319); assertions unchanged. The file `destroyed-text-files` went from
  about 36 s to 4.6 s, `destroyed-text` from about 30 s to 10.2 s.

## Seen to fail first
- L1, L2, L3, L4, L15, L16: against today's code (`FR833-1-press-red.log`), before any product code.
- L12, L13, H1 to H5, G3: against the code after the first commit, before `rebuild.ts` changed
  (`FR833-5-all-red.log`): L12 size 0; L13 "got 'database is locked'"; H1 the header zeroed; H2 and H3 the person's
  bytes zeroed; H4 the backup zeroed; H5 "got 'database is locked'"; G3 "expected 10003 to be less than 1000".
- L5 to L11 were written after the first commit, so they were run against the base commit's `db.ts`, `sink.ts` and
  `shred.ts` (copied in, then restored with `git checkout`): all seven failed (`FR833-6-L5to11-at-base.log`; L5
  `logOwed` undefined, L10 and L11 "size: expected 0", L6 to L8 on the missing method, L9 `logOwed` undefined).
- Q4a: failed on its removal before the change (`FR833-11-q4-red.log`: "zeros: expected false to be true").
- H6 was written after the twins existed; it was seen failing under the mutations below.
- The pins L14, G1 and G2 passed on today's code and were seen failing under their mutations below.

## Mutations (each alone, the change undone with `git checkout` after the work was committed)

| Mutation (design F) | Test that caught it | How |
|---|---|---|
| F1 `overwriteDetachedSync` without the link-count check | H6c (not L3: see below) | "expected true to be false" |
| (pair of F1) `openForOverwriteSync` without its link-count check | H6a | "expected 22 to be undefined" |
| F1 and its pair together | L3 | "expected false to be true" (the second name's bytes changed) |
| F2 step 8 removed | L4 | "expected true to be false" |
| F3 `owe()` removed from `IndexHandle.scrubLog` | L5 | "expected false to be true" |
| F4 `clearTimeout` removed from `close()` | L6 | "expected 1 to be +0" |
| F5 `wait: false` dropped in `tick` | L8 | "expected 1008 to be less than 200" |
| F6 the constructor's `owe()` removed | L9 | "expected false to be true" |
| F7 the open back to `checkpointTruncate` | L10 | "size: expected 0 to be greater than 0" |
| F8 `emptyPassLog` back to TRUNCATE and DELETE | L12 | "size: expected 0 to be greater than 0" |
| F9 the `finally` of `emptyPassLog` removed | L13 | "expected 30 to be -1" |
| F10 the read of `main` after the switch back removed | L1 (and L12) | the names lacked `-wal`/`-shm` |
| F11 `walRestored` ignored | L15 | "expected false to be true" |
| F13 `shredIndexFile` step 2 removed | H1, H2 (after 00db0a4) | a handle opened on the linked name |
| F13 step 3's link count removed | H3 | the kept-aside bytes zeroed |
| F14 `hasNoName` removed | H5 (after 00db0a4) | a write through a side handle with link count 1 |
| F15 rebuild.ts:386 (the old handle's close) removed (guards the pin G1) | G1 | "expected 22 to be -1" |
| F15 `&& !opts.signal?.aborted` removed (guards the pin G2) | G2 | "promise resolved ... instead of rejecting" |
| F15 the throw at :402 removed (guards the pin G2) | G2 | "expected Error: the rebuild pass was overtaken ... to be Error: the library is closing" |
| the swap's busy throw removed (guards the pin L14) | L14 | "promise resolved ... instead of rejecting" |
| F16 the seam read without the NODE_ENV check | G3 | "expected true to be false" |
| F17 always switch (no "absent or empty" shortcut) | nothing fails (26 of 26 pass): an optimisation only, as the design says | |

Two findings of the mutations: L3 does not catch F1 alone, because the open's own link-count check already refuses
the second name (each of the two checks is caught alone by H6c and H6a, and both together by L3). H1 and H2 did not
catch F13 step 2 alone, because step 3's check on the opened handle still refused the write; and H5 did not catch F14
at first, because it looked only at the first handle opened on the log (the final step's own, which is never written
in either case). Commit 00db0a4 makes H1 and H2 assert that nothing is opened on a name with a second link, and H5
look at every handle opened before the shredding; both mutations are then caught.

## Ruling Q5: the measured zero-fill (`FR833-q5-measure.log`, three runs each)
- The write of zeros and its fsync, through the detached descriptor: 4 MB 7.4, 5.4, 4.7 ms; 50 MB 72.1, 66.3,
  61.9 ms. Below the 300 ms the ruling names.
- For comparison, a whole `scrubLog` of a live log (the complete checkpoint, the switch and back, the zeros):
  4.0 MB 35 ms; 50.7 MB 317 ms. The checkpoint's share is today's cost of TRUNCATE too; I report the number because
  it is above 300 ms, and leave to the coordinator whether the ruling meant only the write.
Nothing asynchronous was built.

## Test results (the final runs)

| File | Passed / failed | Duration | Slowest test |
|---|---|---|---|
| index/fr833-index-log.test.ts | 26 / 0 | 14.4 s | L5, 3.2 s (its three tries each wait the 1 s busy handler) |
| fs/fr851-overwrite-opens-what-was-checked.test.ts | 24 / 0 | 0.8 s | NF11, 160 ms |
| index/destroyed-text.test.ts | 26 / 0 | 10.2 s | "busy throughout ... made at the index's close", 3.2 s |
| index/destroyed-text-files.test.ts | 14 / 0 | 4.6 s | "the destruction's checkpoint is awaited ...", 1.4 s |
| index/destroyed-text-overtaken.test.ts | 10 / 0 | 12.7 s | "the wait is bounded ...", 10.3 s (asserts the 10 s bound) |

Other test files of the package that test a changed function (they use `IndexHandle`, `openIndexChecked`,
`rebuildIndex`, the sink's `checkpointLog` through `destroyRaw`, or `checkpointTruncate`), run unchanged:

| File | Passed / failed | Duration | Slowest test |
|---|---|---|---|
| index/index.test.ts | 60 / 0 | 13.6 s | "I2: a checkpoint that cannot complete aborts the rebuild ...", 1.1 s |
| index/rebuild-interrupted.test.ts | 13 / 0 | 6.5 s | "a rebuild interrupted twice in a row ...", 431 ms |
| index/annotations-cap.test.ts | 6 / 0 | 20.6 s | "CJK, encrypted (in memory) ...", 4.0 s |
| retention.test.ts | 23 / 0 | 6.0 s | "destroyRaw > also destroys its media proxies ...", 369 ms |
| retention-plan-stale.test.ts | 14 / 0 | 5.9 s | "the backups are read again on the next attempt ...", 321 ms |
| reconnect.test.ts | 61 / 0 | 11.0 s | "checkIntegrity > checks presence and size ...", 509 ms |
| move.test.ts | 181 / 0 | 55.7 s | "FR-799 (R799 1): when the record cannot be written ...", 1.3 s |
| fr834-destroy-ends-jobs.test.ts | 27 / 0 | 31.3 s | "13. a job held in its finish step ...", 4.1 s |

Not run (they use `IndexHandle` or the sink only as plumbing): the capture, import, bulk, find, repo and job-journal
files the grep also lists. No test timed out.

Typecheck: `pnpm --filter @ao/library typecheck`, exit 0 (`FR833-typecheck.log`). Nothing under `apps/` changed.

## STOPs
- R-3 (the press point): did not apply; SQLite behaved as the design's A.6 says (above).
- No schema migration was needed; no sentence a person sees was needed; no permission check refused a command.

## Deviations from the design or the rulings, with the reason
1. Order: the rulings ask for L1, L2, L3, L4, L15 and L16 first against a `scrubLog` of steps 1 to 8. L4 and L15 need
   the handle's `scrubLog`, `logOwed` and retry, so the first commit holds all of C.2 (the handle and the open's
   scrub too), C.3 and C.1, but nothing of C.4. L5 to L11 were therefore written after that code; they were shown
   failing against the base commit's files instead.
2. L4: after the destruction the log is 0 bytes, so a second scrub would answer `scrubbed` (step 3). The test writes
   one row first, so that `handle.scrubLog()` meets frames with the outside connection still attached: `emptied`.
3. L3: "identical after" is compared with the second name's bytes read when the destruction's scrub begins (a
   wrapped `checkpointLog`), since the destruction's re-index writes into the log before it.
4. L6 and L7 make the scrub owed by a direct `handle.scrubLog()` with an outside reader, not through a destruction,
   so that fake timers (only `setTimeout`/`clearTimeout`) touch nothing of the repository's own steps.
5. L9 advances fake timers by `LOG_RETRY_MS` for the retry: `openIndexChecked` makes its handle with the default 30 s
   and has no option for it (none was added).
6. H1: "no page of the live file all zeros" became "no more all-zero pages than free pages" (with `secure_delete` a
   free page can be all zeros), plus the header and `integrity_check` on a fresh connection, and nothing opened on
   the linked name. H2 also asserts nothing opened. H5's "spy" looks at every handle opened on the log before its
   shredding by name.
7. `scrubLog`'s step 8 restores `busy_timeout` to the value it read before (1000), not to a literal 1000.
8. `reopen()` also clears `owed` when the new connection's open scrub succeeded (the design says only that a busy
   one owes; a stale "owed" would otherwise stay true after a clean reopen).
9. H6b needed a passthrough mock of `node:fs` (an `lstatSync` hook) in the FR-851 file, since the synchronous open
   has no other moment between its check and its open.
10. The observation change also covers the reads of the held file inside `destroyed-text-files.test.ts` (:180, :200,
    :211) and the bound test's variable was renamed `heldFds` (a `held` already existed there).

## Not built, and why
- Ruling Q4, the removal of the `-wal`/`-shm` of an index kept aside as unreadable (`openIndexChecked`, old :644):
  SQLite's own close of the failed open (`openIndexScrubbed`'s catch) already unlinks both, unzeroed, before that
  removal runs (probe `FR833-probe2.log`: after `SQLITE_NOTADB` and `close()`, the held log has link count 0 and its
  800 bytes). The removal finds nothing; zeroing that log needs another order of steps (the log opened before the
  failing open), so by the ruling it is not built. Its test was written, failed, and was removed.
- Ruling Q4, the swap's removal of the live `-wal`/`-shm` (old :344-345): after `handle.close()` the files exist only
  while another connection is attached and uses them. `shredIndexFile` there would open (and zero) the `-shm` under
  that connection, against Ruling R-5; and no test can show a fault without such a connection. Not built.
- Both become list entries for the coordinator.

## Uncertain
- L8 asserts a gap under 200 ms on a shared machine; it passed each run (2.1 s with the mutation: 1008 ms).
- L15's destruction waits the busy handler's full second at the switch back (the reader holds a read lock in
  rollback mode); this happens only when an outside program opens the index in that instant (B6).
- Q5: the whole scrub of a 50 MB live log took 317 ms (the checkpoint included); the zero-fill alone 62 to 72 ms.
- `close()` scrubs with the busy wait on (as today's close checkpoint did): a close while a reader holds the log
  waits up to a second, as before.
