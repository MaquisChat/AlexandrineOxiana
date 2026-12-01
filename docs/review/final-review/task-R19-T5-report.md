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

## Last piece (T5b): head 92d2d9e

Fresh implementer. Worktree `.claude/worktrees/kg-2`, branch `r19-t5b-service`, base cb8d823. Two commits, not pushed:
- 987d28e `test(service): a Bulk Import held in a hash at the service's close, and the import routes on a folder that did not answer (FR-780, T5b)`: items 1 and 2.
- 92d2d9e `fix(service): every exit listener runs whatever another does; the forced exit is tested through the real service (FR-780, R728 second look)`: items 3 and 4.

Files: `apps/library-service/src/source-stops.test.ts`, `end-process.ts`, `main.ts`. `errors.ts` and `routes/import.ts` needed no change. No researcher-visible sentence is new or changed. No existing assertion was loosened. One existing test changed: the R728 Minor 2 test (env, see item 4).

### Shared test helpers (source-stops.test.ts)
- A pass-through `vi.mock("node:fs/promises")` records real file-system calls (access, lstat, open, opendir, readFile, readdir, realpath, stat) while `fsCalls.on`. It is the same instrument as bulk-abandon.test.ts. The library's modules are inlined from `src`, so the mock reaches them. Item 2 proves this: after release, a dry run's calls under the folder are seen. `callsUnder(dir)` is at :53.
- New helpers: `pdfFolder`, `journalKeys` (`batchDirs`/`readJournal`), `batchOf` (GET `/projects/:id/imports`), `startImport` (the route plus its running handle). They are at :240ff.

### Item 1: the owed test (:419), which replaces the `it.todo`
"the service's close with a Bulk Import held in a hash: the batch is cancelled after the injected suspendTimeoutMs and the close returns before release".

Setup:
- The test's service is replaced by one with `suspendTimeoutMs: 1000`.
- A folder batch of three PDFs is started through `POST /projects/:id/import`.
- Alpha's hash is held at the seam.
- Then `svc.close()` runs.

Asserts:
- The close took at least the limit (≥ 980 ms). The suspend was waited for, because a read before the change is not let go by a suspend.
- When the close returned, the run had already ended `cancelled`, so the cancel let go at once. Without that, `withTimeout` would have returned with the run still pending.
- The hold was not released. No stall limit was armed. Nothing was stored in the project.
- A new service (`cleanForANewService`) finds no lock, no marker and no warning.
- The batch is listed `cancelled` with counts created 0, needsReview 0, failed 0. Alpha has no journal line, and there are no sources.
- After release and settle, `POST /imports/:id/resume` on the new service gives `finished`: failed 0, created + needsReview = 3, three sources. Alpha appears once in the journal, the keys are exactly alpha, beta and gamma, and no key is repeated.

The code was already right, so the test passed on its first run. Each of these mutations makes it fail; each was restored byte-equal (`cp`):
- `state.ts` closeLibrary without `b.handle.cancel()`: "the service's close did not happen within 20000 ms".
- `run.ts:1039` `scanStop` without `this.abort.signal` (a cancel no longer lets go of a read before the change): the same failure.

### Item 2: the import routes on a folder whose read is outstanding (:535)
Setup:
- A batch of the folder in project First is started through the route, with alpha's hash held.
- `POST /imports/:id/cancel` ends it `cancelled`. The read stays outstanding.
- Each request below runs with real file-system calls recorded.

The exact answers:
- **(a) A new import of the folder, into project Second** (`POST /projects/:id/import`): **503** `{"code":"UNAVAILABLE","message":"The folder did not answer. Try again when it is reachable."}`.
  - No call under the folder.
  - No batch: GET imports gives `[]`, and `batchDirs` gives `[]`.
- **(b) Its preview** (`POST /projects/:id/import/dry-run`): **503**, the same body. No call under the folder.
- **(c) A resume of the batch** (`POST /imports/:id/resume`): **200** `{"batchId":…,"action":"resume"}`.
  - The route starts the run. The run stops at once: `failed`, with failed 0. The batch is listed as `failed`.
  - The report's `notes` contain ruling 5's sentence: "The import stopped because a folder it imports from did not answer; wait until that folder can be reached, then resume the batch to continue."
  - No call under the folder, whether by the route or by the run.

Also asserted:
- The seam saw no read under the folder.
- The journal is unchanged.
- The hold was not released.
- Neither project has a source.
- After release, the same dry run answers 200 and its calls under the folder are seen, which proves the instrument works.

None of the three answers is something a person should not read. **No route or mapping was changed.**

The test passed on its first run. Each of these mutations makes it fail; each was restored:
- `errors.ts` without the `SourceFolderNotAnsweringError` line: (a) answers 500 INTERNAL "Something went wrong…" ("expected 500 to be 503").
- `run.ts:1031` (the run's not-answering check) commented out: the resume reads the folder ("expected [ Array(1) ] to deeply equal []").

### Item 3: one listener's failure does not skip another
- `end-process.ts:79-101` `runExitListeners` now calls each `process.rawListeners("exit")` in turn, each in its own `try`. `rawListeners` is used so that a `once` wrapper removes itself, as `emit` does.
- The comment says why the order no longer matters: no listener depends on another, each only ends or flushes its own thing, and every one runs whatever the others do.
- The comment also says what remains: a listener that BLOCKS still holds the ones after it. Only the shell's 95 s kill ends that, as it did under `process.exit`.

Test: `it.each` "R728 second look, Minor 1: after a clean close / at the forced exit, an exit listener that throws does not keep a later one from running, and the process still ends" (:895).
- Setup: a child with an abandoned FIFO read. A later listener does `writeSync(1, "the later listener ran\n")`. A listener that throws is put FIRST with `prependListener`. Then `endService(0)` or `endService(1, { forced: true })`.
- Expected: it ends by SIGKILL, and the output holds the later listener's line.
- **Failed first** (both cases): `expected 'ending\n' to contain 'the later listener ran\n'`.

### Item 4: the forced exit through the real service, and Minor 3's filter
**The FORCE_EXIT_MS seam.** `main.ts` had no injectable FORCE_EXIT_MS, so I added the narrowest test-only way (R47):
- `forceExitMsFromEnv(env, normal)` and `TEST_FORCE_EXIT_ENV = "AO_TEST_FORCE_EXIT_MS"`, at `end-process.ts:59-72`.
- It is honoured only when `NODE_ENV` is exactly `"test"`, and only as a whole number from 1 to 999999.
- In test mode any other value refuses the start, naming the variable, like `AO_TEST_FREE_BYTES`.
- `main.ts:82` reads it, `:94` arms the force timer with it, and the header's test-only list (:43-44) names it.
- Unit test "AO_TEST_FORCE_EXIT_MS shortens the forced exit only when NODE_ENV is exactly test, and only in its exact form" (:915). Its red was the missing export.

**The forced-path test**, "R728 second look, Minor 2: the real service (main.ts) whose close never finishes ends at the forced exit…" (:835). Main.test.ts uses no hold seam, so the hold is a preload loaded before `main.ts`. The preload:
- sets `ServiceState.prototype.shutdown` to a promise that never settles. It is the same module instance `main.ts` loads, so the close never finishes;
- starts a library exiftool read of the FIFO;
- leaves a read of the FIFO stuck in a file thread, NOT counted as abandoned, so only the forced exit's rule can end the process;
- reports its children's pids.

The child runs with `AO_TEST_FORCE_EXIT_MS=1000` and gets SIGTERM after `AO_SERVICE_READY`. Expected:
- it ends within the test's own 5 s limit, by SIGKILL;
- while the FIFO is still held, every reported exiftool pid is gone;
- the log's last JSON line is "shutting down".

Pids are killed and the FIFO's end is closed in `finally`.
- **Failed first:** without the seam's wiring (FORCE_EXIT_MS 90 s), the child had not ended within 5 s.
- Mutations, each restored and checked with `cmp`:
  - the forced branch reduced to `killSelf()` gives `expected [ 10549 ] to deeply equal []`: exiftool is left (the reviewer's N2 case);
  - the forced branch as `process.exit(code)` means the child does not end within the limit.

**Minor 3 (the filter that did nothing).**
- Change: `withStuckChild` (:633-634) now uses `opts.env`, when given, as the child's whole environment: `{ ...(opts.env ?? process.env), NODE_ENV: "test", STUCK_FIFO }`.
- New helper: `serviceEnv()` (:672), the runner's environment without AO_ variables plus the service's own.
- Changed test: the R728 Minor 2 test (:810) now runs with `AO_SERVICE_TOKEN` set in the runner's own environment (`withRunnerEnv`, restored in `finally`).
- **Red with the old spread:** the token reached `main.ts`, which refused to start. That `process.exit(1)` then hung on the preload's stuck read, so the test failed with "the child to print AO_SERVICE_READY did not happen within 60000 ms".

### NEEDS A RULING
None.

For awareness:
- Item 2(c): the resume answers 200 and then stops the batch. It is not refused with a 503, because the route cannot know before the run starts. The screen learns the outcome from the batch, as for any stopped batch.
- The Minor 3 red showed something else: `main.ts`'s start-up refusal (`process.exit(1)`) also hangs while an unabandoned read is stuck in a file thread. That cannot happen in practice before the service has served anything. It is noted, not mended.

### Runs (single files, `nice -n 10`, after the second commit)
- source-stops.test.ts: Tests 18 passed (18)
- main.test.ts: Tests 15 passed (15)
- close-during-attach.test.ts: Tests 14 passed (14)
- lock-clears-import-memory.test.ts: Tests 15 passed (15)
- typecheck `@ao/library-service` and `@ao/library`: clean

No exiftool process was left (`pgrep exiftool`: none). `git status --short` is empty.
