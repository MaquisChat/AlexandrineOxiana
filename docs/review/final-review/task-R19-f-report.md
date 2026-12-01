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

## Fix round (R716)
One commit: `d6ed8ac` fix(ui): the ticket request has the app's limit, a load keeps its words until ready, the sentence is a tab stop only while it scrolls (FR-782, R716). Not pushed. `git status --short` is empty.

### I1: the ticket request has a limit
- `api/transcripts.ts:65`: `ticket` takes `o: { signal?: AbortSignal } = {}`.
- `MediaTicketPlayer.tsx:308`: `readWithin((signal) => api.ticket(…, { signal }), FIRST_READ_TIMEOUT_MS, asking.signal)`.
  - `asking` is an AbortController for each effect (`:241`). It is aborted in the cleanup (`:482`), which covers a close and a change of source.
  - When the limit passes, readWithin aborts the request and rejects with "did not answer in time". That goes down the existing `catch`: `halt` with the alert and "Try the recording again". This is the same path as a refused ticket, which gives up at once with no strikes, as it did before.
- `refusal()` (`:160`) handles `isNoAnswerInTime(err)` itself, with `SERVICE_NO_ANSWER` taken directly. **It does not go through `errorText`.** Neither `errorText` nor `api/library.ts` was edited.
- The sentences, word for word. They are the existing lead plus the existing sentence, so there is no new sentence:
  - first load, or after "Try the recording again": "The recording could not be opened. The library service did not answer in time."
  - a renewal: "The recording stopped and could not be started again. The library service did not answer in time."
  - I kept the existing lead ("could not be opened" / "stopped and could not be started again") before the sentence; the ruling's "alone" I read as "never 'could not be reached' before it". If "alone" means without the lead too, it is a one-line change at `:160`.
- Tests (`TranscriptViewer.test.tsx`, `openHeld` at `:1029`):
  - The clock is faked before the viewer opens.
  - Every request is kept, so its `request.signal.aborted` can be read.
  - A held request settles as a failure when it is cancelled, as a browser's does.
  - Held answers are let go in `onTestFinished`.
  - The three tests:
    1. `:1054`, first load and after the press: "Opening…" at LIMIT−1, not aborted; at LIMIT the exact alert, the button, and the request aborted.
    2. `:1075`, a renewal's request never answers: "Reconnecting…" at LIMIT−1; at LIMIT the exact renewal text and aborted.
    3. `:1096`, a change of source aborts the old request, and closing aborts the new one; nothing more is asked for.
  - **All failed first**: the words stayed, and `aborted` was false.

### M1: words while a load is not ready
- `attach` no longer sets "ready". `onReady` (`:274`) does, on `loadedmetadata`, `loadeddata` or `canplay`, and in the limit's `readyState ≥ 1` branch. It only moves "loading" or "renewing" to "ready", so it never removes an alert.
- No layout changed: the words are the existing ones, in their existing box.
- Existing tests changed:
  - (a) `stallThrough` (formerly :820 `not.toBe("given up")`) now asserts the exact words at each step. They are "Opening the recording…" for the first load and after a press, and "Reconnecting the recording…" for a renewal, checked after src is set, after the stall and at LIMIT−1.
  - (b) The slow-load test (formerly :874 `toBe("nothing")`) now asserts "Opening the recording…".
  - (c) The READY tests now also assert that the words go.
  - (d) The R467 M4 revoke test (`:709`) used to expect "Reconnecting…" to be gone once the src was set. Now it expects the words still there, fires `loadedmetadata`, then expects them gone.
  - These **failed first** (null where the words were expected).
- Browser scenario (`e2e/capture.spec.ts`, in `phases`): the frame sampler also counts frames in which `.ao-tx__player-note` has no text. Each phase, the press included, must have `silent: 0`, and the Edit must not move. It passes in both engines. I did not run it on the old player, to keep to one browser run. The reviewer's 52.9 s of silence in WebKit is the evidence it would fail there.

### M2
`:1010`: `readyState` is defined as 1 and no ready event is fired. There is no renewal, no alert, the words go, and the src is kept. It passed before the change, as a guard. With the guard mutated to `false &&` it failed. The file was restored.

### M3
`GivenUpSentence` (`MediaTicketPlayer.tsx:171`, 17 lines, no dependency):
- It measures `scrollHeight > clientHeight` when it is shown and from a `ResizeObserver` on the sentence and on its parent row.
- It sets `tabIndex={0}` only while the sentence overflows.
- The existing Minor-1 test was replaced (`:973`). It stubs ResizeObserver and the two heights. A sentence that fits has no tabindex; when it overflows it has 0; when it fits again it has none. **It failed first**: it had tabindex while it fitted.

### M4
I added one line to the head comment: a `progress` does not move the buffered mark, so a load is cut at most one more limit after its last `progress` plus the limit.

### Worst case from the press to the alert now
- A ticket request that never answers: 20 s.
- Loads that only stall: 3 × 20 s, plus up to 2 × (revoke 10 s + ticket just under 20 s), which is **about 120 s at worst**. It is 60 s with a prompt service. (Corrected in the second fix round below: about 120 s is wrong.)
- A load that keeps showing signs of life is not cut, by design.

### Found
- On a fake clock, closing the viewer leaves its event stream's quiet timer running (`client.ts` ~:469). The aborted stream's body read does not settle in MSW. This is outside the player and harmless (it fires and changes nothing). So the I1 cancel test checks behaviour, not the timer count.
- The testing library's `vi.waitFor` moves the fake clock while fake timers are on. The FR-782 tests now wait with `until` (setImmediate between tries), so each limit is exact.

### Runs (fix round)
- `vitest run src/screens/TranscriptViewer.test.tsx`: Tests 79 passed (79)
- `pnpm --filter @ao/ui typecheck` and `pnpm --filter @ao/e2e typecheck`: no errors
- `pnpm e2e -- --app-only e2e/capture.spec.ts --trace off`: 12 passed (3.2m)
- No CSS was touched, so the lints were not needed.

## Second fix round (the second look's N1)
One commit: `d79cf2d` fix(ui): a `progress` moves the buffered mark, so a stalled load is given up the limit after its last sign of life (FR-782). Not pushed. `git status --short` is empty.

**The mend.** `onLoading` (`MediaTicketPlayer.tsx:~280`) now does `buffered = Math.max(buffered, bufferedEnd(el))` before `watch()`. A load is now given up exactly `MEDIA_LOAD_QUIET_MS` after its last sign of life, whatever kind it was. The head comment's M4 line is corrected to say so.

**Test.** "a load that fires `progress` with more buffered and then nothing is given up exactly the limit after that `progress`, not a limit later" (`TranscriptViewer.test.tsx`, beside the slow-load test). It **failed first**: there was no renewal at 20 s.

**The worst case from the press to the alert, corrected.**
- The press leads to 3 ticket requests, each answered just under 20 s, and 3 loads, each cut at 20 s. Between the loads come 2 revokes of up to 10 s each.
- That gives 3 × 20 + 3 × 20 + 2 × 10, which is **just under 140 s**.
- With a prompt service and loads that only stall, it is about 60 s.
- A ticket request that never answers gives the alert at 20 s.
- A load that keeps showing signs of life is not cut, by design.

**Runs.**
- `vitest run src/screens/TranscriptViewer.test.tsx`: Tests 80 passed (80)
- `pnpm --filter @ao/ui typecheck`: no errors
