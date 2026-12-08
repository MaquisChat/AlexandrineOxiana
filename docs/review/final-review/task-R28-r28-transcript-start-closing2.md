# Closing check 2: r28-transcript-start (head e4dd6af)

Verdict: CLOSED WITH NOTES

## Section 6 point by point

- C1 (N2 survives, stand-in ignores abort): done as ruled. A stand-in catalogue (`abortable`) rejects with an AbortError when its signal aborts, as the real client does. The test waits past the bound, checks the signal was not aborted, answers, and checks the list moved to "tiny" and "medium" reads "(not installed)". Test only.
- C2 (N6 survives, fake timers): done in a different form. The test uses spies on setTimeout and clearTimeout with a distinctive bound (987654), not fake timers. The ruling allowed leaving fake timers out only if they could not be used without changing other tests. The fixer did not try them. The same file already uses `vi.useFakeTimers({ toFake: ["setTimeout","clearTimeout","Date"] })` at two places (lines 788 and 1065), so fake timers may well be possible. The spy form does catch N6, so what a person sees is protected either way.
- N7: accepted by the ruling, nothing to do. The head/pipe note: noted, nothing to do.
- Nothing more than the ruled tests was added. The diff 95b67f3..HEAD is one file, `TranscriptViewer.test.tsx`, 42 added lines, no product line. No sentence, label or word that a person sees changed (the "(not installed)" text appears only in an assertion).

## Problems

- P1, small: C2 test uses spies, not the fake timers the ruling asked for; the fixer's claim that fake timers need other changes was not tried, and the file already uses fake timers elsewhere. Evidence: the diff, lines 788 and 1065 of the test file. Needs only a test (and only if the coordinator wants the fake-timer form; the test as written does fail under N6).

No other problems.

## Mutations

| Mutation (product file `packages/ui/src/components/MissingToolNotice.tsx`) | Result | Test | Log |
|---|---|---|---|
| N2: the bound's timer also calls `ac.abort()` | caught | R28 C1: the bound does not cancel the tools request... | r28-transcript-start-close2-N2.log |
| N6: `clearTimeout(bound)` removed from the clean-up | caught | R28 C2: leaving the screen before the bound clears every timer set for the bound | r28-transcript-start-close2-N6.log |

Each was the only failing test (1 failed, 107 passed). Both mutations were undone with git checkout.

## Reading the new tests

- C1 asserts what its name says: the signal stays unaborted after the bound, and the late answer moves the picker to "tiny" and marks "medium". It cannot pass under N2 (shown). It depends on real time: the bound is 1500 ms and it waits up to 5000 ms for the button, about 1.5 s per run, a wide margin.
- C2 asserts that every timer id created with the distinctive bound gets a clearTimeout call after unmount, and that at least one such timer existed. The distinctive value means other timers cannot satisfy it. It does not wait on real time (63 ms in the failing run). The spies are restored by the file's `vi.restoreAllMocks()` in afterEach (line 46), so they do not leak. It does not prove the timer was cleared before it fired, but it unmounts before the bound (987654 ms), so that holds.

## Test results

- `src/screens/TranscriptViewer.test.tsx` at e4dd6af: 1 file, 108 passed, 0 failed (exit 0), 19.1 s of tests. Slowest test: "after the event stream drops, the job's state is read again, so a run that ended meanwhile is not missed", 2120 ms. No test timed out. Log: r28-transcript-start-close2-base.log.
- Type check `npx tsc --noEmit -p packages/ui`: exit 0. Log: r28-transcript-start-close2-tsc.log.
- Logs are in /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28/.

## End state

Worktree status is empty and HEAD is still e4dd6af. I made no probe file and committed nothing.
