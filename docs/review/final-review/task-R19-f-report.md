# Round 19, batch F — report (FR-782)

Branch `r19-f-player` in `.claude/worktrees/kg-1`, from 605215c. Not pushed. `git status --short` is empty.
- `9b03d4d` fix(ui): a recording's load that only stalls is given a time limit, so the player always ends playing or with its alert (FR-782)
- `62e144a` test(e2e): after "Try the recording again" the player comes back to its alert by itself, in both engines (FR-782)

## FR-782: what I found
- `MediaTicketPlayer.tsx` learned of a failed load only through the element's `error` event. After `el.src = address` it set phase "ready" and waited. A load that only stalls (WebKit: `loadstart`, `progress`, `stalled`, then nothing) left the player in "ready" for ever. That phase shows no words and no button.
- Existing numbers in the player: `MAX_RENEWALS_WITHOUT_PROGRESS = 2`, `RENEWAL_PROGRESS_S = 3`, `SAME_PLACE_S = 2`, `REVOKE_WAIT_MS = 10 s` (a revoke's answer, not a load), and the ticket idle lifetime (10 min). None of them is a limit on a load.
- The app's limit for "no answer in time": `FIRST_READ_TIMEOUT_MS = 20_000` (`packages/ui/src/api/firstRead.ts:9`, FR-750, R579): "reads from the service on the same machine, so twenty seconds is long". `STREAM_OPEN_TIMEOUT_MS` is also 20 s.

## What I built (`packages/ui/src/components/MediaTicketPlayer.tsx`)
- `:116` `export const MEDIA_LOAD_QUIET_MS = FIRST_READ_TIMEOUT_MS`. This is the existing number, so no ruling is needed on it.
- `:212-237` `unwatch` / `watch` / `onLoading`:
  - The limit is armed when each new `src` is set (`attach`). This covers the first load, every renewal, and every load after "Try the recording again".
  - It starts again on each `progress`.
  - It is cleared by `loadedmetadata`, `loadeddata` or `canplay` (`READY_EVENTS`, `:120`), by a real `error`, by `release()` (which covers giving up, unmount and a change of source), and in the effect's cleanup.
  - When it passes:
    - if the element's `readyState` is 1 or more, the load counts as ready;
    - if more is buffered than at the last look, the load is still alive and the limit starts again;
    - otherwise `onError()` runs, which is the existing path: renewals, strikes, then the existing alert "…could not be played: it stopped at the same place again…" with "Try the recording again".
  - The fake clock's ticket age is young, so this counts as a strike and cannot loop.
- Signs of life I count:
  - `progress`;
  - growth of the end of the last `buffered` range, looked at when the limit passes;
  - `loadedmetadata`, `loadeddata` and `canplay` end the limit.
  - `stalled`, `suspend` and `loadstart` are not counted.
- What each engine fired:
  - WebKit (the round-18 second look's probe): `loadstart`, `progress`, `stalled`, then nothing (`readyState` 0, `networkState` 2).
  - Chromium: each load ended in `error` (code 4).
  - In my runs, WebKit's video scenario took 55.8 s against Chromium's 11 s. That is the limit at work on loads that stall.
- Minor 1: the interface's pattern for a keyboard-scrollable region is `tabIndex={0}` on the scroller (`reader/PdfPages.tsx:568,576`), with the focus ring from `base.css`. I applied it to the given-up sentence `<p role="alert" tabIndex={0}>` (`:~470`), always, not only when it overflows. There is no CSS change.
- No sentence is new or changed. There is no layout change.

## Tests (`packages/ui/src/screens/TranscriptViewer.test.tsx:764-950`, new describe "a load that only stalls (FR-782)")
Setup: fake `setTimeout`/`clearTimeout`/`Date`. The viewer is opened on real timers, with the first ticket held, and the clock is faked before that ticket is let through (`openFaked`). The testing library's own waits hang on a faked `setTimeout`. A media element is driven by the test's events. All 9 **failed first** on 605215c, each for the right reason ("expected 2 tickets, got 1", "expected 5, got 4" after the press, "expected −1 timers, got +0", tabIndex):
1. A first load that only stalls: at LIMIT−1 nothing is decided; at LIMIT it is renewed; three times, then the alert and button; every ticket is revoked.
2. Given up by errors, then "Try the recording again", and every load stalls. Each limit moves it on, and the alert and button come back. The same holds after a second press. Ten limits later it still rests there, with 9 tickets.
3. `progress` every LIMIT−1 s over 6 rounds is not cut. Then only `buffered` grows, with no event, for 3 limits and is not cut. Then nothing more is buffered, and it is renewed exactly at the limit.
4. `it.each` over `loadedmetadata` / `loadeddata` / `canplay` at LIMIT−1: one timer fewer, nothing changes over 10 limits, and the src is kept.
5. A change of source at LIMIT/2: the old limit changes nothing, and the new source is cut at its own limit.
6. Unmount while a renewal's limit runs: `vi.getTimerCount()` is 0 and nothing more is asked for. A positive control in the same test (the first cut) made it fail first.
7. The given-up sentence has tabIndex 0.

Browser (`e2e/capture.spec.ts`, `recordingHoldsStill`):
- I removed the workaround (go back to the library and open the transcript again). The test now presses "Try the recording again" in the 420 px / 150% window and runs `phases(4)`. The Edit is measured in every phase and frame, and `givenUpProblems` must be `[]`.
- Each wait after a load is let through allows 20 s + 15 s (`afterLoad`), and the test's timeout is 240 s.
- On 605215c's player in WebKit: video passed (its loads errored that time), and **audio failed**: "Expected: 6, Received: 5" at ticket 6. That is the dead end. WebKit stalls only sometimes.

## Existing tests changed
- `e2e/capture.spec.ts` FR-775 helper `recordingHoldsStill`: its last step is replaced as the brief asks. Its timeout is raised to 240 s. The waits after a released ticket allow for the 20 s limit.
- No unit test was changed.

## NEEDS A RULING
None.

## Found, not expected by the brief
- A ticket request (`POST …/media-ticket`) that never answers leaves "Opening the recording…" or "Reconnecting the recording…" on screen for ever. These are words, not a dead end, but they never resolve. The client has no limit on that act. FR-750 deliberately gives acts no limit. I did not change this.
- A stall in the MIDDLE of playback, after the metadata loaded, is not a load and has no limit here. The native controls show buffering.
- A WebKit build that ignores `preload="metadata"` would never load before play. Every load would then fail at 20 s. Whether this happens on macOS is not known; it is not seen in the test WebKit.

## Runs
- `vitest run src/screens/TranscriptViewer.test.tsx`: Tests 75 passed (75)
- `pnpm --filter @ao/ui typecheck`: no errors; `tsc -p e2e/tsconfig.json`: no errors
- `pnpm e2e -- --app-only e2e/capture.spec.ts --trace off -g FR-775`, both engines: 4 passed (1.6m)
- The same, WebKit only, on 605215c's player: 1 failed, 1 passed
