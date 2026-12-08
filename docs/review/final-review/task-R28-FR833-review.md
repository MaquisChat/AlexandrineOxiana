# Round 28, FR-833 (the index's log): the adversarial review

**Verdict: READY WITH FIXES.**

Branch `fr-833-index-log`, worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-821`, head 00db0a4 on base 4a42077.
Read: the rulings (Part 2 and the rules for all builders), the judged design, the builder's report, and the whole diff.
Logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28full/`
(names `FR833-rev-*`). Nothing was committed. At the end `git status --short` was empty and the head was still 00db0a4.

No finding reaches one of the things that must never happen. The core holds, and I checked it where the builder had not:
the builder's probe and every test of the branch use an "outside" connection that lives in the same process. My probe 2
used a real second process (a child `node` with better-sqlite3). An idle attached process makes the switch be refused
and TRUNCATE run ("emptied"). A process in a read makes a `wait: false` scrub come back "busy" in 1 ms. After that
process wrote, committed and closed, every row (ours and its own) was there after a close and reopen, and
`integrity_check` was ok (`FR833-rev-probe2.log`).

One product fault was found and proved. A background retry can still freeze the service for the busy handler's full
second (F-1). The other findings are guards that no test catches, and the design asks for a test of each guard.

## Findings

### F-1 (Important, product code): a background retry in the B6 state blocks the event loop for one second at every interval
- **What is wrong.** `tick()` calls `scrubLog({ wait: false })`, but `wait: false` turns the busy wait off only for
  step 8, the TRUNCATE (`db.ts`, the `previous`/`busy_timeout = 0` block). B6 is the state where an outside reader
  slipped in between the two switches: the database stays in rollback mode and the scrub is owed. In that state the
  tick takes steps 4 to 6, and step 6's `main.journal_mode = WAL` needs the write lock. Against a reader holding a
  read, it waits for the connection's whole 1 000 ms busy handler on the main thread. That happens again at every
  retry for as long as the reader reads. The design's B7 grafted the "small" design's tick precisely so that "a tick
  never freezes the service for a second", and the design and the report both describe L8 as "a tick never blocks".
- **Evidence.** Probe 1: `zz-probe-FR833-1.test.ts`, removed after the run. Its source is in
  `FR833-rev-probe1-source.txt` and its log is `FR833-rev-probe1.log`. A handle with `logRetryMs: 20`; the seam
  `indexSeams.betweenSwitches` opens a reader in a read; the mode is then `delete` and the scrub is owed. Over 1.5 s
  of ticks the event loop's longest gap was **1008 ms** (the assertion was under 200 ms). The same freeze happens once
  inside L15's destruction (the builder saw it there), but the tick repeats it every 30 s in production.
- **Reach.** An outside program has to open the index in the microseconds between the two switches and then hold a
  read. The freeze lasts until the next successful tick or the next open.
- **Fix.** Product code: under `wait: false`, set `busy_timeout = 0` around the whole scrub (both switches and the
  TRUNCATE) and restore the earlier value in a `finally`. Tests: an L8 variant that is first put into the B6 state
  (as probe 1 does) and asserts a gap under 200 ms, plus `busy_timeout` 1000 after the tick (see F-3).

### F-2 (Important, tests only): the "one timer only" guard has no test; with it gone, timers outlive the close
- **What is wrong.** In `IndexHandle.owe()`, the condition `this.timer !== undefined` keeps a second timer from
  starting. L7 never calls `owe()` while a timer is pending: each tick clears `timer` before it scrubs. L6 owes only
  once before the close.
- **Evidence.** Mutation O3 (the condition removed), log `FR833-rev-O3.log`: 26 of 26 passed. With the mutation, a
  destruction's three busy tries start three timers and keep a reference to only the last. `close()` clears that one,
  and the other two outlive the close (point f). They are `unref`ed and their `tick` returns on a closed connection, so
  today nothing harmful follows. But the guard is the only thing that keeps the rule.
- **Fix.** Tests only: in L6 or L7, owe twice while a timer is pending (two direct busy `handle.scrubLog()` calls, or a
  destruction's three tries), then assert `vi.getTimerCount()` is 1, and 0 after `close()`.

### F-3 (Important, tests only): the restore of `busy_timeout` after a background retry has no test
- **What is wrong.** Step 8 restores the busy wait it read before (deviation 7). No test reads `busy_timeout` after a
  `wait: false` scrub. L1's check of the pragmas (R-4) runs after a destruction's scrub, which uses the wait.
- **Evidence.** Mutation O12 (the restore removed), log `FR833-rev-O12.log`: 26 of 26 passed. With it, the
  connection's busy wait stays at 0 for the rest of the session after the first tick. Every later write, close scrub
  and swap scrub would then fail at once instead of waiting up to 1 s.
- **Fix.** Tests only: L7 (or L8) asserts `handle.db.pragma("busy_timeout", { simple: true })` is 1000 after each
  tick.

### F-4 (Important, tests only): `shredIndexFile`'s re-check before it removes the name has no test
- **What is wrong.** `shredIndexFile` no longer goes through `shredPath`. It re-implements the last step: "after the
  overwrite, `lstat` again; remove the name only when it is still the same regular file" (`rebuild.ts`,
  `if (now.isFile() && sameFile(now, st)) await fsp.rm(...)`). That step protects a person's file that is renamed onto
  the kept-aside name after the overwrite. The FR-851 tests pinned this step only for `shredPath`. The index function
  has its own copy now, and nothing tests it.
- **Evidence.** Mutation O5 (the re-check removed, the name always removed), log `FR833-rev-O5.log`. These all passed:
  `fr833-index-log` 26/26, `destroyed-text-files` 14/14, `destroyed-text-overtaken` 10/10, `destroyed-text` 26/26.
- **Fix.** Tests only. The file's `node:fs/promises` mock already hooks `lstat`: on the second `lstat` of a
  `corrupt-*` name, rename a person's file onto that name, then assert that the person's file is still there with its
  bytes.

### F-5 (Important, tests only): `openToOverwrite`'s link-count check (design F14, first half) is caught by no test, and the report does not say so
- **What is wrong.** Design section F, mutation 14, says "`openToOverwrite`'s `nlink` removed -> H4". H4 does not catch
  it alone, because `overwriteAndClose`'s `hasNoName` still refuses the write (the person's second name keeps the
  link count at 1). The report's mutation table lists only the `hasNoName` half of F14 and is silent on this one. It
  does name the same kind of gap for F1 and F13.
- **Evidence.** Mutation F14a, log `FR833-rev-F14a.log`: 26 of 26 passed. With both halves removed
  (`FR833-rev-F14ab.log`), H4 and H5 fail.
- **Fix.** Tests only: H4 asserts that nothing was opened on `library.sqlite` while it had two names
  (`spy.opened.map((o) => o.path)` does not contain `dbPath()`), as H1 and H2 already do since 00db0a4.

### F-6 (Important by the rule "a guard has no test", low reach; tests only): `reopen()`'s owe has no test
- **Evidence.** Mutation O16 (`reopen` never owes and always clears the owed flag), log `FR833-rev-O16.log`. These all
  passed: `fr833-index-log` 26/26, `destroyed-text` 26/26, `index.test.ts` 60/60.
- **Reach.** `reopen()` runs after the swap's rename and in the rebuild's catch. It finds the log busy only when an
  outside program reads the index file that was just put in place.
- **Fix.** Tests only: like L9, with an outside reader in a read at `afterClose` and kept through `reopen()`:
  `handle.logOwed` is true, and after the reader ends the retry clears it.

### F-7 (Minor, tests only): an existing test's name now says the opposite of the rule
- `destroyed-text-files.test.ts:195`: "a hard link to library.sqlite taken before a forced rebuild reads as zeros when
  it returns". After Q6 the test holds a read descriptor. Under ruling Q1(b) a hard link to `library.sqlite` is never
  zeroed (H4). The name should say "a read descriptor held on library.sqlite".

### F-8 (Minor, tests only): every test of "an outside program" uses a connection of the same process, and the tests read the live database and `-shm` by name while connections are open
- In-process connections share SQLite's lock bookkeeping. A cross-process connection goes through `fcntl` locks, and
  the branch never tests that. My probe 2 shows that it behaves the same, so this is no fault. One cross-process
  test would pin the press point for real outside programs.
- `rawIndexBytes()` (reads `-shm`) and `zeroPages()` / `readFileSync(dbPath())` open and close descriptors on the live
  database and `-shm` while the handle (and in L4 an outside connection) is open. Closing them drops the process's
  POSIX locks. In-process bookkeeping hides this, so no test passes for the wrong reason today. But the same rule that
  binds the product (R-5) is broken in the tests.

### F-9 (Minor, tests only): L8 depends on timing; G2's "close first" order is not sensitive to its guards
- L8 asserts that a gap stays under 200 ms on a shared machine. It passed in all my runs, and the builder names this
  too.
- G2 "close first" passes under mutations F15b and F15c (only "destruction first" fails), because with the close
  first the reason is the close's whatever the guards do. The test is harmless, but it pins nothing of its own.

### Checked and harmless (each deviation the builder named, and some he did not)
- **Order (R-3).** The first commit held all of C.1 to C.3 before the six press tests were green, not a `scrubLog` of
  steps 1 to 8 alone. The ruling's purpose (stop if SQLite misbehaves) was met: the press tests were red first
  (`FR833-1-press-red.log`) and the behaviour held. Probe 2 confirms it across processes.
- **L3, L4, L6, L7, L9, H1, H2, H5 deviations.** Each keeps the design's meaning. L4 needs a write before its second
  scrub, as the report says. H1's "no more all-zero pages than free pages" is weaker than the design's wording, but
  together with "nothing opened on the linked name", the header and a fresh `integrity_check` it is sufficient.
- **Deviation 7 (restore the value read).** Correct, but untested (F-3).
- **Deviation 8 (`reopen()` clears `owed`).** Correct, but untested (F-6).
- **Ruling Q4.** One of the three removals was built, in its own commit (a443fb8), with a test that fails without it
  (mutation O13 is caught by Q4a). The other two are reported as not built, as the ruling requires when more than one
  call would be needed. The reasons given are plausible: `FR833-probe2.log` shows SQLite's own close unlinking the log
  of an unreadable index, and :344-345 would need an open on a `-shm` in use.
- **Ruling Q5.** The write and its fsync took 62 to 72 ms at 50 MB, under the 300 ms the ruling names for "the write
  and its sync". Nothing asynchronous was built.
- **R-5.** Every open the branch adds is on a `-wal` (`openForOverwriteSync` in `scrubLog`; `openToOverwrite` in
  `emptyPassLog`), on a name with exactly one link (`shredIndexFile`, which never opens a name hard-linked to the live
  index or its `-shm`), or on side files whose database is missing (Q4). One race remains: a link made between
  `shredIndexFile`'s `lstat` and its open would make it open and close a descriptor on that file. It needs a program
  of the same user inside the library folder, the class the design's H.5 names.
- **Point (b).** `main.` qualifies every switch. L16 pins that TEMP survives. Mutation F12 (unqualified) is equivalent,
  as the design says.
- **Point (f).** `close()` clears the timer first; the timer is `unref`ed; `tick` stops on a closed connection.
  (F-2 is the untested guard.)
- **C.5.** `move.ts`, `destroy.ts` and `apps/` are untouched. No sentence a person sees, no migration, no library
  mutation.
- **Not in the design, harmless.** `sameFile` is now exported. When the handle is closed, `checkpointLog` sleeps
  twice (400 ms) before it returns, where the old code returned at once. That is C.3's exact wording.

## Mutations (each alone, the file restored with `git checkout` after the run; logs `FR833-rev-<id>.log`)

| Id | Mutation | Caught | By |
|---|---|---|---|
| F1 | `overwriteDetachedSync` without its `nlink` check | yes | H6c (fr851 file); not by L3 alone (the open's own check), as reported |
| F1b | `openForOverwriteSync` without its `nlink === 1` check | yes | H6a |
| F2 | step 8's TRUNCATE replaced by "not busy" | yes | L4 (and L5, L6, L7, L8, L9, L14) |
| F3 | `owe()` removed from `IndexHandle.scrubLog` | yes | L5, L6, L7, L8, L15 |
| F4 | `clearTimeout` removed from `close()` | yes | L6 |
| F5 | `wait: false` dropped in `tick` | yes | L8 |
| F6 | the constructor's `owe()` removed | yes | L9 |
| F7 | the open back to `checkpointTruncate` | yes | L10 |
| F8 | `emptyPassLog` back to TRUNCATE and DELETE | yes | L12, L13, H5 |
| F9 | the `finally` of `emptyPassLog` emptied | yes | L13 |
| F10 | the read of `main` after the switch back removed | yes | L1, L12; `destroyed-text.test.ts` (two corrupt-copy tests, the names) |
| F11 | `walRestored` ignored in `IndexHandle.scrubLog` | yes | L15 |
| F12 | `main.` dropped from the switch to DELETE | no | equivalent, as the design says (SQLite leaves TEMP alone) |
| F13a | `shredIndexFile` step 2 (link count above 1: name only) removed | yes | H1, H2 |
| F13b | step 3's link count on the handle removed | yes | H3 |
| F14a | `openToOverwrite`'s `nlink` check removed | **NO** | nothing (26/26). Finding F-5 |
| F14b | `hasNoName` removed from `overwriteAndClose` | yes | H5 |
| F14ab | both halves of F14 together | yes | H4, H5 |
| F15a | the old handle's close in the catch removed | yes | G1 |
| F15b | `&& !opts.signal?.aborted` removed | yes | G2 (destruction first) |
| F15c | the throw of the close's reason removed | yes | G2 (destruction first) |
| F16 | the seam read without the NODE_ENV check | yes | G3 |
| F17 | always switch (no "absent or empty" shortcut) | no | equivalent: an optimisation only (fr833 26/26, destroyed-text 26/26) |
| O1 | `openForOverwriteSync` without `sameFile` | yes | H6b |
| O3 | `owe()` without the "one timer" condition | **NO** | nothing (26/26). Finding F-2 |
| O4 | `close()` scrubs through the owing method (the order of close's steps) | yes | L6 |
| O5 | `shredIndexFile` removes the name without the re-check after the overwrite | **NO** | nothing (fr833, destroyed-text, -files, -overtaken all green). Finding F-4 |
| O6 | `shredIndexFile`'s symbolic-link branch removed | yes | `destroyed-text-overtaken.test.ts` "R880 3 (m1) ... links to an outside file, an outside folder, the live index, and a dangling one" |
| O9 | `emptyPassLog` no longer throws on a refused switch | yes | L13, H5 |
| O10 | the sink tries once instead of three times | yes | L5 |
| O12 | step 8 no longer restores `busy_timeout` | **NO** | nothing (26/26). Finding F-3 |
| O13 | Q4: `openIndexChecked` back to a plain removal | yes | Q4a |
| O14 | `scrubLog` opens the log AFTER the switch (order of steps) | yes | L1, L5, L9, L10, L11 |
| O16 | `reopen()` never owes | **NO** | nothing (fr833, destroyed-text, index.test.ts all green). Finding F-6 |
| O17 | `emptyPassLog` opens the pass's log AFTER the switch (order) | yes | L12 |

Probes: probe 1 (`FR833-rev-probe1.log`) **proved F-1**. Probe 2 (`FR833-rev-probe2.log`) showed the press point holds
against a real second process: no finding. Both files were removed by their exact names.

## Final runs (as the builder ran them; nothing timed out)

| File | Result | Duration | Slowest test |
|---|---|---|---|
| index/fr833-index-log.test.ts | 26 / 0 | 16.3 s | L5, 3.2 s |
| fs/fr851-overwrite-opens-what-was-checked.test.ts | 24 / 0 | 2.8 s | NF11, 189 ms |
| index/destroyed-text.test.ts | 26 / 0 | 10.4 s | "busy throughout: the destruction succeeds ...", 3.1 s |
| index/destroyed-text-files.test.ts | 14 / 0 | 5.8 s | "the destruction's checkpoint is awaited ...", 1.3 s |
| index/destroyed-text-overtaken.test.ts | 10 / 0 | 14.5 s | "the wait is bounded ...", 10.3 s (asserts the 10 s bound) |
| typecheck `@ao/library` | exit 0 | | `FR833-rev-typecheck.log` |

G4: the five slow tests now take 288 to 338 ms each.

## Questions for the coordinator

**Q1. F-1, the tick that blocks in the B6 state.** (a) Mend it in this branch: `busy_timeout = 0` around the whole
scrub under `wait: false`, restored in a `finally`, with an L8 variant in the B6 state. A few lines, in its own commit.
(b) Make it a list entry (it needs an outside program in a window of microseconds). **Recommend (a):** it is the
promise the design made in B7, and the mend is small.

**Q2. The test gaps F-2 to F-6.** (a) One commit of tests only, in this branch, before the join. (b) A list entry.
**Recommend (a):** each is a few lines in tests that already exist, and F-4 guards a person's file.

**Q3. Ruling Q5's 300 ms.** (a) It covers the write and its fsync (62 to 72 ms at 50 MB): no list entry. (b) It covers
the whole scrub (317 ms at 50.7 MB, most of it the checkpoint that TRUNCATE also does today): a list entry. **Recommend
(a):** the ruling says "the write and its sync", and the checkpoint is not new.

**Q4. The two removals of Ruling Q4 that were not built** (`openIndexChecked` :644, the swap's :344-345). (a) List
entries, as the ruling foresees. (b) Built now with another order of steps. **Recommend (a).**
