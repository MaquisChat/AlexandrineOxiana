# Round 18, batch A — report (FR-772, FR-774, FR-775)

Branch `t18-a-ui` in worktree `.claude/worktrees/kg-1`, on build 17 (765e02b). Three commits, one per item:

- `37211bc` fix(ui): the Capture screen counts its reconnects honestly (FR-772)
- `050239b` feat(ui): the keep-awake setting that cannot be read offers the reset (FR-774)
- `d110303` fix(ui): the Recording region keeps its height while the player retries (FR-775)

Not pushed. `git status --short` is empty.

## FR-772: the Capture screen counts its reconnects honestly

**Found.** `packages/ui/src/screens/Capture.tsx` (on build 17 ≈:686) set `tries = 0` in `onOpen`, so every opening started the count again. The fault is real: test 1 below ran on build 17's code, and the screen never gave up.

**Which events Capture's stream carries, and which prove a connection.** The service writes exactly one frame at every opening: `library.state` (`apps/library-service/src/routes/libraries.ts:652`). After that it sends whatever is published on the bus. Capture follows two kinds of event:
- `capture.progress` of this project (`captureProgress(ev, projectId)`, for its queues);
- `background.progress` of this project (`backgroundProgress(ev, projectId)`, for the work lines that the screen feeds from its own stream, R679 A1).

Only these two prove a connection, and only for this project. The service does not send either of them at an opening. Nothing else proves a connection: not `library.state` (sent at every opening), not another project's events, not other event types, and not an opening alone. A stream that stays open and silent until the client's quiet limit also proves itself (`opened && isNoAnswerInTime(err)`), exactly as in `StepRun.tsx`. That keeps build 16's D2 behaviour: a silent connection is opened again with a fresh count.

**Built.** `Capture.tsx:676-722`:
- per connection, an `opened` flag and a `proved` flag;
- `proved = true` on a proving event (:704) or at the quiet limit once open (:710);
- `if (proved) tries = 0; else if (tries++ >= RECONNECTS) { setLost(true); return; }` (:717). This is the same count as the run step: three connections in a row that do not prove themselves, then the existing notice "Progress updates are not available right now. …" with "Reconnect".

No sentence was changed.

**Tests** (`Capture.test.tsx:622-680`):
1. A stream that opens, sends `library.state` and another project's `capture.progress`, and closes, three times over. The screen shows the notice, the `/events` opens are exactly 3, and no stream is open. **It failed first** on build 17 (the notice never came).
2. `it.each`: a stream that delivers a proving event (a `capture.progress` of P1, or a `background.progress` of P1) and then closes starts the count again. It then takes three more tries that prove nothing before the notice, so the opens are exactly 6. It also failed on build 17's code (the notice never came).

**Existing tests changed:**
- `Capture.test.tsx:611` "keeps reconnecting over the screen's life when each reconnection works (review M4)". Each reconnection now proves itself by a `capture.progress` of the project before it is closed. Under R659 an open-and-close with nothing on it is exactly what must not "work", so the test's own meaning ("each reconnection works") is kept and the behaviour it asserts (no notice after four drops) is unchanged.
- `Capture.firstReads.test.tsx:273` was renamed only. Its parenthesis said "(an opening starts the count again)", which is no longer the rule. It now says "(a stream open and silent to its limit proved itself, so the count starts again: FR-772)". Its body is unchanged, and it passes.

## FR-774: the keep-awake setting that cannot be read offers the reset

**Found (differs slightly from the brief's "Today").** When `background.json` cannot be read, the service's `GET /settings/background` does not fail. It answers the default `{ keepAwake: true }` (`apps/library-service/src/routes/transcription-list.ts:42-49`). So the switch is NOT in its "This setting could not be read." state. The unreadable file shows only when a change is saved: `PUT` answers `503 { code: "UNAVAILABLE", message: "The setting for keeping this Mac awake could not be read, so it was not changed.", reason: "background" }`.

On build 17 the switch then showed that refusal through `errorText`, which gives "The library service could not be reached. The setting for keeping this Mac awake could not be read, so it was not changed. background". That is a wrong lead, and it ends with the internal reason word. The offer therefore follows the appearance screen's shape: the reset is offered beside a refused save.

**Built.**
- `api/background.ts:74`: `resetSettings()` sends `POST /settings/reset { file: "background", confirm: true }`.
- `components/SavedSwitch.tsx`: two optional props, `onSaveFailed(err)` (it may return the sentence to show instead of the usual one) and `onSaved()`. Governance passes neither, so it is unchanged.
- `screens/ToolsSetup.tsx:96-195` `KeepAwake`:
  - At a refusal with `UNAVAILABLE`/`background`, the switch shows the service's own sentence and the offer appears.
  - "Reset…" opens a `ChoiceDialog`. A ref guard makes a double press send one request.
  - On success: the dialog closes; the offer goes; a status line appears; the switch is drawn afresh (`key`), so it reads the setting again from the service. While that read is on its way the switch is disabled and shows nothing assumed. Focus goes to the section's heading (an effect after the dialog has restored its own, as in the fonts section).
  - On failure: the sentence appears in the dialog and the offer stays.
  - A later successful save removes the offer.

Only the Optional tools screen has it.

**Researcher-visible sentences (new), word for word:**
- Offer: "The setting for keeping this Mac awake on this computer could not be read, so no change can be saved. If this does not go away, reset it." This is the appearance offer's shape, with the service's own name for the setting.
- Button: "Reset the setting for keeping this Mac awake…"
- Dialog title: "Reset the setting for keeping this Mac awake?"; action: "Reset the setting"; plus "Cancel" (unchanged).
- Dialog text: "This app's setting for keeping this Mac awake on this computer cannot be read. Resetting it puts the setting back to its default, on." and "The unreadable setting is not deleted: it is kept, renamed, in the app's settings folder."
- Fallback for a failed reset with no words of its own from the service: "The setting for keeping this Mac awake could not be reset."
- Status after a reset: "The setting for keeping this Mac awake was reset."
- **Changed:** the refused save now shows only the service's own sentence, "The setting for keeping this Mac awake could not be read, so it was not changed." It no longer starts with "The library service could not be reached." or ends with "background".

**Tests** (`ToolsSetup.test.tsx:608-700`, plus `GovernanceSettings.test.tsx:1316`). The three ToolsSetup tests **failed first** (no offer). The Governance test passed on the code before the mend; it guards the rule now.
- A refused save: the exact alerts are the service sentence and the offer with its button; there is no "could not be reached" and no bare "background".
- Reset: the dialog's words; a double press on "Reset the setting" sends exactly one `POST /settings/reset` with body `{file:"background",confirm:true}`. The read after it is held: meanwhile the box is disabled, the offer and refusal are gone, and the status is shown. Focus is on the section heading (`document.activeElement`). Once released, the box shows the service's answer (`false`, so not assumed).
- A failed reset: the dialog says "Something went wrong."; one request was sent. After "Cancel" the offer is still there, with focus back on its button, and there is no status line.
- Governance: the project switch, refused with the same 503/`background`, shows its alert and no "Reset…" button.

## FR-775: the Recording region keeps its height while the player retries

**Choice.** Reserving for the tallest phase would leave a tall empty strip under every video. I chose instead to **lay the player's words out inside the reserved box** for video, and to reserve the tallest phase only for audio.
- **Video:** the `<video>` has a fixed shape (`aspect-ratio: 16 / 9`, `object-fit: contain`, the existing `max-height: 50vh`). It no longer changes height when metadata does or does not arrive (the 152 px "ready" state came from the element's intrinsic 300×150). The status or alert is an overlay at the top of that box, with tokens `--bg`/`--line`. It scrolls inside itself if it needs more room, and it is `display: none` when empty.
- **Audio:** the element's own height does not change, and a strip of `7rem` below it (scrolling if needed) holds the status or alert with "Try the recording again".

Files: `MediaTicketPlayer.tsx:386-418` (the phase words are wrapped in `.ao-tx__player-note`; the player gets `ao-tx__player--video|audio`; no sentence changed) and `TranscriptViewer.css:15-63`. `lint:css` and `lint:colours` are green.

**Test** (`e2e/capture.spec.ts:386`, beside scenario 9; scenario 9 is untouched):
- A video is captured and transcribed with the fake tools, and its transcript is opened while every `…/media-ticket` request is held by `page.route`.
- The first segment's "Edit" is measured (page top) in three phases: while "Opening the recording…" is shown; at each of the two "Reconnecting the recording…" phases; and after the alert and "Try the recording again".
- A `requestAnimationFrame` sampler also records its top at every frame between, which covers the brief unworded "ready" moments.
- Assert: everything equals the first measurement.

**It failed first** on build 17's player in both browsers. For example, in WebKit the ready frames were at 668 and the given-up state at 774 against 708.

## NEEDS A RULING

1. **(FR-774, small)** The unreadable keep-awake file shows only after a refused save, because the service's GET answers the default without saying the file is unreadable. The pairings list, by contrast, has `unreadable: true` on its read. With a flag on `GET /settings/background`, the screen could offer the reset before anyone presses the switch. That is a service change, outside this batch, so it is not built. I recommend listing it, not doing it now: the default the GET shows (on) is what the service actually uses.
2. **(FR-774)** As a direct part of the offer, I changed the wording of the refused save on this switch (see above). It was misleading ("could not be reached") and showed the internal word "background". Please confirm, or rule that it should stay as it was.

## Found beside the brief

- `errorText` appends a refusal's `reason` verbatim and leads `UNAVAILABLE` with "The library service could not be reached.". Any screen that shows a settings-file refusal through `errorText` alone would show the same internal word. I mended only the keep-awake switch. The appearance and fonts screens use their own wording.
- `GovernanceSettings.test.tsx` prints two pre-existing `[MSW] … without a matching request handler` warnings. They are not from the new test, which was run alone.

## Runs (last summary line of each)

- `Capture.test.tsx` -t FR-772|M4 before the mend: Tests 3 failed | 1 passed (the new ones failed as intended)
- `Capture.test.tsx`: Tests 112 passed (112)
- `Capture.firstReads.test.tsx`: Tests 15 passed (15)
- `ToolsSetup.test.tsx` -t FR-774 before the mend: Tests 3 failed | 42 skipped
- `ToolsSetup.test.tsx`: Tests 45 passed (45)
- `GovernanceSettings.test.tsx`: Tests 79 passed (79)
- `TranscriptViewer.test.tsx`: Tests 66 passed (66)
- `@ao/ui` typecheck: clean (after each item); `@ao/e2e` typecheck: clean
- `lint:css`: clean; `lint:colours`: ok: no hard-coded colours in src/**/*.ts(x)
- e2e `capture.spec.ts -g FR-775` before the mend: 2 failed (chromium, webkit); after it: 2 passed
- e2e `capture.spec.ts` (whole file, after all three): 10 passed (3.0m)

## Fix round (R707)

Three more commits on `t18-a-ui`, head `4f7de2e`; not pushed; `git status --short` empty.
- `b435e78` fix(ui): a connection that stayed open its quiet limit proved itself (FR-772)
- `6fb2f50` fix(ui): the keep-awake refusal and its reset offer are one alert (FR-774)
- `4f7de2e` fix(ui): the player's words stay in the recording's box, its button in view (FR-775)

### FR-772: what proves a connection
**Built.** `Capture.tsx:676-717` and `import/StepRun.tsx:87-126`. Each connection notes `openedAt = Date.now()` in `onOpen`. After it ends, `if (opened && Date.now() - openedAt >= streamQuietMs) proved = true` (Capture `:717`, StepRun `:126`). The other proofs are kept: an event of this project (Capture) or of this batch (StepRun), and the quiet-limit branch. Each screen uses its own existing limit (`streamQuietMs`, default 60 s). No new number and no sentence changed.

**Test helper.** `test/captureService.ts:108,284` adds `keepAlive()`, which writes `: keep-alive` on every open stream, as the service does every 25 s.

**Tests** (fake clock with `shouldAdvanceTime`, the default 60 s limit, a keep-alive every 25 s):
- `Capture.test.tsx:675`: five connections, each held 75 s with keep-alives and then dropped. The notice never comes, and a sixth stream is open. **Failed first** (the 4th `/events` never came: 3).
- `Capture.test.tsx:692`: three connections that carry `library.state` and one keep-alive, then drop at 50 s. The notice comes, there are exactly 3 opens, and no stream is open. Passed before the mend, as a guard.
- The first implementer's test (`library.state` plus another project's event, closed at once) is kept unchanged.
- `ImportWizard.firstReads.test.tsx:361` and `:379`: the same pair for the run step, through a local `/events` handler (`kept()`, :301) that opens with `library.state`. The first **failed first** (3 connections, expected 4). The second passed before the mend.

**Existing test changed: M4** (`Capture.test.tsx:625`). Build 17's body was `setup()` and then, four times, `closeStreams()` followed by waiting for one stream again. The new body:
- turns on the fake clock (`vi.useFakeTimers({ shouldAdvanceTime: true })`, restored at the test's end);
- before each of the four closes, keeps the stream open for 60 s (the limit) with a keep-alive at 25 s and at 50 s (`keptOpen`, :613);
- drops the first implementer's `capture.progress` before each close.

Its assertions are build 17's. It **failed first** on d110303's code.

### FR-774
- **Minor 1:** `ToolsSetup.test.tsx:698`, an `it.each` of three cases: unreachable (`HttpResponse.error()`), a 503 with reason `appearance`, and a 503 with no reason. Each shows one alert with its own words, no offer and no "Reset…" button. It guards correct code. With the mutation "any `UNAVAILABLE`" applied, all 3 failed. The file was restored.
- **Minor 2:** the reset test now presses "Reset the setting" with two `fireEvent.click` in one `act` (:671-675) instead of `userEvent.dblClick`. With the guard removed, it failed with 2 requests. The file was restored.
- **Minor 3:** `SavedSwitch.tsx:42,139-149` adds the optional prop `errorMore`, which is rendered inside the failed save's alert after its sentence (the `id` stays on the sentence). `ToolsSetup.tsx:170-196` passes the offer and its button there. It no longer has an alert of its own. Another refusal clears the offer (`:132-136`), because the offer belongs to the refusal it sits in. The first FR-774 test now expects ONE alert (:645-648). **It failed first** (2 alerts). Governance passes no `errorMore`, so it is unchanged.
- **The one alert, word for word:** "The setting for keeping this Mac awake could not be read, so it was not changed." "The setting for keeping this Mac awake on this computer could not be read, so no change can be saved. If this does not go away, reset it." [button] "Reset the setting for keeping this Mac awake…". No sentence changed.

### FR-775
**CSS** (`TranscriptViewer.css:15-75`, tokens only). The player's words are a flex column with `box-sizing: border-box`. The reviewer's extra 18 px came from padding and border added on top of `max-height`. The given-up `.ao-row` becomes a column: the sentence scrolls (`min-height: 0; overflow-y: auto`) and the button is `flex: none`, so it is always in view under the sentence. The video overlay keeps its inset and `max-height`, and the audio strip stays at `7rem`. Nothing is `overflow: hidden`, so the focus ring is not clipped.

**Browser scenario** (`e2e/capture.spec.ts:396`): one helper, `recordingHoldsStill(kind)`, used by the video test (its old name) and a new audio test (:556). The audio player is reached by rewriting, through `page.route`, the source's recording to `kind: "audio"`, `mime: "audio/mp4"` (the player picks its element by that alone). Steps:
1. At the default window, the phases are measured as before.
2. Given up, `givenUpProblems` (:496) checks, after scrolling only the page: the words stay inside the box; the button is inside the box and inside the words' box; `elementFromPoint` at the button's centre is the button; and the button takes focus. The box is the `<video>`, or for audio the player.
3. At 420 px and `--text-scale: 1.5` (root 24 px), the same checks.
4. Back to the library, the transcript opened again at that size: the phases are measured again (the Edit never moves, at any frame), then the same checks.

**Failed first** with d110303's CSS in both browsers, for both kinds. For example, video: "the button 261-311 is outside the box 8-219"; at its centre was `DIV.ao-tx__toolbar`.

### NEEDS A RULING
- None on the items.
- To note (found, not built): in the e2e WebKit (Linux), after "Try the recording again", the element did not report a second failure. The player stayed silent in its "ready" state, with no words and no button, and asked for no further ticket. Chromium went on. The scenario therefore opens the transcript again rather than pressing the button. Whether a Mac shows this is unknown. I recommend listing it as an FR to check.

### Runs (last line of each)
- `Capture.test.tsx`: 114 passed
- `Capture.firstReads.test.tsx`: 15 passed
- `ImportWizard.firstReads.test.tsx`: 20 passed
- `ImportWizard.test.tsx`: 56 passed
- `ToolsSetup.test.tsx`: 48 passed
- `GovernanceSettings.test.tsx`: 79 passed
- `TranscriptViewer.test.tsx`: 66 passed
- `@ao/ui` and `@ao/e2e` typecheck: clean
- `lint:css`: clean; `lint:colours`: ok
- e2e `capture.spec.ts -g FR-775`, before the CSS: 4 failed; after: 4 passed
- e2e `capture.spec.ts`, whole file: 12 passed (2.9m)
