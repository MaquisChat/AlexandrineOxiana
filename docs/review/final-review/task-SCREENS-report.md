# Report: screens work for build 27 (branch r27-screens, worktree fr-832)

## What changed
- Library.tsx: `openFromTable` replaces `setOpenSource` as the table's `onOpen`. A click on the title of the source already open bumps `titleClicks`; any other id opens as before. The counter goes to the panel as `readAgain`.
- SourceDetail.tsx: new prop `readAgain`. When it changes and the "Edit details" form is not open, the panel's existing `reloads` counter is bumped, so the record is read again. With the form open nothing is read.
- TranscriptViewer.tsx: new `endedModel` state. When the run the list was following leaves the queued/running/cancelled states (same job id), its model is kept. Order: person's pick, running or waiting run, ended run, starting model.
- FR-852 point 2 NOT built (see below).

## Tests (4 new, 2 files)
Library.titleClick.test.tsx (new):
1. second click on the open title reads again and shows the new state. Red before (1 read, not 2). Fails if `openFromTable`'s bump, the `readAgain` prop, or the effect bumping `reloads` is removed.
2. with the form open, the click reads nothing and typed words stay. Passed before too (pins "as today"); fails if the `editingRef` guard is removed.
TranscriptViewer.test.tsx, inside the FR-847 describe, new "FR-852 point 1" group:
3. list stays on the ended run's model. Red before (medium, not tiny). Fails if the `endedModel` line in the order or the effect setting it is removed.
4. the person's pick after the end wins. Guard; fails if `endedModel` were placed before `chosenModel`.
5. a run already ended before the screen opened does not move the list. Guard; fails if the effect set `endedModel` without having seen the run pending.
(Five tests added in all; Library.titleClick has 2, TranscriptViewer 3.)
Red logs: scratchpad b27/SCREENS-1-red.log and SCREENS-2-red.log.

## Results
- Library.titleClick.test.tsx: 2 passed, 4.9 s, slowest test 1663 ms file total (first test).
- TranscriptViewer.test.tsx: 89 passed, 14 s, slowest file-level 12.4 s total; slowest single test not separated.
- SourceDetail.test.tsx: 50 passed, 7.6 s. Library.test.tsx: 61 passed, 19.9 s.
- Whole @ao/ui folder: 145 files, 3341 tests passed, 318 s (log SCREENS-all.log). It ran before a type-only fix in TranscriptViewer.tsx (`useRef(undefined)`); TranscriptViewer.test.tsx was rerun after it: 89 passed.
- Typecheck @ao/ui: clean (after that fix).

## Deviations
- The SourceDetail prop `readAgain` was added (the rulings did not name how the panel is told).
- FR-852 point 2 not built.

## Not built, and why
FR-852 point 2: the header's "Transcribing recordings" line is built only from `job.progress` events on the screen's stream; there is no read of it to repeat after a lock. The only change would be to clear the list on lock, which is not a read and could hide a job of another project. Nothing built.

## Uncertain
- A run that ends is detected by the job state on this screen; if the end event is missed and the job is read only later, it is still detected (job id same). A job that finishes between two screens is not counted, as ruled.
- No migration; no sentence added or changed.

## Worktree
git status --short is empty after the commit.
