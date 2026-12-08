# Rehearsal of build 26: the last check (what is missing)

Only files were read. Nothing was run apart from grep, cat and a small Python script that counts each OLD of the merged report's text changes in the owner's file. The evidence folder is `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/rehearsal-b26/`; every file named below is in it. On-screen words were checked with `grep -F -c` against the named `.txt` file. W means WALKED, C means CHANGED-AND-COVERED (the change named replaces the sentence), G means GAP.

Counted: every numbered step, every "You should see" sentence, every "Wrong would be" list, every "Normal" or "known fault" note, every bracketed note that says what the app shows or does, and the one claim about the app in each card's "Why" line. Not counted: the "Answer with one of" lines, the lists of what was not rehearsed (they claim nothing about the app), the references to decisions 40 and 41, and the history in the "Why" lines (for example "a 40-page scan, which was read in about 7 seconds").

## 1. The full table

| # | Card | Step or sentence | Verdict | Proof |
|---|------|------------------|---------|-------|
| 1 | T1 | Why: a lock stops the transcription and removes the job's working copy at once; it starts again by itself after the unlock | W | B-B6-06a-right-after-lock-tmp.txt (no recording), B-B6-07a-unlocked.txt ("Transcribing recordings 5/100") |
| 2 | T1 | Step 1 (new project, four boxes, identifiable ticked, encrypt ticked and grey, recovery code, Done) | W | B-B6-01-dialog.txt (all labels, "Encryption is required."), B-r2-B6-01b-recovery.txt ("I have saved the recovery code", "Done") |
| 3 | T1 | Step 2, the actions | W | B-B6-01-created.txt ("Governance and records"), B-B6-02-dialog.txt ("Record a reason", "Approved by", "Record reason"), B-B6-02-saved.txt ("Consent and provenance", "Every identifiable source records its legal basis", "Save changes", "Saved.", "Back to library") |
| 4 | T1 | Step 2, the note "(Without this step every file is refused with …)" | C | C1 |
| 5 | T1 | Step 3 (the drop and the "Stored; it needs review" line) | W | B-B6-03-dropped.txt (both phrases: 1 each); the length of the recording is declared not rehearsed in the card |
| 6 | T1 | Step 4, the "Speech model" sentence | C | C2; the rest of the step: B-B6-04a-source.txt ("Play the recording and transcribe it"), B-B6-04b-transcript-open.txt ("Re-transcribe") |
| 7 | T1 | Step 5 ("Back to library", "Lock project") | W | B-B6-04c-running.txt, B-B6-05a-library-running.txt |
| 8 | T1 | Step 6 (look into .tmp) | W | B-B6-06a-right-after-lock-tmp.txt (listed by the script; Finder is declared not rehearsed) |
| 9 | T1 | Step 7 ("Passphrase or recovery code", "Unlock", the top of the screen) | W | B-B6-05b-locked.txt, B-B6-07a-unlocked.txt |
| 10 | T1 | Step 8 | W | B-B6-08a-source.txt, B-B6-08b-transcript-rerun.txt, B-B6-08c-done.txt |
| 11 | T1 | You should see, step 4 | C | C3 |
| 12 | T1 | You should see, step 5 | C | C4 |
| 13 | T1 | You should see, step 6 | C | C5 |
| 14 | T1 | You should see, step 7 (within a second or two "Transcribing recordings 5/100" with a bar) | W | B-B6-07a-unlocked.txt ("Transcribing recordings 5/100": 1); B-log.txt line 70 (802 ms); A-B6-log.txt line 24 (441 ms) |
| 15 | T1 | You should see, step 8, the first half | C | C6 |
| 16 | T1 | You should see, step 8, "The new transcript is ready … It is shown below." with the transcript | W | B-B6-08c-done.txt (both parts: 1 each) |
| 17 | T1 | Normal, not a fault: a folder "worker-…" with the recording while it runs | W | B-B6-04c-tmp.txt, B-B6-07b-running-again-tmp.txt ("interview-kumasi.m4a": 1 each) |
| 18 | T1 | Wrong would be | C | C7 |
| 19 | T2 | Why: a lock stops the text recognition and removes its working copy | W | B-B7-05-locked.txt, B-B7-06a-right-after-lock-tmp.txt ("scanned book": 0) |
| 20 | T2 | Step 1 | W | B-B7-01-dialog.txt ("Encryption is optional for these rules."), B-r2-B7-01b-recovery.txt |
| 21 | T2 | Step 1, the note "(Such a project takes files with no change on the Governance screen.)" | W | B-B7-03c-report.txt ("Files copied into the library": 1); B-log.txt has no Governance step for B7 |
| 22 | T2 | Step 2 (a long scan alone in a folder) | W | B-B7-03c-tmp.txt ("A scanned book.pdf"); a made-up 100-page scan |
| 23 | T2 | Step 3 (Import, Folder, Folder path, Scan, Next, Next, Options, After import, OCR scanned PDFs ticked, Start import) | W | B-r2-B7-03a-source-step.txt, B-B7-03a-scan.txt ("Next"), B-B7-03b-options.txt |
| 24 | T2 | Step 4 ("Back to library", the title) | W | B-B7-03c-report.txt ("Back to library"), B-B7-04-library.txt, B-B7-04-source.txt |
| 25 | T2 | Step 5 ("Lock project" while the line shows) | W | B-B7-04-library.txt ("Lock project" and the "has not run yet" line), B-B7-05-locked.txt |
| 26 | T2 | Step 6 (look into .tmp) | W | B-B7-06a-right-after-lock-tmp.txt (Finder declared not rehearsed) |
| 27 | T2 | Step 7, "Type the passphrase and press “Unlock”." | W | B-B7-05-locked.txt ("Unlock"), B-B7-07a-1s-after-unlock-tmp.txt |
| 28 | T2 | Step 7, the clicking sentence | C | C8 |
| 29 | T2 | You should see, step 3 (Report and undo, Waiting for review 1, Files copied 1, the reading starts by itself) | W | B-B7-03c-report.txt, B-B7-03c-tmp.txt |
| 30 | T2 | You should see, step 4, the line, and "This line is the only sign that the reading is still going on." | W | B-B7-04-source.txt and B-B7-04-library.txt (the only line about recognition or reading) |
| 31 | T2 | You should see, step 5 ("(project) is locked" at once) | W | B-B7-05-locked.txt ("Scan test is locked"); B-log.txt line 143 (90 ms) |
| 32 | T2 | You should see, step 6, ".tmp holds no file of your PDF" | W | B-B7-06a-right-after-lock-tmp.txt |
| 33 | T2 | You should see, step 6, the parenthesis | C | C9 |
| 34 | T2 | You should see, step 7, "the reading starts again by itself" | W | B-B7-07a-1s-after-unlock-tmp.txt |
| 35 | T2 | You should see, step 7, the rest | C | C10 |
| 36 | T2 | Wrong would be, "your PDF in .tmp while the project is locked" | W | B-B7-06a-right-after-lock-tmp.txt |
| 37 | T2 | Wrong would be, "the line staying for ever" | C | C11 |
| 38 | T3 | Why: the recording goes, the transcript stays, the search finds it | W | A-B1-13-search-after.txt, A-B1-15-transcript-after.txt |
| 39 | T3 | Step 1 (steps 1 and 2 of the first card) | W | A-B1-01a-newproject-dialog.txt, A-r2-B1-01b-recovery-dialog.txt, A-B1-02a-reason-dialog.txt, A-B1-02b-saved.txt |
| 40 | T3 | Step 2 (drop, title, transcribe, "The new transcript is ready …") | W | A-B1-03-dropped.txt, A-B1-04-source.txt, A-B1-05-transcript-before.txt, A-B1-06-transcribed.txt |
| 41 | T3 | Step 3 ("Search sources") | W | A-B1-07-search-before.txt |
| 42 | T3 | Step 4 (Retention and destruction, Destroy raw data after, Save changes, Saved.) | W | A-B1-08a-governance-before-date.txt, A-B1-08b-saved-at-once.txt (date typed; the date picker is declared not rehearsed) |
| 43 | T3 | Step 5 | W | A-B1-09-reopened.txt |
| 44 | T3 | Step 6 (Destroy raw data, Type destroy to confirm, Destroy permanently) | W | A-B1-09-reopened.txt, A-B1-10-dialog.txt |
| 45 | T3 | Step 7 (search again, title, "Open the transcript") | W | A-B1-13-search-after.txt, A-B1-14-source-after.txt, A-B1-15-transcript-after.txt |
| 46 | T3 | Step 8 (Edit, Done, Save edits as a new version) | W | A-B1-16-edited.txt, A-r2-B1-16a-editing.txt, A-B1-17-save-edit-after.txt |
| 47 | T3 | You should see, step 3 ("1 source") | W | A-B1-07-search-before.txt |
| 48 | T3 | You should see, step 4 | C | C12 |
| 49 | T3 | You should see, step 5 | C | C12 |
| 50 | T3 | You should see, step 6 (the dialog sentence, no progress, under a second, "Nothing is due for destruction.", new certificate entry) | W | A-B1-10-dialog.txt, A-B1-log.txt line 29 (270 ms), A-B1-12-after-destroy.txt ("Destruction certificates") |
| 51 | T3 | You should see, step 7 (search finds it, the two sentences, no player) | W | A-B1-13-search-after.txt, A-B1-15-transcript-after.txt, A-B1-log.txt line 36 (audio elements 0) |
| 52 | T3 | You should see, step 8 (the refusal sentence) | W | A-B1-17-save-edit-after.txt |
| 53 | T3 | Known fault: "Files" still lists the recording | W | A-B1-14-source-after.txt ("interview-kumasi.m4a.enc": 1) |
| 54 | T3 | Wrong would be, the first item | C | C13 |
| 55 | T3 | Wrong would be, "the recording still plays; the search no longer finds the transcript" | W | A-B1-15-transcript-after.txt, A-B1-13-search-after.txt |
| 56 | T4 | Why: every destruction writes a certificate | W | A-B1-12-card.txt, A-B4-12-card.txt |
| 57 | T4 | Step 1 | W | A-B1-12-after-destroy.txt |
| 58 | T4 | "In this order" | W | A-B1-12-card.txt, lines 17 to 29 in that order |
| 59 | T4 | "Destruction certificate destruction-(date) (time).json.enc" | W | A-B1-12-card.txt |
| 60 | T4 | "1 file destroyed on (time) by (a name)." | W | A-B1-12-card.txt |
| 61 | T4 | The backups line | W | A-B1-12-card.txt |
| 62 | T4 | "This certificate matches the project's audit log." | C | C14 |
| 63 | T4 | The best-effort note | W | A-B1-12-card.txt |
| 64 | T4 | "Saved as Projects/(project)/retention/destruction-….json.enc" | W | A-B1-12-card.txt |
| 65 | T4 | "Copy the reading" | W | A-B1-12-card.txt |
| 66 | T4 | The number of files, not their names | W | A-B1-12-card.txt ("interview": 0) |
| 67 | T4 | The name after "by" was the computer's user | W | A-B1-12-card.txt ("by root.") |
| 68 | T4 | Wrong would be | C | C15 |
| 69 | T5 | Why: a page saved into an encrypted project is sealed while it is stored | W | B-B8-05b-6s-tmp.txt (both files start "AOENC1") |
| 70 | T5 | Step 1 | W | B-B8-01-dialog.txt, B-r2-B8-01b-recovery.txt |
| 71 | T5 | Step 2 (Browser extension, Show a pairing code, port and code, Pair with the desktop app, Pair) | W | B-r2-B8-02a-before-code.txt, B-B8-02a-pairing-code.txt, B-B8-02b-popup-before-pair.txt |
| 72 | T5 | Step 3, the three changes | W | B-B8-03a-browser-dialog.txt, B-B8-03a-saved.txt, B-B8-03b-downloader-dialog.txt, B-B8-03b-saved.txt ("Capture methods", the field label), B-B8-03d-basis-dialog.txt, B-B8-03d-saved.txt |
| 73 | T5 | Step 4, "the page of ONE post that has a video" | G | see the gaps |
| 74 | T5 | Step 5 (the folder "capture-…" with page.html and screenshot.png) | W | B-B8-05b-6s-tmp.txt; opening the files is declared not rehearsed (Finder) |
| 75 | T5 | Step 6 | W | B-B8-06a-popup-done.txt |
| 76 | T5 | You should see, step 2 (paired; "No project allows browser capture …" until step 3) | W | B-B8-02c-popup-paired.txt (both: 1), B-B8-03c-popup-no-basis.txt (the line: 0 after the changes) |
| 77 | T5 | You should see, step 4 | W | B-B8-04b-capturing.txt |
| 78 | T5 | You should see, step 5 (the files do not open; both began with AOENC1) | W | B-B8-05b-6s-tmp.txt |
| 79 | T5 | You should see, step 6 (Captured, .tmp empty, the post in the list) | W | B-B8-06a-popup-done.txt, B-B8-06b-tmp.txt, B-B8-06c-library.txt |
| 80 | T5 | Without the legal basis only "This project's rules do not allow that." | W | B-B8-03c-popup-no-basis-after.txt |
| 81 | T5 | "Not rehearsed, from reading the code only: the video itself lies unsealed in a folder “worker-…” …" | G | see the gaps |
| 82 | T5 | Wrong would be | W | B-B8-05b-6s-tmp.txt |
| 83 | T6 | Why: a destruction stops the running transcription and overwrites its working copy | W | A-B4-12-tmp-events.txt, A-B4-log.txt line 30 ("held transcriptions after the destruction: 0") |
| 84 | T6 | Why, "(the box may then stay for a few seconds)" | G | see the gaps |
| 85 | T6 | Step 1 | G | see the gaps |
| 86 | T6 | Step 2 | W | A-B4-04a-saved-at-once.txt |
| 87 | T6 | Step 3 | W | A-B4-05-source.txt, A-B4-06-transcript-before.txt, A-B4-07-transcribing.txt |
| 88 | T6 | Step 4 | W | A-B4-08-library-running.txt, A-B4-09-governance.txt, A-B4-10-dialog.txt |
| 89 | T6 | Step 5 (look into .tmp) | W | A-B4-12-right-after-tmp.txt (Finder declared not rehearsed) |
| 90 | T6 | Step 6, "Look again a few minutes later." | G | see the gaps |
| 91 | T6 | You should see, step 3 | C | C16 |
| 92 | T6 | You should see, step 4, "under “Due for destruction”: “(title) (1 file)”" | C | C16 |
| 93 | T6 | You should see, step 4, no progress, under half a second, "Nothing is due for destruction.", a new certificate | W | A-B4-log.txt line 26 (269 ms), A-B4-12-card.txt |
| 94 | T6 | "Nothing on the screen says that a transcription was stopped." | W | A-B4-12-after-destroy.txt ("stop", any case: 0) |
| 95 | T6 | You should see, step 5 (.tmp is empty) | W | A-B4-12-right-after-tmp.txt |
| 96 | T6 | You should see, step 6, the first half | C | C17 |
| 97 | T6 | You should see, step 6, "the recording is gone and no transcript was saved, and none appears later" | W | A-B4-14-source-after.txt, A-B4-15-source-a-minute-later.txt, A-B4-16-after-release.txt (both links: 0) |
| 98 | T6 | The bracket: "Files" still shows the recording | W | A-B4-14-source-after.txt |
| 99 | T6 | Wrong would be | W | A-B4-15-a-minute-later-tmp.txt (empty), A-B4-12-after-destroy.txt ("error": 0) |

Counts: 99 items; 75 walked; 19 changed and covered; 5 gaps.

## 2. The gaps

1. T5, step 4: "In the browser open the page of ONE post that has a video". Build 26 used a made-up picture post (merged report, section 3: "a post WITH A VIDEO … (the made-up post is a picture post)"). The popup's words were walked (B-B8-04a-popup.txt, B-B8-04b-capturing.txt), but a capture with a video, where "Also download media with the downloader" has something to download, was not. The card's "Why" names only "a made-up Instagram post" and "a real video download", and the merged report calls T5 "unchanged" with no text change.
2. T5, "Not rehearsed, from reading the code only: the video itself lies unsealed in a folder “worker-…” while it downloads and is removed when the capture ends." Not walked on build 26 (no video was downloaded) and no text change. The card already says it rests on the code only.
3. T6, "Why": "(the box may then stay for a few seconds)". A guess about a real speech model; not walked on build 26 (merged report, section 3) and no text change. The card already marks it as not rehearsed.
4. T6, step 1: "Drop a recording of a few minutes". An 8-second tone was used. The words on the screen were walked (A-B4-03-dropped.txt), but the card does not say that the length was not rehearsed. The merged report's CARDS section for T6 adds "Not rehearsed with a recording of a few minutes (an 8-second tone was used)", yet no TEXT CHANGE carries it into the owner's file (this is check A-2, line 61, still open).
5. T6, step 6: "Look again a few minutes later." It was looked at one minute later (A-B4-15-source-a-minute-later.txt, A-B4-log.txt lines 26 and 33: 06:24:41 and 06:25:47) and after the stand-in was released. The merged report's CARDS section for T6 says "'a few minutes later' was one minute later", yet no TEXT CHANGE carries it into the owner's file.

## 3. The bad text changes

None. Each of C1 to C17 has an OLD that occurs exactly once in docs/review/test-build-25.md (grep -F -c: 1), inside Part 2. Every quoted on-screen phrase of each NEW was found in the evidence file the change names, and every phrase said to be absent is absent there (for example "is not installed on this computer." 0 in B-B6-04b-transcript-open.txt, "Transcribing recordings" 0 in B-B6-05c-locked-3s.txt and A-B4-13-library-after.txt, "has not run yet" 0 in B-r2-B7-07c-close-and-title.txt).

## 4. The unconfirmed hints

Hint 1 (the list under "Due for destruction" read again at once; a typed time zone stays) is confirmed: A-B1-08b-saved-at-once.txt, A-B4-04a-saved-at-once.txt, A-B2-03-saved.txt and A-B2-log.txt.

Hint 2 (the "Speech model" list) is confirmed: B-B3-03 to B-B3-16 (-selected.txt files).

Hint 3 (under the hood) is only partly confirmed. Confirmed: after a drop, an import and a link capture the working folders were gone (B-B5-a1-right-after-tmp.txt, B-B5-b3-3s-tmp.txt, B-B5-c1-right-after-tmp.txt), and after a transcript edit .tmp was empty (A-B1-07-tmp.txt). No scenario confirmed or refuted two of its parts: that a transcript edit now registers with a destruction (no edit was saved while a destruction ran; the edit before the destruction only shows the path still works, A-B1-06c-saved-edit-before-destroy.txt), and that the sweep of .tmp at opening overwrites folders a destruction had set aside (the restart in B5 (d) came after no destruction, B-B5-d0-after-restart-tmp.txt).
