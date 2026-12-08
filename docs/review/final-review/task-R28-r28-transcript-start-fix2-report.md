# r28-transcript-start, second fix round (section 6): report

Head after the round: e4dd6af (on 95b67f3). One commit, tests only. No product line changed.

## C1
- Test: "R28 C1: the bound does not cancel the tools request: with a read that rejects when aborted, the answer after the bound still moves the list" (in the FR-862 describe of packages/ui/src/screens/TranscriptViewer.test.tsx, with a small helper `abortable` whose catalogue rejects when its signal aborts, as the real one does).
- Passes on the code as it stands (log /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28/r28-transcript-start-fix2-1.log).
- Under N2 (the bound's timer also calls ac.abort(), in useSpeechModelsRead): fails at "expected true to be false" (the signal was aborted). Log /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28/r28-transcript-start-fix2-2-N2.log. Mutation undone with git checkout.

## C2
- Test: "R28 C2: leaving the screen before the bound clears every timer set for the bound". It spies on setTimeout and clearTimeout, uses a distinctive bound (987654 ms), unmounts before it, and expects every timer set with that delay to have been cleared.
- Fake timers were not used: the screen's tests wait on real service answers, and switching clocks in this describe would need other changes. The spy form is the one the closing check's probe used. Say so if the coordinator wants the other form.
- Passes on the real code (log fix2-1). Under N6 (clearTimeout(bound) dropped from the clean-up): fails at "expected false to be true". Log /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28/r28-transcript-start-fix2-3-N6.log. Undone.

## Product lines changed
None.

## Checks
- Type check: exit 0, no output (log /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28/r28-transcript-start-fix2-tsc.log).
- screens/TranscriptViewer.test.tsx: 108/108 passed, 20.3 s, slowest test 2106 ms ("after the event stream drops, the job's state is read again, so a run that ended meanwhile is not missed"). Log /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28/r28-transcript-start-fix2-4.log. No time-out.
- No other test file imports a changed file (only the one test file changed), so no other run.

## Stopped
Nothing.

## Worktree
git status --short is empty.
