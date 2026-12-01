# Round 19, batch F — second look (fix round, R716)

Range `62e144a..d6ed8ac` (one commit). Worktree `.claude/worktrees/kg-1`. `git status --short` is empty at the end; every probe was removed.

## Verdict: READY

Every earlier finding is closed. There is one new Minor, and it is about the stated worst case; it does not block.

## Earlier findings

**I1 (ticket request with no limit): CLOSED.**
- The request now has the limit: `MediaTicketPlayer.tsx:308` (`readWithin(…, FIRST_READ_TIMEOUT_MS, asking.signal)`) and `transcripts.ts:65` (`ticket` takes a signal).
- Unit tests cover three cases, and each asserts that `request.signal.aborted` becomes true at the limit:
  - the first load;
  - after "Try the recording again";
  - a renewal.
- A change of source aborts the old request (`:482`), and so does closing; nothing more is asked for after either.
- The sentences:
  - "The recording could not be opened. The library service did not answer in time."
  - "The recording stopped and could not be started again. The library service did not answer in time."
  - Neither says "could not be reached" (`:160`).
- Mutations:
  - without `readWithin`: both limit tests fail;
  - without `asking.abort()`: the cancel test fails;
  - with the no-answer branch disabled (so `errorText` speaks): both tests that check the sentence fail.

**M1 (silent player while a load is pending): CLOSED.**
- The phase becomes "ready" only from `onReady` (`:274`). That runs on a READY event, or in the limit's `readyState ≥ 1` branch. It moves only "loading" or "renewing" to "ready", so an alert is never removed.
- Mutation: setting "ready" when the `src` is set makes 8 tests fail, including the R467 M4 test.
- The browser scenario's new `silent: 0` check passed in both engines in my run. WebKit audio took 54.7 s, so its loads really stalled, and no frame was without words.
- The four changed existing tests each have a reason that holds, and nothing they checked was lost:
  - (a) `stallThrough`: a weak `not "given up"` became the exact words at each step.
  - (b) The slow-load test: `nothing` became "Opening…", as the ruling requires.
  - (c) The READY tests: they now also assert that the words go.
  - (d) The R467 M4 test ("never 'Reconnecting' for ever"): it still proves the words go, now after `loadedmetadata`, which is when they should go.
- The move from `vi.waitFor` to `until` (setImmediate) is not a loosening: it stops the fake clock moving under the limits.

**M2 (readyState guard untested): CLOSED.** Disabling the guard makes the new test fail.

**M3 (tab stop on the sentence): CLOSED.** `GivenUpSentence` (`:171`):
- Its `ResizeObserver` is disconnected in the effect's cleanup and is created again only when the sentence changes.
- Mutation: an unconditional `tabIndex={0}` makes the unit test fail.
- A browser probe (added, run once, removed) in both engines and both kinds, in the given-up state:
  - at 420 px and 150 %: `overflow=true, tabindex=0`;
  - widened to 1280 px at 100 %: `false/null`;
  - at 320 px and 150 %: `true/0`.
  - So the tab stop follows a resize and a change of text size.

**M4 (progress did not move the buffered mark): CLOSED, as a comment.** But see N1.

## Points asked

**A healthy load.**
- The words are the existing ones in the existing fixed box (R696): the video's words lie over its top, the audio's sit in its 7rem strip. So they flash without moving anything.
- Once the load is ready, the note is empty. For a video, `.ao-tx__player-note:empty` hides it, so nothing covers the native controls.
- The scenario's frames prove the Edit does not move through every phase. It has no healthy load, because the test recordings never play, so the flash itself is proven by reading the code only.

**"Reconnecting…" during a renewal that works at once.**
- It was already shown while the old ticket was revoked and a new one asked for. It now also lasts until the metadata arrives, normally milliseconds more.
- That is acceptable.

## New findings

### Minor

**N1. The worst case from the press to the alert is longer than the report says.**
- Where: `MediaTicketPlayer.tsx:280`, with `:265`.
- The report says about 120 s. The code gives longer:
  - **Under 140 s** when nothing is buffered before the metadata. There are three ticket requests, not two, each just under 20 s, plus three load limits of 20 s and two revokes of 10 s.
  - **About 200 s** when the stalled load had anything buffered. A `progress` does not move the mark, so the first limit sees "growth" and gives one more 20 s: a stall after one `progress` is cut at 40 s, not 20 s. A probe confirmed it: still one ticket after one limit, renewed after two.
- In practice `buffered` is a set of time ranges and is empty before the metadata in every engine, so the 40 s case is unlikely.
- If it happened, the scenario's `afterLoad` (35 s, `e2e/capture.spec.ts:443`) would fail in WebKit.
- No path is endless: the ticket request, the revoke and the load each have a limit, except a load that keeps showing signs of life, which is by design.
- Smallest fix: in `onLoading`, set `buffered = bufferedEnd(el)` before `watch()`. That makes it 20 s from the last sign of life, for a worst case under 140 s. Or correct the report's numbers.

## Note (not counted)
- A ticket request given up at its limit may still have created a ticket in the service. That ticket ends by itself after 10 minutes of idleness.
- About 16 presses within 10 minutes against a service that mints tickets but never answers would reach the limit of 16 live tickets ("too many recordings").
- This is unlikely and acceptable.

## Mutations (each restored)

| Mutation | Result |
|---|---|
| No `readWithin` | 2 fail |
| No `asking.abort()` | 1 fails |
| "ready" set when the `src` is set | 8 fail |
| The load limit never armed | 10 fail |
| The limit counted from the start | 1 fails: the slow-load test. Earlier this mutation failed 8, but those failures came from `vi.waitFor` moving the clock |
| `progress` treated as ready | 9 fail |
| The `readyState` guard disabled | 1 fails |
| `tabIndex` always set | 1 fails |
| The no-answer branch disabled | 2 fail |

## Runs
- `vitest run src/screens/TranscriptViewer.test.tsx`: 79 passed.
- `pnpm e2e -- --app-only e2e/capture.spec.ts --trace off -g FR-775`, with the overflow probe: 4 passed. One run.

## Only a real Mac can show
- Which events AVFoundation-backed WebKit fires before the metadata.
- What VoiceOver says when the sentence is focused.
- Whether a library on a slow or iCloud-offloaded disk gets its first byte within 20 s.
