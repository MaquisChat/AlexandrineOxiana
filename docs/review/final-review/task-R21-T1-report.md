# Round 21, T1 — the engine probes the library's folder (FR-786, R758): report

Worktree `.claude/worktrees/kg-1-look`, branch `r21-t1-folder-probe`, base 7a7125e (build request 20). Head commit **a03b8a9** `feat(library): a probe that knows when the library's own folder stops answering (FR-786)`. Not pushed. `git status --short` empty.

## What was built

- `packages/library/src/fs/library-folder-watch.ts` (new)
  - `LIBRARY_PROBE_EVERY_MS = 5_000` (:22).
  - `FolderWatchClock` (:25-31): the plan's `setInterval`, `clearInterval`, `now`, plus `defer(fn: () => void): void` (R758 3).
  - `LibraryFolderWatch` (:33-38): `silent()`, `stop()`.
  - Default clock (:41-54): an unref'd `setInterval`, `performance.now()` (never `Date.now()`, R735 2), `defer` = `setImmediate`.
  - `watchLibraryFolder(root, onChange, opts?)` (:56-):
    - default `stat` is `fsp.stat`; the target is `join(root, "library.json")`;
    - each tick: with no probe in flight it starts one and notes `now()`. With one in flight for `SOURCE_STALL_MS` or more, not yet silent and no check pending (:96), it calls `clock.defer`. Only if that same probe is still unanswered (and the watch not stopped) does it become silent and call `onChange(true)` once (:97-104);
    - the probe settling (answer OR error; a `stat` that throws at once also counts as an answer) clears it, and a silent watch calls `onChange(false)`. The settle is matched by identity token, so only the probe in flight counts;
    - `stop()` clears the interval. A stray tick, a pending deferred check or a probe that settles afterwards calls nothing and starts no `stat`;
    - nothing is logged.
- `packages/library/src/index.ts`: exports `LIBRARY_PROBE_EVERY_MS`, `watchLibraryFolder` and the types `FolderWatchClock`, `LibraryFolderWatch` (after the `SourceWait` line).

## Tests (`packages/library/src/fs/library-folder-watch.test.ts`, 11 tests)

They use a manual clock that holds `now`, fires the interval on `tick()` and runs the deferred checks after the waiting answers, plus a held `stat` spy. Every held probe is released in `finally` and by `onTestFinished`.

Every test failed first when the module did not exist. Then a first cut built to the plan's original rule (silence declared in the tick itself, `Date.now` default) was run against them; the tests marked ★ failed against it for their own reason and pass against the final code.

1. "a folder that answers every probe is never silent, and at most one stat is in flight" (20 ticks; max in flight 1; path is `<root>/library.json`).
2. "a probe held for 30 s makes the folder silent once; its answer clears it; a second hold is a second report": `[true]`, `[true,false]`, `[true,false,true]`.
3. "a probe held 29 s and then answered never makes it silent".
4. ★ "an error from the stat is an answer" `it.each(["ENOENT","EIO"])`: rejection at 31 s gives `[true,false]`; rejection at 1 s gives no call. Against the first cut, its 1 s half failed only because of a fault in my test (the next probe stayed held for 10 ticks). The test was corrected to answer each later probe; it was not a product fault.
5. "while one probe is held, further ticks start no second stat" (20 ticks, 1 call).
6. ★ "a probe whose answer is already waiting when the 30 s tick runs is not silence (R758 3)". The tick runs, the held `stat` is released in the same turn, then the deferred check runs: no `onChange`. Against the first cut: `[true,false]`.
7. "stop(): no tick runs; a held probe released after stop calls nothing" (also a stray call of the interval's function after stop: no stat, no call).
8. ★ "stop() between the 30 s tick and its deferred check reports nothing" (an addition; it pins the stop guard inside the deferral).
9. ★ "without a clock, the time is the monotonic one". Fake `setInterval` and `performance`; `Date.now` moved forward a year inside try/finally. Not silent at 25 s, silent at 30 s. Mutation `now: () => Date.now()` fails it.
10. "without a clock, the 30 s check waits for an answer already queued before it (setImmediate, R758 3)". An addition: the mutation `defer(fn){ fn(); }` passed every other test, so this test pins the default deferral. A real `setImmediate` answering the probe is queued before the 30 s tick, which runs synchronously. Result: no silence. The mutation fails it.

## Researcher-visible sentences
None.

## Existing tests changed
None.

## NEEDS A RULING
None.

## Not expected by the plan / notes
- The plan's `FolderWatchClock` lacks `defer`; R758 3 adds it, and it is built as a required member of the interface. A test or caller clock (T2's seam) must provide it.
- The first probe starts at the first tick (5 s after the watch starts), not at once, as the plan's rule says. So silence is reported at the earliest about 35 s after the watch starts, and 30 s after the probe began.
- `stop()` does not call `onChange(false)` on a silent watch. The plan says only that nothing is called afterwards, and T2 publishes `null` itself after the close returns.

## Runs (each alone, `nice -n 10`)
- `vitest run src/fs/library-folder-watch.test.ts`: Tests 11 passed (11)
- `vitest run src/fs/source-stop.test.ts`: Tests 12 passed (12)
- `vitest run src/reconnect.test.ts`: Tests 58 passed (58)
- `pnpm --filter @ao/library typecheck`: clean (tsc, no output)

## Fix round (after the review `task-R21-T1-review.md`)

Head commit **48d5a82** `fix(library): the folder probe never crashes the service on a listener's throw (FR-786)`. It is one commit on top of a03b8a9, not pushed, and `git status --short` is empty.

### What changed
- **I1:** `packages/library/src/fs/library-folder-watch.ts:69-81`. The helper `tell(now)` calls `onChange` and swallows a throw. Nothing is logged. It is used in the settle (:91) and in the deferred check (:115). The state (`silent`, `inflight`, `checking`) is already set before the call, so the watch goes on as if `onChange` had returned.
- **M3 (the coordinator's ruling):** `stop()` sets `silent = false` without a call (:125). The doc comments of `silent()` and `stop()` say so.
- **M2:** a test only. The branch at :94-98 is unchanged.

### Tests (in `library-folder-watch.test.ts`; now 15)
- `strayErrors()` (:121) records every `uncaughtException` and `unhandledRejection` while the test runs. Its listeners are removed by `onTestFinished`. Vitest's own handlers still see such an error as well.
- **"an onChange(true) that throws escapes not the deferred check; the watch goes on (manual clock)"** (:356). It failed first: the manual clock's `tick()` runs the deferred check, and the throw failed the test with `Error: listener fault`. It asserts `silent()` true; the later answer still gives `[true, false]`; no stray errors.
- **"an onChange(false) that throws in the settle is no unhandled rejection; the next tick probes again"** (:386). It failed first: `strays` held `[Error: listener fault]` from the `unhandledRejection` event. It asserts `silent()` false, a second `stat` at the next tick, and no stray errors.
- **"without a clock, a throwing onChange escapes neither the setImmediate check nor the settle"** (:418). The default clock is used, with a real `setImmediate` (only the interval and `performance` are faked). It failed first: `strays` held two errors, the `uncaughtException` from the `setImmediate` check and the `unhandledRejection` from the settle.
- **"a stat that throws at once is an answer: no silence, and the next tick probes again"** (:330). It passed on the code as it was, because it pins the existing branch. Against the reviewer's mutant, the throw would leave the tick inside `c.tick()` and fail the test. That is by reading only: the mutation run was refused (see below).
- **M3 assertions:** `expect(w.silent()).toBe(false)` was added to "stop(): …" (:298, after stop while silent, and again after the stray tick) and to "stop() between the 30 s tick and its deferred check…". The first failed first (`expected true to be false`). In the second, the watch was never silent, so it passed before the fix. No existing assertion was loosened.

### Refused
- **A mutation run, refused by a permission check:** one Bash command that would have planted the sync-throw mutant, run the file, then restored it with `git checkout --`. It was not tried again in another spelling. The file was checked afterwards and is intact. So the M2 test's catch of the mutant is shown by reading only.

### Runs (each alone, `nice -n 10`)
- `library-folder-watch.test.ts`: Tests 15 passed (15)
- `source-stop.test.ts`: Tests 12 passed (12)
- `reconnect.test.ts`: Tests 58 passed (58)
- `pnpm --filter @ao/library typecheck`: clean (tsc, no output)
