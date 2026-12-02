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
