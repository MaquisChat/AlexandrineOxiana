# Round 18, batch C — FR-776 (the watched-folders test that hung under load): report

Branch `t18-c-watch`, worktree `.claude/worktrees/kg-3a`, base 765e02b, head **0b12d1b** (one commit, tests only).

## Verdict
**It is the test, not the product.** Both hangs of R699 (the 90 s test limit, then the 60 s `afterEach` close) come from
the test's ordering plus the order in which vitest runs its hooks. Stopping a watch does not wait forever in the product:
it waits for exactly one thing, the act in hand, and that act waits for exactly one thing, its register write. A real
write is a governed local append that ends (it is written or it throws). No product code is changed.

## Diagnosis, step by step

### Who waits on what (read from the code)
- Route `POST …/watch-origin/action` (`apps/library-service/src/routes/watched-folders.ts:862-891`): looks in the
  register on disk (`repo.watchOrigins`, :873, real file reads), then `settleWatchedFile` / `bringInNewVersion`.
- Engine (`packages/library/src/import/watch.ts`): an act on a running watch is a job (`live.exclusive`, :2568-2584);
  the job pushed synchronously; the loop runs jobs one at a time (`run()`, :2435-2437); a job first `await flush()`
  (:2574), which writes the waiting register lines through `repo.recordWatchedFiles` (:986-1018).
- `stopWith` (:2516-2545): refuses every job still queued (`jobs.splice(0)`, :2531 → `WatchStoppedError`, :2573), then
  waits for the loop (`await loopDone`, :2536), which is inside the job in hand, which is inside its write; then its own
  `flush()` (:2540).
- The test (`watched-folders-routes.test.ts`, FR-741 (2)) holds every `recordWatchedFiles` on a promise; it sent the keep
  (not awaited) and the bring-in (awaited), and stopped the watch on the **second completed** look
  (`if (++looks === 2) setImmediate(stop)`), then `letGo()` only **after** `await second`.
- vitest 3.2.7 runs `afterEach` before `onTestFinished` (`@vitest/runner/dist/chunk-hooks.js:1597` then `:1603`).

### The interleavings
- A (the one the test assumes): keep's look answers first → keep's job runs and waits on the held write → bring-in's
  look answers → its job queued → stop → bring-in refused 409 → `letGo()`. Passes.
- B (a busy disk: the two looks are concurrent file reads, either may finish first): bring-in's look answers first →
  **bring-in's** job runs and waits on the held write → keep's look answers (the 2nd completed) → stop → the **keep** is
  refused → `await second` waits on the held write, released only by the line after it → the test's limit (90 s).
  Then `afterEach` → `svc.close()` → `stopWatches` → the watch's stop waits on its loop → the bring-in's job → the held
  write, which `onTestFinished` lets go only after `afterEach` → the hook's limit (60 s). Then `onTestFinished` lets
  go, the late close returns and that `afterEach` goes on with `svc = undefined` — clearing the **next** test's freshly
  started service (and its `rm(tmp)` would remove the next test's folder): the R699 "TypeError: Cannot read properties
  of undefined (reading 'state')" at :1042 of the next test. Every step of R699's output is explained.

### Forced on purpose (temporary probes, not kept)
1. Interleaving B forced with held promises (the first look's answer held until the second's had been answered), today's
   counting kept. Output: `first (keep): [409, CONFLICT "Watching of this folder stopped…"]`;
   `second (bring) after 10 s: HUNG`; `writes asked (held): ["changed"]`, `watch.stopped: true`;
   `watch.stop() after 5 s: HUNG`; `svc.close() after 10 s: HUNG`; after `letGo()`: the bring-in answered in 100 ms and
   the close returned 124 ms after the release. So the stop and the close wait on that one held write and on nothing
   else.
2. A test that fails while a register write is held, with today's `afterEach` and `--hookTimeout 15000`: "close
   begins", never "close returned" (the hook ran into its limit). With the mend: "close returned after 33 ms".

### The product question
Can stopping a watch (and so closing the service, locking, quitting) wait for ever? Only if a governed register write
never ends. The job queued behind the act in hand is refused at once (:2531); the act in hand is waited for on purpose,
so that nothing is written after the stop returns (and so not after the lock is released; R247). A write that never
ends would equally hold the library's own close (`s.lib.close` waits for its store turn, `state.ts` close sequence), so
bounding the watch's stop would not make the close return, and would let the act's write land after the stop/lock.
A stop of one folder by its route is already bounded (`stopOne`, :359). I found no path in which a store turn is held by
something that waits for a watch's stop. No product mend; the guard test below pins the behaviour.

### Does `afterEach` hang for a reason of its own? Other tests of the same shape?
Yes: any test that holds `recordWatchedFiles` and ends before its own `letGo()` (a failed expectation, a timeout) hangs
the close for the hook's whole limit, whatever its ordering, because even with no act the stop's own `flush()` waits
on the held write and `onTestFinished` comes after `afterEach`. In this file five tests release a held promise only by
`onTestFinished`: R551 M5 (≈ :696, holds the look, not a write), `changedInMemoryOnly` (used by three R497 c / FR-741 (1)
tests), R497 c two folders, FR-741 (2). Only FR-741 (2) also had an ordering race; R551 M5 counts two looks but both are
held there, so either order is the same. The `holdFs` realpath holds (I2, I-A tests) are folder calls, which a stop
does not wait for (A6, `gate.giveUpNow`), so they cannot hang the close. In `packages/library/src/import/watch*.test.ts`
the held promises are folder calls or a download (`fetchContent`), which the stop does not wait for either, and the
held write at :3403 is a `repo.mutate` released inside the test before any stop: none has the shape.

## What was built (commit 0b12d1b, tests only)
- `apps/library-service/src/watched-folders-routes.test.ts`
  - :70-79 `letGoBeforeClose` + `letGoAtEnd(letGo)`: a held promise is let go at the start of `afterEach`, before the
    close, and still by `onTestFinished`; the five `onTestFinished(() => letGo())` lines now call `letGoAtEnd(letGo)`.
  - :178-208 `afterEach` takes its own test's service, folder, answers and log before closing, so that a close that
    returns late touches nothing of the next test's.
  - FR-741 (2) (≈ :1013-1028): each look's answer is taken up in turn (`answered` queue, released by `setImmediate`
    after the look, i.e. after its job is queued); the second act is asked for only once the first act's job is
    queued; the stop follows the second's. Every assertion of the test is kept unchanged.
- `packages/library/src/import/watch.test.ts` (new, in "the register … (Task W3)"): "FR-776: a stop while an act waits
  on the register's write returns once that write ends; the act queued behind it is refused; nothing is written after
  the stop". It holds the write of the watch's waiting line, asks for a settle (its job runs and waits) and a bring-in
  (queued), stops: the bring-in is refused with `WatchStoppedError`, the stop has not returned; after the release the
  timeline is exactly `written other.pdf:in-library`, `written paper.pdf:settled`, `act ended`, `stop returned`; the
  register is true (paper settled, other in-library), one original, no write after the stop.
  - Did it fail first? It passes on today's code (the product has no fault; it now guards the behaviour). To show it
    has teeth I made the stop not wait for the loop (`if (!inside)` → `if (false)`, temporary): the test failed on the
    timeline; restored at once (the diff of `watch.ts` is empty).
- The route test's mend could not "fail first" as a kept test (the new ordering cannot be overtaken); the before/after
  evidence is the two probes above.

## Sentences
None new or changed.

## Existing tests changed
- `watched-folders-routes.test.ts` "FR-741 (2): an act asked for while the watch runs…": its ordering (why: the race
  above); assertions unchanged.
- The same file's `afterEach` and the four other tests' `onTestFinished(() => letGo())` lines (R551 M5, the helper
  `changedInMemoryOnly`, R497 c two folders): now `letGoAtEnd(letGo)` (why: the close waits on the held write).

## NEEDS A RULING
None. (For information: the brief's product mend — refusing an act whose write "the stop can never see finish" — is not
built, because no such write exists in the product beyond a stuck disk, which would hold the library's own close the
same way, and bounding the stop would let the act's write land after the stop.)

## Found beyond the brief
- A timed-out `afterEach` in this file let its late continuation clear the next test's `svc` and remove its `tmp`: the
  real cause of the third failure in R699. Mended (`afterEach` uses its own test's values).
- `src/import/watch.scale.test.ts` is excluded by the library's vitest config (`**/*.scale.test.ts`); not run.

## Runs (last summary lines; load average 3.3-5.3 during them)
- routes file alone, 1: `Tests 59 passed (59)`, 137.1 s (FR-741 (2) 5.4 s)
- routes file alone, 2: `Tests 59 passed (59)`, 158.5 s (FR-741 (2) 6.0 s)
- routes file alone, 3: `Tests 59 passed (59)`, 138.9 s (FR-741 (2) 5.5 s)
- FR-741 (2) with the first look made 3 s slow (temporary): passed, 9.5 s
- `watch.test.ts`: `Tests 144 passed (144)`, 191.2 s (FR-776 guard 1.1 s)
- `watch-local.test.ts` 51 passed; `watch-closing.test.ts` 1 passed; `watch-settings.test.ts` 9 passed;
  `watch-choices.test.ts` 9 passed
- `pnpm --filter @ao/library typecheck`, `pnpm --filter @ao/library-service typecheck`: exit 0
- `git status --short`: empty
