# R21 T6 report: the same library back in its place is opened again (FR-795)

Worktree `.claude/worktrees/kg-6`, branch `r21-t6-reopen`, base 9ed42e1 (T5 as built). Head commit **537da7e** `feat(service): the library opens again by itself when its folder is back (FR-795)`. One commit. Not pushed. `git status --short` is empty.

## What was built (paths under `apps/library-service/src/`, line numbers of 537da7e)

All of it is in `state.ts`. T5's methods are not reshaped. Four T5 lines are touched, each named below.

- **:399 `interface GoneReopen`**: the reopen while it runs. It holds:
  - `superseded`;
  - `gone`, a copy of what the going did, without `otherLibrary`;
  - `state`, the open state as it was when the reopen began;
  - `closing`, the quiet close's promise;
  - `done`.
- **:2148 `goneReopen`**: the one reopen running. **:2150 `goneReopenDone`**: the last reopen's end (diagnostics).
- **:919 `requireSession`**: with no session and a reopen running, it answers 503 `LIBRARY_OFFLINE`, message S6, reason `offline`. "No library is open." is never said during the quiet close.
- **:1595 `closeLibrary(opts: { quiet?: boolean } = {})`**:
  - **quiet** (the reopen's own close):
    - every step of a close runs: the gone stop awaited, `stopSessionWork("close")`, the engine's close (lock released), the probe stopped, `ring.clear`, `forgetLibraryScans`, media tickets revoked;
    - only the final `publishState()` is skipped (:1650).
    - T5's `publishLibraryFolder()` after `session = undefined` sends nothing, because the view still says `gone` from the reopen's record. It sends one frame only if `otherLibrary` had been said, since what is at the place is now this library.
  - **not quiet, while a reopen runs** (a close, a "Switch library", another library's open or create, a reconnect, a quit, since every route calls `closeLibrary` first):
    - the reopen is marked superseded and the record is cleared;
    - the quiet close under way is awaited (:1599-1604), so the lock has gone before the route goes on;
    - with no session left, it says `{ libraryFolder: null }` and `{ open: false }` once and returns.
  - A close with no reopen running is unchanged. The added branch acts only when `goneReopen` is set.
- **:2092 `libraryState()`**: with no session and a reopen running, it returns the snapshot of the open state (read-only, offline) with the current `libraryFolder`. So a stream opened during the quiet close is never told `open: false`.
- **:2176 `libraryFolderView()`** (a T5 line): with no session, `gone` is read from the reopen's record (`this.goneReopen?.gone`). Before, it was `undefined`. A closed state still never carries `gone`: the record exists only while the open state is what is said.
- **:2313 `onFolderBack`** (T5's method; its same-id branch, plus its doc comment):
  - the same id → `void this.reopenAfterGone(s).catch(() => {})`;
  - a different id → `otherLibrary`, as before. Its now-dead "clear `otherLibrary`" branch was reduced to `if (gone.otherLibrary) return; gone.otherLibrary = true;`.
- **:2360 `reopenAfterGone(s)`**:
  - It runs one at a time (it returns if a reopen runs, if the session is not `s`, if the library is not gone, or if the service is shutting down). The record is set synchronously.
  - Then:
    1. `closeLibrary({ quiet: true })`;
    2. `openLibrary(root)`, the ordinary open (FR-755's finishing, the lock, `onLockLost`);
    3. if superseded meanwhile, the opened handle is closed (its lock released);
    4. if `lib.id` differs, it is closed and the reopen counts as failed (see NEEDS A RULING 1);
    5. `adopt(lib, { stillWanted })`. Its `publishLibraryFolder` says `{ libraryFolder: null }`, its `activate` publishes the open state and consumes `pendingResume`, and `openRepo` rolls back a kept marker.
  - On failure (not superseded):
    - the record is cleared;
    - `notFound = { libraryId, name }`;
    - one log line, "the library could not be opened again when its folder was back", with the error scrubbed by `describe`;
    - `publishLibraryFolder()` (null) and `publishState()` (`{ open: false }`).
  - It never throws.
- **:2400 `folderBackRunning()`, :2405 `folderBackSettled()`**: diagnostics and tests, as T5's `folderGoneSettled`.

## Tests

`library-back.test.ts` is new and has 9 tests. The folder is really renamed away and back under the temp root. The probe is injected with a manual `FolderWatchClock` and a real-file-system `stat`. The engine's close or open is held by spies or seams, each released in `onTestFinished` and before `afterEach`. No real timer drives a product wait.

**How they failed first.** The first run failed on the missing diagnostics `folderBackRunning` and `folderBackSettled`. I added those two first. Then all 9 failed for the right reason: "the reopen to begin did not happen within 20000 ms", because nothing reopened.

1. "renamed away and back: opened again by itself; library.state open, same libraryId, no libraryFolder; a new note is then saved"
   - The frames are exactly `[gone, { libraryFolder: null }]`.
   - Every `library.state` from the going on is `open: true` with the same id; the stream reaches read-write without `libraryFolder`.
   - One probe runs.
   - A note is saved (201) and listed.
   - Further probes change nothing.
2. "a change cut when it went (held at a seam, folder renamed, released): at the reopen its marker is rolled back and said once; its half-written file is gone"
   - A `repo.mutate` writes `half-written.txt`, then its copy is held at `sourceTest.before("copy")`.
   - The folder is renamed and found gone, then the hold is released.
   - The marker and the half file are left at the new place.
   - After the reopen, no marker is left and the half file is gone. Exactly one `rolled-back-incomplete-write` for the project, still one after more probes and a republish. The project takes an attach again.
3. "a batch paused when it went resumes at the reopen" (OpenAlex 429): a spy on `resumeBatches` sees `[[{ projectId, batchId }]]`; `pendingResume` is then undefined.
4. "another device's lock at the place: reopened read-only locked-by-other-device"
   - The frames are `[gone, null]`.
   - The other device's `.lock` is untouched.
5. "a different library at the place, then the right one back: the first not opened, the second opened"
   - The other library's folder still holds only `library.json`; the session stays the first library's (offline, `otherLibrary`).
   - Then the other is removed and the right one put back: reopened, with a last frame of null.
6. "the reopen's open fails (seam throws): open:false, and GET /libraries names it in notFound"
   - The only states after the going are `[{ open: false }]`, with a last frame of null.
   - `notFound` is set and there is no `current`.
   - Then "No library is open."
   - The probe stopped; the log carries no path or name.
7. "a request during the quiet close answers S6, never 'No library is open.'" (the engine's close held)
   - GET /projects, POST of a note and POST lock: each is 503 `{ LIBRARY_OFFLINE, S6, offline }`.
   - The state is open, offline and gone; a stream opened then gets the open state.
   - No new folder frame and no `open: false`.
   - After the release: reopened, frames `[gone, null]`, GET /projects 200.
8. "a close during the reopen: nothing is adopted after it; the lock is released"
   - The open is held after it took the lock; POST /libraries/close answers 200 at once with `{ open: false }` and a null frame.
   - After the release: no session, no `.lock`, no `current` and no `notFound`, the probe stopped, and every closed state is exactly `{ open: false }`.
   - **Mutation check:** without `reopen.superseded = true` this test fails ("expected { lib … } to be undefined"). Restored.
9. (Added) "a close during the quiet close waits for it; nothing is adopted after it; another library opened then stays open"
   - "Switch library" (POST /libraries create) during the held quiet close does not settle until the quiet close ends.
   - Then the other library is open, with no `libraryFolder`, and no lock of ours is left in the first folder.

## Researcher-visible sentences
None new. S6 (T7's `LIBRARY_FOLDER_GONE_TEXT`) is now also the answer during the quiet close. The existing "No library is open." and "Library not found" texts are reached as before.

## Existing tests changed
- `library-gone.test.ts` (T5's file), test "a different library's library.json at the place: otherLibrary true; not opened (the same library: nothing yet, T6)". Its title now ends "(the same library back: opened again, T6)".
  - Its first half asserted that the same library back changes nothing, which is T5's placeholder behaviour that T6 replaces. It now asserts the reopen (new handle, read-write, frames `[gone, null]`).
  - It then goes gone again with a `goneSettled()`. The later frame counts and indexes move from 2/[1] to 4/[3].
  - The rest (otherLibrary said, not opened, nothing written there, otherLibrary taken back) is unchanged.
  - T5's fix round may touch this test too, so the coordinator's merge should take this version of its first half.

## NEEDS A RULING
1. **Step 4: "If `lib.id` differs: close it and go back to gone with `otherLibrary`."**
   - After the quiet close there is no session and no probe: the old handle's watch stopped with its close (`stopLibraryFolderWatch`, as at every close). So there is nothing left to "go back to" that would go on waiting.
   - The id was checked by the read of `library.json` just before. A different id at the open means the library was swapped in the milliseconds between that read and the open.
   - **Built:** that case is treated as a failed reopen: closed, `notFound`, the "Library not found" screen. Its "Wait for the drive" tries the place every 5 s and checks the id, so it is still honest.
   - Options:
     - (a) accept;
     - (b) keep a probe without a session after the quiet close (a watch on the root, not keyed by a library) and stay in the gone-reopen state with `otherLibrary`. That is about 30 lines more, plus a probe that outlives a session.
   - **Recommend (a).**
2. **GET /libraries during the quiet close** (from its start to the adoption; normally well under a second) answers with no `current`, `reopening` or `notFound`. `ui/api/governance.ts:268` `libraryMode` would read `undefined` then. No screen reads `/libraries` while a library is open, as far as I found.
   - Options: (a) accept; (b) answer `current` from the snapshot.
   - **Recommend (a).** Not in T6's list of methods.

## In the code, not expected by the plan
- **Frames when `otherLibrary` had been said and then the same library is back:** `[…, gone+otherLibrary, gone, null]`. The quiet close's view drops `otherLibrary`, which is a real change, so it is one frame of its own.
- **The quiet close does what the close does after T5's gone stop:**
  - `stopSessionWork("close")` runs a second time on the stopped session. T5's close-while-gone already did this, and it is quick because everything has stopped.
  - The engine's close of the offline handle releases our own lock file (`releaseLock` checks ownership; another device's lock is left, test 4).
- **The lock is re-taken by `openLibrary` itself:** `acquireLock` treats a lock of this device as ours, and otherwise reads another device's as held (read-only, test 4).
- **`pendingResume` is consumed only when the reopen is read-write** (`activate`, unchanged). A read-only reopen keeps it for a later read-write open at that root.
- **What I saw in T5's code, for its reviewer** (not mended): nothing I believe wrong.

## Runs (each file alone, `nice -n 10`, one after another)
- `pnpm --filter @ao/library-service typecheck`: clean (tsc, no output)
- `src/library-back.test.ts`: Tests 9 passed (9)
- `src/library-gone.test.ts`: Tests 14 passed (14)
- `src/close-during-attach.test.ts`: Tests 14 passed (14)
- `src/lock-clears-import-memory.test.ts`: Tests 15 passed (15)
- `src/capture-queues.test.ts`: Tests 33 passed (33)
- `src/transcription-jobs.test.ts`: Tests 40 passed (40)
- `src/zotero-sync-routes.test.ts`: Tests 43 passed (43)
- `src/open-library.test.ts`: Tests 26 passed (26)
- `src/source-wait.test.ts`: Tests 16 passed (16)
- `src/library-folder.test.ts`: Tests 15 passed (15)
- `src/move-finish.test.ts`: Tests 48 passed (48)
- `src/server.test.ts`: Tests 166 passed | 1 skipped (167)
- `src/main.test.ts`: Tests 15 passed (15)
- `src/startup-token.test.ts`: Tests 29 passed (29)
- `src/downloads-routes.test.ts`: Tests 47 passed (47)

T5's other 40 close-related files were not re-run. The close path changes only while a reopen runs; everything else is untouched.
