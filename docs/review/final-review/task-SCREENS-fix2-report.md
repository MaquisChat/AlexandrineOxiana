# Screens fix 2 (r27-screens, worktree fr-832): report

Head 18a4b03 (one commit on fcddfd6). Tests only: no product line changed, no comment line changed. Only
packages/ui/src/screens/TranscriptViewer.test.tsx changed. Logs are in
/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/b27/, named SCREENS-fix2-*.log.

## Ruled points (all in the FR-852 block of TranscriptViewer.test.tsx)

| Point | Test | Asserts | Mutation, log, failing assertion |
|---|---|---|---|
| QA PA | a second run on another model after the first ended shows the second run's model, during it and after it | list shows large-v3 while the second run runs and after its end; an option spy sees only large-v3 across its start and end | O2 (order chosenModel ?? endedModel ?? runModel), SCREENS-fix2-O2.log: expected 'tiny' to be 'large-v3' |
| QA PB | a person's Stop keeps the list on the run's model | after a cancelled end the list is tiny; the spy saw only tiny | O3 (ended model kept only after "done"), SCREENS-fix2-O3.log: expected 'medium' to be 'tiny' |
| QA PB2 | a failed run keeps the list on the run's model | same, for a failed run | O3, same log: expected 'medium' to be 'tiny' |
| QA PC | a pick made before a run that was started elsewhere stays during the run and after its end | "small" picked, then a run on tiny: small during and after | O5 (pick cleared at the end), SCREENS-fix2-O5.log: expected 'tiny' to be 'small' |
| QB G-2 | the existing test "a run that had already ended before the screen opened does not move the list", changed | waits for the alert that shows the ended job's failure sentence (on the screen), then asserts medium once | O7 (ended model taken from a job already ended when nothing is followed), SCREENS-fix2-O7.log: expected 'tiny' to be 'medium' |
| QB G-3 | a pending run replaced directly by another pending run on another model keeps the second run's model after its end | list moves to large-v3 on the replacement and stays there after its end | O4 (setFollowed only when nothing is followed), SCREENS-fix2-O4.log: expected 'medium' to be 'large-v3' |

All five mutations were applied alone in TranscriptViewer.tsx and restored with git checkout. Each failure was an
assertion. Added helpers inside the block: later, DONE, spy (same option spy as the existing test, which is untouched),
noStop.

## Product lines changed
None.

## Test results (each alone)
- TranscriptViewer.test.tsx: 96 passed (was 91), 13.15 s; slowest "after the event stream drops, the job's state is read again, so a run that ended meanwhile is not missed", 2104 ms. Log SCREENS-fix2-tv.log.
- Library.titleClick.test.tsx: 4 passed, 4.43 s; slowest "with the Edit details form open, the click reads nothing and the typed words stay", 628 ms. Log SCREENS-fix2-lib.log.
- @ao/ui typecheck: exit 0 (SCREENS-fix2-typecheck.log).
- Whole @ao/ui folder: 145 files, 3350 tests passed, 309 s (SCREENS-fix2-all.log).

## Not done
Nothing ruled was left undone.

## Uncertain
- G-2: a done job shows nothing on the screen once read, so to wait for something on the screen I changed the job of that test from a done run to a failed run with an error (updatedAt newer than the versions), whose sentence shows as an alert. The scenario (a run already ended when the screen opens) and the mutation O7 are the same. The test's name is unchanged. I did not run the old done-job form against O7 again.
- Testing tools in the O4 run: the failure was at the model assertion after the replacement or after the end; either is an assertion of the named test.

git status --short: empty.
