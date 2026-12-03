# Task P2S1-t3 — fix round (Ruling R837): report

Worktree `.claude/worktrees/p2-t3`, branch `p2s1-t3-run`. Base 611e849, head **58a4f8b**. Nothing pushed. `git status --short` is empty.

Status: DONE_WITH_CONCERNS. All eight rulings are handled: seven built, and number 8 left unbuilt as ruled. The concerns are under NEEDS A RULING and in "What is uncertain".

## Commits
1. `4d1b197` — rulings 1 and 2 (I1, I2).
2. `9f01ee3` — ruling 5 (`nextDueAt`, `SIGN_IN_WAIT_MS`).
3. `53bd891` — rulings 6 and 7 (M4, M5, M1, M6).
4. `2fed9d3` — ruling 3 (I3, the move).
5. `58a4f8b` — ruling 4 (I4, Stop during the listing).

Each commit message ends with the two trailers.

## Ruling 1 (I1): a refusal by the rules after the door is recorded as refused
What changed:
- `apps/library-service/src/downloads.ts`:
  - `codeOf` (≈:117) maps a thrown `PolicyDeniedError` to `POLICY_DENIED`.
  - `launch`'s teller (≈:363) passes the refusal's `reason` when the run threw one and no report came.
- **`RunEnd` gains `reason?: string`** (downloads.ts ≈:105, its doc above it). This is the change to a name Task 4 is built against. The plan says Task 4 reads the recorded outcome, not `RunEnd`.
- `apps/library-service/src/profile-checks.ts` `outcomeOfEnd` (≈:170): `reason = report.reason ?? end.reason ?? plainReason(code)`.
  - The holder no longer requires state `failed` for a refused code. When writing the refusal to the journal fails, the state was never told as `failed`, but the code and reason still arrive.

The unit stand-in now hands what the real runner hands (`profile-checks.test.ts`, "how a run ends"):
- `LEGAL_BASIS_REQUIRED` now comes with its report.
- `POLICY_CHANGED` comes with its report.
- The bare `POLICY_DENIED` case (no report, no reason) is replaced by the real shape: code plus `reason`, and the same with state `downloading`.

Tests:
- Probe B kept as a service test: "the run's own start refused by the rules (changed after the door let it through) is recorded refused with the engine's reason".
  - It checks the outcome's reason equals the run journal's reason, and that `RunEnd` carries `POLICY_DENIED` with that reason.
  - It failed first: `RunEnd` had no code.
- The unit case failed first.

## Ruling 2 (I2): rules changed during a run are recorded as refused
- `REFUSED_CODES` is now `LEGAL_BASIS_REQUIRED`, `POLICY_CHANGED`, `POLICY_DENIED` (profile-checks.ts ≈:76).
- The unit case for `POLICY_CHANGED_RUN` is corrected to `POLICY_CHANGED`.
- Probe A kept as a service test: "rules changed during a run (the engine's POLICY_CHANGED) are recorded refused with the report's own reason". It failed first (the outcome was `failed POLICY_CHANGED`).

## Ruling 3 (I3): a run halted by a library move has not ended
What changed in `downloads.ts` `launch`:
- `haltedForMove` (≈:340): a halted, uncut run that ended with `CaptureCancelledError` does not tell `onEnd`. Its `onEnd` is passed to `afterMove(next, h, fromRoot, onEnd)`.
- A continuation that goes on is launched with that `onEnd`, so it is told at the continuation's end.
- A continuation that does not go on is told by the new `tellAsRead` (≈:500) with the run's state as the journal reads it. If the journal cannot be read (project locked, run discarded), it is told as `cut: true`. This covers two cases:
  - dropped in `afterMove` (`!goesOn`), told after `publishRun` has written a Stop or Pause asked meanwhile;
  - `NotContinued`.
- A `NotContinued` failure is never told from `finally` (only by `tellAsRead`).
- `tell()` is a small helper that swallows a throw from the teller, as before.

What changed in `profile-checks.ts`:
- The holder's `going` entry simply stands until `onEnd` is told.
- `begin` notes the session open when `onEnd` was told (`endedIn`).
- The outcome is recorded in that session when it is the same library (`lib.id` equal) open at its moved place. Otherwise it is recorded in the original session, where `record` refuses once that session is closed.
- **Departure:** a run told as `interrupted` records nothing. This is a continuation that did not begin again, which `tellAsRead` can report. It waits for "Resume downloads", as after a quit, and the project is held `run-waiting`. Recording `failed CAPTURE_FAILED` would be false. The head comment says so.

Service tests (Probes D and F):
- the outcome is the continuation's `completed`, told once;
- another project's due check does not start while the continuation runs, and starts after (`mostAtOnce` 1);
- a continuation the person stopped meanwhile is told `stopped`, recorded `stopped`, and the guard is freed;
- an encrypted project locked after the move is told `cut: true`, nothing is recorded, and the guard is freed.

Each test checks `ends` has one entry. All four failed before the fix, and failed again when the fix was mutated back (told at the halt).

Unit tests (all three were killed by their mutations):
- recorded in the same library moved;
- nothing recorded when another library is open;
- `interrupted` records nothing.

The capture by hand passes no `onEnd`. `downloads-routes.test.ts` (47) and every move-covering file pass unedited.

## Ruling 4 (I4): a Stop asked during the listing ends the run
What changed in the library:
- `packages/library/src/capture/download-run.ts`:
  - `RunControl.stopSignal?` (≈:78) is aborted by a Stop only, also one that follows a Pause. Without it, the Stop is read from `requestedSignal`.
  - `segment` (≈:390) makes a `listStop` controller, aborted when Stop is asked (checked at once and on the signal), and removes its listener when the capture returns.
- `packages/library/src/capture/profile-capture.ts`:
  - `run` takes `listStop` (≈:425). The listing (`enumerate`) is given `AbortSignal.any([signal, listStop])`, which is the same cancel a cut uses at the worker.
  - After the listing, a Stop that is not a cut ends the run `stopped` (`endAs("stop")`, audited as a Stop between videos is) with nothing stored.
  - The videos are still given only the cut signal.
- `link-capture.ts`: `listStop?` is added to the `captureProfile` control type.

What changed in the service (`downloads.ts`):
- `Held.stopAsked` is a stop-only controller, aborted by `request(…, "stop")`.
- It is passed as `ctl.stopSignal`.
- `h.req` is made once per held run and aborted by the first ask. So without `stopAsked`, a Stop after a Pause would not be seen. The service test shows this as a hang.

Library tests, in `download-run.test.ts` under "a Stop asked during the listing (Ruling R837 (4))". Each uses a listing stand-in that never returns until its signal aborts, then ends as the worker client ends a cancelled job:
- Stop: the listing's signal aborts and the run reads `stopped` with RUN_STOPPED. No source is stored, no video is asked, there are no items, and there is one audit `capture.profile` `stopped`. It failed first.
- Stop after Pause: the Pause leaves the listing as it was. It failed first.
- A Stop asked after the run went `downloading` but before the listing began. It was killed by the mutation that removes the initial check.
- A control without `stopSignal` (the fallback). It failed first.
- A cut during the listing still ends as before: cut, nothing more written, interrupted when not held. It is a guard test and passed before and after.
- A cut and a Stop together: the cut wins, and its audit line is the cut's `failed CANCELLED`. It was killed by dropping `!isCancelled()`.
- A Stop during a video behaves as before: the video in hand is not cut, and the run stops before the next. It is a guard test.
- The test helper `control()` gained `stopSignal`, aborted by `ask("stop")`. No existing test's body was edited, and no existing test pins "a Stop during the listing waits".

Service test: "a listing that hangs: Stop from the downloads list (after a Pause) ends the run stopped, frees the guard, and the next project's check starts".
- It hangs the listing in the client stand-in.
- The Pause answers 200 and the run goes on.
- The Stop answers 200. The run ends `stopped`, `lastOutcome` is `stopped`, `going` is 0, and project B's check starts when due.
- It failed first, by hanging, before `stopAsked` was added.

**Pause during the listing: NOT built; left as it is.**
- The code looks as if it would resume a run paused before its listing ended: `segment` lists afresh when `run.total === 0` (download-run.ts `readList`).
- I did not prove this with a test, so as ruled I did not build it.
- A Pause during a listing still answers 200 and does nothing until the listing returns.

## Ruling 5: `nextDueAt(sch, projectId)` requires the project
- profile-checks.ts ≈:255: the project is required in the type. A call without it at run time answers `undefined`.
- `SIGN_IN_WAIT_MS` is removed. The 15-minute test now uses a local 15 minutes and checks the module no longer exports it.
- Test: "nextDueAt: the project is required; left out, no due time is answered". It has a `@ts-expect-error` line, so typecheck fails if the parameter becomes optional again. It failed first.

## Ruling 6: the surviving mutations are closed
Each mutation was applied alone, seen killed, then restored:
- **18** (the acknowledgement asked before the rules): service test "rules that refuse AND an acknowledgement missing". Today's route answers **403 POLICY_DENIED** with the rules' reason, not ACKNOWLEDGEMENT_REQUIRED. The scheduled check of the same address records `refused` with the rules' reason. Killed.
- **19** (the second `requireUnlocked`): service test "a lock landing between the door's two lock checks". The lock lands during `workerClient()`; the route answers 423 and nothing starts. Killed.
- **21** (Check now's `noteAttempt`): unit test "Check now counts as an attempt for the due time even when its attempt could not be recorded". Killed.
- **24** (the guard at the head of `runDue`): unit test "a project locked after the pass looked at it…". The lock lands in the last await of the obstacle. Killed. The guard's `this.core !== core` and `state.session !== s` parts look equivalent, because the core's own stop guard starts nothing after a stop.
- **17** (`end.cut`): unit test "a run told as cut records nothing, even with its project unlocked and the library still open". It now fails for the right reason. Killed.

## Ruling 7 (M1, M6): Check now beside another project's check
- Comments corrected to "one UNATTENDED start at a time":
  - profile-checks.ts head (≈:12);
  - `going` (≈:180);
  - the obstacle's comment;
  - `downloads.heldIn`'s doc. It made no such claim, but now says the cross-project rule is the holder's.
- Unit test: "Check now in one project starts while another project's scheduled check runs; a due check of it does not".

## Ruling 8 (M2): not built, as ruled

## NEEDS A RULING
1. **A continuation that is never run leaves the guard set.**
   - What I found: when a move's halt returns a continuation for later (`work.stopping`), the state keeps it in `stoppedWork` until a library with that root is opened (state.ts :716-728).
   - If another library is opened instead, the continuation never runs, `onEnd` is never told, and the holder's `going` stays set. No scheduled check starts in that other library until the app restarts.
   - Options: (a) accept it as rare (a move whose new copy could not be opened, then another library opened); (b) have the holder free a check whose run belongs to a library no longer open when the scheduler starts on another library; (c) have the state tell dropped continuations.
   - Recommendation: (a) for stage 1, listed beside FR-822.
2. **Pause during the listing** (see ruling 4). Options: build it with a test of Resume after a pause during the listing, or leave it. Recommendation: leave it for stage 1.

## What is uncertain
- The `lib.id` check that decides where the moved run's outcome is recorded assumes a moved library keeps its id. The service test proves this for the real move route.
- The scenario "a run told `interrupted`" is barely reachable for a scheduled run: a scheduled run is never only waiting its turn, and an encrypted project is locked after a move. It is covered by a unit test of the shape `tellAsRead` can deliver.

## Sentences a person reads
None new.

## Runs
Each was a single foreground file at `nice -n 10`, with `NODE_OPTIONS=--use-openssl-ca` and `--testTimeout 120000`.

| File | Result |
|---|---|
| `src/profile-checks.test.ts` | 36 passed, three times |
| `src/profile-checks-service.test.ts` | 15 passed, three times (about 65 s each) |
| `src/capture-routes.test.ts` | 11 passed |
| `src/downloads-routes.test.ts` | 47 passed |
| `src/zotero-sync-scheduler.test.ts` | 43 passed |
| `src/lock-during-zotero.test.ts` | 15 passed |
| `src/due-core.test.ts` | 22 passed |
| move files: capture-queues | 33 passed |
| device-notices | 17 passed |
| fieldwork-governance | 30 passed |
| find-routes | 47 passed |
| library-audit | 11 passed |
| library-gone | 35 passed |
| lock-clears-import-memory | 15 passed |
| move-finish | 49 passed |
| open-library | 26 passed |
| transcription-jobs | 40 passed |
| transcription-list-routes | 24 passed |
| zotero-sync-routes | 43 passed |
| server | 167 passed, **2 failed**, 1 skipped |
| `@ao/library src/capture/download-run.test.ts` | 44 passed |
| `@ao/library src/capture/profile-capture.test.ts` | 69 passed |

- **server.test.ts**: the two failures are "POST /cite returns an APA string…" and "R390 (c): POST /bibliography…". Both answer 503 "The citation styles are not installed." (`CslBundleMissingError`, packages/core/src/citation/styles.ts:74): the CSL bundle is not set up in this worktree. They fail the same way when run alone. This round touched no citation code.
- `nice -n 10 pnpm -r typecheck`: all 9 packages Done, exit 0.

My scratch copies for the mutations (`fix-*-keep.ts` in the session scratchpad) were removed by name.
