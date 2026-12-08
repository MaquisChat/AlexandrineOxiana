# Round 28, branch `r28-jobs-line` (worktree fr-832): fix report

Head: 65f3673. It has two commits on top of dff5db7. Nothing was pushed.
- e5f0d68: tests only, for findings 1, 3, 4, 5 and 7.
- 65f3673: the product change for finding 2, with its test.

All logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28/`. Their names begin with `r28-jobs-line-fix-`.

## Ruled points

### Finding 1 (taken, test only)
- **Test:** `packages/ui/src/screens/Library.test.tsx`, in the describe "FR-852: the transcription line is read from the service": "a line made by an event goes after a successful lock when the service no longer lists the run (R28 finding 1)".
  - A `job.progress` event of kind transcription for "Clinic interviews" (p2) makes the line "Transcribing recordings 5/100".
  - `/jobs` always answers with no transcription.
  - The test unlocks the project, locks it, waits for exactly one read after the lock, and checks that the line goes.
- **Seen failing first:** under mutation U5 in `Library.tsx`, where `touched` becomes `jobEvents.current.has(key)`. It failed by an assertion ("expected <span> to be null"). Log: `r28-jobs-line-fix-2-U5.log`.
- **After the mutation was undone:** it passed. Log: `r28-jobs-line-fix-5-unmended.log`.
- Product code changed: no.

### Finding 2 (taken, product change)
- **Test:** same file and describe: "an earlier read that answers after the lock's read brings no line back (R28 finding 2)". This is the reviewer's probe P2:
  - the open read is held;
  - the person unlocks "Clinic interviews" and locks it, and the lock's read answers `[]`;
  - the held read is then released and answers with that project's run;
  - the test checks that no line shows.
- **Seen failing first:** against the unmended code. The line "Transcribing recordings 5/100" came back. Logs: `r28-jobs-line-fix-1.log` and `r28-jobs-line-fix-5-unmended.log`.
- **After the mend:** it passes. Log: `r28-jobs-line-fix-9-mended.log`.
- **Product change:** `packages/ui/src/screens/Library.tsx`, in the component `Library`, function `readTranscriptions`.
  - A new ref, `readSeq`, counts the reads.
  - Each read takes its number when it is sent (`const n = ++readSeq.current`).
  - When the answer arrives and `n` is no longer `readSeq.current`, the answer is dropped before anything is applied, so it neither seeds nor prunes.
  - The failure handler is unchanged: a failed read changes nothing.
  - No words were added.

### Findings 3 and 4 (taken, test only)
- **Test:** `apps/library-service/src/transcription-jobs.test.ts`, in the describe "FR-852 (5), FR-847 (4): GET /jobs lists the transcriptions…": "Transcriptions.running lists no run of a project that is not unlocked now, and none of another library (R28 findings 3, 4)".
- `running` could be reached without new product code: `svc.state.transcriptions.running(lib)` is public. The test does this:
  - it starts a run and waits until it is running;
  - it checks that `running(s.lib)` lists the run;
  - it checks that `running({})`, another library object, lists nothing;
  - it makes `s.repo.isUnlocked` answer false for that project with a `vi.spyOn` stand-in, and checks that nothing is listed;
  - it restores the stand-in and checks that the run is listed again.
- The only other change to the file is `vi` added to the vitest import.
- **Seen failing first:**
  - Under S1 (`if (!unlocked) continue` removed): an assertion failed ("expected [ {…} ] to deeply equal []", line 933). Log: `r28-jobs-line-fix-7-S1.log`.
  - Under S4 (`l.lib !== lib` removed): an assertion failed (line 929). Log: `r28-jobs-line-fix-8-S4.log`.
- **After each mutation was undone:** it passed. Logs: `r28-jobs-line-fix-6-svc.log` and `r28-jobs-line-fix-10-transcription-jobs.log`.
- Product code changed: no.

### Finding 5 (taken, test only)
- **Test:** `Library.test.tsx`, same describe: "a read that answers [] leaves a line of another kind made by an event (R28 finding 5)".
  - The first event stream brings an `ocr` `job.progress` with done 3 and total 10, which shows "Recognising text 3/10". It also brings a transcription event.
  - The stream is dropped, and the read on reconnect answers `[]`.
  - The transcription line goes, which shows that the read was applied. The other line stays.
- **Seen failing first:** under U6 (`!j.key.startsWith("transcription:") ||` removed from `kept`). The test failed because "Recognising text 3/10" could not be found: the read pruned it. Log: `r28-jobs-line-fix-3-U6.log`.
- **After the mutation was undone:** it passed. Log: `r28-jobs-line-fix-5-unmended.log`.
- Product code changed: no.

### Finding 7 (taken, test only, in part; see "Stopped")
- **Test:** `Library.test.tsx`, same describe. It is one `it.each` with three cases, each named "an answer %s adds no line and throws nothing (R28 finding 7)":
  - without `transcriptions`;
  - with `transcriptions` as a string;
  - with an entry that has no `jobId`.
- In each case the test checks two things. The "Background jobs" status is empty after the open read. And `testApi().runningTranscriptions()` resolves to `[]` rather than rejecting.
- **Seen failing first:** under U9 (`runningTranscriptions` returns the field unchecked). All three cases failed by an assertion:
  - "expected undefined to deeply equal []";
  - "expected 'j2' to deeply equal []";
  - "expected 'Transcribing recordings 50/100' to be ''".

  The run also reported the unhandled rejections that the reviewer described. Log: `r28-jobs-line-fix-4-U9.log`.
- **After the mutation was undone:** it passed. Log: `r28-jobs-line-fix-5-unmended.log`.
- Product code changed: no.

### Not taken, accepted, intended
- Finding 6 was not taken.
- Finding 8 was accepted.
- Finding 9 is intended.

Nothing was done for these three.

## Stopped
- **Finding 7, the words "none is removed".** I wrote a test for this. The line was made by an event before a reconnect, and the reconnect's read answered without `transcriptions`, with a string, or with an entry that has no `jobId`. The test failed against the code as it stands, in all three cases (log `r28-jobs-line-fix-1.log`): the line was removed.
  - The reason is that `api.runningTranscriptions` turns a missing or malformed field into `[]`. The screen then reads that as "nothing runs" and prunes every transcription line that no event touched during the read.
  - Keeping the lines would need a product change, in `runningTranscriptions` or in `readTranscriptions`. The ruling calls this point "test only", so I did not make that change. The committed test pins only "no line is added, nothing throws".
  - The coordinator should decide whether a malformed answer should prune.

## Test results
Each file was run alone in the foreground with `nice -n 10`, after both commits. No run timed out.

| File | Result | Duration | Slowest test |
|---|---|---|---|
| apps/library-service src/transcription-jobs.test.ts | 44/44 | 50.8 s | N-5 "a close in the middle of a rerun of many jobs…", 3.7 s |
| packages/ui src/screens/Library.test.tsx | 72/72 | 26.8 s | "a read that answers [] leaves a line of another kind made by an event (R28 finding 5)", 2.2 s |
| About.test.tsx | 18/18 | 4.9 s | no test over 300 ms |
| Library.attachStop.test.tsx | 22/22 | 10.8 s | "while attaching, Stop attaching sits beside Attaching…", 981 ms |
| Library.dismiss.test.tsx | 4/4 | 3.9 s | "a double press sends one request…", 604 ms |
| Library.firstReads.test.tsx | 18/18 | 24.1 s | "a projects read that failed is made again once at each new opening of the stream…", 5.1 s |
| Library.notices.test.tsx | 4/4 | 3.4 s | no test over 300 ms |
| Library.reader.test.tsx | 9/9 | 8.9 s | "makes no request per row: 100 annotation hits…", 3.1 s |
| Library.recheck.test.tsx | 13/13 | 12.8 s | "FR-717: after the line says the recheck is no longer running…", 2.3 s |
| Library.titleClick.test.tsx | 4/4 | 5.6 s | "a second click on the same title reads the source again…", 757 ms |
| Library.zotero.test.tsx | 15/15 | 6.8 s | "an unreadable state leaves the screen as it was", 809 ms |
| NewProject.test.tsx | 14/14 | 9.3 s | "after the encryption refusal, choosing a passphrase completes the create…", 703 ms |
| NewProject.outcome.test.tsx | 26/26 | 17.4 s | "an encrypted project that was created is not created again…", 962 ms |
| NewRecoveryCode.test.tsx | 12/12 | 7.9 s | "explains, asks for the passphrase, then shows the new code once…", 821 ms |
| SourceDetail.firstReads.test.tsx | 10/10 | 7.9 s | "the panel's read given up while the library's own search failed…", 1.4 s |
| WatchedFolders.test.tsx | 69/69 | 25.3 s | "a service that stays unreachable is asked again once per opening of the stream…", 4.1 s |

- **Which UI files ran:** the UI files are every test file that imports `screens/Library` directly (found with grep). They include every `Library*.test.tsx` in the screen's folder.
- **Logs:**
  - `r28-jobs-line-fix-10-transcription-jobs.log`
  - `r28-jobs-line-fix-11-Library.log`
  - `r28-jobs-line-fix-12-<file>.log`
- **Type checks:** `npx tsc --noEmit -p packages/ui` and `-p apps/library-service` both exit 0 with no output. Logs: `r28-jobs-line-fix-tsc-1.log` and `r28-jobs-line-fix-tsc-2.log`.
- **Warnings:** Library.test.tsx prints MSW warnings for an unhandled `GET /zotero/sync`. The file's older lock tests print the same warning. It does not fail any test.

## Uncertain
- **"A failed read drops nothing and changes nothing."** I read this as: a failed read changes no line, which is the unchanged failure handler. A failed read still takes a number, so an older read that answers after a newer read has failed is dropped. I added no separate test for a failed read.

## Worktree state
`git status --short` in the worktree is empty. The scratch copy of the test file that I made while splitting the commits was removed by its exact name.
