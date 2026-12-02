# Round 23, batch L: third look (R821, range 037a5b8..76a9030)

## Verdict: READY

## 1. I-2 is closed
The suite now holds the test "R821: … 1 s times, a LIVE holder … library.json older". On the head it gives
`{acquired:false, holder}` and leaves the lock byte for byte. It is red against 037a5b8's `lock.ts` (1 failed, 20 passed).

I also re-ran my own case of the second look as a probe test, on real files with `stat` truncated to 1 s. The heartbeat
fell 250 ms earlier in the probe's second, and `library.json` was 40 s old. The result was `acquired:false` with the
lock unchanged. The probe test was removed by its exact name.

## 2. Minor 1 still lets a dead holder go
In the test "Minor 1", a `library.json` is now present and lock, probe and `library.json` all carry one time (0, or T).
The holder is taken over, as at the base.

The test "R821: … not to be had" covers `library.json` absent, its time not a number, and its read failing with EIO.
Each is taken over: the clock decides.

## 3. The changed row, and whether there is a new way to be locked out
**The changed row.** The lock's time equals the probe's, and `library.json` has a finite, different time. This was
"taken over" and is now "refused". No other branch changed (diff :99–105). The head therefore writes a lock only where
the base would.

**A new way to be locked out?** A dead holder is refused on this row only if its lock file was stamped in the probe's
own tick. That can come about in two ways:
- **Something re-stamped `.lock` at that very moment.** Examples: a copy, a restore, or a sync client delivering the
  file. That is the "re-stamped" case the coordinator already allows. The next attempt, a tick later, sees a small
  positive difference, and the existing rule refuses it for at most 120 s after the re-stamp. So nothing is added
  beyond that window.
- **A file system that gives files written lately one constant time, but `library.json` a different real one.** I know
  of no such file system and could not build one. Only there would the lock-out last, until `library.json`'s time
  matched.

## 4. All three files in one tick
This is the clock's rule, the base's. It needs the live holder to have written `library.json` in the same tick as its
heartbeat AND the probe. The holder writes `library.json` only when it opens and at library-level changes, not every
30 s. So the chance per attempt is (tick ÷ 30 s) × (the chance `library.json` was written in that tick):
- ext4 here (a tick of about 4 ms): about 1.5·10⁻⁴ × a small fraction;
- 1 s file times: about 3 % × the chance `library.json` was written in that same second.

Both are negligible.

## 5. Mutations of the new line
Each was restored with `git checkout -- src/lock.ts`.

| mutation | red tests |
|---|---|
| always true | 1: the R821 live test |
| always false | 2: Minor 1, and R821 "not to be had" |
| `meta === made` → `!==` | 2: Minor 1, and the R821 live test |

## Runs (foreground, nice -n 10)
- `@ao/library` `src/lock.test.ts`: 21/21.
- `src/library.test.ts`: 35/35.
- `pnpm --filter @ao/library typecheck`: clean.
- `git status --short`: empty.

## Could not check
I could not test on a real HFS+, FAT, exFAT, SMB or NFS volume. The 1 s times here are a simulation (truncation in
`stat`).
