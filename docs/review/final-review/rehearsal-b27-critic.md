# Rehearsal of build 27: the critic's check

This check was made by reading files only. Nothing was run but `grep`. The owner's file is `docs/review/test-build-26.md`, Part 2, cards T1 to T6. The evidence folder is `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/rehearsal-b27/`. The merged report is `rehearsal-b27.md`, and "TC n" below means its text change number n in section 6.

How the items were counted. Every numbered step is one item. Every "You should see" sentence is one item, split where one sentence makes claims about two steps. Every "Wrong would be", every known-fault note and every bracket that says what the app shows is one item. The "*Why:*" line of each card is one item, judged on what it says the app does (its "Rehearsed with" and "Not rehearsed" parts describe the rehearsals and were not judged as claims about the screen). Where a text change replaces only part of a sentence, the replaced part and the rest are two items.

Every on-screen phrase named below was checked with `grep -F -c` in the named file. The list of 168 checks and their results is in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/critic/checks.tsv` and `checks-out.txt` in the same folder. In `B-C3-03-report.txt` a label and its number are split by a tab ("Waiting for review", tab, "1"); that is the table on the screen, not a different wording.

Totals: 107 items. WALKED 94. CHANGED-AND-COVERED 10. GAP 3.

## 1. The full table

### T1. Lock an encrypted project during a transcription (22 items)

| # | Item | Verdict | Proof |
|---|---|---|---|
| 1 | Why: a lock stops the transcription and removes the working copy at once; it starts again by itself after the unlock | WALKED | B-C4-06a-right-after-lock-tmp.txt (only an empty "worker-…" file), B-C4-06b-3s-after-lock-tmp.txt "(empty)", B-C4-07a-unlocked.txt "Transcribing recordings 5/100", B-C4-07b-running-again-tmp.txt |
| 2 | Step 1, with the bracket "Encrypt this project" ticked and grey | WALKED | B-C4-01-dialog.txt "Encryption is required."; B-log.txt "identifiable true, encrypt true disabled true"; B-C4-01-recovery.txt "I have saved the recovery code" |
| 3 | Step 2: "Consent and provenance", "Every identifiable source records its legal basis", "Record a reason", "Approved by", "Saved." | WALKED | B-C4-02-reason-dialog.txt, B-C4-02-saved.txt |
| 4 | Step 2's bracket: "Not added: Record a legal basis …" and the Import's "Scan" sentence | WALKED | B-r2-C4-02a-drop-without-step2.txt, B-r2-C4-02b-import-scan-without-step2.txt (both word for word) |
| 5 | Step 3: the drop zone's words and "… — Stored; it needs review: Some details could not be confirmed, so the source is in the review queue." | WALKED | B-C4-03-dropped.txt |
| 6 | Step 4, the actions: the title, "Play the recording and transcribe it", "Speech model", "Re-transcribe" | WALKED | B-r2-C4-04a-source.txt, B-C4-04b-transcript-open.txt, B-C4-04c-running.txt |
| 7 | Step 4, the claim: the list starts on "medium" if installed, otherwise on the most accurate installed model; a model not installed has "(not installed)" after its name | GAP | First pass agrees (B-C4-04b-transcript-open.txt has "medium (not installed)"; B-C4-04b-transcript-open-selected.txt "tiny (quickest, least accurate)"; B-C4x-00-transcript-open-selected.txt "medium"), but the second pass of the same step shows no "(not installed)" at all (B-r2-C4-04b-transcript-open.txt, count 0) while only tiny was installed (B-r2-C4-08b-transcript-rerun.txt "medium (not installed)"). The merged report leaves it NOT SETTLED (section 4, item 4) and proposes no text change. |
| 8 | Step 5: "Back to library", then "Lock project" | WALKED | B-r2-C4-05a-library-running.txt "Lock project", B-C4-05b-locked.txt |
| 9 | Step 6: look into .tmp | WALKED | listed instead of Finder (the card's own "Not rehearsed: Finder"): B-C4-06a-right-after-lock-tmp.txt |
| 10 | Step 7: passphrase, "Unlock", watch the top | WALKED | B-C4-07a-unlocked.txt |
| 11 | Step 8: the title, "Play the recording and transcribe it", wait to the end | WALKED | B-r2-C4-08a-source.txt (the link, count 1), B-C4-08b-transcript-rerun.txt, B-C4-08c-done.txt |
| 12 | You should see, step 4: "the list shows a model you have installed, and no line saying “… is not installed on this computer. …”" | GAP | Same conflict as item 7 (B-r2-C4-04b-transcript-open.txt against B-C4-04b-transcript-open-selected.txt); the "is not installed on this computer" line is absent (B-C4-04b-transcript-open.txt, count 0), but which model the list shows on build 27 is not settled, and there is no text change. |
| 13 | Step 4 after "Re-transcribe": "Transcribing with the … model. This can take several minutes. …" and "Stop transcribing" | WALKED | B-C4-04c-running.txt |
| 14 | Step 5: "Transcribing recordings 5/100" may already show before the lock | WALKED | B-r2-C4-05a-library-running.txt (shown); "may" covers B-C4-05a-library-running.txt where it did not show |
| 15 | Step 5: "(project) is locked" at once, "Passphrase or recovery code", "Unlock", "Locked" beside the name | WALKED | B-C4-05b-locked.txt "Lock test is locked", "Locked"; 75 ms in B-log.txt |
| 16 | Step 5: the line may still show for a moment; gone within 3 s; nothing speaks of the transcription | WALKED | B-r2-C4-05b-locked.txt "Transcribing recordings 5/100" at the lock; B-r2-C4-05c-locked-3s.txt "Transcrib" count 0 |
| 17 | Step 6: no folder with the recording; an empty "worker-…" file for a moment; empty within 3 s | WALKED | B-C4-06a-right-after-lock-tmp.txt ("[file, 0 bytes", no "interview-kumasi"), B-C4-06b-3s-after-lock-tmp.txt "(empty)" |
| 18 | Step 7: "Transcribing recordings 5/100" within a second or two | WALKED | B-C4-07a-unlocked.txt; B-log.txt 858 ms |
| 19 | Step 8: "the list shows the model it runs with; “Transcribing with the … model …”" | CHANGED-AND-COVERED | TC 1 |
| 20 | Step 8: "The new transcript is ready … It is shown below." with the transcript | WALKED | B-C4-08c-done.txt (the sentence and "Welcome to the market in Kumasi.") |
| 21 | Normal, not a fault: a "worker-…" folder with the recording while it runs | WALKED | B-C4-04c-tmp.txt, B-C4-07b-running-again-tmp.txt |
| 22 | Wrong would be (lock hangs; recording in .tmp while locked; line still there; no line after unlock) | WALKED | none of these happened: B-C4-05b-locked.txt, B-C4-06b-3s-after-lock-tmp.txt, B-r2-C4-05c-locked-3s.txt, B-C4-07a-unlocked.txt |

### T2. Lock during a scan reading (18 items)

| # | Item | Verdict | Proof |
|---|---|---|---|
| 1 | Why: a lock also stops the reading of a scan and removes its working copy | WALKED | B-C3-06a-right-after-lock-tmp.txt (no "scanned book"), B-C3-06b-3s-tmp.txt "(empty)"; build 27 read a 100-page scan within seconds of the unlock ("ocr-text" first seen at the click logged at +19.43 s in B-log.txt, B-C3-07c-click-again-1.txt), in line with "be quick" |
| 2 | Step 1, with the bracket "takes files with no change on the Governance screen" | WALKED | B-C3-01-dialog.txt "Encryption is optional for these rules."; B-log.txt "identifiable false, encrypt true disabled false"; B-C3-01-recovery.txt; the import went through with no Governance step (B-C3-03-report.txt) |
| 3 | Step 2: the PDF alone in a folder | WALKED | B-C3-03-scan.txt "Items" "1" |
| 4 | Step 3: "Import", "Import from", "Folder", "Folder path", "Scan", "Next", "Next", "After import", "OCR scanned PDFs" ticked, "Start import" | WALKED | B-C3-03-source-step.txt, B-C3-03-options.txt, B-log.txt "OCR scanned PDFs checked true" |
| 5 | Step 4: "Back to library" at once, click the title | WALKED | B-C3-04-source.txt |
| 6 | Step 5: "Lock project" while the line shows | WALKED | B-C3-05-locked.txt |
| 7 | Step 6: look into .tmp | WALKED | listed (Finder not rehearsed, as the card says): B-C3-06a-right-after-lock-tmp.txt |
| 8 | Step 7, first part: passphrase, "Unlock", click the title | WALKED | B-C3-07a-1s-after-unlock-tmp.txt, B-C3-07b-first-click.txt |
| 9 | Step 7, rest: "press “Close” … (clicking the title again without “Close” does not show anything new)" | CHANGED-AND-COVERED | TC 2 |
| 10 | You should see, step 3: "Report and undo", "Waiting for review 1", "Files copied into the library 1"; the reading starts by itself | WALKED | B-C3-03-report.txt (label and number split by a tab), B-C3-03-report-at-once-tmp.txt (the PDF in a worker folder) |
| 11 | Step 4: under "Viewing copies and text recognition", "Text recognition of … has not run yet. It runs in the background; …"; the only sign | WALKED | B-C3-04-source.txt; B-C3-04-library.txt has no progress line ("Transcribing" count 0) |
| 12 | Step 5: "(project) is locked" at once | WALKED | B-C3-05-locked.txt "Scan test is locked"; 83 ms in B-log.txt |
| 13 | Step 6: no file of the PDF; an empty "worker-…" file and an empty "worker-ocr-…" folder; empty within 3 s | WALKED | B-C3-06a-right-after-lock-tmp.txt, B-C3-06b-3s-tmp.txt |
| 14 | Step 7: the reading starts again by itself | WALKED | B-C3-07a-1s-after-unlock-tmp.txt (the PDF in a new worker folder) |
| 15 | Step 7: "“Close” and a click on the title show the panel without the “has not run yet” line" | CHANGED-AND-COVERED | TC 3 |
| 16 | Step 7: "Files" has a new line with "ocr-text" | WALKED | B-C3-07c-click-again-1.txt, B-C3-07d-close-and-title.txt |
| 17 | Wrong would be: the PDF in .tmp while locked | WALKED | B-C3-06a-right-after-lock-tmp.txt, B-C3-06b-3s-tmp.txt |
| 18 | Wrong would be: "has not run yet" staying for ever after "Close" and a new click | CHANGED-AND-COVERED | TC 4 |

### T3. Destroy raw data: what goes and what stays (20 items)

| # | Item | Verdict | Proof |
|---|---|---|---|
| 1 | Why: the recording goes, the transcript stays, the search still finds it | WALKED | A-C1-13-search-after.txt "1 source", A-C1-15-transcript-after.txt, A-C1-14-source-after-panel.txt |
| 2 | Step 1 (as T1 steps 1 and 2) | WALKED | A-C1-01a-newproject-dialog-dialog.txt, A-C1-02a-reason-dialog-dialog.txt, A-C1-02b-saved.txt |
| 3 | Step 2: drop, "Stored; it needs review", the link, an installed model, "Re-transcribe", "The new transcript is ready …" | WALKED | A-C1-03-dropped.txt, A-C1-04-source-panel.txt, A-C1-05-selected.txt, A-C1-06-transcribed.txt |
| 4 | Step 3: the word into "Search sources" | WALKED | A-C1-07-search-before.txt |
| 5 | Step 4: "Retention and destruction", "Destroy raw data after", "Save changes", "Saved." | WALKED | A-C1-08a-saved-at-once-card.txt, A-C1-08a-saved-at-once.txt (date typed, as the card says) |
| 6 | Step 5: back, then Governance again | WALKED | A-C1-09-reopened-card.txt |
| 7 | Step 6: "Destroy raw data", "Type destroy to confirm", "Destroy permanently" | WALKED | A-C1-10b-dialog-dialog.txt |
| 8 | Step 7: search again, the title, "Open the transcript" | WALKED | A-C1-13-search-after.txt, A-C1-14-source-after-panel.txt |
| 9 | Step 8 | CHANGED-AND-COVERED | TC 5 (the old words were also walked: A-C1-16a-editing.txt, A-C1-17-save-edit-after.txt) |
| 10 | You should see, step 3: "1 source", your recording | WALKED | A-C1-07-search-before.txt |
| 11 | Step 4: no reason asked; "Due for destruction" lists "(title) (1 file)" right after "Saved." | WALKED | A-C1-log.txt "reason dialog shown after Save changes: 0"; A-C1-08a-saved-at-once-card.txt "interview-kumasi (1 file)" |
| 12 | Step 5: still "(title) (1 file)" | WALKED | A-C1-09-reopened-card.txt |
| 13 | Step 6: the box's sentence "1 raw original will be overwritten and deleted, …" | WALKED | A-C1-10b-dialog-dialog.txt, word for word |
| 14 | Step 6: no progress; closed in under a second | WALKED | A-C1-10c-dialog-while-working.txt (words unchanged), A-C1-log.txt "closed after 324 ms" |
| 15 | Step 6: then "Nothing is due for destruction." and a new entry | WALKED | A-C1-10f-after-destroy-card.txt |
| 16 | Step 7: the search finds it; "This source has no recording to play. Its transcript is shown below."; the transcript; only "This source has no recording to transcribe."; no player | WALKED | A-C1-13-search-after.txt, A-C1-15-transcript-after.txt ("Speech model" count 0), A-C1-log.txt "audio elements on the transcript screen after: 0" |
| 17 | Step 8: "Your edits were not saved and are still here. …" | WALKED | A-C1-17-save-edit-after.txt, word for word |
| 18 | Step 8's bracket "(whether a kept transcript should stay editable is decision 40)." | CHANGED-AND-COVERED | TC 6 |
| 19 | Known fault: "Files" still lists the destroyed recording with its size | WALKED | A-C1-14-source-after-panel.txt "interview-kumasi.m4a.enc audio · 70 KB · encrypted" |
| 20 | Wrong would be (nothing due at step 4 or 5; still plays; search fails) | WALKED | A-C1-08a-saved-at-once-card.txt, A-C1-09-reopened-card.txt, A-C1-log.txt, A-C1-13-search-after.txt |

### T4. The destruction certificate (13 items)

| # | Item | Verdict | Proof |
|---|---|---|---|
| 1 | Why: every destruction writes a certificate | WALKED | A-C1-10f-after-destroy-card.txt, A-C1-24f-after-destroy-card.txt, A-C2-10f-after-destroy-card.txt |
| 2 | Step 1: the newest entry under "Destruction certificates" | WALKED | A-C1-10f-after-destroy-card.txt; newest on top in A-C1-24f-after-destroy-card.txt |
| 3 | "Destruction certificate destruction-(date) (time).json.enc" | WALKED | A-C1-10f-after-destroy-card.txt |
| 4 | "1 file destroyed on (date and time) by (a name)." | WALKED | A-C1-10f-after-destroy-card.txt "1 file destroyed on 2026-12-08T11:57:14.234Z by root." |
| 5 | "(the same time) — Backups holding them: no listed backup held these files." | WALKED | A-C1-10f-after-destroy-card.txt |
| 6 | "This certificate matches the project's audit log." | WALKED | A-C1-10f-after-destroy-card.txt |
| 7 | Its bracket "(for a moment … this line reads “Checking…” first)" | CHANGED-AND-COVERED | TC 7 |
| 8 | The note "Each file was overwritten with zeros and then deleted. This is a best effort" | WALKED | A-C1-10f-after-destroy-card.txt |
| 9 | "Saved as Projects/(project)/retention/destruction-….json.enc" | WALKED | A-C1-10f-after-destroy-card.txt |
| 10 | "Copy the reading" | WALKED | A-C1-10f-after-destroy-card.txt |
| 11 | The number of files, not their names | WALKED | A-C1-10f-after-destroy-card.txt ("interview-kumasi" count 0) |
| 12 | In the rehearsal the name after "by" was the computer's user | WALKED | A-C1-10f-after-destroy-card.txt "by root." (the harness's user) |
| 13 | Wrong would be (no entry; "0 files"; "not confirmed"; "Checking…" that stays) | WALKED | A-C1-10f-after-destroy-card.txt ("0 files" 0, "This certificate is not confirmed" 0), A-C1-10e-card-timeline.txt |

### T5. Save a page with a video post into an encrypted project (16 items)

| # | Item | Verdict | Proof |
|---|---|---|---|
| 1 | Why: the page is sealed while it is stored | WALKED | B-C5v-03-held-3s-tmp.txt, B-C5-05b-6s-tmp.txt ('starts "AOENC1') |
| 2 | Step 1 | WALKED | B-C5-01-dialog.txt "Encryption is required.", B-C5-01-recovery.txt |
| 3 | Step 2: "Browser extension", "Show a pairing code", port and code, "Pair with the desktop app", "Pair" | WALKED | B-C5-02a-before-code.txt, B-C5-02b-code-shown.txt, B-C5-02c-popup-before-pair.txt |
| 4 | Step 3, the opening words "In the app open “Governance and records”" | GAP | "Governance and records" is in none of the evidence files of that step (B-C5-02e-app-after-pair.txt, B-C5-03a-browser-saved.txt: count 0; the screen before step 3 is the Browser extension screen); only a later Library screen has it (B-C5-06c-library.txt). The merged report leaves it NOT SETTLED (section 4, item 7) and proposes no text change. |
| 5 | Step 3, the rest: "Capture methods", the three changes, each "Record a reason" box, "Saved." | WALKED | B-C5-03a-browser-saved.txt "Capture methods", B-C5-03a-browser-dialog.txt, B-C5-03b-downloader-dialog.txt, B-C5-03d-basis-dialog.txt, B-C5-03d-saved.txt |
| 6 | Step 4: "Project" shows the project, "Also download media with the downloader" ticked, "Capture this page" | WALKED | B-C5v-01-popup.txt, B-C5-04a-popup-state.txt "ticked" |
| 7 | Step 5: the folder "capture-…" holds page.html and screenshot.png | WALKED | B-C5v-03-held-3s-tmp.txt (judged by first bytes; Finder not rehearsed, as the card says) |
| 8 | Step 6: wait until the popup has finished | WALKED | B-C5v-04-popup-done.txt |
| 9 | You should see, step 2: "Paired with the desktop app (port …)." and "No project allows browser capture. …" | WALKED | B-C5-02d-popup-paired.txt |
| 10 | Step 4: "Capturing… keep this tab in front until it finishes." | WALKED | B-C5v-02-capturing.txt |
| 11 | Step 5: neither file opens; both begin with AOENC1 | WALKED | B-C5v-03-held-3s-tmp.txt, B-C5-05b-6s-tmp.txt |
| 12 | Step 6: "“Captured: saved to your library.”, .tmp is empty" | CHANGED-AND-COVERED | TC 8 |
| 13 | Step 6: .tmp is empty and the post is in the project's list | WALKED | B-C5v-04-right-after-popup-done-tmp.txt and B-C5v-05-when-shown-in-library-tmp.txt "(empty)"; B-C5v-05-library.txt "Market day in Kumasi" |
| 14 | Without the legal basis: only "This project's rules do not allow that." | WALKED | B-C5-03c-popup-no-basis-after.txt |
| 15 | "Not rehearsed, from reading the code only: the video … unsealed in a folder “worker-…” …" | CHANGED-AND-COVERED | TC 9 |
| 16 | Wrong would be: either file opens | WALKED | B-C5v-03-held-3s-tmp.txt (AOENC1) |

### T6. Build 25: destroy raw data while a transcription runs (18 items)

| # | Item | Verdict | Proof |
|---|---|---|---|
| 1 | Why: the destruction stops the running transcription and overwrites its working copy | WALKED | A-C2-10i-tmp-events.txt, A-C2-14-source-after-panel.txt |
| 2 | Step 1 | WALKED | A-C2-03-dropped.txt |
| 3 | Step 2 | WALKED | A-C2-04a-saved-at-once.txt "Saved." |
| 4 | Step 3 | WALKED | A-C2-06-selected.txt, A-C2-07-transcribing.txt |
| 5 | Step 4 | WALKED | A-C2-09-governance-card.txt, A-C2-10b-dialog-dialog.txt |
| 6 | Step 5 | WALKED | A-C2-10d-right-after-tmp.txt (listed, not Finder) |
| 7 | Step 6 (one minute later, as the card says) | WALKED | A-C2-13-library-after.txt, A-C2-14-source-after-panel.txt, A-C2-15-source-a-minute-later-panel.txt |
| 8 | You should see, step 2: "(title) (1 file)" right after "Saved." | WALKED | A-C2-04a-saved-at-once-card.txt |
| 9 | Step 3: "Transcribing with the … model …" and "Stop transcribing" | WALKED | A-C2-07-transcribing.txt |
| 10 | Step 4: "Transcribing recordings 5/100" with a bar at the top | CHANGED-AND-COVERED | TC 10 |
| 11 | Step 4: under "Due for destruction" "(title) (1 file)" | WALKED | A-C2-09-governance-card.txt |
| 12 | Step 4: no progress; closed in under half a second | WALKED | A-C2-10c-dialog-while-working.txt; A-C2-log.txt 477 ms, A-C2b-log.txt 493 ms |
| 13 | Step 4: then "Nothing is due for destruction." and a new certificate | WALKED | A-C2-10f-after-destroy-card.txt (end state; the order inside half a second is in A-C2-10e-card-timeline.txt) |
| 14 | Nothing says a transcription was stopped | WALKED | A-C2-10f-after-destroy.txt and A-C2b-10f-after-destroy.txt ("stopped" count 0) |
| 15 | Step 5: .tmp is empty | WALKED | A-C2-10d-right-after-tmp.txt, A-C2b-10d-right-after-tmp.txt |
| 16 | Step 6: the line is gone; neither link; no transcript later | WALKED | A-C2b-13-library-after.txt ("Transcribing recordings" 0), A-C2-14-source-after-panel.txt (both links 0), A-C2-15-source-a-minute-later-panel.txt, A-C2-16-after-release-panel.txt ("transcript" 0) |
| 17 | The "Files" list still shows the recording | WALKED | A-C2-14-source-after-panel.txt |
| 18 | Wrong would be (a transcript afterwards; a worker folder a minute later; an error) | WALKED | A-C2-16-after-release-panel.txt, A-C2-15-a-minute-later-tmp.txt "(empty)", A-C2-16-end-tmp.txt "(empty)" |

## 2. The gaps

1. T1, step 4, the sentence about where the "Speech model" list starts and the "(not installed)" marks. The second pass of the same step on build 27 (B-r2-C4-04b-transcript-open.txt) shows no "(not installed)" at all while only tiny was installed, against the first pass (B-C4-04b-transcript-open.txt). The merged report keeps the owner's words and marks them NOT SETTLED, with no text change.
2. T1, "You should see", step 4: "the list shows a model you have installed, and no line saying “… is not installed on this computer. …”". Same conflict, same files, no text change.
3. T5, step 3, the opening words "In the app open “Governance and records”". The press on that link is in no evidence file of the step; the Governance screen itself was reached (B-C5-03a-browser-saved.txt), but the screen before it was the Browser extension screen (B-C5-02e-app-after-pair.txt), which has no such link. The merged report marks it NOT SETTLED, with no text change.

## 3. The bad text changes

None. All ten OLD strings occur exactly once in `docs/review/test-build-26.md` (`grep -F -c` 1 and `grep -F -o` 1 each). Every quoted on-screen phrase of each NEW is in the evidence file the change names: TC 1 "Transcribing with the" in B-C4-08b-transcript-rerun.txt; TC 3 and TC 4 "has not run yet" in B-C3-07b-first-click.txt (1) and absent in B-C3-07c-click-again-1.txt (0); TC 5 and TC 6 "Discard edits", "Back to library" and "You have edits that are not saved. Save them as a new version or discard them first." in A-C1-18-leave-with-unsaved-edits.txt (1 each), the kept text back in A-C1-18b-discarded.txt; TC 7 "Checking…" in A-C1-10e, A-C2-10e and A-r2-C2-10e card timelines, and at +338 ms the entry without an audit line in A-C2-10e-card-timeline.txt; TC 8 "Captured: added to the downloaded source." in B-C5v-04-popup-done.txt and "Captured: saved to your library." in B-C5-06a-popup-done.txt; TC 9 "worker-" and "/out/aoTest00001.mp4" in B-C5v-seen-in-tmp.txt and "(empty)" in B-C5v-04-right-after-popup-done-tmp.txt; TC 10 "Transcribing recordings 5/100" in A-C2b-08-library-running.txt and A-r2-C2-08-library-running.txt, absent in A-C2-08-library-running.txt and A-r2-C2L-08-library-running.txt, with "pressed … 1570 ms after" in A-r2-C2L-log.txt. TC 2 quotes no on-screen phrase. The word "red" in TC 6 is visible only in A-C1-18-leave-with-unsaved-edits.png, which the change names.

## 4. The hints not confirmed

- Hint 5 (Bulk import, FR-849): no scenario confirmed or refuted that each item's files leave the run's working folder as soon as that item's outcome is final. There was no way to hold an import half-way; the 20 ms watch (B-C6-a-seen-in-tmp.txt) shows the "batch-…" folders during the run, and B-C6-a1-right-after-report-tmp.txt shows them gone once the report is up, which says nothing about when each item's files went. Only its "no screen should change" part was seen (B-C6-a-report.txt, B-C6-b-report.txt).

Hints 1, 2, 3 and 4 were confirmed by evidence (B-C3-07c-click-again-1.txt and B-C3-07f-title-field-after-click.txt; B-C4x-a2-ended-5s-selected.txt, B-C4x-b-stopped-selected.txt, B-C4x-c-ended-selected.txt, B-C4x-d2-run2-ended-selected.txt; three destructions with the same words and certificates, A-C1-10f, A-C1-24f, A-C2-10f; no "info.json" in the capture's working folder in B-C5p-seen-in-tmp.txt and B-C5v-seen-in-tmp.txt). Two parts of them were not tested: hint 2's "failed" case (no run was made to fail), and hint 3's inner workings, which no screen can show.

## Verdict

Gaps: 3 (all three are the items the merged report itself marks NOT SETTLED). Bad text changes: none. So the verdict is "gaps", not "complete".
