# Report — R19 T5 (wave 3): the service (FR-780)

Worktree `.claude/worktrees/kg-1`, branch `r19-t5-service`, base b8a1a49 (T1, T2, T4 merged; T3 NOT in the base).
Head: **d9c7fd9** `test(service): a lock and a close do not wait on a source that stopped answering (FR-780)`. Not pushed.

## What was built
- `apps/library-service/src/errors.ts:192`: `SourceFolderNotAnsweringError` → 503 `UNAVAILABLE` with
  `FOLDER_NOT_ANSWERING_TEXT` (from `@ao/shared`, T2's one home). It is checked before `FolderNotAnsweringError`.
  The import is at :38.
- **Ruling 13:** `apps/library-service/src/routes/fieldwork.ts:108-115`. The consent-document route now runs
  `attachConsentDocument` inside `whileOpen(s.lib, s.closing.signal, …)`, the same scope attach uses (attach.ts:546).
  - **No change to `consent-docs.ts` was needed.** T2 already takes `closingSignal(repoLibrary(repo))` as a stop
    (consent-docs.ts:72) and maps it to `LibraryClosedError`, so the route only had to enter the scope.
  - `whileOpen` is now exported from `packages/library/src/index.ts:47`.
- **Ruling 6:** a new file, `apps/library-service/src/end-process.ts`, with `endService(code, { now? })`:
  - With no abandoned read outstanding, it calls `process.exit(code)`, as before.
  - Otherwise it sends `process.kill(process.pid, "SIGKILL")`. It first waits for an empty write's callback on stdout
    and on stderr, so that what was written is out. With `now`, it kills at once.
  - It is a separate module so that a child process can test it: `main.ts` runs `main()` when it is imported.
- `main.ts:88-95` uses `endService`:
  - after the clean close: `endService(0)`, or `endService(1)` on failure;
  - at the forced exit (`FORCE_EXIT_MS`): `endService(1, { now: true })`.
  - The header comment (:49-51) says this.
- `abandonedReadsOutstanding` is now exported from `packages/library/src/index.ts:5`.

## The `process.exit` probe (ruling 6): what it showed on this machine
- **Setup:** Linux, Node v22.23.4. The test makes a FIFO and opens its own end read-write (that never blocks). The
  child opens the FIFO and starts a `read` that never answers, then calls `process.exit(1)`.
- **Result: the child does NOT end.** After the 5 s limit it is still alive. A standalone probe beforehand also ran
  5 s and the child had not ended.
- So the mend was built.
- **A Mac may differ.** libuv's thread-pool join at exit is the same Unix code, so I expect the same there, but it was
  not measured.
- The probe test asserts `ended === false`. On a platform where `process.exit` does end such a child, that test fails.
  This says the SIGKILL is only unneeded there, not wrong.

### How the shell treats a service that ends by a signal (read before building)
The shell never looks at the exit code or the signal, so the SIGKILL end changes nothing it does.
- **A stop the shell asked for** (`service.rs:300-309` `stop`, called by `lib.rs:550` `stop_helpers`):
  - It closes stdin and waits until the process and its group are gone.
  - It returns `Stopped::Clean` whatever the exit status was. A signal makes no difference.
- **At any other time** (`lib.rs:216-234` `watch_service`):
  - Any exit of the service while the app runs (`has_exited`, `service.rs:291`) shows "The library service stopped
    unexpectedly…" and closes the app.
  - That happens whatever the code or signal, and it does not happen during a stop: `stopping` is set first
    (`lib.rs:540`).
  - The service ends itself only from its stop, which is SIGTERM, SIGINT or the end of stdin. So a self-SIGKILL is
    treated exactly as `process.exit` would be.
- **Restarts:** none, except `request_restart` on a relaunch the person asked for (`lib.rs:516`), which does not depend
  on how the service ended. No crash is recorded anywhere.
- **The launch check** (`launch-check.mjs`) looks at the shell's exit, not the service's.
- **Not verified:** that macOS writes no crash report for a SIGKILL. My understanding is that it does not, because
  SIGKILL is not a crash exception.

## Tests (`apps/library-service/src/source-stops.test.ts`)
Setup: close-during-attach.test.ts's setup, plus `FolderGrants` and `watchStabilityMs: 50`. The seam is imported from
`packages/library/src/fs/source-stop.js`, which is the same module instance as `@ao/library`'s (main → src). Holds are
let go before `afterEach` closes anything, and by `onTestFinished`.

**Tests that failed first (red for the right reason), then passed:**
- "POST consent document from a folder with an outstanding read: 503 …" (:364): failed first with 500 INTERNAL.
  - The outstanding read is made the real way: an encrypted project's drop from `Share` is held at its hash and given
    up by a lock.
  - Asserts: nothing of the form read; no source; no `documentAssetId`; after release the same request answers 200.
- "ruling 13: the service's close while a consent document's hash is held …" (:336): failed first (the close took
  more than 20 s).
  - Now asserts: the close returns; the hold is not released; the answer is 409 `LIBRARY_CLOSED` "That library has been
    closed, so nothing was changed."; nothing stored.
  - A new service opens the library with no marker and no warning, and the consent has no document.
- "the service's end (endService) with an abandoned read outstanding ends the process, by SIGKILL, after its last line
  is out" (:447): failed first (no module).
  - Mutation: `endService` always calling `process.exit` → this test FAILS (the child hangs). Restored byte-equal.
- "the service's end with no abandoned read outstanding exits as before, with its code" (:466): failed first.

**Tests that passed on the first run**, because T1, T2 and T4 already do the work below the service:
- "POST /projects/:id/lock while a dropped file's copy is held: the key is wiped once the clock fires, before release;
  the attach answers failed 'The project is locked. Unlock it, then try again.'" (:241).
  - Asserts no timer before the lock, one after it; the key is not zero before `fire()` and wiped after; no source,
    no marker, nothing stored.
- "R717 (ruling 11): a lock asked of a project that is NOT encrypted … arms nothing" (:271).
- "the service's close while a drop's hash and a watch's import are held returns before release; a new service
  opening the library finds no marker and no warning" (:297).
  - The drop and the watch are in two projects (one project's store turn would keep the watch from reaching its hash).
  - Markers are checked BEFORE the new service opens the library; warnings are checked after.
- "probe: process.exit(1) …" (:436): a measurement, so it has no red phase.

**Owed:** `it.todo` "the service's close with a Bulk Import held in a hash …" (:334). It needs T3; I will write it
when T3 is merged.

`close-during-attach.test.ts` :205 and :210 pass unchanged.

## Researcher-visible sentences
None new. "The folder did not answer. Try again when it is reachable." is now also the service's answer to
`SourceFolderNotAnsweringError`. The consent form answers "That library has been closed, so nothing was changed."
during a close, which is the existing answer.

## Existing tests changed
None.

## NEEDS A RULING
None.

## Found in the code / minor
- The plan's line numbers matched to within a few lines: fieldwork.ts ≈ 110 and main.ts ≈ 85-90.
- minor (deferred):
  - The ruling ties the SIGKILL to `abandonedReadsOutstanding() > 0`. At the forced exit, a read stuck with NO stop
    asked (never abandoned) still makes `process.exit(1)` hang, and only the shell's 95 s kill ends the service.
  - Always ending by SIGKILL at the forced exit would cover that case, and the shell would not notice. I left it as
    ruled.

## Runs (single files, `nice -n 10`)
- source-stops.test.ts: Tests 8 passed | 1 todo (9), run twice
- close-during-attach.test.ts: Tests 14 passed (14)
- fieldwork-governance.test.ts: Tests 23 passed (23)
- main.test.ts: Tests 15 passed (15)
- lock-during-zotero.test.ts: Tests 15 passed (15)
- typecheck of `@ao/library-service` and `@ao/library`: clean

## Fix round (Ruling R728): head 67bb4fa

One commit: `fix(service): a self-ended service runs its exit listeners first, and always at the forced exit (FR-780, R728)`.

### How the service now ends (`apps/library-service/src/end-process.ts`)
`endService(code, { forced?, log? })`:
- **After a clean close with nothing outstanding:** `process.exit(code)`, exactly as before. `main.test.ts` is
  unchanged and passes.
- **After a clean close with an abandoned read outstanding**, in this order:
  1. `logWritten`: if pino's sonic-boom destination has a write in hand (`_writing`), wait for its `drain`.
     - The destination is found under pino's `pino.stream` symbol.
     - A destination of another shape is not waited for.
  2. `outputOut`: wait for an empty write's callback on stdout and on stderr.
  3. `runExitListeners`: does what Node's `process.exit` does (lib/internal/process/per_thread.js), short of
     `reallyExit`:
     - sets `process.exitCode = code`;
     - sets `process._exiting = true`;
     - runs `process.emit("exit", code)` once, in a try.
  4. `process.kill(process.pid, "SIGKILL")` at once.
- **Why every wait comes first:** once `process._exiting` is set, Node runs no stream callback any more. I measured
  this: an empty `stdout.write` callback never fires after it. My first try waited after the listeners and hung.
- **At the forced exit** (`FORCE_EXIT_MS`): always the exit listeners and then the SIGKILL, at once, waiting for nothing.
  This holds whether or not a read is counted (Minor 4, ruled as a rule).
- `main.ts:88-96`:
  - after the close: `endService(0 | 1, { log: svc.app.log })`;
  - at the forced exit: `endService(1, { forced: true })`.
  - The header comment says this.

**The "exit" listeners in the service process.** I listed them in a real `main.ts` run (tsx, `AO_NO_WORKER=1`) at
SIGTERM:
1. batch-cluster's `#exitListener` (exiftool-vendored's pool; BatchCluster.js:120): it SIGKILLs every exiftool pid that
   has not exited. It is registered at start, because the ExifTool instance exists early.
2. on-exit-leak-free's `onExit` (pino's `autoEnd`): `flushSync` of the async destination.

There are no others.

**The children, on both paths:**

| Child | After a clean close | At the forced exit |
|---|---|---|
| exiftool | ended by listener 1, before the kill | ended by listener 1, before the kill |
| media worker | already stopped by the close (`state.shutdown`) | ends by itself when its stdin closes with the service (worker-client.ts:1133), as before |
| caffeinate (macOS) | `-w <pid>`: ends when the service's pid is gone | the same |

Short-lived `execFile` children (location.ts mount listing, capture/disk.ts, watch-local.ts) are ended by no listener.
This was already so with `process.exit`.

### Tests (source-stops.test.ts), each failing first or shown failing under its mutation
- **I1, "with an abandoned exiftool read outstanding, after endService no exiftool process of the service is left":**
  - Setup: a child runs `extractMetadata(fifo, "image/jpeg")`, registers the read as abandoned, and reports its own
    children's pids (`pgrep -P`) before `endService(0)`.
  - The check runs while the FIFO is still held open, so a stuck exiftool would still be stuck. A zombie counts as
    ended.
  - Every reported pid is killed in a `finally`.
  - Failed first against d9c7fd9's end-process (`expected [ 27567 ] to deeply equal []`). It fails again with
    `runExitListeners` removed.
- **I2, "5,000 lines and then the last line":**
  - Setup: a Fastify logger writes 5,000 lines and "THE LAST LOG LINE", then calls `endService(0, { log })`.
  - The test asserts all 5,000 lines arrive and that the last line is last. Output is collected until the child's
    `close`.
  - Failed first: 1 of 5,000 lines arrived.
  - **Please note:** on this machine either mechanism alone passes it. The exit listeners' `flushSync` (with
    `logWritten` removed) passes, and so does `logWritten` (with the listeners removed). It fails only with both
    removed. The only case `logWritten` covers alone (a chunk already handed to a file thread when the kill comes)
    does not show on Linux.
- **Minor 1:** the probe is `it.runIf(process.platform === "linux")` and recorded as a fact. The requirement test
  ("endService … ends the process, by SIGKILL") stays and runs on every POSIX platform.
- **Minor 2, "the real service (main.ts), asked to stop while an abandoned read is stuck in a file thread, ends after
  its clean close":**
  - Setup: `node --import tsx --import <preload> src/main.ts`. The preload registers a FIFO read as abandoned. The test
    waits for `AO_SERVICE_READY`, then sends SIGTERM.
  - Expected: it ends, by SIGKILL.
  - Mutation, `main.ts` clean path back to `process.exit(0)`: FAILS. Restored byte-equal.
- **Minor 3, "the service's close while a drop's COPY is held: the closing arms the stall limit at once…":**
  - Expected: one timer armed right after `svc.close()` starts; the close not settled before `fire()`; after `fire()`
    the close returns before release; the drop is cancelled with `attachClosedSentence`; no source; a new service finds
    no marker and no warning.
  - Mutation, `storeStop: undefined` in attach.ts:487: FAILS ("the closing to arm the copy's stall limit did not
    happen within 5000 ms"). attach.ts was restored byte-equal and is not in the commit.

### What remains unbounded
- After a CLEAN close with nothing counted, a read that is stuck but was never abandoned (no stop was asked for it)
  still makes `process.exit` hang. Only the shell's 95-second kill ends the service then, as before.
- Once `process.exit` is under way, the force timer can no longer fire.
- After a clean close with a read counted, the wait for the log's in-flight write and for stdout/stderr could hang if
  every file thread is held. The forced exit's timer (still armed) then ends the process by the forced path.

### Runs (single files, `nice -n 10`)
- source-stops.test.ts: Tests 12 passed | 1 todo (13)
- main.test.ts: Tests 15 passed (15)
- close-during-attach.test.ts: Tests 14 passed (14)
- typecheck of `@ao/library-service` and `@ao/library`: clean

No exiftool process was left after the runs (`ps`). The Bulk Import test is still owed (T3).
