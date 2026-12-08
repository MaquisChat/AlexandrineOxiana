# R28 branch `r28-transcript-start` (FR-862): fix report on the coordinator's rulings

Worktree `.claude/worktrees/fr-834`, branch `r28-transcript-start`. Before: e8a68d6. After: 95b67f3. Two commits:
42d9799 (tests only, F1 and F2) and 95b67f3 (F5, product change with its tests). Nothing pushed. No words a person
sees were added or changed. Logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28/`.

## Points ruled Taken

### F1 (test only)
- Test: "R28 F1: a refusal of another kind (the rules forbid it) stays when the list moves to tiny, an installed model",
  in `packages/ui/src/screens/TranscriptViewer.test.tsx`, block "FR-862: …". Tools with tiny and medium installed; the
  start is refused 403 POLICY_DENIED; the line shows; the list moves to tiny; the line is still there.
- Seen failing first under the review's mutation M8 (the condition written as `transcribeFailure && refusedModel !== model && …`):
  an assertion failure (`.toMatch() expects to receive a string, but got undefined`: the line was cleared at once,
  because medium is installed). Log `r28-transcript-start-fix-3-M8.log`. Mutation undone with `git checkout --`; the
  test then passed (`r28-transcript-start-fix-5.log`).
- A first try (`r28-transcript-start-fix-1-M8.log`) used a different spelling of the mutation (the guard simply dropped,
  so the clear ran on every render); that one crashes React with "Too many re-renders" rather than failing an
  assertion, so I re-ran with the review's exact mutation. Run 2 (`-2-M8.log`) failed through `findByRole`; I then
  wrote the check as a `waitFor(expect …)` so the failure is a plain assertion (run 3).
- Product code changed: no.

### F2 (test only)
- Test: "R28 F2: a tools answer without a tools list settles the read: the button is enabled and the list shows medium",
  same file and block. The catalogue answers `{}`.
- Seen failing first under mutation M5 (in `useSpeechModelsRead`, the settle moved after the `Array.isArray(r.tools)`
  check): `expected true to be false` (the button stayed disabled). Log `r28-transcript-start-fix-4-M5.log`. Mutation
  undone; the test passed (`-5.log`).
- Product code changed: no.

### F5 (product change)
- Tests, same file and block:
  - "R28 F5: a tools read that never answers holds the button only until the first-read bound; then it is enabled and
    the list shows medium" (bound 1500 ms through the `firstReadMs` prop: disabled when the transcript shows, enabled
    after the bound, list "medium").
  - "R28 F5: a tools answer that comes after the bound still moves the list to the installed model and marks the others"
    (enabled after the bound with "medium"; then the answer: tiny installed, medium not; the list shows tiny, the medium
    option is marked "(not installed)", the button stays enabled).
- Seen failing first against the code as it stood: both failed with `expected true to be false` (the button stayed
  off). Log `r28-transcript-start-fix-6-F5-red.log`. After the change both passed (`-7-F5-green.log`).
- Product code changed: yes.
  - `packages/ui/src/components/MissingToolNotice.tsx`, `useSpeechModelsRead`: a new optional argument `pendingMs`.
    When given, a timer set with it marks the read settled (so `pending` turns false) if nothing has come by then;
    the request is NOT cancelled, so a later answer still fills `installed`. The timer is cleared when the effect is
    cleaned up; `pendingMs` joined the effect's dependencies. Without the argument (the Capture screen through
    `useSpeechModels`) nothing changes.
  - `packages/ui/src/screens/TranscriptViewer.tsx`, `Viewer`: passes the screen's existing `firstReadMs` (default
    `FIRST_READ_TIMEOUT_MS`, 20 seconds, the bound its other first reads use) to `useSpeechModelsRead`. That prop is the
    test seam used.

## Points not built
F3 (not in scope), F4 (accepted), F6 (accepted): nothing done, as ruled. No point was stopped.

## Checks
- Type check: `npx tsc --noEmit -p packages/ui`, exit 0, no output (`r28-transcript-start-fix-tsc-1.log`).
- Test files, each run alone in the foreground at `nice -n 10`, on the final code (the same tree as 95b67f3):

| File | Passed | Duration | Slowest test |
|---|---|---|---|
| `screens/TranscriptViewer.test.tsx` (log `-8-tv`) | 106/106 | 19.8 s | 2142 ms, "after the event stream drops, the job's state is read again, so a run that ended meanwhile is not missed" |
| `screens/TranscriptViewer.firstReads.test.tsx` (`-9-fr`) | 12/12 | 11.8 s | 3067 ms, "a stream that has opened is never dropped by the limit, however long it stays quiet" |
| `screens/transcriptModel.test.ts` (`-10-tm`, `-12-tm`) | 5/5 | 1.0 s | 3 ms, "names every flag the worker can produce in words, and an unknown flag safely" |
| `components/MissingToolNotice.test.tsx` (`-11-mtn`, `-13-mtn`) | 11/11 | 0.3 s of tests | 173 ms, "names the tool in a plain sentence and links to the tools screen" |
| `components/MissingToolNotice.hookups.test.tsx` (`-14-hook`) | 9/9 | 1.1 s of tests | 304 ms, "a speech model that is not installed is named, with a link to install it (no raw id)" |
| `components/MissingToolNotice.capture.test.tsx` (`-15-mcap`) | 4/4 | 0.8 s of tests | 336 ms, "its capture tools section links to the optional tools screen" |
| `routes/tools.test.tsx` (`-16-tools`) | 10/10 | 2.1 s of tests | 416 ms, "reaching the Optional tools screen from the banner (Choose tools…, then a download) is an answer" |
| `screens/Capture.test.tsx` (`-17-cap`) | 114/114 | 44.8 s of tests | 2390 ms, FR-772 "connections held open past the quiet limit … each is opened again" |
| `screens/Capture.firstReads.test.tsx` (`-18-capfr`) | 15/15 | 10.9 s of tests | 2506 ms, "R641 D2: a stream that opens and then delivers nothing for `streamQuietMs` …" |
| `dialogs.r145.test.tsx` (`-19-dlg`) | 42/42 | 14.1 s of tests | 1012 ms, "focus on open, Tab and Shift+Tab, Escape and the close control" |

The files 13 to 19 ran with the JSON reporter (`.json` beside each log) so that every test's time could be read.
No test timed out.

## Worktree
`git status --short` is empty. Head 95b67f3.

## Uncertain
- During one check I piped a `grep` into `head`, against the standing rule; it only shortened what I read of a log.
- F1's test fails under M8 at the step "the line shows" (the clear runs at once since medium is installed), not at
  the step after the move. It is still an assertion failure caused by the mutation.
- The two F5 tests wait for a 1500 ms bound each, so each takes about 1.5 s.
