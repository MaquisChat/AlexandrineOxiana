# A library whose folder is gone is noticed and said (FR-795): design and plan

Code read: worktree `.claude/worktrees/reader-main`, commit 7a7125e (build request 20). All line numbers are of that commit. Found by reading only; nothing was run, no disk was pulled out.

Short paths, as in FR-786's plan: `lib/` = `packages/library/src/`, `svc/` = `apps/library-service/src/`, `ui/` = `packages/ui/src/`, `shared/` = `packages/shared/src/`.

FR-786's plan (`2026-12-01-the-librarys-own-disk-not-answering.md`, ruled as R758) is taken as given: its probe `watchLibraryFolder` (T1), the service's `libraryFolder` frames and state key (T2), and the notice's L1, L2 (T3). This plan only ADDS to them. Its tasks are numbered T4 to T7 so that they follow T1 to T3.

## 1. The facts

### A. What happens today when the folder goes (disk pulled out, share unmounted, folder renamed)

Nothing notices it. Every call on the folder fails at once (ENOENT for a path that is no longer there). What each kind of work does:

| When | What happens (file:line) | What the person sees |
|---|---|---|
| A change starts after the folder went | `decide` reads `governance.yaml`. It is missing, so the change is refused (mutate.ts:396-399, :424-428). The refusal is then audited (mutate.ts:438). The audit's containment check fails first, because the project folder is gone (audit-store.ts:206 → io.ts:41-45) | `PathEscapeError` becomes 400 "That path is not allowed." (svc/errors.ts:173). This is false: nothing was wrong with any path |
| A change running when it went | The next step fails (ENOENT, or EIO on a pulled disk). The take-back fails too, so the marker is kept, `recoveryPending` is set and an in-memory warning `rolled-back-incomplete-write` is added (mutate.ts:560-585) | the act's own error: 404 "That file or folder could not be found." (errors.ts:224) or 500 "Something went wrong…" (:231); then the Library screen shows the incomplete-rollback banner with "Resolve…", whose acts also fail |
| Between changes: the lock's heartbeat | Every 30 s it reads `.lock` (ENOENT gives null) and tries to write it, which fails. After 120 s without a successful write it calls `lose(null)` (lock.ts:152-166). The handle becomes read-only `locked-by-other-device` with no device name (library.ts:340-347), and the service publishes the state (svc/state.ts:498) | **after 2 minutes, a false sentence:** "Read-only (locked by another device). Changes are off until the library is closed there." (StatusBanner.tsx:245-246). It stays read-only after the folder is back: nothing takes the lock again |
| A read | Reads from the index use the open SQLite file. If the folder was renamed on the same disk, they go on working (the file stays open). If the disk was pulled out, they fail. Reads of files fail with ENOENT | lists keep working or fail with 500; a source's file is 404 "That file or folder could not be found." |
| Downloads, transcriptions, captures, Bulk Import, watched folders, Zotero sync, look-up-again | Each item's write goes through a change and fails as above. No queue stops; each fails item by item. (Not traced queue by queue; each write path ends in `runMutation` or checks `lib.mode`) | each queue's own failures, with no cause given |
| The backup schedule | The run fails, and its failure record cannot be written either | a backup failure, if anything |
| The event stream | `GET /events` awaits `projectWarnings`, which fails quickly; every error is caught (svc/state.ts:2164-2184), so it opens with no project warnings (routes/libraries.ts:657-660) | the project warnings disappear from the banner |
| In memory afterwards | The session, the repository's state, unlocked projects' keys, the index handle and the queues all stay as they were | — |
| The folder comes back | Nothing happens. The library stays as it was: read-write with stale handles, or read-only "locked by another device" if more than 2 minutes passed | changes fail or are refused until the library is closed and opened again by hand |
| The next open | `openRepo` rolls back the kept marker and says so once (repo.ts:681; txn.ts:1173). An older copy at the place (a second disk carrying the same library) is caught by the audit anchors check, which reports a shorter log (repo.ts:641-643) | the usual one-time notes |
| The next start, folder absent | `reopenLast` fails and puts the library in `notFound` (svc/state.ts:1103-1133) | **"Library not found"** with Locate, Search, **Wait for the drive** (tries the last place every 5 s, checking the id) and Open a different library (ui/screens/LibraryNotFound.tsx:96-133, :143-175) |
| Close and quit | `closeLibrary`: every step fails fast. `lib.close` drains a queue whose turn has already failed; `releaseLock` reads ENOENT and returns (lock.ts:185-193) | prompt (as long as nothing hangs; hanging is FR-786's case) |

One write is not guarded by a containment check: the marker folder's `mkdir -p` of `<root>/.tmp` (txn.ts:177, :209). The only change that reaches it with the folder gone is a governance repair (`unreadablePolicyFallback`, mutate.ts:508, governance-edit.ts:206). After a Finder rename, that change would make an empty `<old place>/.tmp`. It is harmless (it holds no `library.json`) but it is a write outside the library.

### B. `watchAvailability` and the engine's "offline" state

- **`watchAvailability`** (lib/reconnect.ts:1348-1415):
  - It `stat`s `library.json` every 5 s. Any error, or a result that is not a file, counts as unreachable (:1371-1377).
  - On the first such answer it calls `markOffline`. On the first good answer it calls `markOnline`, retrying a lock that cannot be written for 3 ticks (:1388-1399).
  - It has no limit on a probe that never answers (the `inflight` guard, :1406).
  - It is exported (lib/index.ts:102) and specified in the original plan (phase-1 plan :404) and in the spec, §4.5 ("shows the library as *offline* … reconnects automatically", SPEC.md:234). It is **started nowhere**: no caller in `svc/`. The ledger has no ruling on it: its only mention is R758's listing of this item.
  - Tests: reconnect.test.ts:878-1022 (seven tests; the folder is renamed away and back under a temp root). Also zotero-sync.test.ts:429, :462 (calls `markOffline`).
- **`markOffline`** (lib/library.ts:519-526):
  - It makes the handle read-only with reason `offline` and remembers what it was before.
  - It stops the heartbeat, so the false "locked by another device" of A cannot happen.
  - Every governed change is then refused at its first step with `ReadOnlyLibraryError("offline")` (repo/state.ts:396). So are the run journals, transcription lists, backups and watched folders, which check `lib.mode` (lists/run-journal.ts:56, lists/transcription-list.ts:73, export/backup.ts:1492, import/watch.ts:2766).
  - It is package-internal: it is not exported from lib/index.ts.
- **`markOnline`** (library.ts:535-552, `reacquire` :381-417): takes the lock again and nothing else. It does not reopen the index, does not reload the repository's memory, and does not roll back the interrupted change's marker. Until the next open, that project's `recoveryPending` keeps refusing its writes (mutate.ts:569). **So "back online" in place would leave a library that looks writable but cannot be used, and on a disk that was pulled out its index file handle points at a file system that was unmounted.**
- **The service's treatment of "offline"** (already written, never reached):
  - `requireSession` refuses EVERY request with 503 `LIBRARY_OFFLINE` "The library's folder is not reachable." (svc/state.ts:890). Reads therefore fail honestly and at once.
  - `requireWritable` refuses with 409 READ_ONLY (:895-901).
  - The lock route calls `requireSession` too (routes/projects.ts:189), so **an encrypted project cannot be locked while the library is offline**.

### C. The interface and "offline"

- **The banner:** "Offline — reconnecting when ${volume} returns. Nothing can be changed until then; nothing is lost." (ui/components/StatusBanner.tsx:260-261, from `readOnlyReason === "offline"`, :424).
  - It is shown on the Library screen only (screens/Library.tsx:847).
  - The volume is `volumeOf(path)` (:399-411): a `/Volumes/<name>` name, or "the drive holding <folder>".
  - **It is not true for every cause:** after a rename the drive has not gone anywhere, and "nothing is lost" is false for a change cut when the folder went.
- **Refusals:** the lead for `LIBRARY_OFFLINE` is "The library is offline, so nothing was changed. It reconnects when its drive returns." (ui/api/library.ts:484). `errorText` joins the lead and the service's message (:521-533), so an offline read says "…when its drive returns. The library's folder is not reachable."
  - The same code is used for "No library is open." (svc/state.ts:886). That then reads "…It reconnects when its drive returns. No library is open.", which is already false today.
- **Screens with a read-only library:** each takes `mode` from `library.state` (Library.tsx:412-426; WatchedFolders.tsx:432-441; reader.tsx:317-321). Library.tsx:848 has its own sentence for offline: "The library is offline; attaching waits until it is back."
  - `open: false` makes each screen end and the Library screen go to the chooser (Library.tsx:414-421). **So "gone" must not be published as `open: false`**, or every screen is torn down and any text not yet saved is lost.
- **The notice on every screen** is FR-786's `SourceWaitNotice` (mounted once, App.tsx:85), fed by the `libraryFolder` key (T2/T3).

### D. What a test here can hold, and what only a real disk and a real Mac can show

**A test here can hold:**
- a library folder renamed away and back under the test's temp root (as reconnect.test.ts:894 does);
- the probe's `stat` injected to reject with any code (EIO, ENXIO, EACCES…), timed by a manual clock;
- a change held at a step (the FR-786 seams, `sourceTest.before("copy")`) while the folder is renamed away;
- another device's lock written into the folder while it is away;
- a different library's `library.json` put at the place.

**Only a real disk and a real Mac can show:**
- which error a `stat` gives on a pulled disk with files still open (ENOENT once `/Volumes/<name>` is gone, or EIO/ENXIO for a moment);
- whether an SMB or AFP share that is unmounted gives ENOENT, or a hang (FR-786's case);
- `/Volumes/<name>` left as an empty folder after an unclean eject (handled: no `library.json`, so still gone);
- the same disk coming back as `/Volumes/<name> 1`, or a second disk of the same name (the path then never returns; a same-id older copy is caught by the anchors);
- whether the SQLite handle survives a remount (assumed not: the reopen does not rely on it);
- an unmount during the Mac's sleep and a remount at waking (gone, then back);
- macOS privacy settings withdrawing access to removable volumes (EPERM).

## 2. The design

### What the person sees

**The folder is gone** (two probe answers in a row say so, so 5 to 10 s after it went). The notice at the top of every screen, in FR-786's region, says:

- **S1** (always): "The folder your library is kept in cannot be found. If it is on an external disk, check that the disk is plugged in and switched on; if it is on a network drive, check that you are connected to it. Until the folder is back, nothing can be saved, and screens cannot load anything from the library. The app opens the library again by itself when the folder is back in its place."
- **S2** (always, after S1): "If you renamed or moved the folder, or the disk now has a different name, use “Switch library” on the Library screen and open the library from where it is now."
- **S3** (when an encrypted project was unlocked): "The projects you had unlocked were locked when the folder went; you will need their passphrases again."
- **S4** (when a download run was cut): "Downloads that were running stopped when the folder went; start them again once the library is open."
- **S5** (when a different library is at the place): "A different library is now in that place, so the app has not opened it. It goes on waiting for this library's folder."
- **No button.** "Switch library" already exists (Library.tsx:918-926).
- **The notice names no folder and no disk.** It shows nothing that the app does not already show.
- **Order of the notices:** L2 over S over L1 over round 20's notices. While S shows, round 20's notices are not shown.

**Anything asked while it is gone** (a read, a save, a lock, an unlock) is answered 503 `LIBRARY_OFFLINE` with:
- **S6:** "The library's folder cannot be found, so this could not be done. The library opens again by itself when its folder is back."
- `errorText` says a `LIBRARY_OFFLINE` that has a message in the service's own words, with no lead. This also mends "No library is open."

**The Library screen's "Offline — reconnecting when … returns" banner is not shown.** S1 says it on every screen, and the banner's words are not true for a rename or a cut change. The read-only state itself stays: screens disable their edits as for any read-only library.

**The folder is back in its place with the same library** (same `libraryId` in `library.json`):
- The library is opened again, exactly as an open from the chooser does: the lock, the roll-back of an interrupted change (said once, as today), the index check, then the background work.
- The notice goes, with no sentence.
- Screens stay where they were. `library.state` arrives with the same `libraryId`.
- Imports that were paused when it went go on by themselves; downloads do not (R668).
- Another device holding the lock by then: the library opens read-only, and the existing "locked by <device>" banner says so.
- An older copy of the same library: the existing anchors check says so.

**A different library at the place:** it is not opened. S5 is added, and the app keeps waiting.

**The reopen fails** (the folder is back but cannot be opened): the library is closed (`open: false`) and named as not found. The existing "Library not found" screen then shows, with "Wait for the drive".

**Close, Switch library and quit while it is gone:** they go on as today and return promptly, since the work was already stopped. The next start shows "Library not found" (existing; enough).

### What each part gains

**Engine (T4).**
- `watchLibraryFolder` gains an optional `onAnswer` that hands the service each settled probe, classified as one of:
  - `there`: `library.json` is a file;
  - `gone`: an error code that is not process-local, or `library.json` is not a file;
  - `no-verdict`: EMFILE, ENFILE, ENOMEM, EAGAIN, EINTR, EBUSY, or an error with no code.
- `markOffline` is exported.
- Nothing else changes; `watchAvailability` and `markOnline` are left as they are (ruling 2).

**Service (T5: gone; T6: back).**
- **On two `gone` answers in a row:**
  - `markOffline` (refuses every write; stops the heartbeat).
  - The background work stops exactly as at a close. The stop steps of `closeLibrary` (svc/state.ts:1556-1612) are factored into one method, and the close keeps calling them.
  - The batches paused there are kept to resume at the reopen (`pendingResume`, :558, :1238).
  - Each unlocked encrypted project is locked through the lock route's own steps (R379 and R386 hold).
  - It publishes `libraryFolder: { lockWaiting: false, gone: true, … }`.
- **On a `there` answer while gone:**
  - The service reads `library.json`. A different id gives `otherLibrary`.
  - With the same id: a quiet close (no `open: false` published), then `openLibrary` and `adopt` on the same place.
  - One reopen runs at a time. A failure gives `notFound` and `open: false`.

**Interface (T7).**
- S1 to S5 in `SourceWaitNotice`, from `libraryFolder`.
- S6 in the service's own words.
- No offline banner.

### What stays exactly as it is

- FR-786's L1, L2 and their frames.
- Every round 20 frame.
- The quit's 90 s and 95 s.
- The lock's R379 and R386 rules.
- `openLibrary`, `adopt`, `openRepo` and their recovery.
- The "Library not found" screen.
- The heartbeat's 120 s for a library that is NOT gone.

### Not built, and why

- **Coming "back online" in place (`markOnline`):** it would leave stale handles and a project that refuses until the next open (B).
- **Starting `watchAvailability`:** it would be a second poller, it has no limit on a probe that never answers, and it acts on a single answer.
- **Keeping keys across a gone folder:** ruling 4.
- **Resuming download runs by themselves:** R668 says nothing continues by itself.
- **Finding the folder under its new name by itself:** "Search for library" exists for that.
- **A separate sentence for "not allowed" (EACCES/EPERM):** ruling 3.
- **Mending the failing act's own misleading sentence** ("That path is not allowed.") in the 5 to 10 s before S1 shows: ruling 6.

## 3. Points for the coordinator's ruling

1. **The direction does not fit the code at "come back by itself".**
   - The engine's ready-made way back (`markOnline`) takes the lock again and nothing else (B).
   - Options:
     (a) in place: cheap, but the index handle, the repository's memory and the cut change's `recoveryPending` stay stale;
     (b) a full reopen of the same place after an id check: reuses `openLibrary`, `adopt` and `openRepo`'s recovery. It ends what a close ends: keys, media tickets, move tokens, download runs.
   - **Recommend (b).**
2. **`watchAvailability`: not started, and retired.**
   - It duplicates FR-786's probe, acts on one answer, and has no limit on a stuck `stat`.
   - Keep `markOffline`, the refusing switch.
   - Leave `watchAvailability`, `markOnline` and their seven tests in place this round, with a doc line "not used by the service (FR-795)". Delete them in a later clean-up item.
   - **Recommend this.**
3. **Which answers mean "gone".**
   - Every error code except the process-local ones listed in section 2, plus a `library.json` that is not a file. It takes two in a row (5 to 10 s).
   - Cost: EACCES or EPERM (the Mac's privacy settings, a share's permissions) is treated as gone, and S1's "cannot be found" is then not quite the cause.
   - **Recommend one class now;** a sentence of its own only if the owner's Mac check shows EPERM in practice.
4. **Keys when the folder goes: lock every unlocked encrypted project at once.**
   - Alternative: keep the ring and hand it to the reopened session. That needs the lock route allowed while gone, and keeps keys in memory for as long as the disk is away (it may be in a bag).
   - Cost of locking: passphrases again after every replug, and after an unmount during sleep.
   - **Recommend locking,** said by S3.
5. **Work when it goes: stopped as a close stops it** (one factored method). Paused imports are kept for the reopen; downloads are cut and said by S4. **Recommend this.**
6. **The words.**
   - S1 to S6 as written.
   - The offline banner is not shown.
   - `LIBRARY_OFFLINE` is said in the service's own words. This changes one row of library-error-text.test.ts:98 and one test in StatusBanner.test.tsx:108.
   - The first act that fails in the 5 to 10 s before S1 keeps its own sentence, which may be misleading ("That path is not allowed."). Mending it would mean probing on every failed change: not built.
   - **Recommend this.**
7. **The reopen fails:** `open: false` plus `notFound`, so the existing "Library not found" screen shows. **Recommend this.**
8. **The next start:** the existing "Library not found" is enough. **Recommend building nothing.**
9. **Size and order.**
   - Four tasks: T4 small; T5 medium; T6 medium; T7 small.
   - The work is about one and a half times FR-786.
   - The smallest honest first piece is T4, T5 and T7 with S1's last sentence replaced by "When it is back, use “Switch library” and open the library again." It notices, says, refuses, stops work and locks keys, with no reopen.
   - **Recommend all four in one round,** T6 last.

## 4. The implementation plan

**Way of working:** that of `.superpowers/sdd/PLAN/impl-common-reader.md`.

**Read first:**
- the rulings R26, R247, R379, R386, R546, R551, R668, R758;
- FR-786's plan, sections 2 and 6;
- this design.

**Tests first.** Every wait goes through the manual clock of FR-786's `FolderWatchClock`. A held promise is released in `finally` and by `onTestFinished`.

**Needs from FR-786:** T1 merged, for T4. T2 and T3 merged, for T5, T6 and T7: the seam `StateOptions.watchLibraryFolder`, the `Map<Library, LibraryFolderWatch>`, `libraryFolderView()`, and the type `LibraryFolderView`.

**Waves:**
- Wave A, after FR-786's join, at the same time: T4 and T7. T7 owns the shared type's additions.
- Wave B: T5, from the join of T4 and T7.
- Wave C: T6, from T5. It touches the same file, svc/state.ts.

### T4 (wave A): the probe says what it found; `markOffline` exported

**Files**
- Modify: `lib/fs/library-folder-watch.ts` (+ its test), `lib/index.ts`, `lib/reconnect.ts` (doc line only, ruling 2).

**Produces**
```ts
export type FolderAnswer = { kind: "there" } | { kind: "gone"; code: string } | { kind: "no-verdict" };
export const NO_VERDICT_CODES: ReadonlySet<string>; // EMFILE ENFILE ENOMEM EAGAIN EINTR EBUSY
export function folderAnswerOf(r: { ok: true; value: unknown } | { ok: false; error: unknown }): FolderAnswer;
// watchLibraryFolder(root, onChange, opts?: { stat?; clock?; onAnswer?: (a: FolderAnswer) => void })
export { markOffline } from "./library.js";
```

**The rule**
- A resolved value whose `isFile` is a function returning false gives `gone` with code `"NOTFILE"`. Any other resolved value gives `there`, so T1's tests, whose `stat` resolves to nothing, are unchanged.
- A rejection with a code in `NO_VERDICT_CODES`, or with no string code, gives `no-verdict`. Any other code gives `gone`.
- `onAnswer` is called once per settled probe, before `onChange(false)`, and never after `stop()`.

**Tests**
- "a file is there".
- `it.each(["ENOENT","ENOTDIR","EIO","ENXIO","ENOTCONN","ESTALE","ETIMEDOUT","EACCES","EPERM"])` "is gone with its code".
- `it.each(["EMFILE","ENFILE","ENOMEM","EAGAIN","EINTR","EBUSY"])` "is no verdict"; "an error without a code is no verdict".
- "library.json that is a folder is gone (NOTFILE)".
- "onAnswer once per settled probe; none after stop(); onChange as before".
- "the real folder renamed away and back under the temp root: gone ENOENT, then there".
- "markOffline from the package index: a change is refused with ReadOnlyLibraryError('offline'); with the folder renamed away, 5 heartbeat ticks over 150 s of the fake clock leave the reason 'offline', never 'locked-by-other-device'". This pins A's heartbeat fact.

**Must not change:** T1's tests, `reconnect.test.ts`, `lock.test.ts`; `pnpm --filter @ao/library typecheck`.

**Commit:** `feat(library): the folder probe says whether the library's folder is there (FR-795)`

### T5 (wave B): the service notices the folder gone, refuses, stops work, locks keys, says it

**Files**
- Modify: `svc/state.ts`. It gains:
  - `onFolderAnswer(s, a)`;
  - `folderGone(s)`;
  - `stopSessionWork(s, why: "close" | "gone")`, factored out of `closeLibrary` :1556-1612, with `closeLibrary` calling it;
  - `lockEncryptedNow(s, id, why)`, factored out of routes/projects.ts:190-211, with the route calling it;
  - the S6 message at :890;
  - `libraryFolderView()`'s additions.
- Modify: `svc/routes/projects.ts` (the call to the factored lock steps).
- Create: `svc/library-gone.test.ts`, with the set-up of FR-786's `library-folder.test.ts`.

**Consumes:** T4's `onAnswer`, `FolderAnswer`, `markOffline`; T2's watch map and frames; T7's `LibraryFolderView` additions.

**Produces**
```jsonc
// source.wait frame of its own, and library.state's libraryFolder (open form; mode "read-only", readOnlyReason "offline"):
{ "libraryFolder": { "lockWaiting": false, "gone": true, "projectsLocked": true, "downloadsStopped": true } } // the last two only when so
// 503 { code: "LIBRARY_OFFLINE", message: S6, reason: "offline" } for every request needing the session while gone
```

**The rule**
- Two `gone` answers in a row run `folderGone(s)` once. A `there` or `no-verdict` answer resets the count.
- `folderGone(s)`, in this order:
  1. `markOffline(s.lib)`.
  2. Note which encrypted projects hold a key; lock each through `lockEncryptedNow`.
  3. `stopSessionWork(s, "gone")`. It keeps the session, the index handle and the lock file, and it does not call `lib.close`.
  4. `pendingResume = { root, batches: paused }`.
  5. Publish the frame, directly, never through `publishState`.
- While gone, the "Offline" banner's reason still comes through `readOnlyReason`. T7 hides that banner.
- A `there` answer while gone is handed to `this.onFolderBack(s)`. In T5 that only reads `library.json`: a different id sets `otherLibrary: true` and publishes; the same id does nothing. T6 fills it in.
- Nothing is logged with a path or a name.

**Tests** (injected `stat` and manual clock through `StateOptions.watchLibraryFolder`; the real folder renamed where it says so)
- "one gone answer changes nothing; two in a row: library.state read-only offline, frame { libraryFolder: { lockWaiting: false, gone: true } }".
- "a no-verdict between two gone answers resets the count".
- "while gone: GET /projects and POST of a note answer 503 LIBRARY_OFFLINE with S6; nothing is written into the folder renamed away" (its file list is the same before and after).
- "an unlocked encrypted project is locked when it goes: projectsLocked true; its key is no longer in the ring; a project that is not encrypted is untouched".
- "a download run is cut: downloadsStopped true; the run's handle is forgotten" (downloads.ts:591).
- "a Bulk Import batch running when it goes is paused and kept in pendingResume for that root".
- "the heartbeat does not demote the library to locked-by-other-device over 150 s of being gone".
- "a different library's library.json at the place: otherLibrary true; not opened".
- "close while gone answers promptly, the probe is stopped after it; quit (svc.close) resolves".
- "GET /libraries after a restart with the folder absent names it in notFound" (existing behaviour, pinned).
- "raw frames and log lines name neither the folder's path nor its name".

**Must not change:** `close-during-attach.test.ts`, `lock-clears-import-memory.test.ts`, `capture-queues.test.ts`, `transcription-jobs.test.ts`, `zotero-sync-routes.test.ts`, `open-library.test.ts`, `source-wait.test.ts`, FR-786's `library-folder.test.ts`; `pnpm --filter @ao/library-service typecheck`.

**Commit:** `feat(service): a library whose folder is gone is noticed, refused and said (FR-795)`

### T6 (wave C): the same library back in its place is opened again

**Files**
- Modify: `svc/state.ts`:
  - `onFolderBack(s)`;
  - `reopenAfterGone(s)`;
  - `closeLibrary({ quiet?: boolean })`: quiet publishes nothing and keeps the `gone` record, so `requireSession` answers S6, not "No library is open.", until the adopt.
- Create: `svc/library-back.test.ts`.

**The rule**
- On a `there` answer while gone, with the same id:
  1. Run one `reopenAfterGone` at a time.
  2. `await closeLibrary({ quiet: true })`.
  3. `const lib = await this.openLibrary(root)`.
  4. If `lib.id` differs: close it and go back to gone with `otherLibrary`.
  5. Otherwise `await this.adopt(lib)`. Its `activate` publishes the open state with no `libraryFolder`, and consumes `pendingResume`.
- If steps 3 to 5 fail: `notFound = { libraryId, name }`, the gone record is cleared, `open: false` is published.
- A close or another library's opening during the reopen supersedes it, as `reopenLast` is superseded (svc/state.ts:1103-1146).

**Tests** (the real folder renamed away and back under the temp root)
- "renamed away and back: opened again by itself; library.state open, same libraryId, no libraryFolder; a new note is then saved".
- "a change cut when it went (held at a seam, folder renamed, released): at the reopen its marker is rolled back and said once; its half-written file is gone".
- "a batch paused when it went resumes at the reopen" (spy on `resumeBatches` with the kept list).
- "another device's lock at the place: reopened read-only locked-by-other-device".
- "a different library at the place, then the right one back: the first not opened, the second opened".
- "the reopen's open fails (seam throws): open:false, and GET /libraries names it in notFound".
- "a request during the quiet close answers S6, never 'No library is open.'".
- "a close during the reopen: nothing is adopted after it; the lock is released".

**Must not change:** all of T5's list, plus `move-finish.test.ts` and `server.test.ts`.

**Commit:** `feat(service): the library opens again by itself when its folder is back (FR-795)`

### T7 (wave A): the notice and the refusals say it

**Files**
- Modify: `shared/api/sources.ts`. `LibraryFolderView` gains optional `gone?: true; otherLibrary?: true; projectsLocked?: true; downloadsStopped?: true`.
- Modify: `ui/components/SourceWaitNotice.tsx` (+ test).
- Modify: `ui/api/library.ts` `errorText`: `LIBRARY_OFFLINE` with a message is said in its own words (+ `library-error-text.test.ts:98`).
- Modify: `ui/components/StatusBanner.tsx` `bannersFor`: no banner for `offline` (+ `StatusBanner.test.tsx:108`).
- Modify: `ui/App.test.tsx`.

**Produces:** exported `S1_TEXT` to `S6_TEXT`, word for word as in section 2. S6 also goes into shared as `LIBRARY_FOLDER_GONE_TEXT`, which the service uses in T5.

**Tests**
- "gone: S1 and S2 on any screen, no button, focus unchanged".
- "projectsLocked / downloadsStopped / otherLibrary add S3 / S4 / S5, in that order".
- "S over L1; L2 over S; while S shows, round 20's N1 and its button are not shown".
- "a frame with libraryFolder null takes S away with no sentence".
- "errorText: LIBRARY_OFFLINE with S6 says S6 alone; with 'No library is open.' says that alone; with no message, the lead".
- "bannersFor: offline gives no banner; the other reasons are unchanged".
- In App.test.tsx: "S1 shows on the About screen".

**Must not change:** the other tests of `SourceWaitNotice.test.tsx`, `StatusBanner.test.tsx` and `FindAcquire.test.tsx` (:1164-1166, :2055, :2255: their offline sentence is the service's own, so it still shows). Run `lint:css` and `lint:colours`.

**Commit:** `feat(ui): the notice says when the library's folder is gone (FR-795)`

## 5. Review focus

1. **The library comes back as the wrong thing**: another library, an older copy, or with a cut change not rolled back. Pinned by T6's "a different library at the place…", "a change cut when it went…" and "another device's lock…"; the anchors check for an older copy is existing behaviour.
2. **A write lands while the folder is gone**, or lands at the old place after a rename. Pinned by T5's "nothing is written into the folder renamed away", T4's markOffline test, and T6's "a close during the reopen".
3. **A false sentence**: the heartbeat's "locked by another device", the offline banner's "nothing is lost", "No library is open." during the reopen. Pinned by T5's heartbeat test, T7's bannersFor test and T6's "a request during the quiet close".
4. **Keys or work outlive the folder**: a key in the ring after it went, a download still writing, a stuck reopen. Pinned by T5's "locked when it goes", "a download run is cut" and "close while gone answers promptly".
5. **A blip treated as gone, or gone never cleared**: one EIO, a process-local error, a reopen that fails and leaves the notice for ever. Pinned by T4's no-verdict cases, T5's "one gone answer changes nothing" and "resets the count", and T6's "the reopen's open fails…".

## 6. The coordinator's rulings (Ruling R759; they bind every task, and some ADD to a task)

1. **Point 1: (b).** The same library back in its place is opened again by a FULL reopen after an id check, never by `markOnline`. It ends what a close ends (keys, media tickets, move tokens, download runs).
2. **Point 2: `watchAvailability` is not started.** It, `markOnline` and their tests stay in place this round with the doc line "not used by the service (FR-795)"; their removal is listed under FR-795 as a later clean-up. `markOffline` is exported and used.
3. **Point 3: one class.** Every error code except the process-local ones counts as "gone", and a `library.json` that is not a file; TWO answers in a row. A permission withdrawn (EACCES, EPERM) is treated as gone and said by S1; a sentence of its own only if the owner's Mac shows it in practice (listed).
4. **Point 4: every unlocked encrypted project is locked at once when the folder goes**, said by S3. The disk may be in a bag; a key does not wait in memory for it. The cost (passphrases again after every replug) is told to the owner as a decision they can overturn.
5. **Point 5: work stops as a close stops it**, by ONE factored method that the close itself calls. **Added to T5:** `closeLibrary` must behave exactly as before — every existing test file of the service that closes a library passes UNTOUCHED (find them by search for `closeLibrary`, `/libraries/close` and `svc.close`, list them in the report with their results). Paused imports are kept for the reopen; download runs are cut and said by S4 (nothing continues by itself: R668).
6. **Point 6: the sentences S1 to S6, word for word as section 2 has them; the Library screen's "Offline —" banner is not shown.** They are fixed; a better wording is proposed in a report, not built. One check is added to T7: S4 says "start them again once the library is open" — find the button a cut download run offers after a reopen and its exact words; if S4 could name it, propose the wording under NEEDS A RULING (build S4 as written). The first act that fails in the 5 to 10 seconds before S1 keeps its own, possibly misleading sentence ("That path is not allowed."): accepted and listed under FR-795.
7. **Point 7: yes.** A reopen that fails gives `open: false` and the existing "Library not found" screen.
8. **Point 8: nothing is built for the next start.**
9. **Point 9: all four tasks are built, T6 last — but round 21's build is not held for them.** Wave A (T4 from T1's reviewed head; T7 from T3's reviewed head) starts as soon as FR-786's T1 and T3 are reviewed and joined; T5 from the join of T2, T4 and T7; T6 from T5. If T5 or T6 is not joined when everything else of round 21 is, build request 21 is cut without them and they are round 22. A piece of FR-795 is joined into round 21 only if what is joined is honest by itself: T4 alone is; T7 without T5 is NOT (its sentences would promise what nothing does) — so T7 is joined only together with T5, and T5 without T6 only with S1's last sentence replaced as point 9 of section 3 says. The coordinator decides at the join.
10. **For the reviewers of T5, T6 and T7 to press on:** text typed in a note or a field while the folder was gone — is it still in its editor after the reopen, and can it then be saved (after unlocking, for an encrypted project)? A Mac waking from sleep with the library on an external disk (two "gone" answers before the disk is back): what is cut and what is locked — for the owner's checks, not to be solved here.
11. **Nothing identifying anywhere:** the frames, the state and the log carry no path and no name; the notice names no folder and no disk.
12. **Reports** `.superpowers/sdd/PLAN/task-R21-T<n>-report.md`; common brief `.superpowers/sdd/PLAN/r21-795-common.md`. Each task then gets a fresh reviewer.

## 7. Round 22 (Ruling R796): the owner's decision 35 built as (b), and what T6's review found

Round 21 cut T5, T6 and T7 from build 21 (R793). They are merged on `r22-gone` (from build request 21, e793996). Section 6 stands except where this section says otherwise. Decision 35 is the owner's and is not answered yet; (b) is built ahead of the answer, and so that (a) or (c) is a change of one constant.

13. **Ruling 4 is replaced.** When the folder goes, the encrypted projects that are unlocked at that moment STAY unlocked in the service's memory for `GONE_KEYS_KEPT_MINUTES` (10; `packages/shared/src/api/sources.ts`), counted from `folderGone` on the service's injected clock, by wall time: a machine that slept through the time locks them on its first tick after waking. With the constant 0 everything behaves as ruling 4 did (locked at once, `projectsLocked` in the first frame); with `Infinity` no lock comes from a lost folder. An encrypted project that is NOT unlocked at that moment is locked as T5 does today, so that an unlock in flight is overtaken (R435 a, R789 I1): only a key already held is kept.
14. **While the folder is gone** every request is still answered 503 S6, an unlock included. One exception: a lock asked for a project whose key is kept wipes that key at once, needs no disk, writes nothing, and answers as a lock answers.
15. **The time runs out with the folder still gone:** every kept key is wiped by the same steps T5's lock at the going used (`lockEncryptedNow(…, "gone")`, R379 and R386 b unchanged: a lock under a stuck write of the app's own does not wipe the key until that write returns). `projectsKept` goes, `projectsLocked` comes, in ONE frame.
16. **The same library is back in time:** the reopen stays a FULL reopen (ruling 1: media tickets, move tokens and download runs end as at a close). The keys alone are carried: taken from the old session before its quiet close, held only in memory by the reopen, and after the adoption each such project is unlocked with its carried key through the engine's own unlock from the point where the passphrase has given the key, so that everything an unlock starts (the project's index, the worker jobs that rerun at an unlock, the audit record an unlock writes, if it writes one) happens as at any unlock. The key is checked against the project as it is on disk NOW, exactly as an unlock checks it; a project whose key no longer fits (an older copy, a passphrase changed elsewhere) is left locked, with no error shown. If the engine has no unlock by key, the smallest one is added in `packages/library` and named in the report.
17. **A carried key is never written, logged, or put in a frame, an answer or an error, and its copies are zeroed in a `finally`:** after the hand-over; when the reopen fails (the library is closed: ruling 7), is superseded (a close, a switch, another library opened, a quit) or meets a different library. The timer is cancelled when a reopen begins; a reopen that began in time hands the keys over even if it ends after the time.
18. **A different library at the place (S5):** the kept keys stay until the time runs out. **Close, Switch library, quit, another library opened while gone:** kept keys are wiped as a close wipes keys.
19. **The sentences. S3 is replaced by two, fixed word for word (the number is built from the constant):**
    - **S3a** (`projectsKept`): "The projects you had unlocked stay unlocked for 10 minutes. If the folder is not back by then, they are locked, and you will need their passphrases again. To lock them sooner, quit the app."
    - **S3b** (`projectsLocked`): "The projects you had unlocked were locked, because the folder was gone for more than 10 minutes; you will need their passphrases again. If you were typing in one of them, copy your text somewhere else now: it cannot be saved here."
20. **From T6's review (`.superpowers/sdd/PLAN/task-R21-T6-review.md`), all to be mended:** I1 (a failed reopen shows "Library not found" from the Library screen too: the screens' task); I2 (`GET /libraries` names the library, read-only and offline, during the quiet close); Minor 1 (a reopen whose open hangs: the probe of the root is started before the open, so that FR-786's notice can say the folder is not answering; if that is not small, it is reported and listed); Minor 2 (the read of `library.json` in `onFolderBack` is bounded at 10 s; a timeout is no verdict); Minors 3 to 5 and the test of an older copy of the same library. From T5's second look (`task-R21-T5-review.md`): whatever is still open, with the move's "not moved" path that starts work again on a gone session.
21. **The Reader while the folder is gone** (T6's note): a page whose data cannot be fetched does not end the document and does not unmount the note editor; after the reopen the document is read again. The screens' task.
22. **The backup check's `mkdir -p`** (T6's note on T5; `packages/library/src/export/backup.ts`) must never re-create a library's folder that is gone: round 22's engine batch.
23. **The log-fields guard** (`apps/library-service/src/log-fields.test.ts`) must pass on the merged code: T5 and T6 were written before it (two lines of `state.ts` hand it `err: this.describe(err)`).
24. **FR-798** (two opens of a library at the same instant) is mended with the service task, since it is the same code.
25. **Tasks and branches:** G the service (`r22-g-gone-service`), U the screens (`r22-u-gone-screens`), both from `r22-gone` a9ebdbf, which already has `projectsKept` and the constant. Each gets a fresh reviewer; the keys' handling gets a second pair of eyes whatever the first review says.
26. **The carried keys are handed over BEFORE the adoption's `library.state` is published** (added when the screens' task reported: at that frame the Reader asks `GET /projects`, and an answer of "locked" for a project whose key is still on its way ends the reader and loses the note being typed). From the first frame after a reopen, every project whose carried key fits is unlocked.
27. **On the screens' report** (`task-R22-u-report.md`): "the document is read again" is built as "the ranges that waited are asked for again" — accepted (reopening the document would unmount the note); a document that failed while OPENING during the gone time keeps today's failure view and "Open again" — accepted; a range refused in the 5 to 10 seconds before the going is said ends the document as today — the same accepted window as ruling 6, listed under FR-795; the annotation list refused while gone asks again by itself when the folder is back — to be built in the fix round. With the constant at 0 or Infinity (the owner's options (a) and (c)) the sentences S3a and S3b need another look as well as the constant.
28. **`projectsLocked` is a lock, on every screen** (Ruling R800, from the second look at the screens): when the time ran out, nothing a locked project decrypted stays on a screen or in the page's memory — the Reader of an encrypted project ends as it ends for any lock, and the unsaved text of a note is NOT kept. Ruling 19's sentences change with it and are fixed anew: **S3a** "The projects you had unlocked stay unlocked for 10 minutes. If the folder is not back by then, they are locked and you will need their passphrases again. Text you are typing in them cannot be saved until the folder is back, and it is lost when they are locked: copy it somewhere else if the folder may be away for longer. To lock them sooner, use “Lock project” on the Library screen or quit the app." **S3b** "The projects you had unlocked were locked, because the folder was gone for more than 10 minutes; you will need their passphrases again."
29. **A refusal that arrives late does not end the document** (R800): only `library.state` clears the Reader route's knowledge that the folder is gone; a refusal of a request sent while the folder was gone, or before the latest adoption, is asked again once if an adoption has arrived since, and waits otherwise.
30. **Ruling 17 is changed: ONE time limit for every copy of a key** (Ruling R801, from the keys review). The time counted from the going is not cancelled when a reopen begins: it covers the old session's keys and the reopen's carried copies until the hand-over has happened. If it runs out during a reopen, the carried copies are zeroed at once, the reopen goes on and hands nothing over, and the frame says `projectsLocked`. A reopen that is superseded zeroes its carried copies at once, not when its open returns. A close (a close, a switch, another library opened, a quit) locks every kept key as its FIRST step. The time is up when the wall clock has reached the deadline, or reads earlier than at the going, or a monotonic clock says the minutes have passed. The hand-over's `key.unlock` audit entry says that no passphrase was entered.
31. **FR-798** (R801): a later open, create or reconnect SUPERSEDES the one in hand (it never waits behind it); the superseded one is closed in full when it returns and is answered 409 `OPEN_SUPERSEDED`, "Another library was opened in the meantime, so this one was not opened." If that cannot be built on `reopenLast`'s own mechanism in about 60 lines, FR-798's commit is reverted and the item stays listed.
