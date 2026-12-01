# R20 T4 review: the drop's "Stop attaching" (FR-783)

Worktree `kg-5`, branch `r20-t4-drop`, range `ed9d4b6..2b43cb3`. Reviewer did not build it. `git status --short` empty at the end; probe file removed; nothing committed.

## Verdict: READY WITH FIXES

No Critical, no Important. Four Minors; M1 and M2 are small and worth doing before the join.

## Findings

### Minor

**M1. State is set after the screen is gone** (`packages/ui/src/screens/Library.tsx:774-776`, `:797-804`). The dispatch asks that leaving the screen set no state. The attach's `finally` now also calls `setStopping(false)`, and a stop answer that arrives while the attach is still in hand (`attachRun.current === run`, which stays true after unmount until the attach answers) calls `setStopping(false)` and, on failure, `fail()` (that is, `setError`). Probe P6: unmount with a stop in flight, then the stop fails (503) and the attach answers. Nothing reached the console (React 19 drops these silently), and no stop was sent by leaving. The rule is still broken in letter. `setOutcomes`, `setAttaching` and `refresh()` after unmount were already there before. Fix: a `mounted` ref, checked in the stop's `.then`/`.catch` and the attach's `finally` (or set `attachRun.current = undefined` in an unmount cleanup so that the existing identity guard drops the stop's answer), plus a test that asserts it.

**M2. Test gap: the stale `{ stopped: false }` answer is not pinned** (`Library.attachStop.test.tsx:192-210`). The only stale-answer test answers the late stop with a failure, so it exercises the `.catch` guard only. Mutation: I replaced `if (attachRun.current !== run || stopped) return;` with `if (stopped) return;` (only the `.then` guard), and all 13 tests still passed. My probe P2 ("stop 1 is late with `stopped:false` while attach 2 is Stopping…") does fail under that mutation: it resets attach 2's button to "Stop attaching". Fix: add that case: attach 1 is stopped and ends, attach 2 starts and is stopped, then stop 1 answers `{stopped:false}`, and attach 2 must still read "Stopping…" with `aria-disabled`.

**M3. A failed stop's sentence outlives the attach** (`Library.tsx:803`, `:762`). `fail(err, "Attaching could not be stopped.")` sets the screen's error. The attach that then succeeds does not clear it, because `setError(undefined)` runs only at the start of the next attach. The person sees "The library service could not be reached." above outcomes that say the files were added. This is minor because the stop did fail. Fix: clear that error when the attach answers, or say it only while the attach is in hand.

**M4. A mouse drop takes focus from the body** (`Library.tsx:808-811`). Probe P1a: a drop by mouse with nothing focused (`document.body`) puts focus on "Stop attaching" at the start, and then on "Attached files" at the end. This is within the report's stated rule (body counts as "lost"), and the end-of-attach rule holds (below). It is noted so the coordinator can decide whether a mouse drop should move focus at all.

## The dispatch's points, checked

1. **Focus at the attach's end:**
   - Focus on the button: it goes to the list (P1c, and the implementer's keyboard test).
   - Focus on the search box: it does not move, at the start or at the end (P1b, and the existing test).
   - Focus on `document.body` at the end: it does not move (P1a).
   - After a failed attach with focus on the button: it goes to "Attach files…" (existing test).
   - Mutation `onStop = true`: the implementer's "focus elsewhere" test fails, and so do P1a and P1b.
2. **Stale answers.** Probe P2/P2b: stop 1 is held, attach 1 ends, the person drops again (attach 2, with a new id, and the stop carries attach 2's id). Stop 1 then answers `true`, `false` or 503, in two cases: with attach 2 already "Stopping…" and with it not pressed. In all six runs the button and its `aria-disabled` stay unchanged and no alert appears. With both guards removed, 3 probes and 1 existing test fail.
   - The id is made per call to `attach` by `crypto.getRandomValues(new Uint8Array(16))`, as 32 lowercase hex characters. `randomUUID` is not used.
3. **One request.** Probe P3 keeps the requests themselves: a double click, Enter held (5 repeats), and Space twice give one `POST …/attach/stop`, and focus stays on the button. Probe P3b: Space held gives one request. With the `stopAsked` guard removed, P3 and the implementer's double-press test fail.
   - Ruling 1 holds: a press while "Stopping…", by mouse, Enter or Space, sends nothing.
4. **Every way in:**
   - A drop on the zone: id sent, button offered.
   - The shell's drop event (`shell.drop`) and the shell picker "Choose files…": each sends a 32-hex `attachId` and offers the button (P4). After the picker, focus lands on "Stop attaching". A second shell drop while the first runs sends nothing.
   - Typed paths: covered by the implementer's keyboard test.
   - `toSourceId`: no caller in the UI passes it (grep: the only `sources.attach` call is `Library.tsx:765`), so there is no screen path to miss.
5. **Sentences:**
   - "Stop attaching" is as ruled.
   - "Stopping…" uses U+2026 (bytes e2 80 a6).
   - The cancelled outcome with no reason reads exactly "paper.pdf — Not added: Attaching was stopped before this file was added.", with the name in `UserText` (`dir="auto"` span).
   - The cancelled outcome with a reason reads `ATTACH_CLOSED_TEXT`.
   - The folder sentence is exact.
   - All four are asserted by full `textContent` equality in the new file.
6. **Leaving the screen:** no stop is sent (the implementer's test, and P6 with a stop in flight), and nothing is logged (P6: 0 `console.error`, 0 `console.warn`). State is set after unmount: see M1.
7. **Nothing else changed:**
   - The diff touches only `api/library.ts`, `Library.tsx` and the two tests.
   - There is no CSS; the button uses the existing `ao-row` class.
   - `innerHTML` does not appear in the diff.
   - The `Library.test.tsx` change adds `attachId: expect.stringMatching(/^[0-9a-f]{32}$/)` to the `toEqual` it already had. That is a tightening: an absent or wrongly shaped id now fails.
8. **`Library.dismiss.test.tsx`:** it passed 3 of 3 runs alone (4/4 each), at a load average of about 8-9. The new effect returns at once when `attaching` is false and `focusAfterAttach` is unset, which is always so in that file (it has no drop). This change cannot be the cause of its earlier failure.

## Runs (single files, `nice -n 10`)

| File | Result |
|---|---|
| `Library.attachStop.test.tsx` | 13/13 |
| `Library.test.tsx` | 53/53 |
| `DropZone.test.tsx` | 5/5 |
| `DropZone.shell.test.tsx` | 7/7 |
| `Library.dismiss.test.tsx` (×3) | 4/4 each |
| `Library.firstReads.test.tsx` | 18 |
| `Library.notices.test.tsx` | 4 |
| `Library.reader.test.tsx` | 9 |
| `Library.recheck.test.tsx` | 12 |
| `Library.zotero.test.tsx` | 15 |
| Probe file (13 probes; since removed) | 13/13 passed on the code as built |

**Mutations** (all restored):
- Both stale guards: the implementer's stale-answer test fails, and so do 3 probes.
- The `.then` guard only: 0 of the implementer's tests fail (M2).
- The `stopAsked` guard: the implementer's double-press test fails, and so does P3.
- `onStop = true`: the implementer's "focus elsewhere" test fails, and so do P1a and P1b.

## Not checked

- A real WebView: the focus-fixup behaviour that `aria-disabled` is meant to avoid, how VoiceOver reads "Stopping…", and how Space and Enter repeat on a real Mac keyboard. jsdom and user-event only.
- T2's real route and its answers. The mocks follow the plan's shapes.
- Typecheck and lint:css / lint:colours: not re-run. The diff adds no CSS or colours.
