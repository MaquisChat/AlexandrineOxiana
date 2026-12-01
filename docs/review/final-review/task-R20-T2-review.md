# R20 T2 — review (the service says it and takes the stop, FR-783)

Worktree `.claude/worktrees/kg-3b`, branch `r20-t2-wait-service`, range `7dbf6a6..d163ee9`. Reviewed against T1 (`repo/state.ts`, `fs/source-stop.ts`, `repo/projects.ts`), T3 (`SourceWaitNotice.tsx`, `api/sourceWait.ts`, `shared/api/sources.ts`) and T4 (`Library.tsx`, `api/library.ts`, `Library.attachStop.test.tsx`) as they are at the base.

## Verdict: READY WITH FIXES

The code does what the plan and R735 ask in every case I probed. One rule of review focus 4 holds in the code but no test pins it, because the test's virtual clock loses the turn's async context (Important). The rest are Minors.

## Important

**I1. The pending-lock clause of `waitFolderShown` is load-bearing in production, but no test pins it.**
- Where: `apps/library-service/src/state.ts:2056` (`|| s.repo.lockStopOf(w.projectId).aborted`); the test clock is at `source-wait.test.ts:95-117`.
- What happens: once a lock of an encrypted project is pending, `keyRing.has` still answers true to code that runs in the running turn's async context (`admitsOnlyRunningTurn`, lib `repo/state.ts:424-427`). The wait's timer is armed inside the turn, and a real `setTimeout` carries that context. So when a silence begins AFTER the lock was asked, the listener's `isUnlocked` says "unlocked", and only the `lockStopOf(...).aborted` clause (pendingLocks) keeps the folder out.
- Why no test catches it: the test's `virtualWaitClock` calls timers from `advance()`, outside the turn's context.
- How I know:
  - Mutation: I removed only the `lockStopOf` clause. Test 4 and all 12 tests still pass, and so does my probe P1b, "lock asked 1 s into the copy, then 30 s of silence".
  - Then I made the probe's virtual clock bind each timer (`AsyncResource.bind(fn)`, as a real timer does). With the clause, P1b passes: the wait begins `{stopping: true}` with no folder. Without it, P1b fails: the first `source.wait` carries `"folder":"Fieldwork audio"` for a project whose lock is pending.
- Smallest fix (test only):
  1. In `virtualWaitClock.setTimeout`, store `AsyncResource.bind(fn)`.
  2. Add a test "a lock asked before the silence: the wait begins with no folder" (lock at 1 s, `advance(SOURCE_STALL_MS)`, every `source.wait` and `library.state` without the folder).

## Minor

1. **The `this.session !== s` guard (`state.ts:1184`) is not pinned.** Removed, all 12 tests pass. In the close test the listener has already been unsubscribed (`closeLibrary` :1585) by the time the engine says anything more. The guard is harmless; pin it, or say in the comment that it is defensive only.
2. **With an `attachId`, the library's close keeps the close's sentence, but T2 does not pin that.**
   - Test 11 checks only `{ outcome: "cancelled" }` (`toMatchObject`, no reason). `close-during-attach.test.ts` attaches without an id. The page now always sends one, and `Library.tsx` tells a stop from a close by `reason` alone.
   - Probe P9 (close while file 1's hash is held, two files, with an `attachId`): both files come back `cancelled` WITH the close's sentence. So the behaviour is right. Assert the `reason` in test 11, or add a held-hash case.
3. **Both stop routes are refused during a move.**
   - What happens: `POST /libraries/source-wait/stop` and `/attach/stop` are not in `WRITES_NOTHING` (`server.ts:149`), so while `state.moving` they answer 503 "The library is being moved. Try again when the move has finished." (probe P10).
   - Why it matters: the move first waits up to 60 s for in-flight changes (`routes/libraries.ts:317`). A stuck drop is exactly such a change, and stopping it is what would let the move go on. During that minute the notice shows that 503 under "Stop waiting".
   - Fix: add both routes to `WRITES_NOTHING`. They write nothing.
4. **`sourceWaitView` → `lockStopOf` creates state.** It calls `lockStopOf` (`projects.ts:620-627`), which creates and stores a lock-stop controller for the project when none exists. A view computed for every `library.state` should only read. Prefer a read-only test (`pendingLocks.has(pid) && encrypted`) exposed by the engine. It is benign today.
5. **The `"a project"` fallback (`state.ts:2047`) is English text inside a data field.** The notice shows it as the project's own name, in curly quotes: “a project”. It is reached only if the project vanished mid-wait. Prefer to leave the project's name out, or to send no view at all.
6. **The in-library test uses `resolve`, not the real path (`state.ts:2060-2063`).** A wait path that reaches the library's folder through a link would show its folder. Attach copies through `real` (a realpath), and captures use root-based paths, so I found no case today.

## Answers to the dispatch's points

1. **Name or path.**
   - Raw frames (P1, P2), both routes' answers and the logs at level trace (the test's run plus probe P8: lock, 409, attach/stop) carry no file name, no path and no root. The folder is `basename(dirname(path))` only.
   - Odd names: a quote and a newline are JSON-escaped into one SSE frame. U+2028 passes through as a character. A file at `/` gives `""`, and the folder is left out.
   - **Between a lock and the folder-less frame:** the route calls `lockProject` synchronously (`routes/projects.ts:181`). Inside it, `markLocking` comes before `askRunningTurnToEnd`, so the `stopping` frame is computed with the key already hidden from outside the turn. No frame or new stream's `library.state` computed after that call carries the folder (P1: the events after the lock, and a third stream's first frame).
   - Only a frame computed BEFORE the request (the project still unlocked) can still be in a slow client's write queue.
   - A silence that begins after the lock relies on the clause in I1.
   - Another project's lock: `stopping: true`, and the folder is still shown. That is right: the waiting project is unlocked (P1c).
2. **The wrong change.**
   - A stale id while another change runs without a wait (P3): `{stopped:false}` twice, nothing armed, the running turn's stop not aborted. When that change later falls silent, its own wait shows `stopping:false`.
   - The same live id pressed twice: `true` both times, with no second event. That is harmless.
   - "Any window of the session" = any request with the desktop UI's bearer token while that library session is open. There is one UI token, and the extension token cannot reach these routes (`EXTENSION_ROUTES`).
3. **View.**
   - Begin, `stopping` (by the stop, or a lock with a key), the end by itself (`{wait:null}`), and the given-up end were all seen.
   - A stream opened mid-wait gets the wait in its first frame (P1).
   - Two streams got identical frames.
   - The library's close publishes `{wait:null}` before `{open:false}`; it does not publish `stopping`.
   - Listeners: 1 → 0 on the old core after close → 1 on the new one (P4).
4. **Drop.**
   - A bad id: 400. Unknown, ended or another project's id: `{stopped:false}`, and the other project's attach finishes (P5).
   - Stop before the change: both files `cancelled` with no reason.
   - Stop during a silent copy: failed with the folder sentence, and file 2 `cancelled` with no reason (P6).
   - Stop during an answering copy: file 1 added, file 2 cancelled (P7).
   - 50 attaches, mixed outcomes plus a 404: the map is empty (P4).
   - The page can never send a duplicate id: a fresh id per drop (`Library.tsx:765`), and the `attachRun.current` guard (:764).
5. **What T3/T4 expect.** No difference: the event's name and shape, `library.state.sourceWait`, both paths, the bodies `{id}` / `{attachId}`, the answers `{stopped}`, the error shape `{error:{code,message}}` read by `errorText`, and the MSW fixtures all match.
6. **Existing tests, all passing:**
   - source-stops 18/18, close-during-attach 14/14, attach-asked-to-wait 1/1, streams 3/3, open-library 26/26
   - watched-folders-routes 59/59, lock-clears-import-memory 15/15, lock-during-change 3/3
   - device-notices 17/17, library-audit 11/11, move-finish 48/48, server.test 160 passed + 1 skipped
   - typecheck clean.
7. **Mutations:**
   - Removing the attach map's delete fails tests 7 and 10.
   - Removing the close's `{wait:null}` fails test 11.
   - Sending `dirname` instead of the basename fails tests 1 and 4.
   - Removing the pending-lock clause is NOT caught (I1).
   - Removing the session guard is NOT caught (Minor 1).
   - `source-wait.test.ts` passed 5 times out of 5. No real timer is in a product wait; `until`/`within` are failure bounds only; holds are let go before `afterEach` closes anything.

## Could not check
- A real stalled mount.
- The real monotonic clock and timers (only reasoned about, plus the bound-clock probe).
- WebKit or a browser end-to-end run (not run, as the dispatch says).
- Whether a Mac's sleep affects the silence.

All probes were removed. `git status --short` is empty, and nothing was left under `/tmp` (the probes were kept in the session scratchpad only).
