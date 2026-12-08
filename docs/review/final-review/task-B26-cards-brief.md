# Task: bring the owner's six test cards and the "one file" up to build 26 (text only)

You have none of the earlier context; this brief is complete. You change text in two scratch files and write one
new document. You run no tests, start no app, commit nothing, push nothing. Use absolute paths.
A command that a permission check refuses is NOT tried again in another spelling or with another tool: report it.
Remove only files you created yourself, by exact name. No model name anywhere. Plain words.

`S` = `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad`
`R` = `/home/user/AlexandrineOxiana`

## What exists

- The project's owner (not a programmer) tests a Mac app with "check cards". The cards live as JSON inside
  `S/page/mac-checks-build-23.html`, in `<script type="application/json" id="checks"> … </script>`:
  `{build, ready, notice, sections:[{id, title, intro, checks:[…]}]}`. The six cards of this task have the ids
  `b24-1`, `b24-2`, `b24-3`, `b24-4`, `b24-5` (section `build24`) and `b25-1` (section `latest`).
- `S/b26/onefile.py` generates the owner's "one file" `R/docs/review/test-build-25.md` from that JSON, word for
  word. In that file the six cards are `### T1.` … `### T6.` (T1 = `b24-1`, … T5 = `b24-5`, T6 = `b25-1`).
- The cards were walked again in the running app of build 26. The result is
  `R/.superpowers/sdd/PLAN/rehearsal-b26.md`. Its section **6, "TEXT CHANGES FOR THE OWNER'S FILE"**, lists
  17 changes, each with the card, `OLD` (text that occurs exactly once in `test-build-25.md`), `NEW`, and evidence.
  Read section 5 (CARDS) and section 6 in full. Do not use anything from its section 4 (NOT SETTLED).

## What to do

### 1. Keep a copy
Copy `S/page/mac-checks-build-23.html` to `S/page/mac-checks-build-23.before-b26.html` (if that copy does not
exist yet).

### 2. Apply the 17 text changes to the JSON
For each change of section 6: find the JSON string of that card which holds the OLD text (the one file adds
markup the JSON may not have, such as the step number "2. " or "**You should see:** "; match the words, not the
markup) and replace OLD by NEW inside it. Every OLD must be found exactly once in the JSON of its card; if one is
not, do NOT guess: leave it and report it. Keep curly quotes and all punctuation exactly as section 6 has them.

### 3. Three more changes in the cards (ruled by the coordinator; evidence in the rehearsal's report)
a. Card `b25-1` (T6), its "why" text: after `Not rehearsed: a real speech model (the box may then stay for a few seconds), Finder`
   make it read `Not rehearsed: a real speech model (the box may then stay for a few seconds), a recording of several minutes (a short sound was used and the transcription was held), Finder`.
b. Card `b25-1` (T6), step 6: `Look again a few minutes later.` becomes `Look again a few minutes later (in the rehearsal: one minute later).`
c. Card `b24-1` (T1), its "why" text begins `Build 24:`; leave it. But wherever a card's "why" or title says the
   card was rehearsed, do not change it. (Nothing to do here; listed so that you do not "improve" these.)

### 4. The page's top fields
- `build`: 26.
- `notice`: replace by exactly this text, with the time read from the clock at the moment you write it
  (`TZ=America/Chicago date +"%-I:%M %P"`; never from memory), in place of `<TIME>`:

  `8 December, <TIME> Central: build 26 is requested (GitHub is making it from “Build request 26: …”). All six cards of “What builds 24 and 25 changed” were walked again in the running app of build 26, and their words are corrected where the app differs. One correction matters for build 25 as well: in the card “Lock during a scan reading”, clicking the PDF's title again does not show anything new; press “Close” in the source's panel and then click the title. Build 26 holds everything build 25 held, so please use it for every card. Still open from you: decision 41 and the three unread groups of scheduled-checks sentences.`

- In the sections `build24` and `latest`: if the `title` or `intro` tells the reader to use build 25, or says the
  cards were rehearsed on build 25, change that to build 26 with as few words changed as possible. Report the old
  and the new text of every such field. Change nothing else on the page (no other section, no other card).
- In section `start` (the cards about getting the build): wherever a card names "build 25" or
  "Build request 25", make it build 26 / "Build request 26". Report each changed string.

The JSON must still parse, hold the same number of sections and the same number of cards (80), and every card
must keep its `id`. In the HTML, a `<` inside the JSON is written `<`: keep that.

### 5. The one file for build 26
Copy `S/b26/onefile.py` to `S/b26/onefile26.py` and change ONLY its fixed texts and its output path:
- output: `R/docs/review/test-build-26.md` (leave `test-build-25.md` untouched by the script);
  if the script also writes a codes file (`onefile-codes.json` or `test-build-25-codes.json`), write
  `R/docs/review/final-review/test-build-26-codes.json` and `S/b26/onefile26-codes.json` instead;
- title: `# Build 26: what to test, and everything I need from you, in one file`;
- every "build 25" / "Build request 25" in the fixed header and part headings becomes build 26 / "Build request 26"
  where it names the build to get and test; "Part 2" heading and its list line become
  `six tests of what builds 24, 25 and 26 changed`, and the sentence after it stays but ends with
  `I did each of these six step by step in the running app of build 26 before writing it down, and the words in quotes are read from the screen.`;
- the `main` question: `It still holds build 17; builds 18 to 26 wait for your word. If the six tests of Part 2 go well, may I move main up to build 26?` (keep the script's own wording and markup otherwise; only the numbers change), and its `yes` line names build 26;
- the paragraph that begins `**What I am building meanwhile:**` becomes:
  `**What build 26 changes that you can see:** on the Governance screen the list under “Due for destruction” fills as soon as “Save changes” says “Saved.” (tests T3 and T6); on the Transcript screen the “Speech model” list starts on a model you have installed (test T1). Under the hood, a file the app has stored leaves its working folder at once. **What I am building meanwhile:** four follow-ups of that last point, and two small screen faults the rehearsal found (a source's panel does not show new state when its title is clicked again; the “Speech model” list jumps back to “medium” when a run ends). Nothing in this file waits for them.`
- directly under the line `Written … US Central.` add one line:
  `**If you started with the file for build 25:** one step there was wrong. In T2, step 7, clicking the PDF's title again does not show anything new; press “Close” in the source's panel and then click the title. Everything you already answered stays valid.`
Run it: `python3 S/b26/onefile26.py`. The time in "Written …" must come from the clock as the script already does.

Then add ONE line at the very top of `R/docs/review/test-build-25.md` (above its title), and nothing else in that file:
`> **Replaced on 8 December by [test-build-26.md](test-build-26.md).** One step here was wrong: in T2, step 7, clicking the PDF's title again does not show anything new; press “Close” in the source's panel and then click the title.`

### 6. Check your work and report
- For each of the 17 changes: in `test-build-26.md` the NEW text (without one-file markup differences) occurs
  exactly once and the OLD text does not occur (`grep -F -c`). List any that fail.
- `diff` Part 2 of `test-build-25.md` (from `## Part 2` to `## Part 3`) against the same part of
  `test-build-26.md`: every differing line must come from one of the changes above. Give the number of differing
  lines and quote any line that differs for another reason.
- List every line of `test-build-26.md` that still contains `25` (line number and the first 120 characters), so
  the coordinator can judge each.
- JSON parses; sections and cards counted (before and after); the six card ids present.

Report (short, no file dumps): what was changed where (counts), every OLD that was not found, the old/new of each
intro/title/start-card string you changed, the three check results, anything uncertain.
