# Check of rehearsal-b26-B.md (group B, build 26)

Checked only by reading the report, the evidence files `B-*` in the scratch folder `rehearsal-b26`, the owner's cards (docs/review/test-build-25.md, Part 2, T1, T2, T5) and the brief. Nothing was run. Words were matched with grep -F against the named `.txt`; states were checked on the `.png`. In the `.txt` files a table row is separated by a TAB where the report writes a space (the report says so); such rows were checked in parts.

## B3. The "Speech model" list

1. OK. "Optional tools" header link. B-B3-02-dropped.txt.
2. OK. All four "Speech model: tiny/small/medium/large-v3" say "Not installed". B-B3-01-tools-none.txt.
3. OK. The tiny block says "Installed" after installSpeechModel("tiny"). B-B3-04-tools-tiny.txt.
4. OK (other file). First run: the list still said "large-v3 (most accurate, slowest) (not installed)". The report names B-run-1.log, which does not hold these words; they are in B-log.txt line 21 of that run (B3-12-picked-large).
5. PROBLEM. Step 1: "interview-kumasi" → "Play the recording and transcribe it" → "Transcript: interview-kumasi". No B3 evidence file holds "Play the recording and transcribe it" (no source panel was saved in B3); "Transcript: interview-kumasi" is in B-B3-03-transcript-none.txt.
6. OK. Step 1: the list shows "medium (not installed)"; every entry carries "(not installed)". B-B3-03-transcript-none-selected.txt and .txt.
7. OK. Step 1 notice "The speech model “medium” is not installed on this computer. Install it from the Optional tools screen." B-B3-03-transcript-none.txt.
8. OK. Step 2: "tiny (quickest, least accurate)", the other three "(not installed)", no notice. B-B3-05-transcript-tiny-selected.txt and .txt.
9. OK. Step 3: "large-v3 (most accurate, slowest)", no notice. B-B3-06-transcript-tiny-large-selected.txt.
10. OK. Step 4: "medium", no notice. B-B3-07-transcript-tiny-large-medium-selected.txt.
11. OK. Step 5: "Re-transcribe", "Transcribing with the tiny model. This can take several minutes. You can leave this screen: …" and "Stop transcribing"; list disabled on tiny. B-B3-08-running.txt, B-B3-08-running-selected.txt.
12. OK. Step 6: "Transcribing recordings 5/100" in the header. B-B3-09-library-running.txt.
13. OK. Step 6: reopened, list on tiny, disabled, same "Transcribing with the tiny model" line. B-B3-10-reopened-running-selected.txt (and .txt).
14. OK. Step 7: "The new transcript is ready (1 segment is flagged for review). It is shown below." and list back on "medium". B-B3-11-after-run-not-picked.txt and -selected.txt.
15. OK. Step 8: "Transcribing with the large-v3 model. …", list disabled on large-v3. B-B3-13-running-large.txt and -selected.txt.
16. OK. Step 8: after release the ready line and the list stays on "large-v3 (most accurate, slowest)". B-B3-14-after-run-picked.txt and -selected.txt.
17. OK. Step 9: "small (fast) (not installed)" and "The speech model “small” is not installed on this computer. Install it from the Optional tools screen." B-B3-15-picked-small-not-installed.txt and -selected.txt.
18. OK. Step 10: "tiny (quickest, least accurate)". B-B3-16-reopened-tiny-only-selected.txt.
19. OK. Step 11: .tmp empty. B-B3-17-tmp.txt.

## B6. T1 once through

20. OK. Step 1: "New project", "Project name", the four profile boxes unticked, "This project holds identifiable information about people" ticked, "Encrypt this project" ticked and grey, "Encryption is required. The project holds identifiable information, so its list of pseudonyms must be kept encrypted." B-B6-01-dialog.txt and .png.
21. OK. Step 1: "Create project". B-B6-01-dialog.txt.
22. PROBLEM. Step 1: ticked "I have saved the recovery code", "Done". These words are in no B evidence file (grep finds them nowhere); B-B6-01-created.png shows only the library after the project was made.
23. OK. Step 2: "Governance and records", "Consent and provenance", "Every identifiable source records its legal basis". B-B6-02-saved.txt.
24. OK. Step 2 dialog: "Record a reason" / "Setting consent.requireLegalBasis to false loosens the project's rules, so it needs a reason." / "Reason" / "Approved by" / "Record reason" / "Cancel". B-B6-02-dialog.txt.
25. OK. Step 2: "Save changes", "Saved.", "Back to library". B-B6-02-saved.txt.
26. OK. Step 3: "interview-kumasi.m4a — Stored; it needs review: Some details could not be confirmed, so the source is in the review queue." B-B6-03-dropped.txt.
27. OK. Step 4: source panel with "Play the recording and transcribe it". B-B6-04a-source.txt.
28. OK. Step 4: list on "tiny (quickest, least accurate)", no "not installed" notice. B-B6-04b-transcript-open.txt and -selected.txt.
29. OK. Step 4: "Re-transcribe", the full "Transcribing with the tiny model. …" sentence and "Stop transcribing". B-B6-04c-running.txt.
30. OK. Step 4: .tmp holds worker-…/in/…interview-kumasi.m4a (71711 bytes, "ftyp") and out/. B-B6-04c-tmp.txt.
31. OK. Step 5: "Transcribing recordings 5/100" with a bar before the lock. B-B6-05a-library-running.txt and .png.
32. OK. Step 5: "Lock test is locked" / "This project is encrypted. Enter its passphrase, or the recovery code you saved when it was created, to open it on this computer." / "Passphrase or recovery code" / "Unlock" / "Locked"; 71 ms in B-log.txt. B-B6-05b-locked.txt.
33. OK. Step 5: header still shows "Transcribing recordings 5/100" with its bar right after the lock. B-B6-05b-locked.txt and .png.
34. OK. Step 5: gone 3 s later. B-B6-05c-locked-3s.txt.
35. OK. Step 6: one empty file worker-… (0 bytes); 3 s later empty. B-B6-06a-right-after-lock-tmp.txt, B-B6-06b-3s-after-lock-tmp.txt.
36. OK. Step 7: "Transcribing recordings 5/100" with a bar after "Unlock", 802 ms in B-log.txt. B-B6-07a-unlocked.txt and .png.
37. OK. Step 7: .tmp holds the worker folder with the recording again. B-B6-07b-running-again-tmp.txt.
38. OK. Step 8: link "Play the recording and transcribe it". B-B6-08a-source.txt.
39. OK. Step 8: list on tiny, disabled, "Transcribing with the tiny model. …", "Stop transcribing". B-B6-08b-transcript-rerun.txt and -selected.txt.
40. OK. Step 8: "The new transcript is ready (1 segment is flagged for review). It is shown below." with three segments; .tmp empty. B-B6-08c-done.txt, B-B6-08c-tmp.txt.

## B7. T2 once through

41. OK. Step 1: four boxes unticked, "This project holds identifiable information about people" unticked, "Encrypt this project" ticked, "Encryption is optional for these rules." B-B7-01-dialog.txt and .png.
42. PROBLEM. Step 1: "Create project", "I have saved the recovery code", "Done". "Create project" is in B-B7-01-dialog.txt, but "I have saved the recovery code" and "Done" are in no evidence file.
43. OK. Step 3: "Import" (library header) and the wizard "Bulk import". B-B7-01-created.txt, B-B7-03a-scan.txt.
44. PROBLEM. Step 3: "Import from" "Folder"; typed the folder in "Folder path". No B7 file holds the wizard's Source step (B-B7-03a-scan.txt starts at "Scan results"); these labels are only in B-B5-b0-source-step.txt, a different scenario.
45. OK. Step 3: "Scan" → "Scan results"; "Next" → "Review"; "Next" → "Options". B-B7-03a-scan.txt, B-B7-03b-options.txt.
46. OK. Step 3: "After import" "OCR scanned PDFs" ticked. B-B7-03b-options.txt and .png (box ticked).
47. OK. Step 3: "Files": "Copy into the library" / "Link in place" / "Not available: this project keeps its files encrypted, so they are always copied." B-B7-03b-options.txt.
48. OK. Step 3: "Start import" → "Report and undo": "Import 1. The import finished." / "Created 0" / "Waiting for review 1" / "Files copied into the library 1" / "Files left as links 0" / "Open the review queue (1 item)" (table rows with TAB). B-B7-03c-report.txt.
49. OK. Step 3: .tmp worker-2562a522-…/in/…A scanned book.pdf (17169 bytes, "%PDF-1.7") and out/.work-…/ocrmypdf.io.…. B-B7-03c-tmp.txt.
50. OK. Step 4: "Viewing copies and text recognition" / "Text recognition of 2026-12-08 Unknown - A scanned book.pdf.enc has not run yet. It runs in the background; if the media helper is not running, it waits until it is running." and "2026-12-08 Unknown - A scanned book.pdf.enc pdf · 17 KB · encrypted". B-B7-04-source.txt.
51. OK. Step 5: "Scan test is locked" / passphrase sentence / "Passphrase or recovery code" / "Unlock", 90 ms in B-log.txt. B-B7-05-locked.txt.
52. OK. Step 6: empty file worker-2562a522-… and folder worker-ocr-fe271ea5-…; empty at 3 s and 6 s. B-B7-06a-right-after-lock-tmp.txt, B-B7-06b-3s-tmp.txt, B-B7-06c-6s-tmp.txt.
53. OK. Step 7: new worker-653c7fc1-…/in/…pdf (17169 bytes) and out/.work-…/ocrmypdf.io.… 1 s after unlock. B-B7-07a-1s-after-unlock-tmp.txt.
54. OK. Step 7: the same "has not run yet" line after the click. B-B7-07b-source.txt.
55. OK. Step 7: .tmp empty 33 s after unlock. B-B7-07c-while-6-tmp.txt (time in B-log.txt).
56. OK. Step 7: after 30 s of clicks still "Text recognition of … has not run yet. …". B-B7-07c-title-clicked-again-30s.txt.
57. OK. Step 7: after "Close" and the title, the line is gone and "2026-12-08 Unknown - A scanned book - ocr-text - ocrmypdf - modified 2026-12-08 0643.txt.enc ocr-text · 99 bytes · encrypted". B-B7-07d-source-done.txt.
58. OK. Step 7: the same after a fresh page load. B-B7-07e-source-after-reload.txt.
59. PROBLEM. Run 4: "the spec clicked the title 65 times over 6 minutes after the unlock and the 'has not run yet' line stayed". The report names only .tmp listings (B-B7-07c-while-12-tmp.txt … -60), which say nothing about the screen; run 4's screen files were overwritten by run 6. The only remaining record of that run, B-log.txt, says "B7 line gone after about 360 s after unlock (65 clicks)", not that the line stayed.
60. OK. Run 5 control: 28 clicks over 155 s, the line stayed. B-B7x-07d-source-done.txt still holds the line (B-log.txt has "28 clicks" and "155 s").
61. OK. Run 5: after a fresh load the "ocr-text" line, "… modified 2026-12-08 0640 …". B-B7x-07e-source-after-reload.txt.

## B8. T5 once through

62. OK. Step 1: "Encrypt this project" ticked and grey. B-B8-01-dialog.txt and .png.
63. PROBLEM. Step 1: "Create project", "I have saved the recovery code", "Done". "I have saved the recovery code" and "Done" are in no evidence file.
64. PROBLEM. Step 2: "Show a pairing code" as the app's control, and "Show a new code" called "the button's new label". The app's page (B-B8-02a-pairing-code.txt and .png) shows only a button "Show a new code" and its own instruction says "Choose “Show a new code” below."; "Show a pairing code" appears only inside the extension popup's instruction (B-B8-02b-popup-before-pair.txt). No evidence that the app had a control "Show a pairing code" or that the label changed.
65. OK. Step 2: "Port 33727", "Show a new code", "A pairing code is showing. It is valid for 5 minutes.", "Pairing code" "118325", "Valid for 5:00". B-B8-02a-pairing-code.txt.
66. OK. Step 2 popup: "Pair with the desktop app" / "In Alexandrine Oxiana, with your library open, choose “Browser extension” at the top of the window, then “Show a pairing code”. It shows a port number and a 6-digit code." / "Port" / "Pairing code" / "Pair". B-B8-02b-popup-before-pair.txt.
67. OK. Step 2: "Paired with the desktop app (port 33727). Unpair" / "No project allows browser capture. Allow it in a project's rules in the desktop app." / "Pairing done. Choose a project below." B-B8-02c-popup-paired.txt.
68. OK. Step 2: "The code was used: chrome-extension://ngmaebojohmcajhokfpbbdkabhimmabk was paired, and the code can't be used again. Show a new code to pair another browser." and "Paired browsers" with "Revoke". B-B8-02d-app-after-pair.txt.
69. OK. Step 3: "Back to library", "Governance and records", "Capture methods". B-B8-03b-saved.txt.
70. OK. Step 3 (1): "Record a reason" / "Allowing “Browser capture: pages and posts saved with the browser extension” loosens the project's rules, so it needs a reason." B-B8-03a-browser-dialog.txt.
71. OK. Step 3 (1): "Record reason", "Save changes", "Saved." B-B8-03a-saved.txt.
72. OK. Step 3 (2): "Allowing “Downloader: videos and posts saved from their links on the Capture screen” loosens the project's rules, so it needs a reason." B-B8-03b-downloader-dialog.txt.
73. OK. Step 3 (2): "Saved." and the line under "What a capture from the web also needs before it will run:": "A legal basis, because this project holds identifiable data and its rules require one. The Capture screen asks for it with each capture; the browser extension cannot, so its captures are refused until a default legal basis is set below." B-B8-03b-saved.txt.
74. OK. Before (3): popup "Project" "Web test", "Also download media with the downloader", "Capture this page". B-B8-03c-popup-no-basis.txt.
75. OK. Before (3): "This project's rules do not allow that." B-B8-03c-popup-no-basis-after.txt.
76. OK. Step 3 (3): "Default legal basis for captures from the web (recorded with each capture that gives none)" and "Setting the default legal basis for captures from the web to “Public task, GDPR Art. 6(1)(e)” loosens the project's rules, so it needs a reason." B-B8-03d-saved.txt, B-B8-03d-basis-dialog.txt.
77. OK. Step 3 (3): "Saved." and "Nothing else under these rules." B-B8-03d-saved.txt.
78. OK. Step 4: "Project" "Web test", "Also download media with the downloader" ticked. B-B8-04a-popup-state.txt (checked: true).
79. OK. Step 4: "Capturing… keep this tab in front until it finishes." B-B8-04b-capturing.txt.
80. OK. Step 5: capture-280e9b38-…/page.html (2430 bytes) and screenshot.png (317743 bytes), both "AOENC1"; empty capture-bcbf8d0e-…; worker-6e76a3c6-… with .work-… and out. B-B8-05a-3s-tmp.txt, B-B8-05b-6s-tmp.txt.
81. OK. Step 5: popup still "Capturing… keep this tab in front until it finishes." B-B8-05c-still-capturing.txt.
82. OK. Step 6: "Captured: saved to your library."; .tmp empty. B-B8-06a-popup-done.txt, B-B8-06b-tmp.txt.
83. OK. Step 6: list row "Morning light over the estuary. Notes on tide levels to follow. #fieldwork #tides", "Fieldnotes Example", "2026", "Social post". B-B8-06c-library.txt.

## B5. Working copies

84. PROBLEM. Project "Files test": "This project holds identifiable information about people" UNTICKED and "Encrypt this project" left ticked. No B5 evidence file of the dialog exists.
85. OK. (a) "Drop PDFs, EPUBs, images, audio or video here to attach them." and "Market notes.pdf — Stored; it needs review: Some details could not be confirmed, so the source is in the review queue."; row "Market notes", "Needs review", "Owusu, Ama", "Other". B-B5-a1-dropped.txt.
86. OK. (a) "2026-12-08 Owusu - Market notes.pdf.enc pdf · 1 KB · encrypted". B-B5-a3-source.txt.
87. OK. (a) .tmp empty before, right after, 3 s later; seen only txn-….json and txn-….orig-0.tmp-…. B-B5-a0/a1/a2 tmp files, B-B5-a-seen-in-tmp.txt.
88. OK. (b) "Import from" "Folder" — "A folder and its subfolders, including ZIP archives inside it." — "ZIP archive" — "One ZIP file." B-B5-b0-source-step.txt.
89. OK. (b) "Folder path", "Scan", "Scan results" / "Nothing has been imported or changed yet. Scanned: /tmp/ao-e2e-…/zip-folder" / "Items" "2" / "Size of the new files 2.1 KB · pdf: 2". B-B5-b0-source-step.txt, B-B5-b1-scan.txt.
90. OK. (b) "Import 1. The import finished." / "Created 0" / "Waiting for review 2" / "Files copied into the library 2" / "Files left as links 0" / "Collections created 1" / "Open the review queue (2 items)" (TAB rows). B-B5-b2-report.txt.
91. OK. (b) .tmp right after: worker-25d0a312-…/in/…Archive paper one.pdf (1059 bytes), out/ocr.pdf, out/ocr.pdf.txt ("[OCR ski"), empty worker-ocr-…; 3 s later empty. B-B5-b2-right-after-tmp.txt, B-B5-b3-3s-tmp.txt.
92. OK. (b) seen: batch-dry-…/zip-1, batch-…/zip-2, txn files, two worker-… and two worker-ocr-…. B-B5-b-seen-in-tmp.txt.
93. OK. (b) "2026-12-08 Unknown - Archive paper one.pdf.enc pdf · 1 KB · encrypted" and the ocr-text line "… modified 2026-12-08 0647.txt.enc ocr-text · 26 bytes · encrypted"; the same for two. B-B5-b5-source-one.txt, B-B5-b5-source-two.txt.
94. PROBLEM. (c) "Governance and records", "Downloader: videos and posts saved from their links on the Capture screen" ticked with a reason, "Save changes". No B5 evidence file holds this step (no B5 Governance screen or dialog was saved).
95. OK. (c) "Capture from the web", "Links, one per line", "Capture links", "Finished. Of 1 link: 1 done." and "Saved". B-B5-c3-library.txt, B-B5-c1-finished.txt.
96. OK. (c) .tmp empty right after and 3 s later; seen capture-27b9328d-… with aoTest00001.mp4, .webp, .en.vtt, .info.json, snapshot.platform-metadata.json, worker-cf2e938f-…/out and .work-…, txn files. B-B5-c1-right-after-tmp.txt, B-B5-c2-3s-tmp.txt, B-B5-c-seen-in-tmp.txt.
97. OK. (c) row "Market day in Kumasi: a walk through the stalls", "Ama Test Channel", "2020", "Video". B-B5-c3-library.txt.
98. OK. (c) "2020-11-09 Ama Test Channel - Market day in Kumasi.mp4.enc video · 41 bytes · encrypted", "….webp.enc thumbnail · 26 bytes · encrypted", "….json.enc platform-metadata · 1 KB · encrypted". B-B5-c4-source.txt.
99. OK. (d) .tmp empty after restart; "Files test" "Locked", "Files test is locked" / "Passphrase or recovery code" / "Unlock". B-B5-d0-after-restart-tmp.txt, B-B5-d1-reopened.txt.
100. OK. (d) after "Unlock": "4 sources", the same four; .tmp empty. B-B5-d2-unlocked.txt, B-B5-d3-tmp.txt.

## CARDS: T1

101. PROBLEM. T1 step 1: "Type a passphrase twice, press “Create project”, tick “I have saved the recovery code”, press “Done”." "I have saved the recovery code" and "Done" are in no evidence file (see line 22). The rest of the step ("New project", the four boxes, “This project holds identifiable information about people” ticked, “Encrypt this project” ticked and grey) is confirmed by B-B6-01-dialog.txt and .png.
102. PROBLEM. T1 step 2 is marked "(unchanged)", but it leaves out the owner's sentence "(Without this step every file is refused with “Not added: Record a legal basis for identifiable data before storing it”. That is a fault I found in the rehearsal: decision 41.)" without saying so, so it differs from the owner's file. Its control labels are confirmed (B-B6-02-dialog.txt, B-B6-02-saved.txt).
103. OK. T1 step 3: “Drop PDFs, EPUBs, images, audio or video here to attach them.” and “… — Stored; it needs review: Some details could not be confirmed, so the source is in the review queue.” B-B6-03-dropped.txt; minutes-long recording marked not rehearsed.
104. OK. T1 step 4: “Play the recording and transcribe it”, “Speech model”, “(not installed)”, “Re-transcribe”; starting model rule from B3 (B-B3-05/06/07 -selected.txt). B-B6-04a-source.txt, B-B6-04b-transcript-open.txt.
105. OK. T1 step 5: “Back to library”, “Lock project”. B-B6-04c-running.txt, B-B6-05a-library-running.txt.
106. OK. T1 step 6: marked not rehearsed in Finder; listed by the script. B-B6-06a-right-after-lock-tmp.txt.
107. OK. T1 step 7: “Passphrase or recovery code”, “Unlock”. B-B6-05b-locked.txt.
108. OK. T1 step 8: the title and “Play the recording and transcribe it”. B-B6-08a-source.txt.
109. OK. T1 see, step 4: installed model shown, no not-installed line; “Transcribing with the … model. This can take several minutes. …”; “Stop transcribing”. B-B6-04b-transcript-open-selected.txt, B-B6-04c-running.txt.
110. OK. T1 see, step 5: “Transcribing recordings 5/100” with a bar before the lock. B-B6-05a-library-running.txt and .png.
111. OK. T1 see, step 5: “(project) is locked”, “Passphrase or recovery code”, “Unlock”, “Locked”. B-B6-05b-locked.txt.
112. OK. T1 see, step 5: “Transcribing recordings …” for a moment, gone within 3 seconds, then nothing about the transcription (replaces the owner's "nothing on the screen speaks of the transcription"). B-B6-05b-locked.png, B-B6-05c-locked-3s.txt.
113. OK. T1 see, step 6: no folder with the recording; an empty file “worker-…” for a moment; empty within 3 seconds (replaces "it was empty right after the lock"). B-B6-06a-right-after-lock-tmp.txt, B-B6-06b-3s-after-lock-tmp.txt.
114. OK. T1 see, step 7: “Transcribing recordings 5/100” with a bar within a second or two. B-B6-07a-unlocked.txt and .png, B-log.txt (802 ms).
115. OK. T1 see, step 8: running model shown; “Transcribing with the … model …”; “The new transcript is ready … It is shown below.” with the transcript. B-B6-08b-transcript-rerun.txt, B-B6-08c-done.txt.
116. OK. T1 see, "Normal, not a fault": folder “worker-…” with the recording while it runs. B-B6-04c-tmp.txt, B-B6-07b-running-again-tmp.txt.
117. OK. T1: every "You should see" sentence of the owner's T1 is confirmed or replaced (steps 4, 5, 6, 7, 8, normal, wrong-would-be).

## CARDS: T2

118. PROBLEM. T2 "Steps 1 to 6 are unchanged as steps". Step 1's “I have saved the recovery code” and “Done” are in no evidence file, and step 3's “Import from”, “Folder” and “Folder path” are in no B7 evidence file (only in B-B5-b0-source-step.txt of another scenario). The rest of steps 1 to 6 is confirmed (B-B7-01-dialog.txt and .png, B-B7-03b-options.txt and .png, B-B7-03c-report.txt, B-B7-04-source.txt, B-B7-05-locked.txt).
119. OK. T2 step 7 (new): “Unlock”, “Close”; clicking again without “Close” shows nothing new. B-B7-05-locked.txt, B-B7-07c-title-clicked-again-30s.txt, B-B7-07d-source-done.txt.
120. OK. T2 see, step 3: “Report and undo” with “Waiting for review 1” and “Files copied into the library 1” (TAB in the file, checked in parts); reading starts by itself (B-B7-03c-tmp.txt). B-B7-03c-report.txt.
121. OK. T2 see, step 4: “Viewing copies and text recognition”: “Text recognition of … has not run yet. It runs in the background; …”. B-B7-04-source.txt.
122. OK. T2 see, step 5: “(project) is locked” at once. B-B7-05-locked.txt.
123. OK. T2 see, step 6: no file of the PDF; an empty file “worker-…” and an empty folder “worker-ocr-…” for a moment; empty within 3 seconds. B-B7-06a-right-after-lock-tmp.txt, B-B7-06b-3s-tmp.txt.
124. OK. T2 see, step 7: reading starts again (B-B7-07a-1s-after-unlock-tmp.txt); after “Close” and a click, no “has not run yet” line and a “Files” line with “ocr-text”. B-B7-07d-source-done.txt.
125. OK. T2: every "You should see" sentence of the owner's T2 is confirmed or replaced.

## CARDS: T5

126. PROBLEM. T5 "unchanged", step 1: “I have saved the recovery code” and “Done” are in no evidence file.
127. PROBLEM. T5 "unchanged", step 2: “Show a pairing code” as the control to click in the app is not seen; the app's page shows only “Show a new code” and tells the person to "Choose “Show a new code” below." (B-B8-02a-pairing-code.txt and .png). The owner's wording is therefore not confirmed by the evidence.
128. OK. T5 step 2 and see: "Paired with the desktop app (port …)." and "No project allows browser capture. Allow it in a project's rules in the desktop app." B-B8-02c-popup-paired.txt.
129. OK. T5 step 3: three “Record a reason” boxes and “Saved.” after each. B-B8-03a-browser-dialog.txt, B-B8-03b-downloader-dialog.txt, B-B8-03d-basis-dialog.txt, B-B8-03a-saved.txt, B-B8-03b-saved.txt, B-B8-03d-saved.txt.
130. OK. T5 step 4: “Project” shows the project and “Also download media with the downloader” ticked; “Capture this page”. B-B8-04a-popup-state.txt, B-B8-04a-popup.txt.
131. OK. T5 see, step 4: “Capturing… keep this tab in front until it finishes.” B-B8-04b-capturing.txt.
132. OK. T5 see, step 5: page.html and screenshot.png begin with "AOENC1"; opening in Finder not rehearsed (in the card's own not-rehearsed list). B-B8-05b-6s-tmp.txt.
133. OK. T5 see, step 6: “Captured: saved to your library.”, .tmp empty, the post in the list. B-B8-06a-popup-done.txt, B-B8-06b-tmp.txt, B-B8-06c-library.txt.
134. OK. T5 see: without the legal basis “This project's rules do not allow that.” B-B8-03c-popup-no-basis-after.txt.
135. OK. T5 see: the video lying unsealed in “worker-…” kept as reading the code only, not rehearsed. Stated in the report.
136. OK. T5 extra sentence: "A legal basis, because this project holds identifiable data …". B-B8-03b-saved.txt.

## FAULTS MET

137. OK. Header still shows "Transcribing recordings 5/100" with its bar beside the "… is locked" box. B-B6-05b-locked.png.
138. PROBLEM. "the panel kept saying "Text recognition of … has not run yet. …" for 6 minutes of clicks". The 6 minutes rest on run 4, whose screen files were overwritten; B-log.txt for that run says "line gone after about 360 s after unlock (65 clicks)". The screenshots it names (B-B7-07c-title-clicked-again-30s.png, 30 s; B-B7x-07d-source-done.png, 155 s) do not show 6 minutes. The rest of the line (only "Close" and the title, or a fresh page, show "ocr-text") is confirmed by B-B7-07d-source-done.txt and B-B7x-07e-source-after-reload.txt.
139. OK. The list jumps from the run's model back to "medium". B-B3-10-reopened-running-selected.txt, B-B3-11-after-run-not-picked-selected.txt.
140. OK. "Stored; it needs review: Some details could not be confirmed, so the source is in the review queue." for a plain drop; tall empty band when locked; "This project's rules do not allow that." B-B6-03-dropped.txt, B-B5-a1-dropped.txt, B-B6-05b-locked.png, B-B8-03c-popup-no-basis-after.txt.

## Counts

Claims checked: 140. OK: 125. PROBLEM: 15 (lines 5, 22, 42, 44, 59, 63, 64, 84, 94, 101, 102, 118, 126, 127 and 138; lines 59 and 138 are the same run-4 matter in two places).

Verdict: problems.
