# Rehearsal of build 26: the merged report

Merged on 2026-12-08 from the two group reports, `rehearsal-b26-A.md` (B1, B2, B4, B6) and `rehearsal-b26-B.md` (B3, B6, B7, B8, B5), and from their latest checks, `rehearsal-b26-check-A-2.md` (66 OK, 3 PROBLEM) and `rehearsal-b26-check-B-2.md` (136 OK, 2 PROBLEM). Nothing was run for this merge; only files were read. Every claim that a latest check marks PROBLEM is in section 4 and nowhere else.

Evidence folder (every file named below is in it): `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/rehearsal-b26/`. A `.png` is a screenshot; the `.txt` of the same name is the page's text at that moment. `…-selected.txt` holds the option the "Speech model" list had chosen. `…-tmp.txt` is a listing of the library's `.tmp` folder. `A-…` and `A-r2-…` are group A's files, `B-…` and `B-r2-…` group B's.

How it was done: build 26 (commit 85f70f9) in the running app, driven by a scripted Chromium at 1280x720. Stand-ins: a fake speech recognition that gives three fixed English sentences and can be held so that a transcription keeps running; the "tiny" speech model planted (no other model, unless a scenario says so); an 8-second tone `interview-kumasi.m4a` as the recording, dropped as a real drop on the Library's drop region; fake downloaders; the built browser extension in a second headless Chromium with a made-up Instagram picture post.

---

## 1. The scenarios

### B1. The third and fourth cards (destroy raw data; the certificate) — done

Group A, walked twice (run 2 files `A-B1-…`, second pass files `A-r2-B1-…`; the words are the same, only times and certificate names differ).

1. "Choose a library": "Library folder", "New library name", "Create a new library in that folder" (A-r2-B1-00a-choose-library.txt). "New project", "Project name" "Destroy test", the four boxes "University IRB", "GDPR", "HIPAA", "Funder DMP" unticked, "This project holds identifiable information about people" ticked; the dialog says "Encryption is required. The project holds identifiable information, so its list of pseudonyms must be kept encrypted." (A-B1-01a-newproject-dialog.txt). Passphrase twice, "Create project". A dialog "Save the recovery code" opens: "Destroy test is created and encrypted. This is its recovery code. This is the only time it is shown: the app does not keep a copy.", "Copy recovery code", the box "I have saved the recovery code" and "Done", which is grey until the box is ticked (A-r2-B1-01b-recovery-dialog.txt and .png, A-r2-B1-01c-recovery-ticked.png). "Done" closes it (A-r2-B1-01d-project-made.txt).
2. "Governance and records", box "Consent and provenance", "Every identifiable source records its legal basis": "Record a reason" with "Setting consent.requireLegalBasis to false loosens the project's rules, so it needs a reason." (A-B1-02a-reason-dialog.txt); "Reason", "Approved by", "Record reason", "Save changes": "Saved." (A-B1-02b-saved.txt).
3. The drop: "interview-kumasi.m4a — Stored; it needs review: Some details could not be confirmed, so the source is in the review queue.", "1 source", "Needs review", "Audio" (A-B1-03-dropped.txt and .png). The panel: "Close", "Edit details", "Recheck", "Play the recording and transcribe it", "Unverified", "Files" "2026-12-08 Unknown - interview-kumasi.m4a.enc audio · 70 KB · encrypted" (A-B1-04-source.txt).
4. The Transcript screen: "Transcript: interview-kumasi", "Version" "No transcript yet", "Transcribe again", "Speech model" with "tiny (quickest, least accurate)", "small (fast) (not installed)", "medium (not installed)", "large-v3 (most accurate, slowest) (not installed)", "Re-transcribe" (A-B1-05-transcript-before.txt). The list started on "tiny (quickest, least accurate)" (A-B1-log.txt) and no line about a model that is not installed showed. "Re-transcribe": "The new transcript is ready (1 segment is flagged for review). It is shown below." (A-B1-06-transcribed.txt).
5. Extra, before the destruction: "Edit" on the segment at 0:13; while editing a box "Text of the segment at 0:13" and "Done", with "Save edits as a new version", "Discard edits", "Edits not saved yet." and "Edited, not saved" (A-r2-B1-06a-editing-before-destroy.txt). "Save edits as a new version": "Saved as a new version. The version it was edited from is kept." and "Edited by a person — not checked" (A-B1-06c-saved-edit-before-destroy.txt); the "Version" list holds "Speech recognition (faster-whisper, model tiny), 12/8/2026, 6:22:50 AM — 1 segment flagged" and "Edited by a person, 12/8/2026, 6:22:51 AM" (A-B1-06c-versions.txt).
6. "Search sources" "Kumasi": "1 source"; the control word "zzqxv": "0 sources" (A-B1-07-search-before.txt, A-B1-07b-search-control.txt).
7. Box "Retention and destruction": "Destroy raw data after" empty, "Due for destruction" / "Nothing is due for destruction." (A-B1-08a-governance-before-date.txt). Typed yesterday, 2026-12-07; "Save changes"; no reason asked (A-B1-log.txt). "Saved." and at once "Due for destruction" / "interview-kumasi (1 file)", without leaving the screen (A-B1-08b-saved-at-once.txt and .png; first check 219 ms after "Saved.", A-B1-log.txt). The same 3 s later (A-B1-08c-after-wait.txt) and after "Back to library" and "Governance and records" again (A-B1-09-reopened.txt).
8. "Destroy raw data": "1 raw original will be overwritten and deleted, with the copies in this app's backups. This cannot be undone. Transcripts and other text made from them are kept.", "Type destroy to confirm", "Destroy permanently" (grey until the word is typed), "Cancel" (A-B1-10-dialog.txt and .png). Typed destroy, "Destroy permanently": the dialog closed after 270 ms (A-B1-log.txt), 115 ms in the second pass (A-r2-log.txt). Right after it closed, the new certificate's line where "This certificate matches the project's audit log." later stands read "Checking…" (A-r2-B1-11-card-at-close.txt, A-B1-11-working.txt); the final line had replaced it 351 ms after the press (A-r2-B1-11-standing-timeline.txt, A-r2-log.txt).
9. The card afterwards: "Nothing is due for destruction." and (A-B1-12-card.txt, A-B1-12-after-destroy.png):
   - "Destruction certificate destruction-2026-12-08 0623.json.enc"
   - "1 file destroyed on 2026-12-08T06:23:03.653Z by root."
   - "2026-12-08T06:23:03.653Z — Backups holding them: no listed backup held these files."
   - "This certificate matches the project's audit log."
   - "Each file was overwritten with zeros and then deleted. This is a best effort: …"
   - "Saved as Projects/Destroy test/retention/destruction-2026-12-08 0623.json.enc"
   - "Copy the reading"
10. Search again: "1 source"; control "0 sources" (A-B1-13-search-after.txt, A-B1-13b-search-control.txt). The panel now has "Open the transcript"; "Files" STILL lists "2026-12-08 Unknown - interview-kumasi.m4a.enc audio · 70 KB · encrypted" (A-B1-14-source-after.txt). "Open the transcript": "This source has no recording to play. Its transcript is shown below.", both versions, "Transcribe again" / "This source has no recording to transcribe." (A-B1-15-transcript-after.txt); no player (A-B1-log.txt).
11. "Edit" on the segment at 0:00, "Done": "Edits not saved yet.", "Edited, not saved" (A-B1-16-edited.txt). "Save edits as a new version": "Your edits were not saved and are still here. Something changed in the meantime. The file this would be made from is no longer there." (A-B1-17-save-edit-after.txt, A-r2-B1-17-save-edit-after.txt).
12. `.tmp` was empty before the destruction, right after it and at the end (A-B1-10-before-destroy-tmp.txt, A-B1-12-right-after-tmp.txt, A-B1-17-end-tmp.txt).

### B2. A typed time zone — done

Group A. Project "Zone test".
1. The field is labelled "The project's time zone (protocol and retention dates)"; under the "Save time zone" button: "No time zone is set: protocol dates in this computer's time zone, the retention date in UTC." (A-B2-01-opened.txt).
2. Typed "America/Chicago" in that field, did NOT press "Save time zone"; typed 2030-01-31 in "Destroy raw data after"; "Save changes": "Saved.", no reason asked. The field still held "America/Chicago" right after and 3 s later (A-B2-log.txt, A-B2-03-saved.png, A-B2-04-saved-3s.png); the line under it still said "No time zone is set: …" (A-B2-03-saved.txt).
3. "Save time zone": "Saved. The project's dates are read in America/Chicago." (A-B2-05-card.txt, A-B2-05-save-time-zone.png).

### B3. The "Speech model" list — done

Group B. Project "Speech test" made through the service (not a card).
- "Optional tools": with nothing planted, "Speech model: tiny", "Speech model: small", "Speech model: medium", "Speech model: large-v3" all say "Not installed" (B-B3-01-tools-none.txt); after planting tiny, the tiny block says "Installed" (B-B3-04-tools-tiny.txt).
1. Nothing installed: the list on "medium (not installed)", every entry "(not installed)", and the notice "The speech model “medium” is not installed on this computer. Install it from the Optional tools screen." (B-B3-03-transcript-none.txt and -selected.txt; again in B-r2-B3-01c-transcript.txt).
2. Only tiny installed: the list on "tiny (quickest, least accurate)", the other three "(not installed)", no notice (B-B3-05-transcript-tiny.txt and -selected.txt).
3. tiny and large-v3 installed, medium not: "large-v3 (most accurate, slowest)", no notice (B-B3-06-transcript-tiny-large-selected.txt).
4. medium installed too: "medium", no notice (B-B3-07-transcript-tiny-large-medium-selected.txt).
5. Chose "tiny (quickest, least accurate)", held, "Re-transcribe": "Transcribing with the tiny model. This can take several minutes. You can leave this screen: the transcription goes on, and the new version will appear under Version. Re-transcribe is off for this source until it finishes." and "Stop transcribing"; the list greyed on tiny (B-B3-08-running.txt and -selected.txt).
6. "Back to library": "Transcribing recordings 5/100" (B-B3-09-library-running.txt). Reopened: list on "tiny (quickest, least accurate)", greyed (B-B3-10-reopened-running-selected.txt).
7. Released without a pick: "The new transcript is ready (1 segment is flagged for review). It is shown below." and the list goes back to "medium" (B-B3-11-after-run-not-picked-selected.txt).
8. Picked "large-v3 (most accurate, slowest)", held, "Re-transcribe": "Transcribing with the large-v3 model. …"; released: the list STAYS on "large-v3 (most accurate, slowest)" (B-B3-13-running-large-selected.txt, B-B3-14-after-run-picked-selected.txt).
9. Picked "small (fast) (not installed)": "The speech model “small” is not installed on this computer. Install it from the Optional tools screen." (B-B3-15-picked-small-not-installed.txt).
10. Back to tiny only: "tiny (quickest, least accurate)" (B-B3-16-reopened-tiny-only-selected.txt). `.tmp` empty at the end (B-B3-17-tmp.txt).

### B4. The sixth card (destroy raw data while a transcription runs) — done, stand-in held

Group A, first pass (`A-B4-…`), project "Destroy running".
1. Project, Governance change and drop as in B1: "interview-kumasi.m4a — Stored; it needs review: Some details could not be confirmed, so the source is in the review queue." (A-B4-03-dropped.txt).
2. "Destroy raw data after" 2026-12-07, "Save changes", "Saved.": at once "Due for destruction" / "interview-kumasi (1 file)" (A-B4-04a-saved-at-once.txt), also 2 s later (A-B4-04b-saved-2s.txt).
3. The list started on "tiny (quickest, least accurate)", no "not installed" line (A-B4-log.txt, A-B4-06-transcript-before.txt). "Re-transcribe": "Transcribing with the tiny model. This can take several minutes. You can leave this screen: the transcription goes on, and the new version will appear under Version. Re-transcribe is off for this source until it finishes." and "Stop transcribing" (A-B4-07-transcribing.txt). `.tmp` while it ran: `worker-b8eb4444-…/`, `…/in/`, `…/in/2026-12-08 Unknown - interview-kumasi.m4a` (71711 bytes), `…/out/` (A-B4-07-while-running-tmp.txt).
4. "Back to library": the header shows "Transcribing recordings 5/100" with a bar (A-B4-08-library-running.txt and .png). "Governance and records": "interview-kumasi (1 file)" (A-B4-09-governance.txt). The dialog words as in B1 (A-B4-10-dialog.txt). Closed after 269 ms (A-B4-log.txt). "Nothing is due for destruction." and a new certificate in the same words as B1 (A-B4-12-card.txt, A-B4-12-after-destroy.png). Nothing on the screen says a transcription was stopped (A-B4-12-after-destroy.txt).
5. `.tmp`: during the destruction the `worker-…` folder was renamed and a new entry of the old name appeared, both gone within about 55 ms, then the app's own `txn-…` and `trash-…` entries came and went (A-B4-12-tmp-events.txt). Empty right after (A-B4-12-right-after-tmp.txt), a minute later (A-B4-15-a-minute-later-tmp.txt) and at the end (A-B4-16-end-tmp.txt).
6. "Back to library": no "Transcribing recordings" (A-B4-13-library-after.txt). The panel has "Close", "Edit details", "Recheck", and neither "Play the recording and transcribe it" nor "Open the transcript"; "Files" still lists "2026-12-08 Unknown - interview-kumasi.m4a.enc audio · 70 KB · encrypted" (A-B4-14-source-after.txt and .png). The same a minute later (A-B4-15-source-a-minute-later.txt) and after the stand-in was released (A-B4-16-after-release.txt).

### B5. Working copies — done

Group B. Project "Files test": "This project holds identifiable information about people" unticked, "Encrypt this project" ticked and not grey, "Encryption is optional for these rules." (B-r2-B5-01a-dialog.txt and .png).
- (a) A PDF dropped on "Drop PDFs, EPUBs, images, audio or video here to attach them.": "Market notes.pdf — Stored; it needs review: Some details could not be confirmed, so the source is in the review queue." (B-B5-a1-dropped.txt and .png); "Files": "2026-12-08 Owusu - Market notes.pdf.enc pdf · 1 KB · encrypted" (B-B5-a3-source.txt). `.tmp` empty before, right after and 3 s later; only the app's transaction files seen while it worked (B-B5-a0-before-tmp.txt, B-B5-a1-right-after-tmp.txt, B-B5-a2-3s-tmp.txt, B-B5-a-seen-in-tmp.txt).
- (b) The wizard offers "Folder" — "A folder and its subfolders, including ZIP archives inside it." — and "ZIP archive" — "One ZIP file." (B-B5-b0-source-step.txt). A folder holding `papers.zip` with two PDFs: "Scan results" … "Items" "2" (B-B5-b1-scan.txt); "Start import": "Import 1. The import finished." / "Created 0" / "Waiting for review 2" / "Files copied into the library 2" / "Files left as links 0" / "Collections created 1" / "Open the review queue (2 items)" (B-B5-b2-report.txt and .png). Right after, `.tmp` held the after-import text recognition's `worker-…` with one plain PDF; empty 3 s later (B-B5-b2-right-after-tmp.txt, B-B5-b3-3s-tmp.txt). Each paper's "Files" has its ".pdf.enc" and an "ocr-text" line (B-B5-b5-source-one.txt, B-B5-b5-source-two.txt).
- (c) After "Downloader: videos and posts saved from their links on the Capture screen" was allowed with a reason (B-r2-B5-c0a-downloader-dialog.txt, B-r2-B5-c0b-saved.txt), one link on "Capture from the web", "Capture links": "Finished. Of 1 link: 1 done." and "Saved" (B-B5-c1-finished.txt and .png). `.tmp` empty right after and 3 s later (B-B5-c1-right-after-tmp.txt, B-B5-c2-3s-tmp.txt). The list: "Market day in Kumasi: a walk through the stalls", "Ama Test Channel", "2020", "Video" (B-B5-c3-library.txt); its "Files" in B-B5-c4-source.txt.
- (d) Restart of the app: `.tmp` empty (B-B5-d0-after-restart-tmp.txt); "Files test is locked" / "Passphrase or recovery code" / "Unlock" (B-B5-d1-reopened.txt and .png); after "Unlock": "4 sources" (B-B5-d2-unlocked.txt).

### B6. The first card (lock during a transcription) — done twice, stand-in held

Walked by group A (`A-B6-…`) and by group B (`B-B6-…`, `B-r2-B6-…`). Group B's files are named first.
1. Step 1: "Encrypt this project" ticked and grey with "Encryption is required. The project holds identifiable information, so its list of pseudonyms must be kept encrypted." (B-B6-01-dialog.txt and .png); "Save the recovery code", "I have saved the recovery code", "Done" (B-r2-B6-01b-recovery.txt, B-r2-B6-01c-recovery-ticked.txt).
2. Step 2: "Record a reason" / "Setting consent.requireLegalBasis to false loosens the project's rules, so it needs a reason." / "Reason" / "Approved by" / "Record reason" / "Cancel" (B-B6-02-dialog.txt); "Saved." (B-B6-02-saved.png). Done before this step, a drop gives "interview-kumasi.m4a — Not added: Record a legal basis for identifiable data before storing it" and "0 sources" (B-r2-B6-02a-drop-without-step2.txt and .png), and the Import wizard's "Scan" gives "The project's rules do not allow this. This project's rules do not allow that. (Record a legal basis for identifiable data before storing it)" (B-r2-B6-02b-import-scan-without-step2.txt and .png). After the step the same drop gives "interview-kumasi.m4a — Stored; it needs review: Some details could not be confirmed, so the source is in the review queue." (B-r2-B6-03-dropped-after-step2.txt).
3. Step 3: "interview-kumasi.m4a — Stored; it needs review: Some details could not be confirmed, so the source is in the review queue." (B-B6-03-dropped.txt).
4. Step 4: the list already shows "tiny (quickest, least accurate)"; no "not installed" line (B-B6-04b-transcript-open.txt and -selected.txt; A-B6-04b-transcript-before.txt). "Re-transcribe": "Transcribing with the tiny model. This can take several minutes. You can leave this screen: the transcription goes on, and the new version will appear under Version. Re-transcribe is off for this source until it finishes." and "Stop transcribing" (B-B6-04c-running.txt). `.tmp`: `worker-030cf1ae-…/in/2026-12-08 Unknown - interview-kumasi.m4a` (71711 bytes) and `out/` (B-B6-04c-tmp.txt).
5. Step 5: before the lock the header shows "Transcribing recordings 5/100" with a bar (B-B6-05a-library-running.txt and .png; A-B6-05a-library-running.txt). "Lock project": "Lock test is locked" / "This project is encrypted. Enter its passphrase, or the recovery code you saved when it was created, to open it on this computer." / "Passphrase or recovery code" / "Unlock", and "Locked" beside "Lock test", 71 ms after the press; at that moment the header still showed "Transcribing recordings 5/100" with its bar (B-B6-05b-locked.txt and .png; A-B6-05b-locked.txt and .png, 59 ms). 3 s later it was gone (B-B6-05c-locked-3s.txt; A-B6-06-locked-3s.txt).
6. Step 6: `.tmp` right after the lock: one empty file `worker-030cf1ae-…` (0 bytes), no folder and no recording (B-B6-06a-right-after-lock-tmp.txt; the same in A-B6-06-right-after-lock-tmp.txt). 3 s later: empty (B-B6-06b-3s-after-lock-tmp.txt; A-B6-06-3s-after-lock-tmp.txt).
7. Step 7: "Unlock": "Transcribing recordings 5/100" with a bar 0.8 s after the press (B-B6-07a-unlocked.txt and .png); group A saw "Transcribing recordings 0/100" 441 ms after the press (A-B6-07-unlocked.txt, A-B6-log.txt). `.tmp` holds the same `worker-…/in/…interview-kumasi.m4a` again (B-B6-07b-running-again-tmp.txt).
8. Step 8: the list on "tiny (quickest, least accurate)", greyed; "Transcribing with the tiny model. This can take several minutes. …" and "Stop transcribing"; no "not installed" line (B-B6-08b-transcript-rerun.txt and -selected.txt). Released: "The new transcript is ready (1 segment is flagged for review). It is shown below." with the three segments (B-B6-08c-done.txt); `.tmp` empty (B-B6-08c-tmp.txt).

### B7. The second card (lock during a scan reading) — done

Group B. A 100-page picture-only PDF "A scanned book" (17169 bytes), real OCR.
1. Step 1: "This project holds identifiable information about people" unticked; "Encrypt this project" ticked with "Encryption is optional for these rules." (B-B7-01-dialog.txt; B-r2-B7-01a-dialog.txt); "Save the recovery code", "I have saved the recovery code", "Done" (B-r2-B7-01b-recovery.txt, B-r2-B7-01c-recovery-ticked.txt).
2. Step 3: "Import", "Import from" "Folder", "Folder path", "Scan" (B-r2-B7-03a-source-step.txt); on "Options" under "After import" "OCR scanned PDFs" ticked; "Not available: this project keeps its files encrypted, so they are always copied." (B-B7-03b-options.txt). "Start import": "Import 1. The import finished." / "Created 0" / "Waiting for review 1" / "Files copied into the library 1" / "Files left as links 0" / "Open the review queue (1 item)" (B-B7-03c-report.txt and .png). `.tmp` at once: a `worker-…` with the plain PDF and `ocrmypdf` work (B-B7-03c-tmp.txt).
3. Step 4: "Viewing copies and text recognition" / "Text recognition of 2026-12-08 Unknown - A scanned book.pdf.enc has not run yet. It runs in the background; if the media helper is not running, it waits until it is running." and "Files" "2026-12-08 Unknown - A scanned book.pdf.enc pdf · 17 KB · encrypted" (B-B7-04-source.txt).
4. Step 5: "Scan test is locked" / "Passphrase or recovery code" / "Unlock", 90 ms after the press (B-B7-05-locked.txt and .png).
5. Step 6: `.tmp` right after the lock: an empty file `worker-2562a522-…` (0 bytes) and an empty folder `worker-ocr-fe271ea5-…`, no PDF (B-B7-06a-right-after-lock-tmp.txt); empty at 3 s and 6 s (B-B7-06b-3s-tmp.txt, B-B7-06c-6s-tmp.txt).
6. Step 7: 1 s after "Unlock" a new `worker-…` with the PDF: the reading started again by itself (B-B7-07a-1s-after-unlock-tmp.txt). In the second pass `.tmp` was empty 60 s after the unlock (B-r2-B7-07b-60s-tmp.txt), but after 11, 22, 33 and 44 clicks on the title (at 62, 123, 184 and 245 s) the panel still said "Text recognition of 2026-12-08 Unknown - A scanned book.pdf.enc has not run yet. …" and "Files" showed only the PDF (B-r2-B7-07b-clicked-60s.txt … B-r2-B7-07b-clicked-240s.txt and .png). Then "Close" in the panel and the title: the line is gone and "Files" has "2026-12-08 Unknown - A scanned book - ocr-text - ocrmypdf - modified 2026-12-08 0657.txt.enc ocr-text · 99 bytes · encrypted" (B-r2-B7-07c-close-and-title.txt and .png). The same in the first pass (B-B7-07c-title-clicked-again-30s.txt, B-B7-07d-source-done.txt), and without a lock (B-B7x-07d-source-done.txt, B-B7x-07e-source-after-reload.txt).

### B8. The fifth card (a page saved with the browser extension) — done with stand-ins

Group B.
1. Step 1: "Encrypt this project" ticked and grey (B-B8-01-dialog.txt); "Save the recovery code", "I have saved the recovery code", "Done" (B-r2-B8-01b-recovery.txt, B-r2-B8-01c-recovery-ticked.txt).
2. Step 2: "Browser extension": before the press "Choose “Show a pairing code” below. A 6-digit code appears here." and the one button "Show a pairing code" (B-r2-B8-02a-before-code.txt and .png); after it "Show a new code", "A pairing code is showing. It is valid for 5 minutes.", "Pairing code", "Valid for 5:00" (B-r2-B8-02b-code-shown.txt). The popup: "Pair with the desktop app" … "Pair" (B-B8-02b-popup-before-pair.txt); after "Pair": "Paired with the desktop app (port 33727). Unpair" / "No project allows browser capture. Allow it in a project's rules in the desktop app." / "Pairing done. Choose a project below." (B-B8-02c-popup-paired.txt).
3. Step 3: "Allowing “Browser capture: pages and posts saved with the browser extension” loosens the project's rules, so it needs a reason." (B-B8-03a-browser-dialog.txt); "Allowing “Downloader: videos and posts saved from their links on the Capture screen” loosens the project's rules, so it needs a reason." (B-B8-03b-downloader-dialog.txt); then under "What a capture from the web also needs before it will run:" "A legal basis, because this project holds identifiable data and its rules require one. The Capture screen asks for it with each capture; the browser extension cannot, so its captures are refused until a default legal basis is set below." (B-B8-03b-saved.txt). Before (3), "Capture this page" ended with "This project's rules do not allow that." (B-B8-03c-popup-no-basis-after.txt and .png). (3) "Setting the default legal basis for captures from the web to “Public task, GDPR Art. 6(1)(e)” loosens the project's rules, so it needs a reason." (B-B8-03d-basis-dialog.txt); after "Saved." the line reads "Nothing else under these rules." (B-B8-03d-saved.txt).
4. Step 4: "Project" "Web test", "Also download media with the downloader" ticked (B-B8-04a-popup-state.txt); "Capturing… keep this tab in front until it finishes." (B-B8-04b-capturing.txt).
5. Step 5: `.tmp`: `capture-…/page.html` and `capture-…/screenshot.png`, both starting with "AOENC1" (B-B8-05b-6s-tmp.txt).
6. Step 6: "Captured: saved to your library." (B-B8-06a-popup-done.txt); `.tmp` empty (B-B8-06b-tmp.txt); the post in the list (B-B8-06c-library.txt).

---

## 2. DIFFERS FROM BUILD 25'S REPORT

- Governance, "Retention and destruction": right after "Saved." the list under "Due for destruction" shows "interview-kumasi (1 file)" without leaving the screen (A-B1-08b-saved-at-once.txt, A-B4-04a-saved-at-once.txt). Build 25: "Nothing is due for destruction." until the screen was left and opened again.
- A time zone typed and not saved stays in the field after "Save changes" (A-B2-log.txt, A-B2-03-saved.png). Build 25's report did not try this.
- "Speech model": the list starts on an installed model: "medium" if installed, otherwise the most accurate installed one; with nothing installed, "medium (not installed)" with the notice (B-B3-03 … B-B3-07 -selected.txt). It follows a running transcription (B-B3-10-reopened-running-selected.txt) and keeps a pick made by hand (B-B3-14-after-run-picked-selected.txt). Build 25: always "medium", with the "not installed" line.
- "Transcribing recordings 5/100" with a bar showed at the top of the Library screen for a transcription started on the Transcript screen, before a lock or a destruction (B-B6-05a-library-running.txt, A-B4-08-library-running.txt, B-B3-09-library-running.txt). Build 25's report: the area was empty in that case.
- Right after "Lock project" that line still showed beside the "… is locked" box, gone within 3 s (B-B6-05b-locked.png, A-B6-05b-locked.png).
- Right after a lock, `.tmp` held an empty FILE `worker-…` (0 bytes) for a moment (B-B6-06a-right-after-lock-tmp.txt, B-B7-06a-right-after-lock-tmp.txt); in the scan case also an empty folder `worker-ocr-…`. Build 25: empty (transcription) or a folder `worker-…` with an empty `out` (scan).
- Clicking a source's title again no longer reads the source again; "Close" and then the title does (B-r2-B7-07b-clicked-240s.txt, B-r2-B7-07c-close-and-title.txt). Build 25's report: clicking the title again did.
- Right after a destruction the certificate's audit line reads "Checking…" for a moment (A-r2-B1-11-card-at-close.txt, A-B1-11-working.txt). Build 25's report did not mention it.
- An edit saved before a destruction gives "Saved as a new version. The version it was edited from is kept." (A-B1-06c-saved-edit-before-destroy.txt): the path that changed under the hood works.
- The recording's stored size is 70 KB (65 KB in build 25): another ffmpeg run of the same tone, not an app change.
- Unchanged: every word of T4's certificate, T5's popup and dialog words, the import and capture reports, the dialogs of T3 and T6.

## 3. COULD NOT BE DONE HERE

- A real speech model and a recording of several minutes (an 8-second tone and a stand-in that answers in under a second; held where it had to keep running). So how long the destruction box stays with a real model is not known.
- Finder: `.tmp` was listed by the script, not looked at in Finder.
- The Mac's date picker (the date was typed); the name the Mac puts after "by" (here "root").
- Real models installed through "Optional tools" (planted); whether the Transcript screen notices a model installed while it is open.
- A long scan of the owner's (a made-up 100-page picture-only PDF, read in well under a minute, so the lock came within a few seconds of "Start import"); the viewing copy of a video.
- Installing the extension in the owner's browser; a real platform page; a post WITH A VIDEO and a real video download (the made-up post is a picture post); opening the files by double-click.
- A real downloader and network; whether the capture's working copy of a video is sealed; a real quit of the Mac app (the harness restarts the service).
- The destruction box's look while busy (it closed in a quarter of a second or less).

## 4. NOT SETTLED (the latest checks still mark these PROBLEM; they are used nowhere else in this report)

- B4, second pass (check A-2, line 18): "after the stand-in was released and the transcript was ready, `.tmp` was empty (A-r2-B4-08-after-release-tmp.txt)" and "Steps 1 to 3 were done again in the second pass". No screen text shows that the transcript was ready, and there is no evidence of the Governance change or of step 2 in the second pass.
- T4 (check A-2, line 21): that "Checking…" was also seen in A-B4-11-working.txt. That file has no "Checking…" and also no "This certificate matches the project's audit log.".
- T6 (check A-2, line 61): "Steps 1 to 6 are done exactly as written." Step 1 asks for a recording of a few minutes; an 8-second tone was used.
- T1 step 2 (check B-2, lines 25 and 98): "So the sentence still holds", that is, that without step 2 every file is refused with “Not added: Record a legal basis for identifiable data before storing it”.

## 5. CARDS

### T1. Lock an encrypted project during a transcription — changes (step 2's note, step 4, "You should see" at steps 4, 5, 6 and 8, and "Wrong would be")

Steps:
1. On the Library screen press “New project”. Type a name. Leave “University IRB”, “GDPR”, “HIPAA” and “Funder DMP” unticked, and leave “This project holds identifiable information about people” ticked (“Encrypt this project” is then ticked and grey). Type a passphrase twice, press “Create project”, tick “I have saved the recovery code”, press “Done”.
2. Open “Governance and records”. In the box “Consent and provenance” click “Every identifiable source records its legal basis”. A box “Record a reason” opens: type a reason, type your name under “Approved by”, press “Record reason”. Press “Save changes” at the bottom, wait for “Saved.”, then press “Back to library”. (Without this step a file you drop is refused with “Not added: Record a legal basis for identifiable data before storing it”, and the Import's “Scan” says “The project's rules do not allow this. This project's rules do not allow that. (Record a legal basis for identifiable data before storing it)”. That is a fault I found in the rehearsal: decision 41.)
3. Drop a recording of a few minutes on “Drop PDFs, EPUBs, images, audio or video here to attach them.” Wait for the line “… — Stored; it needs review: Some details could not be confirmed, so the source is in the review queue.”
4. Click the recording's title in the list, then “Play the recording and transcribe it”. Under “Speech model” check that a model you have installed is shown (the list starts on “medium” if you have installed it, otherwise on the most accurate model you have installed; a model that is not installed has “(not installed)” after its name). Press “Re-transcribe”.
5. While it transcribes, press “Back to library”, then “Lock project”.
6. If you want to see it yourself: look into the library's hidden folder .tmp in Finder now.
7. Type the passphrase into “Passphrase or recovery code” and press “Unlock”. Watch the top of the Library screen.
8. Click the recording's title, then “Play the recording and transcribe it”, and wait until it has finished.

**You should see:** Step 4: the list shows a model you have installed, and no line saying “… is not installed on this computer. …”; after “Re-transcribe”: “Transcribing with the … model. This can take several minutes. …” and a button “Stop transcribing”. Step 5: before you lock, “Transcribing recordings 5/100” (or another number) with a bar may already show at the top of the Library screen. The box “(project) is locked” appears at once, with “Passphrase or recovery code” and “Unlock”, and “Locked” stands beside the project's name. For a moment the line “Transcribing recordings …” may still show at the top; within 3 seconds it is gone, and then nothing on the screen speaks of the transcription. Step 6: .tmp holds no folder with your recording in it (in the rehearsal an empty file “worker-…” stayed for a moment right after the lock, and .tmp was empty within 3 seconds). Step 7: within a second or two “Transcribing recordings 5/100” (or another number) appears with a bar: the transcription has started again by itself. Step 8: the list shows the model it runs with; “Transcribing with the … model …”, and when it ends “The new transcript is ready … It is shown below.” with the transcript. Normal, not a fault: while a transcription runs (before the lock, and again after the unlock) .tmp holds a folder “worker-…” with your recording in it. Wrong would be: a lock that hangs; a folder holding your recording in .tmp while the project is locked; “Transcribing recordings” still showing a few seconds after the lock; no “Transcribing recordings” after the unlock.

Evidence: B6 above (B-B6-…, A-B6-…), and B3 for the list's starting rule (B-B3-05, -06, -07 -selected.txt; "(not installed)" in B-B3-05-transcript-tiny.txt). Step 2's note: B-r2-B6-02a-drop-without-step2.txt, B-r2-B6-02b-import-scan-without-step2.txt. Not rehearsed: a real speech model, a recording of several minutes, Finder.

### T2. Lock during a scan reading — changes (step 7, "You should see" at steps 6 and 7, and "Wrong would be")

Steps 1 to 6 unchanged (walked in B7). New step 7:
7. Type the passphrase and press “Unlock”. Click the PDF's title. From time to time press “Close” in the source's panel and click the PDF's title again (clicking the title again without “Close” does not show anything new).

**You should see:** Step 3: “Report and undo” with “Waiting for review 1” and “Files copied into the library 1”; the reading starts by itself. Step 4: under “Viewing copies and text recognition”: “Text recognition of … has not run yet. It runs in the background; …”. This line is the only sign that the reading is still going on. Step 5: “(project) is locked” appears at once. Step 6: .tmp holds no file of your PDF (in the rehearsal an empty file “worker-…” and an empty folder “worker-ocr-…” stayed for a moment, and .tmp was empty within 3 seconds). Step 7: the reading starts again by itself; when it is done, “Close” and a click on the title show the panel without the “has not run yet” line, and “Files” has a new line with “ocr-text” in it. Wrong would be: your PDF in .tmp while the project is locked; the “has not run yet” line staying for ever after “Close” and a new click on the title.

Evidence: B-B7-03c-report.txt, B-B7-04-source.txt, B-B7-05-locked.txt, B-B7-06a-right-after-lock-tmp.txt, B-B7-06b-3s-tmp.txt, B-B7-07a-1s-after-unlock-tmp.txt, B-r2-B7-07b-clicked-240s.txt, B-r2-B7-07c-close-and-title.txt. Not rehearsed: Finder; a long real scan (the made-up 100-page scan was read in well under a minute); the viewing copy of a video.

### T3. Destroy raw data: what goes and what stays — changes ("You should see" at steps 4 and 5, and "Wrong would be")

Steps 1 to 8 unchanged (walked in B1; "choose an installed “Speech model”" still works: the list already started on the installed model).

**You should see:** Step 3: “1 source”, your recording. Step 4: no reason is asked, and right after “Saved.”, without leaving the screen, “Due for destruction” lists “(title) (1 file)”. Step 5: under “Due for destruction”: still “(title) (1 file)”. Step 6: the box says “1 raw original will be overwritten and deleted, with the copies in this app's backups. This cannot be undone. Transcripts and other text made from them are kept.”; it shows no progress and closed in under a second in the rehearsal; then “Nothing is due for destruction.” and a new entry under “Destruction certificates” (the next card). Step 7: the search still finds the recording; the Transcript screen says “This source has no recording to play. Its transcript is shown below.”, shows the transcript, and under “Transcribe again” only “This source has no recording to transcribe.”; there is no player. Step 8: “Your edits were not saved and are still here. Something changed in the meantime. The file this would be made from is no longer there.” (whether a kept transcript should stay editable is decision 40). A known fault you will see at step 7: the source's “Files” list still shows the destroyed recording with its size, as if it were there. Wrong would be: nothing under “Due for destruction” at step 4 or at step 5; the recording still plays; the search no longer finds the transcript.

Evidence: A-B1-08b-saved-at-once.txt and .png, A-B1-09-reopened.txt, A-B1-10-dialog.txt, A-B1-log.txt (270 ms), A-r2-log.txt (115 ms), A-B1-12-card.txt, A-B1-13-search-after.txt, A-B1-14-source-after.txt, A-B1-15-transcript-after.txt, A-B1-17-save-edit-after.txt. Not rehearsed: a real speech model; the Mac's date picker.

### T4. The destruction certificate — changes (one parenthesis and one "Wrong would be" item)

Step 1 unchanged.

**You should see:** In this order: “Destruction certificate destruction-(date) (time).json.enc” (the certificate's own file name, not the recording's); “1 file destroyed on (a date and time written like 2026-12-08T02:06:47.646Z) by (a name).”; “(the same time) — Backups holding them: no listed backup held these files.” (when no backup holds them); “This certificate matches the project's audit log.” (for a moment, under half a second in the rehearsal, this line reads “Checking…” first); a note beginning “Each file was overwritten with zeros and then deleted. This is a best effort”; “Saved as Projects/(project)/retention/destruction-….json.enc”; and a button “Copy the reading”. The screen gives the number of files, not their names. In the rehearsal the name after “by” was the computer's user; please tell me which name your Mac shows. Wrong would be: no new entry; “0 files”; the line “This certificate is not confirmed by the project's audit log.”; “Checking…” that stays.

Evidence: A-B1-12-card.txt, A-B4-12-card.txt, A-r2-B1-12-card.txt; "Checking…": A-r2-B1-11-card-at-close.txt, A-B1-11-working.txt, A-r2-B1-11-standing-timeline.txt (351 ms after the press the final line was shown). Not rehearsed: the name the Mac puts after "by".

### T5. Save a page with a video post into an encrypted project — unchanged (walked on build 26; evidence: B-r2-B8-01b-recovery.txt, B-r2-B8-02a-before-code.txt, B-B8-02c-popup-paired.txt, B-B8-03a-browser-dialog.txt, B-B8-03b-downloader-dialog.txt, B-B8-03d-basis-dialog.txt, B-B8-04a-popup-state.txt, B-B8-04b-capturing.txt, B-B8-05b-6s-tmp.txt, B-B8-06a-popup-done.txt, B-B8-06b-tmp.txt, B-B8-06c-library.txt, B-B8-03c-popup-no-basis-after.txt)

### T6. Build 25: destroy raw data while a transcription runs — changes (three additions to "You should see")

Steps 1 to 6 unchanged. Not rehearsed with a recording of a few minutes (an 8-second tone was used).

**You should see:** Step 2: right after “Saved.”, “Due for destruction” already lists “(title) (1 file)”. Step 3: “Transcribing with the … model …” and “Stop transcribing”. Step 4: at the top of the Library screen “Transcribing recordings 5/100” (or another number) with a bar; under “Due for destruction”: “(title) (1 file)”; the box shows no progress and closed in under half a second in the rehearsal; then “Nothing is due for destruction.” and a new certificate as in the card before. Nothing on the screen says that a transcription was stopped. Step 5: .tmp is empty. Step 6: the line “Transcribing recordings” is gone; the source has neither “Play the recording and transcribe it” nor “Open the transcript”: the recording is gone and no transcript was saved, and none appears later. (Its “Files” list still shows the recording: the known fault named in the third card.) Wrong would be: a transcript appears afterwards; a folder “worker-…” holding your recording is still in .tmp a minute later; an error.

Evidence: A-B4-04a-saved-at-once.txt, A-B4-07-transcribing.txt, A-B4-08-library-running.txt and .png, A-B4-09-governance.txt, A-B4-log.txt (269 ms), A-B4-12-card.txt, A-B4-12-after-destroy.txt, A-B4-12-right-after-tmp.txt, A-B4-15-a-minute-later-tmp.txt, A-B4-13-library-after.txt, A-B4-14-source-after.txt, A-B4-15-source-a-minute-later.txt. Not rehearsed: a real speech model, a recording of a few minutes, Finder; "a few minutes later" was one minute later.

---

## 6. TEXT CHANGES FOR THE OWNER'S FILE (docs/review/test-build-25.md)

Each OLD was checked with `grep -F -c` against the owner's file; the count is given. Each quoted on-screen phrase of NEW was checked with `grep -F` against the named evidence file (count ≥ 1, or 0 where the phrase must be absent).

**C1. T1, step 2's note.** OLD (count 1; the stretch starts at the step number so that it does not also match the same sentence in the note before Part 1, line 21):
`2. Open “Governance and records”. In the box “Consent and provenance” click “Every identifiable source records its legal basis”. A box “Record a reason” opens: type a reason, type your name under “Approved by”, press “Record reason”. Press “Save changes” at the bottom, wait for “Saved.”, then press “Back to library”. (Without this step every file is refused with “Not added: Record a legal basis for identifiable data before storing it”.`
NEW:
`2. Open “Governance and records”. In the box “Consent and provenance” click “Every identifiable source records its legal basis”. A box “Record a reason” opens: type a reason, type your name under “Approved by”, press “Record reason”. Press “Save changes” at the bottom, wait for “Saved.”, then press “Back to library”. (Without this step a file you drop is refused with “Not added: Record a legal basis for identifiable data before storing it”, and the Import's “Scan” says “The project's rules do not allow this. This project's rules do not allow that. (Record a legal basis for identifiable data before storing it)”.`
Evidence: B-r2-B6-02a-drop-without-step2.txt ("Not added: Record a legal basis for identifiable data before storing it": 1); B-r2-B6-02b-import-scan-without-step2.txt ("The project's rules do not allow this. This project's rules do not allow that. (Record a legal basis for identifiable data before storing it)": 1; "Scan": 3). The same sentence stands in the note before Part 1 (line 21, outside T1 to T6); the owner may want the same change there.

**C2. T1, step 4.** OLD (count 1):
`Under “Speech model” choose a model you have installed (the list starts on “medium”, whether or not it is installed).`
NEW:
`Under “Speech model” check that a model you have installed is shown (the list starts on “medium” if you have installed it, otherwise on the most accurate model you have installed; a model that is not installed has “(not installed)” after its name).`
Evidence: B-B3-05-transcript-tiny.txt ("Speech model": 1; "(not installed)": 3); B-B3-05-transcript-tiny-selected.txt (tiny), B-B3-06-transcript-tiny-large-selected.txt ("large-v3 (most accurate, slowest)"), B-B3-07-transcript-tiny-large-medium-selected.txt ("medium").

**C3. T1, "You should see", step 4.** OLD (count 1):
`**You should see:** Step 4: “Transcribing with the … model. This can take several minutes. …” and a button “Stop transcribing”.`
NEW:
`**You should see:** Step 4: the list shows a model you have installed, and no line saying “… is not installed on this computer. …”; after “Re-transcribe”: “Transcribing with the … model. This can take several minutes. …” and a button “Stop transcribing”.`
Evidence: B-B3-03-transcript-none.txt ("is not installed on this computer.": 1, the line as it shows when no model is installed); B-B6-04b-transcript-open.txt (same phrase: 0, absent with tiny installed); B-B3-05-transcript-tiny.txt ("Re-transcribe": 1); B-B6-04c-running.txt ("Transcribing with the tiny model. This can take several minutes.": 1; "Stop transcribing": 1).

**C4. T1, "You should see", step 5.** OLD (count 1):
`Step 5: the box “(project) is locked” appears at once, with “Passphrase or recovery code” and “Unlock”, and “Locked” stands beside the project's name; while it is locked nothing on the screen speaks of the transcription.`
NEW:
`Step 5: before you lock, “Transcribing recordings 5/100” (or another number) with a bar may already show at the top of the Library screen. The box “(project) is locked” appears at once, with “Passphrase or recovery code” and “Unlock”, and “Locked” stands beside the project's name. For a moment the line “Transcribing recordings …” may still show at the top; within 3 seconds it is gone, and then nothing on the screen speaks of the transcription.`
Evidence: B-B6-05a-library-running.txt ("Transcribing recordings 5/100": 1); B-B6-05b-locked.txt ("Lock test is locked", "Passphrase or recovery code", "Unlock", "Locked", "Transcribing recordings 5/100": 1 each); B-B6-05c-locked-3s.txt ("Transcribing recordings": 0). Screenshot B-B6-05b-locked.png.

**C5. T1, "You should see", step 6.** OLD (count 1):
`Step 6: .tmp holds no folder with your recording in it (in the rehearsal it was empty right after the lock).`
NEW:
`Step 6: .tmp holds no folder with your recording in it (in the rehearsal an empty file “worker-…” stayed for a moment right after the lock, and .tmp was empty within 3 seconds).`
Evidence: B-B6-06a-right-after-lock-tmp.txt ("worker-": 1, "[file, 0 bytes"); B-B6-06b-3s-after-lock-tmp.txt ("worker-": 0, "(.tmp is empty)").

**C6. T1, "You should see", step 8.** OLD (count 1):
`Step 8: “Transcribing with the … model …”, and when it ends`
NEW:
`Step 8: the list shows the model it runs with; “Transcribing with the … model …”, and when it ends`
Evidence: B-B6-08b-transcript-rerun-selected.txt ("tiny (quickest, least accurate)": 2); B-B6-08b-transcript-rerun.txt ("Transcribing with the tiny model.": 1).

**C7. T1, "Wrong would be".** OLD (count 1):
`Wrong would be: a lock that hangs; a folder holding your recording in .tmp while the project is locked; no “Transcribing recordings” after the unlock.`
NEW:
`Wrong would be: a lock that hangs; a folder holding your recording in .tmp while the project is locked; “Transcribing recordings” still showing a few seconds after the lock; no “Transcribing recordings” after the unlock.`
Evidence: B-B6-05c-locked-3s.txt ("Transcribing recordings": 0); B-B6-07a-unlocked.txt ("Transcribing recordings 5/100": 1).

**C8. T2, step 7.** OLD (count 1):
`Click the PDF's title; click it again from time to time (the panel does not refresh by itself).`
NEW:
`Click the PDF's title. From time to time press “Close” in the source's panel and click the PDF's title again (clicking the title again without “Close” does not show anything new).`
Evidence: B-r2-B7-07b-clicked-240s.txt ("Close": 1; "has not run yet": 1, after 44 clicks); B-r2-B7-07c-close-and-title.txt ("has not run yet": 0; "ocr-text": 1). Screenshots B-r2-B7-07b-clicked-240s.png, B-r2-B7-07c-close-and-title.png.

**C9. T2, "You should see", step 6.** OLD (count 1):
`(in the rehearsal an empty folder or two stayed for a moment, and .tmp was empty within 3 seconds)`
NEW:
`(in the rehearsal an empty file “worker-…” and an empty folder “worker-ocr-…” stayed for a moment, and .tmp was empty within 3 seconds)`
Evidence: B-B7-06a-right-after-lock-tmp.txt ("worker-2562a522-…  [file, 0 bytes" and "worker-ocr-fe271ea5-…/  [folder]"); B-B7-06b-3s-tmp.txt ("(.tmp is empty)").

**C10. T2, "You should see", step 7.** OLD (count 1):
`when it is done the “has not run yet” line is gone and “Files” has a new line with “ocr-text” in it.`
NEW:
`when it is done, “Close” and a click on the title show the panel without the “has not run yet” line, and “Files” has a new line with “ocr-text” in it.`
Evidence: B-r2-B7-07c-close-and-title.txt ("has not run yet": 0; "Files": 1; "ocr-text": 1); B-B7-07d-source-done.txt ("ocr-text": 1; "has not run yet": 0).

**C11. T2, "Wrong would be".** OLD (count 1):
`the “has not run yet” line staying for ever.`
NEW:
`the “has not run yet” line staying for ever after “Close” and a new click on the title.`
Evidence: B-r2-B7-07b-clicked-240s.txt ("Close": 1), B-r2-B7-07c-close-and-title.txt.

**C12. T3, "You should see", steps 4 and 5.** OLD (count 1):
`Step 4: no reason is asked, and the box still says “Nothing is due for destruction.” (the list is not read again after a save: a known fault). Step 5: under “Due for destruction”: “(title) (1 file)”.`
NEW:
`Step 4: no reason is asked, and right after “Saved.”, without leaving the screen, “Due for destruction” lists “(title) (1 file)”. Step 5: under “Due for destruction”: still “(title) (1 file)”.`
Evidence: A-B1-08b-saved-at-once.txt ("Saved.": 1; "Due for destruction": 1; "interview-kumasi (1 file)": 1; "Nothing is due for destruction.": 0); A-B1-09-reopened.txt ("interview-kumasi (1 file)": 1). Screenshot A-B1-08b-saved-at-once.png.

**C13. T3, "Wrong would be".** OLD (count 1):
`Wrong would be: nothing under “Due for destruction” at step 5;`
NEW:
`Wrong would be: nothing under “Due for destruction” at step 4 or at step 5;`
Evidence: A-B1-08b-saved-at-once.txt, A-B1-09-reopened.txt (as C12).

**C14. T4, the audit line.** OLD (count 1):
`“This certificate matches the project's audit log.”; a note beginning`
NEW:
`“This certificate matches the project's audit log.” (for a moment, under half a second in the rehearsal, this line reads “Checking…” first); a note beginning`
Evidence: A-r2-B1-11-card-at-close.txt ("Checking…": 1); A-B1-11-working.txt ("Checking…": 1); A-B1-12-card.txt ("This certificate matches the project's audit log.": 1); A-r2-B1-11-standing-timeline.txt ("351 ms: Checking… shown=false; matches line shown=true"); A-r2-log.txt ("certificate standing line seen 351 ms after the press").

**C15. T4, "Wrong would be".** OLD (count 1):
`Wrong would be: no new entry; “0 files”; the line “This certificate is not confirmed by the project's audit log.”`
NEW:
`Wrong would be: no new entry; “0 files”; the line “This certificate is not confirmed by the project's audit log.”; “Checking…” that stays.`
Evidence: A-r2-B1-11-card-at-close.txt ("Checking…": 1).

**C16. T6, "You should see", steps 2 to 4.** OLD (count 1):
`**You should see:** Step 3: “Transcribing with the … model …” and “Stop transcribing”. Step 4: under “Due for destruction”: “(title) (1 file)”;`
NEW:
`**You should see:** Step 2: right after “Saved.”, “Due for destruction” already lists “(title) (1 file)”. Step 3: “Transcribing with the … model …” and “Stop transcribing”. Step 4: at the top of the Library screen “Transcribing recordings 5/100” (or another number) with a bar; under “Due for destruction”: “(title) (1 file)”;`
Evidence: A-B4-04a-saved-at-once.txt ("Saved.": 1; "interview-kumasi (1 file)": 1); A-B4-08-library-running.txt ("Transcribing recordings 5/100": 1). Screenshot A-B4-08-library-running.png.

**C17. T6, "You should see", step 6.** OLD (count 1):
`Step 6: the source has neither “Play the recording and transcribe it” nor “Open the transcript”:`
NEW:
`Step 6: the line “Transcribing recordings” is gone; the source has neither “Play the recording and transcribe it” nor “Open the transcript”:`
Evidence: A-B4-13-library-after.txt ("Transcribing recordings": 0); A-B4-14-source-after.txt ("Play the recording and transcribe it": 0; "Open the transcript": 0).

No new step is needed. Not changed although the group reports offered it: T3 step 2 and T6 step 3 ("choose an installed “Speech model”" still works as written); T3 step 6's "closed in under a second" (still true: 270 ms and 115 ms); the "Why" lines (they describe the build 25 rehearsal).

---

## 7. FAULTS MET

- After a destruction the source's "Files" list still shows the destroyed recording with its size ("2026-12-08 Unknown - interview-kumasi.m4a.enc audio · 70 KB · encrypted"), as in build 25. (A-B1-14-source-after.png, A-B4-14-source-after.png) A person following T3 (step 7) and T6 (step 6) meets it; both cards name it.
- After a destruction that stopped a transcription the source has no link to its Transcript screen at all, as in build 25. (A-B4-14-source-after.png) Met in T6 step 6; the card describes it as expected.
- The certificate's heading names the certificate file, not what was destroyed, as in build 25. (A-B1-12-after-destroy.png) Met in T4; the card says so.
- A plain recording or PDF dropped lands "Stored; it needs review: Some details could not be confirmed, so the source is in the review queue." with "Needs review", as in build 25. (A-B1-03-dropped.png, B-B6-03-dropped.png, B-B5-a1-dropped.png) Met in T1, T3 and T6; the cards quote the line.
- Right after "Lock project" the header still shows "Transcribing recordings 5/100" with its bar beside the "… is locked" box; gone within 3 s. (B-B6-05b-locked.png, A-B6-05b-locked.png) Met in T1 step 5, for a moment only; C4 tells the owner.
- A tall empty band between the header and the content on the Library screen while a transcription line shows and when a project is locked, as in build 25. (A-B4-08-library-running.png, A-B6-05b-locked.png, B-B6-05b-locked.png) Met in T1 and T6.
- Clicking a source's title again no longer reads the source again: after the reading had ended the panel kept saying "Text recognition of … has not run yet. …" for 44 clicks over 4 minutes; only "Close" and the title (or a fresh page) showed the "ocr-text" file. (B-r2-B7-07b-clicked-240s.png, B-r2-B7-07c-close-and-title.png, B-B7-07c-title-clicked-again-30s.png) Met in T2 step 7 if the card is not changed (C8, C10, C11 tell the owner to use "Close").
- The "Speech model" list jumps from the model of a run it was following back to "medium" when that run ends. (B-B3-10-reopened-running.png, B-B3-11-after-run-not-picked.png) Met in T1 step 8 only if "medium" is installed and the run uses another model; otherwise not.
- On the retention card a typed time zone that is not saved looks the same as a saved one after "Save changes"; only the line "No time zone is set: …" tells it is not saved. (A-B2-03-saved.png) No card goes there; not met.
- Without a legal basis the extension says only "This project's rules do not allow that.", although the Governance screen now explains it. (B-B8-03c-popup-no-basis-after.png, B-B8-03b-saved.png) Met in T5 only if the legal basis is left out; the card names it.
- Harness, not the app: planting large-v3 alone did not make it count as installed. (B-run-1.log) Not met by a person.
