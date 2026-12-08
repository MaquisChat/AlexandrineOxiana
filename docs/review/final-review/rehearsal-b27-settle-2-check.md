# Check of rehearsal-b27-settle-2.md (group S3)

Checked against the folder `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/rehearsal-b27/` (files `S3-*`). Quoted words were counted with `grep -F -c` (curly quotes copied from the report). Screenshots looked at: S3-S3a-refused.png, S3-S3a-moved.png, S3-S3a-again-at-once.png, S3-S3a-again-2s.png, S3-S3b-returned.png, S3-S3c-picked-other.png. Also compared with `cmp`: refused and moved .txt are byte-identical in S3a, S3b and S3c; S3-S3c-picked.txt = S3-S3c-moved.txt and S3-S3c-picked.png = S3-S3c-moved.png (byte-identical).

## Claims

| # | Claim | Verdict | File |
|---|---|---|---|
| 1 | Worktree branch `rehearsal-r27` at `4a42077` | supported | `git log -1` in the worktree (read now) |
| 2 | Spec copy in the folder | supported | S3-zz-rehearsal-S3.spec.ts.txt |
| 3 | Runs "1 passed (15.4s)", "1 passed (17.3s)", "1 passed (12.2s)" | supported | S3-run-1.log, -2.log, -3.log |
| 4 | Screenshot first, then text "a few ms later" | order supported, "a few ms" NOT supported (never timed; a fullPage screenshot can take tens of ms) | spec lines 49-50 |
| 5 | `installSpeechModel("tiny")` before step 1 | supported | spec line 82 |
| 6 | Step 1 words ("Choose a library", "Library folder", "New library name", "Create a new library in that folder", "Project name", the four boxes, "This project holds identifiable information about people", "Passphrase again", "I have saved the recovery code", "Done") | supported by the script only (the locators passed); none is on a saved screen (grep: 0 in every S3-*.txt; 01-created.txt shows the library after the dialogs) | spec lines 84-103 |
| 7 | "Encrypt this project" ticked and grey | supported (checked true, disabled true) | S3-log.txt 3.606s |
| 8 | "Lock test", "Rehearsal library S3a" | supported | S3-S3a-01-created.txt |
| 9 | "Record a reason" dialog filled ("Reason", "Approved by", "Record reason") | log line supported; the dialog words only in the script | S3-log.txt 4.810s, spec 108-113 |
| 10 | "Save changes", "Saved.", "Every identifiable source records its legal basis" | supported | S3-S3a-02-saved.txt (1 each) |
| 11 | 8-second tone by ffmpeg, DOM drop with `text/uri-list` | supported (player shows 0:08) | spec 123-129, S3-S3a-moved.png |
| 12 | "interview-kumasi.m4a — Stored; …" | supported | S3-S3a-03-dropped.txt |
| 13 | GET /tools held 4 s, request reaches the service at once | supported (6.225s → 10.230s) | spec 57-66, S3-log.txt |
| 14 | Waited 1 s after "Play the recording and transcribe it", then pressed | supported | spec 139-145, log 5.937 → 6.977 |
| 15 | Before the press: selected "medium", four plain entries, Re-transcribe enabled | supported | S3-log.txt 6.946s |
| 16 | 409 with `"reason":"speech-medium"` | supported | S3-log.txt 7.001s |
| 17 | refused screen text incl. the red line about "medium" | supported (1) | S3-S3a-refused.txt, -state.txt, .png (red) |
| 18 | moved: selected tiny, entries with "(not installed)", Re-transcribe enabled, red line still there | supported | S3-S3a-moved.txt, -state.txt |
| 19 | In the picture the line stands in red under list and button, "Install it from the Optional tools screen" a link | supported | S3-S3a-moved.png |
| 20 | Second press: 202, `"model":"tiny"`, `"status":"queued"` | supported | S3-log.txt 10.701s |
| 21 | again-at-once "taken 44 ms after the press" | NOT supported as worded: 10.702 − 10.658 = 44 ms, but "snap" is logged after screenshot, text AND state were all written, and "pressed" is logged after the click returned. 44 ms is an upper bound for the end of the whole snap, not the time of the look | S3-log.txt, spec 47-54, 173-175 |
| 22 | at-once text: the full "Transcribing with the tiny model. …" line and "Stop transcribing" | supported (1) | S3-S3a-again-at-once.txt |
| 23 | at-once: list and Re-transcribe greyed, Stop enabled, `alerts: []` | supported | S3-S3a-again-at-once-state.txt |
| 24 | at-once screenshot: greyed, red line gone, no running line, no Stop | supported | S3-S3a-again-at-once.png |
| 25 | "the first look came 44 ms after the press, after the answer" (COULD NOT; also the summary) | NOT supported, and the screenshot speaks against it. The 202 line is logged by an async response handler after `r.text()` resolved; the screenshot began right after the click returned. The screenshot shows the controls greyed but no "Transcribing with …" line and no Stop button, i.e. a state between the press and the shown run. Nothing in the files puts that screenshot after the 202 answer | S3-log.txt, spec 77-81, S3-S3a-again-at-once.png |
| 26 | again-2s: same line, Stop, no red line, "held speech runs: 1", progress bar | supported | S3-S3a-again-2s.txt, -state.txt, .png |
| 27 | again-ended: every line listed, incl. "Speech recognition (faster-whisper, model tiny), 12/8/2026, 1:04:57 PM — 1 segment flagged", "The new transcript is ready (1 segment is flagged for review). It is shown below.", the three segments, "⚑ Flagged for review: Low confidence", "Transcribe again", the long hint, the four entries | supported (1 each) | S3-S3a-again-ended.txt |
| 28 | again-ended: Re-transcribe enabled, `alerts: []` | supported | S3-S3a-again-ended-state.txt |
| 29 | "Every line of the screen about the transcription or a model, word for word" | partly: the list given omits " Follow playback" and the times/"English" lines (not model lines, so acceptable); the "Version" line is listed | S3-S3a-again-ended.txt |
| 30 | S3b refused / moved same as S3a, red line still there in moved | supported (texts byte-identical) | S3-S3b-refused*.txt, S3-S3b-moved*.txt |
| 31 | Interception removed before leaving | supported | S3-log.txt 10.357s |
| 32 | "Back to library" is a link at the top left | supported | any transcript .png |
| 33 | library: heading "Rehearsal library S3b", "Lock test", the drop line, "Transcribe everything without a transcript", "1 source", "interview-kumasiNeeds review", no alert, the Stored line gone | supported (Stored line: 0) | S3-S3b-library.txt, -state.txt |
| 34 | Clicked "interview-kumasi", then "Play the recording and transcribe it", waited 2 s | supported by script only (no screen saved between; "Play …" is not in S3-S3b-library.txt because the panel was not open) | spec 197-199 |
| 35 | returned: red line gone, tiny selected, entries, Re-transcribe enabled, `alerts: []` | supported | S3-S3b-returned.txt, -state.txt, .png |
| 36 | S3b step 6: 202 tiny, ended with "1:05:23 PM — 1 segment flagged" and "The new transcript is ready …" | supported | S3-log.txt 14.201s, S3-S3b-returned-ended.txt |
| 37 | S3b stand-in not held in step 6 | supported (released at end of upToMoved, not held again) | spec 157, 202 |
| 38 | S3c: hold of GET /tools stayed on | supported (release never called) | spec 214 |
| 39 | picked-other: "small (fast) (not installed)" selected, Re-transcribe disabled, both lines present | supported; note only the "medium" line is red/role=alert, the "small" line is a plain grey box | S3-S3c-picked-other.txt, -state.txt, .png |
| 40 | picked: tiny selected, Re-transcribe enabled, red line about "medium" still there | supported (screen identical to moved) | S3-S3c-picked.txt, -state.txt |
| 41 | COULD NOT: "whether the screen asked GET /tools again then was not logged" | NOT supported: the spec's route handler logs "GET /tools reached the service" for every GET /tools while the hold is on. In S3a (hold on to the end) there is no such line after 6.225s, so the log does show that no further GET /tools went out by HTTP during the second press and the run (same in S3c after the two picks) | spec 57-67, S3-log.txt |
| 42 | `e2e/zz-rehearsal-S3.spec.ts` removed; worktree `pw-out-S3` never existed; `pw-out-S3` in the scratch folder | supported now (files absent / present, empty) | ls, read now |
| 43 | `git status --short` printed nothing | supported now | git status, read now |
| 44 | `pgrep` found nothing (exit 1) | no file shows it; true when checked now (exit 1) | none |
| 45 | "as S1 found" (fault 1) | no S1 file in this evidence set; not checked | none |

Times: every time the report gives (44 ms; 4 s hold; 1 s and 2 s waits; 1:04:57 PM and 1:05:23 PM; run durations) agrees with S3-log.txt, the run logs and the 202 bodies (startedAt 13:04:55.210Z and 13:05:22.840Z), apart from the meaning of the 44 ms (claim 21).

## CARDS

Sentence 1. Every quoted string is on a saved screen ("Re-transcribe", the red line about "medium", "Speech model", "tiny (quickest, least accurate)", "Transcribing with the tiny model. This can take several minutes. …", "Stop transcribing"). Problems:
- "the list under “Speech model”": in every screenshot the list stands to the right of "Speech model", not under it.
- "shows “tiny (quickest, least accurate)”" is a sign a person can use (the closed list shows "medium" when refused and "tiny …" when moved, S3-S3a-refused.png / moved.png), but the entry "tiny (quickest, least accurate)" is in the open list already at the refusal. A firmer sign, unsaid: the other entries get "(not installed)".
- "(or the model you installed)": not rehearsed; the running line would then name another model, which no screen shows.
- "too early" and "red" are not screen words (red comes only from the pictures); acceptable as description.
- Unsaid: what happens if the person presses again before the list has moved (not rehearsed), and what to do if the list never moves.

Sentence 2. "The new transcript is ready (1 segment is flagged for review). It is shown below." is on S3-S3a-again-ended.txt and S3-S3b-returned-ended.txt. Problems:
- "(the number of flagged segments depends on the recording)" is from no screen; the wording for 0 or 2+ segments was never seen.
- Unsaid: the new line under "Version", "Speech recognition (faster-whisper, model tiny), <date> — N segment flagged", and the "⚑ Flagged for review: Low confidence" mark that a person meets.
- "Choosing another model in the list and then yours again does not remove the red line" tells a person what not to rely on, not what to do; it also leaves unsaid that while "small (fast) (not installed)" is chosen a second line "The speech model “small” is not installed on this computer. Install it from the Optional tools screen." appears and "Re-transcribe" goes grey (S3-S3c-picked-other.*). Whether pressing "Re-transcribe" after picking tiny by hand would work (button enabled, S3-S3c-picked-state.txt) was not rehearsed, so the card cannot say.
- "pressing “Back to library” and opening the recording again with “Play the recording and transcribe it”" skips the step in between: clicking "interview-kumasi" in the list of sources to open its panel (spec line 197). As written a person on the Library screen finds no "Play the recording and transcribe it" (0 in S3-S3b-library.txt).
- In S3b the GET /tools hold was removed before leaving, so the return proves only that the red line is gone after leaving when the tools answer comes fast; the card does not say it was otherwise.
- Its evidence list in the report omits S3-S3c-picked-state.txt (named in the summary).

## Count

45 claims checked; 4 not supported as stated (4, 21, 25, 41), 2 with no file (44, 45), the rest supported. CARDS: 2 sentences, 9 problems (above).
