# FR-900: failing check for the Transcript screen (label `fr900-check`)

Written 16 December 2026 UTC.
Checkout: `the probe checkout`, branch `wip/fr900-failing-check`, base `e8beedbf`.
Tests only. No product code, no existing test and no configuration was changed. Nothing was repaired. Nothing was pushed.

## 1. In short

- **The fault shows on today's code.** Three new tests state the correct behaviour and fail. Ten more tests (four controls, six guards) pass.
- One new file: `packages/ui/src/screens/TranscriptViewer.firstStatusDone.test.tsx` (356 lines, 13 tests), beside the screen it exercises and built on the neighbouring tests' mocked-service helpers.
- Final run of the file (log `fr900-check-06-all`): **3 failed, 10 passed, 0 skipped**, exit 1. Typecheck of `@ao/ui` on the same content (log `fr900-check-07-typecheck`): exit 0.
- Three commits: `d3ded108`, `19e366a5`, `51cce579` (full hashes in section 12).
- The red tests are meant to be red until the repair, which awaits the owner's choice. Two of them assume one answer to that choice; see section 10, point 1.

## 2. What the list entry claims

FR-900, `docs/review/final-review/final-review-list.md:1097–1103`, with `docs/review/transcript-resume-diagnosis.md` and ledger R1074:

- "After the initial transcript-versions read returned v1, the fixture published v2 with a later cue at 1:10–1:15. The first job-status answer was `done` with v2 paths." The screen "saw no queued or running job, made no second versions request, and kept showing v1 without a readiness notice. Reopening fetched v2 and showed the late cue."
- The entry was found on 10 December 2026 with a one-test jsdom fixture, and reproduced on 14 December in a browser "when the first status read and event connection were delayed until the resumed job finished". The earlier failing check existed only on another machine.
- The repair it names, once the owner chooses it (R1029): "refresh the version list when the first job status seen is done. Respect the existing session, lock, version and draft guards. Keep the wording unchanged and cover the refresh with a test."
- Ledger R1074 adds: "The owner's choice on showing a new version while preserving drafts and manual selections is pending."

The entry cites `TranscriptViewer.tsx:638–655`. At base `e8beedbf` the same code is at lines 669–695.

## 3. Where the fault is (read in the code, and matched by the runs)

`packages/ui/src/screens/TranscriptViewer.tsx:669–695` is the effect that reacts to the job's state. It remembers a job only while it sees it queued or running (line 671). For an ended job it returns at line 682 unless the job is in that memory. The readiness sentence (line 690) and the second read of the version list (line 691) come after that return. So a job whose first state seen is `done` gets neither.

## 4. What I built

The file uses the project's own test helpers: `useMockService`, `server`, `testClient`, `url`, `asksInTurn`, `hang` (`packages/ui/src/test/service.ts`) and `transcriptService`, `job`, `machineVersion`, `machineTranscript`, `humanVersion`, `storedHumanTranscript`, `serviceErrorBody`, `MACHINE_VERSIONS`, `SEGMENTS` (`packages/ui/src/test/msw-transcripts.ts`). All data is invented.

The steps of the main red tests (1 and 2):

1. The mocked service holds version 1 of source `s1`. The answers to the job's state and to the event stream are held back.
2. The screen opens. It reads the version list (answer: version 1 only) and shows version 1 ("Hello and welcome."). The test checks that the list was read once and that no read of the job's state has been answered.
3. The run ends: version 2 is stored (version 1's cues and a later cue at 1:10–1:15, "The ovens are lit before dawn."), and the job becomes `done` with version 2's two files as its result.
4. Only now do the job's state and the event stream answer. Both reads of the state (at opening, and when the stream opens) say `done` with version 2's files.
5. Correct: the list is read again, and version 2 is offered, chosen and shown.

Test 3 is the other order of arrival: the first answer of the list (version 1 only, as the service held it when asked) is kept on its way until after the job's state has arrived.

### The 13 tests, and whether each failed first

Group A: `FR-900: a transcription first seen as done, its version stored after the version list was read`

| # | Test | First run | Result today | Message |
|---|---|---|---|---|
| 1 | the version list is read again | log 01 | **fails** (failed first) | `AssertionError: expected 1 to be greater than or equal to 2` (test file line 199: after a 5 s wait the list had still been read once) |
| 2 | the new version is listed, chosen and shown | log 01 | **fails** (failed first) | `TestingLibraryElementError: Unable to find an element with the text: The ovens are lit before dawn.` (line 205) |
| 3 | the new version is shown when the job's state arrives before the older list does | log 01 | **fails** (failed first) | the same `Unable to find an element with the text: The ovens are lit before dawn.` (line 220) |
| 4 | control: the stored version is sound, and opening the screen again shows it | log 01 | passes (passed first) | |
| 5 | control: the same run, seen going before it ended, has its list read again and its version shown | log 04 | passes (passed first) | |

Group B: `FR-900 guards: what reading the version list again for such a job must leave alone`

| # | Test | First run | Result today |
|---|---|---|---|
| 6 | edits not saved stay, on the version they were made on | log 03 | passes (passed first) |
| 7 | control (the refresh that exists today): a run seen going ends while edits are not saved: its version is offered, the edits stay on theirs | log 04 | passes (passed first) |
| 8 | a person's later edit stays on show when the job's version was already in the list | log 03 | passes (passed first) |
| 9 | a person's later edit stays on show when the job's state arrives before a list that holds the job's version | log 06 | passes (passed first) |
| 10 | a version chosen by hand stays chosen when the job's version was already in the list | log 03 | passes (passed first) |
| 11 | a screen that moved to another source reads nothing more for the source it left and shows nothing of it | log 03 | passes (passed first) |
| 12 | a read refused because the project was locked meanwhile is told as the lock and as nothing else | log 03 | passes (passed first) |
| 13 | control (the refresh that exists today): a run seen going ends as the project is locked: the second read of the list is refused and told as the lock | log 04 | passes (passed first) |

No expected-failure marker is used. Tests 1–3 failed with the same messages in every run (logs 01, 03, 04, 06). Test 3 was tightened between the first and second commit (it now waits until the older list has arrived before it looks); it was red before and after.

The first commit holds the three failing tests and control 4, which passes. There is no product code in this task.

## 5. What the runs showed

All runs went through the `ao-check` helper, one at a time, in the foreground, one test file per run. No run was repeated because of load. No run ended with exit 75 or 124. No test was skipped in any run.

"The new file" below stands for `pnpm exec vitest run packages/ui/src/screens/TranscriptViewer.firstStatusDone.test.tsx`.

| Log | Command | Exit | Result |
|---|---|---|---|
| `fr900-check-01-red` | the new file | 1 | 3 failed, 1 passed (4); 17.44 s |
| `fr900-check-02-typecheck` | `pnpm --filter @ao/ui typecheck` | 0 | clean |
| `fr900-check-03-guards` | the new file | 1 | 3 failed, 6 passed (9); 21.39 s |
| `fr900-check-04-guards-controls` | the new file | 1 | 3 failed, 9 passed (12); 22.41 s |
| `fr900-check-05-typecheck` | `pnpm --filter @ao/ui typecheck` | 0 | clean |
| `fr900-check-06-all` | the new file (final content) | 1 | **3 failed, 10 passed (13)**; 23.69 s |
| `fr900-check-07-typecheck` | `pnpm --filter @ao/ui typecheck` (final content) | 0 | clean |

Slowest tests of the final run: test 3, 6120 ms; test 1, 5178 ms; test 2, 5088 ms (each waits the suite's 5 s for something that never comes). The slowest passing test is test 9, 1115 ms.

The screen printed at the failure of test 2 (log `fr900-check-01-red`, from its line 296) holds: the Version box with one option (version 1, dated 1 November 2026, "2 segments flagged"); an empty notice region; version 1's three segments; the "Transcribe again" section with "Re-transcribe" available and an empty status line. The late cue is absent.

Control 4 shows that the stored version 2 is sound: the same screen, closed and opened again, shows the late cue and has version 2 chosen. Control 5 shows that the same run, when the screen saw it going, has its list read twice and version 2 chosen and shown. So the only difference between the working case and the faulty one is whether the screen saw the job before it ended.

## 6. What a person would see

A person opens a recording's Transcript screen at the moment its transcription is finishing. The screen shows the earlier transcript, the Version box offers only that earlier version, and nothing says that a new transcript is ready; the "Transcribe again" section looks as if no run had just ended. The new transcript appears only after they leave the screen and open it again.

## 7. The existing guards (file:line), and the guard tests

All line numbers are in `packages/ui/src/screens/TranscriptViewer.tsx` at `e8beedbf` unless another file is named.

**Session** (the screen acts only for the project and source it shows, and only on its newest request)
- 182: the inner screen is keyed by project and source, so another source is a fresh instance.
- 266–272 `mounted`, checked at 327, 343 (list read), 406, 412 (a version's text), 563, 572, 577 (save), 588 (taking a job's state), 604, 608 (job read).
- 189–191 `keyRef`, checked beside `mounted` in the same lines. Because the screen is keyed, the key cannot change inside one instance; `mounted` is the check that does the work.
- Request counters 263–265 (`listSeq`, `readSeq`, `actionSeq`) and 597 (`jobSeq`): an older answer is dropped (327, 343, 406, 412, 563, 604).
- 306–308 and 317–319: a newer list read, or leaving, aborts the list read in the air.
- 621, 628, 635, 652–654: the event stream is given up on leaving. 639: events of another project or source are ignored.
- 587–595: a job state older than the one shown is dropped.

**Lock**
- 299–304 `sawLocked` sets the locked state and tells the app (`onLocked`). It is used by the list read (347), the source read (376), a version's read (414), save (574), the job read (608), start (724) and stop (746).
- 198 `locked`. While locked, the lock sentence shows (788–815) and the recording, the Version box, the transcript and the error lines are not rendered (816, 821, 841, 863, 898, 903, 909, 916, 920, 922, 942, 955, 1043). "Try again" (795–806) reads everything again; unsaved edits are kept (793).
- Service: `apps/library-service/src/routes/transcription.ts:81` refuses a locked project's job state. A run that ends while its project is locked is published as a bare end (`apps/library-service/src/transcriptions.ts:503`), after which the screen reads the state again (line 644).

**Version**
- 334–340, the choice after every list read: the version asked for, only if it is in the list just read and no edits are unsaved (337); else the version already chosen, if still listed (338); else the newest (339).
- 393–421: the chosen version's text is read under `readSeq`. 517–524: choosing by hand.
- 255, 328, 350 `versionsRead`: a first read that failed is "unknown", never "empty".
- Service: versions are listed oldest to newest (`packages/library/src/source-actions.ts:170–175`); the screen opens on the last.

**Draft**
- 295–297 `dirty` and `dirtyRef`.
- 337: a list read never moves the screen off a version with unsaved edits. 690: the sentence then ends "It is listed under Version." and not "It is shown below.".
- 517–521: choosing another version by hand is refused while edits are unsaved. 442–471: leaving is blocked. 564–567: only a successful save clears them. 793: they are kept across a lock.

**Told once**: 665–667 and 680–683 (`seen`, `told`).

### Guard tests written, and what each holds a repair to

| Guard | Tests | What they demand |
|---|---|---|
| Draft | 6, with control 7 | Unsaved edits stay in their box on the version they were made on; the new version's text is not put in their place; nothing is saved. Control 7 demands the same of the refresh that exists today and also the sentence ending "It is listed under Version." |
| Version | 8, 9, 10 | When the job's version was already in the list, the screen stays where it is: on a person's later edit (8; 9 with the job's state arriving before the list) or on a version chosen by hand (10). The job's version is not read. |
| Session | 11 | A screen that moved to another source makes no further list read for the source it left and shows nothing of it. |
| Lock | 12, with control 13 | A read refused because the project was locked is told as the lock (the lock sentence, and `onLocked`), and no other alert shows. |

Tests 6, 8, 9, 10, 11 and 12 pass today because the screen reads nothing more after such a job state. They are written for the repair. Section 8 shows that each of them fails under a careless change.

### Guard tests not written, and why

- **A version chosen by hand when the run's version is new to the list.** Whether the screen then moves to the new version is the owner's pending choice (R1074). It cannot be stated without that choice.
- **The readiness sentence for a job first seen as done.** Not asserted either way; see section 10, point 2.
- **The session guard beyond the extra read.** A screen that was left is gone from the page, so the only thing a test can see is a read it should not have made. Test 11 checks that.
- **Lock then "Try again", events of another source, older job states.** These are in code the refresh does not need to touch, so nothing about them can be said for a repair not yet written.

## 8. A scratch-only trial of what the tests catch

To check that the red tests can be turned green and that the guards are not empty, I copied `packages/ui` into my scratch folder (with links to the checkout's installed packages), changed the copy of the screen there, and ran the unchanged test file through the helper with the scratch copy as its working folder. **No checkout was touched, and no trial change is a proposed repair.** The trial changes are kept as diff files in the scratch folder (section 12); the copy itself is removed.

| Trial change to the scratch copy | Result of the 13 tests | Log |
|---|---|---|
| none (unchanged copy) | 3 failed (1, 2, 3), 10 passed: the same as in the checkout | `fr900-check-08-scratch-baseline` |
| B, careful: waits until a list has been read, then reads it again only when it lacks one of the job's files, through the existing list read | **13 passed** | `fr900-check-09-scratch-trial-b` |
| A, careless: every job first seen as done has the list read again and its version chosen | 1, 2, 3 pass; **8, 9, 10 fail** (`expected 'v2' to be 'h1'`; `Unable to find an element with the text: Good morning, and welcome.`; `expected 'v2' to be 'v1'`) | `fr900-check-10-scratch-trial-a` |
| C1: as B, but the job's version is chosen over unsaved edits | **6 fails** (`expected 'v2' to be 'v1'`); 12 passed | `fr900-check-11-scratch-trial-c1` |
| C2: as B, but with a read of its own that tells a refusal as a failed read | **12 fails** (`expected [ Array(1) ] to deeply equal []`; the extra alert read "This project is locked. Unlock it to continue." while the transcript stayed on show); 12 passed | `fr900-check-12-scratch-trial-c2` |
| C3: reads the list again from the job read's answer, before the check that the screen is still open and before a first list was read | **11 fails** (`expected [ 's1', 's1' ] to deeply equal [ 's1' ]`) and **9 fails**; 11 passed | `fr900-check-13-scratch-trial-c3` |

Trial A matters most. The service keeps a finished job, with its result files, while it runs, up to the newest 200 finished jobs (`apps/library-service/src/transcriptions.ts:55`, `:119–123`, `:430`, `:506–509`; `apps/library-service/src/routes/transcription.ts:29–35`). So every later opening of that source sees `done` with result files as the first job state. A repair that refreshed and chose the job's version on every such state would move the screen from a person's newer edit to the machine version at every opening. Tests 8, 9 and 10 exist to stop that.

Using the helper with a scratch folder in place of a checkout is my reading of the rules (throw-away probes belong in scratch; every test run goes through the helper). If the coordinator reads the rules otherwise, this section can be set aside: nothing in the checkout or in sections 4–7 depends on it.

## 9. How sure I am, and what remains unverified

Sure, because runs showed it:
- In jsdom, with the project's mocked HTTP service, at `e8beedbf`, the fault shows every time, in both orders of arrival. Opening the screen again shows the new version.
- The tests are consistent with a repair: under trial B all 13 pass.

Read in the code, not run:
- The mechanism in section 3, and the service facts in sections 7 and 8.

Not verified:
- The real app with the real service and worker. There the fault needs a narrow timing: the version list is answered before the run's files are stored, and both the first answer of the job's state and the opening of the event stream come after the run ended. How often a person meets that, I cannot say.
- Whether this is what happened in the owner's Check A, anything on a Mac, and anything with real speech recognition.
- A `done` state read from the journal after a restart, which carries no result files (R1063's case). The tests do not cover it.
- The guards wait a fixed 500 ms for the screen to react before they look. On a very slow machine a careless repair could react later than that and a guard could pass wrongly. A guard cannot fail wrongly for that reason.
- That test 3 would catch a half repair (one that handles only "list first"). That is argued from the code; no trial change failed test 3.

## 10. For the coordinator to decide

1. **The owner's choice shapes tests 2 and 3.** As the brief asks, they assert that the new version is chosen and shown when nothing is unsaved and nothing was chosen by hand. If the owner chooses that a new version is only listed, the last assertions of tests 2 and 3 change (the chosen version and the late cue's text). Test 1 and the "offered" assertion of test 2 hold under either choice.
2. **The readiness sentence.** The entry counts "without a readiness notice" as part of the fault and says "Keep the wording unchanged". No test here requires or forbids the existing sentence for a job first seen as done. If the owner wants it, one assertion can be added with the repair.
3. **Tests beyond the brief's literal sequence.** Test 3 and guard 9 (the other order of arrival) and the four controls (4, 5, 7, 13) go further than the sequence the brief describes. They can be dropped. I would keep 3 and 9: trial C3 passes tests 1 and 2 and still fails 9.
4. **Noticed, separate from FR-900: the readiness sentence can show beside the lock sentence.** The notice region (lines 890–892) is not hidden while the project is locked. When a run the screen saw going ends and the list read that follows is refused for a lock, today's screen shows the lock sentence and, below it, "The new transcript is ready (2 segments are flagged for review). It is shown below.", with nothing shown below. A scratch-only test on the unchanged copy confirmed it (log `fr900-check-14-scratch-notice-while-locked`, 1 passed). In the real service this needs the lock to fall between the job's last event and the list read, which is a short moment. It may deserve its own list entry.
5. **Noticed: no committed test covered the sentence ending "It is listed under Version."** (lines 337 and 690) before this file. Control 7 now does.

## 11. The smallest repair I would expect

In the effect that reacts to the job's state (`TranscriptViewer.tsx:669–695`), a job first seen as done would be treated like one the screen saw going when, and only when, a version list has been read that lacks at least one of the job's result files. The screen then makes the existing list read with the job's files (`loadVersions`, lines 313–354), once per job through the existing `told` memory, so that the session, request-order, lock, version and draft guards that read already carries apply unchanged. The comparison waits until a first list has been read, which covers both orders of arrival; a job whose files are all in the list causes no read and no change of version. Whether the existing readiness sentence is also shown in that case is the owner's choice, and no new wording is needed either way. A `done` state from the journal after a restart has no result files and is left as it is (R1063's case). As far as I can see the change stays inside one effect of one screen and reuses the lock handling of the list read without altering it; whether that counts as touching lock behaviour, and so which process applies, is the coordinator's call.

## 12. Commits, files and logs

Commits on `wip/fr900-failing-check` (each ends with the two trailer lines; none pushed):
- `d3ded108ec77cb353091a24c021bbb1b9baa50b6` test(ui): show the transcript screen keeps an older version when a job is first seen as done (FR-900)
- `19e366a5b1e88346180243c6b5864685b34b434f` test(ui): guard what a second read of the version list must leave alone (FR-900)
- `51cce579386b97b787d2bfb2bdd8cacb1206a78d` test(ui): guard a later edit when the job's state arrives before the version list (FR-900)

File changed in the checkout (the only one; `git diff e8beedbf --name-status` shows one added file, and the working tree is clean):
- `the probe checkout/packages/ui/src/screens/TranscriptViewer.firstStatusDone.test.tsx`

Logs, all in `session logs: `:
- In the checkout: `fr900-check-01-red.log`, `fr900-check-02-typecheck.log`, `fr900-check-03-guards.log`, `fr900-check-04-guards-controls.log`, `fr900-check-05-typecheck.log`, `fr900-check-06-all.log`, `fr900-check-07-typecheck.log`.
- In the scratch copy: `fr900-check-08-scratch-baseline.log`, `fr900-check-09-scratch-trial-b.log`, `fr900-check-10-scratch-trial-a.log`, `fr900-check-11-scratch-trial-c1.log`, `fr900-check-12-scratch-trial-c2.log`, `fr900-check-13-scratch-trial-c3.log`, `fr900-check-14-scratch-notice-while-locked.log`.

Scratch files I made, all in `session scratch: `:
- `trial-a.diff`, `trial-b.diff`, `trial-c1.diff`, `trial-c2.diff`, `trial-c3.diff` (the trial changes of section 8, against `TranscriptViewer.pristine.tsx`, a copy of the unchanged screen);
- `run-04.tail`, `run-06.tail` and `run-08.tail` to `run-14.tail` (the helper's printed last lines; for those runs I read the log files themselves).

Rules: no command was refused. Nothing was run outside the helper. No network was used. No new words on a screen, no new dependency, no change to configuration. This report is the only file I wrote under the project records folder.
