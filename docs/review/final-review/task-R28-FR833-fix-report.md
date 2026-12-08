# Round 28, FR-833 (the index's log): the fixer's report (second fix round)

Branch `fr-833-index-log`, worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-821`. Start: head 00db0a4,
`git status --short` empty (checked). End: head 8967fcb, two commits, not pushed. Logs are in
`/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28full/` under the names
`FR833-fix-*`.

| Commit | Kind | What |
|---|---|---|
| 8342826 | product + its test | F-1: under `wait: false` the whole scrub runs with `busy_timeout = 0`, restored in a `finally`; test L8b |
| 8967fcb | tests only | F-4 (H3b), F-2 (L6b), F-3 (L7's reads), F-6 (L9b), F-8 (X1), F-7 (a test's name) |

## Product change (F-1), commit 8342826

`packages/library/src/index/db.ts`, 38 lines touched (24 added, 14 removed; most is the move of the existing
busy-wait block). `scrubLog` keeps its first check (a closed connection or one in a transaction: busy). Then, under
`wait: false`, it reads `busy_timeout`, sets it to 0, runs the scrub's steps, and restores the value read in a
`finally`. The scrub's steps (2 to 8, unchanged) moved into a private function `scrubSteps` in the same file, directly
below, so that the wait is off for both switches of journal mode and for the TRUNCATE fallback. The old busy-wait block
around the TRUNCATE alone is gone (it is now the outer one). The doc comment says the wait is off for the whole scrub.
Nothing outside `scrubLog` and its own steps changed; `IndexHandle.tick` already passes `wait: false`. One small
difference in behaviour: an exception escaping the steps (none is known) is now answered as `busy` instead of thrown,
which matches the function's "never throws".

Its test, L8b ("a tick in the B6 state (rollback mode, an outside reader in a read) never blocks; the busy wait is
restored after each tick"): a handle with `logRetryMs: 20`, a row written, the seam `indexSeams.betweenSwitches` opens
an outside reader in a read, one `handle.scrubLog()` (this one waits its second, before the measure). Then: mode
`delete`, owed. For 300 ms a 5 ms interval measures the event loop's longest gap and reads `busy_timeout` each time.
Asserts: longest gap under 200 ms; at least two ticks ran (spy on `handle.scrubLog`); every `busy_timeout` read was
1000 (F-3, shared); mode still `delete` and the log still owed; after the reader ends, WAL comes back and nothing is
owed; `busy_timeout` 1000; `integrity_check` ok.

- Red at 00db0a4, for the right reason: `FR833-fix-2-L8b-red.log`, "expected 1009 to be less than 200". (A first
  version, `FR833-fix-1-L8b-red.log`, failed earlier on its tick count, 1 tick in the window, because the one tick
  blocked; I moved the gap assertion first so the red run names the gap.)
- Green after the change: `FR833-fix-3-F1-green.log`, the whole file 27 of 27.

## Tests-only points, commit 8967fcb (each seen to fail under its mutation, the product file restored with `git checkout` and `git diff` clean after each)

| Point | Test | What it asserts | Mutation | Result | Log |
|---|---|---|---|---|---|
| F-4 (first) | H3b "a person's file renamed onto a kept-aside name after its overwrite is not removed: it keeps its bytes" | a `corrupt-z` copy; at the second `lstat` of that name (a new `beforeLstat` hook in the file's existing `node:fs/promises` mock, run before the real `lstat`) a person's file is renamed onto the name; after the destruction exactly two `lstat`s were made, the copy was overwritten first, and the name holds the person's bytes | O5: `shredIndexFile` removes the name without the re-check (`await fsp.rm(path, { force: true })` always) | caught: "ENOENT ... library.sqlite.corrupt-z" | `FR833-fix-mut-O5-H3b.log` |
| F-2 | L6b "owing again while the timer is pending starts no second timer; none survives the close" | fake timers; an outside reader in a read; three busy `handle.scrubLog({ wait: false })`: `vi.getTimerCount()` 1 after the first and after the third, owed; 0 after `close()` | O3: `owe()` without `this.timer !== undefined` | caught: "expected 3 to be 1" | `FR833-fix-mut-O3-L6b.log` |
| F-3 | L7 (two assertions added) and L8b | L7: `busy_timeout` is 1000 after each of the three ticks; L8b: every read during the ticks is 1000 | O12: the restore of `busy_timeout` removed (in its new place, the `finally` of `scrubLog`) | caught by both: L7 "expected +0 to be 1000", L8b "expected [ 1000, +0 ] to deeply equal [ 1000 ]" | `FR833-fix-mut-O12-L7-L8b.log` |
| F-6 | L9b "a reopen whose open scrub finds the log busy owes it, and the retry clears it" | `logRetryMs: 30`; an outside reader in a read, a row written, owed false; `handle.reopen()`: open, owed true; the reader ends: owed false within 2 s, mode `wal`, the live word found | O16: `reopen()` never owes, always clears `owed` | caught at the "owed true after reopen" line (test line 513): "expected false to be true" | `FR833-fix-mut-O16-L9b.log` |
| F-7 | `destroyed-text-files.test.ts` (old :195) | renamed to "a read descriptor held on library.sqlite before a forced rebuild reads as zeros when it returns; the new index works"; body unchanged | none (a name only) | - | - |
| F-8 | X1 "a child process in a read: the background scrub is refused at once as busy and the log owed; after the child ends, the retry zeroes the log" | see below | (a) `owe()` removed from `IndexHandle.scrubLog`; (b) the line `busy_timeout = 0` removed from `scrubLog` | (a) caught: owed "expected false to be true"; (b) caught: "expected 1003.37 to be less than 200" (L8 and L8b also failed: 1011 and 1008 ms) | `FR833-fix-mut-F3-X1.log`, `FR833-fix-mut-wait-X1-L8.log` |

X1 in detail: a child process (`node -e`, `child_process.spawn` with `process.execPath`, `better-sqlite3` resolved by the
test's own `createRequire`) opens the index, begins a transaction, reads, prints "reading", and waits on its stdin.
The parent (a handle with `logRetryMs: 50`) then writes a row holding a word, holds a read descriptor on the `-wal`
only, and calls `handle.scrubLog({ wait: false })`: `busy`, in under 200 ms, owed, mode `wal`, the word still in the
held log. The child is told to end (commit, close, exit 0). Within 2 s nothing is owed, the held log reads zeros
(size above 0, all bytes 0), mode `wal`, `integrity_check` ok, and the row is still there. The parent opens no
descriptor on `library.sqlite` or its `-shm` by name in this test; its only opens by name are on the `-wal`. A
`finally` kills the child if it has not ended. The child starts well inside the package's 30 s time-out: X1 takes
112 to 118 ms.

As the ruling asks, the existing in-process tests that read the live database or its `-shm` by name while
connections are open (accepted as test-only; they stay as they are):
- `fr833-index-log.test.ts`: L1, L4 (an outside connection also open), L5, L10 and L16 through `rawIndexBytes()`
  (reads `library.sqlite`, `-wal`, `-shm`, `-journal`); L9 and L10 through `crashBeforeScrub` (reads `library.sqlite`
  and `-wal` before the handle's close); H1 through `readFileSync(dbPath())` and `zeroPages()`. (L5 also reads the
  `-wal` by name, which the rule allows.)
- `destroyed-text.test.ts` (10 calls of `rawIndexBytes()`) and `destroyed-text-files.test.ts` (4) read them the same
  way.

## STOPPED: F-5

The ruled assertion (H4: "no handle on `library.sqlite` was opened while it has two names", i.e.
`spy.opened.map((o) => o.path)` does not contain `dbPath()`) fails on the unmutated product: `FR833-fix-4-tests.log`,
"H4 ... expected [ …(2) ] to not include '/tmp/ao-fr833l-.../Lib/library.sqlite'". The reason is in `rebuild.ts`
`openToOverwrite`: it calls `openForOverwrite(path, st)` (which opens and checks only the identity) and checks the link
count on the opened handle afterwards, then closes it. So a handle on `library.sqlite` IS opened (and closed at once)
while it has two names; the spy records that open. Making the assertion pass needs a product change (a link-count check
on the `lstat` before the open, as `shredIndexFile` has). By the rules I stopped this point: the assertion was removed
again, H4 is unchanged, no product change. At that moment the handle is opened after `handle.close()` (no connection
uses the file), so ruling R-5 is not broken by it. Not built, only noted: a test that would catch F14a without a product
change would assert that every handle opened on `library.sqlite` is already closed (`fd === -1`) when the existing seam
`rebuildSeams.renameFails` is called (right after `openToOverwrite(dest)`); I did not build it, since it is not what is
ruled.

## Probes

No probe was ruled for this round. The reviewer's probe 1 is now the test L8b (red 1009 ms at 00db0a4, green after
8342826). The reviewer's probe 2 (a second process) is now the test X1 (green; the press point holds across processes:
busy at once with a reader in another process, zeros after it ends).

## Test results (final runs, one file at a time, `nice -n 10`, foreground; nothing timed out)

| File | Passed / failed | Duration | Slowest test | Log |
|---|---|---|---|---|
| index/fr833-index-log.test.ts | 31 / 0 | 20.9 s | L5, 3.2 s | `FR833-fix-5-fr833-final.log` |
| index/destroyed-text-files.test.ts | 14 / 0 | 6.0 s | "the destruction's checkpoint is awaited ...", 1.3 s | `FR833-fix-6-destroyed-text-files.log` |
| index/destroyed-text-overtaken.test.ts | 10 / 0 | 13.9 s | "the wait is bounded ...", 10.2 s (asserts the 10 s bound) | `FR833-fix-6-destroyed-text-overtaken.log` |
| index/destroyed-text.test.ts | 26 / 0 | 9.2 s | "busy throughout: the destruction succeeds ...", 3.1 s | `FR833-fix-6-destroyed-text.log` |
| fs/fr851-overwrite-opens-what-was-checked.test.ts | 24 / 0 | 3.1 s | NF11, 163 ms | `FR833-fix-6-fr851.log` |
| index/index.test.ts | 60 / 0 | 9.4 s | "I2: a checkpoint that cannot complete aborts the rebuild ...", 1.1 s | `FR833-fix-6-index.log` |
| index/rebuild-interrupted.test.ts | 13 / 0 | 3.8 s | "openIndexChecked marks a missing index ...", 248 ms | `FR833-fix-6-rebuild-interrupted.log` |
| index/annotations-cap.test.ts | 6 / 0 | 16.0 s | "CJK, encrypted (in memory) ...", 3.0 s | `FR833-fix-6-annotations-cap.log` |
| typecheck `@ao/library` | exit 0 | | | `FR833-fix-typecheck.log` |

The brief names `src/fr851-overwrite-opens-what-was-checked.test.ts`; the file is at
`src/fs/fr851-overwrite-opens-what-was-checked.test.ts`, which is what I ran. `src/repo/lock-mid-read.test.ts` was not
run, as the brief says.

In the new and changed tests of fr833-index-log.test.ts: L9b 2.1 s, L8b 1.3 s, X1 118 ms, H3b 85 ms; L6b and L7 take
about a second each (the close's or the first scrub's busy wait).

## Uncertain

- L8b, like L8, asserts a gap under 200 ms on a shared machine; it passed in each of my runs (green runs 1.3 s for the
  test). X1's "under 200 ms" for the refused scrub is a timing bound too (measured 1 ms by the reviewer).
- The test hook `beforeLstat` added to the file's `node:fs/promises` mock is test infrastructure, not an assertion
  change; no existing test uses it.
- F-5 is stopped (above); F14a stays uncaught by any test.

No permission check refused a command. No file was removed from the scratch folder. No sentence a person sees, no
migration, no library mutation. Nothing under `docs/` changed.

`git status --short` at the end: empty.
