# Round 23, batch L: second look (fix round, R819/R820)

Worktree `.claude/worktrees/kg-4`, branch `r23-l-lock`, range `981e46e..037a5b8`.

## Verdict: READY WITH FIXES

The fix does what R819 says. Every new path either refuses, or falls back to the base's own rule. No path writes a lock
the base would not have written. All five new tests fail against 981e46e and go red under the mutations asked for.
One finding remains (I-2). It is not a breach of the batch's rule ("never less careful than the base"). It is about how
much FR-815 actually protects on the file systems where the fault lives. On a disk with 1 s or 2 s file times, the exact
zero that R819 2 counts as "cannot be measured" happens to a LIVE holder on roughly 1 attempt in 30 (1 s times) or 1 in
15 (2 s times). That attempt then takes over a live, skewed holder, exactly as the base did. A cheap discriminator exists
(below). If the coordinator accepts the residual as ruled, the verdict is READY.

## Changed rows of the table

| case | base | 981e46e | 037a5b8 |
|---|---|---|---|
| lock file time more than 2 s after the probe's | write | refuse (difference + 120 s) | write, by the clock alone, as base (test "I-1 … 2 h AFTER") |
| lock file 0 < Δ ≤ 2 s after the probe's | write | refuse | refuse (2 s line test) |
| exact zero (constant-time file system, OR a live heartbeat in the probe's tick) | write | refuse always | write, by the clock alone, as base (Minor 1 test; see I-2) |
| replaced by C before the probe | write over C | refuse, naming A | refuse, naming C; C's lock untouched (Minor 2 test) |
| refused by (b), then re-read is absent / corrupt / ours | write | refuse, naming A | `continue`: the next attempt re-reads and decides by the same rules. On the last attempt: refuse, naming A |

**The second pass (point 1).** It never acts on the first pass's reading: it calls `readLock` again.
- **A lock that vanished and came back** (the live holder rewrote it) is read as another's lock. It is stale by (a)
  under skew, the probe finds it fresh, and it is refused.
- **"Corrupt".** A torn read of the holder's rewrite cannot happen on a local file system: the heartbeat writes through
  `writeFileAtomic`, a temporary file and then a rename, so a reader sees either the old file or the new one. But
  `readLock` also returns "corrupt" for ANY read error other than ENOENT (lock.ts:37–39), for example a transient EIO
  on a network share. The second pass writes only when ITS OWN read is absent, corrupt or ours. The base writes on
  exactly those readings, so this is never less careful than the base.
- **Ours.** Our own lock: the base writes there too.
- **`continue` on the last attempt** falls out of the loop. It returns `{acquired:false, holder: last}`, with
  `last = existing` (lock.ts:140–141, :166). It never answers `acquired: true`.

## Findings

### Critical
None.

### Important
**I-2. On file systems with 1 s or 2 s times, a live holder whose clock is behind is still taken over on about 1 attempt in 30 or 1 in 15.**
`packages/library/src/lock.ts:96`. `made === held` counts as "cannot be measured", so the clock alone decides, and it
calls the skewed live holder stale.
- **Evidence:** a probe test (removed). `stat` reports times truncated to whole seconds (HFS+-like). A live holder
  whose clock is 10 min behind has its heartbeat 250 ms before the probe, in the same second. `acquireLock` gave
  `{acquired:true}` and B's lock replaced A's (`expected true to be false`).
- **Chance:** about one tick ÷ 30 s per attempt (see the measurement below):
  - ext4 here: about 0.015 %;
  - exFAT (10 ms times): about 0.03 %;
  - HFS+ (1 s times): about 3.3 %;
  - FAT32 (2 s times): about 6.7 %.

  External disks formatted Mac OS Extended or FAT are exactly where a library moves between two computers.
- **Consequence:** the base's take-over of a LIVE holder: two writers until the holder's next heartbeat, up to 30 s.
  This is the fault FR-815 exists to prevent.
- **Cheap discriminator (not built; does not reopen Minor 1):** on an exact zero, also `stat` a file this opener did NOT
  just write, such as `library.json`. It costs one read and no write.
  - If its time is ALSO equal to `made` (a file system with one constant time; or library.json itself written in the
    same tick, which is rare), call it "cannot be measured", as now.
  - If it differs, the file system is ticking and the zero is a same-tick heartbeat: "written just now", refuse.
  - If library.json cannot be read, call it "cannot be measured" (the base).

  A file system with one constant time gives library.json that same time, so it is still let through, and Minor 1 stays
  closed. The leftover case is a live holder's heartbeat AND library.json both in the probe's tick. On a coarse file
  system that means library.json was written within the same second as the heartbeat: rare, and it costs only the base's
  rule.
- **My judgement:** on fine-grained file systems (APFS, ext4, NTFS) the residual is negligible and acceptable. On
  HFS+/FAT, 1 in 15 to 1 in 30 opens under skew is not negligible. The discriminator removes it at the cost of one stat.
  A lock-out for good on a constant-time file system is worse than this residual. If the choice is only between those
  two, R819 2 is the right one.

### Minor
None new. Minor 3 of the first look is listed by ruling, and was not re-examined.

## Point 2: the lines and the mutations (each restored with `git checkout -- src/lock.ts`)
- **The fix round's tests against 981e46e's `lock.ts`:** 5 red, 14 green. The five red tests are: I-1 2 h, the 2 s
  line, the exact zero, Minor 2 naming C, and Minor 2 gone/corrupt.
- **Mutations:**
  - `held - made > ONE_CLOCK_MS` → `>=`: 1 red (the 2 s line).
  - `ONE_CLOCK_MS = 0`: 2 red (the 2 s line; the exact zero, through its ±1 ms half).
  - `made === held` removed: 1 red (the exact zero).
  - the re-read replaced by `existing`: 2 red (both Minor 2 tests).
- Head: 19/19.

## Point 3: measurement (ext4 on this machine, Node, 200 pairs per delay)
Method: write the "lock", busy-wait d ms, make the probe with `open(wx)`, then compare the two `mtimeMs` values.

| d (ms) | 0 | 1 | 2 | 4 | 8 | 16 |
|---|---|---|---|---|---|---|
| equal times | 200/200 | 199/200 | 200/200 | 149/200 | 0/200 | 0/200 |

The window is one kernel tick, about 4 to 5 ms (coarse clock). Per attempt against a 30 s heartbeat, that is about
4.5/30 000, roughly 0.015 %. The scratch script and its folder were removed by exact name.

## Point 4
- The first look's case (a heartbeat 3 h old, the file's time 2 h ahead) is now taken over: test "I-1 … 2 h AFTER" passes
  on the head and fails on 981e46e.
- A live holder whose lock is stamped after the probe is refused: the 2 s line test covers +2000 ms, the exact-zero test
  covers +1 ms, and the lock stays byte for byte. That covers the +1 s case.

## Point 5
The Minor 2 test names C and leaves C's lock JSON-equal. On that path the only writes are the probe (made and removed)
and nothing else: there is a `readLock` and a `return` (lock.ts:136–138).

## Point 6
The planted "live" locks are now 1 s old (`plantLock` default; `setAge(1_000)` in the skewed `openLibrary` test and in
Minor 2). Each still tests what it did: a holder that heartbeat recently is refused by (b) under skew.
- The live-skewed test, the `peekLock` → `acquireLock` test and the skewed `openLibrary` test would all go green-to-red
  if (b) were dropped. The mutation "never consult (b)" makes 1 s and a fresh file alike taken over.
- What they no longer cover is a heartbeat in the probe's own tick. That is now, by R819 2, the base's rule (I-2).
- Tests that pass an explicit age (dead holders, 10 min; the boundary ±5 s) are unchanged.

## Runs (foreground, nice -n 10, one at a time)
- `@ao/library`: lock.test.ts 19/19 (plus the mutation runs above); library.test.ts 35/35.
- `@ao/library-service`: open-library.test.ts 26/26.
- `pnpm --filter @ao/library typecheck`: clean.
- My probe test `packages/library/src/zz-r23l-review2.test.ts`, and the scratch script `r23l2-measure.mjs` with its
  folder, were each removed by exact name. `git status --short` is empty.

## Could not check
- Real HFS+, FAT32, exFAT, SMB or NFS volumes. The I-2 chances are tick ÷ 30 s, from each format's documented time
  resolution; only the 1 s truncation was simulated.
- Not shown by a test: a pre-existing edge. When the first attempt goes to the new `continue` and the second attempt's
  own write vanishes during the settle, the answer is the base's `holder: last` naming this computer itself. The base
  reached that only after two vanishings in the settle; now one refusal by (b) and one vanishing suffice. It is rare, and
  it only refuses.
