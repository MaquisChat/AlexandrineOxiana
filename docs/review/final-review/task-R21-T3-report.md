# R21 T3 report: the notice says when the library's folder or the service stops answering (FR-786)

Worktree `.claude/worktrees/agent-aec5814627adb9fd4`, branch `r21-t3-folder-notice`, base 7a7125e, head **74c5fd0** (one commit). Not pushed.

## What was built
- **Shared type** `LibraryFolderView { lockWaiting: boolean }`: `packages/shared/src/api/sources.ts:234` (exported through the existing `export * from "./sources.js"`).
- **`libraryFolderOf(data)`**: `packages/ui/src/api/sourceWait.ts:34`. A `{ lockWaiting: boolean }` gives the view; anything else gives null. `LibraryFolderView` is re-exported there.
- **`SourceWaitNotice.tsx`** (`packages/ui/src/components/`):
  - Constants `L1_TEXT` (:65), `L1_LOCK_TEXT` (:68), `L2_TEXT` (:70) and `L2_AFTER_MS = STREAM_QUIET_TIMEOUT_MS` (:73).
  - A new prop `now?: () => number`, monotonic by default (`performance.now`). It is read through a ref (:157), so a new function on a re-render does not reopen the stream.
  - **Frames.**
    - `library.state` sets both the folder state (an absent key is read as null, :193) and the source wait. `open: false` clears the source wait only.
    - In `source.wait`, a `libraryFolder` key sets the folder state (:200), and a frame without `wait` now leaves the source wait as it was. Every round 20 path is otherwise unchanged.
  - **The L2 rule (R758 ruling 4, :180-241).**
    - "Last heard" is updated by `onOpen` and by every frame. Any frame also takes L2 away and resets the count.
    - A stream given up with `noAnswerInTime()` (`isNoAnswer`, :76) is a no-answer. Then the source wait is cleared as today, L1 stays, and the count goes up by one.
    - L2 is set when the count is ≥ 2 and `now − lastHeard ≥ streamQuietMs`.
    - Any other end (refused, ended, an HTTP error) clears everything (the wait, the folder, L2) and resets the count.
  - **What is shown** (:283-300): L2; otherwise L1, plus `" "` and the lock sentence when `lockWaiting`, with no button; otherwise round 20's N1/N2/N3, unchanged. Round 20's wait is kept underneath L1 and comes back with its button when the folder answers.
  - The region is always rendered, uses the same `ao-banner--warn` class (tokens only; no CSS changed) and never moves focus.

## Tests (each seen failing before the code, for the right reason: the constants missing or the sentence not shown)
In `SourceWaitNotice.test.tsx` (:634 onward), with two new helpers: `regionHistory()`, which records every text the region held, and `attemptsService()`, which answers GET /events per attempt with hang / fail / end / frames.
- "the sentences, word for word (R758 ruling 5)"
- "the library's folder not answering (library.state): L1 on any screen, no button; document.activeElement unchanged" (it.each over 3 screens)
- "lockWaiting: L1 and then the lock sentence"
- "L1 and a source wait together: L1 only, no Stop waiting; the folder answers: N1 back with its button"
- "a source.wait frame with only libraryFolder leaves the source wait as it was, and one with only wait leaves the folder as it was"
- "library.state open: false with libraryFolder: L1 stays; without it: cleared"
- "the quiet limit (R744 M3), amended" (it.each with L1 / with N1 only). After one no-answer: no L2, L1 still there (or empty), no button. The next attempt is not opened within its limit: L2. The third attempt opens and its library.state takes L2 away.
- "a stream not opened within its limit: L2 only once nothing has been heard for streamQuietMs; before that nothing is said". It uses the injected clock: two or more no-answers in a row with the clock still → the history is `[""]`. After the clock moves on a minute → L2. The stream then opens → `["", L2, ""]`.
- "a stream refused / ended clears everything as before, and starts the count again: no L2". The sequence is a no-answer, then the refusal or end, then one more no-answer, with the clock 10 minutes on. The history is `[L1, ""]`.
- `App.test.tsx:275` "L1 shows on the About screen" (above "Back to library", no button, focus kept). I did not run it before the code. Afterwards I checked that it fails with L1's rendering switched off: × at 5.7 s.

Mutation checks:
- L2 after one no-answer (`>= 1`): 4 of the new tests fail.
- The "nothing heard for streamQuietMs" condition dropped: the "not opened within its limit" test fails.
- Both were restored before the commit.

## Researcher-visible sentences, new
- L1: "The folder your library is kept in has not answered for more than 30 seconds. Until it answers, nothing can be saved in any project, and some screens may not load. If the library is on a network drive or an external disk, check that it is connected and can be reached; the app goes on by itself when the folder answers."
- Lock: "A project you locked is shown as locked, but its key stays in the app's memory until the folder answers or you quit the app."
- L2: "The app's library service has not answered for more than a minute. This can happen when the folder your library is kept in stops answering, for example on a network drive or an external disk that is no longer connected. Check that it is connected and can be reached; the app goes on by itself when it answers. If it does not, quit the app: quitting can then take up to a minute and a half, and a change that could not be finished is undone the next time the library is opened."

## Existing tests changed
None. Under ruling 4 the existing "the quiet limit (R744 M3)" test (:545) holds unchanged: after one no-answer the region is empty and the reopened stream brings the wait back. The amended behaviour has tests of its own (above), in place of changing it. Every other test of the file passes untouched.

## NEEDS A RULING
(none)

## Not as the plan expected (one line each)
- The client does not hand keep-alives to its caller (`client.ts` is not in T3's files). "Last heard" is therefore rebuilt exactly: at a quiet-limit give-up, the last piece (event or keep-alive) was heard `streamQuietMs` before, so `lastHeard = max(lastHeard, now − streamQuietMs)`. Whether the stream had opened is known from `onOpen`.
- L2 is decided when a no-answer happens, not by a timer. After a start or a refusal, two open-limit no-answers (about 42 s) are not yet a minute, so L2 comes with the next no-answer (about 64 s).
- "Last heard" starts at mount. The count resets on a frame, not on a stream that opens but sends nothing.
- If "Stop waiting" holds focus when L1 replaces it, round 20's R744 I1 rule moves focus to after the notice. This is not tested separately.
- While L1 or L2 shows, N3 and a failed-stop sentence are hidden. A failed-stop sentence for the same wait shows again when N1 returns.

## Runs (each alone, `nice -n 10`)
- `SourceWaitNotice.test.tsx`: 53 passed
- `App.test.tsx`: 18 passed
- `dialogs.r145`: 42
- `AppearanceProvider`: 14
- `reachability`: 3
- `pathFields.shell`: 5
- `YourLibrary`: 60
- `SearchSources`: 42
- `AppearanceSettings`: 26
- `NewProject.outcome`: 26
- `ExtensionPairing`: 72
- `AppearanceSettings.reset`: 12
- `ZoteroSync`: 62
- `routes/tools`: 10
- `api/client`: 46
- Typecheck: `@ao/shared` and `@ao/ui` clean.
- `lint:css` clean; `lint:colours` "ok: no hard-coded colours".
- `git status --short` is empty.
