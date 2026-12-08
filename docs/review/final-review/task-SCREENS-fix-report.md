# Fix report: screens (branch r27-screens, worktree fr-832), head fcddfd6

Logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/b27/`, named `SCREENS-fix-*.log`.

## Q3 / S-2 (product mend, test first)
- Test (TranscriptViewer.test.tsx): "when the run ends the list is set to the run's model and never to the starting model in between". It records every option the Speech model list is set to (a spy on `selected` of the options of that list) across the end of a run and expects only "tiny". At 1e94099 it failed: `Set{'medium','tiny'}` (SCREENS-fix-1-red.log). After the mend it passes (SCREENS-fix-1-green.log).
- Product change, in words: in TranscriptViewer.tsx the run being followed is kept in state, and the ended run's model is worked out while rendering (React throws that render away and runs again at once) instead of in an effect after the commit. The order is unchanged. No sentence changed.

## S-1 (three guards)
- Library.titleClick "a title click made while the form is open is not replayed when the form closes": open, Edit details, click title, Cancel, change the record, click title again, expect exactly 2 reads. Caught: a mutation that holds the click and replays it when the form closes (M3b), and the guard removed (M2).
- Library.titleClick "clicking the title of another source opens it and reads it exactly once": reads recorded by source id; s1 once, s2 once. Caught: every title click bumps `readAgain`, including opening another source (M9).
- TranscriptViewer "a newer run with another job id that has already ended does not give the list the first run's model". Caught: the job-id test removed from the end detection (M8). Failed on the mutation, passes on the head.
- The existing "with the Edit details form open" test keeps its read count and typed-words assertions, and now also closes the form with Cancel and expects still 1 read. Caught by M2 and M3b.

## S-3 (no fixed waits)
- The 50 ms wait in the Library test and the 20 ms wait in "a run that had already ended before the screen opened" are gone. The latter waits for `svc.log.jobReads > 0`, then for the list to read "medium". Caught: ended model set from any ended job without a run seen pending (M7b), which fails it.
- The new test names say what they check.

## Mutations, each restored with git checkout
| Id | Mutation | Caught by |
|---|---|---|
| M2 | editing guard removed | titleClick form test, held-click test |
| M3b | click held while editing, replayed on close | titleClick form test, held-click test |
| M9 | opening another source also bumps `readAgain` | other-source test |
| M8 | job-id check removed | newer-run-other-id test |
| M7b | ended model taken from any ended job | already-ended-before-opening test |
| (base) | effect instead of render | the "never the starting model" test, red at 1e94099 |
A first, cruder M7 (set state in render every time) looped and failed five tests; I redid it as M7b.

## Results (each file alone, foreground, nice 10)
- Library.titleClick.test.tsx: 4 passed, about 2.5 s; slowest "with the Edit details form open..." 723 ms.
- TranscriptViewer.test.tsx: 91 passed, 13.9 s; slowest "after the event stream drops, the job's state is read again..." 2110 ms.
- SourceDetail.test.tsx: 50 passed, 6.8 s; slowest 328 ms.
- Library.test.tsx: 61 passed, 18.5 s; slowest "D8: while the index is rebuilt..." 2092 ms.
- Whole @ao/ui folder: 145 files, 3345 tests passed, 313.9 s (SCREENS-fix-all.log).
- `pnpm --filter @ao/ui typecheck`: clean (SCREENS-fix-typecheck.log).

## Commits
Two commits on r27-screens, each ending with the two trailer lines. Nothing pushed.

## Not done
Nothing ruled is left out. FR-852 point 2 stays unbuilt as ruled (Q1).

## Uncertain
- The spy depends on React setting `option.selected` when the list's value changes; it records values, and the test asserts the list was set at all, so a change in React's way would fail it loudly rather than pass silently.
- Product code now sets state during render (the documented pattern); behaviour in the app was not run by hand.

## git status --short
Empty.
