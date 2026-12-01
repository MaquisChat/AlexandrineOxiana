# Round 21, T2 (FR-786, the service's part): review

Range 5e587b7..bc58c9d, worktree `.claude/worktrees/kg-1-look`, branch `r21-t2-folder-service`. Paths are under `apps/library-service/src/`.

## Verdict: READY WITH FIXES

There is one Important finding (I1). It has a small fix and needs one test. Everything else holds, including the failed-open path, which the report said was not tested. I tested it with probe P2 and it passes.

## Important

**I1. A second library opened while the first one's close is stuck shows L1 for the wrong library, and its streams skip the warnings.**
- Where:
  - `state.ts:2074` `libraryFolderSilent()` and `state.ts:2080` `libraryFolderView()` look at every watch in the map;
  - `routes/libraries.ts:661` uses the first of them.
- What happens:
  1. "Switch library" sends `POST /libraries/close`, which hangs in `lib.close()` on library A's silent folder. The session is already `undefined`.
  2. The person creates or opens library B. `closeLibrary()` returns at once because there is no session, and `adopt(B)` starts a second watch.
  3. A's watch is still silent. So B's open `library.state` carries `libraryFolder: { lockWaiting: false }` while B's folder answers.
- What the screen then gets wrong:
  - L1 says "The folder your library is kept in has not answered… nothing can be saved in any project". That is false for B.
  - L1 also hides round 20's notice and its "Stop waiting" button for B.
  - Every new `GET /events` for B skips B's project warnings.
  - `lockWaiting` can show B the lock sentence for a lock that is pending in A.
- How I know: probe P1 (described below). It printed:
  - B open: `libraryFolder = {"lockWaiting":false}`, `libraryFolderSilent: true`, 2 intervals;
  - B's new stream: first state carries `libraryFolder`, project warnings asked 0 times;
  - after A's close returned: the key was gone and 1 interval was left.
- The test "a second library opened after a switch…" (`library-folder.test.ts:525`) never holds A's close, so it cannot see this.
- Smallest honest rule and fix:
  - While a session exists, only the watch whose library is `this.session.lib` feeds `libraryFolderSilent()`, `libraryFolderView()` and therefore `GET /events`. With no session, every watch still feeds them; that is the close-in-progress case, which the plan requires.
  - A's watch keeps running until A's `lib.close()` returns, so the frame `null` and the stop stay where they are.
  - The cost: A's keys, which stay in memory until its close returns, are no longer said while B is open. That is already the case today for a close whose folder answers slowly (plan, table B "Close"). It goes on the owner's page.
  - Add the test: hold A's close and A's probe, adopt B, then assert that B's state has no `libraryFolder` and that the new stream awaits the warnings.

## Minor

1. **`routes/libraries.ts:661`: the decision is taken only on entry.** A `GET /events` that is already awaiting `projectWarnings` when the folder falls silent stays stuck until the folder answers. It does not lose anything: the client gives up after 20 s and retries 22 s later, and the retry opens at once once silence has been declared. The cost is one dangling request (and the file reads it holds) per such open. The fix, if wanted, is to race the warnings against the watch's silence. Found by reading.

2. **`GET /events` while silent serves the cached warnings** (`cachedProjectWarnings`, `cachedBackupFailures`, `cachedPendingRemovals`, `cachedOldCopies`, `state.ts:2044-2054`). They are stale after a lock or a project change until `publishState` can re-read them, and it cannot while the folder is silent.
   - Nothing is kept longer than before. The same caches already fed every `library.state` between recomputations, and the backup reasons are path-scrubbed.
   - `destructionOldCopiesPending` does hold old-copy places, as before.
   - A project removed meanwhile would keep its entry by id. Found by reading; no fix needed beyond saying so.

3. **`library.state` frames do not reach an open stream while the folder is silent.** Every `publishState()` (after a lock, an unlock or a close) adds one `track`ed promise that waits on `projectWarnings`, which reads the silent folder, and each holds file threads. They fire when the folder answers, each publishing the state as it is then (`this.session === s` guard), not necessarily in call order.
   - Only `source.wait { libraryFolder }` (and round 20's frames) arrive meanwhile. This is not made worse by T2: `GET /events` no longer adds a hung read for each retry.
   - At a close, `closeLibrary` bounds the wait on these promises with `closeGraceMs`.
   - Found by reading; the seam cannot make the warnings' real reads hang.

4. **The report overstates "an opening stuck on the folder is said too".** The watch starts after `openLibrary()` (the reading of `library.json` and taking the lock: `routes/libraries.ts:167`, `state.ts:1129`). An opening stuck there, including `reopenLast` at start-up, starts no watch and says nothing. Only the index and repository part is covered. This is consistent with plan E ("the chooser waits: not built"), but the report should say it.

5. **Two concurrent opens leak a watch.** Two `POST /libraries/open` requests racing both pass `closeLibrary()` with no session, and both reach `this.session = s` (`state.ts` adopt). The first library is never closed; this leak already existed. Its watch now also runs for the life of the process and can say L1 for a library that is not open. Found by reading; the I1 rule ("session's lib only") also removes the false notice.

6. **Test 4, "while the folder answers, GET /events still awaits the project warnings"** (`library-folder.test.ts:438`), asserts "not opened" after a real 200 ms sleep. That is a "has not happened yet" check on a real timer. It is a guard and passed before the change, but it can pass on a slow machine by luck. Asserting on the held spy's promise (the route cannot proceed until `release`) would be exact.

7. **Test 8's name claims more than it checks** ("the first library's is stopped once its close has returned"). A's close is never held, so the order is not tested. Either rename it or extend it as in I1.

8. **`routes/projects.ts:198-201`: frames repeated without a change.** Under silence, every lock publishes `{ libraryFolder: { lockWaiting: false } }` again, even for an unencrypted project or an idle queue (one frame now, one more in `finally`). This is harmless, because the frame is idempotent at the screen.

## The watch's life

| How the open ends | Watch started | Stopped | One watch, for as long as it should? |
|---|---|---|---|
| Success | `adopt`, :929, after the old session's `closeLibrary()` has returned | `closeLibrary` :1638, after `await s.lib.close()` | Yes. Mutation M3 proves the order is tested. |
| Index or repository open throws | :929 | catch :955, after `await lib.close()` | Yes. Probe P2: with the folder silent and `lib.close` held, the closed state carries `libraryFolder`; after the close returns, one `null`, 0 intervals, no further `stat`, no frame from the late answer. |
| Superseded, first `stillWanted` | not started | n/a | Yes |
| Superseded, second `stillWanted` (index and repository open) | :929 | `unwanted()` :917, after `lib.close()` | Yes (test 9) |
| `shuttingDown` | not started (that check is before :929) | n/a | Yes |
| `reopenLast`: not known, no location, wrong library, or `openLibrary` throws | not started | n/a | Yes, but nothing is said if `openLibrary` itself is stuck (Minor 4) |
| `reopenLast`: `adopt` throws | as in rows 2 to 4 | as in rows 2 to 4 | Yes |
| Move that finishes | old watch stopped by `closeLibrary` (routes/libraries.ts:432); `adopt(new)` starts the new one | as for success | Yes. During the copy, only the old folder is probed. |
| Move that fails after the mark | `closeLibrary` (:379) | as for success | Yes |
| Close stuck, then another library adopted | both run | each after its own `lib.close()` | One per library, but the stuck one feeds the new library's notice (**I1**) |
| Two opens racing | two | the first is never stopped | No (existing leak; Minor 5) |

`publishLibraryFolder` swallows its own errors, and T1's watch swallows a listener's throw too. No timer is left after a stop: M3 and P2 both show 0 intervals.

## `lockWaiting`

- It is computed by `repo.listProjects()` (a structured clone of in-memory state) and `lockPending` (`packages/library/src/repo/projects.ts:633`: `pendingLocks.has` plus `encrypted`). Both are read-only and synchronous, with no file access. A throw from either is caught.
- It is false for an unencrypted project, false after the lock's `finally` (`pendingLocks.delete` runs before the route's `finally`), and absent while the folder answers (test 6).
- A lock asked before the silence is picked up by the probe's own frame.
- The one leak across libraries is I1.

## Seam

`server.ts:236` and `state.ts` `startLibraryFolderWatch` both require `process.env.NODE_ENV === "test"`. That is the same exact rule as `transcriptionListTimer`, `keepAwakeSeam` and `downloadSeams` (R47). `main.ts:84` passes no such option. Test 12 covers the default watch with a real `stat`.

## Mutations (each restored with `git checkout -- <file>`)

| | Mutation | Result |
|---|---|---|
| M1 | the listener publishes nothing (`() => {}`) | 6 failed, including test 1, the 30 s frame |
| M2 | publish only when it becomes silent (no `null` on answer) | 3 failed, including test 1 |
| M3 | `stopLibraryFolderWatch(s.lib)` moved before `await s.lib.close` | 1 failed: test 7, the close keeping the state |
| M4 | `GET /events` always awaits the warnings | 1 failed: test 3 |
| M5 | the lock route's immediate publish removed | test 5 failed |

## Probes (removed afterwards)

- **`src/zz-review-probe-r21t2.test.ts`** reused the test file's set-up, with:
  - a `stat` held only for one root;
  - `vi.mock("@ao/library")` making `openRepo` throw on demand.
- **P1** is the I1 scenario. It ran and passed, with console output as quoted in I1.
- **P2** is the failed-open scenario. Its assertions passed.
- The file was removed by its exact name. `git status --short` is empty at the end.

## Runs (each alone, `nice -n 10`)

| File or command | Result |
|---|---|
| `library-folder.test.ts` | 13 passed |
| `source-wait.test.ts` | 16 passed |
| `source-stops.test.ts` | 18 passed |
| `close-during-attach.test.ts` | 14 passed |
| `attach-asked-to-wait.test.ts` | 1 passed |
| `open-library.test.ts` | 26 passed |
| `server.test.ts` | 166 passed, 1 skipped (no citation-style failures in this worktree) |
| `pnpm --filter @ao/library-service typecheck` | clean |

Also checked:
- The four round 20 test files are unchanged in the range.
- The diff adds no `log.` call outside the test file. `lib.root` goes only into `watchLibraryFolder`, which T1 keeps unlogged.

## Not checked

- A real silent share: whether `projectWarnings`' reads and the stuck `publishState` promises behave as read in Minors 1 and 3. The seam holds only the probe's `stat`.
- The file-thread pool filling under a long silence.
- The Mac's own behaviour (plan E).
