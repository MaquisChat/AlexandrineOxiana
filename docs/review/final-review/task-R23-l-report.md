# Round 23, batch L — the library's lock when two computers' clocks differ (FR-815, R817): report

Branch `r23-l-lock`, worktree `.claude/worktrees/kg-4`, one commit on 4fd348d: **981e46e**. Not pushed.
Status: DONE_WITH_CONCERNS (the concerns are in NEEDS A RULING: the probe's name, and one reading of "another device").

## What I built (packages/library/src/lock.ts, +51 / −6 lines, most of them comments)
- `isStale` (lock.ts:51–61): the rule has not changed. Its comment now says that a holder whose clock is AHEAD is kept for
  the difference plus STALE_MS (only a longer wait, R817 6), and that a holder whose clock is BEHIND looks stale while it
  is live, which is why `acquireLock` also asks the file system. The same-host-dead-pid test is pulled out as `deadHere`
  (:63). It is the same expression as before.
- `writtenLongAgo(root)` (:65–94), test (b). It makes a probe in the library's folder with an exclusive open (`wx`) and
  closes it. It then `stat`s the probe and then the lock file (in that order, so that a heartbeat between the two can only
  make the lock look younger). The result is `made − held > STALE_MS`. It returns **true (cannot be measured, so (a)
  decides alone, as today)** when the probe cannot be made for any other reason, when either stat throws, or when either
  time is not a finite number. If the probe's open fails with an error in `NOT_WRITABLE_CODES`, it throws
  `LockNotWritableError`, exactly what a lock that cannot be written gives today (R817 5). A failed exclusive open made no
  file, so nothing is removed then. In every other case the probe is unlinked in `finally`, also when a stat throws.
- `acquireLock` (:124–129): another's lock is refused when `!isStale` (as before), or when the holder is not a dead
  process of this host AND `writtenLongAgo` is false. The probe is made only when another's lock is stale by (a) and is
  not a dead process of this host. An absent, corrupt or own lock, a lock that is live by (a), and a dead process of this
  host make no probe. Nothing else changed: the settle, the second attempt, the heartbeat, `onLost`, `releaseLock`, the
  format, `LockInfo`, and every sentence.
- `peekLock` (:95–104): the code is unchanged and it stays a pure read with today's rule. Its comment says that under a
  clock difference it can say "not held" for a lock that `acquireLock` then refuses, and that a caller may write only
  after `acquireLock`.

## The probe: which file, its name, and why the sweep removes it and it does no harm
- Name: `tempPathFor(join(root, "library.json"))`, which gives `<library>/library.json.tmp-<16 hex>`. This is the
  engine's one convention for temporary files (fs/atomic.ts:22–30), not a new one.
- **Why not the brief's preferred option (the temporary file `writeFileAtomic` makes for the new lock):** the open's
  sweep of the root's leftovers deliberately leaves `.lock` out (repo/repo.ts:598–605, R736 1: "Not `.lock`: its writer
  may be live now"). `repo/txn-temp-sweep.test.ts:326` asserts that `.lock.tmp-3333333333333333` is KEPT. A probe named
  as `.lock`'s temporary file would therefore never be swept, and point (ii) would fail. Using it would also need a split
  `writeFileAtomic` (write, then commit later). `library.json` is in `ROOT_FILES_SWEPT`, so its leftovers are removed by
  every writable open, and no file outside lock.ts changes. This is the smaller change.
- Harmless: nothing reads `library.json.tmp-*`. `readMeta` reads `library.json`, the backups and attention skip
  `*.tmp-<hex>`, and `writeFileAtomic` of library.json picks a fresh random name with `wx`, so it cannot collide.
- Tested (lock.test.ts, "a probe left behind…"): the real probe's name is captured from a take-over and a file of that
  name is planted. `openLibrary` then opens read-write, and the writable repository open (`openTestRepo`) removes the file.

## The callers of `peekLock`
| caller | what it does on "not held" | `acquireLock` follows? |
|---|---|---|
| library.ts:316 `openLibrary` | goes on to `acquireLock` (:323) | yes, and a refusal opens read-only "locked-by-other-device" (tested: lock.test.ts, the skewed `openLibrary`) |
| library.ts:383 `reacquire` (back online) | goes on to `acquireLock` (:391) | yes, and a refusal calls `lockLost` |
| move.ts:1693 deleting the old copy | when the lock is not this process's own, `acquireLock` (:1698), and refuses unless it is acquired | yes |
| apps/library-service routes/zotero-sync.ts:514 `heldElsewhereSince` | returns undefined: the history is read without "running elsewhere". It is a pure read and writes or deletes nothing. It also counts only a lock with this computer's own deviceId and hostname, so one clock, and no difference can arise | not needed (no write) |
No caller treats "not held" as leave to write.

## Test files that fabricate or read a lock
| file | kind | changed |
|---|---|---|
| packages/library/src/library.test.ts | fabricates STALE (injected clock `now += 121_000`) | yes: a helper `lockUntouchedFor(ms)` (utimes of `.lock` back by ms) at :225, :234, :277, :287, :376, :443, :506 |
| e2e/reader.spec.ts:874 | live (`heartbeatAt` = real now) | no (read only, not run, as the brief says) |
| apps/library-service: documents-route :411, find-routes :566/:1596, library-back :472, look-up-again :334/:644, open-library :258, recovery-code :158, server :2961/:2981, source-availability :118, sources-list-pdf :114/:147, watched-folders-routes :1179/:1413, your-library-routes :747/:1142, zotero-sync-routes :806, zotero-sync-scheduler :1063 | live (`heartbeatAt` = `new Date()`, and the service's deps use the real clock; look-up-again moves only the service's `now`, not deps.clock) | no |
| zotero-sync-routes :842 | live, this host (`process.ppid`) | no |
| zotero-sync-routes :347/:1173 | the Zotero settings file lock (`file-lock.ts`), not this one | no |
| packages/library move.test.ts, reconnect.test.ts and the close/backup tests listed by a grep | read only, or remove `.lock` | no |
No test was loosened.

The tests at exactly 120 s and at 121 s (library.test.ts :222/:214): both now also give the lock file a modification time
121 s old. At 121 s, without this the take-over no longer happened (seen failing: "expected 'read-only' to be
'read-write'"). At 120 s, the old file time makes (b) say stale, so the test shows that this computer's 120 s alone
still decides the refusal. Without it the test would pass for the wrong reason. Also failing without the helper, and
now mended: :264 (close does not remove another's lock), :360 (heartbeat demotes), :427 (retries once in the settle),
:489 (R118 c). :273 ("re-reads after settleMs and yields") passed without the helper only because it was empty: it was
refused at once. With the helper it again tests the settle.

## New tests (packages/library/src/lock.test.ts, 14) and whether each failed first
`node:fs/promises` is mocked with the real `open`/`stat` as defaults. Opens inside the library are recorded ("watching
the directory"). No product seam was needed.
1. LIVE holder whose clock is 10 min behind, fresh file: `{acquired:false, holder}`, the lock byte for byte the same, one
   probe named as library.json's temporary file, none left. **Failed first** (`{acquired:true}`).
2. A holder that died (heartbeat and file 10 min old): taken over, probe gone. **Failed first** (no probe made). Mutation
   "(b) never stale": red.
3. A lock live by (a), with an old file: refused, nothing opened. Guard: passes on the base, as it should, because (b)
   never loosens.
4. The boundary of the file's age: STALE_MS − 5 s refused, STALE_MS + 5 s taken over. **Failed first.**
5–8. Cannot be measured, so (a) decides and the lock is taken over, and no probe stays: reading the probe throws (between
   its making and its reading; **failed first**: no probe), reading the lock's time throws, a time of NaN (probe and lock),
   the probe cannot be made (EIO). Guards on the base. The mutation "unmeasurable → refuse" turns all four red.
9. The probe refused with EACCES/EROFS/EPERM (the lock's own write would succeed): `LockNotWritableError`, the lock
   untouched. Guard. The mutation "fall through" turns it red.
10. Same host, dead process: taken over, no probe. **Failed first** (the watch then also counted the folder's fsync, a
    fault of the test, since mended). The mutation "probe here too" turns it red.
11. No lock, our own lock, a corrupt lock: no probe. Guard (the same history as 10).
12. `peekLock` under skew: null, nothing opened, then `acquireLock` refuses. **Failed first** (acquired).
13. `openLibrary` with a real live holder whose clock is behind (B's clock +10 min): read-only, "locked-by-other-device",
    lockedBy "host-A", A's lock kept. **Failed first** (read-write).
14. A leftover probe: the library opens, and the sweep removes it. **Failed first** (no probe name).
The mutation "no unlink in finally" turns tests 1, 2 and 4–8 red.

## What I could not show
The tests stand in for a file server with the local disk, one clock: "the lock file is fresh" means it was just written,
and "a holder that died" is `utimes` into the past. Not testable here, and not claimed:
- that a real server (SMB, NFS, AFP, a cloud-synced folder) stamps both files' modification times with its own clock.
  A client that sets times itself (some SMB clients on close, a sync client copying a file in with the writer's time)
  stamps the lock with the HOLDER's clock. Then (b) need not cancel the difference. In the worst case (b) says "old" and
  the result is today's take-over, never less careful. If the stamp is ahead, (b) says "young" and the lock is kept longer.
- NFS attribute caching can return a lock time that is up to the cache timeout old. The live holder's 30 s plus a
  typical 3 to 60 s stays under 120 s. A cache timeout set above about 90 s would make (b) say "old", which is again
  today's result.
- Not modelled: a holder whose writable open, by its sweep, removes another opener's probe in the instant between that
  opener's making and reading it. That opener then cannot measure, and (a) decides: today's result.

## NEEDS A RULING
1. **The probe's name.** The brief preferred `.lock`'s own temporary file, but the R736 1 sweep deliberately keeps
   `.lock`'s leftovers (repo.ts:598, txn-temp-sweep.test.ts:326). I used `library.json.tmp-<16 hex>`: the existing
   convention, swept, and no change to atomic.ts or the sweep. The alternative is to add `.lock` to the sweep. R736 1
   refused that because a live writer (this process's heartbeat, another opener) would lose its temporary file. I
   recommend keeping my choice.
2. **"A lock of ANOTHER device".** I read it as "any lock that is not ours and not a dead process of this host". A
   process of this host that is alive, with an old heartbeat (hung, or the host's clock jumped), therefore also gets the
   probe. That is only more careful: one that really stopped leaves an old file and is taken over as before. If
   "another device" was meant strictly (another hostname), it is one condition more.

## Runs (foreground, one at a time, `nice -n 10`)
- `@ao/library` `src/lock.test.ts`: 14/14. `src/library.test.ts`: 35/35. `src/move.test.ts`: 181/181.
  `src/reconnect.test.ts`: 61/61. `src/repo/txn-temp-sweep.test.ts`: 11/11.
- `@ao/library-service` `src/open-library.test.ts`: 26/26. `src/library-back.test.ts`: 34/34.
  `src/your-library-routes.test.ts`: 35/35. `src/server.test.ts`: 169 passed, 1 skipped (an existing skip).
- Typecheck `@ao/library` and `@ao/library-service`: clean.
- `src/repo/lock-mid-read.test.ts` (it locks projects, not the library's lock; I chose it by its name): the harness moved
  it to the background after 600 s. I stopped it at once (TaskStop), with no result, and did not run it again: it does
  not touch `lock.ts`'s rules.
- The e2e suite was not run, as the brief says. `e2e/reader.spec.ts` fabricates a live lock and needs no change.
- Scratch: one output file of mine, `scratchpad/r23l-server.txt`, removed by its exact name.

## Fix round (review READY WITH FIXES; rulings R819)

### What changed (packages/library/src/lock.ts)
- :80 `ONE_CLOCK_MS = 2_000`. :95 in `writtenLongAgo`, "cannot be measured" (so `true`, and the clock alone decides, as
  at the base) now also covers: `made === held` (Minor 1, an exact zero), and `held − made > ONE_CLOCK_MS` (I-1, a lock
  file stamped more than 2 s after the probe). A lock file stamped 0 to 2 s after the probe, or any time before it
  within STALE_MS, is "written just now". The comment at :73–78 says why, and that on 1 s or 2 s file systems an exact
  zero lets that one attempt follow the clock alone (accepted).
- :134–142 `acquireLock` (Minor 2): on "written just now" the lock is read again. If it is readable and not ours, the
  refusal names that holder. If it is absent, corrupt or ours, the loop goes round again: the next attempt decides by the
  same rules, as for a lock that vanished. This path never answers `acquired: true` itself. If it happens on the last
  attempt, the answer is a refusal naming the holder read in that attempt.
- Minor 3 not built (listed).

### Tests (lock.test.ts:230 onwards, 5 new, each seen FAILING against 981e46e's lock.ts with the same test file)
1. I-1, the reviewer's case: a heartbeat 3 h old and the file's time 2 h ahead: taken over. Failed first: refused.
2. The 2 s line, with the file system's times reported through the mocked `stat`: lock = probe + 2000 ms is refused (the
   lock byte for byte the same); probe + 2001 ms is taken over. Failed first (2001: refused).
3. Minor 1: equal times (0 and T) are taken over; a difference of 1 ms either way is refused. Failed first (0: refused).
4. Minor 2: the lock is replaced by host-C's just before the probe: `{acquired:false, holder: C}`, C's lock untouched.
   Failed first (named host-A).
5. Minor 2: refused by (b), then the lock is found gone or corrupt: round again, so taken over (B's lock). Failed first
   (refused).

**A finding that changed existing tests (no loosening):** on this machine's ext4, two files written one after the
other get the SAME modification time (200 of 200 pairs in a scratch measurement). With R819 2 (exact zero = cannot
be measured), a fabricated live lock written just before the probe was therefore taken over: the `peekLock` test and
the new Minor 2 test went red. `plantLock` now gives a planted lock a time 1 s in the past by default (a live holder's
heartbeat, which is up to 30 s old). The new Minor 2 test and the skewed `openLibrary` test do the same with `setAge(1_000)`.
The ruling's premise, "on a file system with nanosecond or 100 ns times a live holder never gives an exact zero", is
**not true here**. A live holder gives an exact zero when its heartbeat lands within the file system's tick before the
probe (a window of a few ms out of every 30 s). That attempt then follows the base's rule, which is the accepted
outcome, but the comment's wording should be read with this in mind.

### Rows of the reviewer's table that change
| case | base | head before | head now |
|---|---|---|---|
| lock file time more than 2 s AFTER the probe's (I-1) | write | refuse for the difference + 120 s | write (clock alone, as base) |
| lock file 0 to 2 s after the probe's | write | refuse | refuse (written just now; a live holder) |
| both times equal (constant-time fs, or the same tick) | write | refuse always | write (clock alone, as base) |
| lock replaced by a third opener C between read and probe | write over C | refuse naming A | refuse naming C |
| refused by (b), then the lock is gone or corrupt | (base wrote) | refuse naming the gone holder | round again, then write as for a vanished lock |
The rule holds: every new path either refuses or falls back to `true`, which is the base's own decision. A second
attempt decides by the same rules as the first. No path writes a lock where the base would not.

### Runs (foreground, nice -n 10, one at a time)
- `@ao/library` src/lock.test.ts 19/19; src/library.test.ts 35/35.
- `@ao/library-service` src/open-library.test.ts 26/26; src/library-back.test.ts 34/34.
- `pnpm --filter @ao/library typecheck`: clean.
- Scratch: two scratch dirs `r23l-*` made by the measurement scripts. Each removed its own files and its folder by exact
  name in the same script. My temporary copy `scratchpad/r23l-lock-fixed.ts` was removed by its exact name.

## Second fix round (review 2, I-2; ruling R821)

### What changed (packages/library/src/lock.ts)
- `writtenLongAgo`, :99–104: an exact zero (`made === held`) is no longer "cannot be measured" by itself. The time of
  `<library>/library.json`, a file this opener did not just write, is read. If it is finite and differs from the probe's
  time, the file system keeps real times and the heartbeat fell in the probe's tick: `false`, written just now, a live
  holder, refused. If it is the same time, or cannot be had (absent, an error, not a number): `true`, the clock alone
  decides, as before. The 2 s rule, the 120 s rule and the re-read on refusal are unchanged.
- The comment on `writtenLongAgo` (:73–80) now says exactly that, in place of "an exact zero in one tick follows the
  clock alone".

### Tests (lock.test.ts, in "R819: …")
- `stampTimes(probe, lock, meta = probe)` now also reports `library.json`'s time (by default the probe's: every file one
  time). `plantMeta()` writes a `library.json`.
- NEW "R821: a file system with 1 s times, a LIVE holder (clock behind) whose heartbeat fell in the probe's second,
  library.json older": probe = lock = T, library.json = T − 37 s, so `{acquired:false, holder}` and the lock byte for
  byte the same. **Failed first** against 037a5b8 ("expected { acquired: true } to deeply equal { acquired: false, … }").
  The equal times come from the mocked `stat`, as in the other R819 tests, not from `utimes` on a real 1 s file system.
- NEW "R821: an exact zero with library.json's time not to be had (absent, not a number, a read that fails)": taken over.
- CHANGED the existing "Minor 1: equal times …" test: it now writes a `library.json` first, so that "every file one
  time" includes library.json (the case the ruling keeps let through). Before, the fixture had no library.json, so the
  test would have passed through the "cannot be read" branch and not tested the one-time file system.
- These last two keep the base's behaviour, so they pass on 037a5b8 as they must. They were seen failing under a
  mutation (any exact zero treated as live, ignoring library.json): both red. The mutation was reverted from a copy, and
  the copy was removed by its exact name.

### The rule, re-proved
The only new outcome is `false` (refuse), and only where the old code returned `true` on an exact zero. Every other
branch returns what it returned before. The head therefore still writes a lock only where the base would have written
one: this change turns one "taken over" into "refused", and nothing the other way.

### Runs (foreground, nice -n 10, one at a time)
- `@ao/library` src/lock.test.ts 21/21; src/library.test.ts 35/35.
- `@ao/library-service` src/open-library.test.ts 26/26.
- `pnpm --filter @ao/library typecheck`: clean.
