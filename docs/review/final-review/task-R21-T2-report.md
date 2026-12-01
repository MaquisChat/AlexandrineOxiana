# Round 21, T2: the service says it (FR-786, R758). Report

Worktree `.claude/worktrees/kg-1-look`, branch `r21-t2-folder-service`, base 5e587b7 (T1 as fixed, plus T3 as built). Head commit **bc58c9d** `feat(service): say when the library's own folder stops answering (FR-786)`. Not pushed. `git status --short` is empty.

## What was built (paths under `apps/library-service/src/`)

- **`state.ts`**
  - **Imports (:93-94).** These are two separate lines, so the long import lists other branches edit stay untouched.
  - **The seam (:290).** `StateOptions.watchLibraryFolder?: typeof watchLibraryFolder`. It is honoured only when `NODE_ENV === "test"` (:2108, R47).
  - **`adopt`.**
    - The watch starts at :929, after the old library is closed and before the index and repository are opened. So a folder that falls silent during the adoption itself is also said, in the closed form.
    - Once `openRepo` has returned, the entry gets its `repo` (:958-959), which `lockWaiting` needs.
    - On a failed adopt, the watch is stopped after `lib.close()` has returned. This covers both ways an adopt fails: the `catch` (:955) and `unwanted()` when superseded (:917).
  - **`closeLibrary` (:1638).** `stopLibraryFolderWatch(s.lib)` runs right after `await s.lib.close(...)` returns, before `s.ring.clear()`.
  - **`libraryState` (:2026-2028, :2059).** It carries `libraryFolder` in both the closed form `{ open: false }` and the open form, and only while the view is not null.
  - **The new block (:2063-2121).**
    - `libraryFolderWatches: Map<Library, { watch, repo? }>`.
    - `libraryFolderSilent()`.
    - `libraryFolderView()`: `{ lockWaiting }` when any watch is silent. `lockWaiting` is true when some project of a silent library has `repo.lockPending(id)`, which already checks for encryption. A throw there means "not waiting".
    - `publishLibraryFolder()`: `events.publish("source.wait", { libraryFolder: view })` directly, never through `publishState`, inside a try/catch that swallows. This is the probe's listener, so it can never throw into the probe.
    - `startLibraryFolderWatch(lib)`: one watch per handle; a second start for the same handle does nothing.
    - `stopLibraryFolderWatch(lib)`: it deletes the entry, reads `silent()` before `stop()`, stops the watch, and publishes `{ libraryFolder: null }` (the view now) only if the watch was silent.
    - Nothing is logged.
- **`routes/libraries.ts:661`.** `GET /events` now runs `if (s && !state.libraryFolderSilent()) await state.projectWarnings(s)`.
- **`routes/projects.ts:194-201`.**
  - The lock keeps the promise of `lockProject(...).catch(() => {})`.
  - It publishes the folder state when the folder is silent, and again in that promise's `finally` when it is still silent.
  - While the folder answers, nothing is published.
- **`server.ts` (:13, :117, :236).** This file is not named by the plan, but the seam needs it. `ServiceOptions.watchLibraryFolder` is passed to the state only under `NODE_ENV === "test"`.

## Tests: `library-folder.test.ts` (new, 13 tests)

The probe is injected through the seam with a held `stat` and a manual `FolderWatchClock`, which includes `defer`. Its intervals fire on `advanceProbe`, then the answers run, then the deferred checks. Source reads are held by `sourceTest.before`. Every hold and stream is let go in `onTestFinished` and at the start of `afterEach`.

Run against the code before the change: 10 failed for the right reason (no frame, no `libraryFolder`, `libraryFolderSilent` missing) and 3 passed (marked below).

1. "GET /events opens with no libraryFolder; a probe held for 30 s sends … { lockWaiting: false }; released, { libraryFolder: null }". It also checks that nothing is said at 29 s. Failed first.
2. "round 20's frames are unchanged …". The source frame's `toEqual` is exact, it has no `libraryFolder`, and no frame carries both keys. Failed first.
3. "while the folder is silent, a new GET /events opens at once with libraryFolder set". `projectWarnings` is held and never called. Failed first.
4. "while the folder answers, GET /events still awaits the project warnings". **Passed first**: it is a guard on existing behaviour.
5. "an encrypted project locked while a change holds the queue and the folder is silent: lockWaiting true; once the change ends, false". The change is held by `sourceTest.before("copy")`. Failed first.
6. "a lock while the folder answers publishes no frame of the folder's". **Passed first** (a guard). This one was added.
7. "the library's close while the folder is silent: the closed library.state carries libraryFolder until the close has returned; afterwards null and no further frame". `lib.close` is held by a spy.
   - While held, the state and a new stream both say `{ open: false, libraryFolder: … }`, and the probe still runs.
   - After the close: exactly one `{ libraryFolder: null }` frame, then `{ open: false }`, no interval, no further `stat`, and no frame from the late answer.
   - Failed first.
8. "a second library opened after a switch gets its own watch; the first library's is stopped …". This one was added. Failed first.
9. "an adoption that fails (superseded part-way) stops its watch …". This one was added. It goes through the `stillWanted` path. Failed first.
10. "a publish that throws does not throw into the probe; the watch goes on …". This one was added. Failed first, but only because `libraryFolderSilent` did not exist (see the notes).
11. "the raw frames and the service's log lines contain neither the library's path nor its folder's name". It checks the path, the folder's name, the library's name and the tmp root, in the frames, in the late stream's `libraryFolder` and in every log line at trace level from the opening on. Failed first.
12. "without the seam, a library … probes its real folder and is never said silent". This one was added. It covers the default `watchLibraryFolder`. Failed first.
13. "probe (FIFO; skipped on win32): …". **Passed first**: it is the evidence for fact A, kept as a guard.
    - A child Node process holds its main thread in `openSync` of a FIFO.
    - For 500 ms it answers no HTTP request and fires no timer.
    - Once the FIFO is opened (non-blocking from the test), the request is answered and the timers fire again.

## Researcher-visible sentences
None.

## Existing tests changed
None.

## NEEDS A RULING
None.

## Not expected by the plan / notes
- **`server.ts` needed the seam passed through** (`createService` builds the state). It is gated as the other test seams are.
- **The watch starts before the index and repository open, not after.** So an adoption stuck on the folder is said too. `lockWaiting` is false until the repository is open.
- **Test 10 cannot tell this code from a listener without its try/catch.** T1's watch already swallows a listener's throw. The test pins only that nothing escapes and the watch goes on.
- **The `catch` path of a failed adopt is untested.** A failure of `openIndexChecked` or `openRepo` stops the watch at :955, the same call as the superseded path that is tested. I found no cheap seam to make those two throw.
- **Observed, not changed (outside T2).** While the folder is silent, `publishState` still awaits `projectWarnings` in the background. Its `library.state` frames therefore wait until the folder answers, while the `source.wait` frames of the folder's do not.

## Runs (each alone, `nice -n 10`)
- `library-folder.test.ts`: Tests 13 passed (13)
- `source-wait.test.ts`: Tests 16 passed (16), unchanged
- `source-stops.test.ts`: Tests 18 passed (18), unchanged
- `close-during-attach.test.ts`: Tests 14 passed (14), unchanged
- `attach-asked-to-wait.test.ts`: Tests 1 passed (1), unchanged
- `streams.test.ts` 3 passed (3); `lock-during-change.test.ts` 3 passed (3); `open-library.test.ts` 26 passed (26)
- `pnpm --filter @ao/library-service typecheck`: clean (tsc, no output)
