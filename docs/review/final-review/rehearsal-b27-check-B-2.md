# Second check of rehearsal-b27-B.md (group B: cards T1, T2, T5)

Checked by reading files only; nothing was run except grep, cmp and small read-only scripts over the evidence. Evidence folder: /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/rehearsal-b27/. Each line: verdict | L = line of the report | the claim | the evidence. A quote is matched exactly against the file the report names for it; TABs and line breaks in a .txt are read as spaces, as the report warns; a quote with "…" is matched part by part. The lines marked "(second pass)" (lines 17, 48, 51, 53, 56, 93, 119, 157, 163, 197, 210) were checked first and by hand, with the screenshots B-r2-C4-04b-transcript-open.png, B-r2-C4-05a-library-running.png, B-r2-C4-05b-locked.png, B-r2-C5e-02-profile-form.png and B-r2-C5e-02b-estimate-with-start.png looked at.

## Second-pass findings first

PROBLEM | L51, L157, L210 and CARDS T1 step 4 | "Nothing on the screens differed from the first pass except what the corrections say" (L210), and T1 step 4 and its "You should see" ("the list shows a model you have installed") kept unchanged | The second pass walked step 4 again and its own file contradicts this. B-r2-C4-04b-transcript-open.txt lists "tiny (quickest, least accurate)", "small (fast)", "medium", "large-v3 (most accurate, slowest)" with no "(not installed)" after any name, and B-r2-C4-04b-transcript-open.png (looked at) shows the "Speech model" list on "medium". In the same run only tiny was installed: B-r2-C4-08b-transcript-rerun.txt and B-r2-C4-08c-done.txt list "medium (not installed)". So on opening the Transcript screen the list showed a model that is not installed, without the "(not installed)" marks. The report names B-r2-C4-04b-transcript-open.txt only for the heading "Transcript: interview-kumasi" and does not mention this.
PROBLEM | L48 | "1 passed (22.3s)" | B-r2-run-2.log says "1 passed (22.8s)" (the report itself writes 22.8s at L210).
PROBLEM | L93 | "1 passed (7.1s)" | B-r2-run-3.log says "1 passed (7.9s)" (the report itself writes 7.9s at L210).
OK | L17 (second pass) | the library-choosing screen's words and the new library with "No projects yet." / "New project" | B-r2-C3-01-choose-library.txt, B-r2-C3-01-library-created.txt (all exact)
OK | L48, L93 (second pass) | "Choose a library", "Library folder", "New library name", "Create a new library in that folder" | B-r2-C4-01-choose-library.txt, B-r2-C5-01-choose-library.txt (exact)
OK | L51 (second pass) | the loaded panel: "Close", "Edit details", "Recheck", "Play the recording and transcribe it", "interview-kumasi", "Unverified", "Type" "Audio", the "Files" line; the link opens "Transcript: interview-kumasi" | B-r2-C4-04a-source.txt, B-r2-C4-04b-transcript-open.txt (exact)
OK | L53 (second pass) | times 7247 / 7300 / 7565 / 7614 ms and 12230 / 12522 / 14388 ms; the "running" event with "done":5,"total":100; no further event while held; the line missing in the 5 s watched | B-r2-log.txt, B-r2-C4-events.txt (next event of that job only at 19838 ms, after the 5 s watch), B-r2-C4-05a-library-running.txt and .png (line and bar at the top), B-r2-C4-05x-late-library.txt (no "Transcribing recordings"). The part taken from code is marked "(not rehearsed)".
OK | L56 (second pass) | loaded panel with the link and the "Files" line while the header shows "Transcribing recordings 5/100"; "Transcribing with the tiny model. …"; "The new transcript is ready (1 segment is flagged for review). It is shown below." | B-r2-C4-08a-source.txt, B-r2-C4-08b-transcript-rerun.txt, B-r2-C4-08c-done.txt (exact)
OK | L119 (second pass) | the estimate "Capture profile: "Fake Dancer"" / "1 video; its length is not known." with "Quality", "Transcribe", "Disk", "Time", "Start", "Cancel"; the finished lines | B-r2-C5e-02b-estimate-with-start.txt, B-r2-log.txt, B-r2-C5e-03-finished.txt (exact); B-r2-C5e-02-profile-form.png shows "Include comments" ticked and the legal basis filled
OK | L157 (second pass) | the step 2 parenthesis on build 27: "interview-kumasi.m4a — Not added: Record a legal basis for identifiable data before storing it", "0 sources"; "The project's rules do not allow this. This project's rules do not allow that. (Record a legal basis for identifiable data before storing it)"; "Saved."; the drop after step 2 | B-r2-C4-02a-drop-without-step2.txt, B-r2-C4-02b-import-scan-without-step2.txt, B-r2-C4-02c-saved.txt, B-r2-C4-03-dropped.txt (exact; the card's words match the screen word for word)
OK | L163 (second pass) | before the lock "Transcribing recordings 5/100" with a bar; at the lock (70 ms) the box, "Locked", and the line still at the top; gone 1, 2 and 3 s later | B-r2-C4-05a-library-running.txt and .png, B-r2-C4-05b-locked.txt and .png (looked at: line and bar at the top, box and "Locked" badge), B-r2-C4-05c-locked-1s/2s/3s.txt (no "Transcribing recordings"), B-r2-log.txt ("lock card after 70 ms; at once "Transcribing recordings": true")
OK | L197 (second pass) | the late run showed no line for 5 s though still held; the prompt run showed it | B-r2-C4-05x-late-library.txt, B-r2-log.txt ("C4 late … seen: no (5 s); held speech 1"), B-r2-C4-05a-library-running.png

## Every quoted claim, line by line

OK | L9 | "Speech model" | B-C4-04b-transcript-open.txt (exact)
OK | L9 | "[list greyed, disabled]" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L15 | "1 passed (39.1s)" | B-run-1.log (exact; tabs and line breaks read as spaces)
OK | L15 | "C3 …" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L15 | "A scanned book" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L15 | "Reads" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L17 | "Choose a library" | B-r2-C3-01-choose-library.txt (exact; tabs and line breaks read as spaces)
OK | L17 | "Library folder" | B-r2-C3-01-choose-library.txt (exact; tabs and line breaks read as spaces)
OK | L17 | "New library name" | B-r2-C3-01-choose-library.txt (exact; tabs and line breaks read as spaces)
OK | L17 | "Create a new library in that folder" | B-r2-C3-01-choose-library.txt (exact; tabs and line breaks read as spaces)
OK | L17 | "Choose a library" | B-r2-C3-01-choose-library.txt (exact; tabs and line breaks read as spaces)
OK | L17 | "No libraries yet. Open a library folder, or create a new library below." | B-r2-C3-01-choose-library.txt (exact; tabs and line breaks read as spaces)
OK | L17 | "Another library" | B-r2-C3-01-choose-library.txt (exact; tabs and line breaks read as spaces)
OK | L17 | "Library folder" | B-r2-C3-01-choose-library.txt (exact; tabs and line breaks read as spaces)
OK | L17 | "Open library" | B-r2-C3-01-choose-library.txt (exact; tabs and line breaks read as spaces)
OK | L17 | "Suggested: /root/Alexandrine Oxiana Use this folder" | B-r2-C3-01-choose-library.txt (exact; tabs and line breaks read as spaces)
OK | L17 | "New library name" | B-r2-C3-01-choose-library.txt (exact; tabs and line breaks read as spaces)
OK | L17 | "Create a new library in that folder" | B-r2-C3-01-choose-library.txt (exact; tabs and line breaks read as spaces)
OK | L17 | "Create a new library in that folder" | B-r2-C3-01-choose-library.txt (exact; tabs and line breaks read as spaces)
OK | L17 | "No projects yet." | B-r2-C3-01-library-created.txt (exact; tabs and line breaks read as spaces)
OK | L17 | "New project" | B-r2-C3-01-library-created.txt (exact; tabs and line breaks read as spaces)
OK | L17 | "New project" | B-C3-01-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L17 | "Scan test" | B-C3-01-recovery.txt (exact; tabs and line breaks read as spaces)
OK | L17 | "Project name" | B-C3-01-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L17 | "University IRB" | B-C3-01-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L17 | "GDPR" | B-C3-01-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L17 | "HIPAA" | B-C3-01-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L17 | "Funder DMP" | B-C3-01-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L17 | "This project holds identifiable information about people" | B-C3-01-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L17 | "Encrypt this project" | B-C3-01-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L17 | "Encryption is optional for these rules." | B-C3-01-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L17 | "Passphrase" | B-C3-01-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L17 | "Passphrase again" | B-C3-01-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L17 | "Create project" | B-C3-01-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L17 | "Save the recovery code" | B-C3-01-recovery.txt (exact; tabs and line breaks read as spaces)
OK | L17 | "Scan test is created and encrypted. This is its recovery code. This is the only time it is shown: the app d…" | B-C3-01-recovery.txt (exact; tabs and line breaks read as spaces)
OK | L17 | "I have saved the recovery code" | B-C3-01-recovery.txt (exact; tabs and line breaks read as spaces)
OK | L17 | "Done" | B-C3-01-recovery.txt (exact; tabs and line breaks read as spaces)
OK | L17 | "Done" | B-C3-01-recovery.txt (exact; tabs and line breaks read as spaces)
OK | L19 | "Import" | B-C3-03-source-step.txt (exact; tabs and line breaks read as spaces)
OK | L19 | "Bulk import" | B-C3-03-source-step.txt (exact; tabs and line breaks read as spaces)
OK | L19 | "Import from" | B-C3-03-source-step.txt (exact; tabs and line breaks read as spaces)
OK | L19 | "Folder" | B-C3-03-source-step.txt (exact; tabs and line breaks read as spaces)
OK | L19 | "A folder and its subfolders, including ZIP archives inside it." | B-C3-03-source-step.txt (exact; tabs and line breaks read as spaces)
OK | L19 | "Folder path" | B-C3-03-source-step.txt (exact; tabs and line breaks read as spaces)
OK | L19 | "Scan" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L19 | "Scan results" | B-C3-03-scan.txt (exact; tabs and line breaks read as spaces)
OK | L19 | "Next" | B-C3-03-scan.txt (exact; tabs and line breaks read as spaces)
OK | L19 | "Review" | B-C3-03-options.txt (exact; tabs and line breaks read as spaces)
OK | L19 | "Next" | B-C3-03-scan.txt (exact; tabs and line breaks read as spaces)
OK | L19 | "Options" | B-C3-03-options.txt (exact; tabs and line breaks read as spaces)
OK | L19 | "After import" | B-C3-03-options.txt (exact; tabs and line breaks read as spaces)
OK | L19 | "OCR scanned PDFs" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L19 | "OCR scanned PDFs checked true" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L19 | "Link in place" | B-C3-03-options.txt (exact; tabs and line breaks read as spaces)
OK | L19 | "Not available: this project keeps its files encrypted, so they are always copied." | B-C3-03-options.txt (exact; tabs and line breaks read as spaces)
OK | L19 | "Start import" | B-C3-03-options.txt (exact; tabs and line breaks read as spaces)
OK | L19 | "Report and undo" | B-C3-03-report.txt (exact; tabs and line breaks read as spaces)
OK | L19 | "Import 1. The import finished." | B-C3-03-report.txt (exact; tabs and line breaks read as spaces)
OK | L19 | "Created 0" | B-C3-03-report.txt (exact; tabs and line breaks read as spaces)
OK | L19 | "Waiting for review 1" | B-C3-03-report.txt (exact; tabs and line breaks read as spaces)
OK | L19 | "Files copied into the library 1" | B-C3-03-report.txt (exact; tabs and line breaks read as spaces)
OK | L19 | "Files left as links 0" | B-C3-03-report.txt (exact; tabs and line breaks read as spaces)
OK | L19 | "Open the review queue (1 item)" | B-C3-03-report.txt (exact; tabs and line breaks read as spaces)
OK | L19 | "%PDF-1.7" | B-C3-03-report-at-once-tmp.txt (exact; tabs and line breaks read as spaces)
OK | L20 | "Back to library" | B-C3-03-report.txt (the screen the button is pressed on, exact)
OK | L20 | "A scanned book" | B-C3-04-source.txt (exact; tabs and line breaks read as spaces)
OK | L20 | "Viewing copies and text recognition" | B-C3-04-source.txt (exact; tabs and line breaks read as spaces)
OK | L20 | "Text recognition of 2026-12-08 Unknown - A scanned book.pdf.enc has not run yet. It runs in the background;…" | B-C3-04-source.txt (exact; tabs and line breaks read as spaces)
OK | L20 | "Files" | B-C3-04-source.txt (exact; tabs and line breaks read as spaces)
OK | L20 | "2026-12-08 Unknown - A scanned book.pdf.enc pdf · 17 KB · encrypted" | B-C3-04-source.txt (exact; tabs and line breaks read as spaces)
OK | L21 | "Lock project" | B-C3-04-library.txt (the screen the button is pressed on, exact)
OK | L21 | "Scan test is locked" | B-C3-05-locked.txt (exact; tabs and line breaks read as spaces)
OK | L21 | "This project is encrypted. Enter its passphrase, or the recovery code you saved when it was created, to ope…" | B-C3-05-locked.txt (exact; tabs and line breaks read as spaces)
OK | L21 | "Passphrase or recovery code" | B-C3-05-locked.txt (exact; tabs and line breaks read as spaces)
OK | L21 | "Unlock" | B-C3-05-locked.txt (exact; tabs and line breaks read as spaces)
OK | L23 | "Unlock" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L23 | "panel open after unlock before any click: 0" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L24 | "A scanned book" | B-C3-07b-first-click.txt (exact; tabs and line breaks read as spaces)
OK | L24 | "Text recognition of 2026-12-08 Unknown - A scanned book.pdf.enc has not run yet. It runs in the background;…" | B-C3-07b-first-click.txt (exact; tabs and line breaks read as spaces)
OK | L24 | "Files" | B-C3-07b-first-click.txt (exact; tabs and line breaks read as spaces)
OK | L25 | "Close" | B-C3-07c-click-again-1.txt (exact; tabs and line breaks read as spaces)
OK | L25 | "Viewing copies and text recognition" | B-C3-07b-first-click.txt (other evidence file of the same step)
OK | L25 | "has not run yet" | B-C3-07b-first-click.txt (other evidence file of the same step)
OK | L25 | "Files" | B-C3-07c-click-again-1.txt (exact; tabs and line breaks read as spaces)
OK | L25 | "2026-12-08 Unknown - A scanned book - ocr-text - ocrmypdf - modified 2026-12-08 1148.txt.enc ocr-text · 99 …" | B-C3-07c-click-again-1.txt (exact; tabs and line breaks read as spaces)
OK | L26 | "Close" | B-C3-07d-close-and-title.txt (exact; tabs and line breaks read as spaces)
OK | L26 | "ocr-text" | B-C3-07d-close-and-title.txt (exact; tabs and line breaks read as spaces)
OK | L27 | "Edit details" | B-C3-07e-editing.txt (exact; tabs and line breaks read as spaces)
OK | L27 | "Title" | B-C3-07e-editing.txt (exact; tabs and line breaks read as spaces)
OK | L27 | "Date" | B-C3-07e-editing.txt (exact; tabs and line breaks read as spaces)
OK | L27 | "Publisher" | B-C3-07e-editing.txt (exact; tabs and line breaks read as spaces)
OK | L27 | "Save" | B-C3-07e-editing.txt (exact; tabs and line breaks read as spaces)
OK | L27 | "Cancel" | B-C3-07e-editing.txt (exact; tabs and line breaks read as spaces)
OK | L27 | "A scanned book, typed words not saved" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L27 | "Title" | B-C3-07f-editing-after-title-click.txt (exact; tabs and line breaks read as spaces)
OK | L27 | "A scanned book" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L27 | "title clicked while editing: reads 0" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L27 | "Title" | B-C3-07f-editing-after-title-click.txt (exact; tabs and line breaks read as spaces)
OK | L27 | "A scanned book, typed words not saved" | B-C3-07f-title-field-after-click.txt (exact; tabs and line breaks read as spaces)
OK | L28 | "Cancel" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L28 | "Cancel: reads 0" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L28 | "A scanned book" | B-C3-07g-after-cancel.txt (exact; tabs and line breaks read as spaces)
OK | L28 | "Files" | B-C3-07g-after-cancel.txt (exact; tabs and line breaks read as spaces)
OK | L31 | "Type the passphrase and press “Unlock”. Click the PDF's title. From time to time click the PDF's title agai…" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L31 | "You should see" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L31 | "when it is done, a click on the title shows the panel without the “has not run yet” line, and “Files” has a…" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L31 | "Close" | B-C3-07d-close-and-title.txt (exact; tabs and line breaks read as spaces)
OK | L34 | "Close" | B-C3-07d-close-and-title.txt (exact)
OK | L35 | "Edit details" | B-C3-07e-editing.txt (exact)
OK | L35 | "Cancel" | B-C3-07e-editing.txt (exact)
OK | L36 | "well under a minute" | a quote of build 26's report; the identity claim checked with cmp: B-C3-03-report.txt equals rehearsal-b26/B-B7-03c-report.txt, B-C3-05-locked.txt equals rehearsal-b26/B-B7-05-locked.txt
OK | L42 | "Speech model" | B-C4-04b-transcript-open.txt (exact)
OK | L46 | "1 passed (23.0s)" | B-run-2.log (exact; tabs and line breaks read as spaces)
OK | L46 | "C4 …" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L46 | "tiny" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L46 | "Optional tools" | B-C4-01-created.txt (exact; a reference, not a step)
OK | L48 | "Choose a library" | B-r2-C4-01-choose-library.txt (exact; tabs and line breaks read as spaces)
OK | L48 | "Choose a library" | B-r2-C4-01-choose-library.txt (exact; tabs and line breaks read as spaces)
OK | L48 | "Library folder" | B-r2-C4-01-choose-library.txt (exact; tabs and line breaks read as spaces)
OK | L48 | "New library name" | B-r2-C4-01-choose-library.txt (exact; tabs and line breaks read as spaces)
OK | L48 | "Create a new library in that folder" | B-r2-C4-01-choose-library.txt (exact; tabs and line breaks read as spaces)
PROBLEM | L48 | "1 passed (22.3s)" | B-r2-run-2.log says "1 passed (22.8s)", not "1 passed (22.3s)"; the report itself writes 22.8s at line 210.
OK | L48 | "New project" | B-C4-01-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L48 | "Lock test" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L48 | "This project holds identifiable information about people" | B-C4-01-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L48 | "Encrypt this project" | B-C4-01-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L48 | "identifiable true, encrypt true disabled true" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L48 | "Encryption is required. The project holds identifiable information, so its list of pseudonyms must be kept …" | B-C4-01-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L48 | "Create project" | B-C4-01-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L48 | "Save the recovery code" | B-C4-01-recovery.txt (exact; tabs and line breaks read as spaces)
OK | L48 | "I have saved the recovery code" | B-C4-01-recovery.txt (exact; tabs and line breaks read as spaces)
OK | L48 | "Done" | B-C4-01-recovery.txt (exact; tabs and line breaks read as spaces)
OK | L48 | "Done" | B-C4-01-recovery.txt (exact; tabs and line breaks read as spaces)
OK | L49 | "Governance and records" | B-r2-C4-02a-drop-without-step2.txt (other evidence file of the same step)
OK | L49 | "Consent and provenance" | B-C4-02-saved.txt (exact; tabs and line breaks read as spaces)
OK | L49 | "Every identifiable source records its legal basis" | B-C4-02-saved.txt (exact; tabs and line breaks read as spaces)
OK | L49 | "Record a reason" | B-C4-02-reason-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L49 | "Setting consent.requireLegalBasis to false loosens the project's rules, so it needs a reason." | B-C4-02-reason-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L49 | "Reason" | B-C4-02-reason-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L49 | "Approved by" | B-C4-02-reason-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L49 | "Record reason" | B-C4-02-reason-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L49 | "Cancel" | B-C4-02-reason-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L49 | "Record reason" | B-C4-02-reason-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L49 | "Save changes" | B-C4-02-saved.txt (exact; tabs and line breaks read as spaces)
OK | L49 | "Saved." | B-C4-02-saved.txt (exact; tabs and line breaks read as spaces)
OK | L49 | "Back to library" | B-C4-02-saved.txt (exact; tabs and line breaks read as spaces)
OK | L50 | "Drop PDFs, EPUBs, images, audio or video here to attach them." | B-C4-03-dropped.txt (exact; tabs and line breaks read as spaces)
OK | L50 | "interview-kumasi.m4a — Stored; it needs review: Some details could not be confirmed, so the source is in th…" | B-C4-03-dropped.txt (exact; tabs and line breaks read as spaces)
OK | L51 | "interview-kumasi" | B-r2-C4-04b-transcript-open.txt (exact; tabs and line breaks read as spaces)
OK | L51 | "Play the recording and transcribe it" | B-r2-C4-04a-source.txt (exact; tabs and line breaks read as spaces)
OK | L51 | "Loading…" | B-C4-04a-source.txt (exact; tabs and line breaks read as spaces)
OK | L51 | "Close" | B-r2-C4-04a-source.txt (exact; tabs and line breaks read as spaces)
OK | L51 | "Edit details" | B-r2-C4-04a-source.txt (exact; tabs and line breaks read as spaces)
OK | L51 | "Recheck" | B-r2-C4-04a-source.txt (exact; tabs and line breaks read as spaces)
OK | L51 | "Play the recording and transcribe it" | B-r2-C4-04a-source.txt (exact; tabs and line breaks read as spaces)
OK | L51 | "interview-kumasi" | B-r2-C4-04b-transcript-open.txt (exact; tabs and line breaks read as spaces)
OK | L51 | "Unverified" | B-r2-C4-04a-source.txt (exact; tabs and line breaks read as spaces)
OK | L51 | "Type" | B-r2-C4-04a-source.txt (exact; tabs and line breaks read as spaces)
OK | L51 | "Audio" | B-r2-C4-04a-source.txt (exact; tabs and line breaks read as spaces)
OK | L51 | "Files" | B-r2-C4-04a-source.txt (exact; tabs and line breaks read as spaces)
OK | L51 | "2026-12-08 Unknown - interview-kumasi.m4a.enc audio · 70 KB · encrypted" | B-r2-C4-04a-source.txt (exact; tabs and line breaks read as spaces)
OK | L51 | "Transcript: interview-kumasi" | B-r2-C4-04b-transcript-open.txt (exact; tabs and line breaks read as spaces)
OK | L51 | "tiny (quickest, least accurate)" | B-C4-04b-transcript-open-selected.txt (exact; tabs and line breaks read as spaces)
OK | L51 | "tiny (quickest, least accurate)" | B-C4-04b-transcript-open.txt (exact; tabs and line breaks read as spaces)
OK | L51 | "small (fast) (not installed)" | B-C4-04b-transcript-open.txt (exact; tabs and line breaks read as spaces)
OK | L51 | "medium (not installed)" | B-C4-04b-transcript-open.txt (exact; tabs and line breaks read as spaces)
OK | L51 | "large-v3 (most accurate, slowest) (not installed)" | B-C4-04b-transcript-open.txt (exact; tabs and line breaks read as spaces)
OK | L51 | "… is not installed on this computer. …" | absence claim; absent from B-C4-04b-transcript-open.txt
OK | L51 | "Re-transcribe" | B-C4-04c-running.txt (exact; tabs and line breaks read as spaces)
OK | L51 | "Transcribing with the tiny model. This can take several minutes. You can leave this screen: the transcripti…" | B-C4-04c-running.txt (exact; tabs and line breaks read as spaces)
OK | L51 | "Stop transcribing" | B-C4-04c-running.txt (exact; tabs and line breaks read as spaces)
OK | L52 | "Back to library" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L52 | "Transcribing recordings" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L52 | "Lock project" | B-C4-05a-library-running.txt (exact; tabs and line breaks read as spaces)
OK | L52 | "Lock test is locked" | B-C4-05b-locked.txt (exact; tabs and line breaks read as spaces)
OK | L52 | "This project is encrypted. Enter its passphrase, or the recovery code you saved when it was created, to ope…" | B-C4-05b-locked.txt (exact; tabs and line breaks read as spaces)
OK | L52 | "Passphrase or recovery code" | B-C4-05b-locked.txt (exact; tabs and line breaks read as spaces)
OK | L52 | "Unlock" | B-C4-05b-locked.txt (exact; tabs and line breaks read as spaces)
OK | L52 | "Locked" | B-C4-05b-locked.txt (exact; tabs and line breaks read as spaces)
OK | L52 | "Lock test" | B-C4-05b-locked.txt (exact; tabs and line breaks read as spaces)
OK | L52 | "Transcribing recordings" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L52 | "held speech 0" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L53 | "C4 …" | B-r2-log.txt (exact; tabs and line breaks read as spaces)
OK | L53 | "Re-transcribe" | B-r2-log.txt (exact; tabs and line breaks read as spaces)
OK | L53 | "Back to library" | B-r2-log.txt (exact; tabs and line breaks read as spaces)
OK | L53 | "running" | B-r2-C4-events.txt (exact; tabs and line breaks read as spaces)
OK | L53 | "done" | B-r2-log.txt (exact; tabs and line breaks read as spaces)
OK | L53 | "total" | B-r2-C4-events.txt (exact; tabs and line breaks read as spaces)
OK | L53 | "Transcribing recordings 5/100" | B-r2-C4-05a-library-running.txt (exact; tabs and line breaks read as spaces)
OK | L53 | "Re-transcribe" | B-r2-log.txt (exact; tabs and line breaks read as spaces)
OK | L53 | "running" | B-r2-C4-events.txt (exact; tabs and line breaks read as spaces)
OK | L53 | "Back to library" | B-r2-log.txt (exact; tabs and line breaks read as spaces)
OK | L53 | "Transcribing recordings" | B-r2-C4-05a-library-running.txt (exact; tabs and line breaks read as spaces)
OK | L53 | "may already show" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L55 | "Unlock" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L55 | "Transcribing recordings 5/100" | B-C4-07a-unlocked.txt (exact; tabs and line breaks read as spaces)
OK | L56 | "Play the recording and transcribe it" | B-r2-C4-08a-source.txt (exact; tabs and line breaks read as spaces)
OK | L56 | "Loading…" | B-C4-08a-source.txt (exact; tabs and line breaks read as spaces)
OK | L56 | "Play the recording and transcribe it" | B-r2-C4-08a-source.txt (exact; tabs and line breaks read as spaces)
OK | L56 | "Files" | B-r2-C4-08a-source.txt (exact; tabs and line breaks read as spaces)
OK | L56 | "Transcribing recordings 5/100" | B-r2-C4-08a-source.txt (exact; tabs and line breaks read as spaces)
OK | L56 | "Transcribing with the tiny model. …" | B-r2-C4-08b-transcript-rerun.txt (exact; tabs and line breaks read as spaces)
OK | L56 | "The new transcript is ready (1 segment is flagged for review). It is shown below." | B-r2-C4-08c-done.txt (exact; tabs and line breaks read as spaces)
OK | L56 | "tiny (quickest, least accurate)" | B-C4-08b-transcript-rerun-selected.txt (exact; tabs and line breaks read as spaces)
OK | L56 | "Transcribing with the tiny model. This can take several minutes. …" | B-C4-08b-transcript-rerun.txt (exact; tabs and line breaks read as spaces)
OK | L56 | "Stop transcribing" | B-C4-08b-transcript-rerun.txt (exact; tabs and line breaks read as spaces)
OK | L56 | "The new transcript is ready (1 segment is flagged for review). It is shown below." | B-C4-08c-done.txt (exact; tabs and line breaks read as spaces)
OK | L56 | "tiny (quickest, least accurate)" | B-C4-08c-done-selected.txt (exact; tabs and line breaks read as spaces)
OK | L58 | "Speech model" | B-C4-04b-transcript-open.txt (exact)
OK | L60 | "1 passed (1.0m)" | B-run-3.log (exact; tabs and line breaks read as spaces)
OK | L60 | "C4x …" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L60 | "Speech test" | B-C4x-00-dropped.txt (exact; tabs and line breaks read as spaces)
OK | L60 | "medium" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L60 | "the screen follows the run" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L62 | "medium" | B-C4x-00-transcript-open-selected.txt (exact; tabs and line breaks read as spaces)
OK | L64 | "tiny (quickest, least accurate)" | B-C4x-a1-running-selected.txt (exact; tabs and line breaks read as spaces)
OK | L64 | "Re-transcribe" | B-C4x-a1-ended.txt (exact; tabs and line breaks read as spaces)
OK | L64 | "tiny (quickest, least accurate)" | B-C4x-a1-running-selected.txt (exact; tabs and line breaks read as spaces)
OK | L64 | "The new transcript is ready (1 segment is flagged for review). It is shown below." | B-C4x-a1-ended.txt (exact; tabs and line breaks read as spaces)
OK | L64 | "tiny (quickest, least accurate)" | B-C4x-a1-ended-selected.txt (exact; tabs and line breaks read as spaces)
OK | L65 | "medium" | B-C4x-a2-reopened-before-run-selected.txt (exact; tabs and line breaks read as spaces)
OK | L65 | "Re-transcribe" | B-C4x-a2-reopened-running.txt (exact; tabs and line breaks read as spaces)
OK | L65 | "tiny (quickest, least accurate)" | B-C4x-a2-reopened-running-selected.txt (exact; tabs and line breaks read as spaces)
OK | L65 | "Transcribing with the tiny model. …" | B-C4x-a2-reopened-running.txt (exact; tabs and line breaks read as spaces)
OK | L65 | "The new transcript is ready (1 segment is flagged for review). It is shown below." | B-C4x-a2-ended.txt (exact; tabs and line breaks read as spaces)
OK | L65 | "tiny (quickest, least accurate)" | B-C4x-a2-ended-selected.txt (exact; tabs and line breaks read as spaces)
OK | L65 | "medium" | B-C4x-a2-ended.txt (exact; tabs and line breaks read as spaces)
OK | L66 | "Stop transcribing" | B-C4x-b-reopened-running.txt (exact)
OK | L67 | "small (fast)" | B-C4x-b-reopened-running-selected.txt (exact; tabs and line breaks read as spaces)
OK | L67 | "Re-transcribe" | B-C4x-b-reopened-running.txt (exact; tabs and line breaks read as spaces)
OK | L67 | "small (fast)" | B-C4x-b-reopened-running-selected.txt (exact; tabs and line breaks read as spaces)
OK | L67 | "Transcribing with the small model. …" | B-C4x-b-reopened-running.txt (exact; tabs and line breaks read as spaces)
OK | L67 | "Stop transcribing" | B-C4x-b-reopened-running.txt (exact; tabs and line breaks read as spaces)
OK | L67 | "The transcription was stopped before it finished. Nothing was saved." | B-C4x-b-stopped.txt (exact; tabs and line breaks read as spaces)
OK | L67 | "small (fast)" | B-C4x-b-stopped.txt (exact; tabs and line breaks read as spaces)
OK | L68 | "tiny (quickest, least accurate)" | B-C4x-b2-stopped.txt (exact; tabs and line breaks read as spaces)
OK | L69 | "medium" | B-C4x-c-reopened-selected.txt (exact; tabs and line breaks read as spaces)
OK | L69 | "small (fast)" | B-C4x-c-picked-selected.txt (exact; tabs and line breaks read as spaces)
OK | L69 | "Transcribing with the tiny model. This can take several minutes. …" | B-C4x-c-running.txt (exact; tabs and line breaks read as spaces)
OK | L69 | "Stop transcribing" | B-C4x-c-running.txt (exact; tabs and line breaks read as spaces)
OK | L69 | "small (fast)" | B-C4x-c-running.txt (exact; tabs and line breaks read as spaces)
OK | L69 | "Speech model small (fast)" | B-C4x-c-running.png looked at: "Speech model" list on "small (fast)", greyed, right above "Transcribing with the tiny model."
OK | L69 | "Transcribing with the tiny model." | B-C4x-c-running.txt (exact; tabs and line breaks read as spaces)
OK | L69 | "The new transcript is ready (1 segment is flagged for review). It is shown below." | B-C4x-c-ended.txt (exact; tabs and line breaks read as spaces)
OK | L69 | "small (fast)" | B-C4x-c-ended.txt (exact; tabs and line breaks read as spaces)
OK | L71 | "small (fast)" | B-C4x-d1-running-selected.txt (exact; tabs and line breaks read as spaces)
OK | L71 | "Re-transcribe" | B-C4x-d1-running.txt (same step, exact)
OK | L71 | "small (fast)" | B-C4x-d1-running-selected.txt (exact; tabs and line breaks read as spaces)
OK | L71 | "small (fast)" | B-C4x-d1-running-selected.txt (exact; tabs and line breaks read as spaces)
OK | L72 | "medium" | B-C4x-d2-reopened-selected.txt (exact; tabs and line breaks read as spaces)
OK | L72 | "tiny (quickest, least accurate)" | B-C4x-d2-run1-running-selected.txt (exact; tabs and line breaks read as spaces)
OK | L72 | "Transcribing with the tiny model. …" | B-C4x-d2-run1-running.txt (exact; tabs and line breaks read as spaces)
OK | L72 | "tiny (quickest, least accurate)" | B-C4x-d2-run1-ended-selected.txt (exact; tabs and line breaks read as spaces)
OK | L72 | "small (fast)" | B-C4x-d2-run2-running-selected.txt (exact; tabs and line breaks read as spaces)
OK | L72 | "small (fast)" | B-C4x-d2-run2-running-selected.txt (exact; tabs and line breaks read as spaces)
OK | L75 | "Speech model" | B-C4-04b-transcript-open.txt (exact; tabs and line breaks read as spaces)
OK | L75 | "medium" | B-C4x-00-transcript-open-selected.txt (exact; tabs and line breaks read as spaces)
OK | L75 | "(not installed)" | B-C4-04b-transcript-open.txt (exact; tabs and line breaks read as spaces)
OK | L75 | "the list shows the model it runs with" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L75 | "and it stays on that model when the transcription has ended" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L78 | "medium" | B-C4x-00-transcript-open-selected.txt (exact); build 26 part is a quote of the earlier report
OK | L78 | "medium" | B-C4x-00-transcript-open-selected.txt (exact); build 26 part is a quote of the earlier report
OK | L79 | "small (fast)" | B-C4x-c-running.txt (exact; tabs and line breaks read as spaces)
OK | L79 | "Transcribing with the tiny model." | B-C4x-c-running.txt (exact; tabs and line breaks read as spaces)
OK | L80 | "Transcribing recordings 5/100" | B-C4-07a-unlocked.txt (exact); B-r2-C4-05a-library-running.txt (exact)
OK | L81 | "Transcribing recordings 5/100" | B-C4-07a-unlocked.txt (exact)
OK | L83 | "Transcribe everything without a transcript" | B-C4-05a-library-running.txt (exact; named as not tried)
OK | L89 | "toolbar button" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L91 | "1 passed (35.9s)" | B-run-4.log (exact; tabs and line breaks read as spaces)
OK | L91 | "C5 …" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L91 | "C5v …" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L93 | "Choose a library" | B-r2-C5-01-choose-library.txt (exact; tabs and line breaks read as spaces)
OK | L93 | "Choose a library" | B-r2-C5-01-choose-library.txt (exact; tabs and line breaks read as spaces)
OK | L93 | "Library folder" | B-r2-C5-01-choose-library.txt (exact; tabs and line breaks read as spaces)
OK | L93 | "New library name" | B-r2-C5-01-choose-library.txt (exact; tabs and line breaks read as spaces)
OK | L93 | "Create a new library in that folder" | B-r2-C5-01-choose-library.txt (exact; tabs and line breaks read as spaces)
PROBLEM | L93 | "1 passed (7.1s)" | B-r2-run-3.log says "1 passed (7.9s)", not "1 passed (7.1s)"; the report itself writes 7.9s at line 210.
OK | L93 | "New project" | B-C5-01-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L93 | "Web test" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L93 | "Encrypt this project" | B-C5-01-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L93 | "identifiable true, encrypt true disabled true" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L93 | "Create project" | B-C5-01-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L93 | "Save the recovery code" | B-C5-01-recovery.txt (exact; tabs and line breaks read as spaces)
OK | L93 | "I have saved the recovery code" | B-C5-01-recovery.txt (exact; tabs and line breaks read as spaces)
OK | L93 | "Done" | B-C5-01-recovery.txt (exact; tabs and line breaks read as spaces)
OK | L94 | "Browser extension" | B-C5-02a-before-code.txt (exact; tabs and line breaks read as spaces)
OK | L94 | "Choose “Show a pairing code” below. A 6-digit code appears here." | B-C5-02a-before-code.txt (exact; tabs and line breaks read as spaces)
OK | L94 | "Port 43011" | B-C5-02a-before-code.txt (exact; tabs and line breaks read as spaces)
OK | L94 | "Show a pairing code" | B-C5-02a-before-code.txt (exact; tabs and line breaks read as spaces)
OK | L94 | "A pairing code is showing. It is valid for 5 minutes." | B-C5-02b-code-shown.txt (exact; tabs and line breaks read as spaces)
OK | L94 | "Pairing code" | B-C5-02b-code-shown.txt (exact; tabs and line breaks read as spaces)
OK | L94 | "671839" | B-C5-02b-code-shown.txt (exact; tabs and line breaks read as spaces)
OK | L94 | "Valid for 5:00" | B-C5-02b-code-shown.txt (exact; tabs and line breaks read as spaces)
OK | L94 | "Show a new code" | B-C5-02b-code-shown.txt (exact; tabs and line breaks read as spaces)
OK | L94 | "Pair with the desktop app" | B-C5-02c-popup-before-pair.txt (exact; tabs and line breaks read as spaces)
OK | L94 | "In Alexandrine Oxiana, with your library open, choose “Browser extension” at the top of the window, then “S…" | B-C5-02c-popup-before-pair.txt (exact; tabs and line breaks read as spaces)
OK | L94 | "Port" | B-C5-02c-popup-before-pair.txt (exact; tabs and line breaks read as spaces)
OK | L94 | "Pairing code" | B-C5-02c-popup-before-pair.txt (exact; tabs and line breaks read as spaces)
OK | L94 | "Pair" | B-C5-02c-popup-before-pair.txt (exact; tabs and line breaks read as spaces)
OK | L94 | "Pair" | B-C5-02d-popup-paired.txt (exact; tabs and line breaks read as spaces)
OK | L94 | "Paired with the desktop app (port 43011). Unpair" | B-C5-02d-popup-paired.txt (exact; tabs and line breaks read as spaces)
OK | L94 | "No project allows browser capture. Allow it in a project's rules in the desktop app." | B-C5-02d-popup-paired.txt (exact; tabs and line breaks read as spaces)
OK | L94 | "Pairing done. Choose a project below." | B-C5-02d-popup-paired.txt (exact; tabs and line breaks read as spaces)
OK | L95 | "Back to library" | B-C5-03a-browser-saved.txt (exact; tabs and line breaks read as spaces)
PROBLEM | L95 | "Governance and records" | Header link pressed at C5 step 3; no evidence file of that step holds it (B-C5-02a…02e and B-C5-03a…03d do not). It appears only on the Library screen captured later, B-C5-06c-library.txt.
OK | L95 | "Capture methods" | B-C5-03a-browser-saved.txt (exact; tabs and line breaks read as spaces)
OK | L95 | "Browser capture: pages and posts saved with the browser extension" | B-C5-03a-browser-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L95 | "Record a reason" | B-C5-03a-browser-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L95 | "Allowing “Browser capture: pages and posts saved with the browser extension” loosens the project's rules, s…" | B-C5-03a-browser-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L95 | "Record reason" | B-C5-03b-downloader-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L95 | "Save changes" | B-C5-03a-browser-saved.txt (exact; tabs and line breaks read as spaces)
OK | L95 | "Saved." | B-C5-03a-browser-saved.txt (exact; tabs and line breaks read as spaces)
OK | L95 | "Downloader: videos and posts saved from their links on the Capture screen" | B-C5-03b-downloader-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L95 | "Allowing “Downloader: videos and posts saved from their links on the Capture screen” loosens the project's …" | B-C5-03b-downloader-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L95 | "Saved." | B-C5-03b-downloader-saved.txt (exact; tabs and line breaks read as spaces)
OK | L95 | "A legal basis, because this project holds identifiable data and its rules require one. The Capture screen a…" | B-C5-03b-downloader-saved.txt (exact; tabs and line breaks read as spaces)
OK | L96 | "Project" | B-C5-03c-popup-no-basis.txt (exact; tabs and line breaks read as spaces)
OK | L96 | "Web test" | B-C5-03c-popup-no-basis.txt (exact; tabs and line breaks read as spaces)
OK | L96 | "Also download media with the downloader" | B-C5-03c-popup-no-basis.txt (exact; tabs and line breaks read as spaces)
OK | L96 | "Capture this page" | B-C5-03c-popup-no-basis.txt (exact; tabs and line breaks read as spaces)
OK | L96 | "Capture this page" | B-C5-03c-popup-no-basis-after.txt (exact; tabs and line breaks read as spaces)
OK | L96 | "This project's rules do not allow that." | B-C5-03c-popup-no-basis-after.txt (exact; tabs and line breaks read as spaces)
OK | L97 | "Public task, GDPR Art. 6(1)(e)" | B-C5-03d-basis-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L97 | "Default legal basis for captures from the web (recorded with each capture that gives none)" | B-C5-03d-saved.txt (exact; tabs and line breaks read as spaces)
OK | L97 | "Setting the default legal basis for captures from the web to “Public task, GDPR Art. 6(1)(e)” loosens the p…" | B-C5-03d-basis-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L97 | "Record reason" | B-C5-03d-basis-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L97 | "Save changes" | B-C5-03d-saved.txt (exact; tabs and line breaks read as spaces)
OK | L97 | "Saved." | B-C5-03d-saved.txt (exact; tabs and line breaks read as spaces)
OK | L97 | "What a capture from the web also needs before it will run:" | B-C5-03d-saved.txt (exact; tabs and line breaks read as spaces)
OK | L97 | "Nothing else under these rules." | B-C5-03d-saved.txt (exact; tabs and line breaks read as spaces)
OK | L98 | "Project" | B-C5-04a-popup.txt (exact; tabs and line breaks read as spaces)
OK | L98 | "Web test" | B-C5-04a-popup-state.txt (exact; tabs and line breaks read as spaces)
OK | L98 | "Also download media with the downloader" | B-C5-04a-popup-state.txt (exact; tabs and line breaks read as spaces)
OK | L98 | "project" | B-C5-04a-popup-state.txt (exact; tabs and line breaks read as spaces)
OK | L98 | "Web test" | B-C5-04a-popup.txt (exact; tabs and line breaks read as spaces)
OK | L98 | "boxes" | B-C5-04a-popup-state.txt (exact; tabs and line breaks read as spaces)
OK | L98 | "Also download media with the downloader: ticked" | B-C5-04a-popup-state.txt (exact; tabs and line breaks read as spaces)
OK | L98 | "Capture this page" | B-C5-04b-capturing.txt (exact; tabs and line breaks read as spaces)
OK | L98 | "Capturing… keep this tab in front until it finishes." | B-C5-04b-capturing.txt (exact; tabs and line breaks read as spaces)
OK | L99 | "AOENC1" | B-C5-05b-6s-tmp.txt (exact; tabs and line breaks read as spaces)
OK | L99 | "Capturing… keep this tab in front until it finishes." | B-C5-05c-still-capturing.txt (exact; tabs and line breaks read as spaces)
OK | L99 | "held: gallery-dl 1, yt-dlp 0" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L100 | "Captured: saved to your library." | B-C5-06a-popup-done.txt (exact; tabs and line breaks read as spaces)
OK | L100 | "Morning light over the estuary. Notes on tide levels to follow. #fieldwork #tides" | B-C5-06c-library.txt (exact; tabs and line breaks read as spaces)
OK | L100 | "Fieldnotes Example" | B-C5-06c-library.txt (exact; tabs and line breaks read as spaces)
OK | L100 | "2026" | B-C5-06c-library.txt (exact; tabs and line breaks read as spaces)
OK | L100 | "Social post" | B-C5-06c-library.txt (exact; tabs and line breaks read as spaces)
OK | L100 | "Files" | B-C5-06e-source.txt (exact; tabs and line breaks read as spaces)
OK | L100 | "… #fieldwork #tides.png.enc screenshot · 310 KB · encrypted" | B-C5-06e-source.txt (exact; tabs and line breaks read as spaces)
OK | L100 | "… #fieldwork #tides.html.enc html-snapshot · 2 KB · encrypted" | B-C5-06e-source.txt (exact; tabs and line breaks read as spaces)
OK | L103 | "Project" | B-C5v-01-popup.txt (exact; tabs and line breaks read as spaces)
OK | L103 | "Web test" | B-C5v-01-popup.txt (exact; tabs and line breaks read as spaces)
OK | L103 | "Also download media with the downloader" | B-C5v-01-popup.txt (exact; tabs and line breaks read as spaces)
OK | L103 | "Capture this page" | B-C5v-01-popup.txt (exact; tabs and line breaks read as spaces)
OK | L103 | "Capturing… keep this tab in front until it finishes." | B-C5v-02-capturing.txt (exact; tabs and line breaks read as spaces)
OK | L104 | "AOENC1" | B-C5v-03-held-3s-tmp.txt (exact; tabs and line breaks read as spaces)
OK | L105 | "....ftyp" | B-C5v-seen-in-tmp.txt (exact; tabs and line breaks read as spaces)
OK | L105 | "AOENC1" | B-C5v-seen-in-tmp.txt (exact; tabs and line breaks read as spaces)
OK | L106 | "Captured: added to the downloaded source." | B-C5v-04-popup-done.txt (exact; tabs and line breaks read as spaces)
OK | L106 | "Captured: saved to your library." | absence claim; B-C5v-04-popup-done.txt has 0 matches and holds "Captured: added to the downloaded source."
OK | L107 | "Market day in Kumasi: a walk through the stalls" | B-C5v-05-library.txt (exact; tabs and line breaks read as spaces)
OK | L107 | "Needs review" | B-C5v-05-library.txt (exact; tabs and line breaks read as spaces)
OK | L107 | "Ama Test Channel" | B-C5v-05-library.txt (exact; tabs and line breaks read as spaces)
OK | L107 | "2020" | B-C5v-05-library.txt (exact; tabs and line breaks read as spaces)
OK | L107 | "Video" | B-C5v-05-library.txt (exact; tabs and line breaks read as spaces)
OK | L107 | "Conflict" | B-C5v-07-source.txt (exact; tabs and line breaks read as spaces)
OK | L107 | "Play the recording and transcribe it" | B-C5v-07-source.txt (exact; tabs and line breaks read as spaces)
OK | L107 | "Files" | B-C5v-07-source.txt (exact; tabs and line breaks read as spaces)
OK | L107 | "2020-11-09 P-002 - Market day in Kumasi.mp4.enc video · 41 bytes · encrypted" | B-C5v-07-source.txt (exact; tabs and line breaks read as spaces)
OK | L107 | "….webp.enc thumbnail · 26 bytes · encrypted" | B-C5v-07-source.txt (exact; tabs and line breaks read as spaces)
OK | L107 | "….json.enc platform-metadata · 1 KB · encrypted" | B-C5v-07-source.txt (exact; tabs and line breaks read as spaces)
OK | L107 | "… - platform-captions - en - platform - modified 2026-12-08 1157.vtt.enc platform-captions · 55 bytes · enc…" | B-C5v-07-source.txt (exact; tabs and line breaks read as spaces)
OK | L107 | "… - page screenshot 2026-12-08 UTC.png.enc screenshot · 36 KB · encrypted" | B-C5v-07-source.txt (exact; tabs and line breaks read as spaces)
OK | L107 | "… - page snapshot 2026-12-08 UTC.html.enc html-snapshot · 2 KB · encrypted" | B-C5v-07-source.txt (exact; tabs and line breaks read as spaces)
OK | L109 | "1 passed (1.7m)" | B-run-6.log (exact; tabs and line breaks read as spaces)
OK | L111 | "New project" | B-C5p-01-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L111 | "Link test" | B-C5p-02-downloader-saved.txt (exact; tabs and line breaks read as spaces)
OK | L111 | "This project holds identifiable information about people" | B-C5p-01-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L111 | "Encrypt this project" | B-C5p-01-dialog.txt (exact; tabs and line breaks read as spaces)
PROBLEM | L111 | "Governance and records" | Header link pressed in C5 part 2 after the project was made; no evidence file of that step holds it (B-C5p-01-dialog.txt, B-C5p-02-downloader-dialog.txt, B-C5p-02-downloader-saved.txt do not). It appears only on the later Library screen, B-C5p-05-library.txt.
OK | L111 | "Downloader: videos and posts saved from their links on the Capture screen" | B-C5p-02-downloader-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L111 | "Save changes" | B-C5p-02-downloader-saved.txt (exact; tabs and line breaks read as spaces)
OK | L111 | "Saved." | B-C5p-02-downloader-saved.txt (exact; tabs and line breaks read as spaces)
PROBLEM | L112 | "Capture from the web" | Header link pressed in C5 part 2; no evidence file of that step holds it (B-C5p-02-downloader-saved.txt and B-C5p-03-capture-screen.txt do not). It appears only on the later Library screen, B-C5p-05-library.txt.
OK | L112 | "Links, one per line" | B-C5p-03-capture-screen.txt (exact; tabs and line breaks read as spaces)
OK | L112 | "Capture links" | B-C5p-04-finished.txt (exact; tabs and line breaks read as spaces)
OK | L112 | "Finished. Of 1 link: 1 done." | B-C5p-04-finished.txt (exact; tabs and line breaks read as spaces)
OK | L112 | "Saved" | B-C5p-04-finished.txt (exact; tabs and line breaks read as spaces)
OK | L114 | "Market day in Kumasi: a walk through the stalls" | B-C5p-05-library.txt (exact; tabs and line breaks read as spaces)
OK | L114 | "Ama Test Channel" | B-C5p-05-library.txt (exact; tabs and line breaks read as spaces)
OK | L114 | "2020" | B-C5p-05-library.txt (exact; tabs and line breaks read as spaces)
OK | L114 | "Video" | B-C5p-05-library.txt (exact; tabs and line breaks read as spaces)
OK | L114 | "Files" | B-C5p-07-source.txt (exact; tabs and line breaks read as spaces)
OK | L114 | "2020-11-09 Ama Test Channel - Market day in Kumasi.mp4 video · 41 bytes" | B-C5p-07-source.txt (exact; tabs and line breaks read as spaces)
OK | L114 | "….webp thumbnail · 26 bytes" | B-C5p-07-source.txt (exact; tabs and line breaks read as spaces)
OK | L114 | "….json platform-metadata · 1 KB" | B-C5p-07-source.txt (exact; tabs and line breaks read as spaces)
OK | L114 | "… - platform-captions - en - platform - modified 2026-12-08 1207.vtt platform-captions · 55 bytes" | B-C5p-07-source.txt (exact; tabs and line breaks read as spaces)
OK | L115 | "Include comments" | B-C5c-failed.txt (exact; tabs and line breaks read as spaces)
OK | L115 | "Capture profile" | B-C5c-failed.txt (exact; tabs and line breaks read as spaces)
OK | L115 | "Include comments" | B-C5c-failed.txt (exact; tabs and line breaks read as spaces)
OK | L115 | "Pseudonymized names need the encrypted pseudonym map, but this project is not encrypted" | B-C5c-failed.txt (exact; tabs and line breaks read as spaces)
OK | L115 | "The profile capture stopped." | B-C5c-failed.txt (exact; tabs and line breaks read as spaces)
OK | L115 | "This project's rules do not allow this capture." | B-C5c-failed.txt (exact; tabs and line breaks read as spaces)
OK | L117 | "1 passed (12.9s)" | B-run-7.log (exact; tabs and line breaks read as spaces)
OK | L119 | "Comments test" | B-C5e-01-downloader-saved.txt
OK | L119 | "Downloader" | B-C5e-01-downloader-saved.txt
OK | L119 | "Capture from the web" | B-r2-C5e-01-project-created.txt (second pass, exact)
OK | L119 | "Profile, channel or playlist link" | B-C5e-02-profile-form.txt
OK | L119 | "Include comments" | B-C5e-02-profile-form.txt
OK | L119 | "Legal basis" | B-C5e-02-profile-form.txt
OK | L119 | "Public task, GDPR Art. 6(1)(e)" | B-r2-C5e-02-profile-form.png looked at: the field holds it
OK | L119 | "Capture profile" | B-C5e-02-profile-form.txt
OK | L119 | "Start" | B-r2-C5e-02b-estimate-with-start.txt (second pass)
OK | L119 | "Comments test (second pass)" | B-r2-C5e-01-downloader-saved.txt
OK | L119 | "Downloader (second pass)" | B-r2-C5e-01-downloader-saved.txt
OK | L119 | "Include comments ticked (second pass)" | B-r2-C5e-02-profile-form.png looked at: box ticked
OK | L119 | "Legal basis filled (second pass)" | B-r2-C5e-02-profile-form.png looked at: "Public task, GDPR Art. 6(1)(e)"
OK | L119 | "Capture profile: "Fake Dancer"" | B-r2-C5e-02b-estimate-with-start.txt
OK | L119 | "1 video; its length is not known." | B-r2-C5e-02b-estimate-with-start.txt
OK | L119 | "Quality" | B-r2-C5e-02b-estimate-with-start.txt
OK | L119 | "Transcribe" | B-r2-C5e-02b-estimate-with-start.txt
OK | L119 | "Disk" | B-r2-C5e-02b-estimate-with-start.txt
OK | L119 | "Time" | B-r2-C5e-02b-estimate-with-start.txt
OK | L119 | "Start (button)" | B-r2-C5e-02b-estimate-with-start.txt
OK | L119 | "Cancel" | B-r2-C5e-02b-estimate-with-start.txt
OK | L119 | "the button's label as "Start"" | B-r2-log.txt ("C5e the estimate's button reads: "Start"")
OK | L119 | "The profile capture finished. (second pass)" | B-r2-C5e-03-finished.txt
OK | L119 | "Finished: 1 new post saved, 0 already in the project, 0 saved in part, 0 not saved. (second pass)" | B-r2-C5e-03-finished.txt
OK | L119 | "The profile capture finished." | B-C5e-03-finished.txt
OK | L119 | "Finished: 1 new post saved, 0 already in the project, 0 saved in part, 0 not saved." | B-C5e-03-finished.txt
OK | L119 | "Files" | B-C5e-06-source.txt
OK | L119 | "… Dance number 1 at the market.mp4.enc video · 51 bytes · encrypted" | B-C5e-06-source.txt
OK | L119 | "….json.enc platform-metadata · 559 bytes · encrypted" | B-C5e-06-source.txt
OK | L119 | "… (2).json.enc platform-comments · 324 bytes · encrypted" | B-C5e-06-source.txt
OK | L124 | "Files" | label of the C5 source panels (B-C5-06e-source.txt); build 26 part a quote of the earlier report
OK | L125 | "Captured: added to the downloaded source." | B-C5v-04-popup-done.txt (exact; tabs and line breaks read as spaces)
OK | L125 | "Captured: saved to your library." | absence claim, as at line 106
OK | L127 | "Load unpacked" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L133 | "1 passed (35.4s)" | B-run-8.log (exact; tabs and line breaks read as spaces)
OK | L133 | "C6 …" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L133 | "Files test" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L133 | "This project holds identifiable information about people" | B-C6-00-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L133 | "Encrypt this project" | B-C6-00-dialog.txt (exact; tabs and line breaks read as spaces)
OK | L133 | "identifiable false, encrypt true disabled false" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L133 | "Save the recovery code" | B-C6-00-recovery.txt (exact; tabs and line breaks read as spaces)
OK | L133 | "I have saved the recovery code" | B-C6-00-recovery.txt (exact; tabs and line breaks read as spaces)
OK | L133 | "Done" | B-C6-00-recovery.txt (exact; tabs and line breaks read as spaces)
OK | L133 | "during the run" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L135 | "Archive paper one" | B-C6-00-folder.txt (exact; tabs and line breaks read as spaces)
OK | L135 | "Archive paper two" | B-C6-00-folder.txt (exact; tabs and line breaks read as spaces)
PROBLEM | L137 | "Import" | Header link pressed at C6 (a); the only match in the named files is inside "Import 1. The import finished." (B-C6-a-report.txt). No C6 file before or of that step holds the link; it appears only on the later Library screens (B-C6-a5-library.txt).
OK | L137 | "Import from" | B-C6-a-source-step.txt (same step, exact)
OK | L137 | "Folder" | B-C6-a-source-step.txt (same step, exact)
OK | L137 | "Folder path" | B-C6-a-source-step.txt (same step, exact)
OK | L137 | "Scan" | B-C6-a-scan.txt (exact; tabs and line breaks read as spaces)
OK | L137 | "Scan results" | B-C6-a-scan.txt (exact; tabs and line breaks read as spaces)
OK | L137 | "Nothing has been imported or changed yet. Scanned: /tmp/ao-e2e-…/zip-folder" | B-C6-a-scan.txt (exact; tabs and line breaks read as spaces)
OK | L137 | "Items" | B-C6-a-scan.txt (exact; tabs and line breaks read as spaces)
OK | L137 | "3" | B-C6-a-scan.txt (exact; tabs and line breaks read as spaces)
OK | L137 | "Likely duplicates" | B-C6-a-scan.txt (exact; tabs and line breaks read as spaces)
OK | L137 | "1" | B-C6-a-scan.txt (exact; tabs and line breaks read as spaces)
OK | L137 | "Already imported" | B-C6-a-scan.txt (exact; tabs and line breaks read as spaces)
OK | L137 | "0" | B-C6-a-scan.txt (exact; tabs and line breaks read as spaces)
OK | L137 | "Unreadable" | B-C6-a-scan.txt (exact; tabs and line breaks read as spaces)
OK | L137 | "0" | B-C6-a-scan.txt (exact; tabs and line breaks read as spaces)
OK | L137 | "Size of the new files 2.2 KB · pdf: 3" | B-C6-a-scan.txt (exact; tabs and line breaks read as spaces)
OK | L137 | "Next" | B-C6-a-scan.txt (exact; tabs and line breaks read as spaces)
OK | L137 | "Next" | B-C6-a-scan.txt (exact; tabs and line breaks read as spaces)
OK | L137 | "OCR scanned PDFs" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L137 | "Start import" | B-C6-a-options.txt (same step, exact)
OK | L137 | "Import 1. The import finished." | B-C6-a-report.txt (exact; tabs and line breaks read as spaces)
OK | L137 | "Created 0" | B-C6-a-report.txt (exact; tabs and line breaks read as spaces)
OK | L137 | "Waiting for review 2" | B-C6-a-report.txt (exact; tabs and line breaks read as spaces)
OK | L137 | "Skipped as duplicates 1" | B-C6-a-report.txt (exact; tabs and line breaks read as spaces)
OK | L137 | "Files copied into the library 2" | B-C6-a-report.txt (exact; tabs and line breaks read as spaces)
OK | L137 | "Files left as links 0" | B-C6-a-report.txt (exact; tabs and line breaks read as spaces)
OK | L137 | "Collections created 1" | B-C6-a-report.txt (exact; tabs and line breaks read as spaces)
OK | L137 | "Open the review queue (2 items)" | B-C6-a-report.txt (exact; tabs and line breaks read as spaces)
OK | L139 | "Back to library" | B-C6-a-report.txt (the screen the button is pressed on, exact)
OK | L140 | "2 sources" | B-C6-a5-library.txt (exact; tabs and line breaks read as spaces)
OK | L140 | "Archive paper one" | B-C6-a5-library.txt (exact; tabs and line breaks read as spaces)
OK | L140 | "Needs review" | B-C6-a5-library.txt (exact; tabs and line breaks read as spaces)
OK | L140 | "Owusu, Ama" | B-C6-a5-library.txt (exact; tabs and line breaks read as spaces)
OK | L140 | "Other" | B-C6-a5-library.txt (exact; tabs and line breaks read as spaces)
OK | L140 | "Archive paper two" | B-C6-a5-library.txt (exact; tabs and line breaks read as spaces)
OK | L140 | "Needs review" | B-C6-a5-library.txt (exact; tabs and line breaks read as spaces)
OK | L140 | "Mensah, Kofi" | B-C6-a5-library.txt (exact; tabs and line breaks read as spaces)
OK | L140 | "Other" | B-C6-a5-library.txt (exact; tabs and line breaks read as spaces)
OK | L140 | "Files" | B-C6-a6-source-1.txt (exact; tabs and line breaks read as spaces)
OK | L140 | "2026-12-08 Owusu - Archive paper one.pdf.enc pdf · 1 KB · encrypted" | B-C6-a6-source-1.txt (exact; tabs and line breaks read as spaces)
OK | L140 | "2026-12-08 Owusu - Archive paper one - ocr-text - ocrmypdf - modified 2026-12-08 1211.txt.enc ocr-text · 26…" | B-C6-a6-source-1.txt (exact; tabs and line breaks read as spaces)
OK | L142 | "Scan results" | B-C6-b-scan.txt (exact; tabs and line breaks read as spaces)
OK | L142 | "Items" | B-C6-b-scan.txt (exact; tabs and line breaks read as spaces)
OK | L142 | "3" | B-C6-b-scan.txt (exact; tabs and line breaks read as spaces)
OK | L142 | "Likely duplicates" | B-C6-b-scan.txt (exact; tabs and line breaks read as spaces)
OK | L142 | "0" | B-C6-b-scan.txt (exact; tabs and line breaks read as spaces)
OK | L142 | "Already imported" | B-C6-b-scan.txt (exact; tabs and line breaks read as spaces)
OK | L142 | "3" | B-C6-b-scan.txt (exact; tabs and line breaks read as spaces)
OK | L142 | "Size of the new files 0 bytes · pdf: 3" | B-C6-b-scan.txt (exact; tabs and line breaks read as spaces)
OK | L142 | "Import 2. The import finished." | B-C6-b-report.txt (exact; tabs and line breaks read as spaces)
OK | L142 | "Created 0" | B-C6-b-report.txt (exact; tabs and line breaks read as spaces)
OK | L142 | "Skipped as duplicates 3" | B-C6-b-report.txt (exact; tabs and line breaks read as spaces)
OK | L142 | "Files copied into the library 0" | B-C6-b-report.txt (exact; tabs and line breaks read as spaces)
OK | L142 | "Files left as links 0" | B-C6-b-report.txt (exact; tabs and line breaks read as spaces)
OK | L142 | "2 sources" | B-C6-b3-library.txt (exact; tabs and line breaks read as spaces)
OK | L144 | "Market notes" | B-C6-c1-dropped.txt (exact; tabs and line breaks read as spaces)
OK | L144 | "Ama Owusu" | fixture author, not a screen claim; the screen shows "Owusu, Ama" (B-C6-c1-dropped.txt)
OK | L144 | "Drop PDFs, EPUBs, images, audio or video here to attach them." | B-C6-c1-dropped.txt (exact; tabs and line breaks read as spaces)
OK | L144 | "Market notes.pdf — Stored; it needs review: Some details could not be confirmed, so the source is in the re…" | B-C6-c1-dropped.txt (exact; tabs and line breaks read as spaces)
OK | L144 | "3 sources" | B-C6-c1-dropped.txt (exact; tabs and line breaks read as spaces)
OK | L144 | "Market notes" | B-C6-c1-dropped.txt (exact; tabs and line breaks read as spaces)
OK | L144 | "Needs review" | B-C6-c1-dropped.txt (exact; tabs and line breaks read as spaces)
OK | L144 | "Owusu, Ama" | B-C6-c1-dropped.txt (exact; tabs and line breaks read as spaces)
OK | L144 | "Other" | B-C6-c1-dropped.txt (exact; tabs and line breaks read as spaces)
OK | L144 | "Files" | B-C6-c3-source.txt (exact; tabs and line breaks read as spaces)
OK | L144 | "2026-12-08 Owusu - Market notes.pdf.enc pdf · 1 KB · encrypted" | B-C6-c3-source.txt (exact; tabs and line breaks read as spaces)
OK | L145 | "Files test" | B-C6-d1-reopened.txt (exact; tabs and line breaks read as spaces)
OK | L145 | "Locked" | B-C6-d1-reopened.txt (exact; tabs and line breaks read as spaces)
OK | L145 | "Files test is locked" | B-C6-d1-reopened.txt (exact; tabs and line breaks read as spaces)
OK | L145 | "This project is encrypted. Enter its passphrase, or the recovery code you saved when it was created, to ope…" | B-C6-d1-reopened.txt (exact; tabs and line breaks read as spaces)
OK | L145 | "Passphrase or recovery code" | B-C6-d1-reopened.txt (exact; tabs and line breaks read as spaces)
OK | L145 | "Unlock" | B-C6-d1-reopened.txt (exact; tabs and line breaks read as spaces)
OK | L145 | "Unlock" | B-C6-d1-reopened.txt (exact; tabs and line breaks read as spaces)
OK | L145 | "3 sources" | B-C6-d2-unlocked.txt (exact; tabs and line breaks read as spaces)
OK | L147 | "Skipped as duplicates 1" | B-C6-a-report.txt (cells separated by TAB); the build 26 comparison rests on rehearsal-b26/B-B5-b2-report.txt
OK | L155 | "You should see" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L157 | "Speech model" | B-C4-04b-transcript-open.txt (exact; tabs and line breaks read as spaces)
OK | L157 | "medium" | B-C4x-00-transcript-open-selected.txt (exact; tabs and line breaks read as spaces)
OK | L157 | "interview-kumasi.m4a — Not added: Record a legal basis for identifiable data before storing it" | B-r2-C4-02a-drop-without-step2.txt (exact; tabs and line breaks read as spaces)
OK | L157 | "0 sources" | B-r2-C4-02a-drop-without-step2.txt (exact; tabs and line breaks read as spaces)
OK | L157 | "Import" | B-r2-C4-02c-saved.txt (exact; tabs and line breaks read as spaces)
OK | L157 | "Bulk import" | B-r2-C4-02b-import-scan-without-step2.txt (exact; tabs and line breaks read as spaces)
OK | L157 | "Import from" | B-r2-C4-02c-saved.txt (exact; tabs and line breaks read as spaces)
OK | L157 | "Folder" | B-r2-C4-02b-import-scan-without-step2.txt (exact; tabs and line breaks read as spaces)
OK | L157 | "Folder path" | B-r2-C4-02b-import-scan-without-step2.txt (exact; tabs and line breaks read as spaces)
OK | L157 | "Scan" | B-r2-C4-02b-import-scan-without-step2.txt (exact; tabs and line breaks read as spaces)
OK | L157 | "The project's rules do not allow this. This project's rules do not allow that. (Record a legal basis for id…" | B-r2-C4-02b-import-scan-without-step2.txt (exact; tabs and line breaks read as spaces)
OK | L157 | "Saved." | B-r2-C4-02c-saved.txt (exact; tabs and line breaks read as spaces)
OK | L157 | "interview-kumasi.m4a — Stored; it needs review: Some details could not be confirmed, so the source is in th…" | B-r2-C4-03-dropped.txt (exact; tabs and line breaks read as spaces)
OK | L157 | "Play the recording and transcribe it" | B-r2-C4-04a-source.txt (exact; tabs and line breaks read as spaces)
OK | L159 | "You should see" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L161 | "… is not installed on this computer. …" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L161 | "Re-transcribe" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L161 | "Transcribing with the … model. This can take several minutes. …" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L161 | "Stop transcribing" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L161 | "Transcribing recordings 5/100" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L161 | "(project) is locked" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L161 | "Passphrase or recovery code" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L161 | "Unlock" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L161 | "Locked" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L161 | "Transcribing recordings …" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L161 | "worker-…" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L161 | "Transcribing recordings 5/100" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L161 | "Transcribing with the … model …" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L161 | "The new transcript is ready … It is shown below." | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L161 | "worker-…" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L161 | "Transcribing recordings" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L161 | "Transcribing recordings" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L163 | "You should see" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L163 | "Transcribing recordings" | B-r2-log.txt (exact; tabs and line breaks read as spaces)
OK | L163 | "may" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L163 | "Back to library" | B-r2-log.txt (exact; tabs and line breaks read as spaces)
OK | L163 | "Re-transcribe" | B-r2-log.txt (exact; tabs and line breaks read as spaces)
OK | L163 | "Transcribing recordings 5/100" | B-C4-07a-unlocked.txt (exact; tabs and line breaks read as spaces)
OK | L163 | "Lock test is locked" | B-r2-C4-05c-locked-1s.txt (exact; tabs and line breaks read as spaces)
OK | L163 | "Passphrase or recovery code" | B-r2-C4-05c-locked-1s.txt (exact; tabs and line breaks read as spaces)
OK | L163 | "Unlock" | B-r2-C4-05c-locked-1s.txt (exact; tabs and line breaks read as spaces)
OK | L163 | "Locked" | B-r2-C4-05c-locked-1s.txt (exact; tabs and line breaks read as spaces)
OK | L163 | "Lock test" | B-r2-C4-05c-locked-1s.txt (exact; tabs and line breaks read as spaces)
OK | L163 | "Transcribing recordings 5/100" | B-C4-07a-unlocked.txt (exact; tabs and line breaks read as spaces)
OK | L163 | "Back to library" | B-log.txt (exact; tabs and line breaks read as spaces)
OK | L163 | "may" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L164 | "the list shows the model it runs with" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L164 | ", and it stays on that model when the transcription has ended" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L164 | "tiny" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L167 | "You should see" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L167 | "Wrong would be" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L171 | "Unlock" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L173 | "Report and undo" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L173 | "Waiting for review 1" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L173 | "Files copied into the library 1" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L173 | "Viewing copies and text recognition" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L173 | "Text recognition of … has not run yet. It runs in the background; …" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L173 | "(project) is locked" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L173 | "worker-…" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L173 | "worker-ocr-…" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L173 | "has not run yet" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L173 | "Files" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L173 | "ocr-text" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L173 | "has not run yet" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L175 | "has not run yet" | B-C3-07b-first-click.txt (exact; tabs and line breaks read as spaces)
OK | L175 | "Close" | B-C3-07d-close-and-title.txt (exact; tabs and line breaks read as spaces)
OK | L175 | "ocr-text" | B-C3-07d-close-and-title.txt (exact; tabs and line breaks read as spaces)
OK | L175 | "has not run yet" | B-C3-07b-first-click.txt (exact; tabs and line breaks read as spaces)
OK | L175 | "Close" | B-C3-07d-close-and-title.txt (exact; tabs and line breaks read as spaces)
OK | L176 | "From time to time press “Close” in the source's panel and click the PDF's title again (clicking the title a…" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L176 | "From time to time click the PDF's title again: each click shows the source as it is now." | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L176 | "You should see" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L176 | "“Close” and a click on the title show" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L176 | "a click on the title shows" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L176 | "Wrong would be" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L176 | "the “has not run yet” line staying for ever after “Close” and a new click on the title" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L176 | "the “has not run yet” line staying for ever however often you click the title" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L177 | "Edit details" | B-C3-07f-editing-after-title-click.txt (exact; tabs and line breaks read as spaces)
OK | L180 | "You should see" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L180 | "Not rehearsed" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L184 | "You should see" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L186 | "Paired with the desktop app (port …)." | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L186 | "No project allows browser capture. Allow it in a project's rules in the desktop app." | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L186 | "Capturing… keep this tab in front until it finishes." | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L186 | "Captured: added to the downloaded source." | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L186 | "Captured: saved to your library." | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L186 | "This project's rules do not allow that." | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L186 | "worker-…" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L186 | "out" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L188 | "AOENC1" | B-C5v-seen-in-tmp.txt (exact; tabs and line breaks read as spaces)
OK | L188 | "....ftyp" | B-C5v-seen-in-tmp.txt (exact; tabs and line breaks read as spaces)
OK | L189 | "Captured: saved to your library." | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L189 | "for a post with a video “Captured: added to the downloaded source." | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L189 | "Captured: saved to your library." | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L189 | "Not rehearsed, from reading the code only: the video itself lies unsealed in a folder “worker-…” while it d…" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L189 | "In the rehearsal, with a made-up video page and a stand-in downloader, …" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L189 | "*Why:*" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L189 | "a real video download" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L196 | "small (fast)" | B-C4x-c-running.txt (exact; tabs and line breaks read as spaces)
OK | L196 | "Transcribing with the tiny model. …" | B-C4x-c-running.txt (exact; tabs and line breaks read as spaces)
OK | L197 | "Transcribing recordings" | B-r2-log.txt (exact; tabs and line breaks read as spaces)
OK | L197 | "5/100" | B-r2-C4-05a-library-running.txt (exact; tabs and line breaks read as spaces)
OK | L197 | "Back to library" | B-r2-log.txt (exact; tabs and line breaks read as spaces)
OK | L197 | "Transcribing recordings" | B-r2-log.txt (exact; tabs and line breaks read as spaces)
OK | L197 | "C4 late" | B-r2-log.txt (exact; tabs and line breaks read as spaces)
OK | L197 | "Back to library" | B-r2-log.txt (exact; tabs and line breaks read as spaces)
OK | L199 | "Version" | B-C4x-c-running.txt (exact; tabs and line breaks read as spaces)
OK | L200 | "Stored; it needs review: Some details could not be confirmed, so the source is in the review queue." | B-C4-03-dropped.txt (exact; tabs and line breaks read as spaces)
OK | L200 | "This project's rules do not allow that." | B-C5-03c-popup-no-basis-after.txt (exact; tabs and line breaks read as spaces)
OK | L201 | "Conflict" | B-C5v-07-source.txt (exact; tabs and line breaks read as spaces)
OK | L201 | "Needs review" | B-C5v-05-library.txt (exact; the list, as the sentence says)
OK | L202 | "Include comments" | B-C5c-failed.txt (exact; tabs and line breaks read as spaces)
OK | L202 | "Pseudonymized names need the encrypted pseudonym map, but this project is not encrypted" | B-C5c-failed.txt (exact; tabs and line breaks read as spaces)
OK | L202 | "This project's rules do not allow this capture." | B-C5c-failed.txt (exact; tabs and line breaks read as spaces)
OK | L208 | "library-service|vite|media_worker|chromium" | a command, not a screen claim
OK | L210 | "(second pass)" | not a screen claim (the report's own wording, a quote of the owner's card or of a log); card text checked in the CARDS part below
OK | L210 | "1 passed (5.0s)" | B-r2-run-1.log (exact; tabs and line breaks read as spaces)
OK | L210 | "1 passed (22.8s)" | B-r2-run-2.log (exact; tabs and line breaks read as spaces)
OK | L210 | "1 passed (7.9s)" | B-r2-run-3.log (exact; tabs and line breaks read as spaces)
OK | L210 | "library-service|vite|media_worker|chromium" | a command, not a screen claim

## CARDS (T1, T2, T5): each "You should see" sentence and each step

OK | T1 steps 1 to 3, 5 to 8 (unchanged) | every quoted label of the owner's steps | found in B-C4-01-dialog.txt, B-C4-01-recovery.txt, B-C4-01-created.txt, B-C4-02-reason-dialog.txt, B-C4-02-saved.txt, B-C4-03-dropped.txt, B-C4-05b-locked.txt; step 2's parenthesis in B-r2-C4-02a/02b; the link of step 8 in B-r2-C4-08a-source.txt
PROBLEM | T1 step 4 (kept unchanged) | "Under “Speech model” check that a model you have installed is shown (the list starts on “medium” if you have installed it, otherwise on the most accurate model you have installed …)" | The first pass supports it (B-C4-04b-transcript-open-selected.txt "tiny (quickest, least accurate)"; B-C4x-00-transcript-open-selected.txt "medium"), but the second pass's walk of the same step shows the list on "medium" with only tiny installed and no "(not installed)" marks (B-r2-C4-04b-transcript-open.txt and .png; B-r2-C4-08b-transcript-rerun.txt "medium (not installed)"). The report keeps the step as unchanged without saying so.
PROBLEM | T1 You should see, step 4 | "the list shows a model you have installed, and no line saying “… is not installed on this computer. …”" | Same contradiction: B-r2-C4-04b-transcript-open.png shows "medium", which that run had not installed. The second half (no such line) holds: absent from B-C4-04b-transcript-open.txt and B-r2-C4-04b-transcript-open.txt.
OK | T1 You should see, step 4, after Re-transcribe | "Transcribing with the … model. This can take several minutes. …" and "Stop transcribing" | B-C4-04c-running.txt
OK | T1 You should see, step 5, sentence 1 | "before you lock, “Transcribing recordings 5/100” (or another number) with a bar may already show at the top of the Library screen." | B-r2-C4-05a-library-running.txt and .png
OK | T1 You should see, step 5, sentence 2 | "The box “(project) is locked” appears at once, with “Passphrase or recovery code” and “Unlock”, and “Locked” stands beside the project's name." | B-C4-05b-locked.txt, B-r2-C4-05b-locked.txt and .png; B-log.txt 75 ms, B-r2-log.txt 70 ms
OK | T1 You should see, step 5, sentence 3 | "For a moment the line “Transcribing recordings …” may still show at the top; within 3 seconds it is gone, and then nothing on the screen speaks of the transcription." | B-r2-C4-05b-locked.txt (line present at once), B-r2-C4-05c-locked-1s/2s/3s.txt and B-C4-05c-locked-3s.txt (absent)
OK | T1 You should see, step 6 | empty file "worker-…" right after the lock, .tmp empty within 3 seconds | B-C4-06a-right-after-lock-tmp.txt (one 0-byte file worker-eb25ae3d-…), B-C4-06b-3s-after-lock-tmp.txt "(empty)"
OK | T1 You should see, step 7 | "within a second or two “Transcribing recordings 5/100” (or another number) appears with a bar" | B-C4-07a-unlocked.txt; B-log.txt "seen 858 ms after Unlock"
OK | T1 You should see, step 8 (changed) | "the list shows the model it runs with, and it stays on that model when the transcription has ended; “Transcribing with the … model …”, and when it ends “The new transcript is ready … It is shown below.”" | B-C4-08b-transcript-rerun-selected.txt, B-C4-08c-done-selected.txt, B-C4-08d-done-3s-selected.txt, B-C4x-a2-ended-selected.txt, B-C4x-a2-ended-5s-selected.txt, B-C4-08b-transcript-rerun.txt, B-C4-08c-done.txt
OK | T1 You should see, normal | .tmp holds a folder "worker-…" with the recording while it runs | B-C4-04c-tmp.txt, B-C4-07b-running-again-tmp.txt
OK | T1 text against the owner's file | only step 8 differs, by ", and it stays on that model when the transcription has ended", as the report says | docs/review/test-build-26.md (compared by script)
OK | T2 steps 1 to 6 (unchanged) | every quoted label of the owner's steps | B-C3-01-dialog.txt, B-C3-01-recovery.txt, B-C3-01-created.txt, B-C3-03-source-step.txt, B-C3-03-review.txt, B-C3-03-options.txt, B-C3-04-library.txt, B-C3-05-locked.txt
OK | T2 step 7 (new text) | "7. Type the passphrase and press “Unlock”. Click the PDF's title. From time to time click the PDF's title again: each click shows the source as it is now." | B-C3-07b-first-click.txt (has "has not run yet"), B-C3-07c-click-again-1.txt (has "ocr-text", no "has not run yet", no "Close" pressed)
OK | T2 You should see, step 3 | "“Report and undo” with “Waiting for review 1” and “Files copied into the library 1”; the reading starts by itself" | B-C3-03-report.txt, B-C3-03-report-at-once-tmp.txt
OK | T2 You should see, step 4 | "Text recognition of … has not run yet. It runs in the background; …" under "Viewing copies and text recognition" | B-C3-04-source.txt
OK | T2 You should see, step 5 | "(project) is locked" at once | B-C3-05-locked.txt "Scan test is locked"; B-log.txt 83 ms
OK | T2 You should see, step 6 | empty file "worker-…" and empty folder "worker-ocr-…", empty within 3 seconds | B-C3-06a-right-after-lock-tmp.txt, B-C3-06b-3s-tmp.txt
OK | T2 You should see, step 7 (changed) | "when it is done, a click on the title shows the panel without the “has not run yet” line, and “Files” has a new line with “ocr-text” in it" | B-C3-07a-1s-after-unlock-tmp.txt, B-C3-07c-click-again-1.txt
OK | T2 Wrong would be (changed) | "the “has not run yet” line staying for ever however often you click the title" | not a screen claim
OK | T2 text against the owner's file | step 7, step 7 of "You should see" and the "Wrong would be" item differ exactly as "Changed from the owner's text" says | docs/review/test-build-26.md (compared by script)
OK | T2 possible addition | "if “Edit details” is open in the panel, a click on the title changes nothing and the words you typed stay in the form" | B-C3-07f-title-field-after-click.txt, B-C3-07f-editing-after-title-click.txt; B-log.txt "title clicked while editing: reads 0"
OK | T5 steps 1 to 6 (unchanged) | every quoted label of the owner's steps, except the one below | B-C5-01-dialog.txt, B-C5-01-recovery.txt, B-C5-02a-before-code.txt, B-C5-03a-browser-dialog.txt, B-C5-03a-browser-saved.txt, B-C5-03c-popup-no-basis-after.txt, B-C5-04b-capturing.txt, B-C5-05a-3s-tmp.txt
PROBLEM | T5 step 3 (unchanged) | "In the app open “Governance and records”" | The label is in no evidence file of step 3 (nor of steps 1 and 2); it is only on the later Library screen B-C5-06c-library.txt. Same finding as L95.
OK | T5 You should see, step 2 | "Paired with the desktop app (port …)." and "No project allows browser capture. Allow it in a project's rules in the desktop app." | B-C5-02d-popup-paired.txt
OK | T5 You should see, step 4 | "Capturing… keep this tab in front until it finishes." | B-C5-04b-capturing.txt, B-C5v-02-capturing.txt
OK | T5 You should see, step 5 | page.html and screenshot.png began with AOENC1 | B-C5-05b-6s-tmp.txt, B-C5v-03-held-3s-tmp.txt (opening them was not tried, and the report says so)
OK | T5 You should see, step 6 (changed) | "for a post with a video “Captured: added to the downloaded source.” (for a picture post “Captured: saved to your library.”), .tmp is empty and the post is in the project's list" | B-C5v-04-popup-done.txt, B-C5-06a-popup-done.txt, B-C5-06b-when-shown-in-library-tmp.txt and B-C5v-05-when-shown-in-library-tmp.txt "(empty)", B-C5-06c-library.txt, B-C5v-05-library.txt
OK | T5 You should see, legal basis | "This project's rules do not allow that." | B-C5-03c-popup-no-basis-after.txt
OK | T5 You should see, unsealed video (changed) | the video lay unsealed in "worker-…" (folder "out") while the capture worked and was gone when the popup said it was done | B-C5v-seen-in-tmp.txt (worker-03b15c1c-…/out/aoTest00001.mp4, starts "....ftyp"), B-C5v-04-right-after-popup-done-tmp.txt "(empty)"
OK | T5 text against the owner's file | step 6 and the "Not rehearsed" sentence differ exactly as the report says | docs/review/test-build-26.md (compared by script)

## Counts

Claims checked: 688. OK: 678. PROBLEM: 10. (L48 and L93 appear both in the first part and in the line-by-line list and are counted once. The T1 step 4 contradiction is counted three times: under L210, card step 4 and "You should see" step 4; the "Governance and records" label of C5 twice: L95 and T5 step 3.)

Verdict: problems. All the first check's problems are now backed by build 27 evidence, but: (1) the second pass's own walk of T1 step 4 shows the "Speech model" list on "medium", a model that run had not installed, with no "(not installed)" marks (B-r2-C4-04b-transcript-open.txt and .png), which contradicts card step 4, its "You should see" line and the report's statement that nothing else differed; (2) two run times of the second pass are misquoted (22.3s for 22.8s, 7.1s for 7.9s); (3) four header links pressed in C5 and C6 ("Governance and records" twice, "Capture from the web", "Import") are in no evidence file of their step, only on Library screens captured later.
