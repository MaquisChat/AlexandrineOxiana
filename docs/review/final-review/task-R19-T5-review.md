# Review — R19 T5 (FR-780, the service)

Worktree `.claude/worktrees/kg-1`, branch `r19-t5-service`, range `b8a1a49..d9c7fd9`. Reviewer did not build it.

## Verdict: READY WITH FIXES

The 503, the consent route's closing scope (ruling 13), the lock and close proofs and ruling 11 hold. The new
`end-process.ts` meets ruling 6's "end it when `process.exit` would hang", but its SIGKILL skips two things that
`process.exit` did, and one of them leaves a child process behind. Both are measured below.

## Important

**I1. A self-SIGKILL leaves an exiftool child running.** `end-process.ts:23`, `main.ts:90-94`.
- The service never ends exiftool itself: `shutdownExtractors` (`packages/library/src/extract/index.ts:98`) has no
  caller in the service. Its children were ended only by batch-cluster's `process.on("exit")` listener
  (`batch-cluster@19.6.0/dist/BatchCluster.js:120-125`), which SIGKILLs every unexited pid. A SIGKILL of the service
  skips that listener.
- An abandoned exiftool read counts in `abandonedReadsOutstanding()`: `attach.ts:320`, `:359` and `consent-docs.ts:132`
  wrap `extractMetadata` in `abandonable`, and that registers it (`source-stop.ts:150`). So a drop of an image or video
  from a stuck folder makes the service end itself by SIGKILL. That read holds a child process, not a file thread, and
  `process.exit` would have ended the service normally.
- **Probe.** A child process imported `extractMetadata(fifo, "image/jpeg")` on a FIFO with a writer open, registered
  it with `noteAbandonedRead`, then called `endService(0)`. The service stand-in ended by signal 9. Its exiftool child
  (`perl … exiftool -stay_open True -@ -`) was still alive with its parent changed to 1. It ended only when the FIFO's
  writer closed. In the control run (same code, nothing registered, so `process.exit`), the exiftool child was gone at
  once.
- **Result when the shell quits the app.** `Service::stop` waits for the whole group (`service.rs:302-307`, `wait_gone`
  / `group_gone`), so the quit now takes the full 95 s and ends "forced". Before, the quit was clean at once.
- **Result with no shell** (the dev script, or the shell crashed and stdin ended): exiftool is left orphaned for as long
  as the drive does not answer. The service's 30 s task limit no longer applies, because the service that enforced it
  is dead.
- **Smallest fix:** before the SIGKILL, end exiftool's children synchronously. Either run the exit listeners
  (`process.emit("exit", code)`, which also covers I2's flush), or add a sync "kill the exiftool pids" helper next to
  `shutdownExif`. Then add a test: with an abandoned exiftool read outstanding, `endService` leaves no exiftool pid.
  (Killing the service's own process group would also work in the packaged app, where the shell makes the service a
  group leader (`process_group(0)`, `service.rs:220`). It is not safe in dev.)

**I2. The service's own log lines are lost at the SIGKILL. The "after its last line is out" claim does not hold for
the log.** `end-process.ts:28-40`.
- The empty-write wait covers `process.stdout` and `process.stderr` only. Fastify's logger is pino 10 with its default
  destination, `SonicBoom({ fd: 1 })`, which is asynchronous (`pino/lib/tools.js:366`, `sync` false). It flushes at exit
  through an `on-exit-leak-free` `exit` listener (`tools.js:274-276`), and a SIGKILL never runs that listener.
- **Probe.** A Fastify logger logged n lines, then "THE LAST LOG LINE", then `endService(0)` with a read registered:
  - n = 0: the last line arrived;
  - n = 200: 1 of 200 lines arrived, and the last line did not;
  - n = 5000: 1 line arrived, and the last line did not.
- The shell writes every stdout line of the service into its log (`service.rs:236-246`). The lines lost are the close's
  own messages, which are the ones that would explain a stuck quit. Ruling 6 asks for the SIGKILL "after everything a
  clean end writes has been written".
- The test at `source-stops.test.ts:447` checks only `process.stdout.write`. It passes even with the drain wait
  removed: mutation `if (opts.now)` → `if (true)` passed, because Linux pipes are written synchronously.
- **Smallest fix:** flush the logger before the kill (`svc.app.log.flush(cb)`, or pass a flush function to
  `endService`). Make the test log through a pino or Fastify logger with several hundred lines.

## Minor

1. **The probe pins Linux's behaviour as a requirement.** `source-stops.test.ts:436-445` asserts `ended === false`.
   - Where `process.exit` does end such a child, the test fails although nothing is wrong. That would be the case on a
     Mac running `pnpm test` locally. (`desktop-macos.yml` runs no vitest, and `ci.yml` runs on ubuntu only, so CI does
     not meet it today.)
   - Fix: keep the requirement test (`endService` ends the child, by SIGKILL), which holds everywhere. Make the probe
     `it.runIf(process.platform === "linux")`, or have it record the fact (for example with `console.info`) rather than
     assert it.
2. **Nothing pins `main.ts`'s use of `endService`.** Reverting `main.ts:90-94` to `process.exit` fails no test:
   `main.test.ts` covers only the exit with nothing outstanding. A child running `main` with a registered read would pin
   it. At least name it in the report.
3. **No service-level test of a drop's COPY held at the service's close.** The bound table says this copy's stall limit
   is armed by `beginClosing`.
   - Mutation: `storeStop: undefined` (`attach.ts:487`). All 8 tests still pass. The close still ends, because
     `lib.close`'s drain arms the turn stop later.
   - Mutation: the watch's stop not aborting its job (`watch.ts:2577`). The close test still passes, because the
     library's closing lets that read go anyway. The watch's own stop is proved only in T4.
4. **At the forced exit, a read stuck with no stop asked still hangs `process.exit(1)`.** Examples: a dry run's scan, or
   a read never abandoned. The shell's 95 s kill remains the backstop, as before. The same holds after a clean close,
   because once `process.exit` is under way the unref'd force timer can no longer fire. The implementer reported this;
   it is unchanged from before and acceptable as ruled. If I1's fix makes the SIGKILL safe, using it always at the forced
   exit would close this too. That needs a ruling.

## Checked and holding
- **errors.ts:192:** `SourceFolderNotAnsweringError` is not a subclass of `FolderNotAnsweringError` (`source-stop.ts:38`,
  `watch.ts:451`), so the order does not matter. The sentence comes from `@ao/shared`'s `FOLDER_NOT_ANSWERING_TEXT`, and
  no other error's mapping changed. The 503 test fails without the mapping (500), as reported.
- **Ruling 13:** `fieldwork.ts:113` uses `whileOpen(s.lib, s.closing.signal, …)`. That is the same scope
  `attach.ts:546` uses with the same signal (`routes/sources.ts:355`). `consent-docs.ts` did not change.
  - The answer is 409 `LIBRARY_CLOSED` "That library has been closed, so nothing was changed." This is the existing
    `LibraryClosedError` answer (`errors.ts:134`), as ruling 13 says. It is not the drop's wording: a drop answers per
    item with "cancelled" and `attachClosedSentence`.
  - Mutation, route without `whileOpen`: the ruling 13 test FAILS ("the service's close did not happen within 20000 ms").
- **The shell, read by me:**
  - `watch_service` (`lib.rs:216-234`) reacts to any exit of the service while the app runs, whatever the exit status,
    and never during a stop (`stopping` is set first, `lib.rs:540`).
  - `Service::stop` ignores the exit status.
  - The only restart is `request_restart` on a relaunch the person asked for.
  - The launch checks judge the shell's exit and the "stopped clean/forced" line, never the service's code. Their
    scenarios have no stuck read, so they take the `process.exit` path.
  - So a SIGKILL changes nothing in the shell, except through the leftover group member in I1.
- **The clean close path:** the SIGKILL comes after `svc.close()`. That covers `closeLibrary` → `lib.close` (lock
  released), the worker's awaited stop, and `app.close`. The worker and caffeinate end on stdin EOF and `-w pid` on the
  forced path, as before.
- **The forced path:** what it leaves (lock file, marker) is the same as with `process.exit(1)`, since no exit listener
  of ours releases anything. It is also the same as after the shell's kill.
- **The count:** reads abandoned during the close register at once (`giveUp`, `source-stop.ts:143-150`). The count also
  includes reads that are only slow, and exiftool reads, so the SIGKILL fires more often than for a stuck file thread
  (this is what widens I1 and I2).
- **The probe's mechanics:**
  - It is a real FIFO, with the writer opened `r+` first. The read is shown under way ("ending") before the 5 s limit.
  - The child is SIGKILLed and the writer closed in a `finally`. The FIFO lives in `tmp`, which `afterEach` removes.
  - It is skipped on win32. A behaviour change fails fast rather than hanging.

## Runs (single files, nice -n 10)
| File | Result |
|---|---|
| `source-stops.test.ts` | 8 passed, 1 todo |
| `close-during-attach.test.ts` | 14 passed (unchanged in the range) |
| `main.test.ts` | 15 passed |
| `fieldwork-governance.test.ts` | 23 passed |
| `lock-during-zotero.test.ts` | 15 passed |
| `@ao/library-service` typecheck | clean |
| `@ao/library` typecheck | clean |

The mutations, each restored, are under I2, Minor 3 and ruling 13 above. The probes lived in the scratchpad and were
removed. No process was left. `git status --short` is empty.

## What only a real Mac can show
- What `process.exit` does there with a read stuck in a file thread. libuv's exit destructor is the same Unix code, but
  this was not measured.
- Whether macOS writes a crash report (DiagnosticReports) for a service that ends itself by SIGKILL. The launch checks
  upload that folder.
- How often pino's asynchronous log writes are lost at the SIGKILL. On a Mac, `process.stdout` to a pipe is also
  asynchronous, so the drain wait matters there.
- Whether exiftool stuck on a stalled SMB or iCloud read can even be killed by the shell's group SIGKILL.
