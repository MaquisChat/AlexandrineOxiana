# Round 23, batch L (FR-815, R817/R818): review

Worktree `.claude/worktrees/kg-4`, branch `r23-l-lock`, range `4fd348d..981e46e`.

## Verdict: READY WITH FIXES

The head never writes a lock that the base would not have written. But one row of the table locks a person out of their
own library for far longer than 120 s beyond the base: a dead holder's lock file whose modification time is AHEAD of the
probe's (I-1). The fix is one line in `writtenLongAgo`.

## Table of point 1 (what the base did / what the head does)
"stale(a)" means stale by this computer's clock. "Probe" is `writtenLongAgo`.

| lock read | stale(a) | dead process of this host | probe outcome | base | head |
|---|---|---|---|---|---|
| absent | – | – | not made | write | write (no probe, test 11) |
| corrupt | – | – | not made | write | write (no probe, test 11) |
| ours | – | – | not made | write | write (no probe, test 11) |
| another's | no | any | not made | refuse | refuse (no probe, test 3) |
| another's | yes | yes | not made | write | write (no probe, test 10) |
| another's | yes | no | made, lock file older than 120 s | write | write (test 2) |
| another's | yes | no | made, lock file 120 s old or younger | write | **refuse** (test 1, 4) |
| another's | yes | no | made, NEGATIVE difference (lock file time after the probe's) | write | **refuse, for as long as the difference lasts + 120 s** (I-1, my R1) |
| another's | yes | no | made, both times the same constant (a file system that reports 0) | write | **refuse, always** (M-1, my R4) |
| another's | yes | no | a time not a number | write | write (test 7) |
| another's | yes | no | create fails EACCES/EROFS/EPERM | LockNotWritableError (from the lock's write, same folder) | LockNotWritableError (test 9) |
| another's | yes | no | create fails ENOSPC / EIO / EEXIST / ENOENT | write attempted (ENOSPC: it throws the raw error) | `true`, then the same write attempt: same as base (test 8 for EIO; the others by reading line 81) |
| another's | yes | no | stat of probe or lock throws | write | write (tests 5, 6) |
| another's | yes | no | the lock vanishes between read and stat | write | stat ENOENT, so `true`, then write: same as base (reading :86–89) |
| another's | yes | no | the lock REPLACED by a third opener C between read and stat | write over C's lock (C yields at its settle, or up to 30 s of two writers if C has passed its settle) | refuse, but names the dead holder A (M-2, my R3) |

No row writes a lock the base would not have written. Two rows (I-1, M-1) refuse where the base rightly took over, for
longer than 120 s.

## Findings

### Critical
None.

### Important
**I-1. A lock file whose time is ahead of the probe's locks out a dead holder's library for the whole difference, not for 120 s.**
`packages/library/src/lock.ts:87`: `made - held > STALE_MS` is false for any negative difference. So a dead holder of
another device whose `.lock` carries a modification time in the future, measured against a file made now in the same
folder, is refused until that future time + 120 s. The base took it over after 120 s by the heartbeat. A working shared
clock can never produce this case: the probe is made after the lock's last write, so `held <= made` (up to the file
system's time granularity). A negative difference therefore means (b) is NOT measuring one clock, and by R817 1 (a) should
then decide alone. Real causes: FAT-formatted disks keep local wall time without a time zone, so a lock written by a
computer in a time zone east of this one reads hours in the future. A client or copy tool that stamps a time ahead has
the same effect when the heartbeat does not move with it. The person sees "Read-only (locked by host-A). Changes are off
until the library is closed there." about a computer that is not using it. Nothing retries by itself (the service reopens
only on the person's action or after "the folder is gone"), and every reopen is refused until the clock passes the file's
time.
Evidence: a probe test (removed) with a 3 h old heartbeat and `utimes(.lock, now + 2 h)`. Head: `acquireLock` gives
`{acquired:false}` (`expected false to be true`). With the base `lock.ts` in place (`git show 4fd348d:… > lock.ts`,
restored with `git checkout`), the same test passes (`acquired: true`). This is exactly brief point 7's "a lock file whose
time is in the future … never worse": it is worse.
Smallest fix: treat a difference below a small negative tolerance as not measurable, e.g.
`return !Number.isFinite(made) || !Number.isFinite(held) || held - made > 2_000 || made - held > STALE_MS;`, with a test.
This stays never less careful: a live holder's lock is written before the probe, so with a shared clock `held <= made`.
A holder whose own clock is ahead and stamps its own file also carries a heartbeat ahead, so (a) already keeps it.

### Minor
**M-1. A file system that reports one constant modification time for every file (0, or the mount time) never lets a dead
holder of another device go.** `lock.ts:87`: `0 - 0 > STALE_MS` is false, so the lock is refused for ever, where the base
took it over. Evidence: probe test R4 (stat mocked to `mtimeMs: 0` for every file) showed `acquired: false`. Which real
mounts do this is not known here (some FUSE and WebDAV mounts are reported to). Fix: also treat `made <= 0 || held <= 0`
as not measurable.

**M-2. When a third opener takes the lock between the read and the probe, the refusal names the dead holder.**
`lock.ts:127` returns `existing`, the holder read before the probe. Probe test R3: the lock was replaced by host-C between
`readLock` and the `stat`. Head: `{acquired:false, holder: host-A}`, while C holds the lock (`expected 'host-A' to be
'host-C'`). The person reads "locked by host-A". The base wrote over C's lock instead (it returned `{acquired:true}` with
B's lock on disk), which is worse. So this is only a wrong name. Fix, if wanted: re-read the lock after a refusal by (b)
and name what is there.

**M-3. The sentence for a refusal by (b) after a copy or restore without times.** Probe test R2 (a library copied without
its times keeps a fresh `.lock`): within 120 s, `openLibrary` gives read-only, `locked-by-other-device`, lockedBy
`host-A`. The banner says "Changes are off until the library is closed there." That is untrue for a computer that is off,
and nothing tries again by itself: the person must close and reopen after 120 s. This is within the coordinator's 120 s
allowance, and the base shows the same sentence for a heartbeat younger than 120 s. Noted only.

## Point by point (beyond the findings)
- **3. A live holder whose clock is behind, on every caller.** `openLibrary` (library.ts:316–333): peekLock gives null,
  acquireLock refuses, and the library opens read-only (lock.test.ts test 13). `reacquire` (:383–415): refused, so
  `lockLost`. The service's reopen after "the folder is gone" (state.ts:2560) and the startup reopen (:1224) go through
  `openLibrary`. `takeOldCopyLock` (move.ts:1353–1360): refused, so `MoveNotAllowedError` before `markOld`. "Delete the
  old copy" (move.ts:1693–1701): peekLock is wrong (null), then `acquireLock` refuses, so it throws before the token is
  spent and before anything is deleted. A probe's LockNotWritableError is swallowed by the `.catch` into "in use", as the
  base's write error was. In every case the lock file is left byte for byte (acquireLock never writes before its
  decision). The only write is the probe, made and unlinked in the old root. The report's table of `peekLock`'s callers
  is correct; I checked each line. zotero-sync.ts:514 is read-only.
- **4. The probe.** It is made only for another's lock that is stale by (a) and is not a dead process of this host: one
  create and one unlink. Ordinary opens make none (tests 3, 10, 11 hold under mutation; see below). The second attempt
  after the settle makes no second probe when the lock vanished. Nothing in `packages/library/src` lists the library's
  root (I grepped `readdir` over root; attention, state and txn list `Projects/` and `.tmp/` only). `library.json` is
  read only by its exact name. A kill between create and unlink leaves `library.json.tmp-<16 hex>`, which the next
  writable repository open removes (R736 1 sweep; test 14). A holder's sweep removing an opener's probe mid-measure gives
  `stat` ENOENT, so `true`, which is the base's own take-over and no worse.
- **6. Tests.** Mutations, each restored with `git checkout -- src/lock.ts`:
  - dropping `!deadHere &&`: test 10 red;
  - `catch { return false }`: tests 5 and 6 red;
  - removing the `unlink` in `finally`: 6 tests red (1, 2, 4, 5, 6, 7);
  - letting NOT_WRITABLE fall through: test 9 red.
  The seven `library.test.ts` edits only add `utimes` to tests that fabricate a stale lock of another device. They still
  test (a)'s 120/121 s boundary, the settle, the heartbeat's demotion and R118 c. Every service and e2e fabrication
  (`heartbeatAt` grep, 19 sites) uses `new Date().toISOString()`, so the lock is LIVE. zotero-sync-routes:842 is this
  host's live parent pid. No flow there depends on taking over a fabricated stale lock.
- **7. File times.** With 1 s and 2 s truncation (probe test R5), a dead holder at 123 s is taken over and a live holder at
  30 s is refused. At exactly 121 s, a 2 s truncation can refuse for up to 2 s more: negligible. A future time: see I-1.
  Stamped by different clocks: if the holder stamps its own file with a clock behind, (b) says old, which is the base's
  result. If stamped ahead with a consistent heartbeat, the base also refuses. If stamped ahead with an independent
  heartbeat: I-1.
- **8. Limits and rules.** The diff touches only lock.ts, lock.test.ts and library.test.ts. No Vitest configuration and no
  `.github/` change. `LockInfo`, the file format, the code of `peekLock` and `startHeartbeat`, and every sentence are
  unchanged.

## Runs (foreground, nice -n 10, one at a time)
- `@ao/library`: lock.test.ts 14/14; library.test.ts 35/35; reconnect.test.ts 61/61; repo/txn-temp-sweep.test.ts 11/11;
  move.test.ts 181/181.
- `@ao/library-service`: open-library 26/26; library-back 34/34; your-library-routes 35/35.
- Typecheck: `@ao/library` and `@ao/library-service` clean.
- My probe file `packages/library/src/zz-r23l-review.test.ts` (R1–R5) was removed by its exact name. `git status --short`
  is empty.

## Could not check
- A real file server (SMB, NFS, AFP, WebDAV), a FAT32 or exFAT disk moved between time zones, or a cloud-sync client: how
  they stamp `.lock` and the probe. I-1's real-world trigger (FAT local time) is from general knowledge, not shown here.
  Only the code's answer to a future time is shown.
- Whether the move's copy of the root fails if a skewed opener's probe appears and vanishes during the copy
  (move.ts:533 skips only `NEVER_COPIED`; :896 cleans copied `*.tmp-*` at the destination). Not tested.
- The e2e suite (not run, as the brief says).
