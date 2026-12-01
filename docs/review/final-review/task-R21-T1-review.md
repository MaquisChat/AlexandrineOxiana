# Round 21, T1 (FR-786, R758): review

Worktree `.claude/worktrees/kg-1-look`, branch `r21-t1-folder-probe`, range 7a7125e..a03b8a9. Reviewer did not build it.

## Verdict: READY WITH FIXES

One Important finding: an `onChange` that throws ends the service.

## Important

**I1. An `onChange` that throws crashes the process, in both places it is called.** `packages/library/src/fs/library-folder-watch.ts:99-104` (the deferred check) and `:74-80` with `:87` (the settle).
- **What happens.**
  - In the deferred check, the throw escapes a `setImmediate` callback. That is an uncaught exception, and the process exits with code 1.
  - In the settle, `answered` is the handler of `pending.then(answered, answered)`. A throw rejects the derived promise, and nothing handles it. Under Node 22's default (`--unhandled-rejections=throw`) the process exits with code 1.
  - The service installs no `uncaughtException` or `unhandledRejection` handler. I grepped `apps/library-service/src` and `scripts`: only SIGTERM and SIGINT handlers at `main.ts:101-102`. The launcher passes no `--unhandled-rejections` flag. In T2 the callback is `events.publish` plus `lockPending` reads, so a single throw there would end the service for as long as a library is open.
- **How I know.** I ran two real Node 22.23.4 scripts (tsx), using the module itself with a 20 ms interval and a clock that jumps 31 s:
  - `onChange(true)` throws: the output is `onChange true`, then `EXIT code 1`, `Error: boom in onChange(true)`. The "still alive at 500 ms" line never prints.
  - `onChange(false)` throws after the probe is released: the output is `onChange false`, then `EXIT code 1`, `Error: boom in onChange(false)`.
- **The state is consistent before the throw.** `silent` is set at :78 and :102, and `checking` is reset at :100. So swallowing the throw is safe.
- **Smallest fix.**
  - Add `const tell = (s: boolean) => { try { onChange(s); } catch { /* a listener's fault never ends the service; nothing is logged */ } };` and use it at :79 and :103.
  - Add a test: "an onChange that throws escapes neither the deferred check nor the settle". It would make Vitest report an unhandled error if the code regresses.

## Minor

**M1. A probe waiting for a free file thread counts as the library's folder not answering.** `:72` and `:96`: `started` is taken when `stat` is queued, not when it runs.
- **What happens.** If all 16 threads are held elsewhere, the probe's `stat` waits in libuv's queue and L1 shows, although the library's folder answers. The threads could be held by abandoned reads of a silent SOURCE share, for example: one is allowed per folder (`sourceFolderOutstanding`) and there is no global cap (`source-stop.ts:489-509`).
- **How I know.** I ran a real script with `UV_THREADPOOL_SIZE=1`, one thread held by `open()` of a FIFO, and a real `stat` of a real `library.json`. The output is `calls [ true ]` while the folder answers, then `[ true, false ]` once the thread is freed.
- **Fix.** None in T1. With 16 threads this case is unlikely, and saves would be stuck too, so the notice is not false about its effect, only about its cause. I recommend that the coordinator lists it on the owner's page, next to the cache case of section E.

**M2. The sync-throw branch `:82-86` is untested.** I replaced `pending = Promise.resolve()` with `throw new Error("mutant")` and all 11 tests still passed. That mutant would throw out of the interval callback and crash the process. `fsp.stat` rejects rather than throws, so only an injected `stat` reaches this branch. Fix: one test with `stat: () => { throw new Error("x"); }`, held 31 s, giving no call and a second probe at the next tick.

**M3. After `stop()`, `silent()` stays frozen at its last value.** `:109-114`, `:77`. A silent watch that is stopped still says `true`, and an answer after the stop does not clear it.
- This fits T2's rule ("stopped only once that library's close has returned"; T2 publishes `null` itself), but only if T2 removes the watch from its map at the stop and never consults a stopped watch.
- Fix: say so in the `silent()` doc comment (":… frozen at stop()").

## Checked and found sound

- **Ruling 3, on a real run on Linux, Node 22.23.4.** I ran each case 3 times and got the same result each time.
  - **Busy loop in a timer callback:** a real `stat` was started, the thread was held for 300 ms, then a `setImmediate` was queued. The order was `['stat continuation', 'setImmediate queued after the busy loop']`.
  - **Busy loop in an I/O (poll) callback:** the `setImmediate` was queued by the next timer. Same order.
  - **The watch itself, real `fsp.stat`:** one timer callback runs the tick that starts the probe, holds the thread for 300 ms while the clock jumps 31 s, then runs the next tick. Results:
    - the shipped `setImmediate` deferral gives `calls []`;
    - a `process.nextTick` deferral gives `[true, false]` (wrong);
    - a synchronous check gives `[true, false]` (wrong).
  - **Why the order holds:** libuv's loop order (timers, then poll, which drains all completed thread-pool work through one async handle with the continuation's microtasks, then check) holds in the new libuv order too (poll, check, closing, timers).
  - **Edge cases:**
    - A repeating interval does not catch up after a block, so a second tick cannot be queued in the same phase.
    - `checking` is always reset by the deferral, also after a stop.
    - An answer during the deferral clears `inflight`, so `inflight !== token`.
- **One report each way, one `stat` in flight.** Silence is never declared twice (guarded at :96 and :101) and never cleared twice (one token per probe). A second `stat` never starts while one is in flight, including after silence and after `stop()`.
- **`stop()`.** It works before the first tick, between the 30 s tick and its deferral (tested), while silent, and twice (guarded at :111).
- **The numbers.**
  - 5 s and `SOURCE_STALL_MS`, imported.
  - `performance.now()`.
  - Nothing is logged.
  - Only `target` is kept. `root` is not captured by any closure.
- **Imports.** `source-stop.ts` imports only `node:async_hooks` and `node:path`. That makes no cycle and nothing heavy.
- **The manual clock.** It runs the waiting answers (`setImmediate` settle) before `runDeferred()`, which is the real order.

## Mutations (each alone; restored with `git checkout --`)

| Mutation | Tests that failed |
|---|---|
| deferral made synchronous (:99) | "answer already waiting… (R758 3)", "stop() between the 30 s tick and its deferred check", "without a clock, the 30 s check waits…" (3 of 11) |
| new `stat` on every tick (`if (!inflight)` → `if (true)`) | 7 of 11, incl. "no second stat" |
| an error not an answer (`then(answered, () => {})`) | both "an error from the stat is an answer" cases |
| `< SOURCE_STALL_MS` → `<=` | "held for 30 s…", "stop()…", "monotonic" (3) |
| `stopped ||` removed from `answered` | "stop(): … released after stop calls nothing" |
| sync-throw branch made to throw | none (M2) |

Runs:
- `vitest run src/fs/library-folder-watch.test.ts`: 11 passed (11).
- `pnpm --filter @ao/library typecheck`: exit 0.
- `git status --short` empty at the end. All probe scripts were removed from my own scratch folder by exact name.

## Could not check

- macOS (kqueue) phase order, and a real stalled share or disk. The phase-order proof was run on Linux only.
- Whether the timer's millisecond loop clock against `performance.now()` can make the 6th tick read 29 999.x ms, so that silence comes at 35 s. This is from reading only, and harmless.
