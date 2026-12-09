# Build 29: what to test, and everything I need from you, in one file

Written 9 December, 3:19 am US Central.

**Build 29 was requested on 9 December at 2:48 am US Central and is NOT YET CONFIRMED.** I cannot see GitHub's build pages from where I work. So G1 comes first: go on only when “Desktop (macOS)”, one of the two runs named "Build request 29: …", has a green tick. Build 29 holds everything build 28 held, so it is the build for every test here.

**If you started with the file for build 28:** everything you answered stays valid, and every card of that file can be done with build 29, word for word. What is new here: G1 asks for two lines from the build's page (step 5) and says what to do if one particular step is red (step 4); and there is one new card, T7 (“Hide from this list”).

**If build 29's Mac run is not green,** build 28 is still the build to test, with the file for build 28 (`docs/review/test-build-28.md`); for that I still need the colour of the two runs named "Build request 28: …".

**Where to get it:** open https://github.com/MaquisChat/AlexandrineOxiana/actions?query=branch%3Aclaude%2Fpdf-reader-highlights , click the run named "Build request 29: …", scroll down to "Artifacts". Part 1 walks you through it.

**How to answer:** reply in the chat with the code and a few words, for example `G1 both green`, `T2 ok`, `T4 wrong: the box stayed open`, `O3 fine`. Short is enough. (The same items are on the checks page, https://claude.ai/artifact/PFZWn9U748GFvVeRJcTCNT , where you can tick the answers instead. Use whichever you like; I read both.)

**The order that helps most:**

1. **Part 1: get build 29** (3 steps, about 13 minutes).
2. **Part 2: seven tests** of what builds 24 to 29 changed (about 85 minutes in all). Each was done step by step in the running app before it was written down, and the words in quotes are read from the screen. T1, T3, T4 and T6 were walked again in the running app of build 29 and did what their cards say; T7 is new and was walked there too, and a second agent compared every quoted word with what the screen showed. T2 and T5 were not walked again (nothing they touch changed since build 28).
3. **Part 3: older tests**, if you have time. These were written before I began rehearsing tests in the running app, so a step may not match what you see. If one does not, tell me and move on.
4. **Part 4: what you have already answered** (nothing to do).

**One thing to know before you add any file to a new project.** A project made with the usual choices refuses every file you add yourself (a fault I found; you decided how it is mended, decision 41: a field for a default legal basis; the mend is not in build 29 yet). Until that is mended, do this once in each new project:

> Open “Governance and records”. In the box “Consent and provenance” click “Every identifiable source records its legal basis”. A box “Record a reason” opens: type a reason, type your name under “Approved by”, press “Record reason”. Press “Save changes” at the bottom, wait for “Saved.”, then press “Back to library”. (Without this step a file you drop is refused with “Not added: Record a legal basis for identifiable data before storing it”, and the Import's “Scan” says “This project's rules do not allow that. (Record a legal basis for identifiable data before storing it)”. That is a fault I found in the rehearsal; you have decided how it is mended (decision 41), and the mend is not in build 29 yet.)

**What build 29 changes that you can see:** under “Files” in a source's panel, a right click on a destroyed file's line offers “Hide from this list”; the line goes, one grey line says how many destroyed files are not listed, and “List again” brings them back (test T7). The audit log records both. **Under the hood in build 29:** the voice filter's library (onnxruntime, used to find speech in a recording) can report usage to Microsoft's servers; the app's worker now switches that off before the library is loaded, in every way the worker is started, and the build itself checks this on the Mac in two ways (G1, step 5). And the packaged worker holds a new helper that runs one transcription in a process of its own, so that the app can stop it at once; build 29 only checks that the helper works, and build 30 will use it.

**What build 28 changed that you can see:** under “Files” in a source's panel, the line of a destroyed file now ends with its kind, “destroyed on” and the date, for example “audio · destroyed on Dec 8, 2026”, and gives no size any more (tests T3 and T6; the first word is the file's kind as the list already wrote it, so a recording reads “audio”, not “Recording” as in the example I showed you with the question); on the Transcript screen “Re-transcribe” stays grey for a moment, until the app knows which speech models are installed (test T1); the line “Transcribing recordings” shows whenever the Library screen opens during a transcription and goes with the lock (tests T1 and T6); the Import's “Scan” says its refusal once (test T1, step 2); the browser extension names what is missing when the project's rules refuse a capture (test T5). **Under the hood:** in an encrypted project a transcript no longer passes through plain files on its way from the speech model to the app (rehearsed with a stand-in model, so your T1 is the first run with a real one); after a destruction that also removes the texts made from a recording, the search's own log is emptied; a failed overwrite of a leftover working folder is tried again; a Bulk import's scan folder goes when the project is locked. Build 27's change to how a destruction overwrites a file is in build 28 too and could only be tested on Linux: tests T3 and T6 are its first run on a Mac, so if a destruction fails or says something new, please tell me at once. **What I am doing meanwhile:** the next round of work (each transcription in its own helper process, and the right-click “Hide from this list” for a destroyed file's line), which needs no answer from you now. Nothing in this file waits for my work.

**Known and open:** one gap is listed and not mended in build 29 (FR-868). If a project is locked at the very moment the app is removing a leftover working folder, on a disk that refuses to move that folder aside (mostly Windows or a network share), that folder's place can be left unguarded. A Mac's own disk does not do this, so none of the tests here can meet it. It will be mended before any Windows build. Three small faults met in the rehearsal are listed too, and none loses anything: on the Library and Transcript screens a tall empty band can stand above the list or under the player (you will meet it in T1, T2 and T6); when a video has a viewing copy, the box “Destroy raw data” says “1 raw original” although the viewing copy is destroyed too; and on a slow start “Re-transcribe” can stay grey for up to 20 seconds with nothing saying why. Two more places are listed and being mended now (FR-875, FR-876), where a helper program could contact an outside address on its own: the speech library asking the site Hugging Face for a model file that is missing on your disk, and one helper's look for its own updates. Neither carries any of your files or words; like any request, it would show the address your computer has on the internet. And the small points of the new menu are listed as FR-883 (they are named in T7).

---

## Part 1: get build 29

### G1. The two build runs on GitHub are green (about 5 min)

*Why:* Build 29 counts as ready to test only when its Mac app is known to exist. I cannot see GitHub's build pages, so this check comes first, and nothing after it can be done until “Desktop (macOS)” is green. Build 29 also runs a new check for the first time on a Mac: it proves that the voice filter's library sends no usage reports to Microsoft. I have not seen the page that shows its result, so step 5 describes it loosely.

1. In your browser open https://github.com/MaquisChat/AlexandrineOxiana/actions?query=branch%3Aclaude%2Fpdf-reader-highlights
2. Find the two runs named "Build request 29: …" near the top of the list: one is "CI", the other "Desktop (macOS)".
3. Look at the mark in front of each name (green tick, red cross or a spinning circle). Go on to the next card only when "Desktop (macOS)" has a green tick.
4. If "Desktop (macOS)" has a red cross: click it and read the name of the step with the red cross. If that step is "Packaged worker smoke test", do NOT re-run: tell me that name (the new check failed, and that is a fact I need; the app is still under "Artifacts" on that page). If it is any other step, or the run never started, press "Re-run jobs", then "Re-run failed jobs", and look again about 25 minutes later.
5. Click the run "Desktop (macOS)". On its page, below the picture of the jobs, is a box with sizes and checksums. In it, find the line that begins "telemetry:" and the line that begins "one-job:" and copy both to me. If you cannot find them, say so and go on.

**You should see:** Both runs named "Build request 29: …" have a green tick, above all "Desktop (macOS)", which makes the Mac app; and the run's page has one line beginning "telemetry:" and one beginning "one-job:".

**Answer with one of:** Both green / One or both red / Still running / I cannot find them

### G2. Download the Mac app and the browser extension (about 5 min)

*Why:* This is the first time you see whether the download is something a person can open without help.

1. On the page of a green "Build request 29: …" run, scroll down to "Artifacts".
2. Click the Mac app file (its name begins "alexandrine-oxiana-macos-apple-silicon") and let it download.
3. Click the browser extension file beside it and let it download too.
4. In the Finder open each downloaded file. Count how many times you had to unzip each one.

**You should see:** The app file opens to the app after unzipping. Note it if you had to unzip the extension twice.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

### G3. The app opens for the first time (about 3 min)

*Why:* If the app does not start, no other check can be done.

1. Drag the app into your Applications folder, then open it. If the Mac asks whether you are sure, allow it.
2. Wait for the first screen.
3. If you are asked to "Choose a library", choose a folder on your Mac's own disk and go on.

**You should see:** The app opens to the library screen, with your projects listed on the left under "Projects", and no error window.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

---

## Part 2: seven tests of what builds 24 to 29 changed

You need: a recording of a few minutes, a long scanned PDF with no text in it (a hundred pages or more), a speech model installed in the app, and for T5 the browser extension from Part 1 and the page of one post that has a video.

### T1. Lock an encrypted project during a transcription (about 15 min)

*Why:* Build 24: locking a project now stops its transcription and removes the job's unsealed working copy at once; the transcription starts again by itself after the unlock. Rehearsed in the running app with a stand-in speech model. Not rehearsed: a real speech model, a recording of several minutes, Finder. Build 27: the “Speech model” list stays on the model of a transcription that has ended (rehearsed). Build 28: the line “Transcribing recordings” shows whenever the Library screen is open during a transcription and goes with the lock; “Re-transcribe” stays grey until the app knows which models are installed, at most 20 seconds (rehearsed). Build 28 also changed how an encrypted project's transcript travels from the speech model to the app; that was rehearsed with a stand-in model, so your run is the first with a real model: if a transcription fails or its transcript looks wrong, please tell me at once.

1. On the Library screen press “New project”. Type a name. Leave “University IRB”, “GDPR”, “HIPAA” and “Funder DMP” unticked, and leave “This project holds identifiable information about people” ticked (“Encrypt this project” is then ticked and grey). Type a passphrase twice, press “Create project”, tick “I have saved the recovery code”, press “Done”.
2. Open “Governance and records”. In the box “Consent and provenance” click “Every identifiable source records its legal basis”. A box “Record a reason” opens: type a reason, type your name under “Approved by”, press “Record reason”. Press “Save changes” at the bottom, wait for “Saved.”, then press “Back to library”. (Without this step a file you drop is refused with “Not added: Record a legal basis for identifiable data before storing it”, and the Import's “Scan” says “This project's rules do not allow that. (Record a legal basis for identifiable data before storing it)”. That is a fault I found in the rehearsal; you have decided how it is mended (decision 41), and the mend is not in build 29 yet.)
3. Drop a recording of a few minutes on “Drop PDFs, EPUBs, images, audio or video here to attach them.” Wait for the line “… — Stored; it needs review: Some details could not be confirmed, so the source is in the review queue.”
4. Click the recording's title in the list, then “Play the recording and transcribe it”. Look at the list “Speech model”: check that a model you have installed is shown (the list starts on “medium” if you have installed it, otherwise on the most accurate model you have installed; a model that is not installed has “(not installed)” after its name) (Not rehearsed with “large-v3” installed.). Right after the screen opens the list may show “medium” for a moment, with no “(not installed)” after any name, and “Re-transcribe” is grey: wait until the list shows a model you have installed and “Re-transcribe” can be pressed. Then press “Re-transcribe”.
5. While it transcribes, press “Back to library”, then “Lock project”.
6. If you want to see it yourself: look into the library's hidden folder .tmp in Finder now.
7. Type the passphrase into “Passphrase or recovery code” and press “Unlock”. Watch the top of the Library screen.
8. Click the recording's title, then “Play the recording and transcribe it”, and wait until it has finished.

**You should see:** Step 4: the list shows a model you have installed, and (except in the rare case below) no line saying “… is not installed on this computer. …”; after “Re-transcribe”: “Transcribing with the … model. This can take several minutes. …” and a button “Stop transcribing”. Rare, and made in the rehearsal only by holding the app back (a known small fault, listed): if the app has not learnt within 20 seconds which models are installed, “Re-transcribe” comes on with the list on “medium”; pressed then, it transcribes nothing and says in red “The speech model “medium” is not installed on this computer, so nothing was transcribed with it. Install it from the Optional tools screen.”; the red line goes by itself once the app has learnt which models are installed (the list then shows your model); choosing your model by hand before that does not remove it. Step 5: before you lock, “Transcribing recordings 0/100” (or another number) with a bar shows at the top of the Library screen. The box “(project) is locked” appears at once, with “Passphrase or recovery code” and “Unlock”, and “Locked” stands beside the project's name. The line “Transcribing recordings …” goes at once (in the rehearsal at the same moment as the box appeared), and then nothing on the screen speaks of the transcription. Step 6: .tmp holds no folder with your recording in it (in the rehearsal an empty file “worker-…” stayed for a moment right after the lock, and .tmp was empty within 3 seconds). Step 7: within a second or two “Transcribing recordings 5/100” (or another number) appears with a bar: the transcription has started again by itself. Step 8: the list shows the model it runs with, and it stays on that model when the transcription has ended; “Transcribing with the … model …”, and when it ends “The new transcript is ready … It is shown below.” with the transcript. Normal, not a fault: while a transcription runs (before the lock, and again after the unlock) .tmp holds a folder “worker-…” with your recording in it. Wrong would be: a lock that hangs; a folder holding your recording in .tmp while the project is locked; “Transcribing recordings” still showing a few seconds after the lock; no “Transcribing recordings” after the unlock.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

### T2. Lock during a scan reading (about 15 min)

*Why:* Build 24: a lock also stops the text recognition of a scan and removes its working copy. Rehearsed with a 40-page scan, which was read in about 7 seconds: use a long scan and be quick. Not rehearsed: Finder, and the viewing copy of a video (that half of the old card is left out). Build 27: a click on the title of the source whose panel is open shows the source as it is now (rehearsed).

1. On the Library screen press “New project”. Type a name, leave the four boxes “University IRB”, “GDPR”, “HIPAA”, “Funder DMP” unticked, and UNTICK “This project holds identifiable information about people”. Leave “Encrypt this project” ticked. Type a passphrase twice, press “Create project”, tick “I have saved the recovery code”, press “Done”. (Such a project takes files with no change on the Governance screen.)
2. Put a long scanned PDF that has no text in it (a hundred pages or more) alone in a folder.
3. On the Library screen press “Import”. Under “Import from” choose “Folder”, type the folder's path into “Folder path”, press “Scan”, then “Next”, then “Next”. On “Options”, under “After import”, see that “OCR scanned PDFs” is ticked. Press “Start import”.
4. Press “Back to library” at once and click the PDF's title.
5. While the line of step 4 still shows, press “Lock project”.
6. If you want to see it yourself: look into .tmp in Finder a few seconds later.
7. Type the passphrase and press “Unlock”. Click the PDF's title. From time to time click the PDF's title again: each click shows the source as it is now.

**You should see:** Step 3: “Report and undo” with “Waiting for review 1” and “Files copied into the library 1”; the reading starts by itself. Step 4: under “Viewing copies and text recognition”: “Text recognition of … has not run yet. It runs in the background; …”. This line is the only sign that the reading is still going on. Step 5: “(project) is locked” appears at once. Step 6: .tmp holds no file of your PDF (in the rehearsal an empty file “worker-…” and an empty folder “worker-ocr-…” stayed for a moment, and .tmp was empty within 3 seconds). Step 7: the reading starts again by itself; when it is done, a click on the title shows the panel without the “has not run yet” line, and “Files” has a new line with “ocr-text” in it. Wrong would be: your PDF in .tmp while the project is locked; the “has not run yet” line staying for ever however often you click the title.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

### T3. Destroy raw data: what goes and what stays (about 15 min)

*Why:* Build 24: destroying a recording removes it, keeps its transcript, and the search still finds the transcript's words. Rehearsed in the running app with a stand-in speech model. Not rehearsed: a real speech model, the Mac's date picker (the date was typed). Build 27 changed how a destruction overwrites a file: it now checks that the file is still the one it looked at. That could only be tested on Linux, so your run of this card is the first on a Mac. If a destruction fails or says something new, please tell me at once. Build 28: under “Files” a destroyed file's line says so, with the date and without a size (rehearsed; not rehearsed: the date on a computer in another time zone than the rehearsal's).

1. Make a project and change its one rule exactly as in steps 1 and 2 of the first card of this section.
2. Drop a short recording and wait for “… — Stored; it needs review: …”. Click its title, then “Play the recording and transcribe it”, choose an installed “Speech model”, press “Re-transcribe” and wait for “The new transcript is ready …”. Note a rare word of the transcript.
3. Press “Back to library”. Type the word into “Search sources” above the list.
4. Open “Governance and records”. In the box “Retention and destruction” set “Destroy raw data after” to yesterday's date. Press “Save changes” and wait for “Saved.”.
5. Press “Back to library”, then open “Governance and records” again.
6. Press “Destroy raw data”. Read the box, type destroy into “Type destroy to confirm”, press “Destroy permanently”.
7. Press “Back to library”. Search for the word again. Click the recording's title, then “Open the transcript”.
8. Press “Edit” on one segment, change a word, press “Done”, then “Save edits as a new version”. Then press “Discard edits” and “Back to library”.

**You should see:** Step 3: “1 source”, your recording. Step 4: no reason is asked, and right after “Saved.”, without leaving the screen, “Due for destruction” lists “(title) (1 file)”. Step 5: under “Due for destruction”: still “(title) (1 file)”. Step 6: the box says “1 raw original will be overwritten and deleted, with the copies in this app's backups. This cannot be undone. Transcripts and other text made from them are kept.”; it shows no progress and closed in under a second in the rehearsal; then “Nothing is due for destruction.” and a new entry under “Destruction certificates” (the next card). Step 7: the search still finds the recording; the Transcript screen says “This source has no recording to play. Its transcript is shown below.”, shows the transcript, and under “Transcribe again” only “This source has no recording to transcribe.”; there is no player. Step 8: “Your edits were not saved and are still here. Something changed in the meantime. The file this would be made from is no longer there.” (whether a kept transcript should stay editable is decision 40). “Discard edits” brings back the kept text; without it, “Back to library” does not leave the screen and only adds, in red, “You have edits that are not saved. Save them as a new version or discard them first.” Step 7 also: in the source's “Files” list the recording's line ends with “audio · destroyed on ” and then the day of the destruction, written like “Dec 8, 2026”, with no size; the transcript's lines still give their size and “encrypted”. Wrong would be: nothing under “Due for destruction” at step 4 or at step 5; the recording still plays; the search no longer finds the transcript; the recording's line under “Files” still giving a size.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

### T4. The destruction certificate (about 3 min)

*Why:* Every destruction writes a certificate; this card is what the screen shows of it. Rehearsed in the running app. Not rehearsed: which name your Mac puts after “by”.

1. Do this during the card before: right after its step 6 and before its step 7, stay on the Governance screen and look at the newest entry under “Destruction certificates”.

**You should see:** In this order: “Destruction certificate destruction-(date) (time).json.enc” (the certificate's own file name, not the recording's); “1 file destroyed on (a date and time written like 2026-12-08T02:06:47.646Z) by (a name).”; “(the same time) — Backups holding them: no listed backup held these files.” (when no backup holds them); “This certificate matches the project's audit log.” (for a moment, under half a second in the rehearsal, this line is missing or reads “Checking…” first); a note beginning “Each file was overwritten with zeros and then deleted. This is a best effort”; “Saved as Projects/(project)/retention/destruction-….json.enc”; and a button “Copy the reading”. The screen gives the number of files, not their names. In the rehearsal the name after “by” was the computer's user; please tell me which name your Mac shows. Wrong would be: no new entry; “0 files”; the line “This certificate is not confirmed by the project's audit log.”; “Checking…” that stays.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

### T5. Save a page with a video post into an encrypted project (about 15 min)

*Why:* Build 24: a page saved with the browser extension into an encrypted project is sealed while it is being stored. Rehearsed with the built extension in a scripted browser, a made-up Instagram post and a stand-in downloader. Not rehearsed: installing the extension in your own browser, a real platform page, a real video download, Finder. Build 28: when the project's rules refuse a capture, the extension names what is missing (rehearsed).

1. On the Library screen press “New project”. Type a name. Leave “University IRB”, “GDPR”, “HIPAA” and “Funder DMP” unticked, and leave “This project holds identifiable information about people” ticked (“Encrypt this project” is then ticked and grey). Type a passphrase twice, press “Create project”, tick “I have saved the recovery code”, press “Done”.
2. On the Library screen click “Browser extension”, then “Show a pairing code”. Note the port and the 6-digit code. In your browser click the extension's button; under “Pair with the desktop app” type both and press “Pair”.
3. In the app press “Back to library”, then open “Governance and records”, box “Capture methods”. Three changes, each followed by “Save changes” and a wait for “Saved.”: (1) click “Browser capture: pages and posts saved with the browser extension”: a box “Record a reason” opens; type a reason and your name, press “Record reason”; (2) click “Downloader: videos and posts saved from their links on the Capture screen”: the same box; (3) into “Default legal basis for captures from the web (recorded with each capture that gives none)” type a basis, for example “Public task, GDPR Art. 6(1)(e)”, and press Enter: the same box once more.
4. In the browser open the page of ONE post that has a video (an Instagram post, a YouTube video or a TikTok). Click the extension's button. See that “Project” shows your project and “Also download media with the downloader” is ticked. Press “Capture this page” and keep the tab in front.
5. While it says “Capturing…”, look into .tmp in Finder: open the folder “capture-…” that holds page.html and screenshot.png, and try to open both files.
6. Wait until the popup has finished.

**You should see:** Step 2: “Paired with the desktop app (port …).” and, until step 3 is done, “No project allows browser capture. Allow it in a project's rules in the desktop app.” Step 4: “Capturing… keep this tab in front until it finishes.” Step 5: screenshot.png does not open as a picture and page.html does not open as a readable page (in the rehearsal both began with the letters AOENC1, the app's seal). Step 6: for a post with a video “Captured: added to the downloaded source.” (for a picture post “Captured: saved to your library.”), .tmp is empty and the post is in the project's list. If you leave out the legal basis in step 3, the extension says “This project's rules do not allow that. (Record a legal basis for identifiable data before storing it)”. In the rehearsal, with a made-up video page and a stand-in downloader, the video itself lay unsealed in a folder “worker-…” (in its folder “out”) while the capture worked, and was gone when the popup said it was done. Wrong would be: screenshot.png opens as a picture, or page.html as readable text.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

### T6. Build 25: destroy raw data while a transcription runs (about 12 min)

*Why:* Build 25: destroying a recording now stops the transcription that is running on it and overwrites that job's working copy. Rehearsed in the running app with a stand-in speech model. Not rehearsed: a real speech model (the box may then stay for a few seconds), a recording of several minutes (a short sound was used and the transcription was held), Finder. Build 27 changed how a destruction overwrites a file (see the card “Destroy raw data: what goes and what stays”); your run of this card is among the first on a Mac. Build 28: “Transcribing recordings” shows whenever the Library screen opens during a transcription, and the destroyed recording's line under “Files” says so (rehearsed).

1. Make a project and change its one rule exactly as in steps 1 and 2 of the first card of this section. Drop a recording of a few minutes and wait for “… — Stored; it needs review: …”. Do not transcribe it yet.
2. Open “Governance and records”. In “Retention and destruction” set “Destroy raw data after” to yesterday's date, press “Save changes”, wait for “Saved.”, press “Back to library”.
3. Click the recording's title, then “Play the recording and transcribe it”, choose an installed “Speech model”, press “Re-transcribe”.
4. While it transcribes, press “Back to library”, then open “Governance and records”. Press “Destroy raw data”, type destroy, press “Destroy permanently”.
5. If you want to see it yourself: look into .tmp in Finder.
6. Press “Back to library” and click the recording's title. Look again a few minutes later (in the rehearsal: one minute later).

**You should see:** Step 2: right after “Saved.”, “Due for destruction” already lists “(title) (1 file)”. Step 3: “Transcribing with the … model …” and “Stop transcribing”. Step 4: at the top of the Library screen “Transcribing recordings 0/100” (or another number) with a bar shows (in the rehearsal it showed both when “Back to library” was pressed at once after “Re-transcribe” and when it was pressed two seconds later); under “Due for destruction”: “(title) (1 file)”; the box shows no progress and closed in under half a second in the rehearsal; then “Nothing is due for destruction.” and a new certificate as in the card before. Nothing on the screen says that a transcription was stopped. Step 5: .tmp is empty. Step 6: the line “Transcribing recordings” is gone; the source has neither “Play the recording and transcribe it” nor “Open the transcript”: the recording is gone and no transcript was saved, and none appears later. Its “Files” list shows the recording's line ending with “audio · destroyed on ” and then the day of the destruction, written like “Dec 8, 2026”, with no size. Wrong would be: no “Transcribing recordings” at step 4; a transcript appears afterwards; a folder “worker-…” holding your recording is still in .tmp a minute later; an error.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

### T7. Build 29: take a destroyed file's line off the list (about 8 min)

*Why:* Build 29: in a source's panel, the line of a destroyed file under “Files” can be taken off the list with a right click, and listed again with one button. Rehearsed in the running app on Linux, in a scripted browser, with a mouse's right click: on the recording destroyed in the card “Destroy raw data: what goes and what stays”, on a video whose viewing copy was destroyed with it (two lines), on a line destroyed during a transcription, after leaving the source, after quitting and reopening the app, and with the project locked. Not rehearsed: a Mac; the Mac's Control-click and the two-finger click on a trackpad; the Mac's own menu, which may open where the app's does not; where the app's menu opens when you click far to the right on the line. The menu opens only by a right click, as you chose: in the rehearsal the keyboard could not reach it (no line under “Files” takes the keyboard's place, and the menu key opened nothing).

1. Do this right after the card “Destroy raw data: what goes and what stays”, in the same project; you are on the Library screen. Click the recording's title. Under “Files” find the recording's line, the one that ends with “audio · destroyed on ” and the date.
2. Right-click that line (on a Mac: click with two fingers on the trackpad, or hold Control and click). Read the small menu that opens. If no menu of the app opens, tell me which way of clicking you tried: neither could be tried in the rehearsal.
3. Press Escape. Then right-click the line again.
4. Click “Hide from this list”.
5. Right-click one of the transcript's lines (they end with “encrypted”).
6. Press “Governance and records”, then “Back to library”, and click the recording's title again.
7. Quit the app with Command-Q and open it again. Where it says the project is locked, type the passphrase into “Passphrase or recovery code” and press “Unlock”. Click the recording's title. (In the rehearsal the app came back on the locked project; what your Mac shows first after a restart is the card “Quit the app, open it again”.)
8. Press “Governance and records” and look at the newest entry under “Destruction certificates”. Then click “Audit log” and look at the newest lines. Press “Back to library” and click the recording's title.
9. Press “List again”. Then right-click the recording's line once more, and press Escape.

**You should see:** Step 2: a small menu with one button, “Hide from this list”, just under the line at its left edge, over the start of the next lines. Step 3: Escape closes it. Step 4: within a moment the recording's line is gone, the transcript's lines stay as they were, and under the list one grey line says “1 destroyed file is not listed.” with a button “List again”. Step 5: no menu of the app opens (your Mac may show its own menu; that could not be tried). Steps 6 and 7: the line is still not listed, and “1 destroyed file is not listed.” is still there. Step 8: the certificate reads exactly as in the card “The destruction certificate”; among the newest lines of the audit log is one with “store” and “asset.hide-row” (in the rehearsal it was the fourth from the top, under a line with “key.unlock” and two lines about a backup). Step 9: the line that ends with “audio · destroyed on ” and the date is back and the grey line is gone; the right click offers “Hide from this list” again. Not a step, but good to know: in a source with two destroyed lines (a video destroyed together with its viewing copy), hiding both leaves the list under “Files” empty, and the grey line says “2 destroyed files are not listed.”. Wrong would be: a menu of the app on a transcript's line; the line back after step 6 or step 7 without “List again”; the certificate changed; an error window or a red line. Small things you may notice, all listed and none losing anything (FR-883): the menu opens under the line, not where you click; nothing marks a destroyed line as one that answers a right click; after Escape the keyboard's place is the page as a whole, not the line; the audit log names the two actions only by their codes (“asset.hide-row”, and “asset.show-row” for “List again”); and if the project is locked from elsewhere while the menu is open, “Hide from this list” hides nothing and the screen goes to the unlock box without a sentence (after unlocking, the line is still listed).

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

---

## Part 3: older tests, if you have time

Written before 7 December from reading the code, not from doing the steps in the running app. If a step does not match what you see, say so and skip it: that is useful to me too. Remember the box at the top before you add a file to a new project.

### The basics Phase 2 stands on

#### O1. Capture one real YouTube video (about 5 min)

*Why:* Only a real video from the real YouTube shows whether capturing works on your Mac.

1. In the library select your test project, then click "Capture from the web".
2. Under "Capture links", paste the address of one short YouTube video into "Links, one per line".
3. Press "Capture links".
4. Go back to the library and wait until the video appears among the project's sources.

**You should see:** The video appears in the project. Open it: it plays inside the app, and its picture is clear (larger and sharper than in earlier builds).

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

#### O2. Transcribe that video (about 5 min)

*Why:* Transcription is the other half of Phase 2 and has never been seen working on a real Mac.

1. Capture a second short video as before, or start from "Capture profile" in the next check.
2. When the capture box shows "Transcribe each video on this Mac …", tick it before you press "Start". For a single video you can instead open its source and press "Play the recording and transcribe it".
3. Watch the progress line: first "measuring…", then a time left.
4. When it is done, open the source and press "Open the transcript".

**You should see:** The progress line says "measuring…" and then gives a time left that looks sensible. The transcript opens with the words of the video, and the recording plays beside it.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

#### O3. Capture one whole small channel (about 9 min)

*Why:* Whole channels are the main new thing of the last builds, and only a real one proves it.

1. Click "Capture from the web", and scroll to "Capture profile".
2. Paste the address of a small real YouTube channel (about 3 to 6 videos) into "Profile, channel or playlist link" and press "Capture profile".
3. Read the estimate. Choose "Up to 720p" and tick the transcription box.
4. Press "Start" and watch the progress line move until the videos are in the library.

**You should see:** An estimate appears first (number of videos, disk space, time). After "Start", the progress line moves, and each video ends up in the project.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

#### O4. Quit in the middle, open again, "Resume downloads" (about 4 min)

*Why:* It shows that a stopped download is not lost and does not restart by itself.

1. Start another channel capture, or a longer one, as in the previous check.
2. While it is still downloading, quit the app (Command-Q).
3. Open the app again and go to the library.
4. Read what the library says about the capture, then press "Resume downloads".

**You should see:** The library says the capture "…was interrupted…" and nothing is downloading. After "Resume downloads" the downloading carries on.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

#### O5. Save one page with the browser extension (about 5 min)

*Why:* A page saved from your own browser has never been tried on a real Mac.

1. In the app click "Browser extension" and press "Show a pairing code". Keep the page open.
2. Install the extension in your browser (Chrome, Edge or Firefox). Open its popup, type the "Port" and the six digits of "Pairing code", and press "Pair".
3. Open an ordinary web page in that browser, open the extension's popup and press "Capture this page".
4. In the app open your test project and look for the new source.

**You should see:** The extension says it is paired, and the page you saved appears as a new source in the project you chose.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

#### O6. Capture a profile or channel a second time (about 3 min)

*Why:* A second run must find only what is new and must not copy what is already there.

1. Click "Capture from the web" and "Capture profile".
2. Paste the same channel address as before and press "Capture profile" again.

**You should see:** The estimate says that the videos already in the project are not downloaded again. If nothing new was added, it reads "Nothing new to download: every video listed is already in this project."

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

### Reading and finding

#### O7. Open a PDF and highlight some text (about 5 min)

*Why:* Reading and marking text is the daily work of the app.

1. Use a source that has a PDF (or attach one with "Choose files…" on the library screen).
2. Press "Read the PDF".
3. Select a few words with the mouse. A small toolbar "Highlight the selected text" should appear under them.
4. Press "Highlight", or choose a colour such as "Highlight in Yellow".
5. Zoom in a long way (past 200%) and look at the text.

**You should see:** The selected words get a coloured highlight, the toolbar goes away, and the highlight is still there when you scroll away and back. The text stays sharp when zoomed.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

#### O8. Find and acquire with a few of your own references (about 5 min)

*Why:* It decides whether the app really finds the right PDF for your own references.

1. On the library screen click "Find and acquire".
2. Add 3 to 5 of your own references, or use "Check everything I have".
3. For each one look at "Where to get it" and press one of its offers, for example "Open in my browser", "Get through my library" or "Get through my library in my own browser".
4. Look at the queue and at what the app holds for each reference.

**You should see:** Each reference ends with a PDF added, or with a plain sentence saying why not. At least one PDF is the right file for its reference.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

### What the latest builds changed

#### O9. Unplug the disk the library is on, then plug it back (about 5 min)

*Why:* A pulled disk used to leave the app confused; now it should say so and recover on its own.

1. Put a test library on an external disk ("Choose a library" on first start, or "Switch library" on the library screen) and open a project.
2. With the app open, unplug the disk (eject it first if the Mac insists, or pull it).
3. Within ten seconds look at the top of the screen for a notice about the library's folder.
4. Plug the disk back in and wait.

**You should see:** A notice says "The folder your library is kept in cannot be found." and nothing is saved meanwhile. After you plug the disk in, the library opens again by itself, on the screen you were on.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

#### O10. Withdraw a consent, and read its date (about 3 min)

*Why:* The date must say plainly that it is in UTC, so that nobody mistakes it for the local day.

1. Do this in the evening (US Central), in a test project.
2. On the library screen click "Governance and records", then "Fieldwork".
3. Under the consents, press "Withdraw" on a test consent (add one first if there is none), then press "Withdraw consent" in the box that opens.
4. Read the words that replace the buttons.

**You should see:** It reads "Withdrawn on", then the date, then the word UTC, for example "Withdrawn on 2026-12-04 UTC" (a day ahead of your own day in the evening).

**Answer with one of:** It ends with UTC / It shows a date without UTC / No label appeared / I could not try this

#### O11. Add a PDF and read the name it is given (about 3 min)

*Why:* The name of an added file carries the day and the time, and must say which clock it uses.

1. Do this in the evening (US Central).
2. On the library screen select your test project and a source that already has a PDF.
3. Press "Choose files…" (or drop a PDF on the box) and add another PDF.
4. Look at the label or file name of the new file.

**You should see:** The label carries the day and time and ends with UTC, for example "pdf added 2026-12-04 0215 UTC" for a file added at 8:15 pm US Central on 3 December.

**Answer with one of:** It ends with UTC / It shows a date without UTC / No label appeared / I could not try this

#### O12. "Back up now" (about 2 min)

*Why:* A backup is the way back if anything goes wrong, so it has to work.

1. On the library screen click "Governance and records", then "Governance".
2. Find "Back up now" and press it.
3. Read what the screen says about the backup.

**You should see:** The button shows "Backing up…" and then a sentence says that a backup was made. The state of the backups is written in sentences, not codes.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

### Quitting and starting again

#### O13. Quit the app, open it again (about 3 min)

*Why:* Everything you did today must still be there after a normal quit.

1. Quit the app with Command-Q.
2. Open it again.
3. Open your test project and look at its sources, the transcript and the PDF highlight you made.

**You should see:** The app opens without a long wait or an error. The videos, the transcript, the saved page and the highlight are all still there.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

#### O14. Close the Mac's lid during a capture (about 4 min)

*Why:* After the Mac sleeps, the screens used to stop following what the app was doing.

1. Start a channel capture or a transcription (as in the basics) and leave its screen open.
2. Close the lid for a few minutes, then open it.
3. Wait about a minute and look at the progress.

**You should see:** Within about a minute the screen follows again and the progress carries on from where it was.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

### If you have more time

#### O15. Each video quality once (about 8 min)

*Why:* Each quality is a different way of downloading, and each has to play in the app.

1. Capture four short videos into a test project with "Capture profile" or "Capture links", each with a different quality: "Up to 720p", "Up to 1080p", "Best available", "Audio only".
2. Open each one in the app and play it.

**You should see:** Each plays inside the app. "Audio only" plays sound without a picture.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

#### O16. Transcribe everything without a transcript (about 3 min)

*Why:* It catches up the videos that were captured before transcription was ticked.

1. Use a project that already has videos without a transcript.
2. On the library screen press "Transcribe everything without a transcript".
3. Read the question, then press "Transcribe them".

**You should see:** The app says how many it will transcribe, then puts them on the transcription list and starts.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

#### O17. A list with one address that does not exist (about 4 min)

*Why:* One wrong address must not stop the rest.

1. Under "Capture links" paste two real video addresses and one made-up one, one per line, and press "Capture links".
2. When the run ends, press "Show them" on its line.

**You should see:** The two real videos are captured. The made-up address shows its own error, and the run went on.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

#### O18. Two channels one after the other (about 6 min)

*Why:* Two big jobs must queue politely instead of fighting.

1. Start a channel capture with "Capture profile" and "Start".
2. Straight away start a second channel in the same way.

**You should see:** The second one waits its turn and starts when the first has finished.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

#### O19. The list of destruction certificates (about 3 min)

*Why:* An ethics board may ask to read a certificate, so you must be able to copy it out.

1. Use a project that has a destruction certificate (if none, skip this).
2. Click "Governance and records", then "Governance", and find "Retention and destruction".
3. Press "Copy the reading" on a certificate, then paste it into a text document.

**You should see:** The pasted text reads as a sentence-by-sentence account of the certificate.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

#### O20. The check for missing files (about 3 min)

*Why:* On a big library the check takes long, so it must show progress and be stoppable.

1. On the library screen open the "Missing files" check.
2. Watch the progress line. Press "Stop", then press "Check again".

**You should see:** A progress line moves, "Stop" ends it, and "Check again" starts it afresh.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

#### O21. Encrypted project unlocked, disk unplugged for different times (about 14 min)

*Why:* After ten minutes without the disk, an unlocked encrypted project must lock itself.

1. Put a library with an encrypted project on an external disk and unlock the project.
2. Unplug the disk, plug it back within 10 minutes, and look at the project.
3. Then unplug it again, wait more than 10 minutes, and plug it back.

**You should see:** Back within 10 minutes: still unlocked, no passphrase asked. After more than 10 minutes: locked, its screens closed, and the notice says the projects were locked.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

#### O22. Rename the library's folder while the app is open (about 4 min)

*Why:* A renamed folder must not make the app invent a new empty library under the old name.

1. With the app open, rename the library's folder in the Finder.
2. Look at the top of the app's screen, and at the Finder for a new folder under the old name.
3. Rename the folder back.

**You should see:** The notice "The folder your library is kept in cannot be found." appears and nothing is re-created under the old name. After you rename it back, the library opens again.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

#### O23. Type a note, unplug the disk, plug it back, save (about 5 min)

*Why:* It shows whether a note you were typing survives a short loss of the disk.

1. With the library on an external disk, open the PDF reader and start typing a note on a highlight.
2. Unplug the disk, plug it back within a few minutes, then save the note.

**You should see:** The note is saved once the library is back, with the words you typed.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

#### O24. Sleep with the library on an external disk (about 5 min)

*Why:* Sleep can look to the app like a lost disk.

1. With the library on an external disk and a project open, let the Mac sleep for a few minutes.
2. Wake it and look at the app.

**You should see:** The library comes back smoothly. If an unlocked encrypted project was locked, say so in your answer.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

#### O25. The capture card with a project's own time zone (about 6 min)

*Why:* A protocol that ends today must not be shown as still valid in another time zone.

1. In a test project click "Governance and records", then "Governance".
2. Under "Retention and destruction" set "The project's time zone (protocol and retention dates)" to a place where it is already tomorrow.
3. Give the project a protocol that ends today, then look at "How sources may come in from the web" and the sentences under it.

**You should see:** The card says the protocol has expired, and that a capture from the web is refused.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

#### O26. Two Macs and one shared library (about 6 min)

*Why:* Two computers must not write into the same library at once.

1. Put a library in a shared folder both Macs can reach.
2. Open it on the first Mac, leave it open, then try to open the same library on the second.

**You should see:** The second Mac says the library is open on the first.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

#### O27. A network share switched off in the middle of an import (about 8 min)

*Why:* The app must tell you it is waiting, and let you stop waiting.

1. Put the library on a network share, and start a large import of files.
2. Switch the network off (Wi-Fi off) and wait about half a minute.
3. Look for the notice at the top, press "Stop waiting", then switch the network on and try to save.

**You should see:** A notice about the library's folder appears after about half a minute. "Stop waiting" clears it, and saving works again when the share is back.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

#### O28. Choosing a library in iCloud Drive or Dropbox (about 4 min)

*Why:* A library in a cloud folder is risky, so the app should say so.

1. Press "Switch library" on the library screen, then "Choose a library".
2. Choose a folder inside iCloud Drive or Dropbox and read the screen.
3. Then choose a folder on your Mac's own disk.

**You should see:** A note appears for the cloud folder and no note for the folder on the disk.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

#### O29. A library whose Sources folder holds a .DS_Store file (about 3 min)

*Why:* The Finder adds this hidden file by itself, and it once stopped a library from opening.

1. In the Finder open a project's "Sources" folder inside the library and change the view (for example to "as List") so that the Mac writes its hidden file.
2. Quit the app and open it again, then open the library.

**You should see:** The library opens as usual.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

#### O30. Add a watched folder while thirty files are copied in (about 5 min)

*Why:* Many files arriving at once used to stop a watched folder with a false alarm.

1. Click "Watched folders" on the library screen and start watching a folder that already holds many files.
2. While it starts, copy thirty more files into that folder.

**You should see:** The files come in, and no message says "most files disappeared".

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

#### O31. Capture one real Instagram post (about 8 min)

*Why:* Only a real post from the real Instagram shows whether capturing works with your sign-in.

1. If the post is a picture post, first install the picture tool: on the library screen click "Optional tools", find "Image downloader" and press "Install Image downloader". Wait until it says it is installed.
2. In the library select your test project, then click "Capture from the web".
3. Under "Capture links", paste the address of one public Instagram post or reel into "Links, one per line".
4. Under "Options for links and profiles", tick "Use my browser session" and choose the browser in "Browser". You must be signed in to Instagram in that browser.
5. If a box asks "Use your browser session?", read it and press "I understand, use my browser session".
6. Press "Capture links".
7. Go back to the library and wait until the post appears among the project's sources.

**You should see:** The post appears in the project with its picture or pictures, or its video, the first line of its caption as the title, and the author's name. A video plays inside the app.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

#### O32. Capture a small Instagram profile (about 12 min)

*Why:* Scheduled checks, the next thing to be built, repeat exactly this capture.

1. Click "Capture from the web" and scroll to "Capture profile".
2. Paste the address of a small public Instagram profile (fewer than about 30 posts) into "Profile, channel or playlist link".
3. Type a small number, for example 10, into "Maximum number of items".
4. Under "Options for links and profiles", tick "Use my browser session" and choose your browser, as in the previous check.
5. Press "Capture profile", read the estimate, then press "Start".
6. Watch the progress line on the library screen until it finishes, then read the line for this capture (it says how many posts were downloaded).

**You should see:** The posts appear as sources. The run ends by itself without an error. If Instagram asks the app to slow down, the app says so and waits, then goes on, or pauses and shows a "Resume downloads" button.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

---

## Part 4: what you have already answered

Every group of sentences and every decision is answered. I have your answers in `docs/review/owner-answers-2026-12-08.md` and on the checks page, and nothing of it is asked again here. Three small points from your answers are still open; I ask them in the chat, not here: whether destroying a single source goes on the later list (decision 39), where the warning about a copy held in local memory shows (decision 38), and whether the comments tool stays off until you switch it on. The question about `main` is answered too: `main` moves once you say the six tests of Part 2 are fine. You said that for build 27; since the tests are now done on build 28, I will ask you once more before `main` moves.
