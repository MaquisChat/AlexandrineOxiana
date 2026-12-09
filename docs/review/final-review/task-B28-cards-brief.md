# Task: bring the owner's checks page up to build 28 (text only)

You have none of the earlier context; this brief is complete. You change text in one scratch file (the checks
page) and write one small script of your own. You run no tests, start no app, build nothing, install nothing,
commit nothing, push nothing, and you publish nothing (the coordinator publishes the page). Two other agents are
using this machine for tests: start nothing heavy. Use absolute paths. A command that a permission check refuses
is NOT tried again in another spelling or with another tool: report it. Remove only files you created yourself,
by exact name. Never `git stash`. Do not edit anything under `R/docs/` (the one file for build 28 is a separate
task, `task-B28-docs-brief.md`, which runs AFTER you and reads the page you leave). No model name anywhere. No
person's name, no e-mail address (the repository is public). Plain words.

`S` = `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad`
`R` = `/home/user/AlexandrineOxiana`
`P` = `R/.superpowers/sdd/PLAN`

## The goal

The owner (not a programmer) tests the Mac app by following "check cards" on a web page. Build 28 was requested on
8 December 2026 at 5:35 pm US Central (commit 918b327 on the branch `claude/pdf-reader-highlights`). It holds
everything of build 27 plus a few changes. Build 27 never got a Mac app (GitHub gave its build no Mac machine), so
the newest Mac app before build 28 is build 26, and the page carries an ON HOLD notice for build 27. Your work makes
the page speak of build 28: its first card asks the owner to see that build 28's Mac run is green, and the six
hands-on cards carry the words the rehearsal of build 28 found in the running app.

**The rule behind every word you write into a card: nothing is taken from reading code.** Every changed card
sentence comes from a text change whose words were read from the screen of the running app of build 28 (the
`.txt` evidence), checked by an agent who had not seen the app, and ruled by the coordinator. You do not write card
sentences of your own; you apply the ruled changes exactly.

**Build 28 is REQUESTED, NOT CONFIRMED.** A build is called testable only when its Mac run is KNOWN to be green.
The coordinator cannot see GitHub's build pages, so nothing you write may say that build 28's Mac app exists or
works; the first card asks the owner to look.

## What exists (read these first)

- The page: `S/page/mac-checks-build-23.html`. The cards live in its JSON block
  `<script type="application/json" id="checks"> … </script>`: `{build, ready, notice, sections:[{id, title, intro,
  checks:[…]}]}`. Now `build` is 27, `ready` is false, and `notice` is the ON HOLD text for build 27. 13 sections,
  80 cards. The six hands-on cards are in the section `build24` with the ids `b24-1`, `b24-2`, `b24-3`, `b24-4`,
  `b24-5`, `b25-1`. The first cards are in the section `start` (`start-1`, `start-2`, `start-3`).
- The owner's one file for build 27, `R/docs/review/test-build-27.md`, is generated word for word from that JSON
  (by `S/b27/onefile27.py`). In it the six cards are `### T1.` to `### T6.` (T1 = `b24-1`, … T5 = `b24-5`,
  T6 = `b25-1`) and the start cards are `### G1.` to `### G3.` Read its top (lines 1 to 30), Part 1 (G1 to G3) and
  Part 2 (T1 to T6) in full: card G1 shows the form a "build runs" card has.
- The owner's answers: `R/docs/review/owner-answers-2026-12-08.md`. The owner has answered every sentence group and
  every decision on the page. Still open from the owner are 22 hands-on cards: `start-2`, `start-3`, `b24-1` to
  `b24-5`, `b25-1`, `basics-1` to `basics-6`, `reading-1`, `reading-2`, `latest-1` to `latest-4`, `again-1`,
  `again-2`. On `start-1` the owner answered "One or both red" (for build 27). For build 28 those 22 cards stay the
  work to do, and `start-1` is to be done again for build 28.
- The rehearsal of build 28 in the running app: brief `P/rehearsal-b28-brief.md` (its section "What build 28
  changes" lists the changes as hints), set-up `P/rehearsal-b28-setup.md`, group reports `P/rehearsal-b28-A.md`
  (cards T3, T4, T6) and `P/rehearsal-b28-B.md` (cards T1, T2, T5), their checks
  `P/rehearsal-b28-check-A.md` / `-check-B.md` (and `-check-A-2.md` / `-check-B-2.md` if they exist: the later
  one counts), and the critic `P/rehearsal-b28-critic.md`. The critic's section 4, **"TEXT CHANGES FOR BUILD 28"**,
  lists each change with the card, `OLD` (occurs exactly once in `test-build-27.md`), `NEW`, the evidence, and,
  for some, "NEEDS A RULING". Its section 3 (NOT SETTLED) is used nowhere.
- Evidence (page text `.txt`, screenshots `.png`):
  `S/rehearsal-b28/` (files `A-…` and `B-…`).
- **The coordinator's rulings**: the section `## COORDINATOR'S RULINGS` at the end of this brief. Where a ruling
  and anything else in this brief or in the critic differ, the ruling wins. If a ruling line is still empty when
  you start, do NOT guess: do everything else, leave that point untouched, and report it.

## What to do

### 1. Keep a copy
Copy `S/page/mac-checks-build-23.html` to `S/page/mac-checks-build-23.before-b28.html` (if that copy does not exist
yet). Make the folder `S/b28` if it is missing; your script goes there (for example `S/b28/apply28.py`).

### 2. Apply the text changes to the six cards
Apply every change of the critic's section 4 that ruling C-12 accepts, with the NEW words as ruled (a ruling may
change a NEW; then the ruling's words are the ones you write), plus the changes the rulings themselves give
(C-4 to C-11). For each: find the JSON string of that card that holds the OLD text (the one file adds markup the
JSON does not have, such as the step number "2. " or "**You should see:** "; match the words, not the markup) and
replace OLD by NEW inside it. Every OLD must be found exactly once in the JSON of its card; if one is not, do NOT
guess: leave it and report it. Keep curly quotes, "…" and all punctuation exactly as the source has them. Apply
nothing from the critic's section 3 (NOT SETTLED) and nothing a ruling rejects.

### 3. The cards' "why" texts
Append to the END of a card's `why` string, after one space, exactly the sentences ruling C-13 gives (one per card
it names). Change no other `why`, no `title` of a card, no `options`, no `minutes`, no `from`, unless a ruling says so.

### 4. The page's top fields and the start section
- `build`: 28.
- `ready`: as ruling C-3 says.
- `notice`: replace by exactly the text of ruling C-2, with the time read from the clock at the moment you write it
  (`TZ=America/Chicago date +"%-I:%M %P"`, and the day from `TZ=America/Chicago date +"%-d %B"`; never from memory,
  never guessed) in place of `<TIME>` and `<DAY>`.
- Section `start`: `title` `Getting and starting build 27` becomes `Getting and starting build 28`. Card `start-1`
  gets the `why`, `steps` and `expect` of ruling C-1 (its `options` as C-1 says). In `start-2` and `start-3` every
  string that names `"Build request 27: …"` names `"Build request 28: …"` instead. Report each changed string.
- Section `build24`: `title` `What builds 24 to 27 changed: locking, destroying and saved pages` becomes
  `What builds 24 to 28 changed: locking, destroying and saved pages`. In its `intro`, the last two sentences
  `The cards need the Mac app of build 27 (it holds everything build 24 held). All six were walked again in the running app of build 27 on 8 December.`
  become `The cards need the Mac app of build 28 (it holds everything build 24 held). All six were walked again in the running app of build 28 on <DAY>.`
  (`<DAY>` as ruling C-14 says). Any other change to that intro only as ruling C-14 says.
- If any other string on the page still names build 27 (or 26) as the build to get or to use, report it with its
  card id; do not change it.
- Change nothing else on the page: no other section, no other card, nothing outside the JSON block (the page's
  `<title>` stays as it is), no stored answers (the owner's answers live in the page's shared store, which you do
  not touch; ruling C-1 says what the coordinator does about the old answer on `start-1`).

The JSON must still parse, hold the same number of sections (13) and of cards (80), and every card must keep its
`id`. Write the JSON back the same way the file has it now (key order, `ensure_ascii`, separators; a `<` inside the
JSON stays as the file writes it): look at how `S/b27/apply27.py` read and wrote it before you write yours.

### 5. Check your work
- For each applied change: in the JSON of its card the NEW text occurs exactly once and the OLD text does not
  occur. List any that fail.
- A text dump of the six cards before (from the `.before-b28` copy) and after, and a line diff of the two: every
  differing line must come from one of the applied changes or rulings. Give the number of differing lines and quote
  any line that differs for another reason.
- List every string of the JSON that still contains `27` (card id or field, and the first 120 characters), so the
  coordinator can judge each.
- JSON parses; sections and cards counted before and after; the 22 open ids and `start-1` present; `build` is 28.
- `diff` of the HTML file against its `.before-b28` copy touches ONLY the JSON block (say how you checked).

## Acceptance criteria

- `S/page/mac-checks-build-23.before-b28.html` exists and is the page as it was before your work.
- Every accepted text change and every ruling is applied once, exactly as worded; nothing from NOT SETTLED; every
  OLD not found is reported, not guessed.
- `build` 28; `notice` from ruling C-2 with a time read from the clock; `start-1` as ruling C-1; the two titles and
  the intro sentence changed; nothing else changed; the HTML outside the JSON unchanged.
- 13 sections, 80 cards, all ids kept; the JSON parses.
- No model name, no person's name; nothing under `R/docs/` touched; nothing committed or pushed.

## Report back (short, no file dumps)

What was changed where (counts); every OLD that was not found; every ruling left empty; the old and new of each
title, intro and start-card string you changed; the check results; every string that still names 27; anything
uncertain.

---

## COORDINATOR'S RULINGS (filled in by the coordinator after the rehearsal)

All points are ruled. "TC n" is text change n of the critic's section 4 (`P/rehearsal-b28-critic.md`), with its OLD
and NEW as written there unless a ruled NEW is given here. A ruling wins over anything else in this brief.

**C-1. The first card (the build runs).** `why`, `steps`, `expect` exactly as follows; `options`, `title`, `from`,
`minutes` unchanged.
- why: `Build 28 counts as ready to test only when its Mac app is known to exist. I cannot see GitHub's build pages, so this check comes first, and nothing after it can be done until “Desktop (macOS)” is green.`
- steps:
  1. `In your browser open https://github.com/MaquisChat/AlexandrineOxiana/actions?query=branch%3Aclaude%2Fpdf-reader-highlights`
  2. `Find the two runs named "Build request 28: …" near the top of the list: one is "CI", the other "Desktop (macOS)".`
  3. `Look at the mark in front of each name (green tick, red cross or a spinning circle). Go on to the next card only when "Desktop (macOS)" has a green tick.`
  4. `If "Desktop (macOS)" has a red cross after about 15 minutes, click it, press "Re-run jobs", then "Re-run failed jobs", and look again about 25 minutes later.`
- expect: `Both runs named "Build request 28: …" have a green tick, above all "Desktop (macOS)", which makes the Mac app.`
- **The card's `id` changes from `start-1` to `start-1-b28`** (for this ONE card this ruling wins over "every card
  keeps its id"). Reason: the owner's answers are stored by card id; the answer "One or both red" given for build 27
  under `start-1` must not show on the card for build 28, and the coordinator does not delete an answer of the
  owner. With the new id the old answer stays untouched in the store and the card is open again. Before you do it,
  search the whole HTML file (outside the JSON too) for the string `start-1`: if the page's own script names that
  id anywhere, do NOT rename; leave the id and report it. In your checks, "the 22 open ids and `start-1` present"
  then reads "the 22 open ids and `start-1-b28` present".

**C-2. The page's `notice`** (`<DAY>` and `<TIME>` from the clock at the moment of writing):
`<DAY>, <TIME> Central: build 28 was requested on 8 December at 5:35 pm Central and is NOT YET CONFIRMED. I cannot see GitHub's build pages, so the first card asks you for the colour of the two runs named “Build request 28: …”. Please start the cards that need the app only when “Desktop (macOS)” is green; if it is red after about 15 minutes, open it and press “Re-run jobs”, then “Re-run failed jobs”. Build 27's Mac app never came (GitHub gave its build no Mac machine), so build 28 takes its place for every card; it holds everything build 27 held. All six cards of “What builds 24 to 28 changed” were walked again in the running app of build 28, and their words are corrected where the app differs. What is new for you: under “Files” a destroyed file's line now says “destroyed on” and the date (its first word is the file's kind as the list writes it, “audio” for a recording); “Re-transcribe” stays grey for a moment until the app knows which speech models you have installed; the Import's “Scan” says its refusal once, and the extension's refusal names what is missing. Build 27 changed how a destruction overwrites a file, and build 28 what happens when an overwrite fails; both could only be tested on Linux, so the two destruction cards are their first run on a Mac: if a destruction fails or says something new, please tell me at once. Every sentence and decision on this page is answered; what is open from you are the hands-on cards.`

**C-3. `ready`:** stays `false` (until the owner reports "Desktop (macOS)" green; the coordinator changes it then).

**C-4. Card T1 (`b24-1`), step 2's bracket.** TC 1, choice (a): the NEW of TC 1 (in the page's JSON the words stand
once, in this card's step 2; the one file's box is generated from that step). TC 2 with this ruled NEW:
OLD `That is a fault I found in the rehearsal: decision 41.`
NEW `That is a fault I found in the rehearsal; you have decided how it is mended (decision 41), and the mend is not in build 28 yet.`

**C-5. Card T1, step 4.** TC 3, choice (b): keep the bracket and add directly after its closing bracket, after one
space: `(Not rehearsed with “large-v3” installed.)`. TC 4 as the critic wrote it. TC 5 with this ruled NEW:
OLD `and (unless you pressed too early, see the fault below) no line saying`
NEW `and (except in the rare case below) no line saying`
TC 6, choice (b), with a lead-in; the whole OLD paragraph is replaced by:
`Rare, and made in the rehearsal only by holding the app back (a known small fault, listed): if the app has not learnt within 20 seconds which models are installed, “Re-transcribe” comes on with the list on “medium”; pressed then, it transcribes nothing and says in red “The speech model “medium” is not installed on this computer, so nothing was transcribed with it. Install it from the Optional tools screen.”; the red line goes by itself once the app has learnt which models are installed (the list then shows your model); choosing your model by hand before that does not remove it.`

**C-6. Card T1, steps 5 and 7.** TC 7 as the critic wrote it. TC 8 with this ruled NEW:
`The line “Transcribing recordings …” goes at once (in the rehearsal at the same moment as the box appeared), and then nothing on the screen speaks of the transcription.`
Step 7: no change.

**C-7. Card T3 (`b24-3`).** TC 10 with the date as choice (a), i.e. the critic's NEW as written. (The owner has been
told in the conversation, and the notice says it, that the first word is the file's kind, "audio", not "Recording".)
TC 11, choice (b).

**C-8. Card T6 (`b25-1`).** TC 13 as the critic wrote it. TC 14, choice (b). TC 15 with the critic's NEW as written
(date as choice (a)).

**C-9. Card T5 (`b24-5`).** TC 12, choice (a): the NEW only.

**C-10. Card T4 (`b24-4`):** no change.

**C-11. Card T2 (`b24-2`):** no change.

**C-12. The critic's text changes.** Accepted: TC 1 (a), TC 2 (ruled NEW, C-4), TC 3 (b), TC 4, TC 5 (ruled NEW,
C-5), TC 6 (b with the lead-in, C-5), TC 7, TC 8 (ruled NEW, C-6), TC 10 (a), TC 11 (b), TC 12 (a), TC 13,
TC 14 (b), TC 15 (a). TC 9 is not applied as a text change: its sentence goes into the "why" (C-13). Rejected:
none. The one gap (T1 step 4's bracket with "large-v3" installed) is left as the owner has it, with the added
note of TC 3 (b).

**C-13. Additions to the cards' "why" texts** (appended at the end of the card's `why`, after one space):
- `b24-1` (T1): `Build 28: the line “Transcribing recordings” shows whenever the Library screen is open during a transcription and goes with the lock; “Re-transcribe” stays grey until the app knows which models are installed, at most 20 seconds (rehearsed). Build 28 also changed how an encrypted project's transcript travels from the speech model to the app; that was rehearsed with a stand-in model, so your run is the first with a real model: if a transcription fails or its transcript looks wrong, please tell me at once.`
- `b24-3` (T3): `Build 28: under “Files” a destroyed file's line says so, with the date and without a size (rehearsed; not rehearsed: the date on a computer in another time zone than the rehearsal's).`
- `b24-5` (T5): `Build 28: when the project's rules refuse a capture, the extension names what is missing (rehearsed).`
- `b25-1` (T6): `Build 28: “Transcribing recordings” shows whenever the Library screen opens during a transcription, and the destroyed recording's line under “Files” says so (rehearsed).`
- others: none.

**C-14. Section `build24`'s intro.** `<DAY>` in its last sentence: `8 December`. In the intro, replace
`that is a fault, and decision 41 asks you what to do about it` by
`that is a fault; you have decided how it is mended (decision 41), and the mend is not in build 28 yet`.
If the intro begins with a sentence that dates the rewriting ("Rewritten on 7 December, 8:20 pm Central, …"),
leave it as it is.

**C-15. A fault met in the rehearsal that the cards must name.** Append to the END of section `build24`'s intro,
after one space, exactly:
`A fault of looks you will meet in these cards (listed, not yet mended): on the Library screen a tall empty band can stand between the top line and the list, during a transcription and larger when the project is locked; on the Transcript screen a smaller one stands under the player. Nothing is missing there.`
No other fault of the critic's section 6 goes into a card.
