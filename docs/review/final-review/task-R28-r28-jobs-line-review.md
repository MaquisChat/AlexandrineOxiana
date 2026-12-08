# Review of branch `r28-jobs-line` (worktree `.claude/worktrees/fr-832`, 4a42077..dff5db7)

Commits: e038c75 (service: GET /jobs gains `transcriptions`), dff5db7 (Library screen reads it on open, after a lock, on reconnect).

**Verdict: NOT READY.** The mends are there and small. Two things block it:
- The case the rehearsal actually reported is never tested. That case is a line that came from an EVENT, followed by "Lock project". The condition that makes it work can be weakened and every test still passes (mutation U5).
- An answer that arrives late, out of order, brings a locked project's line back, and nothing removes it again (probe P2).

## Checked against the section

- **Service read.** An existing route was extended: GET /jobs gains `transcriptions`, built from `Transcriptions.running(lib)` and filtered to the ids asked about. This is acceptable: the route already lists work per project and skips locked ones. Each entry holds only jobId, projectId, status and progress. Entries of a locked project are left out. Nothing was added that was not asked.
- **Screen.** `readTranscriptions` runs at three points: an effect when the screen opens, the "Lock project" handler after a successful lock, and `onOpen` when the stream opens again. It uses only `transcriptions` and `JOB_LABELS.transcription`, and nothing polls on a timer. A line that an event updated during the read is left to the events.
- **Words.** None are added. The diff only changes when the existing "Transcribing recordings n/100" line shows. A waiting job shows "0/100", which is what events already show for a queued job (`event()` sends done 0).
- **Rules.**
  - No `innerHTML`, and no new colour.
  - Both commits end with the two trailer lines, and no model is named anywhere else.
  - The type checks are clean.

## Findings

1. **IMPORTANT: the reported case (a line from an event, then a lock) is untested, and a weakened condition survives.**
   - The lock test (`Library.test.tsx`, "goes at once after a successful lock") builds its line from the open READ, not from an event.
   - In the code, `touched = (jobEvents.get(key) ?? 0) > from` ensures a line is kept only if an event came DURING the read.
   - Mutation U5 replaces it with `jobEvents.has(key)`, so any line an event ever spoke of is kept. All 66 tests still pass.
   - Under that mutation, the line from FR-852 (2) (rehearsal screenshot `B-B6-05b-locked.png`, "5/100" from an event) would stay after the lock, which is exactly the defect.
   - Probe P1 shows the current code does remove such a line. Only the test is missing.
   - *Smallest mend:* a test in which a `job.progress` event creates the line, then the project is unlocked and locked, `/jobs` answers `[]`, and the line goes.
2. **IMPORTANT: an earlier read that answers late brings a locked project's line back.**
   - Answers carry no sequence number, so the oldest answer to arrive last wins.
   - Probe P2 (`r28-jobs-line-probe.test.ts`, since removed):
     - the open read is held back;
     - the person unlocks "Clinic interviews" and locks it, and the lock's read answers `[]`;
     - the held open read then answers with that project's run.
   - Output: `P2 line after the late answer: Transcribing recordings 5/100`.
   - The line stays: no event of that job comes (it was forgotten at the lock), and no read follows. The same can happen when a reconnect read overlaps a lock read.
   - It needs a slow `/jobs`, which may be realistic: the route also reads every unlocked project's proxy and OCR failure journals.
   - *Smallest mend:* number each read (`const n = ++readSeq.current`) and drop an answer when `n !== readSeq.current`, with a test like P2.
3. small. **The service's own locked-project check survives removal (S1).**
   - `running()`'s `if (!unlocked) continue` can be removed and all 43 tests still pass.
   - The lock calls `forgetProject` (`state.ts`, `lockEncryptedNow`), which already drops the entry. So the check is a second guard that no route can reach. Every route lock and every "folder gone" lock goes through `lockEncryptedNow`.
   - The locked-project test is still caught by the `ids` filter (S2).
   - *Smallest mend:* either accept it as a second guard, or add a unit test on `Transcriptions.running` with an `unlocked()` that returns false.
4. small. **The library check survives removal (S4).**
   - `l.lib !== lib` can be dropped and every test still passes.
   - The cross-library case is covered twice over already: `forget(lib)` runs at a close, and the route filters by `ids`.
5. small. **The "only transcription lines are pruned" condition survives removal (U6).**
   - `!j.key.startsWith("transcription:")` can be removed and every test still passes.
   - In practice no other kind reaches `jobs` with done and total: the proxy and OCR events carry no numbers, and imports use `import.progress`. So no person would meet this.
   - This is still the guard for the HARD BOUND in the other direction: a read must not remove another kind's line.
   - The guard test only checks that nothing is ADDED. The builder says it was green before the mend too.
6. small. **`listed.has(j.key)` in `kept` survives removal (U7).**
   - Removing it only re-adds the line with the service's number at the end of the list. That number is the same as, or newer than, the last event's.
   - No visible fault; the condition could be called redundant.
7. small. **The type guard in `api.runningTranscriptions` is untested (U9).**
   - Returning the field unchecked passes every test.
   - With that change, an answer without `transcriptions` makes the `.then` handler throw, and the promise rejects with no handler: the second argument of `.then` does not catch errors thrown in the first.
   - *Mend:* a test in which `/jobs` answers without the field, or with a malformed one, and the line is left to the events.
8. small. **The read now depends on unrelated work.**
   - GET /jobs also reads the proxy and OCR failure journals of every unlocked project at each of the three reads. If any of those reads throws, the transcription answer is lost too, and the screen silently falls back to events.
   - Acceptable under "reuse an existing read", but worth knowing (see finding 2).
9. Observation, not a fault: the second argument of `.then(..., () => {})` swallows a read that fails. That is intended: the line keeps following the events.

## Mutations (one at a time; the file was restored with `git checkout --` after each)

| # | Change | Caught by |
|---|---|---|
| U1 | Library.tsx: the read after a successful lock removed | Library.test "goes at once after a successful lock" |
| U2 | Library.tsx: the read on reconnect (`onOpen`) removed | Library.test "is read again when the event stream opens again" |
| U3 | Library.tsx: the open-time effect removed | 4 FR-852 tests |
| U4 | `touched` always false | Library.test "a transcription in the jobs indicator is named in words (Task 62)" |
| U5 | `touched` = `jobEvents.has(key)` (any event ever, not only during the read) | **SURVIVED** (66/66) |
| U6 | prune: `!key.startsWith("transcription:")` removed | **SURVIVED** |
| U7 | keep: `listed.has(key)` removed | **SURVIVED** |
| U8 | event numbering only for kind `ocr` instead of `transcription` | Library.test Task 62 test |
| U9 | api.runningTranscriptions: Array/jobId guard removed | **SURVIVED** |
| S1 | transcriptions.ts: `if (!unlocked) continue` removed | **SURVIVED** (43/43, whole file) |
| S2 | jobs.ts: `.filter(ids.includes(projectId))` removed | transcription-jobs "a locked project's transcription is not listed…" |
| S3 | transcriptions.ts: active check removed (ended jobs listed) | transcription-jobs "none before a start and none after the end…" |
| S4 | transcriptions.ts: `l.lib !== lib` removed | **SURVIVED** |
| S5 | transcriptions.ts: progress left out | transcription-jobs "none before a start…" |

## Probes (`packages/ui/src/screens/r28-jobs-line-probe.test.ts`, removed after the run)

- **P1:** a line made by an event, then unlock and lock, with `/jobs` answering `[]`. The line goes, after 2 reads. **PASS:** the behaviour is right, only the test is missing.
- **P2:** the open read is held until the lock's read has answered `[]`. The held answer then lists the locked project's run, and the line comes back ("Transcribing recordings 5/100"). **This is finding 2.**

## Words

None. No visible string is added or changed. The existing "Transcribing recordings n/100" (`JOB_LABELS.transcription`) now also shows from the service's answer.

## Runs (foreground, one file at a time, `nice -n 10`; logs in `scratchpad/r28/r28-jobs-line-review-*.log`)

**Type checks:** `tsc --noEmit -p packages/ui` and `-p apps/library-service` are both clean.

**Service:**

| File | Result | Slowest test |
|---|---|---|
| transcription-jobs.test.ts | 43/43 | 3.67 s (N-5 close during rerun) |
| tools-routes.test.ts | 19/19 | under 300 ms |
| server.test.ts | 167 passed, 2 failed, 1 skipped | 3.27 s |

The 2 failures in server.test.ts are POST /cite and R390 /bibliography. Both answer 503 "The citation styles are not installed.", which comes from this worktree's setup. No citation file is touched by the diff.

**UI:** all 66 test files that import `api/library`, `test/service` or `screens/Library` pass. Slowest test per file, in ms:

| File | Slowest (ms) |
|---|---|
| App.lockGate 35 | 516 |
| App 19 | 542 |
| api/library-error-text 27 | under 300 |
| api/library 10 | under 300 |
| ndjson 9 | under 300 |
| projectKinds 11 | under 300 |
| verification 8 | under 300 |
| CitePanel 5 | 403 |
| LibraryParts 24 | under 300 |
| MissingToolNotice.hookups 9 | under 300 |
| PendingWritesDialog 26 | under 300 |
| SourceWaitNotice 78 | 2028 |
| TranscribeAll 11 | 326 |
| WatchOrigin 35 | under 300 |
| WorkLines 54 | 1566 |
| dialogs.r145 42 | 737 |
| pathFields.shell 5 | under 300 |
| reachability 3 | 2310 |
| routes/library 17 | 6049 |
| routes/reader.find 22 | under 300 |
| routes/reader.firstReads 7 | 3050 |
| routes/reader 13 | under 300 |
| routes/tools 10 | 364 |
| routes/transcript 4 | 354 |
| About 18 | under 300 |
| Capture.firstReads 15 | 2491 |
| ExtensionPairing 72 | 2484 |
| FindAcquire 244 | 4061 |
| Library.attachStop 22 | 789 |
| Library.dismiss 4 | 683 |
| Library.firstReads 18 | 5107 |
| Library.notices 4 | 352 |
| Library.reader 9 | 3046 |
| Library.recheck 13 | 2311 |
| Library 66 | 2085 |
| Library.titleClick 4 | 806 |
| Library.zotero 15 | 763 |
| LibraryChooser.firstRead 7 | 462 |
| LibraryChooser.lostCreate 2 | 1507 |
| LibraryChooser.notices 5 | under 300 |
| LibraryChooser.shell 4 | 699 |
| LibraryChooser 30 | 5583 |
| LibraryNotFound 10 | 928 |
| NewProject.firstReads 4 | 1021 |
| NewProject.outcome 26 | 954 |
| NewProject 14 | 696 |
| NewRecoveryCode 12 | 617 |
| Reader.find 25 | 400 |
| Reader.firstReads 4 | 973 |
| Reader.highlights 31 | 478 |
| Reader.keyboard 43 | 312 |
| Reader 84 | 2700 |
| ReaderHandover 3 | under 300 |
| ResearcherName 8 | 694 |
| SearchSources 42 | 975 |
| SourceDetail.firstReads 10 | 1373 |
| SourceDetail 50 | under 300 |
| ToolsSetup 50 | 730 |
| TranscriptViewer.firstReads 12 | 3049 |
| TranscriptViewer 96 | 2213 |
| UnlockProject 3 | under 300 |
| WatchedFolders 69 | 4098 |
| YourLibrary 60 | 838 |
| ZoteroSync 62 | 4066 |
| governance.firstReads 37 | 1024 |
| ImportWizard.firstReads 20 | 3116 |

At the end, `git status --short` in the worktree is empty, and the probe file is removed.
