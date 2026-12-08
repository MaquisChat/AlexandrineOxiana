# Check of rehearsal-b26-A.md (group A, build 26)

Checked by reading only: the report, the evidence files A-* in /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/rehearsal-b26/, the owner's cards T3, T4 and T6 in docs/review/test-build-25.md, and the brief. Words were checked with grep -F (exact match) or by reading the whole .txt file; states were checked on the screenshot. Nothing was run.

## Introduction and B1

1. PROBLEM. Intro: the drop region "Attach files to (project)". No evidence file holds these words (grep -F 'Attach files to' over every A- file: none). The page text only has "Drop PDFs, EPUBs, images, audio or video here to attach them." and "Attach files…".
2. PROBLEM. Intro and B1: "Both runs gave the same words; only times and certificate names differ", and run 1's "248 ms". Run 1's evidence was overwritten (the report says so) and A-run-1.log holds only the pass line, so neither claim has an evidence file. T3's "248 ms and 270 ms here" rests on the same.
3. PROBLEM. B1 step 1: "Choose a library": "Library folder", "New library name", "Create a new library in that folder". No evidence file is named and none holds these words (grep -F over all A- files: none). The first evidence file, A-B1-01a-newproject-dialog.txt, already starts on "Rehearsal library".
4. OK. B1 step 1: "New project", "Project name", "University IRB", "GDPR", "HIPAA", "Funder DMP", "This project holds identifiable information about people", "Passphrase", "Passphrase again", "Create project". All are in A-B1-01a-newproject-dialog.txt. The screenshot shows the four boxes unticked and the identifiable box ticked.
5. OK. B1 step 1: "Encryption is required. The project holds identifiable information, so its list of pseudonyms must be kept encrypted." A-B1-01a-newproject-dialog.txt, one match.
6. PROBLEM. B1 step 1: "I have saved the recovery code", "Done". These are in no evidence file (grep -F: none; no A- .txt has a line "Done"). The named A-B1-01b-project-made.txt/.png show only the Library screen after the project was made, with "0 sources".
7. OK. B1 step 1: "Governance and records", "Consent and provenance", "Every identifiable source records its legal basis", "Record a reason", "Setting consent.requireLegalBasis to false loosens the project's rules, so it needs a reason.", "Reason", "Approved by", "Record reason". All are in A-B1-02a-reason-dialog.txt.
8. OK. B1 step 1: "Save changes", "Saved.", "Back to library". A-B1-02b-saved.txt.
9. OK. B1 step 2: "interview-kumasi.m4a — Stored; it needs review: Some details could not be confirmed, so the source is in the review queue.", "1 source", "interview-kumasi", "Needs review", "Audio". A-B1-03-dropped.txt.
10. OK. B1 step 2: the panel's "Close", "Edit details", "Recheck", "Play the recording and transcribe it", "interview-kumasi", "Unverified", and the line "2026-12-08 Unknown - interview-kumasi.m4a.enc audio · 70 KB · encrypted". A-B1-04-source.txt.
11. OK. B1 step 2: "Transcript: interview-kumasi", the player at 0:00 / 0:08 (seen on A-B1-05-transcript-before.png), "Version", "No transcript yet", "Transcribe again", "Speech model", the four list entries, "Re-transcribe". A-B1-05-transcript-before.txt.
12. OK. B1 step 2: the list started on "tiny (quickest, least accurate)", and no "not installed" notice under it. A-B1-log.txt ("model list on opening: value=tiny"); A-B1-05-transcript-before.txt has no such notice.
13. OK. B1 step 2: "The new transcript is ready (1 segment is flagged for review). It is shown below.", the version line "Speech recognition (faster-whisper, model tiny), 12/8/2026, 6:22:50 AM — 1 segment flagged", and the three segments with "⚑ Flagged for review: Low confidence". A-B1-06-transcribed.txt. The list still on tiny after the run: A-B1-log.txt.
14. PROBLEM. B1 step 2 extra: "Edit" … "Done". "Edit", "Save edits as a new version", "Discard edits", "Edits not saved yet.", "Edited, not saved" and the changed sentence are in A-B1-06b-edited-before-destroy.txt. But "Done" is in no evidence file. The editing state with that button was never captured.
15. OK. B1 step 2 extra: "Saved as a new version. The version it was edited from is kept.", the "This version was edited by a person. …" sentence, and "Edited by a person — not checked". A-B1-06c-saved-edit-before-destroy.txt.
16. OK. B1 step 2 extra: the two versions in the list. A-B1-06c-versions.txt.
17. OK. B1 step 2 extra: the new file "… transcript - human-edit - modified 2026-12-08 0622.vtt.enc transcript · 345 bytes · encrypted". A-B1-14-source-after.txt.
18. OK. B1 step 3: "Search sources", "1 source" with the recording listed. A-B1-07-search-before.txt. The control search shows "0 sources": A-B1-07b-search-control.txt. .tmp was empty: A-B1-07-tmp.txt. The typed words are not in innerText, as the report says.
19. OK. B1 step 4: "Retention and destruction", "Destroy raw data after", "Due for destruction", "Nothing is due for destruction.". A-B1-08a-governance-before-date.txt.
20. OK. B1 step 4: no reason dialog after "Save changes". A-B1-log.txt ("reason dialog shown after Save changes: 0"); A-B1-08b-saved-at-once.txt has no "Record a reason".
21. OK. B1 step 4: "Saved." and "Due for destruction" / "interview-kumasi (1 file)" at once, found 219 ms after "Saved." was seen. A-B1-08b-saved-at-once.txt and A-B1-log.txt. A-B1-08c-after-wait.txt is the same.
22. OK. B1 step 5: "interview-kumasi (1 file)". A-B1-09-reopened.txt.
23. OK. B1 step 6: the dialog "Destroy raw data", "1 raw original will be overwritten and deleted, with the copies in this app's backups. This cannot be undone. Transcripts and other text made from them are kept.", "Type destroy to confirm", "Destroy permanently", "Cancel". A-B1-10-dialog.txt. "Destroy permanently" is shown greyed out on A-B1-10-dialog.png.
24. OK. B1 step 6: the dialog closed after 270 ms; .tmp was empty before and right after. A-B1-log.txt, A-B1-10-before-destroy-tmp.txt, A-B1-12-right-after-tmp.txt. A-B1-11-working.txt has no dialog words.
25. OK. B1 step 6: the certificate's seven lines, word for word. A-B1-12-card.txt.
26. OK. B1 step 7: "1 source" (A-B1-13-search-after.txt) and "0 sources" (A-B1-13b-search-control.txt). "Open the transcript", and "Files" still listing the .m4a.enc line beside three transcript files. A-B1-14-source-after.txt.
27. OK. B1 step 7: "This source has no recording to play. Its transcript is shown below.", both versions, "Transcribe again", "This source has no recording to transcribe.", no "Speech model" and no "Re-transcribe". A-B1-15-transcript-after.txt. The edited version is the one chosen on A-B1-15-transcript-after.png. No audio element is recorded in A-B1-log.txt.
28. PROBLEM. B1 step 8: "Edit" … "Done". "Welcome to the big market in Kumasi.", "Edits not saved yet." and "Edited, not saved" are in A-B1-16-edited.txt. "Done" is in no evidence file.
29. OK. B1 step 8: "Your edits were not saved and are still here. Something changed in the meantime. The file this would be made from is no longer there." A-B1-17-save-edit-after.txt. .tmp was empty: A-B1-17-end-tmp.txt.

## B2

30. OK. B2 step 1: "The project's time zone (protocol and retention dates)", "Save time zone", "No time zone is set: protocol dates in this computer's time zone, the retention date in UTC.". A-B2-01-opened.txt. The field was "" in A-B2-log.txt.
31. OK. B2 step 3: "Saved.", with no "Record a reason" in A-B2-03-saved.txt. The field holds "America/Chicago" (A-B2-log.txt; seen on A-B2-03-saved.png). The line "No time zone is set: …" is still there in A-B2-03-saved.txt.
32. OK. B2 step 4: "Saved. The project's dates are read in America/Chicago.". A-B2-05-card.txt and A-B2-05-save-time-zone.txt.

## B4

33. OK. B4 step 1: the dialog words and the drop line. A-B4-01a-newproject-dialog.txt, A-B4-02a-reason-dialog.txt, A-B4-02b-saved.txt, A-B4-03-dropped.txt.
34. OK. B4 step 2: "Saved." with "interview-kumasi (1 file)" at once and 2 s later. A-B4-04a-saved-at-once.txt and A-B4-04b-saved-2s.txt.
35. OK. B4 step 3: the list on tiny with no "not installed" notice (A-B4-log.txt, A-B4-06-transcript-before.txt). "Transcribing with the tiny model. This can take several minutes. You can leave this screen: the transcription goes on, and the new version will appear under Version. Re-transcribe is off for this source until it finishes." and "Stop transcribing" (A-B4-07-transcribing.txt).
36. PROBLEM (small). B4 step 3: the .tmp listing given as A-B4-07-while-running-tmp.txt leaves out a line. The file has four lines, including "worker-b8eb4444-266d-474a-8853-dd784f6cf110/in/ [folder]"; the report shows three and does not say a line was left out.
37. OK. B4 step 4: "Transcribing recordings 5/100" with a bar. A-B4-08-library-running.txt, and the bar is seen on A-B4-08-library-running.png. "interview-kumasi (1 file)" is in A-B4-09-governance.txt. The dialog sentence is in A-B4-10-dialog.txt. The 269 ms is in A-B4-log.txt.
38. OK. B4 step 4: the certificate lines "Destruction certificate destruction-2026-12-08 0624.json.enc", "1 file destroyed on 2026-12-08T06:24:41.485Z by root.", the backups line, "This certificate matches the project's audit log.", "Saved as Projects/Destroy running/retention/destruction-2026-12-08 0624.json.enc", "Copy the reading", and "Nothing is due for destruction.". A-B4-12-card.txt.
39. OK. B4 step 4: nothing says a transcription was stopped. A-B4-12-after-destroy.txt has no "stop" in any case. "held transcriptions after the destruction: 0" is in A-B4-log.txt.
40. OK. B4 step 5: the .tmp events (the rename between +302 and +357 ms; txn, orig-0, orig-1 and trash between +366 and +387 ms) are in A-B4-12-tmp-events.txt. .tmp was empty right after, a minute later and at the end: A-B4-12-right-after-tmp.txt, A-B4-15-a-minute-later-tmp.txt, A-B4-16-end-tmp.txt.
41. OK. B4 step 6: no "Transcribing recordings" (A-B4-13-library-after.txt). "Close", "Edit details" and "Recheck", with neither "Play the recording and transcribe it" nor "Open the transcript", and the .m4a.enc line under "Files" (A-B4-14-source-after.txt). A-B4-15-source-a-minute-later.txt and A-B4-16-after-release.txt are identical to it.

## B6

42. OK. B6 steps 1 to 4: the list on tiny, "Transcribing with the tiny model. …" and "Stop transcribing". A-B6-04b-transcript-before.txt, A-B6-04c-transcribing.txt, A-B6-log.txt. The .tmp listing with 71711 bytes is in A-B6-04-while-running-tmp.txt.
43. OK. B6 step 5: "Transcribing recordings 5/100" (A-B6-05a-library-running.txt). "Lock test is locked", "This project is encrypted. Enter its passphrase, or the recovery code you saved when it was created, to open it on this computer.", "Passphrase or recovery code", "Unlock", and "Locked", with "Transcribing recordings 5/100" and the bar still shown (A-B6-05b-locked.txt and .png). The "59 ms" is in A-B6-log.txt. The line is gone in A-B6-06-locked-3s.txt.
44. OK. B6 step 6: .tmp held "worker-439880cb-eb71-4750-92ec-edb77541f032 [file, 0 bytes]" (A-B6-06-right-after-lock-tmp.txt) and then was empty (A-B6-06-3s-after-lock-tmp.txt).
45. OK. B6 step 7: the line was seen after 441 ms (A-B6-log.txt), "Transcribing recordings 0/100" (A-B6-07-unlocked.txt), and the .tmp listing (A-B6-07-after-unlock-tmp.txt).
46. OK. B6 step 8: "Transcribing recordings 5/100" and "Play the recording and transcribe it" (A-B6-08a-source.txt). The running state (A-B6-08b-transcript-running.txt). "The new transcript is ready (1 segment is flagged for review). It is shown below." and the version line at 6:26:47 AM (A-B6-08c-finished.txt).

## CARDS

47. OK. T3, steps 1 and 3 to 8: identical to the owner's text (diff). Step 2's new text: the list started on the installed "tiny" with "medium" not installed. A-B1-05-transcript-before.txt and A-B1-log.txt.
48. PROBLEM. T3, steps 1 and 8: the report says every step "worked with the words the card uses". But step 1 refers to T1 step 1's "I have saved the recovery code" and "Done", and step 8 names "Done". None of these is in any evidence file (see 6, 14 and 28).
49. OK. T3 "You should see", step 3: "1 source". A-B1-07-search-before.txt.
50. OK. T3 "You should see", step 4 (new): no reason is asked, and "(title) (1 file)" appears right after "Saved.". A-B1-08b-saved-at-once.txt and A-B1-log.txt.
51. OK. T3 "You should see", step 5: "(title) (1 file)". A-B1-09-reopened.txt.
52. OK. T3 "You should see", step 6: the dialog sentence (A-B1-10-dialog.txt). "Nothing is due for destruction." and "Destruction certificates" (A-B1-12-card.txt). Under half a second: 270 ms (A-B1-log.txt).
53. OK. T3 "You should see", step 7: the two screen sentences and no player. A-B1-15-transcript-after.txt and A-B1-log.txt. The "Files" fault is in A-B1-14-source-after.txt.
54. OK. T3 "You should see", step 8 sentence. A-B1-17-save-edit-after.txt.
55. PROBLEM. T3, changes the report does not declare. The heading says the changes are only step 4's "You should see" and a note on step 2, and "Changed from the owner's text" names only step 4 and step 6's timing. But the CARDS text also changes three other things:
    - step 5 now reads "still “(title) (1 file)”" (the word "still" is added);
    - step 6's "it shows no progress and closed in under a second" becomes "it closed in under half a second in the rehearsal, too quickly to see any progress";
    - "Wrong would be: nothing under “Due for destruction” at step 5" becomes "… after “Saved.” at step 4".
56. PROBLEM. T3 "Changed from the owner's text": "248 ms and 270 ms here". The 248 ms has no evidence (see 2).
57. OK. T3 possible addition: "Saved as a new version. The version it was edited from is kept." and "Edited by a person, …". A-B1-06c-saved-edit-before-destroy.txt and A-B1-06c-versions.txt.
58. OK. T4: every line of the "You should see", in order, for both certificates. A-B1-12-card.txt and A-B4-12-card.txt.
59. PROBLEM. T4 is marked "unchanged", but the evidence shows words the owner's file does not have. Right after the destruction, A-B1-11-working.txt and A-B4-11-working.txt show "Checking…" where "This certificate matches the project's audit log." later stands. The owner's T4 says to look "right after step 6" and lists only the final line. The report does not mention "Checking…".
60. OK. T6, steps 1 to 6: identical to the owner's text (diff shows no difference).
61. OK. T6 "You should see", step 2 (new): "(title) (1 file)" right after "Saved.". A-B4-04a-saved-at-once.txt.
62. OK. T6 "You should see", step 3: "Transcribing with the … model …" and "Stop transcribing". A-B4-07-transcribing.txt.
63. OK. T6 "You should see", step 4: "Transcribing recordings 5/100" with a bar (A-B4-08-library-running.txt and .png). "(title) (1 file)" (A-B4-09-governance.txt). The closing time of 269 ms (A-B4-log.txt). "Nothing is due for destruction." and the certificate (A-B4-12-card.txt). Nothing says a transcription stopped (A-B4-12-after-destroy.txt).
64. OK. T6 "You should see", step 5: .tmp is empty. A-B4-12-right-after-tmp.txt and A-B4-15-a-minute-later-tmp.txt.
65. OK. T6 "You should see", step 6: "Transcribing recordings" gone, neither link, none later, and the "Files" line still there. A-B4-13-library-after.txt, A-B4-14-source-after.txt, A-B4-15-source-a-minute-later.txt, A-B4-16-after-release.txt.
66. PROBLEM. T6, a change the report does not declare. The heading says "a sentence added at step 2, one at step 4; the rest unchanged". But the "You should see" also adds a third sentence at step 6: "the line “Transcribing recordings” is gone;". This is not in the owner's file.
67. OK. "Also met" (T1): the claims about the list, the line after the lock and the empty file. A-B6-04b-transcript-before.txt, A-B6-05b-locked.txt and .png, A-B6-06-locked-3s.txt, A-B6-06-right-after-lock-tmp.txt, A-B6-06-3s-after-lock-tmp.txt.

## FAULTS MET

68. OK. All seven lines match the screenshots and texts named. These are A-B1-14, A-B4-14, A-B1-12, A-B1-03, A-B6-05b, A-B4-08 (an empty band is seen) and A-B2-03 (the field shows America/Chicago, and the line "No time zone is set" is still there).

## Counts

Claims checked: 68 lines, each covering one claim or a group of quoted words from one step.
OK: 56.
PROBLEM: 12 (lines 1, 2, 3, 6, 14, 28, 36, 48, 55, 56, 59 and 66; line 36 is small). Lines 2 and 56 rest on the same missing run 1 evidence.
Verdict: problems.
