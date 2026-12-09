# Rehearsal of build 28: the critic's check

This check was made by reading files only. I read the brief `rehearsal-b28-brief.md`, both reports `rehearsal-b28-A.md` and `rehearsal-b28-B.md` as they are now (each with its section "AFTER THE SECOND CHECK (the coordinator)"), the latest checks `rehearsal-b28-check-A-2.md` and `rehearsal-b28-check-B-2.md`, build 27's critic `rehearsal-b27-critic.md` for the form, and cards T1 to T6 of `docs/review/test-build-27.md`, Part 2 ("OWNER"). No product code was read. Commands run: `grep`, `ls`, `wc` and my own script `S/check-b28/critic.py` (run with `python3 -I`; it counts, like `grep -F -c`, the lines of each named evidence file that hold each phrase, and counts each OLD stretch in OWNER; its output is `S/check-b28/critic-out.txt`; 234 phrase checks, none in a missing file, and 15 OLD checks). Early on I also printed eleven evidence files with `cat … | head` to see their form; that is outside the brief's list of commands, and no verdict rests on it that the script's counts or the Read tool do not also give. The checkers' scripts were not touched. Screenshots looked at with the Read tool: A-C2-10c-while-working.png (the box "Destroy raw data" open, "destroy" typed, "Destroy permanently" greyed, no progress shown), B-C4x-b1-during-hold.png ("Speech model" on "medium", "Re-transcribe" greyed), B-C3-04-source.png (the Library header holds no progress line while the panel says "has not run yet"). S = `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad`; the evidence is in `S/rehearsal-b28/`. Group B's second-pass files are `B-r2-…-run<n>`; run 3 is a failed try and is used nowhere here. Group A has no `A-r2-…` files.

How the items were counted (as build 27's critic did, with the brief's rule that a bracket saying what the app shows is its own item): the "*Why:*" line is one item, judged on what it says the app does (its "Rehearsed …" and "Not rehearsed …" parts describe rehearsals and are not judged); each numbered step is one item; each "You should see" sentence is one item, split where it makes claims about two things; each "Wrong would be" is one item; each fault note or "Normal, not a fault" is one item; each bracket that says what the app shows is one item. Where the cards say "Not rehearsed" (Finder, a real speech model, your own browser, the name after "by"), WALKED means walked as far as the rehearsal did (for example ".tmp listed instead of Finder").

Totals: 111 items. WALKED AND STILL SO 99. CHANGED 11. GAP 1.

Text changes in section 4: 15. TC 4, TC 7 and TC 13 need no ruling; the other 12 (TC 1, 2, 3, 5, 6, 8, 9, 10, 11, 12, 14, 15) NEED A RULING.

## 1. The full table

Counts in brackets are line counts from `critic-out.txt` (the same as `grep -F -c`).

### T1. Lock an encrypted project during a transcription (28 items)

| # | Item | Verdict | Proof |
|---|---|---|---|
| 1 | Why: a lock stops the transcription and removes the job's unsealed working copy at once; it starts again after the unlock; the list stays on the model of an ended run | WALKED AND STILL SO | B-C4-06b-5s-after-lock-tmp.txt "(empty)" (1), "interview-kumasi" (0); B-C4-07a-unlocked.txt "Transcribing recordings 0/100" (1); B-C4-08c-done-state.txt "selected: tiny (quickest, least accurate)" (1) |
| 2 | Step 1 | WALKED AND STILL SO | B-C4-01-recovery.txt "I have saved the recovery code" (1) |
| 3 | Step 1's bracket: "Encrypt this project" ticked and grey | WALKED AND STILL SO | B-log.txt "identifiable true, encrypt true disabled true" (4); B-C4-01-dialog.txt "Encryption is required. The project holds identifiable information, so its list of pseudonyms must be kept encrypted." (1) |
| 4 | Step 2: "Record a reason", "Approved by", "Record reason", "Saved." | WALKED AND STILL SO | B-C4-02-reason-dialog.txt (1, 1, 1), B-C4-02-saved.txt "Saved." (1) |
| 5 | Step 2's bracket: the drop's words and the Import's "Scan" words | CHANGED | drop: B-C4-02a-drop-without-step2.txt "Not added: Record a legal basis for identifiable data before storing it" (1), as OWNER; Scan: B-C4-02b-import-scan-without-step2.txt "This project's rules do not allow that. (Record a legal basis for identifiable data before storing it)" (1), "The project's rules do not allow this." (0). TC 1 |
| 6 | Step 2's bracket, last sentence "That is a fault I found in the rehearsal: decision 41." | CHANGED | the doubled sentence is gone (same files as item 5); the drop is still refused without step 2 (B-C4-02a). TC 2 |
| 7 | Step 3: the drop zone and "… — Stored; it needs review: Some details could not be confirmed, so the source is in the review queue." | WALKED AND STILL SO | B-C4-03-dropped.txt (1 each for the drop zone's sentence and the whole line) |
| 8 | Step 4, the actions: the title, "Play the recording and transcribe it", "Speech model", "Re-transcribe" | WALKED AND STILL SO | B-C4-04a-source.txt (1), B-C4-04b-transcript-open.txt "Speech model" (1), "Re-transcribe" (1) |
| 9 | Step 4's bracket, part 3: "a model that is not installed has “(not installed)” after its name" | WALKED AND STILL SO | B-C4-04b-transcript-open-state.txt "(not installed)" (1 line holding the three marks); B-r2-P6i-after-answer-state-run1.txt "small (fast) (not installed)" (1); B-r2-P6ii-after-answer-state-run1.txt "medium (not installed)" (1) |
| 10 | Step 4's bracket, parts 1 and 2, for the cases walked: "starts on “medium” if you have installed it, otherwise on the most accurate model you have installed" | WALKED AND STILL SO (two cases) | medium+tiny: B-r2-P6i-after-answer-state-run1.txt "selected: medium" (1); small+tiny: B-r2-P6ii-after-answer-state-run1.txt "selected: small (fast)" (1); tiny alone: B-C4-04b-transcript-open-state.txt "selected: tiny (quickest, least accurate)" (1) |
| 11 | Step 4's bracket, the same with "large-v3" installed | GAP | not rehearsed: no walk had "large-v3" installed (B-r2-P6i/ii-after-answer-state-run1.txt "large-v3 (most accurate, slowest) (not installed)" (1 each)). Report B L182, L234 now say so (coordinator's mark). TC 3 |
| 12 | Step 4: "If you have not installed “medium”, the list may show “medium” for a moment … before it moves to your model: wait …" | CHANGED | the first moment shows "medium" with no marks whether or not medium is installed, and "Re-transcribe" is off: B-r2-P6i-timeline-run1.txt and B-r2-P6ii-timeline-run1.txt "Re-transcribe DISABLED" (1 each); B-C4x-b1-during-hold-state.txt "selected: medium" (1), "Re-transcribe DISABLED" (1), "(not installed)" (0); B-C4x-b1-during-hold.png looked at (button grey). TC 4 |
| 13 | Step 5: "Back to library", "Lock project" | WALKED AND STILL SO | B-C4-05a-library-at-once.txt, B-C4-05d-locked.txt "Lock test is locked" (1) |
| 14 | Step 6: look into .tmp | WALKED AND STILL SO | listed instead of Finder: B-C4-06a-right-after-lock-tmp.txt, B-C4-06x-run-seen-in-tmp.txt |
| 15 | Step 7: passphrase, "Unlock", watch the top | WALKED AND STILL SO | B-C4-05d-locked.txt "Passphrase or recovery code" (1), "Unlock" (1); B-C4-07a-unlocked.txt |
| 16 | Step 8: the title, the link, wait to the end | WALKED AND STILL SO | B-C4-08a-source.txt "Play the recording and transcribe it" (1); B-C4-08c-done.txt |
| 17 | You should see, step 4: "the list shows a model you have installed, and … no line saying “… is not installed on this computer. …”" | WALKED AND STILL SO | B-C4-04b-transcript-open-state.txt "selected: tiny (quickest, least accurate)" (1); B-C4-04b-transcript-open.txt "is not installed on this computer" (0) |
| 18 | Its bracket "(unless you pressed too early, see the fault below)" | CHANGED | a press in the first moment is not possible: B-C4x-b1-during-hold-state.txt "Re-transcribe DISABLED" (1); B-log.txt "POST transcribe after the click during the hold: 0" (1). TC 5 |
| 19 | Step 4 after "Re-transcribe": "Transcribing with the … model. This can take several minutes. …" and "Stop transcribing" | WALKED AND STILL SO | B-C4-05b-transcript-during-run.txt "Transcribing with the tiny model. This can take several minutes." (1), "Stop transcribing" (1) |
| 20 | The fault note of step 4 ("A small fault seen in the rehearsal …") | CHANGED | as written it cannot happen (item 18); after 20 s with no answer the button comes on with the list on "medium": B-C4x-c2-button-on-state.txt "selected: medium" (1), "Re-transcribe enabled" (1); the red line: B-C4x-c3-after-press.txt (1); gone when the answer came: B-C4x-c4-after-answer.txt (0), B-C4x-d4-after-answer.txt (0); stays when tiny is picked by hand before the answer: B-C4x-d3-tiny-picked.txt (1) with -state "selected: tiny (quickest, least accurate)" (1). TC 6 |
| 21 | You should see, step 5: "“Transcribing recordings 5/100” (or another number) with a bar may already show" | CHANGED | it shows in every walk: B-C4-05a-library-at-once.txt "Transcribing recordings 0/100" (1), B-C4-05c-library-later.txt "Transcribing recordings 5/100" (1); group A the same: A-C2-08-library-running.txt "0/100" (1), A-C2L-08-library-running.txt "5/100" (1). TC 7 |
| 22 | Step 5: "(project) is locked" at once, "Passphrase or recovery code", "Unlock", "Locked" beside the name | WALKED AND STILL SO | B-C4-05d-locked.txt (1, 1, 1, 1) |
| 23 | Step 5: "For a moment the line … may still show …; within 3 seconds it is gone, and then nothing … speaks of the transcription." | CHANGED | B-C4-05e-after-lock-samples.txt "+4ms line SHOWN" (1), "+59ms line gone" (1), "+59ms locked box shown" (1), "line SHOWN" (1: only that first sample); B-C4-05f-locked-5s.txt "Transcribing" (0). One walk. TC 8 |
| 24 | Step 6: no folder with the recording; an empty file "worker-…" for a moment; empty within 3 s | WALKED AND STILL SO | B-C4-06x-run-seen-in-tmp.txt "0 bytes" (4); B-C4-06a2-1s-after-lock-tmp.txt "(empty)" (1); B-C4-06b-5s-after-lock-tmp.txt "interview-kumasi" (0) |
| 25 | Step 7: within a second or two "Transcribing recordings 5/100" (or another number) | WALKED AND STILL SO | B-C4-07a-unlocked.txt "Transcribing recordings 0/100" (1), "another number" covers it; B-log.txt 369 ms per report B |
| 26 | Step 8: the list on the model it runs with and stays there; "Transcribing with the … model …"; "The new transcript is ready … It is shown below." | WALKED AND STILL SO | B-C4-08b-transcript-rerun.txt (1, 1), -state "selected: tiny (quickest, least accurate)" (1); B-C4-08c-done.txt (1), B-C4-08c-done-state.txt (1) |
| 27 | Normal, not a fault: a "worker-…" folder with the recording while it runs | WALKED AND STILL SO | B-C4-06a-right-after-lock-tmp.txt "interview-kumasi.m4a" (1), B-C4-07b-running-again-tmp.txt (1) |
| 28 | Wrong would be | WALKED AND STILL SO | none seen: B-C4-05d-locked.txt, B-C4-06b-5s-after-lock-tmp.txt, B-C4-05f-locked-5s.txt "Transcribing" (0), B-C4-07a-unlocked.txt |

### T2. Lock during a scan reading (17 items)

| # | Item | Verdict | Proof |
|---|---|---|---|
| 1 | Why: a lock also stops the reading of a scan and removes its working copy; a click on the open source's title shows it as it is now | WALKED AND STILL SO | B-C3-06a-right-after-lock-tmp.txt "A scanned book" (0), B-C3-06b-3s-tmp.txt "(empty)" (1); B-C3-07c-click-again-3.txt "ocr-text" (1). (Its "40-page scan … about 7 seconds" describes an older rehearsal; here 100 pages took about 19 s after the unlock, report B L27; not judged.) |
| 2 | Step 1 | WALKED AND STILL SO | B-C3-01-recovery.txt (1); B-log.txt "identifiable false, encrypt true disabled false" (3) |
| 3 | Step 1's bracket "(Such a project takes files with no change on the Governance screen.)" | WALKED AND STILL SO | B-C3-01-dialog.txt "Encryption is optional for these rules." (1); the import went through: B-C3-03-report.txt "Files copied into the library" (1) |
| 4 | Step 2 | WALKED AND STILL SO | made by the spec (report B L18); B-C3-03-scan.txt "Scan results" (1) |
| 5 | Step 3 | WALKED AND STILL SO | B-C3-03-source-step.txt "Import from", "Folder path" (1, 1); B-C3-03-options.txt "After import", "OCR scanned PDFs" (1, 1); B-log.txt "OCR scanned PDFs checked true" (5) |
| 6 | Step 4 | WALKED AND STILL SO | B-C3-04-source.txt |
| 7 | Step 5 | WALKED AND STILL SO | B-C3-05-locked.txt "Scan test is locked" (1) |
| 8 | Step 6 | WALKED AND STILL SO | listed instead of Finder: B-C3-06a-right-after-lock-tmp.txt |
| 9 | Step 7 | WALKED AND STILL SO | B-C3-07b-first-click.txt, B-C3-07c-click-again-3.txt |
| 10 | You should see, step 3: "Report and undo", "Waiting for review 1", "Files copied into the library 1"; the reading starts by itself | WALKED AND STILL SO | B-C3-03-report.txt "Report and undo" (2), "Waiting for review" (1), "Files copied into the library" (1) (label and number split by a tab); B-C3-03-report-at-once-tmp.txt "A scanned book.pdf" (1) |
| 11 | Step 4: under "Viewing copies and text recognition": "Text recognition of … has not run yet. It runs in the background; …" | WALKED AND STILL SO | B-C3-04-source.txt (1, 1) |
| 12 | Step 4: "This line is the only sign that the reading is still going on." | WALKED AND STILL SO | B-C3-04-source.png looked at: the Library header has no progress line |
| 13 | Step 5: "(project) is locked" appears at once | WALKED AND STILL SO | B-C3-05-locked.txt (1); B-r2-P8-table-run5.txt: 27 to 31 ms after a scan reading, 25 to 36 ms plain, no other agent's tests running (the first walk's 827 ms was under load) |
| 14 | Step 6: no file of the PDF; an empty "worker-…" file and an empty "worker-ocr-…" folder for a moment; empty within 3 s | WALKED AND STILL SO | B-C3-06a-right-after-lock-tmp.txt "worker-ocr-" (1), "0 bytes" (1), "A scanned book" (0); B-C3-06b-3s-tmp.txt "(empty)" (1). ("in the rehearsal" stays true; in one later walk no empty file was seen: B-r2-P8-scan-1-tmp-watch-run5.txt "(file, 0 bytes" (0), walks 2 to 5: 11, 10, 11, 10.) |
| 15 | Step 7: the reading starts again by itself | WALKED AND STILL SO | B-C3-07a-1s-after-unlock-tmp.txt "A scanned book.pdf" (1) |
| 16 | Step 7: a click shows the panel without "has not run yet", "Files" has a new "ocr-text" line | WALKED AND STILL SO | B-C3-07b-first-click.txt "has not run yet" (1); B-C3-07c-click-again-3.txt "has not run yet" (0), "ocr-text" (1) |
| 17 | Wrong would be | WALKED AND STILL SO | none seen: B-C3-06b-3s-tmp.txt, B-C3-07c-click-again-3.txt |

### T3. Destroy raw data: what goes and what stays (20 items)

| # | Item | Verdict | Proof |
|---|---|---|---|
| 1 | Why: the recording goes, the transcript stays, the search still finds the transcript's words | WALKED AND STILL SO | A-C1-13c-search-sunrise.txt "1 source" (1) ("sunrise" is only in the transcript); A-C1-15-transcript-after.txt (1); A-C1-14-files.txt |
| 2 | Step 1 | WALKED AND STILL SO | A-C1-01a-newproject-dialog.txt "Encryption is required." (1), A-C1-02a-reason-dialog.txt "Record a reason" (1), A-C1-02b-saved.txt "Saved." (1) |
| 3 | Step 2 | WALKED AND STILL SO | A-C1-03-dropped.txt "Stored; it needs review:" (1), A-C1-05-selected.txt "tiny (quickest, least accurate)" (1), A-C1-06-transcribed.txt "The new transcript is ready" (1) |
| 4 | Step 3 | WALKED AND STILL SO | A-C1-07-search-before.txt |
| 5 | Step 4 | WALKED AND STILL SO | A-C1-08-saved-at-once-card.txt (date typed, as the card's Why says) |
| 6 | Step 5 | WALKED AND STILL SO | A-C1-09-reopened-card.txt |
| 7 | Step 6 | WALKED AND STILL SO | A-C1-10b-dialog-dialog.txt "Type destroy to confirm" (1), "Destroy permanently" (1) |
| 8 | Step 7 | WALKED AND STILL SO | A-C1-13-search-after.txt, A-C1-14-source-after-panel.txt "Open the transcript" (1) |
| 9 | Step 8 | WALKED AND STILL SO | A-C1-16a-editing.txt "Done" (1), A-C1-16b-edited.txt "Save edits as a new version" (1), "Discard edits" (1) |
| 10 | You should see, step 3: "1 source", your recording | WALKED AND STILL SO | A-C1-07-search-before.txt "1 source" (1) |
| 11 | Step 4: no reason asked; right after "Saved." "Due for destruction" lists "(title) (1 file)" | WALKED AND STILL SO | A-C1-log.txt "reason dialog shown: 0" (1); A-C1-08-saved-at-once-card.txt "Due for destruction" (1), "interview-kumasi (1 file)" (1) |
| 12 | Step 5: still "(title) (1 file)" | WALKED AND STILL SO | A-C1-09-reopened-card.txt (1) |
| 13 | Step 6: the box's sentence | WALKED AND STILL SO | A-C1-10b-dialog-dialog.txt, the whole sentence (1) |
| 14 | Step 6: "it shows no progress and closed in under a second in the rehearsal" | WALKED AND STILL SO | closed: A-C1-10-card-timeline.txt (dialog gone at +98 ms per report A); no progress: seen in the sixth card's walk of the same box, A-C2-10c-while-working.png looked at (button greyed, no progress); not caught in T3's own walk (report A L124 now says so) |
| 15 | Step 6: then "Nothing is due for destruction." and a new entry | WALKED AND STILL SO | A-C1-10f-after-destroy-card.txt (1) |
| 16 | Step 7: search finds it; "This source has no recording to play. Its transcript is shown below."; the transcript; only "This source has no recording to transcribe."; no player | WALKED AND STILL SO | A-C1-13-search-after.txt "1 source" (1); A-C1-15-transcript-after.txt (1, 1, "Transcribe again" 1); A-C1-log.txt "audio elements on transcript screen: 0" (1) |
| 17 | Step 8: "Your edits were not saved and are still here. …" | WALKED AND STILL SO | A-C1-17-save-edit-after.txt (1) |
| 18 | Step 8: "Discard edits" brings back the kept text; without it "Back to library" adds "You have edits that are not saved. …" | WALKED AND STILL SO | A-C1-18-leave-with-unsaved-edits.txt (1); A-C1-18b-discarded.txt "Welcome to the market in Kumasi." (1), the red line (0) |
| 19 | The known fault at step 7: "Files" still shows the recording with its size | CHANGED | A-C1-14-files.txt "2026-12-08 Unknown - interview-kumasi.m4a.enc audio · destroyed on Dec 8, 2026" (1), "65 KB" (0). TC 10 |
| 20 | Wrong would be | WALKED AND STILL SO | none seen: A-C1-08-saved-at-once-card.txt, A-C1-09-reopened-card.txt, A-C1-log.txt, A-C1-13c-search-sunrise.txt |

### T4. The destruction certificate (13 items)

| # | Item | Verdict | Proof |
|---|---|---|---|
| 1 | Why: every destruction writes a certificate | WALKED AND STILL SO | A-C1-10f, A-C1-24f, A-C1v-10f, A-C2-10f, A-C2L-10f-after-destroy-card.txt |
| 2 | Step 1: the newest entry | WALKED AND STILL SO | A-C1-24f-after-destroy-card.txt "destruction-2026-12-08 2357.json.enc" (2) above "…2356…" (2) |
| 3 | "Destruction certificate destruction-(date) (time).json.enc" | WALKED AND STILL SO | A-C1-10f-after-destroy-card.txt (1) |
| 4 | "1 file destroyed on (date and time) by (a name)." | WALKED AND STILL SO | A-C1-10f: "1 file destroyed on 2026-12-08T23:56:55.446Z by root." (1) |
| 5 | "(the same time) — Backups holding them: no listed backup held these files." | WALKED AND STILL SO | A-C1-10f (1) |
| 6 | "This certificate matches the project's audit log." | WALKED AND STILL SO | A-C1-10f (1) |
| 7 | Its bracket: for a moment, under half a second, missing or "Checking…" first | WALKED AND STILL SO | A-C1-10-card-timeline.txt "Checking…" (1); A-C2L-10-card-timeline.txt (2) |
| 8 | The note "Each file was overwritten with zeros and then deleted. This is a best effort" | WALKED AND STILL SO | A-C1-10f (1) |
| 9 | "Saved as Projects/(project)/retention/destruction-….json.enc" | WALKED AND STILL SO | A-C1-10f "Saved as Projects/Destroy test/retention/destruction-2026-12-08 2356.json.enc" (1) |
| 10 | "Copy the reading" | WALKED AND STILL SO | A-C1-10f (1) |
| 11 | The number of files, not their names | WALKED AND STILL SO | A-C1-10f "interview-kumasi" (0) |
| 12 | The name after "by" was the computer's user | WALKED AND STILL SO | "by root." (harness's user); a Mac not rehearsed, as the card says |
| 13 | Wrong would be | WALKED AND STILL SO | A-C1-10f "0 files" (0), "This certificate is not confirmed" (0); "Checking…" did not stay (A-C1-10-card-timeline.txt) |

### T5. Save a page with a video post into an encrypted project (15 items)

| # | Item | Verdict | Proof |
|---|---|---|---|
| 1 | Why: the page is sealed while it is stored | WALKED AND STILL SO | B-C5-04v-3s-held-tmp.txt "AOENC1" (2), "page.html" (1), "screenshot.png" (1) |
| 2 | Step 1 | WALKED AND STILL SO | B-C5-01-recovery.txt (1) |
| 3 | Step 1's bracket: "Encrypt this project" ticked and grey | WALKED AND STILL SO | B-C5-01-dialog.txt "Encryption is required." (1) |
| 4 | Step 2 | WALKED AND STILL SO | B-C5-02a-before-code.txt "Show a pairing code" (2), B-C5-02b-code-shown.txt "Pairing code" (2), B-C5-02c-popup-before-pair.txt "Pair with the desktop app" (1) |
| 5 | Step 3 | WALKED AND STILL SO | B-C5-03a-browser-saved.txt "Capture methods" (1), "Saved." (1); B-C5-03a-browser-dialog.txt (1, 1); B-C5-03b-downloader-dialog.txt (1); B-C5-03d-basis-dialog.txt "Public task, GDPR Art. 6(1)(e)" (1); B-C5-03d-saved.txt (1) |
| 6 | Step 4: "Project" shows the project, the box ticked, "Capture this page" | WALKED AND STILL SO | B-C5-04v-popup-state.txt "Also download media with the downloader: ticked" (1), "Web test" (2) |
| 7 | Step 5 | WALKED AND STILL SO | listed and first bytes read instead of Finder and opening: B-C5-04v-3s-held-tmp.txt |
| 8 | Step 6 | WALKED AND STILL SO | B-C5-04v-done.txt |
| 9 | You should see, step 2 | WALKED AND STILL SO | B-C5-02d-popup-paired.txt "Paired with the desktop app (port " (1), "No project allows browser capture. Allow it in a project's rules in the desktop app." (1) |
| 10 | Step 4: "Capturing… keep this tab in front until it finishes." | WALKED AND STILL SO | B-C5-04v-capturing.txt (1) |
| 11 | Step 5: neither file opens; both began with AOENC1 | WALKED AND STILL SO | B-C5-04v-3s-held-tmp.txt "AOENC1" (2) (opening not tried) |
| 12 | Step 6: video "Captured: added to the downloaded source." (picture "Captured: saved to your library."), .tmp empty, the post in the list | WALKED AND STILL SO | B-C5-04v-done.txt (1), B-C5-04p-done.txt (1), B-C5-04v-right-after-done-tmp.txt "(empty)" (1), B-C5-06c-library.txt "Market day in Kumasi" (1) |
| 13 | The known small fault: without the legal basis the extension says only "This project's rules do not allow that." | CHANGED | B-C5-03c-no-basis-done.txt and B-C5f-03-extension-done.txt "This project's rules do not allow that. (Record a legal basis for identifiable data before storing it)" (1 each). TC 12 |
| 14 | In the rehearsal the video lay unsealed in "worker-…" ("out") while it worked, gone when done | WALKED AND STILL SO | B-C5-04v-seen-in-tmp.txt "out/aoTest00001.mp4" (1); B-C5-04v-right-after-done-tmp.txt "(empty)" (1) |
| 15 | Wrong would be | WALKED AND STILL SO | B-C5-04v-3s-held-tmp.txt "AOENC1" (2) |

### T6. Destroy raw data while a transcription runs (18 items)

| # | Item | Verdict | Proof |
|---|---|---|---|
| 1 | Why: the destruction stops the running transcription and overwrites that job's working copy | WALKED AND STILL SO | A-C2-10-tmp-events.txt "worker-" (13 lines: the renamed folder, then gone); A-C2-14-source-after-panel.txt; A-C2-16-after-release-panel.txt "Open the transcript" (0) |
| 2 | Step 1 | WALKED AND STILL SO | A-C2-03-dropped.txt, whole line (1) |
| 3 | Step 2 | WALKED AND STILL SO | A-C2-04-saved-at-once-card.txt |
| 4 | Step 3 | WALKED AND STILL SO | A-C2-06-selected.txt "tiny (quickest, least accurate)" (1), A-C2-07-transcribing.txt |
| 5 | Step 4 | WALKED AND STILL SO | A-C2-09-governance-card.txt, A-C2-10b-dialog-dialog.txt |
| 6 | Step 5 | WALKED AND STILL SO | listed instead of Finder: A-C2-10d-right-after-tmp.txt |
| 7 | Step 6 (one minute later) | WALKED AND STILL SO | A-C2-13-library-after.txt, A-C2-14-source-after-panel.txt, A-C2-15-source-a-minute-later-panel.txt |
| 8 | You should see, step 2: "(title) (1 file)" right after "Saved." | WALKED AND STILL SO | A-C2-04-saved-at-once-card.txt "interview-kumasi (1 file)" (1) |
| 9 | Step 3: "Transcribing with the … model …" and "Stop transcribing" | WALKED AND STILL SO | A-C2-07-transcribing.txt (1, 1) |
| 10 | Step 4: "Transcribing recordings 5/100" (or another number) may show (shown at once, not a moment later) | CHANGED | A-C2-08-library-running.txt "Transcribing recordings 0/100" (1) at once; A-C2L-08-library-running.txt "Transcribing recordings 5/100" (1) two seconds later. TC 13 |
| 11 | Step 4: "(title) (1 file)" | WALKED AND STILL SO | A-C2-09-governance-card.txt (1) |
| 12 | Step 4: no progress; closed in under half a second | WALKED AND STILL SO | A-C2-10c-while-working.png looked at; timelines +312 ms and +166 ms (A-C2-10-card-timeline.txt, A-C2L-10-card-timeline.txt, per report A) |
| 13 | Step 4: then "Nothing is due for destruction." and a new certificate | WALKED AND STILL SO | A-C2-10f-after-destroy-card.txt (1), "destruction-2026-12-09 0000.json.enc" (2) (end state; the certificate comes a few ms first) |
| 14 | Nothing says a transcription was stopped | WALKED AND STILL SO | "stop" (0) in A-C2-10f-after-destroy-card.txt and A-C2-13-library-after.txt |
| 15 | Step 5: .tmp is empty | WALKED AND STILL SO | A-C2-10d-right-after-tmp.txt "(empty)" (1), A-C2-15-a-minute-later-tmp.txt (1) |
| 16 | Step 6: the line gone; neither link; no transcript later | WALKED AND STILL SO | "Transcribing recordings" (0) in A-C2-13 and A-C2L-13-library-after.txt; both links (0) in A-C2-14-source-after-panel.txt and A-C2-15-source-a-minute-later-panel.txt; A-C2-16-after-release-panel.txt (0) |
| 17 | Its bracket "(Its “Files” list still shows the recording: the known fault named in the third card.)" | CHANGED | A-C2-14-files.txt "2026-12-09 Unknown - interview-kumasi.m4a.enc audio · destroyed on Dec 9, 2026" (1); A-C2-15-files.txt the same a minute later (1). TC 15 |
| 18 | Wrong would be | WALKED AND STILL SO | A-C2-16-after-release-panel.txt, A-C2-15-a-minute-later-tmp.txt, A-C2-16-end-tmp.txt "(empty)" (1 each) |

## 2. The gaps

1. T1 step 4's bracket with "large-v3" installed (item 11). The bracket was walked on build 28 for two cases only: "medium" and "tiny" installed (list on "medium", B-r2-P6i-after-answer-state-run1.txt), "small" and "tiny" installed (list on "small (fast)", B-r2-P6ii-after-answer-state-run1.txt); plus "tiny" alone. No walk had "large-v3" installed, so neither "starts on “medium” if you have installed it" with large-v3 also there, nor "otherwise on the most accurate model" where that is large-v3, is rehearsed. Wording choices: TC 3.

Not an item of OWNER, but a gap in the new words of TC 10 and TC 15: only a browser in UTC was walked (A-C1-log.txt "browser zone: UTC; Dec 8, 2026" (1), A-C2-log.txt "zone and day: UTC; Dec 9, 2026" (1)). A destruction at 23:56 UTC showed "Dec 8, 2026", one at 00:00 UTC showed "Dec 9, 2026". Which day a Mac in another time zone shows was not rehearsed (report A L126, L150, now marked so).

## 3. NOT SETTLED

The latest checks' PROBLEM lines, each read again against the report as it is now (after the coordinator's corrections in words):

1. check-A-2 L11, L46 (problem 1): report A L9 "the panel has no heading of its own". Now L9 says only "there is no heading “Source details”" (count 0 in the panel files per check-A-2 L11) and "nothing more is said about the panel's heading". The disputed claim is gone: settled; used in no card, not needed.
2. check-A-2 L15, L28, L47 (problem 2): report A L19 run 3 "made no viewing copy, the video had no location". Now L19 says "C1v passed; what that walk showed … is not settled" (A-run-3.log "C1v viewing copy" (1)). Settled; used in no card, not needed (T3 and T4 use run 4's C1v only, and only in optional remarks).
3. check-A-2 L20, L36, L48 (problem 3): report A L124 "every “You should see” sentence seen word for word", contradicted by its own exception. Now L124 says "except “shows no progress” at step 6, see there". Settled. The point is needed by T3 item 14; it is WALKED through the sixth card's walk of the same box (A-C2-10c-while-working.png, looked at by me), not through T3's own walk.
4. check-A-2 L29, L38, L49 (problem 4): report A L126 and L150 "the date is in the computer's time zone" as fact. Now L126 says "Which day a Mac in another time zone shows was not rehearsed" and L150 "from reading, used in no card". Settled as to honesty; the point is a gap of the new words (section 2, second paragraph), not an OWNER item.
5. check-B-2 L21, L768 (N1): report B L29, `.tmp` around the run-5 locks. Now L29 says "`in/` (1 entry, not named in the watch)", "in walks 2 to 5 an empty file (0 bytes) stood …, and in walk 1 `.tmp` was empty at the very next look with no such file seen". Matches: "(file, 0 bytes" 0 in B-r2-P8-scan-1-tmp-watch-run5.txt, 11, 10, 11, 10 in walks 2 to 5. Settled; not needed by any card (T2 step 6 rests on B-C3-06a/06b).
6. check-B-2 L22, L718, L769 (N2 and its card line): report B L182, L234 "the bracket … is rehearsed / holds on build 28". Now both say two cases were walked and "no walk had “large-v3” installed … not rehearsed". Settled as to honesty; the point is the GAP of T1 item 11.
7. check-B-2 L23, L770 (N3): report B L161 "identifiable UNTICKED … was unticked". Now says it "is not written in a file of run 4 and follows only from “Scan” going ahead" (B-r2-log-run4.txt "identifiable box was ticked on opening" (1); B-r2-P3-01-scanning-run4.txt "Scanning… nothing is changed yet." (1)). Settled; not needed by any card (C6, hint 9).

So no claim remains NOT SETTLED. Also never used: run 6's "Items 1" / "Unreadable 1" (withdrawn, check-B-2 point 2) and anything from run 3 of group B.

## 4. TEXT CHANGES FOR BUILD 28

OLD counts are from `critic-out.txt` (lines holding it / occurrences in the whole of OWNER). OWNER's Part 2 runs from line 72 to line 168.

**TC 1.** T1 (`b24-1`), step 2's bracket. NEEDS A RULING (the OLD is not unique in the file).
- OLD: `“The project's rules do not allow this. This project's rules do not allow that. (Record a legal basis for identifiable data before storing it)”` (count 2: line 81 in T1, and line 25, the same paragraph quoted in the file's opening, outside Part 2; no stretch inside step 2's sentences occurs only once, because line 25 repeats the whole step).
- NEW: `“This project's rules do not allow that. (Record a legal basis for identifiable data before storing it)”` (B-C4-02b-import-scan-without-step2.txt, 1; the old first sentence 0).
- Choices: (a) change both places; (b) change T1 only and rewrite the opening paragraph by hand (its "Until that is mended …" also speaks of D41).

**TC 2.** T1, step 2's bracket, its last sentence (a fault note). NEEDS A RULING (removes a fault note; same double occurrence).
- OLD: `That is a fault I found in the rehearsal: decision 41.` (count 2: lines 25 and 81).
- Choices: (a) delete the sentence (the doubled sentence is mended: B-C4-02b, "The project's rules do not allow this." 0); (b) keep it, since the drop is still refused without step 2 (B-C4-02a-drop-without-step2.txt "Not added: Record a legal basis for identifiable data before storing it", 1), which is what decision 41 is about.

**TC 3.** T1, step 4's bracket. NEEDS A RULING (walked for two cases only; "large-v3" installed not rehearsed).
- OLD: `(the list starts on “medium” if you have installed it, otherwise on the most accurate model you have installed; a model that is not installed has “(not installed)” after its name)` (count 1).
- Evidence: with "medium" and "tiny" installed, "selected: medium" (B-r2-P6i-after-answer-state-run1.txt, 1); with "small" and "tiny", "selected: small (fast)" (B-r2-P6ii-after-answer-state-run1.txt, 1); "(not installed)" marks in both (1 each); "large-v3 (most accurate, slowest) (not installed)" in both (1 each).
- Choices: (a) keep the OLD words as they are (true in every case walked); (b) keep them and add after the bracket: "(Not rehearsed with “large-v3” installed.)"; (c) narrow to what was walked: "(if you have installed “medium”, the list starts on it; with “small” and “tiny” installed it started on “small (fast)”; a model that is not installed has “(not installed)” after its name)".

**TC 4.** T1, step 4, the first-moment sentence. No ruling needed (several walks, one wording).
- OLD: `If you have not installed “medium”, the list may show “medium” for a moment after the screen opens, with no “(not installed)” after any name, before it moves to your model: wait until it shows a model you have installed.` (count 1).
- NEW: `Right after the screen opens the list may show “medium” for a moment, with no “(not installed)” after any name, and “Re-transcribe” is grey: wait until the list shows a model you have installed and “Re-transcribe” can be pressed.`
- Checks: "selected: medium" (1) and "Re-transcribe DISABLED" (1) and "(not installed)" (0) in B-C4x-b1-during-hold-state.txt; "Re-transcribe DISABLED" (1) in B-r2-P6i-timeline-run1.txt and B-r2-P6ii-timeline-run1.txt (with medium installed and without); grey seen in B-C4x-b1-during-hold.png (looked at); "Re-transcribe enabled" (1) in B-C4-04b-transcript-open-state.txt once the list showed tiny.

**TC 5.** T1, "You should see", step 4. NEEDS A RULING (goes with TC 6).
- OLD: `and (unless you pressed too early, see the fault below) no line saying` (count 1).
- NEW: `and no line saying`
- Evidence: B-C4x-b1-during-hold-state.txt "Re-transcribe DISABLED" (1); B-log.txt "POST transcribe after the click during the hold: 0" (1); B-C4-04b-transcript-open.txt "is not installed on this computer" (0).

**TC 6.** T1, the fault note of step 4. NEEDS A RULING (removes a fault note; the rehearsed case needed the answer held back on purpose).
- OLD: `A small fault seen in the rehearsal (listed, not yet mended): if “Re-transcribe” is pressed in that first moment, while the list still shows a “medium” you have not installed, nothing is transcribed and a red line says “The speech model “medium” is not installed on this computer, so nothing was transcribed with it. Install it from the Optional tools screen.”; the line stays when the list moves to your model. Press “Re-transcribe” again then: the transcription starts and the red line goes.` (count 1).
- Choices: (a) delete the paragraph; (b) replace with: `If the app has not learnt within 20 seconds which models are installed, “Re-transcribe” comes on with the list on “medium”; pressed then, it transcribes nothing and says in red “The speech model “medium” is not installed on this computer, so nothing was transcribed with it. Install it from the Optional tools screen.”; the red line goes by itself once the app has learnt which models are installed (the list then shows your model); choosing your model by hand before that does not remove it.`
- Checks for (b): B-C4x-c2-button-on-state.txt "selected: medium" (1), "Re-transcribe enabled" (1); the red line (1) in B-C4x-c3-after-press.txt, (0) in B-C4x-c4-after-answer.txt with "selected: tiny (quickest, least accurate)" (1) in its -state, (1) in B-C4x-d3-tiny-picked.txt with -state "selected: tiny (quickest, least accurate)" (1), (0) in B-C4x-d4-after-answer.txt. The 20 seconds were made by holding the app's answer; a Mac that slow is not rehearsed.

**TC 7.** T1, "You should see", step 5, before the lock. No ruling needed (both groups agree).
- OLD: `before you lock, “Transcribing recordings 5/100” (or another number) with a bar may already show at the top of the Library screen.` (count 1).
- NEW: `before you lock, “Transcribing recordings 0/100” (or another number) with a bar shows at the top of the Library screen.`
- Checks: B-C4-05a-library-at-once.txt "Transcribing recordings 0/100" (1); B-C4-05c-library-later.txt "Transcribing recordings 5/100" (1); A-C2-08-library-running.txt "Transcribing recordings 0/100" (1); A-C2L-08-library-running.txt "Transcribing recordings 5/100" (1).

**TC 8.** T1, "You should see", step 5, after the lock. NEEDS A RULING (rests on one walk; the old words are still true).
- OLD: `For a moment the line “Transcribing recordings …” may still show at the top; within 3 seconds it is gone, and then nothing on the screen speaks of the transcription.` (count 1).
- Choices: (a) NEW `The line “Transcribing recordings …” goes at the same moment, and then nothing on the screen speaks of the transcription.`; (b) keep the OLD words (still true: gone well within 3 seconds).
- Checks: B-C4-05e-after-lock-samples.txt "+4ms line SHOWN" (1), "+59ms line gone" (1), "+59ms locked box shown" (1), "line SHOWN" (1, the first sample only); B-C4-05f-locked-5s.txt "Transcribing" (0).

**TC 9.** T1, the "*Why:*" line, a new sentence after `Build 27: the “Speech model” list stays on the model of a transcription that has ended (rehearsed).` (count 1). NEEDS A RULING (an addition; more than one wording).
- Choices: (a) add nothing; (b) add `Build 28: the line “Transcribing recordings” shows whenever the Library screen is open during a transcription and goes with the lock; “Re-transcribe” stays grey until the app knows which models are installed (rehearsed).` (B-C4-05a-library-at-once.txt, B-C4-05c-library-later.txt, B-C4-05e-after-lock-samples.txt, B-C4x-b1-during-hold-state.txt, counts as in TC 4, TC 7, TC 8).

**TC 10.** T3 (`b24-3`), the known fault at step 7. NEEDS A RULING (removes a fault note; the date in another time zone is not rehearsed).
- OLD: `A known fault you will see at step 7: the source's “Files” list still shows the destroyed recording with its size, as if it were there.` (count 1).
- NEW: `Step 7 also: in the source's “Files” list the recording's line ends with “audio · destroyed on ” and then the day of the destruction, written like “Dec 8, 2026”, with no size; the transcript's lines still give their size and “encrypted”.`
- The fixed part as the evidence shows it: the kind word "audio", then " · destroyed on ", then the date. The evidence line in full: "2026-12-08 Unknown - interview-kumasi.m4a.enc audio · destroyed on Dec 8, 2026" (A-C1-14-files.txt, 1); "audio · destroyed on " (1), " · destroyed on " (1), "65 KB" (0), "transcript · " (2), "encrypted" (2: the two transcript lines), "transcript · 257 bytes · encrypted" (1). The date is written as a description, not as a fixed date, because the card must work on any day and for any recording; the walk showed "Dec 8, 2026" for a destruction at 23:56 UTC (browser in UTC).
- Choices on the date: (a) "the day of the destruction, written like “Dec 8, 2026”" as above; (b) "a date written like “Dec 8, 2026”" (makes no claim about which day in another time zone, which was not rehearsed); (c) either, plus "(in the rehearsal, a destruction just after midnight UTC showed the new day)" (A-C2-14-files.txt "…destroyed on Dec 9, 2026", 1).

**TC 11.** T3, "Wrong would be", an addition. NEEDS A RULING (an addition).
- OLD: `the recording still plays; the search no longer finds the transcript.` (count 1).
- Choices: (a) no change; (b) NEW `the recording still plays; the search no longer finds the transcript; the recording's line under “Files” still giving a size.` (A-C1-14-files.txt "65 KB" 0).

**TC 12.** T5 (`b24-5`), the known small fault. NEEDS A RULING (removes a fault note).
- OLD: `If you leave out the legal basis in step 3, the extension says only “This project's rules do not allow that.” (a known small fault: it does not name what is missing).` (count 1).
- NEW: `If you leave out the legal basis in step 3, the extension says “This project's rules do not allow that. (Record a legal basis for identifiable data before storing it)”.` (B-C5-03c-no-basis-done.txt 1; B-C5f-03-extension-done.txt 1; seen in two projects).
- Choices: (a) the NEW only; (b) the NEW plus `The Capture screen does not send a link without it and says “Enter the legal basis for this capture. This project's rules need one for social-media data that can identify people, and they give no default.”` (B-C5f-04c-6s.txt 1; B-r2-P9-requests-run2.txt "POST requests: 0" 1).

**TC 13.** T6 (`b25-1`), "You should see", step 4. No ruling needed (two walks, two groups agree on the line showing).
- OLD: `at the top of the Library screen “Transcribing recordings 5/100” (or another number) with a bar may show (in the rehearsal it showed when “Back to library” was pressed at once after “Re-transcribe”, and not when it was pressed a moment later)` (count 1).
- NEW: `at the top of the Library screen “Transcribing recordings 0/100” (or another number) with a bar shows (in the rehearsal it showed both when “Back to library” was pressed at once after “Re-transcribe” and when it was pressed two seconds later)`
- Checks: A-C2-08-library-running.txt "Transcribing recordings 0/100" (1); A-C2L-08-library-running.txt "Transcribing recordings 5/100" (1); "Back to library" and "Re-transcribe" are the cards' existing labels (B-C4-04b-transcript-open.txt "Re-transcribe" 1).

**TC 14.** T6, "Wrong would be", an addition. NEEDS A RULING (an addition).
- OLD: `Wrong would be: a transcript appears afterwards;` (count 1).
- Choices: (a) no change; (b) NEW `Wrong would be: no “Transcribing recordings” at step 4; a transcript appears afterwards;` (TC 13's evidence).

**TC 15.** T6, step 6's bracket. NEEDS A RULING (removes the reference to a fault; date as in TC 10).
- OLD: `(Its “Files” list still shows the recording: the known fault named in the third card.)` (count 1).
- NEW: `Its “Files” list shows the recording's line ending with “audio · destroyed on ” and then the day of the destruction, written like “Dec 8, 2026”, with no size.`
- The evidence line in full: "2026-12-09 Unknown - interview-kumasi.m4a.enc audio · destroyed on Dec 9, 2026" (A-C2-14-files.txt, 1; "audio · destroyed on " 1); the same a minute later (A-C2-15-files.txt "audio · destroyed on Dec 9, 2026", 1). Destroyed at 00:00 UTC on 9 December, browser in UTC. Date choices as in TC 10.

Not changed, though a report offered words: T1 step 7 ("5/100 (or another number)" covers the "0/100" seen); T2's Why ("a 40-page scan, read in about 7 seconds" describes an older rehearsal; here 100 pages took about 19 s); T4's optional remark on "2 files" with a viewing copy (see section 6).

## 5. THE TEN HINTS

1. "Files" line of a destroyed file: CONFIRMED for audio, video, a viewing copy and transcripts: A-C1-14-files.txt, A-C2-14-files.txt, A-C1v-14-files.txt "video · destroyed on Dec 8, 2026" (1), "proxy · destroyed on Dec 8, 2026" (1), A-C1w-13-files.txt "transcript · destroyed on Dec 8, 2026" (2). Other lines as before (A-C1-14-files.txt "transcript · 257 bytes · encrypted", 1). Not tested: "{kind} · destroyed" with no date recorded; a browser in another time zone.
2. "Re-transcribe" off until the first answer: CONFIRMED: B-C4x-b1-during-hold-state.txt (off, click sends nothing: B-log.txt, 1); on at about 20 s with "medium" (B-C4x-c2-button-on-state.txt); the red line goes when the answer arrives (B-C4x-c4-after-answer.txt 0, B-C4x-d4-after-answer.txt 0). Refined: a list moved BY HAND to an installed model before the answer keeps the line (B-C4x-d3-tiny-picked.txt 1). Not tested: an answer that fails.
3. "Transcribing recordings" on opening and after the lock: CONFIRMED: A-C2-08, A-C2L-08, B-C4-05a, B-C4-05c-library-later.txt; gone with the lock box (B-C4-05e-after-lock-samples.txt). The event stream reopening was not tested apart (after the unlock the line came at 369 ms, B-C4-07a-unlocked.txt, but which cause brought it is not shown).
4. Import "Scan" refusal said once: CONFIRMED on "Scan": B-C4-02b-import-scan-without-step2.txt. Not tested: the other Import screens (run 3 of group B's second pass met it on "Scan" too, but run 3 is a failed try, not evidence).
5. Extension popup with the reason in brackets: CONFIRMED: B-C5-03c-no-basis-done.txt, B-C5f-03-extension-done.txt. "Capture from the web" sends nothing and asks for the basis itself (B-C5f-04c-6s.txt, B-r2-P9-requests-run2.txt).
6. Encrypted transcription writes no plain transcript files: CONFIRMED as far as `.tmp` shows: B-C4-06x-run-seen-in-tmp.txt "out/segments.json" (0), "segments.json" (2, sealed, under `worker-…/transcript/`, "AOENC1" 4 lines); plain project for comparison B-C4x-plain-run-seen-in-tmp.txt "segments.json" (2). Screen unchanged: B-C4-08c-done.txt and B-C4x-plain-done.txt (Version line as in build 27). Search not tried.
7. After "with derived files" the WAL is emptied: CONFIRMED: A-C1w-11-wal.txt ("0 bytes" 4 lines; 0 bytes right after and 10 s later), the box offers no "derived" choice (A-C1w-09-dialog-dialog.txt "derived" 0, sentence 1); A-C1w-12c-search-sunrise.txt "0 sources" (1). Not tested: the background retry when another program holds the file.
8. Failed overwrite of a set-aside folder retried: NOT TESTED (not reachable here, as the hint says).
9. Bulk import at a lock: CONFIRMED in part: B-r2-P3-03-tmp-every-20ms-run4.txt ("(file, 0 bytes" 4, then empty). Not tested: a merge refused at the recheck.
10. Small engine mends: NOT TESTED directly (no screen shows them).

Hints 6 to 10, "no screen should change": held wherever walked: T1's transcript and Version line (B-C4-08c-done.txt), T2 word for word (section 1), T3 and T4 except hint 1's line, T5 except hint 5, C6's report and lists (B-C6-a-report.txt "Skipped as duplicates" 1, B-C6-d5-reopened.txt "Files test is locked" 1). One screen met only in hint 9's walk, the doubled lock line on the Import screen (B-r2-P3-02-1s-after-lock-run4.txt, 1), cannot be compared with build 27 from this rehearsal's evidence.

## 6. FAULTS MET

- The tall empty band between the header and the content on the Library screen (170 px during a run, 449 px locked and after a restart locked) and under the audio player on the Transcript screen (B-C4-05a-library-at-once.png, B-C4-05f-locked-5s.png, B-C4-09-restart-locked.png, B-C4-05b-transcript-during-run.png; also A-C2-08-library-running.png). A person following T1, T2 or T6 meets it.
- The box says "1 raw original will be overwritten and deleted" while the certificate says "2 files destroyed" for a video with a viewing copy (A-C1v-10b-dialog-dialog.txt, A-C1v-10f-after-destroy-card.txt "2 files destroyed on" 1). Not met by a card (the cards use a recording).
- A destruction just after midnight UTC dates the file with the new UTC day; another zone not rehearsed (A-C2L-14-source-after.png). Met by T3 or T6 only near midnight.
- After a destruction that stopped a transcription, the source has no link to the Transcript screen (A-C2-14-source-after.png). Met in T6; the card already says so.
- The certificate's heading names the certificate file, not what was destroyed (A-C1-10f-after-destroy.png). Met in T4; the card already says so.
- On a transcript whose recording was destroyed, an edit can be neither saved nor left; only "Discard edits" gets out (A-C1-18-leave-with-unsaved-edits.png). Met in T3 step 8; the card already says so.
- A dropped recording, video or PDF lands "Stored; it needs review: …" (A-C1-14-source-after.png, B-C4-03-dropped.png, B-C6-d1-dropped.png). Met in T1, T3, T6; the cards already say so.
- "Search sources" with a word of the title still finds a source whose transcript was destroyed "with derived files" (A-C1w-12-search-after.txt "1 source" 1 against A-C1w-12c-search-sunrise.txt "0 sources" 1). Not met by a card (service only).
- The Import screen says the lock twice: "The project is locked: unlock it, then try again. This project is locked. Its passphrase is needed." (B-C6-c2-1s-after-lock.png; B-r2-P3-02-1s-after-lock-run4.txt 1). Not met by a card (the lock was made through the service while the Import screen scanned).
- On a slow computer "Re-transcribe" may stay grey for up to 20 seconds with the list on "medium" and nothing saying why (B-C4x-c1-at-3s.png; made by holding the answer). A person following T1 meets it only on a slow Mac; the new step 4 (TC 4) tells them to wait.
- The video captured with the extension carries "Conflict" on its title (B-C5-06e-source-1.png; made-up page against the stand-in's data). A person following T5 may meet it with real data or may not; not rehearsed.
- Seen by the second check B, not in the reports' FAULTS MET: in an encrypted project the plain `txn-….json` in `.tmp` holds the project's name and, in 7 of 13, the source's title and stored file name (B-r2-P4-P8-scan-3-txn-1-run5.txt and others); a person following T2 could see it only by looking into .tmp at the right moment. And the Capture screen shows "The speech model “medium” is not installed on this computer. Install it from the Optional tools screen." when no model is installed (B-r2-P9-03-6s-after-capture-links-run2.txt, 1; pale, not red, per the second check); not met by T5's steps as written.
- The first lock of T2's walk took 827 ms while another group's tests ran (B-log.txt); ten later walks 25 to 36 ms (B-r2-P8-table-run5.txt). Not a fault a person would meet.

## 7. Verdict

**Gaps.** 111 items: WALKED AND STILL SO 99, CHANGED 11, GAP 1 (T1 step 4's bracket with "large-v3" installed). Text changes: 15, of which 12 NEED A RULING (TC 1, 2, 3, 5, 6, 8, 9, 10, 11, 12, 14, 15); TC 4, 7 and 13 need none. No claim of the latest checks remains NOT SETTLED. Every OLD occurs once in OWNER except TC 1 and TC 2, whose words stand twice (T1 step 2 and the file's opening paragraph).
