# Rehearsal of cards b24-1 … b24-5 and the build 25 card, in the running app

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/rehearsal` (branch `rehearsal-r25`, made from `r25-join` at d7bc7aa; new, did not exist before). `pnpm install --frozen-lockfile`, then `pnpm setup:py` (the media worker's venv, about 640 MB; the new worktree had none). The app was driven by one spec of my own (`e2e/zz-rehearsal.spec.ts` with `e2e/zz-rehearsal-helpers.ts`), run alone with `nice -n 10 pnpm e2e -- --app-only --trace off --project=chromium zz-rehearsal.spec.ts`, in the foreground. The harness starts the real library service, the real media worker and the built screens in Chromium (1280x720, deviceScaleFactor 1). Speech recognition is the harness's stand-in (`fakeControl`: a fake faster-whisper inside the real worker, which gives three fixed English sentences, "Welcome to the market in Kumasi." etc., and can be held so that a transcription keeps running). The "tiny" speech model is planted by the harness (`installSpeechModel`) where a person would install one from "Optional tools".

Screenshots: `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/rehearsal/<scenario>-<step>.png`. Every quoted sentence below was read from the page (`innerText`) by the script and written to `log-<scenario>.txt` in the same folder.

The recording used everywhere: `interview-kumasi.m4a`, an 8-second 440 Hz tone made with `ffmpeg` (`sine=frequency=440:duration=8`, AAC). The "drop" was done as a real DOM drop on the drop zone (`dragenter`, `dragover`, `drop` with a `text/uri-list` file URL, which is how a Finder drop reaches the page outside the desktop shell); the typed-path way ("Attach files…", "Attach") was also tried and gives the same answer.

---

## S0. The decisive point: a project made with the usual choices, and the ways in

Steps as done:
1. Screen "Choose a library": typed the folder in "Library folder", the name in "New library name", pressed "Create a new library in that folder". (S0-01-chooser.png)
2. Library screen: "New project". Dialog "New project": typed "Usual A" in "Project name"; left the four boxes University IRB, GDPR, HIPAA, Funder DMP unticked; left "This project holds identifiable information about people" ticked. The dialog then says under "Encrypt this project" (ticked and greyed): "Encryption is required. The project holds identifiable information, so its list of pseudonyms must be kept encrypted." Typed the passphrase in "Passphrase" and "Passphrase again", pressed "Create project". (S0-02-newproject-dialog.png)
3. The dialog changes its heading to "Save the recovery code": "Usual A is created and encrypted. This is its recovery code. This is the only time it is shown: the app does not keep a copy." … code … "Copy recovery code" … tick "I have saved the recovery code", "Done". (S0-02-newproject-recovery.png)
4. Dropped the recording on the drop zone ("Drop PDFs, EPUBs, images, audio or video here to attach them."). The line under it, in red: **"interview-kumasi.m4a — Not added: Record a legal basis for identifiable data before storing it"**. The list says "0 sources". (S0-04-drop-usualA.png) The same with "Attach files…", path typed in "File paths, one per line", "Attach". (S0-05-typed-usualA.png)
5. "Import" → "Bulk import", "Import from" "Folder", typed the folder in "Folder path", "Scan". The wizard stays on "Source" and says: **"The project's rules do not allow this. This project's rules do not allow that. (Record a legal basis for identifiable data before storing it)"**. The import cannot go further. (S0-07-import-scan.png)
6. "Governance and records" → link "Fieldwork": it offers participants, sessions and consent records ("Add participant", "Add session", "Add consent record"); nothing there adds a recording to the project or records a legal basis for files. (S0-12-fieldwork.png)
7. Project "Usual B" made the same way. "Governance and records", card "Consent and provenance", click the box "Every identifiable source records its legal basis". At once (before any save) a dialog opens: "Record a reason" — "Setting consent.requireLegalBasis to false loosens the project's rules, so it needs a reason." with fields "Reason" and "Approved by", buttons "Record reason" (off until a reason is typed) and "Cancel". Typed a reason and a name, "Record reason": the box is now unticked. Pressed "Save changes" (no second dialog): "Saved." (S0-13-B-untick-dialog.png, S0-16-B-saved.png) "Back to library", dropped the recording: **"interview-kumasi.m4a — Stored; it needs review: Some details could not be confirmed, so the source is in the review queue."** The list shows "interview-kumasi" with a "Needs review" badge, type "Audio", and the header gains "Review queue (1 waiting)". (S0-17-B-drop.png)
8. Project "Usual C" made the same way. "Governance and records", "View governance.yaml": the text box "governance.yaml" is EMPTY for such a project. Typed `consent:` / `  defaultLegalBasis:` / `    manual-upload: consent`, "Save changes": dialog "Record a reason" — "This change loosens the project's rules, so it needs a reason: consent.defaultLegalBasis is looser than before" — filled, "Record reason", "Saved.". Drop: the same "Stored; it needs review: …" line. (S0-18-C-yaml.png, S0-19b-C-save-dialog.png, S0-21-C-drop.png) This works but needs typing YAML by hand.

Answer: a project made with the usual choices REFUSES a dropped file, with "Not added: Record a legal basis for identifiable data before storing it". The Import wizard refuses too, at "Scan". The shortest way on the screens to a project whose sources are identifiable is step 7 (untick "Every identifiable source records its legal basis", give a reason, "Save changes"). That the source so stored IS identifiable is proved in S1 (it is listed as due for destruction).

DIFFERS FROM THE TRACE: the reason dialog opens when the box is clicked, not when "Save changes" is pressed (trace-b24-cards F1 / due-steps did not know). A file dropped in such a project is "Stored; it needs review: Some details could not be confirmed, so the source is in the review queue.", not "Added as a new source" as all three traces and the b24-3 card say. The Import wizard's refusal comes at "Scan", with a doubled lead sentence ("The project's rules do not allow this. This project's rules do not allow that.").

(S1 to S5 follow below as they are done.)

---

## S1. Destroy raw data (cards b24-3, b24-4) — DONE

Recording: `interview-kumasi.m4a` made with ffmpeg (8 s tone). Transcription: the harness's stand-in speech recognition with the planted "tiny" model (it gives three fixed sentences; the "rare word" used is "Kumasi"; "sunrise" was searched too).

Steps as done (log-S1.txt):
1. "Choose a library", new library; "New project" with the usual choices ("Destroy test", identifiable ticked, no profile, encrypted, passphrase twice, "Create project", "I have saved the recovery code", "Done").
2. The way in found in S0: "Governance and records" → card "Consent and provenance" → click "Every identifiable source records its legal basis" → dialog "Record a reason" ("Setting consent.requireLegalBasis to false loosens the project's rules, so it needs a reason.") → "Reason", "Approved by" → "Record reason" → "Save changes" → "Saved." → "Back to library". (S1-02-allow-dialog.png)
3. Dropped the recording: "interview-kumasi.m4a — Stored; it needs review: Some details could not be confirmed, so the source is in the review queue." List: "interview-kumasi", badge "Needs review", type "Audio". (S1-03-dropped.png)
4. Clicked the title "interview-kumasi". The source panel opens UNDER the list (buttons "Close", "Edit details", "Recheck", link "Play the recording and transcribe it"; heading "interview-kumasi", badge "? Unverified"; "Files": "2026-12-08 Unknown - interview-kumasi.m4a.enc audio · 65 KB · encrypted"). (S1-04-source.png)
5. "Play the recording and transcribe it" → screen "Transcript: interview-kumasi": "Version" "No transcript yet"; section "Transcribe again": "Runs speech recognition on this computer again and adds the result as a new version; earlier versions are kept. …", drop-down "Speech model" (entries "tiny (quickest, least accurate)", "small (fast) (not installed)", "medium (not installed)", "large-v3 (most accurate, slowest) (not installed)"), button "Re-transcribe", and the line "The speech model “medium” is not installed on this computer. Install it from the Optional tools screen." (the drop-down's first choice is "medium"; it must be changed to an installed model). The recording plays (the page's audio element played to 1.4 s of 8 s). (S1-05-transcript-before.png)
6. Chose "tiny", pressed "Re-transcribe". Under a second later: "The new transcript is ready (1 segment is flagged for review). It is shown below." Version "Speech recognition (faster-whisper, model tiny), 12/8/2026, 2:06:36 AM — 1 segment flagged"; segments "Welcome to the market in Kumasi." / "The traders open their stalls before sunrise." ("⚑ Flagged for review: Low confidence") / "Prices are agreed by talking, never written down." each with "Edit". The running state was too short to be seen with the stand-in. (S1-06-transcribing.png, S1-07-transcribed.png)
7. "Back to library", typed "Kumasi" in the box "Search sources" above the list: "1 source", the recording listed. Control: "zzqxv" gives "0 sources". (S1-08-search-before.png, S1-08b-search-control.png)
8. `.tmp` before: empty.
9. "Governance and records", card "Retention and destruction", "Destroy raw data after": typed yesterday (2026-12-07). No reason asked (first date). "Save changes" → "Saved.". Three seconds later the card still says "Due for destruction" / **"Nothing is due for destruction."** (S1-10-after-save.png)
10. "Back to library", "Governance and records" again: "Due for destruction" / **"interview-kumasi (1 file)"**. (S1-11-reopened.png) This also proves the file dropped after step 2 is IDENTIFIABLE.
11. "Destroy raw data". Dialog "Destroy raw data": **"1 raw original will be overwritten and deleted, with the copies in this app's backups. This cannot be undone. Transcripts and other text made from them are kept."**, field "Type destroy to confirm", buttons "Destroy permanently", "Cancel". (S1-12-dialog.png)
12. Typed "destroy", "Destroy permanently". While it works the dialog looks the same (same words, "Destroy permanently" keeps its label; the button is off and the dialog is marked busy). It closed after 0.45 s here (no transcription was running). (S1-13-working-0.png)
13. Afterwards, the card: "Due for destruction" / "Nothing is due for destruction."; under "Destruction certificates" (every word):
    "Destruction certificate destruction-2026-12-08 0206.json.enc"
    "1 file destroyed on 2026-12-08T02:06:47.646Z by root."
    "2026-12-08T02:06:47.646Z — Backups holding them: no listed backup held these files."
    "This certificate matches the project's audit log."
    "Each file was overwritten with zeros and then deleted. This is a best effort: on solid-state drives (SSD), on copy-on-write file systems (such as APFS, Btrfs or ZFS) and in file system snapshots, and wherever cloud sync or backup software outside this app copied the library, earlier copies of the data may still exist. This certificate covers the copies this app manages."
    "Saved as Projects/Destroy test/retention/destruction-2026-12-08 0206.json.enc"
    button "Copy the reading". (S1-14-after-destroy.png) ("root" is the name of the computer's user here; on the Mac it will be the person's researcher name or account name.)
14. `.tmp` after: empty.
15. "Back to library", search "Kumasi": still "1 source"; "sunrise": "1 source". (S1-15-search-after.png)
16. Source panel: the link now reads "Open the transcript". "Files" STILL lists "2026-12-08 Unknown - interview-kumasi.m4a.enc audio · 65 KB · encrypted", the same as before, beside the two transcript files ("… transcript · 257 bytes · encrypted", "… transcript · 616 bytes · encrypted"). The service says that file's status is "destroyed" and it is not on disk. (S1-16-source-after.png)
17. "Open the transcript": **"This source has no recording to play. Its transcript is shown below."**; the transcript version and its three segments are shown; section "Transcribe again" says only **"This source has no recording to transcribe."** (no model choice, no button). No audio element on the page: the recording cannot be played. (S1-17-transcript-after.png)
18. "Edit" on the segment at 0:00, changed the text, "Done": "Save edits as a new version", "Discard edits", "Edits not saved yet.", the segment marked "Edited, not saved". "Save edits as a new version": red **"Your edits were not saved and are still here. Something changed in the meantime. The file this would be made from is no longer there."** (S1-18-edited.png, S1-19-save-edit.png)

DIFFERS FROM THE TRACE: the dropped file is "Stored; it needs review: …", not "Added as a new source" (card b24-3 step 2 says "wait for “Added as a new source”"). The Transcript screen's model drop-down starts on "medium", which is not installed: the person must pick an installed model, or "Re-transcribe" is off. The certificate heading names the certificate FILE ("Destruction certificate destruction-2026-12-08 0206.json.enc"), not the recording. The source panel's "Files" list still shows the destroyed recording as if present. Otherwise the traces were right: the due list does NOT refresh on "Save changes" and does after leaving and reopening; the dialog words; "Nothing is due for destruction."; the transcript is kept and search still finds it; playing is impossible; the edit is refused with the predicted words.

COULD NOT BE DONE HERE: a real speech model (the stand-in answers in under a second and fixed words); the Mac's date picker (the date was typed into the field); the researcher's name in the certificate (here "root").

---

## S2. Lock an encrypted project during a transcription (card b24-1) — DONE (with the stand-in held)

The harness's stand-in speech recognition finishes at once unless it is held; it was held (`holdSpeech`) so the transcription stayed running, and released at the end. Project made as in S1 ("Lock test": usual choices + the way in from S0). log-S2.txt.

1. Source "interview-kumasi" → "Play the recording and transcribe it" → "Speech model" "tiny" → "Re-transcribe". The screen: "Transcribing with the tiny model. This can take several minutes. You can leave this screen: the transcription goes on, and the new version will appear under Version. Re-transcribe is off for this source until it finishes." and a button "Stop transcribing". (S2-01-running.png)
   `.tmp` while it runs:
   ```
   worker-34bc8b3e-…  [folder, mode 700]
   worker-34bc8b3e-…/in  [folder]
   worker-34bc8b3e-…/in/2026-12-08 Unknown - interview-kumasi.m4a  [file, 66842 bytes, mode 600]   (the unsealed working copy)
   worker-34bc8b3e-…/out  [folder]
   ```
2. "Back to library". The header's "Background jobs" area is EMPTY (no "Transcribing recordings" line) for this transcription started on the Transcript screen. (S2-02-library-running.png) (See FAULTS; with the stand-in held no new progress event arrives after the Library screen opens, so a real model may make the line appear at its next progress event: not proved.)
3. "Lock project". The card "Lock test is locked" / "This project is encrypted. Enter its passphrase, or the recovery code you saved when it was created, to open it on this computer." / "Passphrase or recovery code" / "Unlock" appeared 0.1 s after the press. The project list shows "Lock test" with "Locked". (S2-03-locked.png)
4. `.tmp` right after the lock: **empty** (no folder, and no empty placeholder file either: it was already gone when listed). Also empty 3 s and 8 s later. The held transcription was stopped (the stand-in reported no run waiting).
5. While locked, the browser "back" to the Transcript screen shows: "Transcript" / **"This project is locked, so its transcript and recording are not shown. Unlock it in the library, then choose Try again."** / "Try again". (S2-04-transcript-while-locked.png) (The Mac app's window has no back button as far as known; this was reached by the browser's history.)
6. "Back to library", typed the passphrase in "Passphrase or recovery code", "Unlock". The list comes back, and 1 s later the header shows **"Transcribing recordings 5/100"** with a bar: the transcription started again BY ITSELF (it reached the speech stand-in 1.1 s after the unlock). (S2-05-unlocked.png, S2-06-library-rerun.png)
   `.tmp` while it runs again: the SAME folder name `worker-34bc8b3e-…` with `in/2026-12-08 Unknown - interview-kumasi.m4a` (66842 bytes) and `out` — the working copy is back while the job runs, as designed.
7. Source panel: link "Play the recording and transcribe it" (no transcript yet). Transcript screen: "No transcript yet"; the drop-down has gone back to its first choice, so the line "The speech model “medium” is not installed on this computer. Install it from the Optional tools screen." shows, and under it "Transcribing with the tiny model. This can take several minutes. …" with "Stop transcribing". (S2-08-transcript-rerun.png)
8. Released the stand-in: "The new transcript is ready (1 segment is flagged for review). It is shown below." and the version "Speech recognition (faster-whisper, model tiny), 12/8/2026, 2:09:41 AM — 1 segment flagged". `.tmp` afterwards: empty. (S2-09-transcript-finished.png)

The short sentence "The project was locked before the transcription could finish, so nothing was saved. It runs again when the project is unlocked." was NOT seen at any time (the rerun had started before the Transcript screen was opened).

DIFFERS FROM THE TRACE: no empty file `worker-<id>` was seen after the lock (gone within the time it took to list, about 0.1 s; trace said it may stay a few seconds). The Library's "Background jobs" showed nothing while the first run went on (trace-build25 §1 said "Transcribing recordings {n}/100" shows). After the unlock the line "Transcribing recordings 5/100" does show. The card's claim "While the project is locked, the job shows …" is wrong, as the trace said.

COULD NOT BE DONE HERE: a real speech model and a recording of minutes (the stand-in was held instead); Finder and Command-Shift-Period (`.tmp` was listed by the script); the Mac window's back control.

---

## S4. Destroy raw data while a transcription runs (build 25 card) — DONE (stand-in held)

Project "Destroy running" (usual choices + the way in). "Destroy raw data after" set to yesterday and saved FIRST; then the transcription was started and held; then Governance. log-S4.txt.

1. Library header before: "Background jobs" empty (as in S2). (S4-02-library-before.png) `.tmp`: `worker-d46085d9-…` folder with `in/2026-12-08 Unknown - interview-kumasi.m4a` (66842 bytes) and `out`.
2. "Governance and records": "Due for destruction" / "interview-kumasi (1 file)" (the screen had been left and reopened after saving). "Destroy raw data" → the same dialog words as S1, "destroy", "Destroy permanently". (S4-03-dialog.png)
3. The dialog stayed 0.33 s (first run) and 0.45 s (second run), unchanged in its words. (S4-04-working-0.png)
4. `.tmp` during it (second run, watched with a file watcher, not by polling): the folder was renamed to `worker-22f33213-…-5bfe641f-…` (folder) and an EMPTY FILE `worker-22f33213-…` (0 bytes) put in its place; both were gone about 0.2 s later. Then, for a few milliseconds, the app's own transaction files (`txn-….json`, `txn-….orig-0`, `txn-….orig-1`) and a `trash-…` file of 66896 bytes (the sealed `.enc` original being overwritten) appeared and went. Right after the dialog closed `.tmp` was empty, and 4.5 s later too.
5. The card: "Nothing is due for destruction." and the new certificate (same wording as S1: "Destruction certificate destruction-2026-12-08 0209.json.enc", "1 file destroyed on 2026-12-08T02:09:59.381Z by root.", backups line, "This certificate matches the project's audit log.", the best-effort note, "Saved as …", "Copy the reading"). Nothing on the screen mentions a stopped transcription. (S4-05-after.png)
6. Library header after: "Background jobs" empty. (S4-06-library-after.png)
7. Source panel: **there is NO link to the Transcript screen any more** ("Play the recording and transcribe it" is gone, and there is no "Open the transcript" since no transcript was saved). "Files" still lists "2026-12-08 Unknown - interview-kumasi.m4a.enc audio · 65 KB · encrypted". (S4-07-source-after.png)
8. Only by opening the Transcript screen's address directly (the browser's history; a person on the Mac cannot): "Transcript: interview-kumasi" / "This source has no recording to play. Its transcript is shown below." / "Version" "No transcript yet" / "Transcribe again" / "This source has no recording to transcribe." The sentence "The transcription was stopped before it finished. Nothing was saved." is NOT shown. (S4-09-transcript-by-address.png)

DIFFERS FROM THE TRACE: the person cannot reach the Transcript screen after this destruction (no link on the source page), so the three sentences the trace lists are not reachable by clicks; they are what the screen says when reached by its address. The dialog did not stay about 6 s: it closed in under half a second (the stand-in stops at once when cancelled; a real model stops between segments, so this may be longer on the Mac). The "Background jobs" area showed nothing before or after (see S2).

COULD NOT BE DONE HERE: a real speech model (how long the dialog stays with a real one); Finder.

---

## S3. Lock during a scan reading (card b24-2) — DONE for the scan reading; viewing copy NOT done

Scanned PDF: made with the repository's own fixture builder (`tests/fixtures/generate.mjs` `buildScanPdf(40)`: 40 pages, each one picture, no text; title "A scanned book"), put alone in a folder. OCR here is the real `ocrmypdf` in the worker's venv with the system's `tesseract`. log-S3.txt.

This scenario used the trace's other way to make a project accept files: "New project", "Scan test", **untick "This project holds identifiable information about people"**, "Encrypt this project" stays ticked (now changeable), passphrase twice, "Create project", "I have saved the recovery code", "Done". It accepts the import without any Governance change.

1. Library header link "Import" → "Bulk import", "Import from" "Folder", "Folder path" typed, "Scan" → "Scan results" → "Next" → "Review" → "Next" → "Options". Under "After import" the box is labelled **"OCR scanned PDFs"** and is ticked by default (next to it "Transcribe audio and video", unticked). Under "Files": "Copy into the library" / "Link in place" "Not available: this project keeps its files encrypted, so they are always copied." (S3-02-options.png)
2. "Start import" → "Report and undo": "Import 1. The import finished." "Created 0", "Waiting for review 1", "Files copied into the library 1", "Files left as links 0", "Open the review queue (1 item)". (S3-03-report.png) Nothing else was pressed: the reading started by itself. `.tmp` at once:
   ```
   worker-830d44e2-…/in/2026-12-08 Unknown - A scanned book.pdf  [file, 7185 bytes]   (unsealed working copy)
   worker-830d44e2-…/out/.work-…/ocrmypdf.io.…  [folders]
   worker-ocr-398a9a41-…  [empty folder]
   ```
3. "Back to library": "Background jobs" empty. Clicked "A scanned book": section **"Viewing copies and text recognition"**: "Text recognition of 2026-12-08 Unknown - A scanned book.pdf.enc has not run yet. It runs in the background; if the media helper is not running, it waits until it is running." "Files": "… A scanned book.pdf.enc pdf · 7 KB · encrypted". (S3-04-source-before-lock.png)
4. "Lock project": the card "Scan test is locked" appeared 0.08 s later. (S3-05-locked.png) `.tmp` right after: `worker-830d44e2-…` folder holding only an EMPTY folder `out` (the `in` folder with the PDF was gone), and the empty folder `worker-ocr-398a9a41-…`. 3 s later: `.tmp` empty.
5. "Passphrase or recovery code", "Unlock". 1 s later `.tmp` holds a NEW `worker-c21a1d6b-…` with `in/… A scanned book.pdf` (7185 bytes) and a new `worker-ocr-2e7b1f36-…`: the reading started again by itself. "Background jobs" stays empty. The source panel shows the same "Text recognition of … has not run yet. …" line. (S3-06-source-after-unlock.png)
6. About 7 s after the unlock (reopening the source by clicking its title again; the panel does not refresh itself) the section is gone and "Files" has a new line "2026-12-08 Unknown - A scanned book - ocr-text - ocrmypdf - modified 2026-12-08 0212.txt.enc ocr-text · 39 bytes · encrypted". `.tmp` empty. (S3-07-source-done.png)

DIFFERS FROM THE TRACE: right after the lock the work folder `worker-<id>` was still there as a FOLDER (holding an empty `out`), not an empty file; the PDF copy was already gone; all gone within 3 s. The import ends with "Waiting for review 1" rather than "Created". Otherwise as traced (no button to start, the "has not run yet" line is the only sign, restart by itself after unlock, new folder names, the result appears under "Files" as "ocr-text").

COULD NOT BE DONE HERE: the video's viewing copy (needs "Camera or phone folder" with a fieldwork session, or a video carrying GPS; not attempted for time); a long real scan on the Mac (here 40 small pages took about 7 s, so the lock had to be pressed within seconds of the import ending).

---

## S5. Save a page with the browser extension into an encrypted project (card b24-5) — DONE with stand-ins

The built extension (`apps/browser-extension`, `node scripts/build.mjs`) was loaded into a second headless Chromium, as the extension's own e2e suite does; the "toolbar button" was pressed through the DevTools protocol. The page was the repository's synthetic Instagram post (`tests/fixtures/pages/instagram-post.html`, served at `https://www.instagram.com/p/C0FAKEPOST1/` by the extension suite's fixture server). The downloader is the harness's fake yt-dlp/gallery-dl, held so the capture stayed running. Project "Web test" made with the usual choices (identifiable, encrypted). log-S5.txt.

1. App, Library header link "Browser extension", button "Show a pairing code". The screen: "Port 40307", "A pairing code is showing. It is valid for 5 minutes.", "Pairing code" "337911", "Valid for 4:59", and the button is now "Show a new code". (S5-01-pairing-code.png)
2. Extension popup before pairing: "Pair with the desktop app" / "In Alexandrine Oxiana, with your library open, choose “Browser extension” at the top of the window, then “Show a pairing code”. It shows a port number and a 6-digit code." / "Port" / "Pairing code" / "Pair". Typed both, "Pair": "Paired with the desktop app (port 40307). Unpair" / "No project allows browser capture. Allow it in a project's rules in the desktop app." / "Pairing done. Choose a project below." (S5-02-popup-pair.png, S5-03-popup-paired.png) The app's screen then says "The code was used: chrome-extension://… was paired, …" and lists it under "Paired browsers" with "Revoke". (S5-04-app-after-pair.png)
3. With the default rules the popup on the post says only: "No project allows browser capture. Allow it in a project's rules in the desktop app."
4. "Governance and records", card "Capture methods", box "Browser capture: pages and posts saved with the browser extension": the click opens "Record a reason" — "Allowing “Browser capture: pages and posts saved with the browser extension” loosens the project's rules, so it needs a reason." → filled → "Record reason" → "Save changes" (no second dialog). Popup now: "Project" "Web test", box "Also download media with the downloader", "This project's rules do not allow the downloader, so media downloads and profile capture are off.", "Capture this page", "Capture profile as I scroll". (S5-05-tick-browser-dialog.png)
5. Box "Downloader: videos and posts saved from their links on the Capture screen": the same kind of reason dialog ("Allowing “Downloader: …” loosens …"), then "Save changes". The popup's downloader sentence goes away. (S5-06-tick-downloader-dialog.png)
6. Pressed "Capture this page" now (identifiable project, no default legal basis): the popup ends with **"This project's rules do not allow that."** (no word about a legal basis).
7. Field "Default legal basis for captures from the web (recorded with each capture that gives none)": typed "Public task, GDPR Art. 6(1)(e)", Enter: "Record a reason" — "Setting the default legal basis for captures from the web to “Public task, GDPR Art. 6(1)(e)” loosens the project's rules, so it needs a reason." → filled → "Save changes". (S5-07-legal-basis-dialog.png)
8. "Capture this page": popup "Capturing… keep this tab in front until it finishes." `.tmp` 3 s later and while the download was held:
   ```
   capture-2eb89a77-…                       [folder, empty]   (the downloader's)
   capture-32056418-…/page.html             [file, 2448 bytes, mode 600]  first 32 bytes 414f454e433101a2536dece1743280f53f772f95e1460f23f9b6de374ac51f84
   capture-32056418-…/screenshot.png        [file, 317743 bytes, mode 600] first 32 bytes 414f454e433101a2536dece1743280f53f772f95e146befda2f4a38a1e2aea39
   worker-94261805-…/.work-…                [folder, empty]
   worker-94261805-…/out                    [folder, empty]
   ```
   Both files start with "AOENC1" (41 4f 45 4e 43 31), the app's sealed-file header, not a PNG or HTML header: they are sealed. The worker's `out` was empty because the fake downloader was held before it wrote anything.
9. Released: popup "Captured: saved to your library."; `.tmp` empty. The Library lists the post "Morning light over the estuary. Notes on tide levels to follow. #fieldwork #tides", "Fieldnotes Example", "2026", "Social post". (S5-09-library-after.png)

DIFFERS FROM THE TRACE: the trace's three conditions were right (Browser capture, Downloader, and a default legal basis for an identifiable project), and each tick asks for a reason at the click, not at "Save changes". Without the legal basis the popup's words are only "This project's rules do not allow that." The pairing screen's first button is "Show a pairing code" and then reads "Show a new code".

COULD NOT BE DONE HERE: a real platform page and a real video download (so no partly-downloaded video was seen in `worker-…/out`; the trace says it is plain while it downloads: not rehearsed); installing the extension in a real browser ("Load unpacked"); Finder; how macOS shows a sealed file.

---

## Also noted: where the library's folder path is shown (S6)

Library screen header: "Switch library" → screen "Choose a library": the library's name "Rehearsal library", under it its folder path ("/tmp/ao-e2e-…/libraries/Rehearsal library"), and "Open". Below: "Another library", "Library folder", "Open library", "Suggested: /root/Alexandrine Oxiana Use this folder", "New library name", "Create a new library in that folder". Pressing "Open" returns to the library, and the encrypted project is then LOCKED ("Path test is locked", "Passphrase or recovery code", "Unlock"): switching closes the library. (S6-02-chooser.png, S6-03-reopened.png) No other screen showed the path.

---

## CARDS

General notes for every card: the library's folder is shown only on "Choose a library" (Library screen, "Switch library"); going there closes the library and locks every encrypted project, so read it BEFORE starting a card, then press "Open" under the library and unlock the project. In Finder open that folder and press Command-Shift-Period to see the hidden folder `.tmp` (not rehearsed: Finder). The pictures below are from a browser on Linux; the Mac app shows the same words.

### b24-1 Lock an encrypted project during a transcription

Needs: a speech model installed from "Optional tools" (not rehearsed: a stand-in model was planted). A recording of a few minutes (rehearsed with an 8-second one and a held stand-in).

1. Library screen: "New project". Type a name in "Project name". Leave "University IRB", "GDPR", "HIPAA", "Funder DMP" unticked. Leave "This project holds identifiable information about people" ticked ("Encrypt this project" is then ticked and greyed). Type a passphrase in "Passphrase" and "Passphrase again". "Create project". Tick "I have saved the recovery code", "Done".
2. "Governance and records". In the box "Consent and provenance" click "Every identifiable source records its legal basis". A box "Record a reason" opens: type a reason in "Reason" and your name in "Approved by", press "Record reason". Press "Save changes" at the bottom and wait for "Saved.". Press "Back to library". (Without this the recording is refused with "Not added: Record a legal basis for identifiable data before storing it".)
3. Drop the recording on "Drop PDFs, EPUBs, images, audio or video here to attach them." Wait for "{file} — Stored; it needs review: Some details could not be confirmed, so the source is in the review queue."
4. Click the recording's title in the list. Click "Play the recording and transcribe it". On "Transcript: …", under "Speech model" choose the model you installed (the list starts on "medium"), press "Re-transcribe". You should see "Transcribing with the … model. This can take several minutes. …" and "Stop transcribing".
5. Press "Back to library", then "Lock project". You should see at once the box "{project} is locked" with "Passphrase or recovery code" and "Unlock", and "Locked" beside the project's name.
6. Look in `.tmp` (not rehearsed in Finder; rehearsed by listing). You should see no folder `worker-…` holding your recording; here `.tmp` was empty right after the lock and stayed empty. (While the transcription ran, before the lock, there WAS a folder `worker-…` with `in/<your recording>`: that is normal while it runs.)
7. While locked nothing on screen speaks of the transcription. (The sentence "The project was locked before the transcription could finish …" is not shown while locked; it was not seen at all here.)
8. Type the passphrase in "Passphrase or recovery code", press "Unlock". You should see, within a second or two, "Transcribing recordings 5/100" (or another number) with a bar at the top of the Library screen: the transcription started again by itself. While it runs `.tmp` again holds `worker-…` with `in/<your recording>`; that is normal.
9. Click the recording's title, "Play the recording and transcribe it": "Transcribing with the … model …". When it ends: "The new transcript is ready … It is shown below." and the transcript.
You should see: the lock answers at once; `.tmp` holds nothing of yours while locked; after unlocking the transcription starts again by itself and gives a transcript. Wrong would be: a folder with your recording in `.tmp` while the project is locked; no "Transcribing recordings" after the unlock; a lock that hangs.
(Not rehearsed: real model, minutes-long recording, Finder.)

### b24-2 Lock during a scan reading

Needs: a scanned PDF with no text (rehearsed with 40 picture-only pages; it was read in about 7 seconds, so use a long scan). The viewing copy of a video was NOT rehearsed; leave that half out.

1. Library screen: "New project", a name, the four profile boxes unticked, UNTICK "This project holds identifiable information about people", leave "Encrypt this project" ticked, passphrase twice, "Create project", "I have saved the recovery code", "Done". (No Governance change is needed for such a project.)
2. Put the scanned PDF alone in a folder. Library screen: "Import". Under "Import from" choose "Folder", type the folder's path in "Folder path", press "Scan", then "Next", "Next". On "Options" check that "OCR scanned PDFs" (under "After import") is ticked. Press "Start import". You should see "Report and undo" with "Waiting for review 1" and "Files copied into the library 1". Nothing else needs starting.
3. Press "Back to library" at once, click the PDF's title. You should see under "Viewing copies and text recognition": "Text recognition of … has not run yet. It runs in the background; …". This line is the only sign that the reading is still going on.
4. While that line shows, press "Lock project". You should see "{project} is locked" at once.
5. Look in `.tmp`. You should see no file of your PDF. For a moment a folder `worker-…` with an empty folder `out`, and an empty folder `worker-ocr-…`, may be there; within 3 seconds `.tmp` was empty.
6. Type the passphrase, "Unlock". The reading starts again by itself (a new `worker-…` folder with `in/<your PDF>` appears in `.tmp` while it runs; normal). Click the PDF's title: the same "has not run yet" line. Click the title again from time to time (the panel does not refresh itself): when it is done the line is gone and "Files" shows a new line "… ocr-text … · encrypted".
You should see: lock at once; nothing of your PDF in `.tmp` while locked; after unlock the reading finishes by itself and an "ocr-text" file appears. Wrong would be: your PDF in `.tmp` while locked; the "has not run yet" line forever; a "did not finish" line.
(Not rehearsed: Finder; the video viewing copy.)

### b24-3 Destroy raw data: what goes and what stays

1. "New project" with the usual choices (as b24-1 step 1). Then the Governance change of b24-1 step 2 (untick "Every identifiable source records its legal basis", reason, "Save changes").
2. Drop a short recording; wait for "… — Stored; it needs review: …". Click its title, "Play the recording and transcribe it", choose an installed "Speech model", "Re-transcribe". Wait for "The new transcript is ready …". Note a rare word of the transcript.
3. "Back to library". Type the word in the "Search sources" box above the list. You should see the recording listed ("1 source").
4. "Governance and records", box "Retention and destruction", "Destroy raw data after": yesterday's date. "Save changes", wait for "Saved." (No reason is asked.) The box still says "Nothing is due for destruction." — that is expected.
5. "Back to library", "Governance and records" again. Under "Due for destruction" you should see "{title} (1 file)".
6. "Destroy raw data". Read the box: "1 raw original will be overwritten and deleted, with the copies in this app's backups. This cannot be undone. Transcripts and other text made from them are kept." Type destroy in "Type destroy to confirm", press "Destroy permanently". The box shows no progress; it closed in under a second here.
7. You should see "Nothing is due for destruction." and a new entry under "Destruction certificates" (card b24-4).
8. "Back to library", search the rare word again: the recording is still found. Click its title: the link now reads "Open the transcript". (The "Files" list still shows the recording's file name and size: see FAULTS.) Press "Open the transcript".
You should see: "This source has no recording to play. Its transcript is shown below.", the transcript, and under "Transcribe again" only "This source has no recording to transcribe." There is no player. If you edit a segment and press "Save edits as a new version": "Your edits were not saved and are still here. Something changed in the meantime. The file this would be made from is no longer there." Wrong would be: nothing listed under "Due for destruction" after reopening; the recording still plays; search no longer finds it.

### b24-4 The destruction certificate

1. Right after b24-3 step 6, stay on the Governance screen and look under "Destruction certificates".
You should see, in this order: "Destruction certificate destruction-{date} {time}.json.enc" (the certificate's own file name, not the recording's); "1 file destroyed on {date and time in UTC} by {your name}."; "{same time} — Backups holding them: no listed backup held these files." (if no backup holds them); "This certificate matches the project's audit log."; "Each file was overwritten with zeros and then deleted. This is a best effort: …"; "Saved as Projects/{project}/retention/destruction-….json.enc"; a button "Copy the reading". Wrong would be: no entry; "0 files"; "This certificate is not confirmed by the project's audit log."
(The name after "by" was "root" here, the computer's user; on the Mac: not rehearsed.)

### b24-5 Save a page with the browser extension into an encrypted project

Needs: the extension installed in the browser (not rehearsed: "Load unpacked"); the "Video downloader" tool from "Optional tools" for a real video (not rehearsed).

1. "New project" with the usual choices (b24-1 step 1).
2. Library screen: "Browser extension", "Show a pairing code". Note "Port" and "Pairing code". In the browser, click the extension's button: "Pair with the desktop app"; type both, "Pair". You should see "Paired with the desktop app (port …)." and "No project allows browser capture. Allow it in a project's rules in the desktop app."
3. "Governance and records", box "Capture methods": click "Browser capture: pages and posts saved with the browser extension" — "Record a reason" opens: reason, name, "Record reason". Click "Downloader: videos and posts saved from their links on the Capture screen" — the same. In "Default legal basis for captures from the web (recorded with each capture that gives none)" type a basis (e.g. "Public task, GDPR Art. 6(1)(e)") and press Enter — the same box. Press "Save changes", wait for "Saved.". (Without the legal basis the extension says only "This project's rules do not allow that.")
4. Open ONE post's page (Instagram post, YouTube video or TikTok) in the browser. Click the extension's button: "Project" shows the project, "Also download media with the downloader" ticked. Press "Capture this page", keep the tab in front. You should see "Capturing… keep this tab in front until it finishes."
5. While it runs, look in `.tmp`: two folders `capture-…` (one holds `page.html` and `screenshot.png`, the other may be empty) and a folder `worker-…`. Try to open `page.html` and `screenshot.png`: they must not open as a page or picture (here they began with the letters "AOENC1", the app's seal). (Not rehearsed: what a partly-downloaded video in `worker-…/out` looks like; the trace says it is plain while it downloads.)
6. When the popup says "Captured: saved to your library." `.tmp` is empty and the post is in the project's list.
Wrong would be: `screenshot.png` opens as a picture or `page.html` as readable text.

### Build 25: destroy raw data while a transcription runs

Needs as b24-3. Rehearsed with a held stand-in.

1. Steps 1–2 of b24-3 (project, Governance change, drop the recording) WITHOUT transcribing.
2. "Governance and records", "Destroy raw data after": yesterday; "Save changes"; "Back to library".
3. Click the recording's title, "Play the recording and transcribe it", choose an installed "Speech model", "Re-transcribe". You should see "Transcribing with the … model …" and "Stop transcribing". (Look in `.tmp`: a folder `worker-…` with `in/<your recording>`; normal while it runs.)
4. "Back to library" ("Background jobs" at the top may show nothing for it: see FAULTS), "Governance and records". Under "Due for destruction": "{title} (1 file)". "Destroy raw data", type destroy, "Destroy permanently". The box shows no progress; here it closed in under half a second (with a real model it may take a few seconds: not rehearsed).
5. You should see "Nothing is due for destruction." and a new certificate (as b24-4). Nothing on screen says a transcription was stopped.
6. `.tmp`: during the destruction the folder was renamed `worker-…-…` and an empty file `worker-…` put in its place; both were gone within a fraction of a second, and `.tmp` was empty afterwards. You will most likely see only an empty `.tmp`.
7. "Back to library", click the recording's title. You should see NO link "Play the recording and transcribe it" or "Open the transcript" any more (nothing was saved and the recording is gone), so the Transcript screen cannot be opened from here. (Reached by its address only: "This source has no recording to play. Its transcript is shown below.", "No transcript yet", "This source has no recording to transcribe.", and NOT "The transcription was stopped before it finished. Nothing was saved.")
Wrong would be: a transcript appears afterwards; `.tmp` still holds `worker-…` with your recording a minute later; an error.

---

## FAULTS MET

- A project made with the usual choices refuses every file ("Not added: Record a legal basis for identifiable data before storing it"; the Import wizard refuses at "Scan"), and no screen field sets a basis for files; the only ways are unticking the rule or typing YAML. (S0-04-drop-usualA.png, S0-07-import-scan.png)
- The Import wizard's refusal repeats itself: "The project's rules do not allow this. This project's rules do not allow that. (Record a legal basis …)". (S0-07-import-scan.png)
- A dropped recording always lands "Stored; it needs review: Some details could not be confirmed, so the source is in the review queue." with a "Needs review" badge; confusing for a plain recording. (S1-03-dropped.png)
- The Transcript screen's "Speech model" list starts on "medium", which is not installed, and comes back to it each time the screen is opened, with the line "The speech model “medium” is not installed …" even while another model is transcribing. (S1-05-transcript-before.png, S2-08-transcript-rerun.png)
- After "Save changes" with a past retention date the "Due for destruction" list still says "Nothing is due for destruction." until the screen is left and reopened. (S1-10-after-save.png, S1-11-reopened.png)
- After a destruction the source panel's "Files" list still shows the destroyed recording with its size ("… .m4a.enc audio · 65 KB · encrypted"), as if it were there. (S1-16-source-after.png, S4-07-source-after.png)
- The destruction certificate's heading names the certificate file ("Destruction certificate destruction-2026-12-08 0206.json.enc"), not what was destroyed. (S1-14-after-destroy.png)
- A transcription started from the Transcript screen did not appear under "Background jobs" on the Library screen (before a lock, before a destruction), although a rerun after unlock did ("Transcribing recordings 5/100"). (S2-02-library-running.png, S4-02-library-before.png; may be an effect of the held stand-in sending no further progress.)
- After a destruction that stopped a transcription, the source has no link to its Transcript screen at all. (S4-07-source-after.png)
- Without a default legal basis the extension says only "This project's rules do not allow that." although Browser capture and Downloader are allowed; nothing names the missing legal basis. (log-S5.txt)
- "Switch library" then "Open" locks every encrypted project; the folder path is shown nowhere else. (S6-02-chooser.png, S6-03-reopened.png)
- A tall empty band appears between the header and the content on the Library screen in some states (after a drop refusal, when locked). (S0-04-drop-usualA.png, S2-03-locked.png)

---

Clean-up: the spec and helper files were removed by name; `git status --short` in the worktree is empty; the worktree is left in place (with its `node_modules`, the worker venv, `packages/ui/dist` and `apps/browser-extension/dist`, all ignored by git). No process of mine was left running (the vitest processes seen at the end belong to the other agent).
