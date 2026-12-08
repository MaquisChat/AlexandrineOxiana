# Check of the build 27 settle rehearsal report (group S)

Report checked: /home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/rehearsal-b27-settle.md
Evidence folder: /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/rehearsal-b27 (files S-*, plus the two group B files the report names).
Owner's cards: /home/user/AlexandrineOxiana/docs/review/test-build-26.md, Part 2 (lines 70 to 165).

Claims checked: 80 (quoted screen words in S1 and S2 by grep -F, every time and order in the eleven S1 timelines and in S-log.txt, the run logs, the four OLD strings, and the three card sentences). No .png was opened: every point could be settled from a .txt.

## What holds

- All times and durations of walks 1 to 5 (run 2 and run 1), walk c, d1, d2 and d2 of run 1 match the timeline files: 77 to 276 ms (about 200 ms), 30 to 51, 52 to 76, walk 4 straight to tiny at 151 ms with GET /tools answered at 137 ms, 125 to 148; run 1: 70 to 276 (206), 26 to 51 (25), 27 to 50 (23), 182 to 205 (23), 144 to 159 (15); walk c: 35 ms medium, greyed 1088 to 1126 ms, 409 answered at 1103 ms with reason "speech-medium", answer handed at 4060 ms, list to tiny at 4077 ms with the red line kept; d1 53 ms after GET /tools at 35 ms; d2 153 ms after 146 ms; d2 run 1 131 ms then 154 ms.
- The quoted screen words of walk c ("Speech model" list entries, the red line "The speech model “medium” is not installed on this computer, so nothing was transcribed with it. Install it from the Optional tools screen.", "held speech runs: 0") are in S-S1c-1 to S-S1c-5 and their state files. The run 1 409 answer is in S-S1c-4-later-state-run1.txt (at 1098 ms).
- S-S1-1-at-once.txt holds "Transcript", "Version", "Loading…"; S-S1-1-after-5s.txt holds the end state as quoted.
- S2 steps 2 to 4: "A pairing code is showing. It is valid for 5 minutes.", "Valid for 5:00", "Port 43811", the popup lines, the "The code was used: …" line, the controls list ("header element present: false", only "link: Back to library", "button: Show a new code", "button: Revoke"), the Library header list, the heading "Governance", the box "Capture methods" and its two entries are all in the files named. "2549 ms" is in S-log.txt.
- Run results in S-run-1.log, S-run-2.log, S-run-4.log, S-run-5.log, and the failed run 3 at the "Valid for" locator, are as stated.
- The group B files the report leans on exist: B-r2-C4-04b-transcript-open.txt shows the unmarked list, and B-C4-04c-running.txt holds "Transcribing with the tiny model. This can take several minutes. …" and "Stop transcribing".

## OLD strings (grep -F -c in docs/review/test-build-26.md)

1. "Under “Speech model” check that a model you have installed is shown (… after its name)." : 1.
2. "Step 4: the list shows a model you have installed, and no line saying “… is not installed on this computer. …”;" : 1.
3. "and a button “Stop transcribing”. Step 5:" : 1.
4. "In the app open “Governance and records”, box “Capture methods”." : 1.

All four give exactly 1.

## Problems

1. Claim (S1 a, b): "In every walk below the change from “medium” to “tiny” came right after `GET /tools` was answered." In S-S1-timeline-1.txt the change is sampled at 276 ms and the answer of GET /tools is logged at 277 ms, so in walk 1 of run 2 the change comes first in the file, not after. The report itself writes "276 ms (`GET /tools` answered at 277 ms)" without remarking on the order. File: S-S1-timeline-1.txt.

2. Claim (S1 a, b): "the first `GET /tools` took 268 ms then". In S-S1-timeline-1-run1.txt GET /tools was sent at 11 ms and answered at 268 ms: 268 ms is the time of the answer from the click, the request took 257 ms. File: S-S1-timeline-1-run1.txt.

3. Claim (S1 c): "Still so 1.5 s later (S-S1c-4-later.png/.txt)". S-log.txt has "snap S1c-3-after-answer" at 43.405 s and "snap S1c-4-later" at 45.317 s (1.9 s), and the state files give 4743 ms and 6651 ms (1.9 s). Files: S-log.txt, S-S1c-3-after-answer-state.txt, S-S1c-4-later-state.txt.

4. Claims (S1 step 1 and S2 step 1): the words "Choose a library", "Library folder", "New library name", "Create a new library in that folder", "I have saved the recovery code" and "Done" are in no S- evidence file (grep -F over every S-* file gives nothing). The files named (S-S1-01-dialog.txt, S-S1-01-created.txt, S-S2-01-dialog.txt, S-S2-01-created.txt) show only the New project dialog and the Library screen after it. These are the card's words repeated, not seen on a saved screen.

5. Claim (S1 step 2): "in “Record a reason” typed a reason under “Reason” and a name under “Approved by”, “Record reason”". None of "Record a reason", "Reason", "Approved by", "Record reason" is in S-S1-02-saved.txt (grep -F -c gives 0 for each) nor in any other S1 file. Only "Save changes", "Saved." and "Every identifiable source records its legal basis" are there. File: S-S1-02-saved.txt.

6. Claim (S2 step 2): "clicked “Browser extension”, then “Show a pairing code”". No screen text holds "Show a pairing code". The page text right after the click (S-S2-02a-code-shown.txt) says "Choose “Show a new code” below." and has the button "Show a new code"; S-S2-03a-controls.txt lists "button: Show a new code". The words occur only in S-run-3.log, as the spec's locator (getByRole button name). So the report quotes the button's accessible name, not what a person reads, and it does not notice that card T5 step 2 (line 70 of the owner's file) uses the same words "Show a pairing code" while the screen shows "Show a new code". Whether the button read "Show a pairing code" before the first click is not in any evidence file (no picture was taken before the click). Files: S-S2-02a-code-shown.txt, S-S2-03a-controls.txt, S-run-3.log.

7. Card T1 step 4, NEW text (task point 3). The evidence supports the fault (a moment with "medium" unmarked and "Re-transcribe" enabled), but the new wording does not prepare a person on a slow computer:
   - "Wait a second" is not enough when GET /tools is slow: in walk c (S-S1-timeline-c.txt) the unmarked "medium" stood for about 4 s, and the press at about 1.1 s was refused. The text gives no sign to wait for. A sign the evidence supports: wait until "(not installed)" stands after the models you have not installed, or until the list shows your model (in every walk the marks and the move came in the same sample).
   - The text says what not to do ("do not press “Re-transcribe” then") but not what to do if, after the second, the list still shows "medium" without marks: wait longer.
   - A person who has installed every model never sees a "(not installed)" mark, so "the list may show “medium” with no “(not installed)” after any name; do not press “Re-transcribe” then" would tell them never to press. Not rehearsed with all models installed; the d walks (tiny and medium installed) show that with "medium" installed the list stays on "medium" and only the marks come later.
   - The warning stands after the check it is meant to precede; a reader reads "Wait a second, then … check" first and the reason for the wait only afterwards.
   File: S-S1-timeline-c.txt, S-S1-timeline-d1.txt, S-S1-timeline-d2-run1.txt.

8. Card T1 "You should see", step 4, NEW text (task point 3). "after that moment the list shows a model you have installed" is supported (end state in every walk). The added fault sentence is supported word for word (S-S1c-2-right-after-press.txt, S-S1c-3-after-answer.txt). But a person who did press during the moment is not told what follows: whether pressing "Re-transcribe" again once the list shows the installed model starts a run, and whether the red line about "medium" then goes away, was not rehearsed (walk c never pressed a second time; S-S1c-5-after-release.txt still shows the red line). The new text leaves that person with a refusal about "medium" under a list that shows "tiny" and no next step.

## Card T5 step 3 (task point 3)

Supported. S-S2-03a-where-step3-starts.txt and S-S2-03a-controls.txt show the Browser extension screen with no "Governance and records" link and no header, only "Back to library"; S-log.txt says "Governance and records links on the screen where step 3 starts: 0"; S-S2-03b-back-on-library.txt holds "Governance and records" in the Library header; S-S2-03c-governance.txt and S-S2-03-heading.txt give the heading "Governance" and the box "Capture methods". Nothing here depends on the computer's speed, apart from the pairing line on the app's screen that changed 2549 ms after the pairing (S-log.txt), which step 3 does not rely on. The related wording fault in step 2 ("Show a pairing code" against "Show a new code" on the screen) is problem 6.

## Other remarks (not counted as problems)

- S-log.txt gives "S1c pressed at 1083 ms" while S-S1-timeline-c.txt has the POST sent at 1081 ms; the press time is the moment the click call returned, so it comes after the request. The report gives both numbers as the files have them.
- The report's own run-1 note (walks c and d1 cut short) matches S-log.txt ("timeline c: 2 lines", "timeline d1: 2 lines" in run 1).

## Verdict

Problems: the timeline figures and the screen words of the key walks hold, and the four OLD strings each count 1, but three small time or order slips, several quoted control names with no evidence file behind them (one of which, "Show a pairing code", differs from the screen's "Show a new code"), and a T1 step 4 wording that does not prepare a person on a slow computer or with every model installed mean the report should be corrected before its T1 changes go to the owner. The T5 step 3 change is supported as written.
