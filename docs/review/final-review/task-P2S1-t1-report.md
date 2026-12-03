# Task P2S1-t1 — the timing core: report

Status: DONE. Branch `p2s1-t1-due-core`, head **4278dcb** (one commit on 755451f). Not pushed.

## What I built
- `apps/library-service/src/due-core.ts` (new): the interface in the plan's "Produces" block, as written.
  - Constants `CHECK_TICK_MS` 60_000, `CHECK_FIRST_RUN_MS` 120_000 (R827 (3)), `CHECK_STEADY_FLOOR_MS` 3_600_000 (:28-33).
  - `DueCore` (:80): one `setTimeout` re-armed in `finally` and `unref`'d (`arm`, :180); `start`/`stop`/`idle` as in the Zotero scheduler; `stop` wakes a pass waiting on a run and waits for the pass, not for the run.
  - `parts` (:278) works out the due time as the latest of: the core's start + `firstRunMs`; the group's `activate` + `firstRunMs`; the core's own last start (or `noteAttempt`) + `everyMs`; that start + `steadyFloorMs` on the steady clock alone; and `max(lastAttemptAt, countFrom)` + `everyMs`. A base dated in the future is pinned when first seen. Each "since" takes the longer of the wall and the steady clock (`after`, as in the Zotero scheduler). An unreadable date counts as no date. A non-finite or non-positive `everyMs`, a paused item or a stopped core give Infinity.
  - `passOnce` (:200): reads `items()` afresh, keeps the due items, sorts them by their own due time without the start floors (`natural`, so "oldest due first" holds even when the 2-minute floor makes every overdue item due at the same moment), asks `obstacle` and then `run`, and waits for the end. It reads the items again before the next run. A held item, or one whose run answered `attempted:false`, goes into the pass's `tried` set and is not looked at again until the next tick. `endedByLock` ends the pass. If a `forget` lands during a read or an `obstacle` call, the pass reads the items again.
  - `runOne` (:253): sets the own mark before `run`. On `attempted:false` it puts back the mark that was there before, but only if the mark is still its own (an identity check), so a `forget` during the run is never undone. A run that rejects counts as attempted and gets a fixed debug note.
  - `forget` (:138) drops the group's activation, own marks, future pins and `tried` entries. `memory` (:158) reports every group and key the core holds.
  - Debug notes are fixed text: "due core: the items could not be read; nothing was started" (said once until a pass succeeds; `items()` undefined counts as unreadable), "due core: whether an item may start could not be told; it waits" (once until a pass without that error), "due core: a run ended on an error". These are developer log notes, not sentences a person reads.
- `apps/library-service/src/due-core.test.ts` (new): the fifteen named tests, using the Zotero harness's pattern (fake `setTimeout`, `Date` and `performance`; a sleep is `vi.setSystemTime` with no timer fired).

## Tests: each seen failing first
1. The test file was run before `due-core.ts` existed: FAIL, module not found.
2. Then a do-nothing stub with the declared interface: **all 15 failed on their own assertions** (empty `starts`, NaN `dueAt`, empty `memory`, no notes, no timer).
3. Then the implementation: 15 passed.
4. Mutation checks, each restored afterwards. Each mutation broke exactly its own test:
   - no steady floor
   - no future pin
   - no group activation
   - a lock does not end the pass
   - no `tried` after a not-attempted run
   - no ordering
   - a note at every pass
   - no own count
   The "restore the old mark even after forget" mutation first survived, so I tightened the forget test (a mark noted before a not-attempted run during which the lock lands). After that the mutation fails it.

## Departures from the plan
- **No cache of the last `items()` read.** The plan says forget drops "every mark and cached item". The core needs no cache, so it keeps none outside a pass. `forget` drops the marks, pins and pass entries of the group. If Task 3 wants a cached read, that would be an addition.
- **Marks survive a stop and a later start,** as in the Zotero scheduler (own count "in this process"). The holder may call `forget` per project at a close if it wants the core empty.
- **Choices the plan does not settle:**
  - `obstacle` throwing is treated as held.
  - `run` rejecting counts as an attempt (fail toward fewer runs).
  - `dueAt` on a stopped core answers Infinity.

## NEEDS A RULING
None.

## New sentences a person reads
None.

## Runs
- `nice -n 10 pnpm --filter @ao/library-service exec vitest run src/due-core.test.ts --testTimeout 120000` → Test Files 1 passed (1); Tests 15 passed (15)
- `... vitest run src/zotero-sync-scheduler.test.ts --testTimeout 120000` (file unchanged) → Test Files 1 passed (1); Tests 43 passed (43)
- `nice -n 10 pnpm --filter @ao/library-service typecheck` → `tsc -p tsconfig.json`, no errors
- `git status --short` → empty.

## Uncertain
- `pnpm -r typecheck` (in plan Step 4) was not run. The brief named only the service's typecheck, and only the service changed.
- Housekeeping: my scratch copies for the mutation checks were in my own scratchpad folder and are removed by exact name.
