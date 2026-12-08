# Second check of rehearsal-b26-B.md (group B, build 26)

Checked only by reading: the report, the evidence files `B-*`, `B-r2-*`, `B-log.txt`, `B-r2-log.txt`, `B-run-*.log` and `B2-run-*.log` in the scratch folder `rehearsal-b26`, the owner's cards (docs/review/test-build-25.md, Part 2, T1, T2 and T5), the brief and the first check (rehearsal-b26-check-B.md). Nothing was run apart from grep, cat and ls. Words were matched with grep -F -c against the named `.txt`; in the `.txt` files a table row is separated by a TAB (or a new line) where the report writes a space, and such rows were checked in parts. States (ticked, grey, a bar, a missing notice) were checked on the `.png` where the text did not settle them. The corrected lines marked "(second pass)" were checked first.

## Second-pass lines

1. OK. B3 step 1: the source panel holds "Play the recording and transcribe it" and "Files" "2026-12-08 Unknown - interview-kumasi.m4a audio · 70 KB". B-r2-B3-01b-source.txt.
2. OK. B3 step 1: "Transcript: interview-kumasi", list on "medium (not installed)", the same "The speech model “medium” is not installed …" notice. B-r2-B3-01c-transcript.txt, B-r2-B3-01c-transcript-selected.txt.
3. OK. B6 step 1: "Save the recovery code", "Lock test is created and encrypted. This is its recovery code. This is the only time it is shown: the app does not keep a copy.", "Copy recovery code", "I have saved the recovery code", "Done". B-r2-B6-01b-recovery.txt; ticked: B-r2-B6-01c-recovery-ticked.txt.
4. OK. B6 step 1: "Done" closes the dialog (the library shows). B-r2-B6-01d-done.txt and .png.
5. OK. B7 step 1: "Save the recovery code" / "Scan test is created and encrypted. …", "I have saved the recovery code", "Done". B-r2-B7-01b-recovery.txt, B-r2-B7-01c-recovery-ticked.txt.
6. OK. B7 step 1: "Encryption is optional for these rules." in the dialog. B-r2-B7-01a-dialog.txt.
7. OK. B7 step 3: Source step with "Import from", "Folder", "A folder and its subfolders, including ZIP archives inside it.", "Folder path", "Scan". B-r2-B7-03a-source-step.txt.
8. OK. B7 step 3: "Report and undo" after "Start import". B-r2-B7-03b-report.txt.
9. OK. B7 run-4 withdrawal: the old log line "line gone after about 360 s after unlock (65 clicks)" is in B-log.txt as the report says.
10. OK. B7 second pass: .tmp empty 60 s after the unlock. B-r2-B7-07b-60s-tmp.txt; time in B-r2-log.txt (unlock about 06:57:13, listing 06:58:14).
11. OK. B7 second pass: after 11, 22, 33 and 44 clicks (62, 123, 184, 245 s) the full "Text recognition of 2026-12-08 Unknown - A scanned book.pdf.enc has not run yet. It runs in the background; if the media helper is not running, it waits until it is running." and "Files" with only the PDF. B-r2-B7-07b-clicked-60s.txt, -120s.txt, -180s.txt, -240s.txt (no "ocr-text" in any); counts in B-r2-log.txt.
12. OK. B7 second pass: after "Close" and the title, the line is gone and "2026-12-08 Unknown - A scanned book - ocr-text - ocrmypdf - modified 2026-12-08 0657.txt.enc ocr-text · 99 bytes · encrypted". B-r2-B7-07c-close-and-title.txt; 0657 is the minute of the unlock (B-r2-log.txt).
13. OK. B7 second pass run log B2-run-4.log exists and passed.
14. OK. B8 step 1: "Save the recovery code" / "Web test is created and encrypted. …", "I have saved the recovery code", "Done". B-r2-B8-01b-recovery.txt, B-r2-B8-01c-recovery-ticked.txt.
15. OK. B8 step 2: before the press "Choose “Show a pairing code” below. A 6-digit code appears here.", "Port 45101", one button "Show a pairing code". B-r2-B8-02a-before-code.txt and .png (one button); B-r2-log.txt "buttons before: ["Show a pairing code"]".
16. OK. B8 step 2: after the press the button reads "Show a new code", "Choose “Show a new code” below. A 6-digit code appears here.", "A pairing code is showing. It is valid for 5 minutes.", "Pairing code", "Valid for 5:00". B-r2-B8-02b-code-shown.txt (no "Show a pairing code" left).
17. OK. B5: "This project holds identifiable information about people" unticked, "Encrypt this project" ticked and not grey, "Encryption is optional for these rules." B-r2-B5-01a-dialog.png and .txt; B-r2-log.txt "identifiable false, encrypt true disabled false". The name "Files test" is not in the dialog's text (a typed value), but is in B-r2-B5-01b-recovery.txt.
18. OK. B5: "Save the recovery code" / "Files test is created and encrypted. …", "I have saved the recovery code", "Done". B-r2-B5-01b-recovery.txt, B-r2-B5-01c-recovery-ticked.txt.
19. OK. B5 (c): "Record a reason" / "Allowing “Downloader: videos and posts saved from their links on the Capture screen” loosens the project's rules, so it needs a reason." / "Reason" / "Approved by" / "Record reason" / "Cancel". B-r2-B5-c0a-downloader-dialog.txt.
20. OK. B5 (c): "Capture methods", "Save changes", "Saved.". B-r2-B5-c0b-saved.txt.
21. OK. B5 (c): "Finished. Of 1 link: 1 done." and "Saved"; .tmp empty right after. B-r2-B5-c1-finished.txt, B-r2-B5-c1-tmp.txt.
22. OK. T1 step 2 (second pass): a drop before step 2 gives "interview-kumasi.m4a — Not added: Record a legal basis for identifiable data before storing it" and "0 sources". B-r2-B6-02a-drop-without-step2.txt.
23. OK. T1 step 2 (second pass): the Import wizard's "Scan" gives "The project's rules do not allow this. This project's rules do not allow that. (Record a legal basis for identifiable data before storing it)". B-r2-B6-02b-import-scan-without-step2.txt.
24. OK. T1 step 2 (second pass): after the step, "Record a reason" and "Saved."; then "interview-kumasi.m4a — Stored; it needs review: Some details could not be confirmed, so the source is in the review queue." B-r2-B6-02c-reason-dialog.txt, B-r2-B6-02d-saved.txt, B-r2-B6-03-dropped-after-step2.txt.
25. PROBLEM. T1 step 2: "So the sentence still holds." The owner's sentence says that without this step "every file is refused with “Not added: Record a legal basis for identifiable data before storing it”". The report's own evidence confirms those words only for a dropped file (B-r2-B6-02a-drop-without-step2.txt). For files brought in through Import the refusal has other words: "The project's rules do not allow this. This project's rules do not allow that. (Record a legal basis for identifiable data before storing it)" (B-r2-B6-02b-import-scan-without-step2.txt), with no "Not added:". So the evidence does not show that every file is refused with those words; the report keeps the sentence "unchanged" while its evidence shows other words for one of the two ways.

## B3. The "Speech model" list (first pass)

26. OK. "Optional tools" header link. B-B3-02-dropped.txt.
27. OK. "Speech model: tiny", "Speech model: small", "Speech model: medium", "Speech model: large-v3", each "Not installed". B-B3-01-tools-none.txt.
28. OK. The tiny block "Installed". B-B3-04-tools-tiny.txt.
29. OK (other file). First run: the list still said "large-v3 (most accurate, slowest) (not installed)". Not in B-run-1.log, which the report names (that log only shows the time-out on a disabled "Re-transcribe"); the words are in B-log.txt line 21 (B3-12-picked-large of that run).
30. OK. Step 1: list "medium (not installed)", every entry "(not installed)", notice "The speech model “medium” is not installed on this computer. Install it from the Optional tools screen." B-B3-03-transcript-none.txt and -selected.txt.
31. OK. Step 2: "tiny (quickest, least accurate)", the other three "(not installed)", no notice. B-B3-05-transcript-tiny.txt and -selected.txt.
32. OK. Step 3: "large-v3 (most accurate, slowest)", no notice. B-B3-06-transcript-tiny-large.txt and -selected.txt.
33. OK. Step 4: "medium", no notice. B-B3-07-transcript-tiny-large-medium.txt and -selected.txt.
34. OK. Step 5: "Transcribing with the tiny model. This can take several minutes. You can leave this screen: the transcription goes on, and the new version will appear under Version. Re-transcribe is off for this source until it finishes." and "Stop transcribing"; list disabled on tiny. B-B3-08-running.txt and -selected.txt.
35. OK. Step 6: "Transcribing recordings 5/100". B-B3-09-library-running.txt.
36. OK. Step 6: reopened, tiny, disabled, "Transcribing with the tiny model." B-B3-10-reopened-running.txt and -selected.txt.
37. OK. Step 7: "The new transcript is ready (1 segment is flagged for review). It is shown below." and list back on "medium". B-B3-11-after-run-not-picked.txt and -selected.txt.
38. OK. Step 8: "Transcribing with the large-v3 model. …", disabled on large-v3. B-B3-13-running-large.txt and -selected.txt.
39. OK. Step 8: the ready line and the list stays on "large-v3 (most accurate, slowest)". B-B3-14-after-run-picked.txt and -selected.txt.
40. OK. Step 9: "small (fast) (not installed)" and "The speech model “small” is not installed on this computer. Install it from the Optional tools screen." B-B3-15-picked-small-not-installed.txt and -selected.txt.
41. OK. Step 10: "tiny (quickest, least accurate)". B-B3-16-reopened-tiny-only-selected.txt.
42. OK. Step 11: .tmp empty. B-B3-17-tmp.txt.

## B6. T1 once through (first pass)

43. OK. Step 1: "New project", "Project name", "University IRB", "GDPR", "HIPAA", "Funder DMP" unticked, "This project holds identifiable information about people" ticked, "Encrypt this project" ticked and grey, "Encryption is required. The project holds identifiable information, so its list of pseudonyms must be kept encrypted.", "Create project". B-B6-01-dialog.txt and .png.
44. OK. Step 2: "Governance and records" (header link on the library screen, B-B6-01-created.txt; not in the step-2 files themselves), "Consent and provenance", "Every identifiable source records its legal basis", "Save changes", "Saved.", "Back to library". B-B6-02-saved.txt.
45. OK. Step 2 dialog: "Record a reason" / "Setting consent.requireLegalBasis to false loosens the project's rules, so it needs a reason." / "Reason" / "Approved by" / "Record reason" / "Cancel". B-B6-02-dialog.txt.
46. OK. Step 3: "interview-kumasi.m4a — Stored; it needs review: Some details could not be confirmed, so the source is in the review queue." B-B6-03-dropped.txt.
47. OK. Step 4: "Play the recording and transcribe it". B-B6-04a-source.txt.
48. OK. Step 4: list on "tiny (quickest, least accurate)", no "not installed" notice. B-B6-04b-transcript-open.txt and -selected.txt.
49. OK. Step 4: the full "Transcribing with the tiny model. …" sentence and "Stop transcribing". B-B6-04c-running.txt.
50. OK. Step 4: .tmp worker-030cf1ae-…/in/…interview-kumasi.m4a (71711 bytes, "ftyp") and out/. B-B6-04c-tmp.txt.
51. OK. Step 5: "Transcribing recordings 5/100" with a bar. B-B6-05a-library-running.txt and .png.
52. OK. Step 5: "Lock test is locked" / "This project is encrypted. Enter its passphrase, or the recovery code you saved when it was created, to open it on this computer." / "Passphrase or recovery code" / "Unlock", "Locked" beside "Lock test", and the header still "Transcribing recordings 5/100" with its bar. B-B6-05b-locked.txt and .png.
53. OK. Step 5: gone 3 s later. B-B6-05c-locked-3s.txt (no "Transcribing").
54. OK. Step 6: one empty file worker-030cf1ae-… (0 bytes); empty 3 s later. B-B6-06a-right-after-lock-tmp.txt, B-B6-06b-3s-after-lock-tmp.txt.
55. OK. Step 7: "Transcribing recordings 5/100" with a bar after "Unlock". B-B6-07a-unlocked.txt and .png.
56. OK. Step 7: .tmp holds the recording again (71711 bytes). B-B6-07b-running-again-tmp.txt.
57. OK. Step 8: link "Play the recording and transcribe it"; list on tiny, disabled; "Transcribing with the tiny model. This can take several minutes. …", "Stop transcribing"; no not-installed notice. B-B6-08a-source.txt, B-B6-08b-transcript-rerun.txt and -selected.txt.
58. OK. Step 8: "The new transcript is ready (1 segment is flagged for review). It is shown below." with three segments; .tmp empty. B-B6-08c-done.txt, B-B6-08c-tmp.txt.

## B7. T2 once through (first pass)

59. OK. Step 1: boxes unticked, identifiable unticked, "Encrypt this project" ticked, "Encryption is optional for these rules.", "Create project". B-B7-01-dialog.txt.
60. OK. Step 3: "Import" and "Bulk import". B-B7-01-created.txt, B-B7-03a-scan.txt.
61. OK. Step 3: "Scan results", "Review", "Options", "After import", "OCR scanned PDFs" ticked. B-B7-03a-scan.txt, B-B7-03b-options.txt; B-log.txt "OCR scanned PDFs checked: true".
62. OK. Step 3: "Copy into the library" / "Link in place" / "Not available: this project keeps its files encrypted, so they are always copied." B-B7-03b-options.txt.
63. OK. Step 3: "Report and undo": "Import 1. The import finished." / "Created 0" / "Waiting for review 1" / "Files copied into the library 1" / "Files left as links 0" / "Open the review queue (1 item)" (TAB rows). B-B7-03c-report.txt.
64. OK. Step 3: .tmp worker-2562a522-…/in/…A scanned book.pdf (17169 bytes, "%PDF-1.7") and ocrmypdf.io.… B-B7-03c-tmp.txt.
65. OK. Step 4: "Viewing copies and text recognition", the full "Text recognition of … has not run yet. …" sentence, "2026-12-08 Unknown - A scanned book.pdf.enc pdf · 17 KB · encrypted". B-B7-04-source.txt.
66. OK. Step 5: "Scan test is locked" / the passphrase sentence / "Passphrase or recovery code" / "Unlock"; 90 ms in B-log.txt. B-B7-05-locked.txt.
67. OK. Step 6: empty file worker-2562a522-… and folder worker-ocr-fe271ea5-…; empty at 3 s and 6 s. B-B7-06a-right-after-lock-tmp.txt, B-B7-06b-3s-tmp.txt, B-B7-06c-6s-tmp.txt.
68. OK. Step 7: new worker-653c7fc1-…/in/…pdf (17169 bytes) 1 s after the unlock; "has not run yet" after the click. B-B7-07a-1s-after-unlock-tmp.txt, B-B7-07b-source.txt.
69. OK. Step 7: .tmp empty about 33 s after the unlock; after 30 s of clicks still "Text recognition of … has not run yet. …". B-B7-07c-while-6-tmp.txt, B-B7-07c-title-clicked-again-30s.txt.
70. OK. Step 7: after "Close" and the title, the line gone and the "… modified 2026-12-08 0643.txt.enc ocr-text · 99 bytes · encrypted" line; the same after a reload. B-B7-07d-source-done.txt, B-B7-07e-source-after-reload.txt.
71. OK. Run 5 control: 28 clicks over 155 s, the line stayed. B-B7x-07d-source-done.txt and .png show the line still there (B-log.txt has "28 clicks" and "155 s", though it words this as "line gone"; the screen files decide). After a reload: "ocr-text", "… modified 2026-12-08 0640 …". B-B7x-07e-source-after-reload.txt.

## B8. T5 once through (first pass)

72. OK. Step 1: "Encrypt this project" ticked and grey. B-B8-01-dialog.txt and .png (same picture as B6's).
73. OK. Step 2: "Port 33727", "Show a new code", "A pairing code is showing. It is valid for 5 minutes.", "Pairing code" "118325", "Valid for 5:00". B-B8-02a-pairing-code.txt.
74. OK. Step 2 popup: "Pair with the desktop app" / "In Alexandrine Oxiana, with your library open, choose “Browser extension” at the top of the window, then “Show a pairing code”. It shows a port number and a 6-digit code." / "Port" / "Pairing code" / "Pair". B-B8-02b-popup-before-pair.txt.
75. OK. Step 2: "Paired with the desktop app (port 33727). Unpair" / "No project allows browser capture. Allow it in a project's rules in the desktop app." / "Pairing done. Choose a project below." B-B8-02c-popup-paired.txt.
76. OK. Step 2: "The code was used: chrome-extension://ngmaebojohmcajhokfpbbdkabhimmabk was paired, and the code can't be used again. Show a new code to pair another browser.", "Paired browsers", "Revoke". B-B8-02d-app-after-pair.txt.
77. OK. Step 3: "Governance and records" (library header, B-r2-B8-01d-done.txt and B-B8-06c-library.txt), "Capture methods". B-B8-03b-saved.txt.
78. OK. Step 3 (1): "Record a reason" / "Allowing “Browser capture: pages and posts saved with the browser extension” loosens the project's rules, so it needs a reason.", "Record reason"; "Save changes", "Saved.". B-B8-03a-browser-dialog.txt, B-B8-03a-saved.txt.
79. OK. Step 3 (2): "Allowing “Downloader: videos and posts saved from their links on the Capture screen” loosens the project's rules, so it needs a reason."; "Saved."; under "What a capture from the web also needs before it will run:" the "A legal basis, because …" sentence. B-B8-03b-downloader-dialog.txt, B-B8-03b-saved.txt.
80. OK. Before (3): "Project" "Web test", "Also download media with the downloader", "Capture this page"; then "This project's rules do not allow that." B-B8-03c-popup-no-basis.txt, B-B8-03c-popup-no-basis-after.txt.
81. OK. Step 3 (3): "Default legal basis for captures from the web (recorded with each capture that gives none)", "Setting the default legal basis for captures from the web to “Public task, GDPR Art. 6(1)(e)” loosens the project's rules, so it needs a reason.", "Saved.", "Nothing else under these rules." B-B8-03d-basis-dialog.txt, B-B8-03d-saved.txt.
82. OK. Step 4: "Project" "Web test", "Also download media with the downloader" ticked; "Capturing… keep this tab in front until it finishes." B-B8-04a-popup-state.txt (checked true), B-B8-04b-capturing.txt.
83. OK. Step 5: capture-280e9b38-…/page.html (2430 bytes) and screenshot.png (317743 bytes), both "AOENC1"; empty capture-bcbf8d0e-…; worker-6e76a3c6-… with .work-… and out; popup still "Capturing…". B-B8-05a-3s-tmp.txt, B-B8-05b-6s-tmp.txt, B-B8-05c-still-capturing.txt.
84. OK. Step 6: "Captured: saved to your library."; .tmp empty; list row "Morning light over the estuary. Notes on tide levels to follow. #fieldwork #tides", "Fieldnotes Example", "2026", "Social post". B-B8-06a-popup-done.txt, B-B8-06b-tmp.txt, B-B8-06c-library.txt.

## B5. Working copies (first pass)

85. OK. (a) "Drop PDFs, EPUBs, images, audio or video here to attach them.", "Market notes.pdf — Stored; it needs review: Some details could not be confirmed, so the source is in the review queue.", "Market notes", "Needs review", "Owusu, Ama", "Other". B-B5-a1-dropped.txt.
86. OK. (a) "2026-12-08 Owusu - Market notes.pdf.enc pdf · 1 KB · encrypted"; .tmp empty before, right after, 3 s later; seen only txn files. B-B5-a3-source.txt, B-B5-a0/a1/a2 tmp files, B-B5-a-seen-in-tmp.txt.
87. OK. (b) "Import from", "Folder" — "A folder and its subfolders, including ZIP archives inside it." —, "ZIP archive" — "One ZIP file.", "Folder path", "Scan". B-B5-b0-source-step.txt.
88. OK. (b) "Scan results" / "Nothing has been imported or changed yet. Scanned: /tmp/ao-e2e-…/zip-folder" / "Items" "2" (two lines) / "Size of the new files 2.1 KB · pdf: 2". B-B5-b1-scan.txt.
89. OK. (b) "Import 1. The import finished." / "Created 0" / "Waiting for review 2" / "Files copied into the library 2" / "Files left as links 0" / "Collections created 1" / "Open the review queue (2 items)". B-B5-b2-report.txt.
90. OK. (b) .tmp right after: …Archive paper one.pdf (1059 bytes), out/ocr.pdf, out/ocr.pdf.txt ("[OCR ski"), worker-ocr-…; 3 s later empty; seen batch-dry-…/zip-1, batch-…/zip-2. B-B5-b2-right-after-tmp.txt, B-B5-b3-3s-tmp.txt, B-B5-b-seen-in-tmp.txt.
91. OK. (b) "2026-12-08 Unknown - Archive paper one.pdf.enc pdf · 1 KB · encrypted" and "… - ocr-text - ocrmypdf - modified 2026-12-08 0647.txt.enc ocr-text · 26 bytes · encrypted"; the same for two. B-B5-b5-source-one.txt, B-B5-b5-source-two.txt.
92. OK. (c) "Capture from the web" (header link, B-B5-c3-library.txt), "Links, one per line", "Capture links", "Finished. Of 1 link: 1 done.", "Saved". B-B5-c1-finished.txt.
93. OK. (c) .tmp empty right after and 3 s later; seen capture-27b9328d-… with aoTest00001.mp4, .webp, .en.vtt, .info.json, snapshot.platform-metadata.json, worker-cf2e938f-…. B-B5-c1-right-after-tmp.txt, B-B5-c2-3s-tmp.txt, B-B5-c-seen-in-tmp.txt.
94. OK. (c) "Market day in Kumasi: a walk through the stalls", "Ama Test Channel", "2020", "Video"; "2020-11-09 Ama Test Channel - Market day in Kumasi.mp4.enc video · 41 bytes · encrypted", "….webp.enc thumbnail · 26 bytes · encrypted", "….json.enc platform-metadata · 1 KB · encrypted". B-B5-c3-library.txt, B-B5-c4-source.txt.
95. OK. (d) .tmp empty after the restart; "Files test" "Locked", "Files test is locked" / "Passphrase or recovery code" / "Unlock"; "4 sources"; .tmp empty. B-B5-d0-after-restart-tmp.txt, B-B5-d1-reopened.txt, B-B5-d2-unlocked.txt, B-B5-d3-tmp.txt.

## CARDS: T1

96. OK. T1 step 1: same as the owner's; "New project", the four boxes, identifiable ticked, "Encrypt this project" ticked and grey, "Create project" (B-B6-01-dialog.txt and .png); "I have saved the recovery code", "Done" (B-r2-B6-01b-recovery.txt, B-r2-B6-01c-recovery-ticked.txt).
97. OK. T1 step 2 labels: "Governance and records", "Consent and provenance", "Every identifiable source records its legal basis", "Record a reason", "Approved by", "Record reason", "Save changes", "Saved.", "Back to library". B-B6-02-dialog.txt, B-B6-02-saved.txt, B-B6-01-created.txt.
98. PROBLEM. T1 step 2 marked "unchanged, the owner's sentence included", resting on "So the sentence still holds": see line 25. The quoted refusal “Not added: Record a legal basis for identifiable data before storing it” is seen for a drop only; through Import the words differ (B-r2-B6-02b-import-scan-without-step2.txt), so "every file is refused with" those words is not shown by the evidence.
99. OK. T1 step 3: “Drop PDFs, EPUBs, images, audio or video here to attach them.” and “… — Stored; it needs review: Some details could not be confirmed, so the source is in the review queue.” B-B6-03-dropped.txt; minutes-long recording marked not rehearsed.
100. OK. T1 step 4 (new): “Play the recording and transcribe it”, “Speech model”, “(not installed)”, “Re-transcribe”; the starting rule from B3 (B-B3-05/06/07 -selected.txt). B-B6-04a-source.txt, B-B6-04b-transcript-open.txt.
101. OK. T1 step 5: “Back to library”, “Lock project”. B-B6-04c-running.txt, B-B6-05a-library-running.txt.
102. OK. T1 step 6: marked not rehearsed in Finder; listed by the script. B-B6-06a-right-after-lock-tmp.txt.
103. OK. T1 step 7: “Passphrase or recovery code”, “Unlock”; the top of the Library screen. B-B6-05b-locked.txt, B-B6-07a-unlocked.txt.
104. OK. T1 step 8: the title and “Play the recording and transcribe it”. B-B6-08a-source.txt.
105. OK. T1 see, step 4: the installed model, no not-installed line; “Transcribing with the … model. This can take several minutes. …”; “Stop transcribing”. B-B6-04b-transcript-open-selected.txt, B-B6-04c-running.txt.
106. OK. T1 see, step 5: “Transcribing recordings 5/100” with a bar before the lock; “(project) is locked”, “Passphrase or recovery code”, “Unlock”, “Locked”. B-B6-05a-library-running.txt, B-B6-05b-locked.txt.
107. OK. T1 see, step 5: “Transcribing recordings …” for a moment, gone within 3 seconds (replaces the owner's "nothing on the screen speaks of the transcription"). B-B6-05b-locked.png, B-B6-05c-locked-3s.txt.
108. OK. T1 see, step 6: no folder with the recording; an empty file “worker-…”; empty within 3 seconds (replaces "it was empty right after the lock"). B-B6-06a-right-after-lock-tmp.txt, B-B6-06b-3s-after-lock-tmp.txt.
109. OK. T1 see, step 7: “Transcribing recordings 5/100” with a bar within a second or two. B-B6-07a-unlocked.txt and .png.
110. OK. T1 see, step 8: the running model; “Transcribing with the … model …”; “The new transcript is ready … It is shown below.” with the transcript. B-B6-08b-transcript-rerun.txt and -selected.txt, B-B6-08c-done.txt.
111. OK. T1 see, "Normal, not a fault": a folder “worker-…” with the recording while it runs. B-B6-04c-tmp.txt, B-B6-07b-running-again-tmp.txt.
112. OK. T1: every "You should see" sentence of the owner's T1 (steps 4 to 8, normal, wrong-would-be) is confirmed or replaced.

## CARDS: T2

113. OK. T2 step 1 unchanged: dialog words and box states (B-B7-01-dialog.txt and .png, B-r2-B7-01a-dialog.txt); “I have saved the recovery code”, “Done” (B-r2-B7-01b-recovery.txt, B-r2-B7-01c-recovery-ticked.txt).
114. OK. T2 step 3 unchanged: “Import”, “Import from”, “Folder”, “Folder path”, “Scan”, “Next”, “Options”, “After import”, “OCR scanned PDFs” ticked, “Start import”. B-B7-01-created.txt, B-r2-B7-03a-source-step.txt, B-B7-03b-options.txt.
115. OK. T2 steps 4 to 6 unchanged: “Back to library”, the title, “Lock project”, .tmp listed (Finder not rehearsed, said). B-B7-04-source.txt, B-B7-04-library.txt, B-B7-05-locked.txt.
116. OK. T2 step 7 (new): “Unlock”, “Close”; clicking again without “Close” shows nothing new. B-B7-05-locked.txt, B-r2-B7-07b-clicked-60s.txt … -240s.txt, B-r2-B7-07c-close-and-title.txt.
117. OK. T2 see, step 3: “Report and undo”, “Waiting for review 1”, “Files copied into the library 1”; the reading starts by itself (shown in B-B7-03c-tmp.txt of the same step). B-B7-03c-report.txt.
118. OK. T2 see, step 4: “Viewing copies and text recognition”: “Text recognition of … has not run yet. It runs in the background; …”. B-B7-04-source.txt.
119. OK. T2 see, step 5: “(project) is locked” at once. B-B7-05-locked.txt.
120. OK. T2 see, step 6: an empty file “worker-…” and an empty folder “worker-ocr-…”; empty within 3 seconds. B-B7-06a-right-after-lock-tmp.txt, B-B7-06b-3s-tmp.txt.
121. OK. T2 see, step 7: reading starts again; after “Close” and a click no “has not run yet” line, a “Files” line with “ocr-text”. B-B7-07a-1s-after-unlock-tmp.txt, B-B7-07d-source-done.txt.
122. OK. T2: every "You should see" sentence of the owner's T2 is confirmed or replaced.

## CARDS: T5

123. OK. T5 step 1 unchanged: dialog (B-B8-01-dialog.txt and .png); “I have saved the recovery code”, “Done” (B-r2-B8-01b-recovery.txt, B-r2-B8-01c-recovery-ticked.txt).
124. OK. T5 step 2 unchanged: “Browser extension”, “Show a pairing code” as the button before the press (B-r2-B8-02a-before-code.txt and .png); “Pair with the desktop app”, “Pair” (B-B8-02b-popup-before-pair.txt).
125. OK. T5 step 2 and see: "Paired with the desktop app (port …)." and "No project allows browser capture. Allow it in a project's rules in the desktop app."; gone once step 3 (1) and (2) were done. B-B8-02c-popup-paired.txt, B-B8-03c-popup-no-basis.txt.
126. OK. T5 step 3: three “Record a reason” boxes, “Saved.” after each, the legal-basis field label. B-B8-03a-browser-dialog.txt, B-B8-03b-downloader-dialog.txt, B-B8-03d-basis-dialog.txt, B-B8-03a-saved.txt, B-B8-03b-saved.txt, B-B8-03d-saved.txt.
127. OK. T5 step 4: “Project” with the project, “Also download media with the downloader” ticked, “Capture this page”; a picture post instead of a video post, said in the report. B-B8-04a-popup-state.txt, B-B8-04a-popup.txt.
128. OK. T5 see, step 4: “Capturing… keep this tab in front until it finishes.” B-B8-04b-capturing.txt.
129. OK. T5 see, step 5: page.html and screenshot.png begin with "AOENC1"; opening them in Finder not rehearsed (in the card's own not-rehearsed list). B-B8-05b-6s-tmp.txt.
130. OK. T5 see, step 6: “Captured: saved to your library.”, .tmp empty, the post in the list. B-B8-06a-popup-done.txt, B-B8-06b-tmp.txt, B-B8-06c-library.txt.
131. OK. T5 see: without the legal basis only “This project's rules do not allow that.” B-B8-03c-popup-no-basis-after.txt.
132. OK. T5 see: the video unsealed in “worker-…” kept as reading the code only, said in the report.
133. OK. T5 extra sentence "A legal basis, because this project holds identifiable data and its rules require one. …". B-B8-03b-saved.txt.

## FAULTS MET

134. OK. Header still shows "Transcribing recordings 5/100" with its bar beside the "… is locked" box. B-B6-05b-locked.png.
135. OK. Clicking the title again does not refresh: 44 clicks over 4 minutes, .tmp empty from 60 s; "Close" and the title (or a reload) show "ocr-text". B-r2-B7-07b-clicked-60s.txt … -240s.txt, B-r2-B7-07c-close-and-title.txt, B-r2-log.txt, B-B7-07c-title-clicked-again-30s.txt, B-B7x-07d-source-done.png, B-B7x-07e-source-after-reload.txt.
136. OK. The list jumps from the run's model back to "medium". B-B3-10-reopened-running-selected.txt, B-B3-11-after-run-not-picked-selected.txt.
137. OK. "Stored; it needs review: …" for a plain drop; a tall empty band when locked; only "This project's rules do not allow that." B-B6-03-dropped.txt, B-B5-a1-dropped.txt, B-B6-05b-locked.png, B-B8-03c-popup-no-basis-after.txt.
138. OK. Harness note: installSpeechModel("large-v3") alone left large-v3 "(not installed)" in the first run. B-run-1.log (time-out on a disabled "Re-transcribe") with B-log.txt line 21.

## Counts

Claims checked: 138. OK: 136. PROBLEM: 2 (lines 25 and 98, the same matter in two places: the owner's T1 step 2 sentence "every file is refused with “Not added: …”" is kept as confirmed, while the report's own evidence shows other words for a file brought in through Import).

All 15 problems of the first check are corrected with evidence that exists and matches (lines 1 to 24 and 96, 113, 114, 123, 124, 135).

Verdict: problems.
