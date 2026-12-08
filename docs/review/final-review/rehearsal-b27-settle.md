# Rehearsal of build 27: settling two open points (group S)

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/rehearsal`, branch `rehearsal-r27` at `4a42077` (not moved, installed or rebuilt here). Evidence folder: `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/rehearsal-b27/`. Every `S-….txt` named below next to a `.png` of the same name is the page's `innerText` written by the spec at that moment. `S-S1-timeline-<n>.txt` files are timelines written by the spec (see S1). `S-…-state.txt` files hold the "Speech model" list's selected entry, its entries and whether "Re-transcribe" was enabled, read from the page by the spec (innerText does not say which entry is selected). `S-log.txt` is the spec's running log.

How it was driven: one spec `e2e/zz-rehearsal-S.spec.ts` (no helper files), run with the set-up file's command, one test at a time with `-g`, output folder `pw-out-S`. Runs: `S-run-1.log` (S1, "1 passed (54.0s)"; its walk c and d1 timelines were cut short by a fault in my sampler, see below), `S-run-2.log` (S1 again with the sampler fixed, "1 passed (1.0m)"), `S-run-3.log` (S2, failed at my own locator for "Valid for", before step 3), `S-run-4.log` (S2, "1 passed (10.7s)"), `S-run-5.log` (S2 again, waiting for the pairing screen to show the paired browser, "1 passed (11.9s)"). The `.png`/`.txt` files carry the state of the last run of each scenario (run 2 for S1, run 5 for S2). Files of run 1 that I kept under other names carry `-run1` in the name.

Status: finished.

---

## S1. The "Speech model" list right after the Transcript screen opens (card T1, step 4)

### What was done

Set-up not in the card: `installSpeechModel("tiny")` before step 1 (only "tiny" installed), as group B did.

1. Step 1. "Choose a library": typed a folder in "Library folder", "Rehearsal library S1" in "New library name", "Create a new library in that folder". "New project": "Lock test" in "Project name"; "University IRB", "GDPR", "HIPAA", "Funder DMP" were unticked; "This project holds identifiable information about people" was ticked; "Encrypt this project" ticked and grey (`S-log.txt` "S1 identifiable ticked; encrypt checked true disabled true"). Passphrase in "Passphrase" and "Passphrase again", "Create project", ticked "I have saved the recovery code", "Done" (S-S1-01-dialog.txt, S-S1-01-created.png/.txt).
2. Step 2. "Governance and records", clicked "Every identifiable source records its legal basis", in "Record a reason" typed a reason under "Reason" and a name under "Approved by", "Record reason", "Save changes", "Saved." (S-S1-02-saved.png/.txt), "Back to library".
3. Step 3. An 8-second tone `interview-kumasi.m4a` (made with ffmpeg) dropped on "Drop PDFs, EPUBs, images, audio or video here to attach them." (a DOM drop with a `text/uri-list`): "interview-kumasi.m4a — Stored; it needs review: Some details could not be confirmed, so the source is in the review queue." (S-S1-03-dropped.png/.txt).
4. Step 4. Clicked "interview-kumasi" in the list; the panel with "Play the recording and transcribe it" (S-S1-1-panel.png/.txt). Then the click on "Play the recording and transcribe it".

How the timeline was taken: in the same script call as the click, the spec started a sampler in the page that, every 25 ms for 5 seconds, read the screen and wrote a line only when something changed: the heading, the "Speech model" list's selected entry, all its entries, whether the list is greyed, whether "Re-transcribe" is there and enabled, and every line of the page's text that says "not installed" (other than the "(not installed)" marks). The spec also wrote every request of the page to the service with its time from the same zero. For the reload walks the sampler was started by the new page itself (zero = the start of the page's loading, so the first line comes at about 100 ms, when the page has its first content). A sampler that takes one look every 25 ms cannot see a state that lasts less than 25 ms.

### a, b. Five walks with only "tiny" installed (run 2; run 1 gave the same picture)

The request that tells the screen which tools and models are installed is `GET /tools` (the "Optional tools" catalogue): the screen sends it as it opens and puts the "(not installed)" marks on, and moves the list, only when it has answered. In every walk below the change from "medium" to "tiny" came right after `GET /tools` was answered (the request lines in each timeline).

- Walk 1, from the source's panel (S-S1-timeline-1.txt): 26 ms heading "Transcript", no list yet (S-S1-1-at-once.png/.txt: "Transcript", "Version", "Loading…"); 77 ms the list stands on "medium", entries "tiny (quickest, least accurate)", "small (fast)", "medium", "large-v3 (most accurate, slowest)", NO "(not installed)" mark, "Re-transcribe" there and enabled; 276 ms (`GET /tools` answered at 277 ms) the list stands on "tiny (quickest, least accurate)", entries "tiny (quickest, least accurate)", "small (fast) (not installed)", "medium (not installed)", "large-v3 (most accurate, slowest) (not installed)", "Re-transcribe" enabled. No later change. "medium" without marks: about 200 ms. In the end: S-S1-1-after-5s.png/.txt, which says "Speech model" / "tiny (quickest, least accurate)" / "small (fast) (not installed)" / "medium (not installed)" / "large-v3 (most accurate, slowest) (not installed)" / "Re-transcribe".
- Walk 2, from the panel (S-S1-timeline-2.txt): 30 ms "medium", no marks, "Re-transcribe" enabled; 51 ms "tiny (quickest, least accurate)" with the three marks. "medium" without marks: about 21 ms.
- Walk 3, from the panel (S-S1-timeline-3.txt): 52 ms "medium", no marks, enabled; 76 ms "tiny (quickest, least accurate)" with the marks. About 24 ms.
- Walk 4, page reloaded on the Transcript screen (S-S1-timeline-4.txt): 151 ms the list appears already on "tiny (quickest, least accurate)" with the marks (`GET /tools` had answered at 137 ms, before the list was drawn). "medium" was not seen at all.
- Walk 5, page reloaded (S-S1-timeline-5.txt): 125 ms "medium", no marks, enabled; 148 ms "tiny (quickest, least accurate)" with the marks. About 23 ms.
- Run 1 (S-S1-timeline-1-run1.txt … S-S1-timeline-5-run1.txt): "medium" without marks for about 206 ms (walk 1: 70 ms to 276 ms), 25 ms, 23 ms, 23 ms (walk 4, a reload) and 15 ms (walk 5, a reload).
- In every walk, while the list stood on "medium" without marks, "Re-transcribe" was there and enabled, and no line on the screen said that a model was not installed. In every walk the end state was "tiny (quickest, least accurate)" with "(not installed)" after the three others.

The longest time "medium" stood without marks: about 206 ms (run 1, walk 1, the first opening of the screen after the project was made; the first `GET /tools` took 268 ms then). This is what the larger rehearsal's second walk caught (B-r2-C4-04b-transcript-open.txt): a picture taken in that first moment.

### c. The `GET /tools` answer delayed by 4 seconds (run 2)

The spec let `GET /tools` reach the service at once and held its answer for 4 s before handing it to the page (Playwright's request interception on that one address, nothing else changed). The speech stand-in was held, so that a run, had one started, would have stayed visible. Timeline S-S1-timeline-c.txt (zero = the click on "Play the recording and transcribe it"):
- 35 ms: the list on "medium", entries without any "(not installed)", "Re-transcribe" there and enabled.
- At about 1 s, before the press (S-S1c-1-before-press.png/.txt, S-S1c-1-before-press-state.txt): "Speech model" / "tiny (quickest, least accurate)" / "small (fast)" / "medium" / "large-v3 (most accurate, slowest)" / "Re-transcribe"; selected "medium"; "Re-transcribe" enabled.
- Pressed "Re-transcribe" at 1083 ms. The screen sent `POST …/transcribe` at 1081 ms; the service answered 409 at 1103 ms with `{"error":{"code":"TOOL_NOT_INSTALLED","message":"A tool this needs is not installed on this computer. The Optional tools screen shows how to get it.","reason":"speech-medium"}}` (in the timeline file). For 38 ms (1088 ms to 1126 ms) the list and the button were greyed; from 1126 ms the screen says, in red, "The speech model “medium” is not installed on this computer, so nothing was transcribed with it. Install it from the Optional tools screen." and the list is back on "medium", without marks, "Re-transcribe" enabled again (S-S1c-2-right-after-press.png/.txt, S-S1c-2-right-after-press-state.txt). No run started: the stand-in held no transcription ("held speech runs: 0"), and no "Transcribing with …" line appeared. So it was refused, on the model "medium".
- 4060 ms: the delayed answer handed to the page; 4077 ms: the list moves to "tiny (quickest, least accurate)" and the entries get "small (fast) (not installed)", "medium (not installed)", "large-v3 (most accurate, slowest) (not installed)". The red line "The speech model “medium” is not installed on this computer, so nothing was transcribed with it. Install it from the Optional tools screen." STAYS, under a list that now shows tiny (S-S1c-3-after-answer.png/.txt, S-S1c-3-after-answer-state.txt; looked at the picture: "Speech model tiny (quickest, least accurate)" with the red line about "medium" under it). Still so 1.5 s later (S-S1c-4-later.png/.txt) and after the stand-in was released (S-S1c-5-after-release.png/.txt).
- Run 1 gave the same (S-S1c-1-before-press-run1.txt, S-S1c-2-right-after-press-run1.txt, S-S1c-3-after-answer-run1.txt and their `.png`, the same 409 answer in S-S1c-4-later-state-run1.txt).

### d. "tiny" and "medium" installed (run 2, timeline only)

`installSpeechModel("medium")` in the same test, then:
- From the panel (S-S1-timeline-d1.txt): 53 ms the list appears on "medium" with "small (fast) (not installed)" and "large-v3 (most accurate, slowest) (not installed)" (`GET /tools` had answered at 35 ms). No change after that.
- Reload (S-S1-timeline-d2.txt): 153 ms the same, at once with the marks (`GET /tools` answered at 146 ms).
- Run 1's reload walk d2 (S-S1-timeline-d2-run1.txt): 131 ms "medium" without any mark, 154 ms "medium" with "small (fast) (not installed)" and "large-v3 (most accurate, slowest) (not installed)". With medium installed the list stays on "medium"; only the marks come a moment later.

### e. What step 4 must say

On a computer as quick as this one, the person sees for a moment (here 15 ms to about 200 ms) the list on "medium" with no "(not installed)" after any entry, and "Re-transcribe" enabled; then the list moves to the installed model and the marks appear. The card's description of the settled state is right. What it does not say: a press of "Re-transcribe" in that moment (longer on a slow computer) is refused when "medium" is not installed, and its red line stays when the list then moves to the installed model, so the person sees a refusal about "medium" under a list that shows "tiny". New wording in CARDS below.

DIFFERS FROM BUILD 26'S REPORTS: not compared with build 26 here (S1 was walked only on build 27).

COULD NOT BE DONE HERE: a slow Mac (the slowness was made by holding the answer of `GET /tools` for 4 s); a real speech model (the stand-in); a look faster than 25 ms (a state that lasts less than 25 ms would not be in the timelines). The screenshots of the first moment in ordinary walks: the moment was too short for a screenshot; the timelines are the evidence for it, and the delayed walk c has the screenshots.

Fault in my own first run, not in the app: in run 1 the timelines of walks c and d1 stopped after the first lines because the sampler kept the zero of the reload before; they were taken again in run 2 (the run-1 copies are kept as S-S1-timeline-c-run1.txt and S-S1-timeline-d1-run1.txt and are not used).

---

## S2. The step to "Governance and records" in card T5 (step 3)

### What was done (run 5)

1. Step 1. "Choose a library", "Rehearsal library S2", "Create a new library in that folder". "New project", "Web test", the four boxes unticked, "This project holds identifiable information about people" ticked, "Encrypt this project" ticked and grey (`S-log.txt` "S2 identifiable ticked; encrypt checked true disabled true"; S-S2-01-dialog.txt), passphrase twice, "Create project", "I have saved the recovery code", "Done" (S-S2-01-created.png/.txt).
2. Step 2. On the Library screen clicked "Browser extension", then "Show a pairing code": "A pairing code is showing. It is valid for 5 minutes." / "Pairing code" / the code / "Valid for 5:00", "Port 43811" (S-S2-02a-code-shown.png/.txt). The built extension in a second headless Chromium, its popup page opened in a tab, as group B did (S-S2-02b-popup-before-pair.png/.txt was taken while the popup still said "Loading…", so it shows nothing of the pairing page); typed into its fields "Port" and "Pairing code" the port and the code, "Pair": "Paired with the desktop app (port 43811). Unpair" / "No project allows browser capture. Allow it in a project's rules in the desktop app." / "Pairing done. Choose a project below." (S-S2-02c-popup-paired.png/.txt). The app's screen changed 2549 ms after the pairing (`S-log.txt`).
3. Where step 3 starts, before pressing anything (S-S2-03a-where-step3-starts.png/.txt, looked at): the "Browser extension" screen. Its text begins "Back to library" / "Browser extension", and it says "The code was used: chrome-extension://ngmaebojohmcajhokfpbbdkabhimmabk was paired, and the code can't be used again. Show a new code to pair another browser." and under "Paired browsers" the extension with "Revoke". The spec listed every link and button on the screen (S-S2-03a-controls.txt): "link: Back to library", "button: Show a new code", "button: Revoke". There is NO "Governance and records" link or button on this screen, and the screen has no header with the Library's links (only the link "Back to library" at the top left).
4. How a person gets there: "Back to library" (top left) opens the Library screen, whose header holds "Lock project", "New recovery code…", "Recheck project", "Import", "Capture from the web", "Find and acquire", "Review queue", "Governance and records", "Appearance", "Zotero", "Search sources", "Your library", "Browser extension", "Optional tools", "Watched folders", "About and third-party notices", "Switch library" (S-S2-03b-back-on-library.png/.txt, looked at: "Governance and records" in the first row of the header). Clicked "Governance and records": the screen opens with the heading "Governance" (S-S2-03-heading.txt), the text beginning "Back to library" / "Governance" / "Audit log" / "Fieldwork" / "Move library" / "Missing files" / "Project" / "Web test" / "Governance" / "These rules are checked on every capture, import, change and export in this project. …", and the box "Capture methods" with "Browser capture: pages and posts saved with the browser extension" and "Downloader: videos and posts saved from their links on the Capture screen" (S-S2-03c-governance.png/.txt).

Step 3 must say: "In the app press “Back to library”, then open “Governance and records”, box “Capture methods”." (The rest of step 3 as the owner has it.)

COULD NOT BE DONE HERE: the extension in the owner's own browser (a second headless Chromium with the built extension, its popup page in a tab); steps 4 to 6 were not walked (not asked).

---

## CARDS

### T1, step 4 — CHANGES

New text of step 4:

4. Click the recording's title in the list, then “Play the recording and transcribe it”. Wait a second, then under “Speech model” check that a model you have installed is shown (the list starts on “medium” if you have installed it, otherwise on the most accurate model you have installed; a model that is not installed has “(not installed)” after its name). For a moment after the screen opens the list may show “medium” with no “(not installed)” after any name; do not press “Re-transcribe” then. Press “Re-transcribe”.

Evidence: S-S1-timeline-1.txt to S-S1-timeline-5.txt and S-S1-timeline-1-run1.txt to S-S1-timeline-5-run1.txt (the moment: 15 ms to about 206 ms; the end state), S-S1-1-after-5s.png/.txt (the end state), S-S1c-1-before-press.png/.txt (the moment, made long).

### T1, "You should see" for step 4 — CHANGES

New text of its step 4 part (the rest of "You should see" as the owner has it, with group B's addition at step 8):

Step 4: after that moment the list shows a model you have installed, and no line saying “… is not installed on this computer. …”; after “Re-transcribe”: “Transcribing with the … model. This can take several minutes. …” and a button “Stop transcribing”. A fault seen in the rehearsal: “Re-transcribe” pressed during that moment, with “medium” not installed, starts nothing and shows “The speech model “medium” is not installed on this computer, so nothing was transcribed with it. Install it from the Optional tools screen.”, and this line stays when the list then moves to your model.

Evidence: S-S1c-2-right-after-press.png/.txt, S-S1c-3-after-answer.png/.txt, S-S1-timeline-c.txt (the 409 answer "speech-medium"). The words after “Re-transcribe” (“Transcribing with the … model. …”, “Stop transcribing”) were not walked here; they rest on group B (B-C4-04c-running.txt).

### T5, step 3 — CHANGES

New text of its opening words: "In the app press “Back to library”, then open “Governance and records”, box “Capture methods”." The rest of step 3 as the owner has it.

Evidence: S-S2-03a-where-step3-starts.png/.txt and S-S2-03a-controls.txt (no such link on the screen where step 3 starts; only "Back to library"), S-S2-03b-back-on-library.png/.txt (the link in the Library's header), S-S2-03c-governance.png/.txt and S-S2-03-heading.txt (heading "Governance", box "Capture methods").

---

## TEXT CHANGES FOR THE OWNER'S FILE

1. Card T1, step 4.
   - OLD (`grep -F -c` in `docs/review/test-build-26.md`: 1): Under “Speech model” check that a model you have installed is shown (the list starts on “medium” if you have installed it, otherwise on the most accurate model you have installed; a model that is not installed has “(not installed)” after its name).
   - NEW: Wait a second, then under “Speech model” check that a model you have installed is shown (the list starts on “medium” if you have installed it, otherwise on the most accurate model you have installed; a model that is not installed has “(not installed)” after its name). For a moment after the screen opens the list may show “medium” with no “(not installed)” after any name; do not press “Re-transcribe” then.
   - Evidence: S-S1-timeline-1.txt … S-S1-timeline-5.txt, S-S1-timeline-1-run1.txt … S-S1-timeline-5-run1.txt, S-S1-1-after-5s.png/.txt, S-S1c-1-before-press.png/.txt.
2. Card T1, "You should see", step 4.
   - OLD (`grep -F -c`: 1): Step 4: the list shows a model you have installed, and no line saying “… is not installed on this computer. …”;
   - NEW: Step 4: after that moment the list shows a model you have installed, and no line saying “… is not installed on this computer. …”;
   - and, after “… and a button “Stop transcribing”.” of step 4 (OLD, `grep -F -c`: 1: and a button “Stop transcribing”. Step 5:), NEW: and a button “Stop transcribing”. A fault seen in the rehearsal: “Re-transcribe” pressed during that moment, with “medium” not installed, starts nothing and shows “The speech model “medium” is not installed on this computer, so nothing was transcribed with it. Install it from the Optional tools screen.”, and this line stays when the list then moves to your model. Step 5:
   - Evidence: S-S1c-2-right-after-press.png/.txt, S-S1c-3-after-answer.png/.txt, S-S1-timeline-c.txt.
3. Card T5, step 3.
   - OLD (`grep -F -c`: 1): In the app open “Governance and records”, box “Capture methods”.
   - NEW: In the app press “Back to library”, then open “Governance and records”, box “Capture methods”.
   - Evidence: S-S2-03a-where-step3-starts.png/.txt, S-S2-03a-controls.txt, S-S2-03b-back-on-library.png/.txt, S-S2-03c-governance.png/.txt, S-S2-03-heading.txt.

---

## FAULTS MET

- Transcript screen: for a moment after it opens (here 15 ms to about 206 ms; 4 s when the answer of `GET /tools` was held) the "Speech model" list stands on "medium" with no "(not installed)" marks and "Re-transcribe" is enabled, although "medium" is not installed (S-S1c-1-before-press.png; timelines S-S1-timeline-1.txt to -5.txt). A person following card T1 would meet it only by pressing "Re-transcribe" within that moment, or on a slow computer.
- A press of "Re-transcribe" in that moment is refused with "The speech model “medium” is not installed on this computer, so nothing was transcribed with it. Install it from the Optional tools screen.", and when the list then moves to "tiny (quickest, least accurate)" the red line about "medium" stays under it (S-S1c-3-after-answer.png). Confusing: the screen shows tiny and a refusal about medium. A person following the cards would meet it only in the case above.
- Card T5 step 3 says "In the app open “Governance and records”" while the person is on the "Browser extension" screen, which has no such link, only "Back to library" (S-S2-03a-where-step3-starts.png). A person following card T5 meets it every time; the fix is the new step 3 text above.

---

## End

The spec `e2e/zz-rehearsal-S.spec.ts` was removed by its exact name (no helper files were made). `git -C /home/user/AlexandrineOxiana/.claude/worktrees/rehearsal status --short` is then empty. `pgrep -fa "library-service|vite|media_worker|chromium"` shows nothing (exit 1): no process of mine, or of anyone, with those names is left. All five runs ended in the foreground. The evidence files, `S-log.txt`, the run logs and `pw-out-S` stay in the scratch folder for the checker.
