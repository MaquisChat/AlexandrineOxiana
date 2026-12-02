# R22 G review: the service keeps keys while the folder is gone, carries them over the reopen, mends the reviews, FR-798

Worktree `.claude/worktrees/kg-1`, branch `r22-g-gone-service`, range a9ebdbf..dca3a48 (64c0641, 4399777, cb02e25, 42aaeaf, dca3a48). Reviewer did not build it. Every probe was removed and every mutation restored; `git status --short` is empty.

## Verdict: READY WITH FIXES (one Important)

The keys, the time limit, the hand-over and the reviews' findings hold under every probe I ran. FR-798 as built brings back a hang that the base did not have.

## Important

**I1. FR-798: one open stuck on a drive that does not answer now blocks every later open, create and reconnect until the app restarts. Close does not free them.**
- Where: `apps/library-service/src/state.ts:1246-1250` (`oneOpenAtATime`), used by `routes/libraries.ts:144` (create), `:172` (open) and `:215` (reconnect).
- What happens: the queue waits for the first open with no bound and nothing can supersede it. `POST /libraries/close` is not in the queue, so it returns 200 but frees nothing. Any later open stays pending for as long as the first one hangs.
- How I know, with probe P1 (the first open of A held for ever at the `openLibrary` seam, then a close, then an open of B):
  - head: the close gives 200; the open of B is still pending after 5 s, and there is no session.
  - with `oneOpenAtATime` reduced to `fn()`, which is the base behaviour: the open of B gives 200 and B is the session.
  - P2: a create (`POST /libraries`) behind a stuck open is pending at head and gives 200 on the base.
- Where a person meets it: "Wait for the drive" (`LibraryNotFound.tsx:116`) loops `reconnect` with an AbortSignal. On a share that hangs, the person presses Stop and chooses another library from the chooser. The aborted reconnect still holds the queue on the service, so that open never answers.
- What still works:
  - P3: the start-up `reopenLast` is not in the queue. A person's open while it is stuck goes through (200, B open), as before.
  - The reopen after "gone" is not in the queue either. An open of another library while it is held goes through (the implementer's `it.each` "another library opened").
- Other rows, all as they should be:
  - P4: two opens of the same library give 200 and 200, one probe, and the lock file present.
  - P5: when the first open fails (404), the waiting one gives 200.
  - P6: a quit while one open waits behind a held first one: both answer 503 "The library service is shutting down.", and both lock files are gone.
- The report names this cost (NEEDS A RULING 2) but says only that "a close is not held". It does not say that a close does not free the next open, or that the base let that open through.
- Smallest fix: let the waiting open supersede the one in hand, the way `reopenLast` is superseded.
  - Give the running turn an `attempt = { superseded }`.
  - Run its `adopt` with `stillWanted: () => !attempt.superseded`, and close its late `lib` when it returns, as `reopenLast` does.
  - The next open (or `/libraries/close`) sets `superseded` and does not wait. Or it waits only a bound (say 10 s, as the read of `library.json`) and then supersedes.
  - The superseded request can answer with the existing shutting-down/UNAVAILABLE shape, or with a sentence the owner rules on.
  - Add a test: the first open held, a close, then a second open answers 200.

## Minor

1. **A wall clock set back keeps the keys longer** (`state.ts:2577`, deadline = `opts.now()` at the going).
   - Probe B2: after the going the clock was set back an hour, then 10 minutes and 1 ms passed: the key was still kept, and the frame still said `projectsKept`. It was wiped only after 70 minutes.
   - Ruling 13 asks for wall time so that sleep counts, which works (the implementer's test). A backward jump is not covered.
   - Fix: also keep a monotonic start (`performance.now()` or the clock's own `now`) and lock when EITHER elapsed time reaches the limit.
2. **During the reopen, a lock of the last carried key leaves `projectsKept` in the frame until the adoption** (`state.ts:2494` copies `gone` once; the no-session branch of `lockWhileGone`, `:2627-2638`, publishes nothing).
   - Probe B3: the lock answered 200 `{unlocked:false}`, but `libraryFolderView()` still said `projectsKept: true`.
   - So S3a ("stay unlocked for 10 minutes") is shown for a project that is already locked.
   - It ends at the adoption: after the reopen the project is locked, rightly.
   - Fix: in that branch, when `carried` and `unlocked` are both empty, delete `run.gone.projectsKept` and `publishLibraryFolder()`.
3. **The hand-over repeats work that `activate` already started for the same project** (`state.ts:2532`, `afterUnlock`).
   - The keys go in before `activate`. So `activate` already treats the project as unlocked: `startFind` for it, `runScheduledBackups()` (which includes the destruction retry), `startLookUpAgain()`, and with a worker running, `attachWorker` → `resumeWorkerJobs(s)` and `transcriptionList.kick`.
   - `afterUnlock` then starts each of these again for that project.
   - Worker jobs are claimed one at a time (`claimJobRecord`), and the look-up pass coalesces. Two `runScheduledBackups` for one project at once have no guard that I found.
   - By reading only, not run.
   - Fix: after the adoption, run only what `activate` does not already do (or skip `afterUnlock` for projects unlocked before `activate`). Add a test that counts backup passes.
4. **The FR-798 test is narrower than its name** (`library-back.test.ts:1057-1105`).
   - Its "keys" check (`:1104`) cannot fail: library A's sealed project is locked when A is reopened, so A's ring is empty whatever happens.
   - Create and reconnect are wrapped but untested.
   - The "second has not begun" check (`:1090`, after `turns(10)`) is the "has not happened yet" form. It is anchored after a served request, and my mutation M5 shows the test can fail.
   - Fix: unlock A's project before the second open and assert its buffer is zeroed; add one race of create against open.
5. **NEEDS A RULING 3 (a lock while gone purges the index): the observation, for the ruling.**
   - Probe B1: a kept project with a real source (a PDF attached), the folder renamed away, then a lock asked. No file under the renamed folder changed by digest; the key was zeroed and the answer was 200.
   - By reading, `purge()` in `lockAtOnce` (`packages/library/src/repo/projects.ts:651-665`) is synchronous and wrapped in try/catch. A purge that fails on a disk that is really gone therefore still wipes the key, with no unhandled rejection.
   - I could not make a purge fail on a really absent disk.
6. **A note, not caused here (T5's path):** a media worker that becomes ready after the going runs `attachWorker` on the gone session (`state.ts:2101`).
   - That makes a new `workerClient`, which returns early (read-only) before any job runs.
   - The later close's `stopSessionWork` returns at once (R789 Minor 1), so that client is never `close()`d.
   - By reading only.

## The earlier findings, checked

| Finding | Mended | Test fails without the mend |
|---|---|---|
| T6 I2 (`GET /libraries` during the quiet close) | yes. Probe B3 saw `current` = {id, name, read-only, offline} | M2b: `libraryBeingReopened` → undefined, so "I2 …" fails |
| T6 Minor 2 (10 s bound on the read) | yes | M2c: read not raced, so "Minor 2 …" fails ("the reopen to begin did not happen") |
| T6 Minor 3 (the quiet close is silent) | yes | M2d: the quiet close publishes, so "Minor 3 …" fails |
| T6 Minor 4 (the guard is redundant) | stated in a comment, as the review allowed | — (the guard can still be removed; that is said) |
| T6 Minor 5 | assertion anchored after a served request | not mutated |
| Older copy of the same library | pinned (a guard, passed first) | — |
| T5's move "not moved" path | yes | M2a: `keepForReopenIfGone` → false, so "R796 (T5's second look)" fails (`resumeBatches` called once) |
| T6 Minor 1 (not built) | the facts check | see below |

The facts behind T6 Minor 1 hold:
- During the reopen, `libraryFolderView` takes `gone` from `goneReopen.gone`, and S outranks L1.
- `lockWaiting` comes from the speakers' `repo.lockPending`. After the quiet close no repository has a lock pending, so a kept probe would add nothing a screen shows.

## The keys (where they touch the rest)

- **The going:**
  - one frame carries `projectsKept`, never together with `projectsLocked`;
  - the projects that were not unlocked are locked (R789 I1 test passes);
  - a lock of a project already locked answers 200;
  - a lock of a plain project answers S6, and so does a lock of a project that does not exist (probe B5: 503 S6);
  - an unlock answers S6.
- **Routes while gone (B6):**
  - `GET /libraries` answers 200, as before (its `lastKnownPaths` list is unchanged by this work);
  - integrity, source, downloads and governance answer 503 S6;
  - media tickets were revoked at the going.
- **The time's end:**
  - one ms short, nothing happens; at the time, the keys are wiped;
  - a machine that slept locks on its first tick;
  - at Infinity no timer runs;
  - after a close or a quit no timer is left (the test asserts `intervals.size === 0`);
  - R379 is proved by the test with the change held at its source;
  - the constant at 0: the three copies are the base's assertions, line for line (diffed against `a9ebdbf:library-gone.test.ts` :360, :549, :778).
- **The folder gone again right after a reopen (B4):** `projectsKept` again, a timer again; at the time the new key is wiped, with the frame `projectsLocked`.

## Mutations (each restored)

| Commit | Mutation | Result |
|---|---|---|
| 64c0641 | one `errorLogFields(err)` back to `{ err: this.describe(err) }` | `log-fields` fails (state.ts:2539) |
| 4399777 | M2a–M2d above | each named test fails |
| cb02e25 | `keysTimeUp` locks nothing | 4 tests fail (time runs out, slept, different library, R379) |
| 42aaeaf | the hand-over skips `unlockProjectWithKey` | 3 tests fail (back in time, a key that does not fit, began in time and ended after) |
| 42aaeaf (engine) | `keyOpensProject` failure ignored | `unlock-with-key`: "other bytes (the tag)" and "all-zero key" fail |
| dca3a48 | `oneOpenAtATime` runs `fn()` | the FR-798 test fails (A's lock file still there) |

## Runs (each file alone, `nice -n 10`, at dca3a48)

- **The files of this work:** library-back 25/25, library-gone 29/29, log-fields 13/13.
- **17 files that close, lock or unlock, which the report did not run:**

  | File | Passed |
  |---|---|
  | annotations-routes | 23 |
  | documents-route | 25 |
  | find-routes | 47 |
  | find-browser-routes | 44 |
  | held-file-document | 10 |
  | look-up-again | 40 |
  | media | 35 |
  | review-queue | 23 |
  | transcription-list-routes | 24 |
  | watched-folders-routes | 59 |
  | your-library-routes | 35 |
  | zotero-sync-scheduler | 43 |
  | library-audit | 11 |
  | project-recheck | 5 |
  | source-availability | 5 |
  | sources-list-pdf | 5 |
  | fieldwork-governance | 26 |

  All passed.

## Not checked

- A real disk pulled out or a share hung on a Mac:
  - a purge or a read that fails with EIO;
  - a real `openLibrary` that never returns (P1 holds it at the seam);
  - a Mac that sleeps through the time.
- Finding 3 (duplicate backup passes) was found by reading only.
- `key-lock-race`, `lock-mid-read` and the engine's other lock tests were not re-run by me. The report ran them; the engine change is additive apart from the `unlockNow` split, which I read.
- The screens' side (task U).

## Second look

Range: the fix round dca3a48..8955f3f (nine commits). Same worktree and branch. The other reviewer covers the keys; I looked at them only where they touch the rest. Both probe files were removed and every mutation restored; `git status --short` is empty at 8955f3f.

### Verdict: READY WITH FIXES (one Minor to decide; nothing Important)

My I1 is mended. Minors 2, 3, 4 and 6 are mended, and each of their tests fails when its line is removed. The one open point is the same library opened twice at once (Minor S1 below). It is narrow, and it can be either mended in a few lines or accepted and listed.

### 1. FR-798 rebuilt as "the later request supersedes"

Probe file `zz-probe-r22g2-open.test.ts` (removed after use). Each row was run twice: at 8955f3f, and with `openSuperseding` reduced to `fn` with no-op checks. That reduction is the base a9ebdbf's behaviour.

| Row | 8955f3f | base behaviour |
|---|---|---|
| A stuck, a close, then an open of B | close 200; B 200 at once; A, let go: 409 `OPEN_SUPERSEDED` with the fixed sentence; session B; A's `.lock` absent; 1 probe | B 200, then A, let go, 200 and A **becomes the session** (A's lock present) |
| A stuck, a close, then a create | create 200; A 409; the created library is the session; A's lock absent | A becomes the session |
| A stuck, a close, then a reconnect of B | reconnect 200; A 409; session B; A's lock absent | A becomes the session |
| The start-up reopen stuck, then an open of B | 200, session B, A's lock absent | the same |
| Three opens: A and B stuck, then D | D 200; A 409 and B 409 (B is superseded by D, A by B); session D; A's and B's locks absent; 1 probe | session B; locks of A **and** B present; 2 probes (the original FR-798 leak) |
| A close while an open is in hand, nothing later | close 200; A, let go: 200 and A **is the session** | the same |
| A quit with an open in hand | 503 "The library service is shutting down."; A's lock absent | the same |
| A superseded, then its engine open fails | 409 (not 404); no path in the log | 404 |
| The same library opened twice at once | 409, then 200; session A; **A's `.lock` absent; `holdsLock(lib)` false** | 200 and 200; lock present; `holdsLock` true |

- **Close against an open in hand:** "a close does not supersede, as at a9ebdbf" holds, row for row.
  - What a person gets: they asked for an open, then pressed Close while it was in hand. Once the stuck open returns, the library opens after their close and the screen gets `open: true`.
  - That was true at the base, and FR-798 does not ask to change it. Listed only.
- **Earlier open superseded after it became the session** (held at its look-up holds, as the fix round's own test does):
  - The later open's close waits for it.
  - The remembered "last open library" is B, the later one (probe R1). No stale record.
- **The 409 sentence** lives once: `packages/shared/src/api/errors.ts:60` (`OPEN_SUPERSEDED_TEXT`). Whether the chooser shows it is the screens' task.

### Minor

**S1. The same library opened twice at once leaves the open library without its lock file until the next heartbeat (≤ 30 s).**
- Where: `state.ts` `openSuperseding` → `check(lib)` / `adopt`'s `unwanted` → `lib.close()` → `releaseLock` (`packages/library/src/lock.ts:185`). It removes the file because the file is "ours" (same device and pid), and the winner relies on that same file.
- How I know: probe Q7: 409, then 200; `.lock` absent; `holdsLock(session.lib)` false.
- The same case is already in the suite. `move-finish.test.ts` "two openings at once finish it once" opens one folder twice; it now ends 200 + 409 and does not look at the lock.
- What can go wrong in those seconds:
  - (a) **Another device.** `acquireLock` there finds no lock and takes the library read-write. This device's next heartbeat then reads a lock that is not ours, calls `lose()`, and the library turns read-only (locked by the other device). So there can be up to 30 s of two writers. Today that is accepted only for cloud-sync delay (lock.ts:121-124).
  - (b) **This device's own checks.** `holdsLock` (`repo/attention.ts:248`) answers false, so an attention mark written in that window goes to the outbox instead of the library.
  - (c) `takeOldCopyLock` (`move.ts:1352`) would no longer see the library as open here, if a move whose old copy is this library were finished in that window.
- How likely: it needs two opens of the same library from this device at the same instant (two windows, or a script, or the move-finish case) and, for (a), another device opening it within 30 s. It is rare, and it is new with the rebuild: the base kept the lock.
- Smallest safe mend, either of these:
  - (i) When the superseded open's library has the same real root as the session or as the attempt in hand, close it without releasing the lock. This needs a `keepLock` close option in the engine, a few lines.
  - (ii) After the superseded handle is closed, if `this.session?.lib.root` is the same root, call `acquireLock(root, deps)` at once (it is ours: one write).
  - (i) covers both orders of arrival; (ii) misses a loser that closes after the winner's engine open and before its adoption. I recommend (i), with an assertion added to the move-finish test that `.lock` names this device after the race.
  - If not mended, list it under FR-798 with the 30 s window and case (a).

### 2. My earlier Minors

| Minor | Mended | Test fails when its line is removed |
|---|---|---|
| 2 (`projectsKept` after the last carried key is locked during the reopen) | yes | the block in `lockWhileGone` disabled → "R801 (general review Minor 2) …" fails (`expected [ {…} ] to deeply equal [ {…}, …(1) ]`) |
| 3 (the hand-over starts work twice) | yes: one backup pass, one look-up-again pass, one Find and one holds carry | the old `afterUnlock` loop put back → "the hand-over starts nothing twice" fails (`… length of 1 but got 2`) |
| 4 (the FR-798 test's key check could not fail) | yes: the loser's project is unlocked first | `s.ring.clear()` taken out of `closeLibrary` → "the earlier open already the session with a project UNLOCKED …" fails |
| 6 (a worker client nothing closes) | yes: `attachWorker` returns on a gone session | guard removed → "R801 (general review Minor 6) …" fails (`[ { closed: 0 } ]`) |

### 3. The keys' changes, where they touch the rest

- **A close for a library whose folder is not gone:** `lockKeptKeys` finds no `kept` set and does nothing (by reading).
- **A reopen held past the time (probe T1):**
  - frames during the reopen: `[kept, {gone, projectsLocked}]`; after the adoption `{libraryFolder: null}`;
  - no frame ever carries both keys;
  - the state's frame during the reopen says `projectsLocked`, and `GET /libraries` names the library read-only and offline;
  - the project comes back locked; the carried copies are zeroed; one probe and no keys timer are left.
- **Imports kept paused:** they resume through `activate`'s `pendingResume`, once. I checked this by reading and by the existing reopen tests, which pass.
- **Nothing starts twice:** see Minor 3 above.

### 4. Logs and identifying data

`log-fields` passes (13/13). In probe Q8 the log carried no path after a superseded open that failed. The 409 carries only the fixed sentence.

### 5. The existing tests the fix round changed

- **`move-finish` "two openings at once finish it once":** `[200, 200]` became sorted `[200, 409]` plus the code check. This follows ruling 31. `assertWholeAtNewPlace` and "read-write" are kept. It does not check the lock file (see S1).
- **`library-back` "the same library back in time":**
  - the per-project `startLookUpAgain([id])` and `resumeFind(s, id)` checks now also accept the adoption's all-project calls. That matches point 7.
  - The new "starts nothing twice" test then pins exactly one of each. Not weakened.
- **"a reopen that began in time and ended after it"** became the ruling-30 test. It holds stricter checks: zeroed while held, one ms short does nothing, and the project comes back locked.
- **The `it.each` "while its open is held":** the zeroing is now checked before the gate opens. That is stronger.
- **The FR-798 describe:** six tests replace the waiting one. There is no "has not happened yet" check left.

### Runs (each file alone, `nice -n 10`, foreground, at 8955f3f)

All passed:

| File | Passed |
|---|---|
| library-gone | 33 |
| library-back | 32 |
| log-fields | 13 |
| move-finish | 49 |
| open-library | 26 |
| close-during-attach | 14 |
| lock-during-change | 3 |
| annotations-routes | 23 |
| documents-route | 25 |
| find-routes | 47 |
| find-browser-routes | 44 |
| held-file-document | 10 |
| look-up-again | 40 |
| media | 35 |
| review-queue | 23 |
| transcription-list-routes | 24 |
| watched-folders-routes | 59 |
| your-library-routes | 35 |
| zotero-sync-scheduler | 43 |
| library-audit | 11 |
| project-recheck | 5 |
| source-availability | 5 |
| sources-list-pdf | 5 |
| fieldwork-governance | 26 |
| lock-clears-import-memory | 15 |
| source-stops | 18 |

### Not checked

- Another device actually taking the lock in S1's window: there was no second device. Case (a) comes from reading `acquireLock` and the heartbeat.
- The engine's lock tests and `unlock-with-key`: not re-run by me (the other reviewer covers the keys).
- The screens' handling of 409 `OPEN_SUPERSEDED`.
- A real Mac or a real drive.
