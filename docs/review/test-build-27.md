> **Replaced on 8 December by [test-build-28.md](test-build-28.md).** Build 28 holds everything build 27 held; your answers so far stay valid.

# Build 27: what to test, and everything I need from you, in one file

Written 8 December, 7:23 am US Central.

**ON HOLD since 8 December, 3:44 pm US Central: the Mac app of build 27 does not exist yet.** GitHub gave its build no Mac machine and cancelled it after 15 minutes (the red run "Desktop (macOS)" among the two named "Build request 27: …"; the owner saw it in check G1). The tests of build 27 are green and nothing is wrong with the app itself. Do not start the tests that need the app until it exists. To make it: open the red run, press "Re-run jobs", then "Re-run failed jobs"; about 25 minutes later the app is under "Artifacts" on that page. Or wait for build 28, which holds everything of build 27. The newest Mac app that exists is build 26 ("Build request 26: …", "Desktop (macOS)"). The decisions and sentences in Parts 3 and 4 are answered (`docs/review/owner-answers-2026-12-08.md`).

**If you started with the file for build 26:** everything you already answered stays valid, and a test you already did need not be done again, with one exception: please do one destruction test (T3 or T6) on build 27, for the reason given below. One step is easier now: in T2, step 7, you no longer press “Close” first; a plain click on the PDF's title shows its new state. The other changed sentences are in T1 (step 4: wait until the “Speech model” list shows a model you have installed; and step 8), T3 (step 8), T4 (do it during T3, right after its step 6), T5 (step 3: press “Back to library” first; step 6 and the sentence about the video) and T6 (step 4).

**The latest build you can test is build 27** (the Mac app, Apple Silicon). It holds everything from the builds before it, so use it for every test here.

**Where to get it:** open https://github.com/MaquisChat/AlexandrineOxiana/actions?query=branch%3Aclaude%2Fpdf-reader-highlights , click the run named "Build request 27: …", scroll down to "Artifacts". Part 1 walks you through it. I cannot see GitHub's build page from where I work, so the first step is to look whether that run has a green tick.

**How to answer:** reply in the chat with the code and a few words, for example `T2 ok`, `T4 wrong: the box stayed open`, `D41 a`, `R1 fine`. Short is enough. (The same items are on the checks page, https://claude.ai/artifact/PFZWn9U748GFvVeRJcTCNT , where you can tick the answers instead. Use whichever you like; I read both.)

**The order that helps most:**

1. **Part 1: get build 27** (3 steps, about 11 minutes).
2. **Part 2: six tests** of what builds 24 to 27 changed (about 75 minutes in all). I did each of these six step by step in the running app of build 27 before writing it down, and the words in quotes are read from the screen.
3. **Part 3: answers that unblock work today** (no Mac needed, about 15 minutes): `main`, three short groups of sentences, four decisions.
4. **Part 4: the other decisions and sentences** (no Mac needed).
5. **Part 5: older tests**, if you have time. These were written before I began rehearsing tests in the running app, so a step may not match what you see. If one does not, tell me and move on.

**One thing to know before you add any file to a new project.** A project made with the usual choices refuses every file you add yourself (a fault I found; decision D41 in Part 3). Until that is mended, do this once in each new project:

> Open “Governance and records”. In the box “Consent and provenance” click “Every identifiable source records its legal basis”. A box “Record a reason” opens: type a reason, type your name under “Approved by”, press “Record reason”. Press “Save changes” at the bottom, wait for “Saved.”, then press “Back to library”. (Without this step a file you drop is refused with “Not added: Record a legal basis for identifiable data before storing it”, and the Import's “Scan” says “The project's rules do not allow this. This project's rules do not allow that. (Record a legal basis for identifiable data before storing it)”. That is a fault I found in the rehearsal: decision 41.)

**What build 27 changes that you can see:** a click on the title of the source whose panel is open now shows the source as it is now (test T2); on the Transcript screen the “Speech model” list stays on the model of a transcription that has ended (test T1). **Under the hood:** the raw download files of a link capture and the unpacked files of a Bulk import now leave the working folder as soon as each item is done; and every overwrite of a destruction now checks that the file is still the one it looked at. That last change could only be tested on Linux. Tests T3 and T6 are its first run on a Mac: if a destruction fails or says something new, please tell me at once. One case is not covered by it: a library kept in a cloud-synced folder. **What I am doing meanwhile:** listed follow-ups that need no answer from you. The screens for scheduled profile checks wait for `R1` to `R3` or `S a`. Nothing in this file waits for my work.

---

## Part 1: get build 27

### G1. The two build runs on GitHub are green (about 3 min)

*Why:* A red run means the Mac app may be missing or broken, and nothing else here can be trusted.

1. In your browser open https://github.com/MaquisChat/AlexandrineOxiana/actions?query=branch%3Aclaude%2Fpdf-reader-highlights
2. Find the two runs named "Build request 27: …" near the top of the list.
3. Look at the mark in front of each name (green tick, red cross or a spinning circle).

**You should see:** Both runs named "Build request 27: …" have a green tick.

**Answer with one of:** Both green / One or both red / Still running / I cannot find them

### G2. Download the Mac app and the browser extension (about 5 min)

*Why:* This is the first time you see whether the download is something a person can open without help.

1. On the page of a green "Build request 27: …" run, scroll down to "Artifacts".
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

## Part 2: six tests of what builds 24 to 27 changed

You need: a recording of a few minutes, a long scanned PDF with no text in it (a hundred pages or more), a speech model installed in the app, and for T5 the browser extension from Part 1 and the page of one post that has a video.

### T1. Lock an encrypted project during a transcription (about 15 min)

*Why:* Build 24: locking a project now stops its transcription and removes the job's unsealed working copy at once; the transcription starts again by itself after the unlock. Rehearsed in the running app with a stand-in speech model. Not rehearsed: a real speech model, a recording of several minutes, Finder. Build 27: the “Speech model” list stays on the model of a transcription that has ended (rehearsed).

1. On the Library screen press “New project”. Type a name. Leave “University IRB”, “GDPR”, “HIPAA” and “Funder DMP” unticked, and leave “This project holds identifiable information about people” ticked (“Encrypt this project” is then ticked and grey). Type a passphrase twice, press “Create project”, tick “I have saved the recovery code”, press “Done”.
2. Open “Governance and records”. In the box “Consent and provenance” click “Every identifiable source records its legal basis”. A box “Record a reason” opens: type a reason, type your name under “Approved by”, press “Record reason”. Press “Save changes” at the bottom, wait for “Saved.”, then press “Back to library”. (Without this step a file you drop is refused with “Not added: Record a legal basis for identifiable data before storing it”, and the Import's “Scan” says “The project's rules do not allow this. This project's rules do not allow that. (Record a legal basis for identifiable data before storing it)”. That is a fault I found in the rehearsal: decision 41.)
3. Drop a recording of a few minutes on “Drop PDFs, EPUBs, images, audio or video here to attach them.” Wait for the line “… — Stored; it needs review: Some details could not be confirmed, so the source is in the review queue.”
4. Click the recording's title in the list, then “Play the recording and transcribe it”. Look at the list “Speech model”: check that a model you have installed is shown (the list starts on “medium” if you have installed it, otherwise on the most accurate model you have installed; a model that is not installed has “(not installed)” after its name). If you have not installed “medium”, the list may show “medium” for a moment after the screen opens, with no “(not installed)” after any name, before it moves to your model: wait until it shows a model you have installed. Then press “Re-transcribe”.
5. While it transcribes, press “Back to library”, then “Lock project”.
6. If you want to see it yourself: look into the library's hidden folder .tmp in Finder now.
7. Type the passphrase into “Passphrase or recovery code” and press “Unlock”. Watch the top of the Library screen.
8. Click the recording's title, then “Play the recording and transcribe it”, and wait until it has finished.

**You should see:** Step 4: the list shows a model you have installed, and (unless you pressed too early, see the fault below) no line saying “… is not installed on this computer. …”; after “Re-transcribe”: “Transcribing with the … model. This can take several minutes. …” and a button “Stop transcribing”. A small fault seen in the rehearsal (listed, not yet mended): if “Re-transcribe” is pressed in that first moment, while the list still shows a “medium” you have not installed, nothing is transcribed and a red line says “The speech model “medium” is not installed on this computer, so nothing was transcribed with it. Install it from the Optional tools screen.”; the line stays when the list moves to your model. Press “Re-transcribe” again then: the transcription starts and the red line goes. Step 5: before you lock, “Transcribing recordings 5/100” (or another number) with a bar may already show at the top of the Library screen. The box “(project) is locked” appears at once, with “Passphrase or recovery code” and “Unlock”, and “Locked” stands beside the project's name. For a moment the line “Transcribing recordings …” may still show at the top; within 3 seconds it is gone, and then nothing on the screen speaks of the transcription. Step 6: .tmp holds no folder with your recording in it (in the rehearsal an empty file “worker-…” stayed for a moment right after the lock, and .tmp was empty within 3 seconds). Step 7: within a second or two “Transcribing recordings 5/100” (or another number) appears with a bar: the transcription has started again by itself. Step 8: the list shows the model it runs with, and it stays on that model when the transcription has ended; “Transcribing with the … model …”, and when it ends “The new transcript is ready … It is shown below.” with the transcript. Normal, not a fault: while a transcription runs (before the lock, and again after the unlock) .tmp holds a folder “worker-…” with your recording in it. Wrong would be: a lock that hangs; a folder holding your recording in .tmp while the project is locked; “Transcribing recordings” still showing a few seconds after the lock; no “Transcribing recordings” after the unlock.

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

*Why:* Build 24: destroying a recording removes it, keeps its transcript, and the search still finds the transcript's words. Rehearsed in the running app with a stand-in speech model. Not rehearsed: a real speech model, the Mac's date picker (the date was typed). Build 27 changed how a destruction overwrites a file: it now checks that the file is still the one it looked at. That could only be tested on Linux, so your run of this card is the first on a Mac. If a destruction fails or says something new, please tell me at once.

1. Make a project and change its one rule exactly as in steps 1 and 2 of the first card of this section.
2. Drop a short recording and wait for “… — Stored; it needs review: …”. Click its title, then “Play the recording and transcribe it”, choose an installed “Speech model”, press “Re-transcribe” and wait for “The new transcript is ready …”. Note a rare word of the transcript.
3. Press “Back to library”. Type the word into “Search sources” above the list.
4. Open “Governance and records”. In the box “Retention and destruction” set “Destroy raw data after” to yesterday's date. Press “Save changes” and wait for “Saved.”.
5. Press “Back to library”, then open “Governance and records” again.
6. Press “Destroy raw data”. Read the box, type destroy into “Type destroy to confirm”, press “Destroy permanently”.
7. Press “Back to library”. Search for the word again. Click the recording's title, then “Open the transcript”.
8. Press “Edit” on one segment, change a word, press “Done”, then “Save edits as a new version”. Then press “Discard edits” and “Back to library”.

**You should see:** Step 3: “1 source”, your recording. Step 4: no reason is asked, and right after “Saved.”, without leaving the screen, “Due for destruction” lists “(title) (1 file)”. Step 5: under “Due for destruction”: still “(title) (1 file)”. Step 6: the box says “1 raw original will be overwritten and deleted, with the copies in this app's backups. This cannot be undone. Transcripts and other text made from them are kept.”; it shows no progress and closed in under a second in the rehearsal; then “Nothing is due for destruction.” and a new entry under “Destruction certificates” (the next card). Step 7: the search still finds the recording; the Transcript screen says “This source has no recording to play. Its transcript is shown below.”, shows the transcript, and under “Transcribe again” only “This source has no recording to transcribe.”; there is no player. Step 8: “Your edits were not saved and are still here. Something changed in the meantime. The file this would be made from is no longer there.” (whether a kept transcript should stay editable is decision 40). “Discard edits” brings back the kept text; without it, “Back to library” does not leave the screen and only adds, in red, “You have edits that are not saved. Save them as a new version or discard them first.” A known fault you will see at step 7: the source's “Files” list still shows the destroyed recording with its size, as if it were there. Wrong would be: nothing under “Due for destruction” at step 4 or at step 5; the recording still plays; the search no longer finds the transcript.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

### T4. The destruction certificate (about 3 min)

*Why:* Every destruction writes a certificate; this card is what the screen shows of it. Rehearsed in the running app. Not rehearsed: which name your Mac puts after “by”.

1. Do this during the card before: right after its step 6 and before its step 7, stay on the Governance screen and look at the newest entry under “Destruction certificates”.

**You should see:** In this order: “Destruction certificate destruction-(date) (time).json.enc” (the certificate's own file name, not the recording's); “1 file destroyed on (a date and time written like 2026-12-08T02:06:47.646Z) by (a name).”; “(the same time) — Backups holding them: no listed backup held these files.” (when no backup holds them); “This certificate matches the project's audit log.” (for a moment, under half a second in the rehearsal, this line is missing or reads “Checking…” first); a note beginning “Each file was overwritten with zeros and then deleted. This is a best effort”; “Saved as Projects/(project)/retention/destruction-….json.enc”; and a button “Copy the reading”. The screen gives the number of files, not their names. In the rehearsal the name after “by” was the computer's user; please tell me which name your Mac shows. Wrong would be: no new entry; “0 files”; the line “This certificate is not confirmed by the project's audit log.”; “Checking…” that stays.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

### T5. Save a page with a video post into an encrypted project (about 15 min)

*Why:* Build 24: a page saved with the browser extension into an encrypted project is sealed while it is being stored. Rehearsed with the built extension in a scripted browser, a made-up Instagram post and a stand-in downloader. Not rehearsed: installing the extension in your own browser, a real platform page, a real video download, Finder.

1. On the Library screen press “New project”. Type a name. Leave “University IRB”, “GDPR”, “HIPAA” and “Funder DMP” unticked, and leave “This project holds identifiable information about people” ticked (“Encrypt this project” is then ticked and grey). Type a passphrase twice, press “Create project”, tick “I have saved the recovery code”, press “Done”.
2. On the Library screen click “Browser extension”, then “Show a pairing code”. Note the port and the 6-digit code. In your browser click the extension's button; under “Pair with the desktop app” type both and press “Pair”.
3. In the app press “Back to library”, then open “Governance and records”, box “Capture methods”. Three changes, each followed by “Save changes” and a wait for “Saved.”: (1) click “Browser capture: pages and posts saved with the browser extension”: a box “Record a reason” opens; type a reason and your name, press “Record reason”; (2) click “Downloader: videos and posts saved from their links on the Capture screen”: the same box; (3) into “Default legal basis for captures from the web (recorded with each capture that gives none)” type a basis, for example “Public task, GDPR Art. 6(1)(e)”, and press Enter: the same box once more.
4. In the browser open the page of ONE post that has a video (an Instagram post, a YouTube video or a TikTok). Click the extension's button. See that “Project” shows your project and “Also download media with the downloader” is ticked. Press “Capture this page” and keep the tab in front.
5. While it says “Capturing…”, look into .tmp in Finder: open the folder “capture-…” that holds page.html and screenshot.png, and try to open both files.
6. Wait until the popup has finished.

**You should see:** Step 2: “Paired with the desktop app (port …).” and, until step 3 is done, “No project allows browser capture. Allow it in a project's rules in the desktop app.” Step 4: “Capturing… keep this tab in front until it finishes.” Step 5: screenshot.png does not open as a picture and page.html does not open as a readable page (in the rehearsal both began with the letters AOENC1, the app's seal). Step 6: for a post with a video “Captured: added to the downloaded source.” (for a picture post “Captured: saved to your library.”), .tmp is empty and the post is in the project's list. If you leave out the legal basis in step 3, the extension says only “This project's rules do not allow that.” (a known small fault: it does not name what is missing). In the rehearsal, with a made-up video page and a stand-in downloader, the video itself lay unsealed in a folder “worker-…” (in its folder “out”) while the capture worked, and was gone when the popup said it was done. Wrong would be: screenshot.png opens as a picture, or page.html as readable text.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

### T6. Build 25: destroy raw data while a transcription runs (about 12 min)

*Why:* Build 25: destroying a recording now stops the transcription that is running on it and overwrites that job's working copy. Rehearsed in the running app with a stand-in speech model. Not rehearsed: a real speech model (the box may then stay for a few seconds), a recording of several minutes (a short sound was used and the transcription was held), Finder. Build 27 changed how a destruction overwrites a file (see the card “Destroy raw data: what goes and what stays”); your run of this card is among the first on a Mac.

1. Make a project and change its one rule exactly as in steps 1 and 2 of the first card of this section. Drop a recording of a few minutes and wait for “… — Stored; it needs review: …”. Do not transcribe it yet.
2. Open “Governance and records”. In “Retention and destruction” set “Destroy raw data after” to yesterday's date, press “Save changes”, wait for “Saved.”, press “Back to library”.
3. Click the recording's title, then “Play the recording and transcribe it”, choose an installed “Speech model”, press “Re-transcribe”.
4. While it transcribes, press “Back to library”, then open “Governance and records”. Press “Destroy raw data”, type destroy, press “Destroy permanently”.
5. If you want to see it yourself: look into .tmp in Finder.
6. Press “Back to library” and click the recording's title. Look again a few minutes later (in the rehearsal: one minute later).

**You should see:** Step 2: right after “Saved.”, “Due for destruction” already lists “(title) (1 file)”. Step 3: “Transcribing with the … model …” and “Stop transcribing”. Step 4: at the top of the Library screen “Transcribing recordings 5/100” (or another number) with a bar may show (in the rehearsal it showed when “Back to library” was pressed at once after “Re-transcribe”, and not when it was pressed a moment later); under “Due for destruction”: “(title) (1 file)”; the box shows no progress and closed in under half a second in the rehearsal; then “Nothing is due for destruction.” and a new certificate as in the card before. Nothing on the screen says that a transcription was stopped. Step 5: .tmp is empty. Step 6: the line “Transcribing recordings” is gone; the source has neither “Play the recording and transcribe it” nor “Open the transcript”: the recording is gone and no transcript was saved, and none appears later. (Its “Files” list still shows the recording: the known fault named in the third card.) Wrong would be: a transcript appears afterwards; a folder “worker-…” holding your recording is still in .tmp a minute later; an error.

**Answer with one of:** It worked as described / It worked, but something looked wrong / It did not work / I could not try this

---

## Part 3: answers that unblock work today (no Mac needed)

### M. `main`

`main` is the approved state of the project. It still holds build 17; builds 18 to 27 wait for your word. If the six tests of Part 2 go well, may I move `main` up to build 27?

- **yes**: move `main` to build 27 once you have told me the six tests are fine.
- **not yet**: leave `main` at build 17.

### The screens for scheduled profile checks: three groups of sentences still unread

You approved S1 to S28 on 7 December. The next two building steps of this feature use S29 to S42. Either read the three groups below (about 6 minutes) and answer each, or answer **`S a`**: build the screens now with these drafts, and you read the words on the screen afterwards (they are easy to change later).

#### R1. “Add a profile” (S29 to S33) (about 2 min)

Shown when you add a profile you captured earlier to the list.

- **S29** (label): "Profile"; option "{Platform} · {title}"
- **S30** (label): "How often"
- **S31** (hint): "The check repeats the options of this profile's last capture, with the legal basis you confirm here."
- **S32** (legal basis hint (rules need one)): "This project's rules need a legal basis for social-media data that can identify people. Confirm it here; each check records it with what it saves."
- **S33** (no candidates): "There is no profile captured earlier in this project to add. Capture a profile above and choose “Check again”."

**Answer with one of:** These are fine / I want changes (see my note) / I have not read these yet

#### R2. When something goes wrong (S34 to S37, and S42) (about 2 min)

S36 is the notice shown on every screen while a profile's last check was refused or failed.

- **S34** (newer): "The scheduled checks of this project were saved by a newer version of the app, so they do not run here. Update the app to change them."
- **S35** (unreadable): "The scheduled checks of this project could not be read, so none of them runs. Nothing else in the project is affected."
- **S36** (the notice): "The last scheduled check of a profile in {p} could not run or failed. The reason is under “Scheduled checks” on the Capture screen; the check is tried again at its next time."
- **S37** (a change not saved): "This could not be saved."
- **S42** (added 3 December: next check waiting, the project's rules cannot be read): "Waiting: this project's rules cannot be read. Repair them on the Governance screen, and checks go on."

**Answer with one of:** These are fine / I want changes (see my note) / I have not read these yet

#### R3. The “what changed” line (S38 to S41) (about 1 min)

Pieces joined with commas after a check, for example “3 new videos, 1 removed, bio changed”. It says “post” on Instagram and TikTok and “video” on YouTube.

- **S38** (): "{n} new post" / "{n} new posts" · "{n} new video" / "{n} new videos"
- **S39** (): "{n} removed" · "{n} back on the platform" · "{n} caption edited" / "{n} captions edited" · "{n} not saved"
- **S40** (): "name changed" · "bio changed" · "links changed"
- **S41** (nothing): "nothing new"

**Answer with one of:** These are fine / I want changes (see my note) / I have not read these yet

### Four decisions

#### D41. A new project refuses every file you add yourself. What should the app do?

Found on 7 December by walking the checks through the running app; it is in every build you have. A project made with the usual choices (it holds identifiable information, no compliance profile ticked) asks for a legal basis for every identifiable source. For something captured from the web you can give one with the capture, or set a default on the Governance screen. For a file you drop, attach or import there is no place on any screen to give one, so every file is refused: “Not added: Record a legal basis for identifiable data before storing it”. Today the only ways round are to switch that rule off (with a reason), to make the project without identifiable information, or to type into governance.yaml. I recommend a: it is the same kind of field that exists for web captures, a person sets it once, and a first-time user is told where. The new words would come to you to read first.

- **a** *(my recommendation)*: Add a field for it: “Default legal basis for files you add yourself” on the Governance screen and in the “New project” box when the project holds identifiable information; the refusal then says where to set it.
- **b**: As a, and also ask each time files are added to such a project when no default is set (a small box at the drop or the import).
- **c**: Leave it as it is; the rule is switched off by hand in each project.

#### D40. After “Destroy raw data”, a kept transcript can no longer be corrected. What should happen?

Found on 3 December while tracing the screens for these cards; it is in every build you have. When a recording has been destroyed, its transcript is kept, and the transcript screen still offers “Edit” and “Save edits as a new version”. But every save is refused, with: “Your edits were not saved and are still here. Something changed in the meantime. The file this would be made from is no longer there.” The cause is an old rule of the engine: nothing may be made again from destroyed raw data. It was meant to stop a new transcription or scan reading of a destroyed file, and it also catches a person's own corrections. I recommend a: researchers correct and anonymise transcripts long after the recordings had to go, and an edit takes nothing from the recording. Because it changes a rule about destroyed data, I would build a with the full review process.

- **a** *(my recommendation)*: Allow it: a kept transcript can still be edited and saved as a new version after its recording is destroyed. No new sentence.
- **b**: Keep refusing, but say so honestly: the editing buttons are not shown for such a transcript, and one sentence says why (a new sentence, for you to read first).
- **c**: Leave it as it is.

#### D39. “Destroy raw data” keeps transcripts, scan text and a saved page's text. Should the app be able to destroy those too?

Today the Governance screen's “Destroy raw data” destroys every original file whose retention date has passed (recordings, scans, saved pages) with its viewing copies, and its dialog says so: “Transcripts and other text made from them are kept.” Those texts stay in the project and stay searchable, and no screen can destroy them. So if a participant withdraws, you cannot remove their words inside the app. The engine can already destroy such texts safely (two of build 24's mends are about exactly that), but nothing in the app asks it to. I found this on 3 December while correcting two check cards. I recommend b: a tick box covers the end of a study, and a withdrawal needs one person's material gone without waiting for the project's date.

- **a**: Add a tick box to the “Destroy raw data” dialog, off by default: also destroy the texts made from these files. One new sentence, for you to read first. A small change.
- **b** *(my recommendation)*: The tick box of a, and also put on the Phase 2 list: destroying ONE source with its texts before the retention date (for a participant who withdraws), with a short design for you first.
- **c**: Leave it as it is: raw data only. Texts are kept on purpose (recordings go, transcripts stay).

#### D38. Where may the app keep an UNSEALED working copy while it works on a file of an encrypted project?

The programs that transcribe a recording, read a scanned PDF or make a viewing copy cannot read a sealed file. For the length of a job (an hour for a long interview) an unsealed working copy has to exist somewhere. Today it lies in the library's own temporary folder. Whatever you choose, locking the project will end the job and remove the copy at once.

- **a**: Inside the library's own folder, as now. The copy never leaves the disk the library is on: good for a library on an encrypted external disk, bad for a library in a folder that a sync service copies (iCloud Drive, Dropbox, a network share), because the unsealed copy can be copied away.
- **b** *(my recommendation)*: In a private folder on this computer, outside the library, removed when the job ends, when the project is locked and at every start of the app. A synced or shared library folder then never holds an unsealed copy; the price is that the copy is on the computer's own disk for the length of the job.
- **c**: As (a), and the app warns when a library that holds an encrypted project lies in a folder that a sync service copies.

---

## Part 4: the other decisions and sentences (no Mac needed)

### Decisions

#### E1. A. Which saved pages get their text in the search?

The text of a page saved with the browser extension becomes searchable. A saved Instagram or TikTok page also shows comments, and their text would then be searchable without the rules for comments (question C).

- **a** *(my recommendation)*: Web pages only (articles, reports, any page that is not a social post).
- **b**: Also the pages of social posts saved with the extension.

#### E2. B. What does the button “Make saved pages searchable” add to pages saved earlier?

Pages saved before this build become searchable only when you press one button. The design says the press only adds; filling in details changes what those sources show.

- **a** *(my recommendation)*: Their text only.
- **b**: Their text, and also the title, author, date and site the page itself declares (each marked as “from the page”).

#### E3. C. How are commenters' names treated?

Saved comments are other people's words and names. They will be shown with their post and their text becomes searchable.

- **a** *(my recommendation)*: Names are never searchable. They are shown, except in a project whose rules replace names: there they read “Commenter 1”, “Commenter 2”…
- **b**: Names are never searchable, and are shown by name in every project.
- **c**: Names are never shown: always “Commenter 1”, “Commenter 2”…

#### E4. D. Comments of videos saved before this build: when do they become searchable?

Comments you already saved are in the library but not in the search. Making them searchable rebuilds the search index; nothing in the library itself changes.

- **a** *(my recommendation)*: By themselves, the first time the library is opened after the update.
- **b**: Only after you press a button, as for saved pages.

#### E5. E. Where does the warning show that web pages are saved under the social-media legal basis?

Until you record a legal basis for web pages, pages saved with the extension borrow the one for social media (your earlier answer). The warning says so.

- **a** *(my recommendation)*: In the extension with each saved page, and on the project's Governance screen.
- **b**: There, and also as a notice on every screen until a legal basis for web pages is recorded.

#### E6. Stage 3, A. When a newer version of the app needs a newer browser for saving web pages

The app downloads one exact version of this browser and checks it before every use. A later version of the app will name a newer one, because an old browser may have known security faults, and this browser opens pages written by strangers.

- **a** *(my recommendation)*: Pasted addresses are refused until you download the update (about 105 MB); a sentence says so.
- **b**: The old browser keeps working, and the Optional tools screen offers the update.

#### E7. Stage 3, B. A pasted address that answers with an error (page not found, server error)

Sometimes the error page is itself the evidence, for example for a post that was taken down.

- **a** *(my recommendation)*: Save the page as the site showed it, with a note that the address answered an error.
- **b**: Save nothing, and say why.

#### E8. Stage 3, C. A YouTube, Instagram or TikTok address pasted into the web-page box

These have their own captures (“Capture links” and “Capture profile”), with their own rules and details. Opened signed out in the app's browser they mostly show a sign-in wall.

- **a** *(my recommendation)*: Refuse it there and point to “Capture links” or “Capture profile”.
- **b**: Save it as an ordinary web page.

#### E9. Stage 3, D. How the PDF of a saved page looks

A site can have a separate layout for printing, which often leaves parts of the page out.

- **a** *(my recommendation)*: As on screen, with backgrounds, so that it matches the picture.
- **b**: As the site would print it.

#### E10. Stage 3, F. Opening a project in an OLDER build of the app after “Pasted addresses” was switched on in its rules

An older build does not know this new way of capturing. It then cannot read that project's rules, so it refuses every change in that project, and it cannot read a pasted page's record. Nothing is damaged, and the newer build reads everything.

- **a** *(my recommendation)*: Accept this; the build's note says so.
- **b**: Record pasted pages under the browser extension's method instead. Older builds keep working, but a project's rules can then not allow the one and refuse the other.

### To read now: the new sentences for saved pages and saved comments (stage 2)

#### R4. The extension and the Governance screen (N1 to N6) (about 3 min)

Web pages get their own legal basis. Until you set one, pages saved with the extension borrow the social-media basis, and these sentences say so.

- **N1** (shown by the extension after a page is saved): "This page was saved under the project's legal basis for social media, because none is set for web pages yet. Set one on the project's Governance screen in the app."
- **N2** (label): "Default legal basis for web pages saved with the browser extension (recorded with each page that gives none)" (its hint is the existing "For example: Public task, GDPR Art. 6(1)(e). Setting or changing it loosens the rules, so it asks for a reason.")
- **N3** (reason dialog): "Setting the default legal basis for web pages to “{v}”"
- **N4** (changes an existing sentence: label (was "Default legal basis for captures from the web (recorded with each capture that gives none)")): "Default legal basis for social-media captures (recorded with each capture that gives none)"
- **N5** (changes an existing sentence: reason dialog (was "Setting the default legal basis for captures from the web to “{v}”")): "Setting the default legal basis for social-media captures to “{v}”"
- **N6** (warning): "Web pages saved with the browser extension are recorded under the social-media basis above, because no basis for web pages is set. The extension says so with each page. Set a basis for web pages to stop this."

**Answer with one of:** These are fine / I want changes (see my note) / I have not read these yet

#### R5. A page's details, and the “Make saved pages searchable” button (N7 to N14) (about 3 min)

Pages you saved before this build become searchable only when you press this button on the Library screen.

- **N7** (evidence name): "the details the page declares" (read as "… (from the details the page declares)")
- **N8** (above the button, when pages are not searchable yet): "1 page saved with the browser extension is not searchable yet." / "{n} pages saved with the browser extension are not searchable yet."
- **N9** (what the button does): "The app reads each saved page and adds its text to the search. Nothing else in the pages is changed."
- **N10** (button and progress): "Make saved pages searchable"; progress label "Saved pages progress"; while running: "Reading the saved pages' text."
- **N11** (when it has finished): "Finished: 1 page made searchable." / "Finished: {n} pages made searchable." with, when some failed, ", {m} could not be read." in place of the full stop.
- **N12** (when it stopped early): "Stopped before the end, because the project was locked or the library closed. Press “Make saved pages searchable” again to go on with the pages left."
- **N13** (when it failed): "The saved pages could not be made searchable. {error}"
- **N14** (when the button is pressed while it runs): "The saved pages of this project are already being read."

**Answer with one of:** These are fine / I want changes (see my note) / I have not read these yet

#### R6. Saved comments, shown with their post (N15 to N23) (about 3 min)

Comments are other people's words and names, so the app says so before it shows them.

- **N15** (heading): "Saved comments"
- **N16** (under the heading): "Comments are other people's words and names. They were saved with this post on {date} and are shown as they were saved."
- **N17** (buttons): "Show the comments" · "Hide the comments"
- **N18** (count): "1 comment" / "{n} comments" / "{n} comments, {r} of them replies"; a reply's line: "In reply to {author}"
- **N19** (when a post has more than 2,000 comments): "The first 2,000 of {n} comments are shown. All of them are searchable."
- **N20** (authors): "Commenter {n}" · "The account that posted" · "Unknown commenter"
- **N21** (pseudonymized): "This project's rules pseudonymize names, so commenters are shown by number."
- **N22** (unreadable): "The saved comments could not be read. The file is kept as it was."
- **N23** (loading): "Reading the saved comments…"

**Answer with one of:** These are fine / I want changes (see my note) / I have not read these yet

#### R7. Search results (N24 to N28) (about 2 min)

A search hit says when it was found in a comment; three existing notices about the search index now name comments too.

- **N24** (hit): "Found in a saved comment"
- **N25** (partial): "(Only part of its saved comments is searchable)"
- **N26** (changes an existing sentence: (was "The search index is being rebuilt: annotations become searchable when it finishes.")): "The search index is being rebuilt: annotations and saved comments become searchable when it finishes."
- **N27** (changes an existing sentence: (was "Annotations are not searchable yet: …")): "Annotations and saved comments are not searchable yet: this library's search index needs rebuilding. To rebuild it now, close the library here and run the command-line tool's rebuild-index command on it; other searches work meanwhile."
- **N28** (changes an existing sentence: (was "… not the full text, and not annotations.")): "This library is open read-only, so only titles are searched: not the full text, not annotations and not saved comments."

**Answer with one of:** These are fine / I want changes (see my note) / I have not read these yet

### To read now: the new sentences for saving a web page from its address (stage 3)

#### R8. The trial build (P1 to P17) (about 3 min)

A first small build downloads the browser and makes one PDF and one picture of a public test page, so that you can confirm it works on your Mac before anything is built on it. Nothing is added to a library.

- **P1** (heading): "Trial: the browser for saving web pages (temporary)"
- **P2** (sentence): "This trial downloads the browser the app will use to save web pages (about 105 MB) and uses it once to make a PDF and a picture of one public test page, https://example.com/. Nothing is added to a library. It is here only to check that the browser works on this Mac, and it goes in a later build."
- **P3** (buttons): "Download the browser and try it" · "Try it again"
- **P4** (progress): "Downloading the browser…" · "Starting the browser and opening the test page…"
- **P5** (sentence): "The browser works on this computer. It made a PDF of {n} page ({size}) and a picture of {w} × {h} pixels in {s} seconds." ("{n} pages" for more than one)
- **P6** (details heading and lines): "Details for the developers" · "Browser: {version}" · "Signature: {signature}" · "The download was marked as quarantined: yes" / "… no"
- **P7** (button): "Copy the details"
- **P8** (sentence): "macOS marked the downloaded browser as quarantined and the app could not clear the mark, so it was not started. Nothing was installed."
- **P9** (sentence): "macOS stopped the browser as soon as it started, which usually means it did not accept the browser's signature. The browser cannot be used on this Mac yet."
- **P10** (sentence): "The downloaded browser is not made for this kind of Mac, so it could not start."
- **P11** (sentence): "The browser could not be started, because the app's tools folder does not allow programs to run."
- **P12** (sentence): "The browser started but did not answer within 30 seconds, so it was stopped."
- **P13** (sentence): "The browser started but could not open the test page within 30 seconds. Check the internet connection, then try again."
- **P14** (sentence): "The browser opened the test page but could not make a PDF of it."
- **P15** (sentence): "The browser made the PDF but could not make the picture of the page."
- **P16** (sentence): "The browser stopped unexpectedly during the trial."
- **P17** (sentence): "If macOS showed a message or asked for a permission during the trial, write down what it said: that is part of what this trial checks."

**Answer with one of:** These are fine / I want changes (see my note) / I have not read these yet

#### R9. The Optional tools screen and the first-use question (P18 to P26) (about 3 min)

The browser is an optional tool like the others: offered when first needed, downloaded once, checked before every use, removable.

- **P18** (name): "Browser for saving web pages"
- **P19** (purpose): "Opens a web address you paste on the Capture screen in a separate browser, signed out and with nothing of yours, and saves a picture of the whole page, a PDF and its text (Chrome Headless Shell, from Chrome for Testing)."
- **P20** (without): "Web pages cannot be saved from a pasted address; they can still be saved with the browser extension."
- **P21** (notice): "This browser is published by Google under the Chromium licences for automated use. The app downloads the exact version it was built with and checks it before every use."
- **P22** (missing): "The browser for saving web pages is not installed on this computer, so pasted addresses cannot be saved."
- **P23** (activity): "Save web pages from their address" — hint "Paste a web address on the Capture screen and keep the page as a picture, a PDF and its text."
- **P24** (offer): "Saving a pasted address needs the browser for saving web pages, a download of about {size} used only for this. It is downloaded once from Google's Chrome for Testing site and checked before every use." — button "Download the browser"; progress "Downloading the browser… {n}%"
- **P25** (outdated): "This version of the app needs a newer browser for saving web pages, because the one on this computer may have known security faults. Update it on the Optional tools screen (about {size})."
- **P26** (changed): "The browser for saving web pages on this computer is not the one the app downloaded (one of its files has changed), so it was not started. Remove it on the Optional tools screen and download it again."

**Answer with one of:** These are fine / I want changes (see my note) / I have not read these yet

#### R10. The Governance screen (P27 to P29) (about 1 min)

Saving a pasted address is its own switch in a project's rules, off until you turn it on, and it needs the legal basis for web pages.

- **P27** (method): "Pasted addresses: web pages the app opens and saves in its own browser"
- **P28** (changes a stage 2 sentence (N2): label): "Default legal basis for web pages (saved with the browser extension or from a pasted address; recorded with each page that gives none)"
- **P29** (need): "Pasted addresses need a legal basis for web pages, because this project holds identifiable data. Set one above; the social-media basis is not used for them."

**Answer with one of:** These are fine / I want changes (see my note) / I have not read these yet

#### R11. The Capture screen: “Save a web page” (P30 to P39, P42) (about 3 min)

The address box, its buttons, and what it says before anything is opened.

- **P30** (heading): "Save a web page"
- **P31** (sentence): "Paste the address of a web page. The app opens it once in its own browser, signed out and with nothing of yours, and saves a picture of the whole page, a PDF, its text and its details."
- **P32** (label and buttons): "Web page address" · "Save the page" · "Stop"
- **P33** (hint): "For a page behind a sign-in or a consent banner, use the browser extension instead: it saves the page as you see it."
- **P34** (off): "Saving pasted addresses is switched off in this project's rules. Turn on “Pasted addresses” on the Governance screen to use it."
- **P35** (progress): "Opening the page…" · "Saving the page…"
- **P36** (done): "The page is saved: a picture, a PDF and its text." — link "Show it in the library"; when the HTML was refused: "The page is saved as a picture and a PDF; its HTML was not kept: {note}"
- **P37** (legal field): "Legal basis for this page" — hint "This project's rules need a legal basis for web pages that can identify people, and give no default. It is recorded with the page."
- **P38** (sentence): "Enter the legal basis for this page. This project's rules need one for web pages that can identify people, and they give no default."
- **P39** (sentence): "Paste the address of a web page."
- **P42** (sentence): "This is a YouTube, Instagram or TikTok address. Capture it under “Capture links” or “Capture profile” above, which save the post with its details."

**Answer with one of:** These are fine / I want changes (see my note) / I have not read these yet

#### R12. What was not saved, or only partly, and why (P43 to P57) (about 3 min)

Refusals, limits reached, and pages that come out empty or blocked.

- **P43** (sentence): "The page was not saved: its address leads to this computer or to a private network (such as a home or office network), which the app's browser never opens."
- **P44** (sentence): "Some parts of the page were not loaded, because they are on this computer or on a private network; the saved copy shows the page without them."
- **P45** (sentence): "The page was not saved: its address uses a port other than the usual web ports (80 and 443), which the app's browser does not open."
- **P46** (sentence): "The page did not answer within 30 seconds, so nothing was saved. Try again later."
- **P47** (sentence): "The page was still loading after 30 seconds; it is saved as it was then."
- **P48** (sentence): "Saving the page took longer than 90 seconds, so it was stopped and nothing was saved."
- **P49** (sentence): "The picture shows only the top of the page (16,384 pixels), because the page is longer than that."
- **P50** (sentence): "The PDF holds only the first 100 pages of this page."
- **P51** (sentence): "The page loaded more than 100 MB, so loading was stopped there; the page is saved as it was then."
- **P52** (sentence): "The page used more memory than the app allows (1.5 GB), so it was stopped and nothing was saved."
- **P53** (sentence): "The page's PDF was larger than 50 MB, so it was not kept; the picture and the text were."
- **P54** (sentence): "The page's picture was larger than 25 MB, so it was not kept; the PDF and the text were."
- **P55** (sentence): "The address answered “{status}” (for example, page not found). The page is saved as the site showed it."
- **P56** (sentence): "The saved page looks empty or blocked: the site may need a sign-in, show a consent banner, or refuse automated browsers. To save it as you see it, use the browser extension."
- **P57** (sentence): "The address leads to a file to download, not a web page, so nothing was saved. To keep a file from the web, download it and add it to the library."

**Answer with one of:** These are fine / I want changes (see my note) / I have not read these yet

#### R13. Stopping, and the rest (P59 to P66) (about 2 min)

What the screen says when a save is stopped, by you, by a lock or by a close, and when the browser fails.

- **P59** (sentence): "Another page is being saved. Wait until it has finished, then try again."
- **P60** (sentence): "Stopped. Nothing was saved."
- **P61** (sentence): "Stopped because the project was locked. Nothing of the page was kept."
- **P62** (sentence): "Stopped because the library was closed or moved. Nothing was saved."
- **P63** (sentence): "The app's browser stopped unexpectedly while opening the page, so nothing was saved. Try again; if it happens again, the page may be too heavy for it."
- **P64** (sentence): "The browser for saving web pages could not be started: {one of P9–P12}"
- **P65** (sentence): "The page was not saved: {reason}"
- **P66** (file label): "page PDF" (beside the existing "page screenshot" and "page snapshot")

**Answer with one of:** These are fine / I want changes (see my note) / I have not read these yet

### To read when you have time: the new sentences for Instagram stories and for comments on picture posts (a design, nothing built)

#### R14. Instagram stories (ST1 to ST12) (about 4 min)

The switch in the project's rules with its risk, the option in a profile capture, and what the app says when stories cannot be saved.

- **ST1** (the switch's label, in the project's rules): "Instagram stories: posts Instagram shows for 24 hours, saved with your browser's sign-in"
- **ST2** (the risk, under the label): "Stories are meant to disappear after 24 hours; saving one keeps what its author chose not to keep. Instagram shows the person who posts a story a list of the accounts that viewed it. The app does not tell Instagram that you viewed a story, and in a test on {date} the saving account was not on that list. Instagram can change this at any time, so the app cannot promise it."
- **ST3** (the risk, second paragraph): "Stories of a private account are saved only if your account follows it. Stories shared with a “close friends” list are saved if your account is on it. Both are especially private: your protocol should say whether you may keep them."
- **ST4** (the title of the dialog that asks for a reason): "Turning on Instagram stories for this project"
- **ST5** (an option in a profile capture): "Also save the profile's current stories"
- **ST6** (the hint under that option): "Needs your browser's sign-in. Instagram keeps stories for 24 hours, so a daily check saves them only if the app is open when the check is due; stories posted and removed while the app is closed are missed."
- **ST7** (when the switch is off): "Saving Instagram stories is switched off in this project's rules. Turn on “Instagram stories” on the Governance screen to use it."
- **ST8** (when no browser sign-in is chosen): "Stories can be saved only with your browser's sign-in. Choose your browser under the sign-in option first."
- **ST9** (when nothing was saved): "No stories were saved: this profile has none at the moment, or your account cannot see them."
- **ST10** (the result): "1 story saved." / "{n} stories saved."
- **ST11** (under a weekly check): "Stories are not saved by weekly checks: they are gone after 24 hours."
- **ST12** (the label on a saved story): "Story, posted {date}. Instagram shows stories for 24 hours."

**Answer with one of:** These are fine / I want changes (see my note) / I have not read these yet

#### R15. Comments on Instagram picture posts (CM1 to CM7) (about 3 min)

The switch in the project's rules with its risk, and what the app says about comments it could not save or saved only in part.

- **CM1** (the switch's label, in the project's rules): "Comments on Instagram picture posts, fetched with your browser's sign-in"
- **CM2** (the risk, under the label): "Fetching comments is what Instagram limits most strictly. Each picture post with comments means two more requests from your account, and Instagram may slow down, restrict or close an account it believes is automated. Comments are other people's words and names, written without research in mind. Instagram sends only the first part of a post's comments; the app saves that part and says how many it saved."
- **CM3** (the title of the dialog that asks for a reason): "Turning on comments on Instagram picture posts for this project"
- **CM4** (changes an existing sentence: (was "Off unless you need them. Comments are other people's personal data: saving them always needs a legal basis, and they are kept as a separate file of each post.")): "Off unless you need them. Comments are other people's personal data: saving them always needs a legal basis, and they are kept as a separate file of each post. On Instagram, comments on picture posts are saved only when this project's rules allow it."
- **CM5** (when the switch is off): "Comments on Instagram picture posts are switched off in this project's rules, so none were saved for this post."
- **CM6** (when only part was saved (also for videos and reels)): "{s} of {n} comments were saved: Instagram sends only the first part of a post's comments."
- **CM7** (when Instagram refuses the comments): "The post was saved without its comments: Instagram refused them."

**Answer with one of:** These are fine / I want changes (see my note) / I have not read these yet

### To decide when you have time: eight questions about the two Instagram additions

#### E11. Stories, B1. Where the switch for saving stories lives

A switch in a project's rules travels with the project, every change of it is written to the audit log, and a project that never asked for stories never gets them.

- **a** *(my recommendation)*: In each project's rules, so the project must allow it.
- **b**: In the app's settings on this computer.
- **c**: Both.

#### E12. Stories, B2. What one saved story becomes

A profile can post several stories a day. As separate sources, each has its own date and can be cited on its own.

- **a** *(my recommendation)*: One source for each story picture or video, in the profile's collection.
- **b**: One source per profile per day, with all that day's stories as its files.

#### E13. Stories, B3. Stories and the scheduled checks

A story is gone after 24 hours, and the app does not check while it is closed. A daily check adds no new timing and no more requests; a weekly one would miss most stories.

- **a** *(my recommendation)*: “Also save current stories” only with daily checks; the screen says what is missed.
- **b**: Also offer a check every 12 hours for stories: fewer missed, twice the requests from your account.
- **c**: Stories only when you press a button.

#### E14. Stories, B4. If the check on your Mac shows that the poster DOES see your account among the viewers

Being seen could expose your research and the people in it.

- **a** *(my recommendation)*: Do not build stories.
- **b**: Build it, and the switch says plainly that the poster will see your account.

#### E15. Comments, C1. Which tool fetches the comments of a picture post

The tool the app already uses for video comments (yt-dlp) gets the first part of a post's comments, without replies, with two requests per post, in the form the app already reads. Fetching everything means many more requests from your account, which is what Instagram limits most strictly.

- **a** *(my recommendation)*: The tool the app already has: the first part of the comments, no replies, two requests per post.
- **b**: A further free tool (instaloader): all comments with their replies, many more requests and more risk to your account.
- **c**: The browser extension: only the comments you have opened on screen.

#### E16. Comments, C2. Where the switch for picture-post comments lives

The same reasons as for stories (B1).

- **a** *(my recommendation)*: In each project's rules.
- **b**: In the app's settings on this computer.

#### E17. Comments, C3. The commenters' profile pictures

Each comment arrives with the web address of its writer's profile picture. It is not needed to read a comment, and it is more personal data.

- **a** *(my recommendation)*: Remove each commenter's profile-picture address before storing.
- **b**: Keep it as the tool gives it.

#### E18. Comments, C4. Picture-post comments without a sign-in

Signed out, Instagram gives only the few comments that come with the post, and no account of yours is at risk.

- **a** *(my recommendation)*: Allowed: the few comments that come with the post are saved.
- **b**: Picture-post comments only with your browser's sign-in.

---

## Part 5: older tests, if you have time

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
