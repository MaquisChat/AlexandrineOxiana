# Task: bring the owner's six test cards and the "one file" up to build 27 (text only)

You have none of the earlier context; this brief is complete. You change text in one scratch file, write one
script and one new document, and add one line to an existing document. You run no tests, start no app, commit
nothing, push nothing. Use absolute paths. A command that a permission check refuses is NOT tried again in
another spelling or with another tool: report it. Remove only files you created yourself, by exact name.
No model name anywhere. No person's name, no e-mail address (the repository is public). Plain words.

`S` = `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad`
`R` = `/home/user/AlexandrineOxiana`

## What exists

- The project's owner (not a programmer) tests a Mac app with "check cards". The cards live as JSON inside
  `S/page/mac-checks-build-23.html`, in `<script type="application/json" id="checks"> … </script>`:
  `{build, ready, notice, sections:[{id, title, intro, checks:[…]}]}`. The six cards of this task are all in the
  section `build24` and have the ids `b24-1`, `b24-2`, `b24-3`, `b24-4`, `b24-5` and `b25-1`.
- `S/b26/onefile26.py` generates the owner's "one file" `R/docs/review/test-build-26.md` from that JSON, word for
  word. In that file the six cards are `### T1.` … `### T6.` (T1 = `b24-1`, … T5 = `b24-5`, T6 = `b25-1`).
- The cards were walked again in the running app of build 27. The result is
  `R/docs/review/final-review/rehearsal-b27.md`. Its section **6, "TEXT CHANGES FOR THE OWNER'S FILE"**, lists
  10 changes, each with the card, `OLD` (text that occurs exactly once in `test-build-26.md`), `NEW`, and evidence.
  Read its sections 5 (CARDS) and 6 in full. Do NOT use anything from its section 4 (NOT SETTLED).
- Two card sentences were then settled by a second, short rehearsal. The coordinator's rulings on it are in
  `R/.superpowers/sdd/PLAN/task-B27-settle-rulings.md`. Its part **"TEXT CHANGES"** lists further changes in the
  same form (card, OLD, NEW). They are applied exactly like the ten. Its part "NOT TO BE WRITTEN" names
  things you must not put into any card.

## What to do

### 1. Keep a copy
Copy `S/page/mac-checks-build-23.html` to `S/page/mac-checks-build-23.before-b27.html` (if that copy does not
exist yet).

### 2. Apply the text changes to the JSON
For each change (the 10 of section 6, then those of the settle rulings): find the JSON string of that card which
holds the OLD text (the one file adds markup the JSON may not have, such as the step number "2. " or
"**You should see:** "; match the words, not the markup) and replace OLD by NEW inside it. Every OLD must be
found exactly once in the JSON of its card; if one is not, do NOT guess: leave it and report it. Keep curly
quotes and all punctuation exactly as the source has them. If a settle change touches the same sentence as one
of the ten, the settle rulings say which text is the final one; follow them.

### 3. Four additions to the cards' "why" texts (ruled by the coordinator)
Append to the END of the card's `why` string, after one space:
a. `b24-1` (T1): `Build 27: the “Speech model” list stays on the model of a transcription that has ended (rehearsed).`
b. `b24-2` (T2): `Build 27: a click on the title of the source whose panel is open shows the source as it is now (rehearsed).`
c. `b24-3` (T3): `Build 27 changed how a destruction overwrites a file: it now checks that the file is still the one it looked at. That could only be tested on Linux, so your run of this card is the first on a Mac. If a destruction fails or says something new, please tell me at once.`
d. `b25-1` (T6): `Build 27 changed how a destruction overwrites a file (see the card “Destroy raw data: what goes and what stays”); your run of this card is among the first on a Mac.`
Change no other `why`, no `title` of a card, no `options`, no `minutes`.

### 4. The page's top fields
- `build`: 27.
- `notice`: replace by exactly this text, with the time read from the clock at the moment you write it
  (`TZ=America/Chicago date +"%-I:%M %P"`; never from memory), in place of `<TIME>`:

  `8 December, <TIME> Central: build 27 is requested (GitHub is making it from “Build request 27: …”). It holds everything build 26 held, so please use it for every card. All six cards of “What builds 24 to 27 changed” were walked again in the running app of build 27, and their words are corrected where the app differs. Two things are new for you. In the card “Lock during a scan reading” a plain click on the PDF's title now shows its new state; you no longer press “Close” first. And build 27 changed how a destruction overwrites a file, which could only be tested on Linux: the two destruction cards are its first run on a Mac, so if a destruction fails or says something new, please tell me at once. Still open from you: decision 41 and the three unread groups of scheduled-checks sentences.`

- Section `build24`: `title` becomes `What builds 24 to 27 changed: locking, destroying and saved pages`. In its
  `intro`, the last sentence `The cards need the Mac app of build 26 (it holds everything build 24 held).`
  becomes `The cards need the Mac app of build 27 (it holds everything build 24 held). All six were walked again in the running app of build 27 on 8 December.` Change nothing else in the intro.
- Section `start`: `title` `Getting and starting build 26` becomes `Getting and starting build 27`; in its cards
  the three strings that name `"Build request 26: …"` name `"Build request 27: …"` instead. Report each changed
  string. If any other string on the page names build 26 as the build to get or to use, report it (do not change it).
- Change nothing else on the page (no other section, no other card).

The JSON must still parse, hold the same number of sections (13) and the same number of cards (80), and every
card must keep its `id`. In the HTML a `<` inside the JSON is written `<`: keep that (write the JSON back
the same way the file has it now; look at how `S/b26/` scripts or the file itself do it before you write).

### 5. The one file for build 27
Make the folder `S/b27` if it is missing. Copy `S/b26/onefile26.py` to `S/b27/onefile27.py` and change ONLY its
fixed texts and its output paths:
- output: `R/docs/review/test-build-27.md` (the script must not touch `test-build-26.md`); the two codes files
  become `R/docs/review/final-review/test-build-27-codes.json` and `S/b27/onefile27-codes.json`;
- title: `# Build 27: what to test, and everything I need from you, in one file`;
- the paragraph that begins `**If you started with the file for build 25:**` is replaced by:
  `**If you started with the file for build 26:** everything you already answered stays valid, and a test you already did need not be done again, with one exception: please do one destruction test (T3 or T6) on build 27, for the reason given below. One step is easier now: in T2, step 7, you no longer press “Close” first; a plain click on the PDF's title shows its new state. The other changed sentences are small and are in T1, T3 (step 8), T4, T5 (step 6) and T6 (step 4).`
- every "build 26" / "Build request 26" in the fixed header and part headings becomes build 27 /
  "Build request 27" where it names the build to get and test; the "Part 2" heading and its list line become
  `six tests of what builds 24 to 27 changed`, and the sentence after it ends with
  `I did each of these six step by step in the running app of build 27 before writing it down, and the words in quotes are read from the screen.`;
- the `main` question: `It still holds build 17; builds 18 to 27 wait for your word. If the six tests of Part 2 go well, may I move main up to build 27?` (keep the script's own wording and markup otherwise; only the numbers change), and its `yes` line names build 27;
- the paragraph that begins `**What build 26 changes that you can see:**` becomes:
  `**What build 27 changes that you can see:** a click on the title of the source whose panel is open now shows the source as it is now (test T2); on the Transcript screen the “Speech model” list stays on the model of a transcription that has ended (test T1). **Under the hood:** the raw download files of a link capture and the unpacked files of a Bulk import now leave the working folder as soon as each item is done; and every overwrite of a destruction now checks that the file is still the one it looked at. That last change could only be tested on Linux. Tests T3 and T6 are its first run on a Mac: if a destruction fails or says something new, please tell me at once. One case is not covered by it: a library kept in a cloud-synced folder. **What I am doing meanwhile:** listed follow-ups that need no answer from you. The screens for scheduled profile checks wait for `R1` to `R3` or `S a`. Nothing in this file waits for my work.`
Run it: `python3 S/b27/onefile27.py`. The time in "Written …" must come from the clock as the script already does.

Then add ONE line at the very top of `R/docs/review/test-build-26.md` (above its title, followed by one empty
line), and nothing else in that file:
`> **Replaced on 8 December by [test-build-27.md](test-build-27.md).** Build 27 holds everything build 26 held; your answers so far stay valid.`

### 6. Check your work and report
- For each applied change: in `test-build-27.md` the NEW text (without one-file markup differences) occurs
  exactly once and the OLD text does not occur (`grep -F -c`). List any that fail.
- `diff` Part 2 of `test-build-26.md` (from `## Part 2` to `## Part 3`) against the same part of
  `test-build-27.md`: every differing line must come from one of the changes above. Give the number of differing
  lines and quote any line that differs for another reason.
- List every line of `test-build-27.md` that still contains `26` (line number and the first 120 characters), so
  the coordinator can judge each.
- JSON parses; sections and cards counted (before and after); the six card ids present; `build` is 27.
- `diff` of the HTML file against its `.before-b27` copy touches ONLY the JSON block (say how you checked).

Report (short, no file dumps): what was changed where (counts), every OLD that was not found, the old/new of
each title/intro/start-card string you changed, the check results, anything uncertain.

## Note for a checker (added by the coordinator while the work ran)
The writer's files in `R/docs` are committed as they appear (a rule of this repository). So `git diff` may show
nothing. The state BEFORE the writer's work is commit `9ea32b1`: compare with
`git -C /home/user/AlexandrineOxiana diff 9ea32b1 -- docs/review/test-build-26.md` (and likewise for other files).
