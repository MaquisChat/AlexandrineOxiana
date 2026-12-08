# Second check of rehearsal-b26-A.md (group A, build 26)

Checked by reading only: the report, the evidence files A-* and A-r2-* in /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/rehearsal-b26/, the owner's cards T1, T3, T4 and T6 in docs/review/test-build-25.md, and the first check. Words were checked with grep -F -c or by reading the whole .txt file; states were checked on the screenshots. The CARDS text of T3 and T6 was compared with the owner's text by diff. Nothing was run.

## Second-pass lines first

1. OK. Intro: the drop region has no visible heading; "Attach files to Destroy test" is only its accessible name; the screen shows "Drop PDFs, EPUBs, images, audio or video here to attach them." and "Attach files…". A-r2-B1-03a-dropzone.txt; A-r2-B1-03a-dropzone.png shows no heading over the region.
2. OK. Intro: run 1 left no evidence (A-run-1.log holds only the pass line). A-run-1.log.
3. OK. Intro: the second-pass texts A-r2-B1-06b, 06c, 07, 12-card, 16b and 17 differ from run 2's only in times and certificate names (diff shows only those lines). The dialog files A-r2-B1-01a and A-r2-B1-10 are parts of run 2's page texts (diff shows only deleted lines).
4. OK. B1 step 1: "Choose a library", "Library folder", "New library name", "Create a new library in that folder", "Suggested: /root/Alexandrine Oxiana Use this folder". A-r2-B1-00a-choose-library.txt.
5. OK. B1 step 1: "Save the recovery code", "Destroy test is created and encrypted. This is its recovery code. This is the only time it is shown: the app does not keep a copy.", "Without the passphrase or this recovery code, no one can open this project — not you, and not anyone who helps you.", "Copy recovery code", "Keep it somewhere safe and separate from this computer, such as a password manager or a printed copy in a locked drawer.", "I have saved the recovery code", "Done". A-r2-B1-01b-recovery-dialog.txt.
6. OK. B1 step 1: "Done" greyed out until the box is ticked. A-r2-B1-01b-recovery-dialog.png (box empty, Done grey) and A-r2-B1-01c-recovery-ticked.png (box ticked, Done dark).
7. OK. B1 step 1: after "Done" the Library screen shows the new project. A-r2-B1-01d-project-made.txt ("Destroy test" under "Projects").
8. OK. B1 step 2 extra: while editing, "Text of the segment at 0:13" and "Done", with "Save edits as a new version", "Discard edits", "Edits not saved yet." and "Edited, not saved" already shown. A-r2-B1-06a-editing-before-destroy.txt.
9. OK. B1 step 2 extra: after "Done" the box is gone and "Prices are agreed by talking, never written down at all." is shown. A-r2-B1-06b-edited-before-destroy.txt ("Text of the segment at 0:13": 0 matches; the sentence: 1 match).
10. OK. B1 step 6: "run 1: 248 ms" withdrawn; the dialog closed after 115 ms in the second pass. A-r2-log.txt ("destroy dialog closed after 115 ms").
11. OK. B1 step 6: right after the dialog closes the line reads "Checking…". A-r2-B1-11-card-at-close.txt and A-B1-11-working.txt.
12. OK. B1 step 6: the final line had replaced it by 351 ms after the press. A-r2-B1-11-standing-timeline.txt and A-r2-log.txt ("certificate standing line seen 351 ms after the press").
13. OK. B1 step 6: A-r2-B1-11-right-after-card.png already shows "This certificate matches the project's audit log.", while its text A-r2-B1-11-right-after-card.txt still has "Checking…". Seen on the screenshot.
14. OK. B1 step 8: while editing, "Text of the segment at 0:00" with "Done" under it. A-r2-B1-16a-editing.txt and .png.
15. OK. B1 step 8: after "Save edits as a new version" the same refusal sentence. A-r2-B1-17-save-edit-after.txt.
16. OK. B4 step 3: the first-pass listing is now given in four lines, matching A-B4-07-while-running-tmp.txt (with the names shortened by "…").
17. OK. B4 step 3 (second pass): the listing while the held transcription ran had the same four lines under worker-eba0d097-…; the screen "Transcribing with the tiny model. …" and "Stop transcribing". A-r2-B4-07-while-running-tmp.txt and A-r2-B4-07-transcribing.txt.
18. PROBLEM. B4 step 3 (second pass): "after the stand-in was released and the transcript was ready, `.tmp` was empty (A-r2-B4-08-after-release-tmp.txt)". The .tmp file is empty, but no evidence shows that the transcript was ready: there is no screen text or screenshot after the release in the second pass, and A-r2-log.txt only says ".tmp at B4-08-after-release: (empty)". Also "Steps 1 to 3 were done again in the second pass": the second pass has no evidence of the Governance change (no reason dialog) nor of step 2 (the date and "Saved."); A-r2-log.txt lists only choose-library, new project, recovery dialog, project made, drop region, transcribing.
19. OK. T3 "(second pass)" note: the words "I have saved the recovery code", "Done" (step 1) and step 8's "Done" now have evidence. A-r2-B1-01b-recovery-dialog.txt, A-r2-B1-01c-recovery-ticked.txt, A-r2-B1-16a-editing.txt.
20. OK. T3 "Changed from the owner's text": the list of five changes matches the diff of the CARDS text against the owner's T3 exactly (step 2, step 4, step 5 "still", step 6 timing, "Wrong would be"). 270 ms in A-B1-log.txt, 115 ms in A-r2-log.txt.
21. PROBLEM. T4 (second pass): "Checking…" is said to be seen also in "A-B4-11-working.txt of the first pass". That file has no "Checking…" (grep -F -c: 0). Between the backups line and the best-effort note it has neither "Checking…" nor "This certificate matches the project's audit log.": the line is simply missing there. Only A-B1-11-working.txt has "Checking…".
22. OK. T4 (second pass): replaced by the final line within 351 ms of the press. A-r2-B1-11-standing-timeline.txt.
23. OK. T4: A-r2-B1-12-card.txt has the same words as A-B1-12-card.txt, other times.
24. OK. T6 heading: "a sentence added at step 2, one at step 4, one at step 6". The diff against the owner's T6 shows exactly these three additions and no other change.

## B1, first-pass lines

25. OK. "New project", "Project name", the four boxes, "This project holds identifiable information about people", "Encryption is required. The project holds identifiable information, so its list of pseudonyms must be kept encrypted.", "Passphrase", "Passphrase again", "Create project". A-B1-01a-newproject-dialog.txt.
26. OK. "Governance and records", "Consent and provenance", "Every identifiable source records its legal basis", "Record a reason", "Setting consent.requireLegalBasis to false loosens the project's rules, so it needs a reason.", "Reason", "Approved by", "Record reason". A-B1-02a-reason-dialog.txt. "Save changes", "Saved.", "Back to library": A-B1-02b-saved.txt.
27. OK. The drop line, "1 source", "interview-kumasi", "Needs review", "Audio". A-B1-03-dropped.txt.
28. OK. "Close", "Edit details", "Recheck", "Play the recording and transcribe it", "Unverified", the .m4a.enc line. A-B1-04-source.txt.
29. OK. "Transcript: interview-kumasi", "Version", "No transcript yet", "Transcribe again", "Speech model", the four entries, "Re-transcribe"; the list on tiny; no "not installed" line under it. A-B1-05-transcript-before.txt, A-B1-log.txt ("model list on opening: value=tiny").
30. OK. "The new transcript is ready (1 segment is flagged for review). It is shown below.", the version line at 6:22:50 AM, the three segments and the flag. A-B1-06-transcribed.txt.
31. OK. "Saved as a new version. The version it was edited from is kept.", the "This version was edited by a person. …" sentence, "Edited by a person — not checked". A-B1-06c-saved-edit-before-destroy.txt. The two versions: A-B1-06c-versions.txt.
32. OK. "… transcript - human-edit - modified 2026-12-08 0622.vtt.enc transcript · 345 bytes · encrypted". A-B1-14-source-after.txt.
33. OK. Step 3: "Search sources", "1 source"; control "0 sources"; .tmp empty. A-B1-07-search-before.txt, A-B1-07b-search-control.txt, A-B1-07-tmp.txt.
34. OK. Step 4: "Destroy raw data after", "Due for destruction", "Nothing is due for destruction." (A-B1-08a-governance-before-date.txt); no reason dialog (A-B1-log.txt); "Saved." with "interview-kumasi (1 file)" at once (A-B1-08b-saved-at-once.txt); 219 ms (A-B1-log.txt); the same later (A-B1-08c-after-wait.txt).
35. OK. Step 5: "interview-kumasi (1 file)". A-B1-09-reopened.txt.
36. OK. Step 6: the dialog words, "Type destroy to confirm", "Destroy permanently" (grey on A-B1-10-dialog.png), "Cancel". A-B1-10-dialog.txt. 270 ms: A-B1-log.txt. .tmp empty before and after: A-B1-10-before-destroy-tmp.txt, A-B1-12-right-after-tmp.txt.
37. OK. Step 6: the seven certificate lines. A-B1-12-card.txt.
38. OK. Step 7: "1 source", "0 sources", "Open the transcript", the .m4a.enc line still in "Files". A-B1-13-search-after.txt, A-B1-13b-search-control.txt, A-B1-14-source-after.txt.
39. OK. Step 7: "This source has no recording to play. Its transcript is shown below.", "This source has no recording to transcribe.", no "Speech model", no audio element. A-B1-15-transcript-after.txt, A-B1-log.txt.
40. OK. Step 8: "Welcome to the big market in Kumasi.", "Edits not saved yet.", "Edited, not saved" (A-B1-16-edited.txt); the refusal sentence (A-B1-17-save-edit-after.txt); .tmp empty (A-B1-17-end-tmp.txt).

## B2

41. OK. "The project's time zone (protocol and retention dates)", "Save time zone", "No time zone is set: protocol dates in this computer's time zone, the retention date in UTC.". A-B2-01-opened.txt.
42. OK. "Saved." and the unchanged line; the field holds America/Chicago. A-B2-03-saved.txt, A-B2-log.txt.
43. OK. "Saved. The project's dates are read in America/Chicago.". A-B2-05-card.txt.

## B4, first-pass lines

44. OK. Step 1: the dialogs and the drop line. A-B4-01a, A-B4-02a, A-B4-02b, A-B4-03-dropped.txt.
45. OK. Step 2: "interview-kumasi (1 file)" at once and 2 s later. A-B4-04a-saved-at-once.txt, A-B4-04b-saved-2s.txt.
46. OK. Step 3: "Transcribing with the tiny model. …" and "Stop transcribing". A-B4-07-transcribing.txt.
47. OK. Step 4: "Transcribing recordings 5/100" (A-B4-08-library-running.txt); "interview-kumasi (1 file)" (A-B4-09-governance.txt); the dialog sentence (A-B4-10-dialog.txt); 269 ms (A-B4-log.txt); the certificate lines and "Nothing is due for destruction." (A-B4-12-card.txt); no "stop" in A-B4-12-after-destroy.txt; "held transcriptions after the destruction: 0" (A-B4-log.txt).
48. OK. Step 5: the rename events and the txn and trash entries. A-B4-12-tmp-events.txt. Empty right after, a minute later and at the end: A-B4-12-right-after-tmp.txt, A-B4-15-a-minute-later-tmp.txt, A-B4-16-end-tmp.txt.
49. OK. Step 6: no "Transcribing recordings" (A-B4-13-library-after.txt); neither "Play the recording and transcribe it" nor "Open the transcript", and the .m4a.enc line (A-B4-14-source-after.txt, 0 and 0 and 1 matches).

## B6

50. OK. Steps 4 to 8: the list on tiny, "Transcribing with the tiny model. …", "Stop transcribing", "Transcribing recordings 5/100", "Lock test is locked", the line still there right after the lock and gone 3 s later, the 0-byte file, 441 ms, "Transcribing recordings 0/100", the version line at 6:26:47 AM. A-B6-04b, A-B6-04c, A-B6-05a, A-B6-05b (.txt and .png), A-B6-06-locked-3s.txt, A-B6-06-right-after-lock-tmp.txt, A-B6-log.txt, A-B6-07-unlocked.txt, A-B6-08c-finished.txt.

## CARDS

51. OK. T3 steps 1 and 3 to 8: identical to the owner's text (diff).
52. OK. T3 step 2's new text: the list starts on the installed model when "medium" is not installed. A-B1-05-transcript-before.txt, A-B1-log.txt.
53. OK. T3 "You should see" step 3: "1 source". A-B1-07-search-before.txt.
54. OK. T3 "You should see" step 4 (replaced): no reason asked, "(title) (1 file)" right after "Saved.". A-B1-08b-saved-at-once.txt and .png, A-B1-log.txt.
55. OK. T3 "You should see" step 5: still "(title) (1 file)". A-B1-09-reopened.txt.
56. OK. T3 "You should see" step 6: the dialog sentence, under half a second (270 ms, 115 ms), "Nothing is due for destruction." and the new entry. A-B1-10-dialog.txt, A-B1-log.txt, A-r2-log.txt, A-B1-12-card.txt.
57. OK. T3 "You should see" step 7 and the "Files" fault. A-B1-15-transcript-after.txt, A-B1-14-source-after.txt.
58. OK. T3 "You should see" step 8. A-B1-17-save-edit-after.txt.
59. OK. T3 possible addition. A-B1-06c-saved-edit-before-destroy.txt, A-B1-06c-versions.txt.
60. OK. T4: every element of its "You should see", in order. A-B1-12-card.txt, A-B4-12-card.txt, A-r2-B1-12-card.txt.
61. PROBLEM. T6: "Steps 1 to 6 are done exactly as written." Step 1 says "Drop a recording of a few minutes"; the rehearsal dropped an 8-second tone (report introduction). The B4 section lists "a recording of minutes" as not done, but the T6 card's "(Not rehearsed: …)" line does not, so the card's claim that step 1 was done exactly as written is not true.
62. OK. T6 steps 1 to 6: the text is identical to the owner's (diff).
63. OK. T6 "You should see" step 2 (added). A-B4-04a-saved-at-once.txt.
64. OK. T6 "You should see" step 3. A-B4-07-transcribing.txt.
65. OK. T6 "You should see" step 4 (with the added line). A-B4-08-library-running.txt and .png, A-B4-09-governance.txt, A-B4-log.txt, A-B4-12-card.txt, A-B4-12-after-destroy.txt.
66. OK. T6 "You should see" step 5: .tmp is empty. A-B4-12-right-after-tmp.txt, A-B4-15-a-minute-later-tmp.txt.
67. OK. T6 "You should see" step 6 (with the added line) and none later. A-B4-13-library-after.txt, A-B4-14-source-after.txt, A-B4-15-source-a-minute-later.txt, A-B4-16-after-release.txt.
68. OK. "Also met" T1: the list on tiny, the line right after the lock, the 0-byte file. A-B6-04b-transcript-before.txt, A-B6-05b-locked.txt and .png, A-B6-06-locked-3s.txt, A-B6-06-right-after-lock-tmp.txt, A-B6-06-3s-after-lock-tmp.txt.

## FAULTS MET

69. OK. The seven faults match the files named (unchanged since the first check, which looked at the screenshots).

## Counts

Claims checked: 69 lines, each covering one claim or a group of quoted words from one step.
OK: 66.
PROBLEM: 3 (lines 18, 21 and 61).
Verdict: problems.
