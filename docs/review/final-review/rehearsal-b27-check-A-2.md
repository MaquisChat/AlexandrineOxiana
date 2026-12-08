# Second check of rehearsal-b27-A.md (group A: T3, T4, T6 on build 27)

Checked by reading only: the report, the owner's cards T3, T4 and T6 in docs/review/test-build-26.md, the brief, the first check (rehearsal-b27-check-A.md), and the evidence files A-* in /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/rehearsal-b27. Nothing was run except grep and a small text-matching script (kept in the scratchpad folder check2) that takes every quoted string of each report line and looks for it, by exact match, in the evidence files named on that line, then in all A-*.txt files. Every miss was then checked by hand. Screenshots looked at: A-r2-C2-08-library-running.png, A-r2-C2L-08-library-running.png, A-r2-C1-22b-typed.png, A-C1-07-search-before.png, A-C1-13b-search-control.png.

Every evidence file the report names exists.

## Second-pass lines first

- L9 "Source details" is only the panel's aria-label, not on screen; headings are the title, "Files", "Cite": OK, A-r2-C1-04-panel-name.txt (innerText false in panel and page; headings H2 interview-kumasi, H3 Files, H3 Cite), A-r2-C1-04-source-panel.txt.
- L43 "2 sources": OK, A-r2-C1-20-dropped-second.txt.
- L43 "Play the recording and transcribe it" and "Files" "2026-12-08 Unknown - interview-accra.m4a.enc audio · 70 KB · encrypted": OK, A-r2-C1-20b-source-panel-second.txt.
- L43 list on "tiny (quickest, least accurate)": OK, A-r2-C1-21-selected.txt.
- L43 "The new transcript is ready (1 segment is flagged for review). It is shown below.": OK, A-r2-C1-21-transcribed-second.txt.
- L43 "Text of the segment at 0:00" with "Done", and NO "Save edits as a new version" before typing: OK, A-r2-C1-22a-editing.txt (count 0 for the button).
- L43 typed "Welcome to the market in Accra.": OK, A-r2-C1-22b-typed-value.txt and the screenshot A-r2-C1-22b-typed.png.
- L43 "Save edits as a new version", "Discard edits", "Edits not saved yet.", "Edited, not saved" after typing: OK, A-r2-C1-22b-typed.txt and .png.
- L43 after "Done" the segment reads "Welcome to the market in Accra.", the button still there: OK, A-r2-C1-22c-after-done.txt.
- L43 "Saved as a new version. The version it was edited from is kept.": OK, A-r2-C1-22d-saved-version.txt.
- L43 "Version" holds "Speech recognition (faster-whisper, model tiny), 12/8/2026, 11:58:28 AM — 1 segment flagged" and "Edited by a person, 12/8/2026, 11:58:28 AM" (A-C1-22-versions.txt): PROBLEM. The sentence stands inside the second-pass walk and reads as that walk's result, but its file and times are from the first pass. The second-pass evidence of the same moment, A-r2-C1-22d-saved-version.txt, says "Speech recognition (faster-whisper, model tiny), 12/8/2026, 12:12:08 PM — 1 segment flagged" and "Edited by a person, 12/8/2026, 12:12:09 PM".
- L42 (first-pass step 11, left unchanged) "Play the recording and transcribe it", "Done", "Save edits as a new version": PROBLEM. The words are still in none of the files this line names (A-C1-20-dropped-second.txt, A-C1-21-selected.txt, A-C1-21-transcribed-second.txt, A-C1-22-saved-version.txt). The second pass found them in a redone walk, but the report itself says that walk was in another state (the first source not transcribed nor destroyed), so the first-pass sentence about the walk after a destruction still has no evidence of its own. The rest of L42 is OK.
- L71 "quarter of a second" withdrawn; the first walk's log has only 12.992 s and 23.163 s: OK, A-C2-log.txt.
- L72 "A2 C2": pressed 52 ms after the stand-in held it and 155 ms after the line; "Transcribing recordings 5/100" with a bar 193 ms after the press: OK, A-r2-C2-log.txt, A-r2-C2-08-library-running.txt, A-r2-C2-08-library-running.png (looked at: the line and bar at the top right).
- L72 "A2 C2L": pressed 1570 ms after the hold (1667 ms after the line); "Transcribing recordings NOT seen within 10 s of Back to library": OK, A-r2-C2L-log.txt, A-r2-C2L-08-library-running.txt, A-r2-C2L-08-library-running.png (looked at: no line, the tall empty band).
- L73 log "certificate heading count reached 1 at 483 ms" and 499 ms: OK, A-C2-log.txt, A-C2b-log.txt.
- L73 C2 timeline: entry at +338 ms with no "Checking…" and no audit line while "interview-kumasi (1 file)" still listed; +454 ms "Nothing is due for destruction." and "Checking…"; +483 ms the audit line; dialog closed at 477 ms: OK, A-C2-10e-card-timeline.txt, A-C2-log.txt.
- L73 C2b: entry at +342 ms with "Checking…" and "interview-kumasi (1 file)" still listed; +470 ms "Nothing is due for destruction." with the audit line; dialog closed 493 ms: OK, A-C2b-10e-card-timeline.txt, A-C2b-log.txt.
- L73 "A2 C2" +300 (dialog gone, no line, recording listed), +304 "Checking…" (recording listed), +315 "Nothing is due for destruction.", +318 audit line: OK, A-r2-C2-10e-card-timeline.txt, A-r2-C2-10-summary.txt.
- L73 "A2 C2L" +134, +142, +151, +162 ms in the same order: OK, A-r2-C2L-10e-card-timeline.txt, A-r2-C2L-10-summary.txt.
- L73 in neither second-pass run was the certificate in the card while the dialog was open: OK, both timelines mark "[dialog closed]" at the first state with the certificate.
- L73 the certificate words "Destruction certificate destruction-2026-12-08 1200.json.enc", "1 file destroyed on 2026-12-08T12:00:47.355Z by root.", "2026-12-08T12:00:47.355Z — Backups holding them: no listed backup held these files.", "This certificate matches the project's audit log.", "Saved as Projects/Destroy running/retention/destruction-2026-12-08 1200.json.enc", "Copy the reading": OK, A-C2-10f-after-destroy-card.txt. No "stopped": OK, A-C2-10f-after-destroy.txt (count 0).
- L73 explanation from reading ReasonDialog.tsx: OK; it is marked as an explanation of something seen, which the brief allows.
- L102 T4 proposed bracket: OK as proposed text; the evidence it names bears it out (missing line in A-C2-10e, A-r2-C2-10e, A-r2-C2L-10e; "Checking…" first in A-C1-10e), all within half a second.
- L104 C2 order (no line +338 to +454, "Checking…" +454, replaced +483), second pass +300/+304/+318 and +134/+142/+162: OK, the same timeline files.
- L112 T6 third point: certificate first while "interview-kumasi (1 file)" still listed, "Nothing is due for destruction." after it, in all four walks, with the times given: OK, A-C2-10e, A-C2b-10e, A-r2-C2-10e, A-r2-C2L-10e card timelines; end state OK, A-C2-10f-after-destroy-card.txt, A-r2-C2-10f-after-destroy-card.txt.
- L116 and L118 new T6 text and the list of changes: OK; it uses only what the evidence shows; box closed 300 ms and 134 ms in the second pass, A-r2-C2-10-summary.txt, A-r2-C2L-10-summary.txt; "Transcribing recordings" gone after the destruction, A-C2-13-library-after.txt, A-C2b-13-library-after.txt (count 0).

## The rest of the report

- L9 descriptions of the evidence kinds (card, panel, dialog, selected, tmp, timeline files): OK, the files exist and hold what is said.
- L21 C1 step 1: "Choose a library", "Library folder", "New library name", "Create a new library in that folder": OK, A-C1-00-choose-library.txt. "New project", "Project name", the four rule boxes, "This project holds identifiable information about people", "Encrypt this project", the encryption sentence: OK, A-C1-01a-newproject-dialog-dialog.txt; box states OK, A-C1-log.txt. "Passphrase", "Passphrase again", "Create project", "Save the recovery code", the recovery sentence, "I have saved the recovery code", "Done", greyed before the tick: OK, A-C1-01b-recovery-dialog.txt, A-C1-01c-recovery-ticked-dialog.txt, A-C1-log.txt.
- L22 "Governance and records", "Consent and provenance", "Every identifiable source records its legal basis", "Record a reason", the reason sentence, "Reason", "Approved by", "Record reason", "Cancel": OK, A-C1-01d-project-made.txt, A-C1-02a-reason-dialog-dialog.txt. "Save changes", "Saved.", "Back to library": OK, A-C1-02b-saved.txt.
- L23 the drop line and "1 source": OK, A-C1-03-dropped.txt. Panel "Close", "Edit details", "Recheck", "Play the recording and transcribe it", "Files" line: OK, A-C1-04-source-panel.txt. "Transcript: interview-kumasi", "Version", "No transcript yet", "Transcribe again", "Speech model", "Re-transcribe": OK, A-C1-05-transcript-before.txt. One audio element: OK, A-C1-log.txt. "tiny (quickest, least accurate)": OK, A-C1-05-selected.txt, A-C1-06-selected.txt. No "not installed" line: OK, "(not installed)" appears only inside the other list options, no "… is not installed on this computer" notice. The ready sentence, the version line with 11:57:06 AM, the three segments: OK, A-C1-06-transcribed.txt.
- L24 "Search sources", "Kumasi", "1 source", "interview-kumasi": OK, A-C1-07-search-before.txt and .png (looked at: Kumasi in the box). "zzqxv", "0 sources": OK, A-C1-07b-search-control.txt and A-C1-07b-search-control.png (typed value not in innerText; visible in the screenshot). .tmp empty: OK, A-C1-07-tmp.txt.
- L25 "Nothing is due for destruction.", "No destruction certificate has been written for this project.": OK, A-C1-08-governance-before-date-card.txt. No reason box (count 0), card read 201 ms after "Saved.": OK, A-C1-log.txt. "Due for destruction" / "interview-kumasi (1 file)": OK, A-C1-08a-saved-at-once-card.txt, A-C1-08b-saved-3s-card.txt.
- L26 the same after reopening: OK, A-C1-09-reopened-card.txt.
- L27 dialog words "Destroy raw data", the box sentence, "Type destroy to confirm", "Destroy permanently", "Cancel": OK, A-C1-10b-dialog-dialog.txt. Greyed until typed: OK, A-C1-log.txt. Busy and unchanged words: OK, A-C1-10c-dialog-while-working.txt ("true|…"). Closed 324 ms: OK, A-C1-log.txt. Card at close with "Checking…": OK, A-C1-10d-card-at-close.txt. +329 ms "Checking…", +356 ms audit line: OK, A-C1-10e-card-timeline.txt.
- L28 .tmp empty right after, after the certificate, a minute later; only txn and trash files (71765 bytes) during it: OK, A-C1-10d-right-after-tmp.txt, A-C1-10g-just-after-certificate-tmp.txt, A-C1-10h-a-minute-later-tmp.txt, A-C1-10i-tmp-events.txt.
- L29 to L36 the seven certificate elements in order: OK, A-C1-10f-after-destroy-card.txt.
- L37 "Kumasi" "1 source", "zzqxv" "0 sources": OK, A-C1-13-search-after.txt, A-C1-13b-search-control.txt and .png (looked at). "Open the transcript", "Files" still with the recording: OK, A-C1-14-source-after-panel.txt. "This source has no recording to play. Its transcript is shown below.", "Transcribe again", "This source has no recording to transcribe.": OK, A-C1-15-transcript-after.txt. No audio element: OK, A-C1-log.txt.
- L38 "Edit", "Text of the segment at 0:00", "Done", "Save edits as a new version", "Discard edits", "Edits not saved yet.", "Edited, not saved": OK, A-C1-16a-editing.txt. (Note, not counted: A-C1-16a-editing.txt shows the save button with the box open while A-r2-C1-22a-editing.txt shows none before typing; the report does not say why the two differ.) Typed sentence, "Done": OK, A-C1-16b-edited.txt and log. The refusal sentence: OK, A-C1-17-save-edit-after.txt. .tmp empty: OK, A-C1-17-end-tmp.txt.
- L39 "You have edits that are not saved. Save them as a new version or discard them first.": OK, A-C1-18-leave-with-unsaved-edits.txt. "Discard edits": OK, A-C1-18b-discarded.txt.
- L42 "2 sources", "tiny (quickest, least accurate)", "Re-transcribe", "The new transcript is ready …", "Edit", "Welcome to the market in Accra.", "Saved as a new version. The version it was edited from is kept.", "This version was edited by a person. …", "Edited by a person — not checked": OK, A-C1-20-dropped-second.txt, A-C1-21-selected.txt, A-C1-21-transcribed-second.txt, A-C1-22-saved-version.txt. (The three missing words are the PROBLEM above.)
- L44 "Due for destruction" / "interview-accra (1 file)": OK, A-C1-23-governance-second-card.txt. Same dialog words: OK, A-C1-24b-dialog-dialog.txt. About 1.8 s after the version: OK, A-C1-log.txt (1823 ms). Dialog closed after 317 ms: OK, A-C1-log.txt. "Checking…" at +144 ms: OK, A-C1-24e-card-timeline.txt.
- L44 "the standing line at 340 ms" (A-C1-log.txt): PROBLEM. The log's 340 ms is the test's lookup after the dialog had gone, the same lookup the second pass withdrew for C2. The card timeline of this very step, A-C1-24e-card-timeline.txt, shows "This certificate matches the project's audit log." for the new certificate already at +293 ms, and at +144 ms the new certificate with "Checking…" and "Nothing is due for destruction." while the dialog was still open (it closed at 317 ms). So the certificate came before the box closed here too, which the report does not say for C1.
- L44 the second certificate's words, "1 file destroyed on 2026-12-08T11:58:29.780Z by root.", the backups line, the audit line, "Saved as Projects/Destroy test/retention/destruction-2026-12-08 1158.json.enc", "Copy the reading", the first certificate under it: OK, A-C1-24f-after-destroy-card.txt. .tmp before, right after, 5 s later empty; txn and trash 71824 bytes: OK, A-C1-24a, A-C1-24d, A-C1-24h, A-C1-24i files.
- L45 "Open the transcript", the human-edit file line with "337 bytes", the recording still "70 KB": OK, A-C1-25-source-after-second-panel.txt. Transcript screen words, both versions, "Edited by a person — not checked": OK, A-C1-26-transcript-after-second.txt.
- L48 to L52 differences from build 26 (324 and 317 ms, about 30 ms of "Checking…", .tmp files, the new refusal line): OK, A-C1-log.txt, A-C1-10e-card-timeline.txt, A-C1-18-leave-with-unsaved-edits.txt.
- L62 C2 step 1 dialogs and drop line: OK, A-C2-01a, A-C2-01b, A-C2-02a, A-C2-02b, A-C2-03 files.
- L63 no reason asked, 202 ms, "Due for destruction" / "interview-kumasi (1 file)", the same 3 s later: OK, A-C2-log.txt, A-C2-04a-saved-at-once-card.txt, A-C2-04b-saved-3s-card.txt.
- L64 panel words: OK, A-C2-05-source-panel.txt. "tiny (quickest, least accurate)": OK, A-C2-06-selected.txt. No "not installed" notice: OK, A-C2-06-transcript-before.txt (only the list options). The "Transcribing with the tiny model. …" sentence and "Stop transcribing": OK, A-C2-07-transcribing.txt. List greyed: OK, A-C2-07-selected.txt. The four .tmp lines with 71711 bytes: OK, A-C2-07-while-running-tmp.txt and A-C2-log.txt.
- L71 header did NOT show "Transcribing recordings" in C2: OK, A-C2-log.txt, A-C2-08-library-running.txt (count 0). C2b pressed 167 ms after the line, "Transcribing recordings 5/100": OK, A-C2b-log.txt, A-C2b-08-library-running.txt. JobsIndicator explanation: OK, marked as an explanation and "not rehearsed" for the real model.
- L73 "Due for destruction" / "interview-kumasi (1 file)": OK, A-C2-09-governance-card.txt. .tmp before: OK, A-C2-10a-before-destroy-tmp.txt. The box sentence: OK, A-C2-10b-dialog-dialog.txt. Busy, unchanged: OK, A-C2-10c-dialog-while-working.txt. Closed 477 ms, "held transcriptions after the destruction: 0": OK, A-C2-log.txt. C2b closed 493 ms: OK, A-C2b-log.txt, A-C2b-10f-after-destroy-card.txt.
- L74 rename of the worker folder, the 0-byte file, txn and trash 71765 bytes, empty right after, a minute later and at the end; C2b the same: OK, A-C2-10i-tmp-events.txt, A-C2-10d-right-after-tmp.txt, A-C2-15-a-minute-later-tmp.txt, A-C2-16-end-tmp.txt, A-C2b-10i-tmp-events.txt, A-C2b-10d-right-after-tmp.txt, A-C2b-15-5s-later-tmp.txt.
- L75 no "Transcribing recordings" after: OK, A-C2-13-library-after.txt, A-C2b-13-library-after.txt (count 0). Panel "Close", "Edit details", "Recheck", neither "Play the recording and transcribe it" nor "Open the transcript" (count 0), the recording still in "Files": OK, A-C2-14-source-after-panel.txt, A-C2-15-source-a-minute-later-panel.txt, A-C2-16-after-release-panel.txt, A-C2b-14-source-after-panel.txt.
- L78 to L81 differences from build 26 (the header line, 477 and 493 ms, the renamed folder): OK, the same files.
- L125 to L131 faults met, with their quoted words ("2026-12-08 Unknown - interview-kumasi.m4a.enc audio · 70 KB · encrypted", the two red lines, "Stored; it needs review: …", "Needs review"): OK, A-C1-14-source-after-panel.txt, A-C2-14-source-after-panel.txt, A-C1-17-save-edit-after.txt, A-C1-18-leave-with-unsaved-edits.txt, A-C1-03-dropped.txt, A-C1-07-search-before.png (badge seen).

## CARDS section against the owner's T3, T4 and T6

T3 (report: unchanged in its steps, one sentence of "You should see" to adjust):
- Steps 1 to 8 as written: OK, walked in C1 with the files named at L91.
- Step 3 "“1 source”, your recording": OK, A-C1-07-search-before.txt.
- Step 4 no reason, "(title) (1 file)" right after "Saved.": OK, A-C1-log.txt, A-C1-08a-saved-at-once-card.txt.
- Step 5 still "(title) (1 file)": OK, A-C1-09-reopened-card.txt.
- Step 6 the box sentence: OK, word for word, A-C1-10b-dialog-dialog.txt.
- Step 6 "it shows no progress and closed in under a second in the rehearsal": OK as adjusted in the report (324 ms, busy but unchanged words), A-C1-log.txt, A-C1-10c-dialog-while-working.txt.
- Step 6 "then “Nothing is due for destruction.” and a new entry under “Destruction certificates”": OK for the walk of the card (both at +329 ms after the dialog closed at 324 ms), A-C1-10e-card-timeline.txt, A-C1-10f-after-destroy-card.txt.
- Step 7 search still finds it; the two transcript sentences; the transcript shown; no player: OK, A-C1-13-search-after.txt, A-C1-15-transcript-after.txt, A-C1-log.txt.
- Step 8 the refusal sentence: OK, A-C1-17-save-edit-after.txt.
- Known fault "Files" still shows the recording with its size: OK, A-C1-14-source-after-panel.txt.

T4 (report: unchanged in its steps, one bracket to adjust):
- Step 1: OK, done in C1, C2 and C2b.
- “Destruction certificate destruction-(date) (time).json.enc”: OK, A-C1-10f-after-destroy-card.txt.
- “1 file destroyed on (…) by (a name).”: OK, same file ("by root.").
- “(the same time) — Backups holding them: no listed backup held these files.”: OK, same file.
- “This certificate matches the project's audit log.”: OK, same file.
- The bracket “(for a moment, under half a second in the rehearsal, this line reads “Checking…” first)”: replaced in the report with evidence (C2 shows the line missing first), OK, A-C2-10e, A-r2-C2-10e, A-r2-C2L-10e timelines.
- The note beginning “Each file was overwritten with zeros and then deleted. This is a best effort”: OK, same file.
- “Saved as Projects/(project)/retention/destruction-….json.enc”: OK, same file.
- The button “Copy the reading”: OK, same file.
- The number of files, not their names; the name after “by” is the computer's user ("root"): OK, same file; the Mac's name marked not rehearsed.

T6 (report: CHANGES in step 4's "You should see"):
- Steps 1 to 6: OK as walked; the recording of a few minutes, Finder and "a few minutes later" are marked not rehearsed (L119).
- Step 2 “(title) (1 file)” right after “Saved.”: OK, A-C2-04a-saved-at-once-card.txt.
- Step 3 “Transcribing with the … model …” and “Stop transcribing”: OK, A-C2-07-transcribing.txt, A-C2b-07-transcribing.txt.
- Step 4 “Transcribing recordings 5/100” with a bar: replaced in the report with evidence (seen in C2b and A2 C2, not in C2 and A2 C2L): OK.
- Step 4 “(title) (1 file)” under “Due for destruction”: OK, A-C2-09-governance-card.txt.
- Step 4 "the box shows no progress and closed in under half a second": replaced ("about half a second"), OK, A-C2-log.txt (477 ms), A-C2b-log.txt (493 ms), A-C2-10c-dialog-while-working.txt.
- Step 4 "then “Nothing is due for destruction.” and a new certificate": replaced with the order seen, OK, the four timelines.
- Step 4 "Nothing on the screen says that a transcription was stopped.": OK, A-C2-10f-after-destroy.txt (no "stop").
- Step 5 ".tmp is empty": OK, A-C2-10d-right-after-tmp.txt, A-C2-15-a-minute-later-tmp.txt.
- Step 6 "Transcribing recordings" gone; neither link; none appears later; "Files" still shows the recording: OK, A-C2-13-library-after.txt, A-C2-14, A-C2-15 and A-C2-16 panel files.
- Wrong would be (no worker folder a minute later, no error): OK, A-C2-15-a-minute-later-tmp.txt empty, no "error" in the after files.

## Counts

- Claims checked: 461 (402 quoted strings and control labels, 31 states and timings, 28 owner sentences of T3, T4 and T6).
- OK: 458.
- PROBLEM: 3.
  1. L43 (second pass): the "Version" sentence with 11:58:28 AM comes from the first pass (A-C1-22-versions.txt) though it stands in the second-pass walk, whose evidence (A-r2-C1-22d-saved-version.txt) says 12:12:08 PM and 12:12:09 PM.
  2. L42 (first pass, unchanged): "Play the recording and transcribe it", "Done" and "Save edits as a new version" are still in none of the files the line names; the second-pass redo was in another state, as the report itself says.
  3. L44: "the standing line at 340 ms" is the log's lookup after the dialog closed; the card timeline A-C1-24e-card-timeline.txt shows the audit line at +293 ms, and the new certificate with "Checking…" and "Nothing is due for destruction." at +144 ms while the dialog was still open (closed at 317 ms). Not corrected as it was for C2.
- Verdict: problems.
