# Round 19, batch F — review (FR-782)

Range `605215c..62e144a`, worktree `.claude/worktrees/kg-1`, branch `r19-f-player`. `git status --short` is empty at the end.

## Verdict: READY WITH FIXES

The mend does what FR-782 asks for the media element. It stops short of rule 1 of the brief ("every attempt to load the recording ends in one of two states") in one place: the ticket request (Important 1).

## Critical
None.

## Important

**I1. A ticket request that never settles leaves "Opening the recording…" or "Reconnecting the recording…" on screen for ever.**
- Where: `packages/ui/src/components/MediaTicketPlayer.tsx:263` (`await api.ticket(...)`, no limit) and `packages/ui/src/api/transcripts.ts:64` (`ticket` takes no signal).
- What happens: the attempt has words but no end and no button. This applies to the first load, to every renewal, and to every press of "Try the recording again".
- How I know: by reading the code.
  - Every other first read on the screens (16 screens, and the transcript viewer's own three reads at `TranscriptViewer.tsx:272,308,349`) goes through `readWithin(…, FIRST_READ_TIMEOUT_MS)`.
  - FR-750/R579 exists because a request in this WebKit was seen never to settle.
  - The player already bounds its other wait, the revoke (`REVOKE_WAIT_MS`).
  - The ticket is a POST, but it is not a library act: nothing is changed or audited, and an orphaned ticket ends by itself after 10 min idle. So it belongs with the first reads, not with the acts that FR-750 leaves without a limit.
- Smallest fix:
  1. In `transcripts.ts`, give `ticket` an `o: { signal?: AbortSignal } = {}` parameter.
  2. In `attach`, call `readWithin((signal) => api.ticket(projectId, sourceId, asset.id, { signal }), FIRST_READ_TIMEOUT_MS)`. Its rejection goes down the existing `catch`, which calls `halt` with the existing alert and "Try the recording again".
  3. In `refusal()`, for `isNoAnswerInTime(err)`, use `SERVICE_NO_ANSWER` alone. Without this, `errorText` gives "The library service could not be reached. The library service did not answer in time." (`CODE_LEAD.UNAVAILABLE` + message; see R586 M5). No new sentence is needed.
  4. Add one unit test: the ticket handler never answers, and the alert and its button appear at the limit.
- If this is not built in this batch, list it as an item. On its own, as now, it is the remaining dead end of FR-782's rule.

## Minor

**M1. During each stalled load the region is silent.**
- Where: `MediaTicketPlayer.tsx:292`. Phase "ready" is set as soon as `src` is set, and it shows no words.
- What happens:
  - In each 20 s window of a stalled load, the person sees the native controls and nothing else.
  - From the press to the alert a stalled recording takes 3 × 20 s = **60 s**. That is up to 80 s if both revokes take their full 10 s, and it has no end with I1.
  - The e2e confirms it: WebKit audio took 52.9 s.
- The unit tests accept this state: `TranscriptViewer.test.tsx:820` (`not.toBe("given up")`) and `:874` (`toBe("nothing")`). So "assert that one of the two states is shown at every step" (the brief) is met only in the sense that the silence always ends.
- 60 s is acceptable as an upper bound, but it is long.
- Optional fix, for the owner to decide: keep "Opening the recording…" / "Reconnecting the recording…" (existing sentences) until a READY event. Or count a load that received no bytes at all as one strike only.

**M2. The `readyState >= HAVE_METADATA` guard in the limit's callback is untested.**
- Where: `MediaTicketPlayer.tsx:224`.
- jsdom's `readyState` is always 0, so removing the guard fails no test.
- Fix: a test that defines `readyState` as 1 with no READY event fired, and asserts no renewal.

**M3. The focusable sentence is always a tab stop, even when it does not scroll, and it has no accessible name.**
- Where: `MediaTicketPlayer.tsx:475`. `role="alert"` takes its name from the author only.
- Its pattern in `PdfPages.tsx:568,576` pairs `tabIndex={0}` with `role="group" aria-label="Pages"`.
- What a person meets:
  - On focus, VoiceOver reads its content, so the harm is small.
  - Keyboard users get one extra stop before the button.
  - The live-region announcement does not change: `tabIndex` does not affect `role="alert"`.
  - The focus ring is `base.css:65` `:focus-visible` (`var(--accent)`, a theme token).
- Fix, if wanted: give the tab stop only when the sentence overflows. Otherwise leave it as it is.

**M4. A sign of life by `progress` does not update the buffered mark.**
- Where: `MediaTicketPlayer.tsx:235`.
- A load whose last `progress` came at t is cut at t + 20 s + up to 20 s more, not at t + 20 s. This is lenient, not harmful.
- No fix is needed. The head comment could say it.

## Answers to the six points

**1. States of the player.**

| State | What the person sees | What ends it |
|---|---|---|
| loading | "Opening the recording…" | The ticket answer or refusal. **No limit (I1).** |
| ready-but-loading | Nothing but the native controls | READY event, error, or the 20 s limit (new) |
| ready | Native controls | An error (renewal) |
| renewing | "Reconnecting the recording…" | Revoke (≤10 s), then the ticket. **No limit (I1).** |
| failed | The alert, with or without the button | The button (no button for locked, changed or destroyed: by design, R467 M5) |

- No other state is a dead end.
- A stall in the middle of playback, after the metadata loaded, has no limit. It is not a load: the native controls show buffering. This is as the report says.

**2. Healthy loads.**
- Range reads from the service on the same machine produce their first bytes in milliseconds. Each `progress` (fired about every 350 ms while bytes arrive) restarts the limit, and growth of `buffered` gives a further limit.
- Encrypted projects: decryption is per chunk with random access (`media.ts:12`, first slice read before the headers). The first byte is not slow.
- A video whose metadata is at the end: the engine makes one more range read, which is fast from the local service.
- Once the load is ready, the limit is off for good:
  - `unwatch` runs on READY events;
  - `onLoading` arms only while a limit runs;
  - the callback returns at `readyState ≥ 1`;
  - mutations confirmed this.
- Sleep and wake: timers on macOS run on a clock that does not count sleep, so the limit does not fire at once on wake. A load that died in sleep is renewed, which is good.
- Healthy cases that only a Mac can settle are listed below.

**3. The path after the limit.**
- It calls the same `onError`, with the same strike counting.
- From the first load: renewal 1, renewal 2, then give up, with the same sentence. Old tickets are revoked by `renew` and the last one by `release`. The unit test asserts that every ticket is revoked.
- The worst case after a press is 60 s, or 80 s with slow revokes, as in M1.

**4. Timers.**
- One handle (`quiet`), always cleared before it is re-armed.
- It is cleared by `release` (giving up, unmount, change of source) and by the effect's cleanup.
- The callback is guarded by `live`, `halted` and `ticket`.
- The unmount test asserts `vi.getTimerCount() === 0`. The pre-existing `REVOKE_WAIT_MS` timer is not new.
- A new press is only possible in the failed state, when no limit runs.
- The tests use fake timers only. The real-timer opening is before the faking.

**5. Tests.** See the mutations below.
- The browser scenario is honest. With 605215c's player it fails in WebKit, both video and audio ("Expected 5, Received 4": no ticket after the stalled load following the press). Chromium passes.
- With the new player, all 4 pass.
- It still asserts round 18's rule in the phases after the press: the Edit at every frame, and `givenUpProblems` (the button in the box, at its centre, focusable).

**6. Focusable sentence.** See M3.

## Mutations (each restored with `git checkout -- <file>`)

| Mutation | Result in the FR-782 tests |
|---|---|
| The limit is never armed (`watch()` removed in `attach`) | 9 of 9 fail |
| The limit counts from the start (`onLoading` emptied) | 8 of 9 fail (all but unmount) |
| `progress` treated as ready | 9 of 9 fail |
| `release` without `unwatch` | The unmount test fails |
| The `buffered` growth branch removed | The slow-load test fails |
| The `readyState` guard removed | Not caught (M2) |

## Runs
- `vitest run src/screens/TranscriptViewer.test.tsx`: 75 passed.
- `pnpm e2e -- --app-only e2e/capture.spec.ts --trace off -g FR-775`:
  - with the old player: 2 failed (WebKit), 2 passed;
  - with the new player: 4 passed. WebKit audio took 52.9 s.

## Only a real Mac can show
- Which events WKWebView on AVFoundation fires before the metadata. I suspect `progress` and `buffered` stay silent until the duration is known, so the limit would in effect count from the start, but I could not check this.
- Whether a large recording in a library on a slow, external or iCloud-offloaded disk (first byte after more than 20 s) is cut. It would be renewed and would probably load on the 2nd or 3rd try.
- Whether the real WebKit stalls like the test WebKit (GStreamer) at all.
- Whether `preload="metadata"` loads while the window is hidden.
- What VoiceOver says when the sentence takes focus.
- Whether the focus ring shows unclipped in the video overlay.
