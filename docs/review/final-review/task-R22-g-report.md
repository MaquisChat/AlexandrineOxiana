# R22 G report: the service keeps keys for a limited time, carries them over the reopen, and mends what the reviews found (FR-795, FR-798; R796)

Worktree `.claude/worktrees/kg-1`, branch `r22-g-gone-service`, base `r22-gone` a9ebdbf.

## How the keys travel (written before building)

**Today.** A session's keys live in ONE place: the session's `KeyRing` (`s.ring`, made in `adopt`, handed to `openRepo` as `core.keyRing`). The ring keeps its own `Buffer` per key id and zero-fills it on `remove`, on a replacing `add` and on `clear` (`packages/library/src/crypto/keys.ts`). A close zeroes them all (`closeLibrary` → `s.ring.clear()`); a lock zeroes one (`lockProject` → `keyRing.remove`, between write-queue turns, R379; hidden at once by `markLocking`, R386 b).

**An unlock by passphrase** (`POST /projects/:id/unlock` → `repo.unlockProject` → `unlockNow`, `repo/projects.ts`): the lock count is noted (R443 a); `recoveryPending` refuses; the key file `keys/project-key.json` is read **from the disk now** and the passphrase (or recovery code) unwraps it: AES-GCM's tag is the **first and only check of the key against the disk**. The derived key is added to the ring (a copy) unless a lock overtook it (R435 a), and the derived buffer is zeroed in a `finally`. Then the `key.unlock` audit entry, then the index's `projectUnlocked` reload. The route then starts the project's work (`resumeProject` with worker jobs, the transcription list's kick, Find, the scheduled backup, the look-up holds and the look-up-again pass, `publishState`).

**What I add.**
1. **Kept, not wiped, at the going** (rulings 13–15): `folderGone` leaves the keys of the projects unlocked at that moment in the old session's ring (no new copy). The projects NOT unlocked are locked as T5 does (overtaking an unlock in flight). One wall-time check on the folder-watch-style clock's 5 s interval wipes them through `lockEncryptedNow(…, "gone")` when the time is up (R379/R386 b unchanged). A lock route call for a kept key, while gone, goes through the same `lockEncryptedNow`.
2. **An unlock by key in the engine** (ruling 16; the engine has none): `Repo.unlockProjectWithKey(projectId, keyId, key)`. It is `unlockNow` from the point where the passphrase has given the key — same lock-ask counting, same `recoveryPending` refusal, same add (overtaken check, pending locks, `serialNext`), same `key.unlock` audit, same `projectUnlocked` reload — with the passphrase step replaced by the check: the key file is read from the disk NOW (as the unlock reads it), its key id and the project's (`project.json`) must both be the carried key id, and the carried key must OPEN (AES-GCM tag) the first sealed line of the project's change log on disk (every encrypted project has one from its creation). Anything else throws and the project stays locked. It never zeroes or keeps the caller's buffer; the ring stores its own copy.
3. **The hand-over** (`reopenAfterGone`): when the reopen begins (the timer cancelled), each kept key still visible in the old ring (`ring.get`: a key being locked is hidden and NOT carried) is copied into the reopen's own map `carried: Map<projectId, {keyId, key: Buffer}>`. Then the quiet close (`ring.clear()` zeroes the old ring), the open, the adoption, then for each carried key `unlockProjectWithKey` on the NEW session and the same post-unlock work as the route (factored into one method the route calls). A key that does not fit: that project stays locked, nothing thrown or shown.

**Every copy of a key and where it is zeroed.**

| Copy | Exists | Zeroed by |
|---|---|---|
| Old session's ring buffer (kept while gone) | from the unlock to the time's end / a lock / the reopen's quiet close / any close | `KeyRing.remove` (via `lockProject`: at the time's end, a lock while gone) or `KeyRing.clear` (the close, quiet or not) |
| The reopen's carried copy (`Buffer.from(ring.get(id))`) | from the reopen's start to the end of the hand-over | ONE `finally` in `reopenAfterGone`: every carried buffer `fill(0)` and the map cleared — after the hand-over, on a failed reopen, a superseded one (close, switch, another library, quit), a different library at the open |
| The new session's ring buffer | from the hand-over on | as any unlocked key (lock, close) |
| A key added to a ring whose session was closed meanwhile (a close racing the hand-over) | — | the reopen's hand-over checks `this.session` after each unlock and `clear()`s a ring that is no longer the session's |

No key is written, logged, or put into a frame, an answer or an error; the unlock by key's errors carry no key material.

**As built** (matches the plan above; two refinements): (a) the hand-over runs INSIDE `adopt`, after `openRepo` and before `this.session = s` (new option `adopt(…, { unlockCarried })`, state.ts:1065), so that no frame, state or answer of the new session exists before the keys are in (coordinator's ruling 26, widened); (b) each carried copy is zeroed as soon as its unlock has run (state.ts:2706), and all of them again in the reopen's `finally` (state.ts:2544).

| Copy of a key | Zeroed at |
|---|---|
| Old session's ring buffer, kept while gone | `lockEncryptedNow(…,"gone")` → `lockProject` → `KeyRing.remove` (time's end `keysTimeUp` state.ts:2598; a lock while gone `lockWhileGone` :2624), or `s.ring.clear()` in `closeLibrary` (the quiet close of the reopen, a close, a switch, another library, a quit) |
| Reopen's carried copy `Buffer.from(ring.get(keyId))` (state.ts:2504) | `unlockCarried`'s `finally` :2706 (after its unlock, fitting or not); a lock during the reopen `lockWhileGone` :2634; the reopen's `finally` :2544 (failed, superseded, other library, quit) |
| New ring's copy (`KeyRing.add` copies) | as any unlocked key; and `ring.clear()` in `adopt` when the adoption is no longer wanted after the hand-over (state.ts:1068) |
| Engine: none kept. `unlockProjectWithKey` never zeroes or keeps the caller's buffer; `openLine` makes no copy | — |

Engine addition (named, ruling 16): `unlockProjectWithKey(core, projectId, keyId, key, lockAsksAtRequest?)` and `Repo.unlockProjectWithKey` (`packages/library/src/repo/projects.ts:334`, `repo.ts:244`; runs the `unlockHooks` as `unlockProject` does), with `CarriedKeyDoesNotFitError` (:318) and the check `keyOpensProject` (:352). `unlockNow` was split into `addUnlockedKey` (:277) and `finishUnlock` (:296) with no change of behaviour: the derived key is still zeroed in its `finally` right after the add. Engine lock tests unchanged and passing (runs below).

## Per point

### 1. The log-fields guard (64c0641)
`state.ts` two log calls `{ err: this.describe(err) }` → `errorLogFields(err)` (the going's stop, the failed reopen). `log-fields.test.ts` failed first on the base (2 lines), passes.

### 2. The reviews' findings (4399777)
- **T6 I2** (`routes/libraries.ts:128`, `state.ts:2670 libraryBeingReopened`): during the quiet close `GET /libraries` answers `current: { libraryId, name, mode: "read-only", readOnlyReason: "offline" }` from the reopen's snapshot. Test `library-back` "I2: … Minor 5 …" — failed first (`expected undefined to deeply equal {…}`).
- **T6 Minor 1 — not built** (see NEEDS A RULING 1).
- **T6 Minor 2** (`state.ts` `onFolderBack`, `FOLDER_BACK_READ_MS` :318): the read of `library.json` is raced against a 10 s bound (`readTimer` seam); a timeout is no verdict (`reading` cleared), a later "there" reads again, a late answer is dropped. New test seams `StateOptions.folderGone` / `ServiceOptions.folderGone` (`FolderGoneSeams`, honoured only when NODE_ENV is exactly "test"). Test "Minor 2: …" failed first (the read never reached the seam).
- **T6 Minor 3**: new test "Minor 3: the quiet close publishes no library.state, to its end": holds the reopen's open AFTER the quiet close and asserts no state at all since the going. Passed first (behaviour right); with the mutation "the quiet close publishes" it FAILS (`expected [ { open: true, … } ] to deeply equal []`). (A first version that held the engine's close could not see the mutation; replaced.)
- **T6 Minor 4**: new test "two 'there' answers during a held reopen begin ONE reopen" + a comment at the guard (`reopenAfterGone`): the session's synchronous change is the guard. Passed first; with the `this.goneReopen ||` guard removed it still passes (the reviewer's M4: the guard is redundant) — said in the comment.
- **T6 Minor 5**: in the I2 test, the switch's `settled === false` is asserted after its own close has begun (a spy) and after a later request was served.
- **Older copy of the same library**: new test, reopened read-write and `integrityWarnings` has `truncated`. Passed first (existing behaviour, now pinned).
- **T5's second look (the move's "not moved" path on a gone session)**: `routes/libraries.ts:409` + `state.ts:2683 keepForReopenIfGone`: `activate` (which already does nothing on a gone session), then the paused batches are put in `pendingResume` for the root instead of `resumeBatches`/`restartStoppedWork` (the reopen's `activate` resumes them and restarts the stopped work). Test `library-gone` "R796 (T5's second look) …" failed first (`resumeBatches` called once).
- Still open from T5's report (not mine to build, not in the brief): its NEEDS A RULING 1 (a batch between items when the folder goes ends `failed` in memory, not kept in `pendingResume`; engine `isClosingCut`), and the optional "an overtaken unlock answers S6 rather than 423".

### 3. Keys kept, not wiped at once (cb02e25)
`folderGone` (state.ts:2374): the encrypted projects unlocked at that moment are kept (`entry.kept`, `projectsKept` in the one frame); every other encrypted project is locked as T5 did (an unlock in flight overtaken). ONE interval (`startKeysTimer` :2565) on the `keysClock` seam (tests: the probe's manual `FolderWatchClock`; production: an unref'd 5 s timer) compares the service's wall clock `opts.now()` with going + minutes: a machine that slept locks on its first tick after waking. `keysTimeUp` (:2598): `lockEncryptedNow(…,"gone")` for each kept key, `projectsKept` → `projectsLocked` in one frame. `lockWhileGone` (:2624, called first by the lock route `routes/projects.ts:183`): while gone, a lock of an ENCRYPTED project of the open library is answered as a lock (`{unlocked:false}`), wiping a kept key at once (R379 holds: under a running write it is hidden at once and wiped when the write ends); the last kept key's lock takes `projectsKept` away in one frame and ends the timer; a lock of an already locked project answers as today (the coordinator's note: it does, 200 `{unlocked:false}`, test below); a plain project's lock and every unlock stay S6. The constant overridden by `folderGone.keysKeptMinutes` (test only): 0 = R759 ruling 4 exactly; Infinity = no timer, no lock. The timer is stopped at every close (`closeLibrary`) and at the probe's stop.

Tests (`library-gone.test.ts`), each failed first except where said:
- "the time runs out with the folder still gone …" (one ms short nothing; then both keys zeroed, `lockEncryptedNow(…,"gone")` for each, ONE frame `{gone, projectsLocked}`, timer gone).
- "by wall time: a machine that slept through the time locks them on its first tick after waking".
- "a lock asked while it is gone for a kept key …" (zeroed at once, nothing written in the renamed folder by digest snapshot, `projectsKept` goes with the last one in one frame; a locked project's lock 200; plain project's lock and unlock S6).
- "a different library at the place: kept until the time, then wiped (ruling 18)".
- "R379: at the time's end, a key under a change that is stuck is wiped only once that change returns" (held at `sourceTest.before`; locked for everyone at once, buffer intact until release, then zeroed).
- "quit, and another library opened, while it is gone: the kept keys are wiped".
- "with GONE_KEYS_KEPT_MINUTES at Infinity …".
- Constant at 0, today's cases UNCHANGED (verbatim copies run under `keysKeptMinutes: 0`): describe "R796 (ruling 13): with GONE_KEYS_KEPT_MINUTES at 0 …" ("an unlocked encrypted project is locked when it goes …", "close while gone answers promptly …") and the nested describe in the download block ("a download run is cut …"). All pass.

### 4. Keys carried over the reopen (42aaeaf)
`reopenAfterGone`: the timer stopped, the kept keys copied, `onKeysCarried` seam told (tests keep the buffers), the quiet close, the open, `adopt(…, { unlockCarried })` → `unlockCarried` (state.ts:2696) unlocks each through `Repo.unlockProjectWithKey` before the session is set; after the adoption `afterUnlock` (state.ts:2717, the unlock route's own steps, now factored and called by the route too, `routes/projects.ts:174`) then `publishState`. A lock during the reopen for a carried key (`lockWhileGone`'s no-session branch) zeroes it and, if already handed over, locks it in the new repository.
Tests (`library-back.test.ts`, describe "the keys kept … carried over the reopen"):
- "the same library back in time …" — at the FIRST frame of the new session (adopt's `source.wait {libraryFolder:null}`), `isUnlocked` is true and the first requests then answered say `unlocked: true` and read the encrypted source (200, its title); the adoption's first `library.state` too; new ring buffer ≠ old; old ring buffer and carried copy zeroed; `startLookUpAgain([id])`, `transcriptionList.kick`, `resumeFind` called for it. Failed first; and with the hand-over moved after the adoption (mutation) it fails (`expected false to be true`).
- "back after the time: locked, nothing carried" — passed first (a guard: the keys are already wiped at the time's end).
- "a key that no longer fits …" (b's key file replaced while away by a's): b locked, a unlocked, nothing thrown or logged.
- "a reopen that began in time and ended after it: handed over".
- "a lock asked during the reopen for a carried key: wiped, answered as a lock, not handed over".
- `it.each` "the reopen fails / close / another library created / another library opened / quit while its open is held: no key left anywhere" (carried buffers and the old ring buffer zeroed; nothing adopted; another library's ring empty).
- Engine `packages/library/src/repo/unlock-with-key.test.ts` (6, failed first: not a function): fits (audited `key.unlock`, own copy, caller's buffer untouched); after a reopen of the repository; key file naming another key; right id other bytes (the tag); all-zero key; a lock overtakes it (R435 a).
Not tested by a test of its own: a close landing between the hand-over and `this.session = s` (handled: `adopt` clears the ring when no longer wanted).

### 5. FR-798 (dca3a48)
`state.oneOpenAtATime` (state.ts:1246): `POST /libraries/open`, `POST /libraries` (create) and `/libraries/reconnect` run one at a time; the second WAITS for the first (no new sentence needed), then its own `closeLibrary` closes the first in full. Test "FR-798 … one open at a time …": both opens held at the engine's open and let go together; failed first (`.lock` of the first library still there: `promise resolved "Stats{…}" instead of rejecting`); passes (session B, no lock file in A, one probe, A's ring empty).

## Existing tests changed (named)
- `library-gone.test.ts` "an unlocked encrypted project is locked when it goes: projectsLocked true; its key is no longer in the ring; …" → renamed "R796 (ruling 13): an unlocked encrypted project STAYS unlocked when it goes: projectsKept true; …". Old: one frame `{lockWaiting:false, gone:true, projectsLocked:true}`, `isUnlocked` false, key not in the ring, media revoked `[sealed]`. New: one frame `{…, projectsKept:true}`, unlocked, the same buffer unchanged in the ring, no lock asked for it; a second, locked encrypted project is locked again (lock count +1), media revoked `[that one]`.
- same file, "close while gone answers promptly …": old first frame `{…, projectsLocked:true}`; new `{…, projectsKept:true}`, plus: the kept key's buffer is zeroed after the close.
- same file, "a download run is cut …": old frames `{…, projectsLocked:true, downloadsStopped:true}`; new `{…, projectsKept:true, downloadsStopped:true}`.
- The three OLD versions run verbatim with the constant at 0 (above).
- Harness only (no case changed): `start()` in both files passes `now` (a wall clock the test moves) and `folderGone.keysClock` = the probe's manual clock (and in library-back `onKeysCarried`); library-gone's `afterEach` clears `sourceTest.before`.
- No case of `library-back.test.ts` changed.

## Researcher-visible sentences
None new or changed. S6 and the existing lock answer are reused.

## NEEDS A RULING
1. **T6 Minor 1 (a probe of the root during a reopen whose open hangs): not built.** Keeping a probe is small (the old handle's probe could simply be stopped after the adoption instead of at the quiet close), but it changes nothing anyone sees: while gone, `libraryFolderView` says `gone` and the notice's order puts S over L1, and `lockWaiting` adds nothing; the "not answering" notice could only show if `gone` were dropped from the view while the reopen's open is silent — a decision about the screens' words and order. Options: (a) accept and list (today: requests S6, S1 stays, "Close library" still works, test P4 of the review); (b) keep the old probe until the adoption AND let the view say L1 (not S) while the reopen's open is silent. Recommend (a).
2. **FR-798: waiting, not superseding.** The second open waits for the first (no answer needs a new sentence). Cost: a first open stuck on a drive that never answers holds later opens too (a close is not held). Superseding would end the first's request with an answer that has no sentence today. Recommend accepting waiting; a superseded answer only with a sentence the owner rules.
3. **"Writes nothing" for a lock while gone** (ruling 14): the lock's own purge (`lockProject` → `index.purgeProject`) deletes the project's rows in the open index file, as every lock does (R386: nothing decrypted stays behind a lock) and as T5's lock at the going did. With a folder renamed (not pulled), that SQLite handle still points at the file in its new place. The test's digest snapshot of the renamed folder did not change (the rows may be in the WAL/cached pages), so I cannot claim it never writes. Options: (a) accept: the purge is the lock's guarantee; (b) skip the index purge while gone and purge at the reopen (the reopened index is opened fresh; a kept project reopened locked is indexed as locked). Recommend (a), or a ruling.

## Not expected / notes
- `projectParam` calls `requireSession`, so the lock route reads the id with `paramsOf` for `lockWhileGone`, which checks the project itself.
- During the reopen window (no session), a lock of a project that was NOT carried still answers S6 (the reopen has no repository to ask whether it is encrypted); the window is from the quiet close to the adoption.
- The carried keys are said `projectsKept` during the reopen (the reopen's copy of the going), then `{libraryFolder:null}` at the adoption.

## Runs (each file alone, `nice -n 10`)
Head **dca3a48** (5 commits on a9ebdbf: 64c0641, 4399777, cb02e25, 42aaeaf, dca3a48). Not pushed. `git status --short` empty. Scratch copies are under my own session scratchpad only.

Service (`@ao/library-service`): library-gone 29/29; library-back 25/25; library-folder 15; log-fields 13; close-during-attach 14; open-library 26; move-finish 49; lock-during-change 3; lock-during-lookups 8; lock-during-zotero 15; lock-clears-import-memory 15; source-wait 16; source-stops 18; recovery-code 10; library-place-routes 10; main 15; startup-token 29; downloads-routes 47; capture-queues 33; transcription-jobs 40; zotero-sync-routes 43; server 169 passed | 1 skipped. Typecheck clean.
Engine (`@ao/library`): unlock-with-key 6/6; key-lock-race 11; lock-mid-read 44; key-read-race 32; lock-pending 3; lock-guards 7; recovery-code 31. Typecheck clean.
Not re-run: the other ~35 service files that close a library (T5's list); the close path changed only by the keys timer's stop and a hand-over that acts only during a reopen.
