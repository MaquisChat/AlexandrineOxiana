# Second look — R19 T5 fix round (FR-780, R728)

Worktree `.claude/worktrees/kg-1`, branch `r19-t5-service`, range `d9c7fd9..67bb4fa`.

## Verdict: READY

Every earlier finding is closed. The three new findings are Minor and can be mended in a later round. None leaves a
process behind or loses a line on the paths this machine can show.

## Earlier findings

| Finding | Status | How I know |
|---|---|---|
| I1: exiftool orphaned | CLOSED | My first-review probe, re-run unchanged (`extractMetadata` on a held FIFO, registered, then `endService(0)`): the service stand-in ended by signal 9, and its exiftool child was gone while the FIFO was still held. The same probe with `endService(1, { forced: true })` gave the same result. |
| I2: the log lost | CLOSED | My first-review probe, re-run (Fastify logger, n lines, "THE LAST LOG LINE"). With `endService(0)` (no `log`), with `endService(0, { log })` and with `{ forced: true }`, for n = 0, 200 and 5,000: every line arrived and the last line came last. |
| Minor 1: the probe pinned Linux's behaviour | CLOSED | The probe is `it.runIf(linux)` (`source-stops.test.ts` "probe (Linux, recorded)"). The requirement test runs on every POSIX platform. |
| Minor 2: `main.ts` unpinned | CLOSED | Mutation: `main.ts` clean path back to `process.exit(0)`. The "Minor 2" test FAILS (`expected false to be true`). Restored. |
| Minor 3: the copy at the service's close untested | CLOSED | Mutation: `storeStop: undefined` (`attach.ts:487`). The "Minor 3" test FAILS ("…did not happen within 5000 ms"). Restored. |
| Minor 4: a never-abandoned stuck read at the forced exit | CLOSED as ruled | The forced exit always takes the SIGKILL path. What remains is a clean close with nothing counted, where `process.exit` can hang until the shell's 95 s kill. That is stated in `end-process.ts` and the report. |

## Is emitting `exit` by hand sound?

**Which listeners run.** I listed the `exit` listeners in a child at three points (`@ao/library` imported, then a
Fastify logger made, then a first exiftool read):
- `[batch-cluster (exiftool-vendored's default singleton, no processes)]`
- `→ + pino's onExit`
- `→ + batch-cluster (the library's own pool, exif.ts:19)`

There are no other listeners. The worker client registers only on its child. The implementer's list from a real
`main.ts` run agrees.

**Each listener is safe to run when the process then dies by a signal:**
- batch-cluster's listener SIGKILLs the pids that have not exited, and does nothing more. Running it again is harmless.
- pino's listener (`autoEnd`) runs `flushSync`, a synchronous write. It does nothing if the stream is destroyed. It is
  a no-op once pino has seen EPIPE (`filterBrokenPipe`).

**What none of them does:** none calls `process.exit`, removes a file, or writes a "clean exit" marker.

**The rest of the sequence:**
- `runExitListeners` sets `_exiting` and is guarded against a second run.
- `process.exitCode` is set, which is harmless.
- Its catch keeps a throwing listener from stopping the SIGKILL.

## The forced exit, "waiting for nothing"

Probe: a single file thread (`UV_THREADPOOL_SIZE=1`) held by a stuck FIFO read, the logger writing n lines, then the
forced end.
- Lost: exactly one log line, the chunk already handed to the held thread. `flushSync` does not rewrite a chunk in
  flight. Every later line and the last line arrived.
- With free threads, nothing was lost.
- Acceptable at a forced exit: at most one sonic-boom chunk (≤ 16 KiB) of the log.
- The forced end needs no condition to hold, so it is the bound.

## Can the waits before the listeners hang?

- **`logWritten` waits for `drain` while sonic-boom has a write in hand.** If every file thread is held, that write
  never lands. Probe: `{ log }` with the only thread held. The clean path waited until my stand-in's force timer fired,
  then the forced path ended it, losing that one line.
  - In `main.ts`, the force timer stays armed (`main.ts:91`), and the pending write keeps the loop alive. So this wait
    is bounded by FORCE_EXIT_MS, measured from the stop.
- **`outputOut` when stdout's reader is dead:** the write's callback gets EPIPE and still runs, so it does not hang.
  A pipe that is FULL because the shell stopped reading leaves the callback pending, which is again bounded by the
  forced timer.
- **The forced path itself has no bound** if stdout is a full pipe: pino's `flushSync` then blocks, or loops forever on
  EAGAIN (`sonic-boom` `flushSync`, sleeping 100 ms between tries). The shell's 95 s group kill remains the backstop.
  `process.exit` ran the same `flushSync`, so this is no worse than before. It needs a shell that is alive but not
  reading, which `service.rs:236-246` never does on purpose.

## The implementer's concern: the I2 test

The test still has value: it fails when neither flush exists, which was the shipped fault. It cannot tell whether
`logWritten` is there, because on Linux an in-flight chunk lands in microseconds.

Sharper: pin `logWritten` deterministically, in addition to keeping the current test.
- Give `endService` an injectable kill and emit (test-only parameters), or test `logWritten` alone.
- Hand it an object with a `pino.stream` symbol whose destination has `_writing: true`.
- Assert that the kill has not happened before `drain` is emitted, and has after.
- My held-thread probe above also shows a real-process form: the clean path does not kill while the one in-flight
  chunk is held. That form needs the forced timer to end it, so it is the slower way.

## Children on each path

| Child | Clean close, then `process.exit` | Clean close, then the kill | Forced exit |
|---|---|---|---|
| Media worker | stopped by the close (`state.ts:2413-2415`, SIGTERM, then SIGKILL after 5 s), awaited | the same | ends itself at stdin EOF (`__main__.py` life line → `server.shutdown`; `manager.shutdown` kills its jobs' groups), as before |
| exiftool | batch-cluster's listener | batch-cluster's listener (probe: none left) | the same (probe: none left), but see N1 |
| caffeinate | stopped at close; `-w pid` | `-w pid` | `-w pid` |

Short `execFile` children are ended by no listener on any path, unchanged from before. I found no orphan on any path.

## New findings

### Minor
- **N1. The library's exiftool killer runs AFTER pino's flush.** The listener order is set by registration, and the
  library's pool is made at the first metadata read, after Fastify's logger (measured above).
  - If `flushSync` throws (EPIPE not yet seen by pino), `emit` stops before the exiftool killer runs. If it blocks (a
    full pipe), the same happens.
  - Unlikely, because "shutting down" is logged first and an EPIPE turns `flushSync` into a no-op. But the order is
    fragile.
  - Fix (`end-process.ts:66-74`): call `process.listeners("exit")` one by one, each in its own try. Or run listeners
    that are not pino's first.
- **N2. No test reaches the forced path.** No test passes `{ forced: true }`; checked by grep in `source-stops.test.ts`
  and `main.test.ts`. A forced branch reduced to `killSelf()` would leave exiftool orphaned at the forced exit, and no
  test would fail.
  - Fix: run the I1 test a second time with `endService(1, { forced: true })`.
- **N3. The Minor 2 test's environment filter does nothing.** It filters `AO_*` out of `env`, but `withStuckChild`
  spreads `process.env` again before `opts.env`. An `AO_SERVICE_TOKEN` or `AO_LIBRARY` in the runner's environment would
  reach `main.ts`.
  - Fix: let `opts.env` replace the base environment.

## Runs (single files, nice -n 10)
| File | Result |
|---|---|
| `source-stops.test.ts` | 12 passed, 1 todo |
| `main.test.ts` | 15 passed |
| `close-during-attach.test.ts` | 14 passed |
| `@ao/library-service` typecheck | clean |

The probes lived in the scratchpad and were removed. No exiftool process was left. `git status --short` is empty.

## What only a real Mac can show
- What `process.exit` does with a stuck file-thread read.
- That macOS writes no crash report for a self-SIGKILL.
- Whether `process.stdout` to a pipe, which is asynchronous there, lets `outputOut` and `logWritten` drain before the
  kill as they do here.
- Whether exiftool stuck on an SMB or iCloud read dies at batch-cluster's SIGKILL.
