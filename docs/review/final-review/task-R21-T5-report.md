# R21 T5 report: the service notices the folder gone, refuses, stops work, locks keys, says it (FR-795)

Worktree `.claude/worktrees/kg-1-look`, branch `r21-t5-gone-service`, base 2b41bed. Head commit **9ed42e1**. Not pushed.

## What was built (paths under `apps/library-service/src/`)

- **`state.ts`**
  - Imports: `readFile`; `markOffline`, `FolderAnswer` (T4); `LIBRARY_FOLDER_GONE_TEXT` (T7's S6).
  - **:390 `LibraryFolderEntry`**, the watch map's entry: `watch`, `repo?`, `goneRun` (gone answers in a row), `gone?: { otherLibrary?, projectsLocked?, downloadsStopped? }`, `reading?`, `stopping?`.
  - **:910 `requireSession`**: the offline refusal now answers 503 `LIBRARY_OFFLINE`, message S6, reason `offline`.
  - **:1581 `closeLibrary`**: the stop steps are MOVED into `stopSessionWork` and called from where they were. Their order, waits and limits are unchanged. Two lines were added before the call, and each acts only when the folder is gone:
    - `publishLibraryFolder()` (:1589). It sends a frame only if the view changed, which happens only when `gone` was said (addition 2).
    - `await` of a gone stop still running (:1591). It is awaited only when one exists, so a normal close takes no extra tick.
  - **:1624 `stopSessionWork(s, why: "close" | "gone")`**: the close's steps from "a wait shown goes with the session" to `setDiskCache(false)`, moved verbatim. Changes:
    - `suspendBatches` is destructured as `{ paused, stuck }`, and the method returns `{ paused }`;
    - the Zotero stop reason is `why === "close" && shuttingDown ? "app-closed" : "library-closed"`, which is the same as before for a close.
  - **:2126 `libraryFolderView()`**: it adds `gone`, `otherLibrary`, `projectsLocked` and `downloadsStopped`, each only when true. `gone` is read only from the OPEN session's entry, so a closed state never carries `gone` (addition 2). A silent folder in a stuck close still says `{ lockWaiting }` as before.
  - **:2165 `publishLibraryFolder()`**: the comparison is now `isDeepStrictEqual(view, said)`, so every key counts.
  - **:2177 `startLibraryFolderWatch`**: it passes `onAnswer`. The wrapper hands each answer to `onFolderAnswer` only for `this.session.lib` and swallows any throw.
  - **:2205 `onFolderAnswer(s, a)`**:
    - two `gone` answers in a row run `folderGone` once;
    - a `there` or `no-verdict` answer resets the count;
    - a `there` while gone goes to `onFolderBack`;
    - a `gone` answer clears an `otherLibrary` that was said, because what was at the place has gone too.
  - **:2229 `folderGone(s)`**:
    1. `markOffline(s.lib)`. The handle becomes read-only (`offline`) synchronously. The call is NOT awaited (see M5 below).
    2. `media.revokeAll()`, as at a close.
    3. `downloadsStopped` is noted if the runner holds any run of the library's projects.
    4. Every encrypted project with a key is noted and locked through `lockEncryptedNow(s, id, "gone")`.
    5. `stopSessionWork(s, "gone")` is started. Its synchronous first steps cut the download runs and end the capture queues. The session, the index, the handle and the lock file are kept, and `lib.close` is not called.
    6. Then ONE `libraryFolder` frame carrying every key that applies (addition 1), then `publishState()` so that the screens get `mode: "read-only"`, `readOnlyReason: "offline"`.
    7. When the stop has ended, the paused batches go into `pendingResume = { root, batches }`, merged with an earlier list for the same root.
  - **:2274 `onFolderBack(s)`**: one read at a time of `<root>/library.json`, and nothing is written. A different `libraryId` sets `otherLibrary` and publishes. The same id clears `otherLibrary` if it was set, and otherwise does nothing (T6 fills this in).
  - **:2300 `folderGoneSettled()`**: diagnostics and tests.
  - **:2310 `lockEncryptedNow(s, id, why: "lock" | "gone")`**: the lock route's steps, moved verbatim. With `"gone"`, the two `publishLibraryFolder` calls are skipped, because the going says everything in its one frame.
- **`routes/projects.ts:188`**: the lock route is now `requireSession`, `projectParam`, `lockEncryptedNow(s, id, "lock")`, `publishState`. Its behaviour is unchanged, including the synchronous 404 for an unknown project.

## Departures from the plan's letter (no ruling needed, I think)
- **The publish comes earlier than the plan's step 5.** The frame is published right after the stop's synchronous steps, not after its awaited steps.
  - At that moment every key is already final, so it is ONE frame as addition 1 asks.
  - Waiting for the awaited steps would delay S1 by up to the close's limits (30 s grace, 60 s suspend).
- **`onFolderAnswer(s, a)` has the plan's signature.** The probe's listener is bound to the library handle and finds the session itself.
- **The gone stop is not `track`ed.** `stopSessionWork` waits on `[...this.tasks]`, so tracking the stop would make it wait on itself for the 30 s grace. A close awaits it instead (:1591).
- **`library.json` is read by the service itself.** `readLibraryMeta` is not exported from `@ao/library`, so the service reads and parses `library.json` itself (read-only).

## Tests: `library-gone.test.ts` (new, 14 tests)
The probe is injected with a manual `FolderWatchClock` and a `stat` that answers what the test says. Its "real" mode asks the real file system, and `tick` waits until that answer has come. The heartbeat test uses an injected heartbeat interval and a moved `deps.clock`. No real timer drives a product wait.

Run against the base code, 12 failed for the right reason (no read-only/offline, no frame, `folderGoneSettled`/`stopSessionWork` missing). Two passed, as guards on existing behaviour: "quit while gone resolves" and the `notFound` one.

1. "one gone answer changes nothing; two in a row: library.state read-only offline, frame { libraryFolder: { lockWaiting: false, gone: true } }". Further gone answers send no further frame, and the stream gets the read-only offline `library.state`.
2. "a no-verdict between two gone answers resets the count (so does a there)".
3. "while gone: GET /projects and POST of a note answer 503 LIBRARY_OFFLINE with S6; nothing is written into the folder renamed away". The folder is really renamed and the real `stat` is used. The lock route also answers S6. The file list with digests at the new place is identical before and after, and nothing exists at the old place.
4. "an unlocked encrypted project is locked when it goes …".
   - Exactly one frame `{ lockWaiting: false, gone: true, projectsLocked: true }` (addition 1).
   - The key leaves the ring.
   - Media tickets are revoked for the sealed project only.
   - The plain project is untouched.
5. "no encrypted project unlocked: projectsLocked is not said".
6. "a Bulk Import batch running when it goes is paused and kept in pendingResume for that root". The batch waits on an OpenAlex "slow down".
7. "the heartbeat does not demote the library to locked-by-other-device over 150 s of being gone". Five heartbeat ticks with the folder really away. Before the change it failed with `readOnlyReason: "locked-by-other-device"`.
8. "a different library's library.json at the place: otherLibrary true; not opened (the same library: nothing yet, T6)".
   - The same library back changes nothing.
   - The other library gives one more frame with `otherLibrary`.
   - Nothing is written at the other library's place, and the session stays on the first library.
   - The other library removed: `otherLibrary` is taken back.
9. "close while gone answers promptly, the probe is stopped after it, the closed state never carries gone; quit (svc.close) resolves" (addition 2).
   - While the engine's close is held: the state is `{ open: false }` and a `{ libraryFolder: null }` frame has been sent.
   - After the close: the closed `library.state` frame has no "gone", no interval is left, no further `stat` runs, and the quit resolves.
   - Mutation check: reading `gone` from any entry (not only the session's) fails this test with `expected { open, libraryFolder } to deeply equal { open: false }`. Restored.
10. "quit while gone resolves". Passed first (a guard).
11. "GET /libraries after a restart with the folder absent names it in notFound". Passed first (it pins existing behaviour). It calls `reopenLast()` as `main.ts` does.
12. "raw frames and log lines name neither the folder's path nor its name". It checks the path, the temp root, the folder's name, the library's name and both project names. The checks run in `source.wait` frames, in the `libraryFolder` key of `library.state` frames, and in every log line at trace level.
13. "closeLibrary stops the work through the one factored method; the folder's going calls the same one with 'gone'". The spy sees `["gone", "close"]`.
14. "a download run is cut: downloadsStopped true; the run's handle is forgotten".
    - It uses the worker's in-process stand-in, as `downloads-routes.test.ts` does, with a download held at its second video.
    - Exactly one frame `{ lockWaiting: false, gone: true, projectsLocked: true, downloadsStopped: true }` (addition 1, all keys).
    - `held(runId)` is false and `memory()` is `[]`.

## Researcher-visible sentences
- **S6** is now the message of every 503 `LIBRARY_OFFLINE` for an offline library: "The library's folder cannot be found, so this could not be done. The library opens again by itself when its folder is back." It replaces "The library's folder is not reachable.", which was never reached before, because nothing called `markOffline`.
- Existing text that is newly reachable: a capture queue of an encrypted project ended by the going carries the lock's own error ("ProjectLockedError: the project was locked, so the capture stopped"). For a plain project it carries the close's error.

## Existing tests changed
None.

## The coordinator's three additions
1. **One frame.** The keys are set before the one publish. Tests 4 and 14 assert the whole frame list, `toEqual` exactly one frame.
2. **A closed state never carries `gone`.** See :2126 and test 9.
3. **What a cut download run is left as.**
   - Its journal is left as it was when it was cut. With the library offline the runner writes nothing more, and with the folder gone nothing can be written anyway. So the journal says "running" or "queued", and the runner's memory no longer holds the run.
   - A run that the journal says is running and that nothing holds is shown **interrupted** (`downloads.ts:8`). That is the state that offers **"Resume downloads"** (R669; the same path as a close or a quit cutting a run, pinned in `downloads-routes.test.ts:638` "interrupted … notCompleted 2" and then resumed at :657).
   - So, after the reopen (T6), or after a restart, the button is there.
   - For an encrypted project the run was cut by the lock steps. After its unlock it shows interrupted with Resume downloads, the existing R669 path (`downloads-routes.test.ts:1021`).
   - Shown by reading and by those existing tests. I did not run a reopen, which is T6.

## M5 from T4's review (`markOffline` waits for a heartbeat write already in progress)
- `folderGone` does not await `markOffline`. The handle's mode and reason are set synchronously, before its first await, so every write is refused at once. Nothing else in the going (locks, stop, frame) waits for it.
- `stopTimer()` runs synchronously in the heartbeat's `stop()` (`lock.ts:186`), so no NEW tick starts.
- If a write already in flight is stuck in the operating system:
  - `markOffline`'s promise stays pending. It is not awaited and not tracked, so it holds nothing up in T5.
  - When the write finally fails, `lose(null)` is not called, because `stopped` is true. So no false "locked by another device" follows.
  - If it succeeds once the folder is back, it refreshes our own lock, which is harmless.
- **The cost is at the close.** `lib.close()` awaits `hb.stop()`, which awaits the same stuck write. A close while such a write hangs therefore waits on it. That is FR-786's case (a close stuck on the folder, said by L1). T5 adds nothing to it.

## NEEDS A RULING
1. **A batch that was between items when the folder went is lost from `pendingResume`.**
   - Where:
     - `packages/library/src/import/bulk/run.ts:1137-1138`. A pause between items does `await this.checkpoint("paused")` with no guard. With the handle offline, that governed save is refused with `ReadOnlyLibraryError("offline")`.
     - That error is not a "closing cut" (`run.ts:739`), so the run ends `failed` in memory, with a "stopped" note.
     - `suspendBatches` then does not count it as paused, so it is not put in `pendingResume`.
     - On disk its record still says "running", so after a reopen it reads as interrupted and can be resumed by hand. It is not resumed by itself.
   - The batch waiting on a lookup (the plan's test) IS a closing cut: its checkpoint failure is swallowed (`run.ts:1181`) and it counts as paused.
   - The plan names no engine change for T5, so I built none.
   - Options:
     - (a) accept, and list it;
     - (b) in the engine, treat `ReadOnlyLibraryError("offline")` like `LibraryClosedError` in `isClosingCut`;
     - (c) in the service, keep in `pendingResume` every batch that was running when the folder went and did not finish.
   - Recommend (b), in T6 or a small engine task. Not reproduced by a test; found by reading.

## Not expected by the plan / notes
- The session's background continuations are guarded by `lib.mode` (`attachWorker`, `resumeWorkerJobs`, `resumeProject`) or by `requireSession`. Nothing found restarts work on the kept, offline session.
- The plan says "`lock.test.ts`" elsewhere; that file does not exist (T4's report says so too).
- `closeLibrary` now has two added lines (:1589, :1591), as described above. Each acts only when the folder is gone.
- `libraryFolder` frames during a stuck close of a SILENT folder are unchanged. With `gone`, the close says `null` at once, because the closed state must not say gone. A silent folder (FR-786) keeps L1 during the close, as before.

## Runs (each file alone, `nice -n 10`)
Head commit **9ed42e1** `feat(service): a library whose folder is gone is noticed, refused and said (FR-795)` (one commit on 2b41bed). `git status --short` is empty.

- `library-gone.test.ts`: Tests 14 passed (14)
- `pnpm --filter @ao/library-service typecheck`: clean (tsc, no output)

**Ruling 5: every existing test file of the service that closes a library, UNTOUCHED.** These are the 55 files found by `closeLibrary|/libraries/close|svc.close|.close()`, which includes every file on the plan's "must not change" list. Each was run alone, one after another:

- `src/annotations-routes.test.ts`: Test Files 1 passed (1)  Tests 23 passed (23)
- `src/attach-asked-to-wait.test.ts`: Test Files 1 passed (1)  Tests 1 passed (1)
- `src/capture-queues.test.ts`: Test Files 1 passed (1)  Tests 33 passed (33)
- `src/capture-routes.test.ts`: Test Files 1 passed (1)  Tests 10 passed (10)
- `src/close-during-attach.test.ts`: Test Files 1 passed (1)  Tests 14 passed (14)
- `src/device-notices.test.ts`: Test Files 1 passed (1)  Tests 17 passed (17)
- `src/documents-route.test.ts`: Test Files 1 passed (1)  Tests 25 passed (25)
- `src/downloads-routes.test.ts`: Test Files 1 passed (1)  Tests 47 passed (47)
- `src/event-errors.test.ts`: Test Files 1 passed (1)  Tests 12 passed (12)
- `src/fieldwork-governance.test.ts`: Test Files 1 passed (1)  Tests 23 passed (23)
- `src/find-browser-routes.test.ts`: Test Files 1 passed (1)  Tests 44 passed (44)
- `src/find-routes.test.ts`: Test Files 1 passed (1)  Tests 47 passed (47)
- `src/fonts-cleanup.test.ts`: Test Files 1 passed (1)  Tests 2 passed (2)
- `src/held-file-document.test.ts`: Test Files 1 passed (1)  Tests 10 passed (10)
- `src/import-disk-full-answer.test.ts`: Test Files 1 passed (1)  Tests 3 passed (3)
- `src/import-disk-full.test.ts`: Test Files 1 passed (1)  Tests 2 passed (2)
- `src/import-log.test.ts`: Test Files 1 passed (1)  Tests 1 passed (1)
- `src/import-setup.test.ts`: Test Files 1 passed (1)  Tests 25 passed (25)
- `src/integrity-progress.test.ts`: Test Files 1 passed (1)  Tests 4 passed (4)
- `src/keep-awake.test.ts`: Test Files 1 passed (1)  Tests 5 passed (5)
- `src/library-audit.test.ts`: Test Files 1 passed (1)  Tests 11 passed (11)
- `src/library-folder.test.ts`: Test Files 1 passed (1)  Tests 15 passed (15)
- `src/library-place-routes.test.ts`: Test Files 1 passed (1)  Tests 10 passed (10)
- `src/lock-clears-import-memory.test.ts`: Test Files 1 passed (1)  Tests 15 passed (15)
- `src/lock-during-change.test.ts`: Test Files 1 passed (1)  Tests 3 passed (3)
- `src/lock-during-lookups.test.ts`: Test Files 1 passed (1)  Tests 8 passed (8)
- `src/lock-during-zotero.test.ts`: Test Files 1 passed (1)  Tests 15 passed (15)
- `src/look-up-again.test.ts`: Test Files 1 passed (1)  Tests 40 passed (40)
- `src/main.test.ts`: Test Files 1 passed (1)  Tests 15 passed (15)
- `src/media.test.ts`: Test Files 1 passed (1)  Tests 34 passed (34)
- `src/move-finish.test.ts`: Test Files 1 passed (1)  Tests 48 passed (48)
- `src/open-library.test.ts`: Test Files 1 passed (1)  Tests 26 passed (26)
- `src/pairing-port.test.ts`: Test Files 1 passed (1)  Tests 15 passed (15)
- `src/pairing-status.test.ts`: Test Files 1 passed (1)  Tests 27 passed (27)
- `src/project-recheck.test.ts`: Test Files 1 passed (1)  Tests 5 passed (5)
- `src/records.test.ts`: Test Files 1 passed (1)  Tests 9 passed (9)
- `src/recovery-code.test.ts`: Test Files 1 passed (1)  Tests 10 passed (10)
- `src/review-queue.test.ts`: Test Files 1 passed (1)  Tests 23 passed (23)
- `src/search-settings-routes.test.ts`: Test Files 1 passed (1)  Tests 41 passed (41)
- `src/server.test.ts`: Test Files 1 passed (1)  Tests 166 passed | 1 skipped (167)
- `src/settings-files.test.ts`: Test Files 1 passed (1)  Tests 28 passed | 1 skipped (29)
- `src/source-availability.test.ts`: Test Files 1 passed (1)  Tests 5 passed (5)
- `src/source-stops.test.ts`: Test Files 1 passed (1)  Tests 18 passed (18)
- `src/source-wait.test.ts`: Test Files 1 passed (1)  Tests 16 passed (16)
- `src/sources-list-pdf.test.ts`: Test Files 1 passed (1)  Tests 5 passed (5)
- `src/startup-token.test.ts`: Test Files 1 passed (1)  Tests 29 passed (29)
- `src/tools-routes.test.ts`: Test Files 1 passed (1)  Tests 19 passed (19)
- `src/transcription-jobs.test.ts`: Test Files 1 passed (1)  Tests 40 passed (40)
- `src/transcription-list-routes.test.ts`: Test Files 1 passed (1)  Tests 24 passed (24)
- `src/ui-only-routes.test.ts`: Test Files 1 passed (1)  Tests 128 passed (128)
- `src/watched-folders-routes.test.ts`: Test Files 1 passed (1)  Tests 59 passed (59)
- `src/your-library-routes.test.ts`: Test Files 1 passed (1)  Tests 35 passed (35)
- `src/zotero-sync-routes.test.ts`: Test Files 1 passed (1)  Tests 43 passed (43)
- `src/zotero-sync-scheduler.test.ts`: Test Files 1 passed (1)  Tests 43 passed (43)
- `src/zotero-web-resume.test.ts`: Test Files 1 passed (1)  Tests 2 passed (2)

## Fix round (R789)

Fresh implementer, branch `r21-t5-gone-service`, worktree `.claude/worktrees/kg-1-look`, on 9ed42e1. Three commits: 37c7f19 (I1), 72d5a46 (Minor 1), **097d16b** (Minor 2, head). Not pushed. `git status --short` empty.

**Methods touched (for the merge), all in `apps/library-service/src/state.ts`:** `folderGone` (and its doc comment), `stopSessionWork` (two lines at its top, its doc comment, plus a new private field `sessionWorkStopped` declared just above it), `activate` (a guard at its top). `closeLibrary`'s body and `onFolderBack` are NOT touched; nothing else moved. Tests only in `library-gone.test.ts`.

### I1: no key comes back while the folder is gone (37c7f19)
- `state.ts:2255-2258` `folderGone`: the lock loop now runs over EVERY encrypted project (`const encrypted = …`), so a lock is asked for a locked project too, and an unlock in flight is overtaken (R435 a, R443 a). `projectsLocked` is set only if one of them `isUnlocked` at that moment (as ruled).
- Test `library-gone.test.ts:396` "R789 I1: an unlock in flight when it goes is overtaken …": the sealed project locked; `s.repo.unlockProject` wrapped so the unlock request is held past `requireSession` with its lock count noted (R443 a) before the engine's unlock runs; two gone answers; release. Asserts: 423 `PROJECT_LOCKED`, key not in the ring, project locked, the one frame `{ lockWaiting: false, gone: true }` (no `projectsLocked`). **Failed first** with `{"unlocked":true}: expected 200 to be 423` (the reviewer's finding reproduced). The hold is at the service's call into the engine, not inside the key derivation (the engine has no seam there); it is the same overtake the reviewer's probe exercised.
- Test `:434` "R789 I1: an unlock asked while it is gone answers 503 LIBRARY_OFFLINE with S6; no key in the ring". **Passed first** (a guard: `requireSession` already refused it in 9ed42e1); it pins the error body `{ code: "LIBRARY_OFFLINE", message: S6, reason: "offline" }`.
- The overtaken unlock answers with the lock's existing 423 ("This project is locked…"), not S6 (the reviewer's optional point; not ruled, not done).

### Minor 1: the stop runs once (72d5a46)
- `state.ts:1624-1625` new `private readonly sessionWorkStopped = new WeakSet<Session>()`; `:1635-1636` at the top of `stopSessionWork`: a session already stopped returns `{ paused: [] }` at once, otherwise it is noted and the steps run. `closeLibrary` unchanged (it still awaits the gone stop, then calls `stopSessionWork`, which now returns at once). Test 13 (`["gone", "close"]`) passes unchanged.
- Test `:642` "R789 Minor 1: a close after the folder went runs the stop's steps once and answers promptly …": service with `closeGraceMs: 600_000`; spies on `beginClosing` and `zoteroSync.stopScheduler`; gone, settled; then work tracked that never ends (released in `onTestFinished` and before close); `POST /libraries/close` within 20 s → 200; each step counted once. **Failed first**: "the close did not happen within 20000 ms".

### Minor 2: an offline session's work is not started again (097d16b)
- `state.ts:1212-1216` top of `activate`: if `this.libraryFolderWatches.get(s.lib)?.gone`, `publishState()` and return (no listeners, Bulk Import, Find, worker attach, disk cache, backup/look-up-again timers or Zotero scheduler started).
- Test `:666` "R789 Minor 2: the folder goes during a move that is then not made …", through the move's own seam `beforeExecuteMove` (held, then throws "the destination went away" → the route's "Not moved" path → `activate`). The folder found gone during the hold; spies on `startBackupScheduler`, `startLookUpAgainTimer`, `startFind`, `zoteroSync.startScheduler`, `http.setDiskCache` set after the gone stop settled; none is called; the session is the same, read-only offline, gone; a `library.state` is published. **Failed first**: `expected "startBackupScheduler" to not be called at all, but actually been called 1 times`. (A first version checked the published state's count synchronously and failed once in nine runs: `publishState` publishes in the background; it now waits for it with `until`. Amended into the same commit.)
- Left, not ruled: on that same path the route then calls `resumeBatches(paused)` and `restartStoppedWork()` (`routes/libraries.ts:396-397`) on the offline session. Batches paused by the move's quiesce would resume and fail on the offline handle rather than stay in `pendingResume`. Outside the methods I may touch; worth a line in T6 or a later fix.

### Minor 4: the "nothing written" check can fail (no code change, no commit)
Two scratch mutations in `folderGone`, each run on test 3 alone and then reverted with `git checkout -- apps/library-service/src/state.ts`:
1. A write through the open index into the renamed folder (`s.index?.db.exec("CREATE TABLE IF NOT EXISTS planted_mutation (x)")`): test 3 failed at `library-gone.test.ts:354`, the snapshot of the renamed folder (`expected [ '.cache/', …(17) ] to deeply equal …`).
2. A write at the old place (`mkdir(<root>/.tmp, { recursive: true })`, as the marker would): test 3 failed at `:355` (`promise resolved "Stats{…}" instead of rejecting`).
Both places a write could land are covered; the test is unchanged.

### Minor 3: not mine (T6).

### Runs (each file alone, `nice -n 10`)
- `library-gone.test.ts` three times in a row on the head: Tests 18 passed (18) ×3 (and 3 more full runs while finding the flake above: 18/18 each).
- `library-folder` 15 passed; `close-during-attach` 14 passed; `source-stops` 18 passed; `source-wait` 16 passed; `open-library` 26 passed; `lock-during-change` 3 passed; `lock-during-lookups` 8 passed; `lock-during-zotero` 15 passed; `lock-clears-import-memory` 15 passed; `move-finish` 48 passed; `server` 166 passed | 1 skipped (167).
- `pnpm --filter @ao/library-service typecheck`: clean.
- (The service has no `key-lock*` test file; `key-lock-race.test.ts` is the engine's, untouched by this round. The lock-* files above are the service's key-lock tests.)
