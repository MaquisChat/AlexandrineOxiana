# Rehearsal of build 27: after an early, refused "Re-transcribe" (group S3)

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/rehearsal`, branch `rehearsal-r27` at `4a42077` (not moved, installed or rebuilt). Evidence folder: `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/rehearsal-b27/` (below: "the folder").

In the folder, for every step: `S3-<scenario>-<step>.png` (the screenshot), `S3-<scenario>-<step>.txt` (the page's innerText), `S3-<scenario>-<step>-state.txt` (written by the spec: the heading, the "Speech model" list's selected entry, whether it is greyed, its entries, whether "Re-transcribe" and "Stop transcribing" are there and enabled, every `role="alert"` text, every line of the page that speaks of a model or of transcription, how many transcriptions the speech stand-in held, the address). `S3-log.txt` is the spec's running log (times, and the service's answers to `POST …/transcribe`). In each step the screenshot was taken first and the text right after it (a few ms later).

How it was driven: one spec `e2e/zz-rehearsal-S3.spec.ts` (no helper files; written fresh, no copy of the earlier "zz-rehearsal-S" spec was in the folder), run with the set-up paper's command, one test at a time with `-g`, output folder `pw-out-S3` (in the folder, as the set-up command puts it). Runs: `S3-run-1.log` (S3a, "1 passed (15.4s)"), `S3-run-2.log` (S3b, "1 passed (17.3s)"), `S3-run-3.log` (S3c, "1 passed (12.2s)"). Copy of the spec: `S3-zz-rehearsal-S3.spec.ts.txt` in the folder.

Common set-up and steps 1 to 3 (all three scenarios, each in a fresh library made by the test): `installSpeechModel("tiny")` before step 1 (only "tiny" installed).
1. "Choose a library": a folder in "Library folder", "Rehearsal library S3a" (S3b, S3c) in "New library name", "Create a new library in that folder". "New project": "Lock test" in "Project name"; "University IRB", "GDPR", "HIPAA", "Funder DMP" unticked; "This project holds identifiable information about people" ticked; "Encrypt this project" was ticked and grey (S3-log.txt "encrypt checked true disabled true"); passphrase in "Passphrase" and "Passphrase again", "Create project", "I have saved the recovery code", "Done" (S3-S3a-01-created.png/.txt).
2. "Governance and records", clicked "Every identifiable source records its legal basis", the "Record a reason" dialog opened and was filled ("Reason", "Approved by", "Record reason"; S3-log.txt "Record a reason dialog filled"), "Save changes", "Saved." (S3-S3a-02-saved.png/.txt), "Back to library".
3. An 8-second tone `interview-kumasi.m4a` (ffmpeg) dropped on "Drop PDFs, EPUBs, images, audio or video here to attach them." (DOM drop with a `text/uri-list`): "interview-kumasi.m4a — Stored; …" (S3-S3a-03-dropped.png/.txt).
Then (step 2 of the task): clicked "interview-kumasi" in the list (the panel, S3-S3a-04-panel.png/.txt), turned on the hold of the answer of `GET /tools` for 4 s (Playwright request interception: the request reaches the service at once, its answer is handed to the page 4 s later), held the speech stand-in, clicked "Play the recording and transcribe it", waited 1 s, pressed "Re-transcribe".

---

## S3a. Press again

1. Steps 1 to 3 as above.
2. "refused". Before the press (S3-log.txt): selected "medium", entries "tiny (quickest, least accurate)", "small (fast)", "medium", "large-v3 (most accurate, slowest)", "Re-transcribe" there, enabled. The press: the service answered 409 with `"reason":"speech-medium"` (S3-log.txt). The screen: "Speech model" / "tiny (quickest, least accurate)" / "small (fast)" / "medium" / "large-v3 (most accurate, slowest)" / "Re-transcribe" / "The speech model “medium” is not installed on this computer, so nothing was transcribed with it. Install it from the Optional tools screen." (S3-S3a-refused.txt); selected "medium", "Re-transcribe" enabled, held speech runs 0 (S3-S3a-refused-state.txt).
3. "moved". After the held answer was handed over (S3-log.txt "GET /tools answer handed to the page"): selected "tiny (quickest, least accurate)", entries "small (fast) (not installed)", "medium (not installed)", "large-v3 (most accurate, slowest) (not installed)", "Re-transcribe" there, enabled (S3-S3a-moved-state.txt). The red line "The speech model “medium” is not installed on this computer, so nothing was transcribed with it. Install it from the Optional tools screen." is still there (S3-S3a-moved.txt); in the picture it stands in red right under the list and the button, with "Install it from the Optional tools screen" as a link (S3-S3a-moved.png, looked at).
4. Held the speech stand-in again and pressed "Re-transcribe" (the hold of `GET /tools` was left on in S3a). The service answered 202 with `"model":"tiny"`, `"status":"queued"` (S3-log.txt).
   - "again-at-once" (taken 44 ms after the press): the text has "Transcribing with the tiny model. This can take several minutes. You can leave this screen: the transcription goes on, and the new version will appear under Version. Re-transcribe is off for this source until it finishes." and "Stop transcribing" (S3-S3a-again-at-once.txt); the list and "Re-transcribe" greyed, "Stop transcribing" enabled, no alert (S3-S3a-again-at-once-state.txt: `alerts: []`). The red line about "medium" is gone. The screenshot, taken a few ms before the text, shows the list and "Re-transcribe" greyed, the red line gone, and not yet the "Transcribing with …" line nor "Stop transcribing" (S3-S3a-again-at-once.png, looked at). Whether the red line went at the press itself or when the service answered was not seen (no look between the two).
   - "again-2s": the same line "Transcribing with the tiny model. This can take several minutes. …" and "Stop transcribing", no red line (S3-S3a-again-2s.txt, -state.txt "held speech runs: 1"). In the picture: the line under the list, a progress bar, the button "Stop transcribing" under it (S3-S3a-again-2s.png, looked at).
5. "again-ended" (stand-in released, the run ended). Every line of the screen about the transcription or a model, word for word (S3-S3a-again-ended.txt, S3-S3a-again-ended-state.txt):
   - "Transcript: interview-kumasi"
   - "Version"
   - "Speech recognition (faster-whisper, model tiny), 12/8/2026, 1:04:57 PM — 1 segment flagged"
   - "The new transcript is ready (1 segment is flagged for review). It is shown below."
   - (the three segments "Welcome to the market in Kumasi.", "The traders open their stalls before sunrise." with "⚑ Flagged for review: Low confidence", "Prices are agreed by talking, never written down.")
   - "Transcribe again"
   - "Runs speech recognition on this computer again and adds the result as a new version; earlier versions are kept. This can take several minutes for a long recording. Leaving this screen does not stop it: the new version appears under Version when it finishes."
   - "Speech model" / "tiny (quickest, least accurate)" / "small (fast) (not installed)" / "medium (not installed)" / "large-v3 (most accurate, slowest) (not installed)"
   - "Re-transcribe" (enabled)
   - The red line about "medium" is not there (`alerts: []`).

So: a second press of "Re-transcribe", once the list shows "tiny (quickest, least accurate)", starts a run with the tiny model, and the red line about "medium" goes away (by the first look after the press).

## S3b. Leave and return

1. to 3. As S3a: refused (S3-S3b-refused.txt, the same red line, selected "medium" in S3-S3b-refused-state.txt) and moved (S3-S3b-moved.txt, -state.txt: selected "tiny (quickest, least accurate)", the red line still there). Then the interception was removed (S3-log.txt "interception removed").
4. Pressed "Back to library" (a link at the top left). "library": the screen left: heading "Rehearsal library S3b", the Library screen with "Lock test", "Drop PDFs, EPUBs, images, audio or video here to attach them.", "Transcribe everything without a transcript", "1 source", "interview-kumasiNeeds review" (S3-S3b-library.txt). No message about the transcription or about "medium": no alert (S3-S3b-library-state.txt `alerts: []`); the only line about transcription is "Transcribe everything without a transcript". (The "interview-kumasi.m4a — Stored; …" line from the drop is no longer there either.)
5. Clicked "interview-kumasi" in the list, then "Play the recording and transcribe it", waited 2 s. "returned": the red line is gone; "Speech model" / "tiny (quickest, least accurate)" / "small (fast) (not installed)" / "medium (not installed)" / "large-v3 (most accurate, slowest) (not installed)" / "Re-transcribe" (S3-S3b-returned.txt); selected "tiny (quickest, least accurate)", "Re-transcribe" enabled, `alerts: []` (S3-S3b-returned-state.txt).
6. Pressed "Re-transcribe" (stand-in not held); the service answered 202 with `"model":"tiny"` (S3-log.txt). "returned-ended": "Speech recognition (faster-whisper, model tiny), 12/8/2026, 1:05:23 PM — 1 segment flagged" / "The new transcript is ready (1 segment is flagged for review). It is shown below." / "Welcome to the market in Kumasi." (S3-S3b-returned-ended.txt); selected "tiny (quickest, least accurate)", no alert (S3-S3b-returned-ended-state.txt). The running state ("Transcribing with …") was not seen in this scenario (the stand-in answers at once and no picture was taken during the run).

## S3c. Pick by hand

1. to 3. As S3a: refused (S3-S3c-refused.txt) and moved (S3-S3c-moved.txt, -state.txt, the red line there). The hold of `GET /tools` stayed on.
4. In the list picked "small (fast) (not installed)" ("picked-other"): "Re-transcribe" greyed (S3-S3c-picked-other-state.txt "there, disabled"), and two lines: "The speech model “small” is not installed on this computer. Install it from the Optional tools screen." and "The speech model “medium” is not installed on this computer, so nothing was transcribed with it. Install it from the Optional tools screen." (S3-S3c-picked-other.txt). Then picked "tiny (quickest, least accurate)" again by hand ("picked"): the line about "small" went, "Re-transcribe" enabled, but the red line "The speech model “medium” is not installed on this computer, so nothing was transcribed with it. Install it from the Optional tools screen." is STILL there (S3-S3c-picked.txt, S3-S3c-picked-state.txt). Picking by hand does not clear it.

---

## CARDS

Sentences for card T1 (after step 4), built from the saved screens:

1. If you pressed “Re-transcribe” too early and see in red “The speech model “medium” is not installed on this computer, so nothing was transcribed with it. Install it from the Optional tools screen.”, wait until the list under “Speech model” shows “tiny (quickest, least accurate)” (or the model you installed), then press “Re-transcribe” again: you should then see “Transcribing with the tiny model. This can take several minutes. …” and a button “Stop transcribing”, and the red line goes away.
   Evidence: S3-S3a-refused.txt, S3-S3a-moved.txt, S3-S3a-again-at-once.txt, S3-S3a-again-2s.txt, S3-S3a-again-at-once-state.txt (`alerts: []`).
2. When it has finished you see “The new transcript is ready (1 segment is flagged for review). It is shown below.” (the number of flagged segments depends on the recording). Choosing another model in the list and then yours again does not remove the red line; pressing “Back to library” and opening the recording again with “Play the recording and transcribe it” does.
   Evidence: S3-S3a-again-ended.txt, S3-S3c-picked.txt, S3-S3b-returned.txt, S3-S3b-returned-state.txt.

---

## FAULTS MET

- The red line about "medium" stays after the list has moved to "tiny (quickest, least accurate)" (as S1 found; seen again in S3-S3a-moved.txt, S3-S3b-moved.txt, S3-S3c-moved.txt).
- Picking another entry in the list and then the installed model again by hand does not clear that red line: the screen shows "tiny (quickest, least accurate)" selected, "Re-transcribe" enabled, and the refusal about "medium" under it (S3-S3c-picked.txt, S3-S3c-picked-state.txt). While "small (fast) (not installed)" was picked, two "not installed" lines stood one under the other (S3-S3c-picked-other.txt).
- Not faults, for the record: a second press clears the red line and runs with tiny (S3a); leaving with "Back to library" and coming back clears it (S3b). No fault met in the leave-and-return path.

## COULD NOT

- A real speech model and a slow computer: the stand-in and a 4-second hold of the answer of `GET /tools` were used instead.
- Exactly when, between the second press and the service's 202 answer, the red line disappears: not seen (the first look was 44 ms after the press, after the answer).
- In S3a the hold of `GET /tools` was left on during the second press; whether the screen asked `GET /tools` again then was not logged (not seen).
- In S3b step 6 the run itself ("Transcribing with …", "Stop transcribing") was not seen: the stand-in was not held and answered at once.
- "Install it from the Optional tools screen" (a link in the red line) was not followed.

## End

The spec was copied to `S3-zz-rehearsal-S3.spec.ts.txt` in the folder and `e2e/zz-rehearsal-S3.spec.ts` was removed by its exact name. The folder `/home/user/AlexandrineOxiana/.claude/worktrees/rehearsal/pw-out-S3` never existed (the set-up command puts `pw-out-S3` in the scratch folder, where it stays), so nothing was removed there. `git -C /home/user/AlexandrineOxiana/.claude/worktrees/rehearsal status --short` printed nothing. `pgrep -fa "library-service|vite|media_worker|chromium|playwright"` found nothing (exit 1). All three runs ended in the foreground.
