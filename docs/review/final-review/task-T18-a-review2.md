# Round 18, batch A — second look at the fix round (d110303..4f7de2e)

Worktree `.claude/worktrees/kg-1`, branch `t18-a-ui`. Every probe and mutation was restored, and `git status --short` is empty.

## Verdict: READY

Every earlier finding is closed. The WebKit silence after "Try the recording again" is NOT new: build 17 shows it the same way. It is a separate, pre-existing fault and should be listed as its own item.

## Earlier findings

| Finding | State | How I know |
|---|---|---|
| **I1** keep-alive connections never proved themselves | **Closed** | See the I1 section below. |
| **M1** offer for any `UNAVAILABLE` untested | **Closed** | Mutation "offer for any `UNAVAILABLE`": 3 tests fail (`ToolsSetup.test.tsx` FR-774 `it.each`). |
| **M2** double-press guard unproved | **Closed** | Guard removed: "the reset is confirmed…" fails (2 requests). |
| **M3** two alerts | **Closed** | One alert, through `SavedSwitch` `errorMore` (`SavedSwitch.tsx:139-146`). Governance passes no `errorMore`, so it is unchanged (79/79). |
| **M4** reset re-reads only | Accepted as ruled | — |
| **M5** `errorText` lead | Listed as FR-779 | Untouched, as ruled. |
| **M6** video overlay leaves the box; button needs scrolling | **Closed, by reading and the implementer's run** | See the FR-775 section below. |
| **M7** audio not proved | **Closed, by reading** | Same reason. |

### I1, in detail
- **My keep-alive probe**, re-run on Capture: real timers, a 300 ms limit, each connection held 800 ms with a keep-alive every 100 ms, then dropped, four times. It now re-opens a 5th time with no notice.
- **Its twin on the run step** (`ImportWizard.firstReads.test.tsx`, the same shape): passes on 4f7de2e. With d110303's `StepRun.tsx` it fails, so the probe is real.
- **Mutation:** the stayed-open proof put out of reach. The restored M4 test and the "held open past the limit" test both fail.
- **What the proof measures:** it counts from the OPEN (`openedAt = Date.now()` in `onOpen`; `Capture.tsx:694/717`, `StepRun.tsx:103/126`), not from the last event. The limit is the screen's existing `streamQuietMs` (default 60 s), and Vitest's fake timers fake `Date`.
- **M4 against build 17, line by line:** build 17's body was `setup()`, then four times `closeStreams()` and a wait for one stream, then no notice. The new body is the same, except that each stream is first held open for `STREAM_QUIET_TIMEOUT_MS` with keep-alives at 25 s and 50 s, under a fake clock. Its assertions are unchanged, and so is its meaning: "a reconnection that works", read as R707 defines it. The added test (`Capture.test.tsx:692`) keeps the other side: drops at 50 s end in the notice after exactly 3 opens.

### M6 and M7, in detail
- I could not re-run the old-CSS check of the NEW scenario: my two browser runs went to the WebKit question.
- The old scenario's position check is unchanged in `phases()`, and in round 1 it failed on 765e02b's CSS (chromium and webkit).
- The new in-box and visibility checks (`givenUpProblems`, `e2e/capture.spec.ts` ≈496) are strict. They check the words and the button against the box, `elementFromPoint` at the button's centre, and focus.
- My round-1 probe already showed that d110303's CSS fails them at large text (button and words outside the video box).
- The implementer reports 4 failed before / 4 passed after. I did not repeat that run.

## Does a dead service get retried for ever?
- **Open and close at once:** no. It is never proved, so the notice comes after 3 tries.
- **A service that accepts a stream and then stays silent:** this was already "proved" under R659, and the case is unchanged. The client gives up at 60 s, the connection counts as proved, and the screen re-opens it: one connection a minute, for ever, with no notice.
- **What the person sees in that case:** no progress, and after each drop the queues' existing "may not show its latest state" gap marks. There is no "Progress updates are not available right now".
- **A service that keeps sending keep-alives but publishes nothing** cannot be told apart from an idle healthy one by any client rule.
- **My view:** acceptable. The rate is low (not a hot loop), and the failure the rulings feared (open-and-close looping every 300 ms) stays closed. Not a finding.

## The WebKit question (independent answer)
Probe: a test beside the scenario, tickets NOT held, the given-up state reached, a press on "Try the recording again", 8 s of waiting, then the element's events and state logged. It ran once on 4f7de2e and once on 765e02b's player and CSS.

**(a) Not new.**
- On build 17's player and CSS, WebKit behaves the same.
- The 4f7de2e run, for comparison:
  - after the press, WebKit asked for 3 tickets;
  - the last load gave `loadstart`, `progress`, `stalled`, and then nothing: no `error`, `networkState` 2 (loading), `readyState` 0;
  - the player's words were empty and there was no button.
- Build 17's run: WebKit asked for 2 tickets after the press and showed the same `stalled`-then-nothing end.
- The player's logic is identical between the two commits; only the markup around its words changed. The overlay's `display: none` and the pinned button play no part: the video element itself never reports the failure.

**(b) What the person is left with:**
- **WebKit:** the recording's box with its native controls; no words, no button, no alert. Play does nothing useful. The only way out is to leave and open the transcript again.
- **Chromium:** each of the 3 loads after the press ends in `error` (code 4); the player gives up again with its alert and "Try the recording again", as designed.

**(c) Cause, by reading:**
- `MediaTicketPlayer.tsx` learns of a failure only through the element's `error` event (`:225`, `onError`). After `attach` it sets `phase: "ready"` (`:221`) and waits.
- It has no watchdog for a load that never errors and never reaches `loadedmetadata`. A `stalled` or `suspend` with `readyState` 0 is ignored.
- WebKit's media loader in the test browser, which is GTK/GStreamer and handles the fake 1.4 kB "mp4" this way, sometimes stalls instead of failing.
- Whether macOS WebKit (AVFoundation) does the same with a broken file is unknown.
- **Smallest fix (its own item, not this batch):** after `el.src` is set, if no `loadedmetadata` and no `error` arrive within a limit, treat it as a failure through the same `onError` path. Tests: a fake element that only fires `stalled`.
- **Severity: Important as its own listed item, pre-existing.** It is not a fault of this batch.

## New findings
**Minor 1 — the alert's sentence can be cut off with no visible cue on a Mac.**
- Where: `TranscriptViewer.css` (`.ao-tx__player-note p { overflow-y: auto; min-height: 0 }`).
- At 420 px and 150% text, the given-up sentence scrolls inside a `<p>`. On a Mac, overlay scrollbars give no cue. In WebKit, a scrollable `<p>` cannot be focused, so a keyboard-only person cannot scroll it.
- The button, which is the action, is always in view, and a screen reader reads the whole alert. So the harm is that the visible sentence is cut.
- Smallest fix: `tabindex="0"` on the sentence when it overflows, or accept it.

Runs:
- `Capture.test.tsx`: 114 passed.
- `ImportWizard.firstReads.test.tsx`: 20 passed.
- `ToolsSetup.test.tsx`: 48 passed.
- `GovernanceSettings.test.tsx`: 79 passed.
- `TranscriptViewer.test.tsx`: 66 passed.
- `lint:css` and `lint:colours`: clean.
- Browser: the probe twice (4f7de2e, then 765e02b's player and CSS); 2 passed each.

## What only a real Mac can show
- Whether the stall after "Try the recording again" happens with AVFoundation.
- The video overlay over macOS's inline controls.
- Overlay scrollbars in the sentence.
- VoiceOver reading the one FR-774 alert, and the player's alert.
