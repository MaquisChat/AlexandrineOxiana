# Round 23, batch T — report (FR-806, FR-811, FR-710 remainder; R814)

Status: **DONE_WITH_CONCERNS** (Part A's residual, below; two items for a ruling).
Branch `r23-t-tests`, worktree `.claude/worktrees/kg-3b`, base 4fd348d, head **7a85b79**. Not pushed.

| commit | what |
|---|---|
| c8faba5 | FR-806: watch.test.ts, the 3-chunk test awaits the engine's resting state |
| 737c91b | FR-811: find/search.test.ts, the two requests compared in a fixed order |
| 77974f5 | FR-811: search-settings-routes.test.ts, the R326 tests await the runner letting go, and the wake itself |
| e454888 | Part C (ii): lists/run-journal.test.ts, the R676 test compacts on the kit's clock |
| 7a85b79 | Part C (i): the comment at the head of `scripts/clock-shift.mjs` |

No product code, no Vitest configuration and no `.github/` changed. No test loosened, skipped or deleted. No `it.fails`
was needed: no product fault turned up in A, B or C. Every mutation and probe of product code was reverted with
`git checkout <file>`. `git status --short` is empty.

## Part A — FR-806 (`packages/library/src/import/watch.test.ts`, "a file written in 3 chunks…", :340)

**Cause.** The failure in round 22's review was the test reaching its own 30 s limit ("cold transform 25 s", whole file
under load). Measured alone (phase times added for the run, then removed): project 22 ms, ready 32 ms, PDF built 134 ms,
last write 1342 ms, imported 3784 ms, end 6362 ms. So 5.7 s of the 6.4 s is fixed real time: the two 600 ms gaps, the
2 s stability period, and a `sleep(2500)` for "nothing more arrives". Under a cold, loaded run the work (and the event
loop) stretches on top of these fixed waits. The first PDF read loads pdfjs lazily, but that is 0.2 s even from a fresh
process, so it is not the cause. No 30 s run could be reproduced here: the cause is shown by the time budget, not by
a reproduction.

**Mend.** The `sleep(2500)` is replaced by the engine's true resting state: no listing under way, nothing waiting, and
the file's register entry (`w.origins(sid)`) holding the whole file (`size === pdf.length`). The test now also asserts
that entry exactly (`state: "in-library"`, the full size) and the counts (`cameIn: 1, waiting: 0`). The run alone
takes 3.8 s (it was 6.4 s). The stability period has no injected clock (`statusClock` covers only the status pushes),
and faking `Date` would break the file's afterEach guard (`lastWrite` against real ctimes), so the wait for the
import still runs on real time.

**Still able to fail.** With `const stability = 0` in `watch.ts:802`, the test is red: a part of the file came in
(`sha256` of the first chunk) and the whole file is noted `state: "changed"`. The original test caught this too, with
`at - lastWrite`.

**Residual (named, not mended).** The scenario's own 600 ms gaps between chunks still run on real time. With a gap
forced to 2600 ms (a probe), the test is red the same way, so a machine that delays a 600 ms sleep by more than 1.4 s
would turn it red. Only a stability clock seam in the product could close that (see NEEDS A RULING 3).

## Part B — FR-811

### `packages/library/src/find/search.test.ts`, "each service receives exactly the typed words…" (:520)
**Cause, proved.** `searchWorks` asks both services at once (`Promise.all`, search.ts:502). Before each request,
`HttpClient.get` looks for the lookup cache's folder (`readCache` → `realDir` → `fsp.lstat`, lookup/http.ts:531). These
lstats run on the thread pool, and the two can end in either order. Probe: the first `lstat` held 30 ms. The original
assertion then fails with OpenAlex's request first and Crossref's second, the same failure seen under load. Not a
product matter: the requests are independent, and the results keep the sources' order.
**Mend.** The recorded requests are sorted before the exact comparison. The headers loop is unchanged. Under the same
forced order the mended test passes. **Mutation:** an OpenAlex address with `&x=1` makes it red ("expected [Array(1)]
to deeply equal [ …(2) ]").

### `apps/library-service/src/search-settings-routes.test.ts`, "a save that still switches every copy service off…" (:930)
**Cause, proved.** The whole-pass failure is in `scratchpad/svc-run.txt:871`. Entry 2's "before" snapshot lacked
`library: {canStart:false, reason:"no-library"}` and `linkStart: true` (`{…(15)}` against `{…(13)}`). The view leaves
these out while the runner still holds the entry (`free = … && !atWork(e.id)`, find/runner.ts:582). The runner writes
the resting state (`record-complete`, `switched-off`) a moment before it lets the entry go (`running.delete` in
`start`'s `finally`, runner.ts:1237). `addAndSettle` returns on the written state alone. Probe: the let-go delayed
150 ms in `runner.ts`. The original test then fails with exactly the whole-pass diff (`library` and `linkStart`
missing from the snapshot). Not a product fault: the next read shows them. The screen polls, so a person would at
most see "Where to get it" appear a moment later.
**Mend.** `twoResting` (shared by the three R326 tests) now waits until `runner().atWork(pid, id)` is false for both
entries. The test at :930 no longer pauses 300 ms after the PUT. It awaits the wake itself: the runner's
`wakeSettings` is wrapped for the PUT, the test asserts exactly two calls (one per open project) and awaits their
promises, then the runner letting go. With the 150 ms probe, all three R326 tests pass. **Mutation:** with the wake
rewriting the resting copy entries (`const record = q.filter(copyRestsSwitchedOff)` in `wakeSettings`), the test is
red ("expected [ {…(11)}, {…(11)} ] to deeply equal [ {…(15)}, {…(15)} ]"). A mutation of `copiesOn = true` is not
seen by either version, because the copy part rests the entries unchanged. The sibling "a refused save wakes nothing"
keeps its 300 ms pause: a refused save starts no wake, so there is nothing to await.

## Part C — what the sweep found

How each row was checked: the file run alone under the sweep's instant, under the real clock, and under real time
+20 s (`AO_CLOCK_AT` = now+20 s; +3 s for the CLI, see its row). File-lock was also run at +45 s.

| test | class | evidence | done |
|---|---|---|---|
| fs/file-lock.test.ts "two holders never overlap…" | (i) | `fs/file-lock.ts:130` `stale: Math.abs(Date.now() - st.mtimeMs) > FILE_LOCK_STALE_MS`. Alone under C: 3 failed/15 ("expected 5 to be 1"); real: 15/15; +20 s: 15/15; +45 s: 3 failed | comment only |
| file-lock "two waiters … same stale lock…" | (i) | same line ("round 0: expected 2 to be 1") | comment only |
| file-lock "R306 c: … FUTURE-dated stale lock…" | (i) | same line | comment only |
| zotero-sync-settings.processes "a change to the settings beside an appended history record…" | (i) | `withFileLock` (zotero-sync-settings.ts:346) → file-lock.ts:130. Alone under A: 4 failed/12; real 12/12; +20 s 12/12 | comment only |
| … "a lock that stays taken: … after 5 seconds…" | (i) | same ("expected 37 to be ≥ 4900": the lock is taken over at once) | comment only |
| … "damaged content … set aside under the lock too…" | (i) | same ("resolved instead of rejecting") | comment only |
| … "the review's probe: two changes for two libraries…" (3 passes) | (i) | same. Whether it shows depends on the interleaving (a write lost: "round 1: expected [] to deeply equal ['user:1']") | comment only |
| export/project-export.test.ts "I1: … stale .partial folders are removed" | (i) | `export/project-export.ts:545` `Date.now() - st.mtimeMs > STALE_PARTIAL_MS` (1 h): the "young" folder is swept. Alone under C: 2 failed/24; real 24/24; +20 s 24/24 | comment only |
| project-export "R94 after FR-638: a crashed export…" | (i) | same | comment only |
| lists/run-journal.test.ts "…older build claimed is kept whatever the caps… (R676)" (pass B) | **(ii)**: not the year's end and not load | "all-done" is finished at the kit's clock (2026-11-10T09:30Z, export/test-kit.ts:33). `compactJobJournal` defaults `now = Date.now()`, and `prunable` drops a succeeded job older than 30 days (job-journal.ts:510). Red at 2026-12-11T00:00Z and 2026-12-31T23:59:57Z; green at 2026-12-10T09:00Z and under the real clock. **It would have turned red on the real clock after 10 Dec 2026.** | pinned: both compactions get `kit.clock.now.getTime()` through their existing `now` parameter. Green at B and at 2027-03-01. With the R676 exemption (`liveRun`) removed from the product, still red |
| apps/cli commands/zotero.test.ts "R306 b: … another program holds their lock…" (E, F) | (i) | the CLI child inherits the offset; the same file-lock.ts:130. Alone under E and F: red ("…'This computer's Zotero sync settings…' to be 'The Zotero sync settings are in use b…'"); real: green (16 s); +3 s: green | comment only (see the note) |

Also checked (named in the comment): service `zotero-sync-routes.test.ts`, its two "R306 b" tests. Under C both are
red; under the real clock both pass.

**The comment** (head of `scripts/clock-shift.mjs`): the shift cannot reach the file system's clock, so a FILE's time
compared with `Date.now()` sees every fresh file as old, or dated in the future. It lists the files that cannot be run
under the shift: library `fs/file-lock.test.ts`, `import/zotero-sync-settings.processes.test.ts` and
`export/project-export.test.ts`; cli `commands/zotero.test.ts`; service `zotero-sync-routes.test.ts`. None of them has
an injected clock for the file's time, so none was changed.

**Note (real clock, not mended).** The CLI's "R306 b" test writes a lock file once and then runs `ao` twice. Each run
waits out the 5 s bound, about 16 s in all. A lock 30 s old is "stale" by design, so if a loaded machine stretched the
two runs past 30 s after the lock's creation, the test would turn red under the real clock. Under +20 s it is red
already: an offset of about 17 s plus about 14 s of run time. The smallest mend in the test: refresh the lock's time
(`utimes`) right before each `ao`. Per the brief, a class-(i) test is not changed, so this is left for the coordinator.

## Part D — how the two locks judge "stale" (by reading; nothing changed)

**`withFileLock` (`packages/library/src/fs/file-lock.ts`)** guards the per-computer Zotero sync files in
`appConfigDir` (zotero-sync-settings.ts:6–9, :346).

| | |
|---|---|
| compared | the lock FILE's mtime (`lstat`, set by whoever's clock stamps the file: the file server's on a share) against THIS computer's `Date.now()`, either way (`Math.abs`, R306 c), bound 30 s. The time written inside is ignored (by design, header :14–16) |
| server clock AHEAD by > 30 s | every fresh lock looks future-dated and stale, so any waiter takes a LIVE holder's lock over at once: two holders |
| server clock BEHIND by > 30 s | every fresh lock looks old and stale: the same, two holders at once |
| covers it | `file-lock.test.ts:104` "R306 c: a lock dated more than the stale bound AHEAD of now… is taken over" and `:156` "…FUTURE-dated stale lock…". These assert the take-over, which on a skewed share is exactly what takes over a live lock. No test has a live holder under skew |
| harm | `stillMine` (R309 a) narrows a lost write to the instant between the check and the write. But under skew every contention is a take-over, so that instant is reached in ordinary use. The shifted sweep shows it: "the review's probe" lost a write ("round 1: expected [] to deeply equal ['user:1']"). This happens only when `appConfigDir` is on a network share, for example a network home folder |

**The library's lock (`packages/library/src/lock.ts`, `<library>/.lock`)**, taken in `library.ts:323` and `move.ts`,
with a 30 s heartbeat (`startHeartbeat`).

| | |
|---|---|
| compared | `heartbeatAt` written INSIDE the file by the holder (the HOLDER's clock) against this computer's `deps.clock()`: stale when `now - hb > 120 s` (lock.ts:52–53), or on the same host when the pid is dead. The file's mtime is never read, so the file server's clock plays no part |
| file server clock ahead/behind | no effect |
| the holder computer's clock BEHIND this one's by > 120 s | a LIVE holder's lock looks stale, so this computer takes it over (the 1.5 s settle sees it as its own). The holder notices only at its next heartbeat (≤ 30 s, `onLost`). Up to about 30 s of two writers at every such open |
| the holder computer's clock AHEAD | its heartbeat looks future-dated and never stale by time: a holder that died is kept as holder for (skew + 120 s). Not data loss, only a longer wait |
| covers it | `library.test.ts:214` "takes over after 121 s without heartbeat", ":222 still locked at exactly 120 s" (injected clock). No test of a future-dated heartbeat, nor of a live holder whose clock is behind |

## NEEDS A RULING

1. **`withFileLock` on a share whose clock differs by more than 30 s: two holders, and a lost write is possible** (Part
   D). A person would see a Zotero sync setting or a history record they changed in the app silently replaced by the
   command line's change made at the same moment, or the reverse. This needs the app's configuration folder on a
   network home folder. Smallest mend: judge the lock's age against the file system's own "now". The waiter's own
   freshly made file in the same folder gives one: the take-over file it creates anyway, or the failed `create`'s
   probe. Use `|ownFile.mtimeMs - lock.mtimeMs| > 30 s` in place of `Date.now()`; a clock difference then cancels out.
   No test marked `it.fails` was written, because the shift cannot model a file server's clock. A test would need an
   `lstat` seam in file-lock.ts.
2. **The library's lock across two computers whose clocks differ by more than 120 s** (Part D, not the file server's
   clock): about 30 s of two writers at each open. Smallest mend: before taking over a lock that is stale by the clock
   alone (another host), read it again after HEARTBEAT_MS + a margin. Take it over only if `heartbeatAt` has not
   changed: a live holder rewrites it every 30 s. This costs about 31 s only in that case. Recommendation: rule on
   whether this belongs with FR-806-like listed items or with the cloud-sync caveat that `startHeartbeat`'s comment
   already states.
3. **(Minor, tests.)** FR-806's residual: the 600 ms gaps between chunks remain real time. A `stabilityClock` seam like
   FR-801's `statusClock` would let the test drive the stability period. That is a product (seam) change, outside this
   batch.

## Runs (foreground, one at a time, `nice -n 10`)
- `packages/library` `src/import/watch.test.ts`: real ×5: 149/149 each (the first three in one command that the
  harness moved to the background after 600 s; I stopped it at once after the three had passed, and ran the other two
  alone); B: 149/149; C: 149/149.
- `src/find/search.test.ts`: real ×5: 120/120; B: 120/120; C: 120/120.
- `src/lists/run-journal.test.ts`: real ×5: 14/14; B: 14/14; C: 14/14. Also green at 2027-03-01T00:00Z.
- `apps/library-service` `src/search-settings-routes.test.ts`: real ×5: 41/41; B: 41/41; C: 41/41.
- `node --test scripts/clock-shift.test.mjs`: `# tests 4 # pass 4 # fail 0`.
- `pnpm --filter @ao/library typecheck`, `pnpm --filter @ao/library-service typecheck`: clean.
- Part C runs: as in the table (each file alone, shifted, real and real+20 s/+3 s).

Scratch: my own folder `scratchpad/r23t` (4 files) was removed file by file, then the folder itself. The sweep's files
were only read. One search of the scratchpad (a grep) was moved to the background by the harness and stopped at once;
it wrote nothing.
