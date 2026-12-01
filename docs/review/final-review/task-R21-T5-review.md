# R21 T5 review: the service notices the folder gone (FR-795)

Worktree `.claude/worktrees/kg-1-look`, branch `r21-t5-gone-service`, range 2b41bed..9ed42e1. Reviewer did not build it.

## Verdict: READY WITH FIXES (one Important, one line)

## Important

**I1. An unlock already running when the folder goes puts the key back in the ring, and the library stays gone with an unlocked encrypted project.** `state.ts` `folderGone`, the line `const unlocked = projects.filter((p) => p.encryption.enabled && s.repo.isUnlocked(p.id))`.
- What happens: `folderGone` locks only the projects that are unlocked at that moment. A `POST /projects/:id/unlock` that passed `requireSession` before the verdict and is still deriving the key is not overtaken, because no lock was asked (`lockProject` is what overtakes an unlock in flight, R435 a, `projects.ts:555-565`). The unlock then adds the key. While offline it writes no audit. The route goes on to `resumeProject`, `transcriptionList.kick`, `resumeFind`, `startWork("backup")`, `startLookUpAgain` and `publishState` on the kept, offline session. The frame has already gone without `projectsLocked`.
- This breaks ruling 4: a key waits in memory for as long as the disk is away.
- How I know: a probe in `library-gone.test.ts` locked a sealed project, started the unlock without awaiting it, then gave two gone answers. Result: unlock 200 `{"unlocked":true}`, `isUnlocked` true, `ring.has(keyId)` true, frames `[{lockWaiting:false, gone:true}]`.
- How likely: it needs an unlock that read its key file before the folder went and was still running 5 to 10 s later (a slow key derivation). Rare, but the guarantee does not hold.
- Smallest fix:
  - Call `lockEncryptedNow(s, id, "gone")` for EVERY encrypted project, not only the unlocked ones. A lock asked on a locked project overtakes any unlock in flight (R435 a).
  - Keep `projectsLocked` computed from the unlocked ones.
- Fix verified, then reverted: with that change the probe gives 423 `PROJECT_LOCKED`, the key is not in the ring and the project is locked. The 14 tests still pass.
- Optional: make the overtaken unlock answer with S6 rather than "This project is locked."

## Minor

1. **Close after the folder went runs the whole stop twice** (`state.ts:1591-1593`).
   - A close during a gone stop first waits for it: up to 60 s suspend, 30 s `closeGraceMs` and 5 s.
   - It then runs `stopSessionWork(s, "close")` again. Work that is still stuck is waited on a second time (another 30 s grace and 5 s).
   - With a gone folder every write fails fast, so in practice the close is prompt (test 9). It is only "prompt" once the gone stop's waits have ended.
   - Fix if wanted: when `goneStop` existed, pass a flag so that the second pass does not wait on the grace again.
2. **The folder goes during a library move.** Neither `onFolderAnswer` nor `folderGone` checks `this.moving`.
   - The move's "not moved" path (`routes/libraries.ts:394-397`) then calls `activate(s)`, `resumeBatches` and `restartStoppedWork` on the offline session.
   - `activate` (`state.ts:1210-1270`) starts again: the backup scheduler, the look-up-again timer, the Zotero scheduler, Find, the worker attach and `setDiskCache(true)`.
   - Writes are still refused by the offline handle, and the close stops it all. But timers run while gone, and the screens see the library as being moved and gone at the same time.
   - Fix: in that path, skip `activate` when `s.lib.readOnlyReason === "offline"`, or let a move finish its own failure first.
   - Found by reading; not run.
3. **`onFolderBack` reads `library.json` with no limit.** A read that hangs (a share half back: FR-786's case) leaves `entry.reading` true for ever. Every later "there" answer is then ignored, so T6's reopen would never start. Fix: bound the read with `withTimeout`. `reading` is already cleared in `finally`. By reading.
4. **Test 3 ("nothing is written into the folder renamed away") does not put the "nothing written" check under pressure.**
   - With `markOffline` removed, the test fails at the 503 assertion, not at the snapshot.
   - No step of the test would write even if the refusal were missing: the note's source does not exist, and the heartbeat's 30 s never comes within the test.
   - The property holds by reading: `requireSession` refuses every session route; the engine's step 0 refuses every governed change while offline (`repo/state.ts:396`), before the marker's `mkdir <root>/.tmp`; and the background work is stopped.
   - A stronger test would write through a path that reaches the engine, such as a governance repair, with the route refusal bypassed.

## The close, side by side (`git show 2b41bed:…state.ts` :1560-1645 against head :1576-1678)

The same steps, in the same order, with the same waits and limits:
- the 60 s suspend and cancel;
- `closeGraceMs`;
- the 5 s abandon;
- `stopWatches`;
- the queue disposals;
- `workerClient.close`;
- `purgeSensitive`, then `setDiskCache(false)`;
- `lib.close` with `beforeRelease` closing the index;
- `stopLibraryFolderWatch`;
- `ring.clear`;
- `forgetLibraryScans`;
- `publishState`.

The `.catch` sites are the same, so a failure in the middle behaves as before. Differences:
1. `publishLibraryFolder()` right after `session = undefined`.
   - For a library that is not gone it sends nothing. A silent folder gives the same `lockWaiting` from the same speaker; any other folder gives `null` = `null`.
   - It sends `null` only when `gone` was said.
2. `await goneStop` happens only when a gone stop exists.
3. The Zotero reason `why === "close" && shuttingDown ? …` is identical for a close.
4. `stopSessionWork` is an `async` method, so there are a couple of extra microtasks. This is not observable in the 10 files run.
5. `paused` is destructured and returned; the close ignores it.

**The close is unchanged: yes**, apart from the two lines that act only after `gone`.

## Work that stops when the folder goes

| Work | Stopped by |
|---|---|
| Writes, heartbeat | `markOffline` (synchronous mode; `stopTimer` in `hb.stop()`) |
| Media tickets | `media.revokeAll()` in `folderGone` |
| Encrypted keys, Find of that project, lookups, captures, downloads, transcriptions | `lockEncryptedNow(…,"gone")` (except I1) |
| Download runs, all projects | `downloads.stopProject(p,"close")`, synchronous first steps. The journal is left "running", so after a reopen or a restart the run is shown **interrupted** with "Resume downloads" (`downloads.ts:7`, R669). The reopen itself was not run. |
| Captures of encrypted projects | `endCaptures` |
| Transcription list loops; live transcription | `transcriptionList.stopAll`; `ctl.interrupt` |
| Keep awake | `keepAwake.stop` |
| Find; lookup client | `beginClosing` (`closing.abort`, `endFind`, `http.stop`) |
| Backup schedule; look-up-again timer | `stopBackupScheduler`; `stopLookUpAgainTimer` |
| Index rebuild | `stopIndexRebuild` |
| Zotero scheduler and sync | `zoteroSync.stopScheduler`, `stop("library-closed")` |
| Bulk Import running | `suspendBatches`. A batch on a lookup ends paused and is kept in `pendingResume`. |
| Bulk Import between items | Ruling confirmed by reading: `run.ts:1136-1137` runs `checkpoint("paused")` unguarded, which offline refuses with `ReadOnlyLibraryError`. That is not `isClosingCut` (`run.ts:739`), so the run ends "failed" in memory. It is not counted by `suspendBatches` (`state.ts:1438`). On disk it stays "running", so it reads as interrupted and can be resumed by hand. |
| Watched folders | `stopWatches` (a watch restart checks `s.closing`) |
| Proxy and OCR queues; worker client | dispose; `workerClient.close` |

Nothing restarts it afterwards, except the unlock of I1 and the move path of Minor 2 (`retryWaitingWork` and `attachWorker` are guarded by the read-write mode).

## Other checks

- **Two in a row.** "there" and "no-verdict" reset the count. Gone answers with different codes count together, as ruling 3 says. The handling is synchronous inside the answer, so the folder cannot come back between the second answer and the handling.
- **One run of `folderGone`.** `entry.gone` is set before anything else, so a second pair of answers does nothing.
- **Which library.** The answer wrapper acts only when `this.session.lib === lib`, so nothing happens during a close, a switch or an adopt.
- **Another library after a gone one.** It gets its own watch: probe B showed read-write, `GET /projects` 200, one `{libraryFolder:null}` frame, and no gone frame from the old library.
- **Routes while gone.** `requireSession` and `requireWritable` give 503 S6 everywhere, the lock and unlock routes included.
- **Routes that still answer while gone:**
  - `/events` (it reads the warnings, which fail fast and are caught);
  - `GET /libraries` and the state;
  - open, close and the move status;
  - `GET /styles` (bundled styles only);
  - the settings, tools and pairing routes.
  
  Each of these is right. The stop routes answer S6, which is right because the work was already stopped.
- **Frames.** One frame, with every key, set before the publish. The comparison is `isDeepStrictEqual`. A closed state reads `gone` only from the session's entry. Test 12 checks for paths and names.

## Mutations (each restored; `git status --short` empty at the end)

| Mutation | Result |
|---|---|
| `goneRun >= 1` | tests 1 and 2 fail |
| no lock loop | test 4 fails |
| old offline message in `requireSession` | test 3 fails |
| a publish right after `entry.gone = gone` (before the keys) | tests 4, 9 and 14 fail |
| `markOffline` removed | tests 1, 2, 3, 7 and 8 fail (test 3 at the 503, see Minor 4) |

## Runs (each alone, `nice -n 10`)

- `library-gone.test.ts` three times: 14/14 each time.
- `close-during-attach` 14, `source-stops` 18, `source-wait` 16, `library-folder` 15, `open-library` 26, `lock-clears-import-memory` 15, `capture-queues` 33, `transcription-jobs` 40, `zotero-sync-routes` 43, `move-finish` 48: all passed.
- `server.test.ts`: 166 passed, 1 skipped.
- `typecheck`: clean.

## Tests

- No real timer drives a product wait. `until` polls every 20 ms against a deadline, and `within` sets deadlines.
- Holds are released in `onTestFinished` and `letGoBeforeClose`.
- No existing test was changed.

## Not checked

- A real disk pulled out, or a share unmounted (the `stat` and `readFile` codes, or a hang).
- A real Mac: waking from sleep, `/Volumes/<name> 1`, the privacy settings' EPERM.
- The download run's "Resume downloads" after a reopen (that is T6).
- The move race of Minor 2 (by reading only).
