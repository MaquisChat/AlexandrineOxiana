# R20 T4 report: the drop's "Stop attaching" (FR-783)

Worktree `.claude/worktrees/kg-5`, branch `r20-t4-drop`, base ed9d4b6. One commit: **2b43cb3** `feat(ui): a drop that waits can be stopped (FR-783)`. Not pushed. `git status --short` is empty.

## What was built (per step)

1. **API** (`packages/ui/src/api/library.ts:443-450`)
   - `sources.attach(pid, paths, toSourceId?, attachId?)`: `attachId` goes into the body only when it is given.
   - `sources.stopAttach(pid, attachId)` sends `POST /projects/:id/attach/stop {attachId}` and returns `{ stopped: boolean }`. These are T2's "Produces" shapes exactly.
2. **The screen** (`packages/ui/src/screens/Library.tsx`)
   - **The attach id.** `newAttachId()` (:118-123) makes it with `crypto.getRandomValues`: 16 bytes as 32 lowercase hex characters, a new one per drop (ruling 5). It fits `/^[A-Za-z0-9-]{8,64}$/`.
   - **The attach** (:755-780)
     - It keeps an `AttachRun` ref holding the project, the id and whether a stop was asked.
     - It refuses to start while one is in hand. This guard is in addition to the disabled drop zone.
   - **`stopAttach`** (:785-805)
     - **One request.** Only one is sent however often the button is pressed (ref guard), and the button then reads "Stopping…".
     - **`{stopped:false}` or a failed stop.** If the attach is still in hand, the button goes back to "Stop attaching". A failed stop is also said through the screen's existing `fail()`.
     - **A late answer.** An answer that comes after the attach ended is dropped.
     - **Leaving the screen.** Nothing stops the attach when the person leaves the screen.
   - **Focus effect** (:807-819)
     - When the attach starts, focus that was lost goes to "Stop attaching". "Lost" means: on the body, disconnected, or inside `.ao-drop` (the typed-paths form closed, or the drop zone's buttons disabled).
     - When the attach ends with focus on the button, focus goes to the "Attached files" list (`tabIndex=-1`). After a failure it goes to the drop zone's "Attach files…".
     - Focus that is elsewhere is never taken.
   - **The button** (:1185-1192)
     - It sits right after the `DropZone`, in an `ao-row` div, only while attaching. No CSS was needed.
     - Once pressed it is `aria-disabled` rather than `disabled`, so that focus stays on it while its words change. Natively disabling a focused button would drop focus to the body under the browsers' focus-fixup rule. The same pattern is used in `ChooseWorkDialog` and `ChoosePersonDialog`.
   - **N4** (:1197-1201): a `cancelled` outcome with NO reason reads "{name} — Not added: Attaching was stopped before this file was added.", with the name in `UserText`. A `cancelled` outcome WITH a reason keeps `ATTACH_CLOSED_TEXT`.

## Tests

New file: `packages/ui/src/screens/Library.attachStop.test.tsx`, 13 tests.

**Failed first, for the right reason.** These 10 failed before the code was written: no "Stop attaching" button, or the cancelled line read ATTACH_CLOSED_TEXT:
- "while attaching, Stop attaching sits beside Attaching…; pressed (twice), one POST /attach/stop with the attach's attachId; Stopping…, disabled". It asserts the id is `/^[0-9a-f]{32}$/` and matches the route's pattern.
- "each drop sends a new attach id".
- "a cancelled outcome with no reason reads 'paper.pdf — Not added: Attaching was stopped before this file was added.'"
- "{ stopped: false } changes nothing; the attach's own answer is shown".
- "a stop the service refuses is said, and Stop attaching is offered again".
- "an answer to the stop that comes after the attach ended is dropped".
- "leaving the screen while attaching sends no stop".
- "a second drop while the first attach runs: the drop zone is disabled, says Attaching…, and nothing more is sent".
- "by keyboard: paths typed and attached put focus on Stop attaching; focus stays on it as it reads Stopping…, and goes to the outcomes when the attach ends".
- "focus elsewhere is not taken when the attach ends".

**Passed from the start.** These pin behaviour the change had to keep:
- "a cancelled outcome with the closing reason still reads ATTACH_CLOSED_TEXT".
- "a failed outcome with the folder sentence reads 'paper.pdf — Not added: The folder did not answer. Try again when it is reachable.'"

**Written after the code.** It passes:
- "an attach that fails while focus is on Stop attaching: focus goes to the drop zone's Attach files…, not to the page's body".

**Mutation check.** I removed, in turn, the double-press guard, the stale-answer guard and the focus effect. The double-press test, the stale-answer test and the keyboard test each failed. The code was then restored.

### The two checks the dispatch asked for

- **A second drop while the first attach runs.** The drop zone is `aria-disabled="true"`, its hint reads "Attaching…", and "Attach files…" is `disabled`. Nothing more is sent: still exactly one `POST /attach`. There is one "Stop attaching", for the attach in hand. When the attach answers, only the first drop's outcomes are shown. The attach function also refuses a second start while one is in hand (the `attachRun` ref), which covers the moment between a drop and the re-render, and the shell's drop event.
- **Keyboard and focus.** The person opens "Attach files…" and types a path. Enter on "Attach" closes the form, which would otherwise drop focus to the body. Focus goes to "Stop attaching" instead (`document.activeElement === stop`). From there:
  - Shift+Tab leaves the button and Tab comes back to it, so it is reachable while the drop zone is disabled.
  - Enter sends the stop. The button reads "Stopping…" and `document.activeElement` is still the button.
  - When the attach answers, `document.activeElement` is the "Attached files" list, never the body.
  - After a failed attach, focus goes to "Attach files…".
  - Focus the person put elsewhere (the search box) is not moved.

## Researcher-visible sentences, new or changed

- The button "Stop attaching", and "Stopping…" once pressed (ruling 7).
- N4: "{name} — Not added: Attaching was stopped before this file was added." (ruling 7, character for character; the em dash is as it already was in the list).
- New, not in the plan: when the stop request itself fails, `fail(err, "Attaching could not be stopped.")`. Following the screen's existing `errorText`, the person sees the service's own sentence (e.g. "The library service could not be reached."). The fallback "Attaching could not be stopped." shows only for a failure that is not the service's.

## Existing tests changed

- `Library.test.tsx` "dropping files attaches them and shows each file's outcome; needs review links to the review queue" asserted the attach body exactly. It now asserts `{ paths: [...], attachId: expect.stringMatching(/^[0-9a-f]{32}$/) }`. This is an addition to the assertion, not a loosening.

## NEEDS A RULING

1. **"Disabled" is built as `aria-disabled`.** "Stopping…" uses `aria-disabled="true"` with a guard instead of the `disabled` attribute, so that focus is not lost when the words change; the dispatch asks that focus be kept. Assistive technology reads it as unavailable, and a press does nothing. Recommendation: accept.
2. **What `{ stopped: false }` does.** "Changes nothing" is read as: no sentence, the attach goes on, and the button goes back from "Stopping…" to "Stop attaching" so the person can press it again. This is the honest reading if the stop reached the service before the attach registered its id. The other reading would keep "Stopping…" until the attach answers. Recommendation: as built.
3. **The new failure sentence.** The fallback "Attaching could not be stopped." (above) is not among the plan's fixed words. Recommendation: accept, or give the words.

## Not expected by the plan

- The plan's T4 "Produces" says `crypto.randomUUID`. Ruling 5 replaces that, and it was built with `getRandomValues`.
- The plan cites line numbers :731-743, :1108 and :1113-1119. They matched the base.
- Unhandled-request noise: a few `[MSW] … without a matching request handler` lines sometimes appear in this file, from the screen's reload after an outcome racing the end-of-test handler reset. The same noise appears in `Library.test.tsx` (5 per read). I gave `GET /zotero/sync` an answer in the new file to remove the steady part of it.
- `Library.dismiss.test.tsx` "a double press sends one request; …focus stays in the banner area" failed once under load (load average about 5). It passed 3 of 3 times when re-run alone. It does not drop anything or attach, and the new effect does nothing when no attach starts or ends.

## Runs

Each run is a single file at `nice -n 10`, `@ao/ui`:
- Library.attachStop.test.tsx: Tests 13 passed (13).
- Library.test.tsx: Tests 53 passed (53).
- DropZone.test.tsx: Tests 5 passed (5).
- DropZone.shell.test.tsx: Tests 7 passed (7).
- Library.dismiss.test.tsx: Tests 4 passed (4). It failed once under load and then passed 3 of 3 alone.
- Library.firstReads.test.tsx: Tests 18 passed (18).
- Library.notices.test.tsx: Tests 4 passed (4).
- Library.reader.test.tsx: Tests 9 passed (9).
- Library.recheck.test.tsx: Tests 12 passed (12).
- Library.zotero.test.tsx: Tests 15 passed (15).
- `pnpm --filter @ao/ui typecheck`: no errors.
- lint:css: clean.
- lint:colours: "ok: no hard-coded colours in src/**/*.ts(x)".

No permission refusals.

## Fix round (R738)

One commit on top of 2b43cb3: **cccc11a** (`fix(ui): Stop attaching sets nothing after the screen is left, …`). It changes only `packages/ui/src/screens/Library.tsx` and `Library.attachStop.test.tsx`. The three points raised in the first report were accepted as built.

- **M1: no state is set after the screen is left.**
  - **Change.** It uses the screen's existing `mounted` ref (`Library.tsx:484`); no second one was added.
    - The attach checks it before setting its outcomes, calling `refresh()` or calling `fail()` (:775-783).
    - The attach's `finally` sets nothing when the screen is gone (:784-793). It still clears `attachRun` in every case.
    - The stop's `.then` and `.catch` return first when the screen is gone (:810, :816).
  - **Test:** "R738 M1: leaving the screen while the stop is on its way and the attach runs: once both answer, no state is set and nothing is logged".
    - Setters are counted through a pass-through `vi.mock("react")` wrapper of `useState`. The wrapper is cached per setter, so each setter stays the same function.
    - `console.error` and `console.warn` are spied on.
  - **Failed first:** "expected 6 to be +0".
- **M2: a late stop answer is pinned.**
  - **Change:** none to the code; the existing guard at :810 and :816 already drops a late answer.
  - **Test:** `it.each` over a late `{ stopped: false }`, `{ stopped: true }` and a 503: "R738 M2: stop 1 answers %s after attach 1 ended and attach 2 is Stopping…: attach 2's button and the screen's sentences are unchanged".
    - Attach 2's button stays "Stopping…" with `aria-disabled="true"`, and no alert appears.
    - The text of `main` is identical before and after.
  - **Proof.** These tests pass with the guard in place. Each guard was removed in turn:
    - With the `.then` guard removed (`attachRun.current !== run` dropped), the `{ stopped: false }` case fails: "expected 'Stop attaching' to be 'Stopping…'".
    - With the `.catch` guard removed, the 503 case fails.
    - Both guards were restored.
- **M3: a failed stop's sentence does not outlive its attach.**
  - **Change.** The stop's failure now has its own state `stopError` (:165), filled through `fail(err, …, setStopError)` (:819). It is shown as its own `role="alert"` line under the button, only while `attaching` (:1211). It is cleared when an attach starts and when it ends.
  - **Why this way.** The stop's sentence never enters the screen's `error`, so this cannot clear anyone else's sentence, even one with the same words.
  - **Tests:**
    - "R738 M3: a failed stop's sentence goes when its attach ends". Failed first: the alert was still there.
    - "R738 M3: an error from something else, said while the attach runs, stays when the attach ends". The something else is a refused deletion of a workspace tag. This test passed before and after; it pins that nothing else is touched.
- **M4: focus is taken at the start only from the drop zone.**
  - **Change.** `attach()` records, before the render that disables the zone, whether focus is inside `.ao-drop` (`focusToStop`, :768). The effect moves focus to "Stop attaching" only then (:827). The end-of-attach rule is unchanged.
  - **Tests:**
    - Focus on "Attach files…" moves to the button: pins the rule; passed before.
    - Focus on the search box stays: passed before.
    - "…nothing focused leaves focus on the page's body, at the start and at the end". Failed first: focus went to the button.
  - The existing keyboard test (typed paths, then "Attach") still passes: focus is on the form's submit button when `attach()` runs.
  - Not covered by the rule: in a real WebView, "Choose files…" is disabled while the picker is open, so focus may already be on the body when the picker answers. Focus then stays put, as the ruling asks for the body.

### Runs (fix round)

Each run is a single file at `nice -n 10`:
- Library.attachStop.test.tsx: Tests 22 passed (22).
- Library.test.tsx: Tests 53 passed (53).
- DropZone.test.tsx: Tests 5 passed (5).
- DropZone.shell.test.tsx: Tests 7 passed (7).
- Library.dismiss.test.tsx: Tests 4 passed (4).
- Library.firstReads.test.tsx: Tests 18 passed (18).
- Library.notices.test.tsx: Tests 4 passed (4).
- Library.reader.test.tsx: Tests 9 passed (9).
- Library.recheck.test.tsx: Tests 12 passed (12).
- Library.zotero.test.tsx: Tests 15 passed (15).
- `pnpm --filter @ao/ui typecheck`: 0 errors.
- lint:css: exit 0.
- lint:colours: "ok: no hard-coded colours in src/**/*.ts(x)".
