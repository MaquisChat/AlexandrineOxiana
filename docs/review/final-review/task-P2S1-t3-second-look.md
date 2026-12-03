# Task P2S1-t3, the fix round 611e849..58a4f8b: second look

Worktree `.claude/worktrees/p2-t3`, branch `p2s1-t3-run`, head 58a4f8b. I change no product code and commit nothing.

Status: DONE. My probe files were removed by their exact names, every mutation was restored, and `git status --short` is empty.

## Verdict: READY WITH FIXES (minor fixes only; none blocks)
The fix round does what the eight rulings ask. `onEnd` is told exactly once on every path I could build: ended, cut, stopped, paused, halted and continued, halted twice, dropped, NotContinued, and a move refused after the halt. A Stop during the listing ends the run `stopped`, the cut wins a tie, and nothing is stored. Refusals after the door are recorded `refused` with the engine's reason. All five of the first review's surviving mutations are now killed, and 19 of my 22 mutations are killed. The three survivors are equivalent or near-equivalent.

Count: 0 Critical, 0 Important, 5 Minor (m1 NEEDS A RULING).

## Minor
**m1. After a move, the outcome's counts are the continuation's alone. NEEDS A RULING.**
- Where: profile-checks.ts:163 (`outcomeOfEnd` reads `end.report`); the report comes from the continuation's own segment (downloads.ts:384, afterMove's `launch`).
- Probe SP7: the run ended `finished` with 3 of 3 videos new and stored, but `lastOutcome` reads `completed, created: 1`.
- What a researcher meets: after a library move during a check, the schedule's last result undercounts ("1 new" where 3 were saved). Task 4 shows this number.
- Ruling 3 said "told ... with that end", so the fixer followed it.
- Options: (a) accept and list it (moves during a check are rare); (b) have the holder count from the run's journal (done items) for a moved run; (c) carry the halted segment's report into the continuation and add the counts. I recommend (a) for stage 1, or (b) if Task 4 is meant to show the count prominently.

**m2. The service test "a continuation that does not go on (the run stopped by the person meanwhile)" does not test the `!goesOn` branch it names.**
- Where: profile-checks-service.test.ts:591; the branch is downloads.ts:459-466.
- The Stop is asked while the halted run is no longer held, so `request` writes it through `stopNotRunning`, and `old.asked` stays undefined. The continuation then goes on, reads `stopped`, and is told through the NotContinued path.
- Evidence: mutation O5 (the `!goesOn` path does not tell) survives that test and is killed only by the "locked after the move" test.
- Nothing is wrong in the product. The `old.asked` branch of `!goesOn` (a Stop asked while the halted run is still held) has no test of its own.

**m3. The ruled case (the fixer's NEEDS A RULING 1): the guard waits silently.**
- Probe SP8: a move whose new copy could not be opened (LIBRARY_OFFLINE), then library LibB opened. LibB's due check does not start (`going` 1), and `holdOf` answers undefined, so nothing tells the person why.
- Opening the moved library later frees the guard: the continuation then downloads by itself, days later on the wall clock, and is recorded. So a restart is not the only release.
- A second ordinary route leads to the same state: a move that fails after the old copy was closed (MOVE_NOT_FINISHED, routes/libraries.ts:395) also tells the person to open the library at its new place. R796's `keepForReopenIfGone` keeps continuations the same way.
- I agree with the coordinator's ruling 1 (accept and list it). The release the ruling suggests (drop the check when the scheduler starts for another library) is NOT fully safe: if the moved library is opened later, its continuation goes on with the guard already freed, and a second unattended start in that library can run beside it. Listing it is the better choice.

**m4. "At once" has two limits the tests do not cover (by reading; not probed).**
- (1) A listing waiting for its platform's lane (profile-capture.ts:533, `core.inLane`) is not started until the lane frees, so a Stop waits up to one listing or video of another capture of the same platform.
- (2) The cancel reaches the real worker as a POST cancel, and the client keeps polling until the worker reports `cancelled` (worker-client.ts:618). Whether the real media worker kills a yt-dlp that is blocked on an operating-system permission prompt is still unproven, as in the first review.

**m5. Memory: a halted run's continuation keeps the holder's `onEnd` closure.**
- That closure holds the schedule with its address, plus the old `Held` with its address key. It is kept in `stoppedWork` until a library at that root is opened.
- `forgetProject` cannot reach it.
- It matters only in the SP8 route (the moved library never reopened), where no lock of that project is possible in the open library. The manual capture's `Held.key` was already kept this way before the round.

## The coordinator's rulings
1. Agree (see m3). The case is reachable by two routes, both following a failed open or a failed finish of a move. The suggested release would trade it for a possible second unattended run, so accepting it is right.
2. Agree. Probe SP1: a Pause during a listing still takes effect when the listing returns (the run pauses before its first video, outcome `paused`), and Resume downloads finishes the run 3 of 3. No state is left that no button gets out of.

## What I proved, per press point
1. **Exactly once.** Tellings were counted with the runner's `onEnd` wrapped:
   - one each for SP1 to SP8 and in the fixer's move tests, never twice;
   - O7 (told twice) is killed;
   - no false `failed`: a dropped or NotContinued run is told as its journal reads, or cut;
   - the guard is held through a continuation (SP4, and the fixer's `mostAtOnce` 1) and freed after it.

   The slow-down-wait cut in a continuation I checked only by reading: `h.cancelled` leads to CaptureCancelledError, which `haltedForMove` treats as not halted, so it is told cut.
2. **Where the moved outcome goes.**
   - Into the moved library: SP4 (Moved2), SP7. The old copy's `schedules.json` is byte-identical.
   - A move refused after the halt records in the same library (SP5).
   - Another library's project with the same id is never written: `lib.id` must match, else the original session is used, and `record` refuses a closed session (O19 and O19b killed).
   - The `lib.id` assumption holds for the real move route.
3. **Stop in the listing.**
   - Stop alone, Stop before the listing (O11), Stop after a Pause (O8, service), and Stop as the listing returns (UP1: stopped, one audit line, nothing stored) all work.
   - Stop plus a cut: the cut wins (SP3 in the service, O10 in the library).
   - Stop then Resume downloads lists afresh, nothing doubled (SP2).
   - Listeners are removed on every path (UP3: 0 left).
   - Existing test bodies are unedited. The `control()` helper gained `stopSignal`, aborted only by `ask("stop")`. No old test asks Stop during a listing, so it changes nothing an old test proves. The requestedSignal fallback has its own new test.
4. **Pause.** See ruling 2.
5. **Refusals after the door.**
   - The run's start refused and rules changed during the run: the fixer's service tests, with O13, O14, O15 and O21 killed.
   - A store refused for a legal basis (`LEGAL_BASIS_REQUIRED`) and for another rule: checked by reading (`putBack`, `storeCheck`) and by the unit cases.
   - The stored reason is `report.reason`, else `PolicyDeniedError.reason`: a rule sentence, never the address.
   - A non-refusal cannot become `refused`: cut is tested first, then finished, paused and stopped. `reason` is set only for a thrown `PolicyDeniedError` with no report.
6. **Optional additions.** `RunEnd.reason` and `RunControl.stopSignal` are optional. The Zotero scheduler, transcription files and resume-after-restart are not in the diff. Their tests pass, and typecheck is clean.
7. **Mutations.** See the tables above: 5 of 5 old survivors killed; 19 of 22 own killed.
8. **Logs.** The round adds no log line: `tell` swallows silently, and the head comment's notes are unchanged. For memory, see m5.

## Runs (each a single foreground file at nice -n 10)
- capture-routes 11; downloads-routes 47; zotero-sync-scheduler 43; due-core 22.
- Move files: capture-queues 33, device-notices 17, fieldwork-governance 30, find-routes 47, library-audit 11, library-gone 35, lock-clears-import-memory 15, move-finish 49, open-library 26, transcription-jobs 40, transcription-list-routes 24, zotero-sync-routes 43.
- server: 167 passed, 1 skipped, 2 failed (the two known citation tests).
- `pnpm -r typecheck`: all packages Done.
- One process slip: a chained command of three mutations ran past the 600 s tool limit and was moved to the background. I stopped it, restored downloads.ts with `git checkout --` (status empty), and re-ran mutation O4 alone in the foreground.

## What I could not check
- Whether the real media worker ends a listing blocked on a permission prompt when asked (m4).
- A Stop while the listing waits for the platform's lane.
- A cut during a continuation's slow-down sleep, beyond reading.
- V8 closure contents.
- `lock-during-zotero.test.ts`, which was not in this brief's run list.

## Runs at the start (single foreground files, nice -n 10)
- @ao/library download-run.test.ts: 44/44. profile-capture.test.ts: 69/69.
- profile-checks.test.ts: 36/36 three times. profile-checks-service.test.ts: 15/15 three times (about 66 s each).

## Service probes (file `apps/library-service/src/zz-second-look-probe.test.ts`, the service test's harness; run once, then removed)
- SP1 Pause during a held listing, listing then let go: the run pauses before its first video (paused, total 3, done 0), onEnd told once `paused`, outcome `paused`, guard freed; Resume downloads finishes 3/3, 4 sources (3 videos + the profile). Press point 4 holds.
- SP2 Stop during a hanging listing, then Resume downloads: lists afresh, finished 3/3, 4 sources, nothing doubled; outcome `stopped`, one end.
- SP3 Stop and a lock cut in the same tick during the listing (encrypted project): one end, `cut: true`, guard freed, schedules file identical after unlock, run reads interrupted. The cut wins.
- SP4 A continuation halted AGAIN by a second move (Lib -> Moved -> Moved2): no end between the moves (going 1), one end `finished` after the second, outcome `completed` recorded in Moved2, guard freed.
- SP5 A move refused after the halt (the second drain fails, 409): the continuation goes on in the same session, one end, `completed` recorded, guard freed.
- SP6 NotContinued (the journal set `paused` after the drain, before the copy): one end `{state: paused, cut: false}` from `tellAsRead`, outcome `paused`, guard freed.
- SP7 The old copy's `schedules.json` is byte-identical after the moved run's end; the outcome is in the moved library.
- SP8 (the fixer's NEEDS A RULING 1) Move whose new copy cannot be opened (LIBRARY_OFFLINE), then another library LibB opened with a due check: after 4 passes LibB's check has not started, `going` 1, and `holdOf` for B answers undefined (nothing says why). Opening the moved library later runs the continuation (it downloads by itself then, days later on the wall clock), it is told, `completed` recorded, guard freed. So a restart is not the only release: opening the moved library also frees it.
- SP7 rerun: the moved run is `finished`, total 3, done 3, 3 new videos stored (4 sources with the profile), but the recorded outcome is `completed` with `created: 1`. The continuation's report covers only the videos after the halt (see finding m1).
- The probe file was removed by its exact name after the runs.

## Unit probes (file `packages/library/src/capture/zz-second-look-unit.test.ts`, download-run harness; run once, then removed)
- UP1 A Stop asked just as the listing returns whole: the run reads `stopped`, total 0, no source, no video asked, one `capture.profile` audit line `stopped`. No double end, and no video is marked failed.
- UP3 `getEventListeners` on stopSignal, requestedSignal and the cut signal after a completed run, a run stopped in its listing, and five runs on one control: 0 every time. The listener is removed on every path.

## Mutations (each applied alone, then restored with git checkout)
First review's survivors, applied again:
| # | Mutation | Result |
|---|---|---|
| 17 | `end.cut` dropped from the holder's no-record test | killed (profile-checks.test.ts, "a run told as cut records nothing...") |
| 18 | the door asks the acknowledgement before the rules | killed (service, "rules that refuse AND an acknowledgement missing") |
| 19 | the door's second `requireUnlocked` removed | killed (service, "a lock landing between the door's two lock checks") |
| 21 | Check now's `noteAttempt` removed | killed (unit, "Check now counts as an attempt...") |
| 24 | the guard at the head of `runDue` removed | killed (unit, "a project locked after the pass looked at it...") |

My own mutations on the fix round's lines:
| # | Mutation | Result |
|---|---|---|
| O1 | `haltedForMove` without `h.halted` | survived (service, downloads-routes). Near-equivalent: only an uncut, unhalted CaptureCancelledError differs, which comes from a video job the worker cancelled by itself (profile-capture.ts:973). Such a run would be continued as after a refused move instead of ending. Not a case a researcher meets in practice. |
| O2 | `haltedForMove` without `!h.cancelled` | survived (service). Near-equivalent: a cut run fails `goesOn` (locked, or another session) and `tellAsRead` then tells it cut, or as read. |
| O3 | the continuation's `launch` not given `onEnd` | killed (service, 3 move tests; two by a 120 s hang) |
| O4 | the `work.stopping` continuation not given `onEnd` | killed (service, all 4 move tests) |
| O5 | a dropped continuation (`!goesOn`) not told | killed (service, only the "locked after the move" test) |
| O6 | NotContinued not told (`tellAsRead` removed) | killed (service, "the run stopped by the person meanwhile") |
| O7 | NotContinued also told from `finally` (told twice) | killed (service, same test) |
| O8 | `stopAsked` aborted by a Pause as well | killed (service, the Stop-after-Pause listing test, by a hang) |
| O9 | the listing given only the cut signal (`listSignal` not used) | killed (download-run, 4 tests) |
| O10 | `!isCancelled()` dropped (a Stop beats a cut) | killed (download-run, "a cut and a Stop ... the cut wins") |
| O11 | the initial check of a Stop already asked removed | killed (download-run, "a Stop asked ... before its listing began") |
| O12 | `onStop` aborts the listing on a Pause too | killed (download-run, 12+ tests) |
| O13 | `POLICY_CHANGED` out of REFUSED_CODES | killed (unit) |
| O14 | `POLICY_DENIED` out of REFUSED_CODES | killed (unit) |
| O15 | `codeOf` without `PolicyDeniedError` | killed (service, Probe B test) |
| O16 | the reason's order: `end.reason` before the report's | survived. Equivalent: `launch` sets `reason` only when no report came. |
| O16b | `end.reason` dropped from the chain | killed (unit) |
| O17 | `nextDueAt` answers without the project | killed (unit) |
| O18 | `tellAsRead` tells an unreadable journal `cut: false` | killed (service, locked-after-move test) |
| O19 | the outcome always recorded in the start's session | killed (unit) |
| O19b | the outcome recorded in whatever session is open (no `lib.id` check) | killed (unit) |
| O20 | `interrupted` records nothing: line removed | killed (unit) |
| O21 | `st === "failed"` required again for a refused code | killed (unit) |
