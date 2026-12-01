# Round 18, batch A — review (FR-772, FR-774, FR-775)

Worktree `.claude/worktrees/kg-1`, branch `t18-a-ui`, range `765e02b..d110303`. `git status --short` empty at the end; every probe and mutation was restored.

## Verdict: READY WITH FIXES

One Important (FR-772), seven Minors. FR-774 and FR-775 hold as built. I agree with both points the coordinator accepted: (1) the offer beside a refused save, because the service's GET answers the default; (2) the refused save showing only the service's own sentence.

## Important

**I1 — FR-772: against the real service, a connection that works never proves itself unless capture or download work is running. Three drops over the screen's life now end in "Progress updates are not available right now". The M4 test was changed so that it no longer catches this.**
- Where: `packages/ui/src/screens/Capture.tsx:710`.
- What happens: `proved` is set only by `opened && isNoAnswerInTime(err)`, which means the client gave up at its quiet limit. But the service writes `: keep-alive` every 25 s (`apps/library-service/src/routes/libraries.ts`, the `/events` route). The client resets its quiet timer on every piece of the stream, keep-alives included (`api/client.ts:462`), and the quiet limit is 60 s. So against the real service the quiet limit is never reached. A stream that stays open for hours on an idle project, with keep-alives only, then drops (sleep and wake, R99's slow-client drop, a restart) counts as a failed try. The count is never cleared between such drops, so the third one shows the notice although every reconnection worked.
- How I know: a probe in `Capture.test.tsx` with `streamQuietMs: 300`. Each connection stayed open 800 ms with a keep-alive every 100 ms, then closed. The screen gave up after the third connection: no 4th `/events` (expected 4, got 3).
- The changed test: `Capture.test.tsx:611` "keeps reconnecting over the screen's life when each reconnection works (review M4)" now sends a `capture.progress` of P1 before each close. That hides the case M4 protected. The report's reason ("an open-and-close with nothing on it must not work") is true for a stream that closes AT ONCE, not for one that lived for a long time.
- Smallest fix: R659's "open … to the silence limit" read as time. Note `openedAt` in `onOpen`, and set `proved = true` when the connection ended at least `streamQuietMs` after it opened (keep the quiet-limit branch). Then restore M4's original body, with each connection held open past a small `streamQuietMs` with keep-alives before it is closed. The test must fail without the fix.
- The same latent fault is in `screens/import/StepRun.tsx:116-124` (accepted in R660). It matters less there because progress events flow during a run. Rule whether to mend it too.

## Minor

1. **FR-774: no test that the offer is ONLY for `UNAVAILABLE` + `background`.**
   - Mutation: `backgroundUnreadable` checks `e.code === "UNAVAILABLE"` only, without the reason. `ToolsSetup.test.tsx` still passes 45/45.
   - An unreachable service is also `UNAVAILABLE` (status 0, `firstRead.ts:60`), so that mutation would offer a reset for a network failure.
   - The code is right as written (reason checked; a 500 is caught by the existing tests).
   - Fix: one test with a refused save that is unreachable, or a 503 with another or no reason: no offer.
2. **FR-774: the double-press guard is not proved.**
   - Mutation: removing `if (resetNow.current) return; resetNow.current = true;` (`ToolsSetup.tsx:139-140`). The three FR-774 tests still pass.
   - Why: `userEvent.dblClick` reaches a button that is already disabled by `busy`.
   - Fix: two `fireEvent.click` in one `act`, as R113 tests elsewhere do.
3. **FR-774: two alerts at once that say nearly the same thing.**
   - `ToolsSetup.tsx:165-178`: SavedSwitch's alert "…could not be read, so it was not changed." and then the offer's alert "…could not be read, so no change can be saved. If this does not go away, reset it."
   - Both are announced. The appearance screen puts the refusal and the offer in ONE alert (`AppearanceSettings.tsx:526-540`).
   - Fix: either keep the offer as plain text with its button (no second `role="alert"`), or rule it acceptable.
4. **FR-774 shape:**
   - The appearance reset saves the refused change again afterwards. This reset only re-reads, so a person who switched it off must switch it off again. The dialog's text ("back to its default, on") is honest, so this is acceptable.
   - The status "…was reset." stays until a later refusal.
   - "keeping this Mac awake on this computer" reads heavily; it is in the appearance offer's shape.
   - No change needed unless the coordinator wants it.
5. **The old wrong lead elsewhere (asked; pre-existing, not this batch's).**
   - `errorText` (`packages/ui/src/api/library.ts:488-498`) leads every `UNAVAILABLE` with "The library service could not be reached." and appends `reason` verbatim when the message does not contain it.
   - So any 503 that carries the service's own settings-file sentence still reads "The library service could not be reached. <sentence> <reason word>" wherever it reaches `errorText`:
     - the reset failures of every Task 68 offer: `ToolsSetup.tsx:154` (new, same pattern), `AppearanceSettings.tsx:209` and `:354`, `ExtensionPairing.tsx:497`;
     - `SavedSwitch` for the Governance switch (`SavedSwitch.tsx:99`; the new Governance test shows exactly such an alert);
     - the import screens (`import/shared.tsx:59`, which has its own copy of the lead).
   - The project switch's PUT cannot really meet `background`, so on Governance this is theoretical. For `notices.json` (no reason) and `ResourceMissingError` (503) it is real wherever they are shown.
   - Severity Minor. Recommend listing it as an FR: `errorText` should not lead a 503 that has a message with the "could not be reached" lead, and should never append a bare `reason`.
6. **FR-775: video, large text in a narrow window.**
   - Probe: the scenario at 420 px wide with the root font at 200%. That is beyond the app's 150% maximum, but Cmd+ zoom can add to it.
   - At 1280 px and at 420 px with 100% text, the button is hit-testable and reachable: `elementFromPoint` returns the button, and focus is on it.
   - At 420 px with 200% text:
     - the alert's overlay covers the WHOLE video, including where the native controls are;
     - its bottom sits 18 px BELOW the video box (note 536–740 against video 520–722);
     - the sentence and button need 594 px inside a 202 px box, so "Try the recording again" can only be reached by scrolling inside it. On a Mac, overlay scrollbars give no cue.
   - Fix: a `min-height`/fallback, or move the failed state's button out of the scrolling box (e.g. the button first, or the overlay at full box height with the button pinned).
7. **FR-775: audio's 7rem strip has no browser proof.** The scenario covers only video. The strip scales with text, so at 1.5× a long sentence and the button scroll inside it, which is the same issue as Minor 6.

## Mutations and what the tests did
- FR-772, `tries = 0` put back in `onOpen`: all three new FR-772 tests fail (notice never comes).
- FR-772, "any event except `library.state` proves" (so another project's event proves): all three fail.
- FR-772, keep-alive probe (above): fails on the built code, showing I1.
- FR-774, offer for any refusal: 2 existing ToolsSetup tests fail. Offer for any `UNAVAILABLE`: nothing fails (Minor 1). No double-press guard: nothing fails (Minor 2).
- FR-775: `MediaTicketPlayer.tsx` and `TranscriptViewer.css` from 765e02b, run `-g FR-775`. Fails in chromium and webkit: during [708, 708], after 774, frames {708, 668, 774}. The rAF sampler did catch the unworded "ready" frames (668). With the built code it passed (2 passed, in the probe run).

## Runs
- `Capture.test.tsx`: 112 passed.
- `Capture.firstReads.test.tsx`: 15 passed.
- `ToolsSetup.test.tsx`: 45 passed.
- `GovernanceSettings.test.tsx`: 79 passed.
- `TranscriptViewer.test.tsx`: 66 passed. It is the player's only test file.
- e2e `capture.spec.ts -g FR-775`, twice:
  - old CSS: 2 failed;
  - built code with a layout probe: 2 passed.

## Checked and holding
- FR-772:
  - only `capture.progress` or `background.progress` of THIS project prove a connection;
  - `library.state`, other projects, keep-alive comments (skipped by the parser) and an opening alone do not;
  - a dead service at first connection, after "Reconnect" (`attempt`), after a project switch (`projectId` dep) or after a remount gets a fresh count and gives up after 3;
  - the effect's deps are stable, so no restart loop;
  - the timers are real (300 ms delay; `waitFor` 1 s), with comfortable margins.
- FR-774:
  - the body `{file:"background",confirm:true}` matches `settings-reset.ts`;
  - a stale save answer after a reset is dropped (SavedSwitch bumps `generation` at unmount, and `key` remounts it);
  - an answer after unmount is dropped (`live`);
  - focus goes to the heading after success and back to the opener on Cancel;
  - Governance passes neither prop, so its behaviour is unchanged.
- FR-775:
  - tokens only (`--bg`, `--line`, `--space-2`);
  - the alert appears in the same commit as its container (`:empty` stops matching), so it is not inserted hidden;
  - no sentence changed.

## What only a real Mac can show
- macOS WKWebView's inline video controls: in modern WebKit, fullscreen, picture-in-picture and volume sit in the top corners. Does the overlay ("Opening…", "Reconnecting…" while playing, the alert) cover them, and can they still be pressed?
- Overlay scrollbars in the note box: is there any cue that "Try the recording again" lies below?
- VoiceOver: is the given-up alert announced once, and are the FR-774 double alerts read twice?
- The look of the opaque overlay over the letterboxed video in both themes.
- Real sleep and wake: how often the event stream drops, which decides how often I1 shows in practice.
