# Task: the owner's one file for build 28, `docs/review/test-build-28.md` (text only)

You have none of the earlier context; this brief is complete. You write one script in the scratch folder, run it
once to make ONE new document, and add ONE line to an existing document. If ruling D-11 says so, you also add
text to two more documents (Pieces 2 and 3). You run no tests, start no app, build nothing, install nothing,
commit nothing, push nothing. Two other agents are using this machine for tests: start nothing heavy. Use absolute
paths. A command that a permission check refuses is NOT tried again in another spelling or with another tool:
report it. Remove only files you created yourself, by exact name. Never `git stash`. The repository is PUBLIC:
write no person's name and no e-mail address; the reader is "the owner", you write as "I" (the coordinator). No
model name anywhere. Plain, short sentences; no jargon where a plain word exists.

`S` = `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad`
`R` = `/home/user/AlexandrineOxiana`
`P` = `R/.superpowers/sdd/PLAN`

**Times:** files keep UTC; a time told to the owner is US Central and is READ FROM THE CLOCK at the moment you
write it (`TZ=America/Chicago date +"%-I:%M %P"`, the day with `TZ=America/Chicago date +"%-d %B"`), never from
memory, never guessed.

## The goal

The owner (not a programmer) tests the Mac app by following "check cards", either on a web page (the checks page)
or in one Markdown file in the repository that holds the same cards plus everything else the owner is asked. For
build 27 that file is `R/docs/review/test-build-27.md`. Build 28 replaces it: you make
`R/docs/review/test-build-28.md`, the file the owner uses from now on.

Facts (from the coordinator's record; take them as given):
- Build 28 was requested on 8 December 2026 at 5:35 pm US Central (commit 918b327 on the branch
  `claude/pdf-reader-highlights`; ledger Ruling R938). It holds everything of build 27 plus the changes the
  rehearsal brief `P/rehearsal-b28-brief.md` lists in "What build 28 changes".
- Build 27 never got a Mac app: GitHub gave its build no Mac machine. So the newest Mac app before build 28 is
  build 26, and `test-build-27.md` and the page carry an ON HOLD notice (read line 5 of `test-build-27.md` to see
  how it is worded).
- **A build is called testable only when its Mac run is KNOWN to be green.** The coordinator cannot see GitHub's
  build pages. So build 28 is REQUESTED, NOT CONFIRMED, and the file's first card asks the owner to look at the two
  runs named "Build request 28: …" ("CI" and "Desktop (macOS)"), to go on only when "Desktop (macOS)" is green, and,
  if it is red after about 15 minutes, to open it and press "Re-run jobs", then "Re-run failed jobs". Nothing in
  the file may say that build 28's Mac app exists or works.
- The owner has answered every sentence group and every decision (`R/docs/review/owner-answers-2026-12-08.md`).
  Still open from the owner are 22 hands-on cards (page ids `start-2`, `start-3`, `b24-1` to `b24-5`, `b25-1`,
  `basics-1` to `basics-6`, `reading-1`, `reading-2`, `latest-1` to `latest-4`, `again-1`, `again-2`; in the file
  G2, G3, T1 to T6, O1 to O14), plus the first card G1 (`start-1`), to be done again for build 28. The new file
  keeps those as the work to do, now on build 28.
- One known gap is listed and not mended in build 28 (list number FR-868): a project locked at the very moment a
  leftover working folder is being removed, on a disk that refuses to move the folder aside (mostly Windows or a
  network share), can leave that folder's place unguarded. It cannot be met by the cards on a Mac's own disk. It
  must be mended before any Windows build (ledger Ruling R936). The file says it ONCE, plainly, in its part about
  what is known and open.
- **Nothing in the cards is taken from reading code.** Every card's words come from the checks page, where they
  were put from a rehearsal in the running app (`task-B28-cards-brief.md`, which runs BEFORE you). You copy the
  cards from the page; you write no card sentence of your own. Where a fixed text of the file quotes the app (for
  example the destroyed file's line under "Files", which reads the file's kind as the list already writes it, such
  as "audio · destroyed on Dec 8, 2026"), it quotes EXACTLY what the rehearsal's `.txt` evidence shows (folder
  `S/rehearsal-b28/`), as ruled below.

## What exists (read these first)

- `S/page/mac-checks-build-23.html`: the checks page. Its JSON block `<script type="application/json"
  id="checks"> … </script>` (`{build, ready, notice, sections:[…]}`) holds every card. After the cards task it says
  `build` 28. **Before you start, check that it does** (and that the section `start` is titled `Getting and
  starting build 28`); if not, stop and report: the cards task has not run.
- `S/b27/onefile27.py`: the script that made `test-build-27.md` from that JSON, word for word. Read it in full.
- `R/docs/review/test-build-27.md`: its output, plus an ON HOLD paragraph (line 5) the coordinator added by hand.
  Read lines 1 to 30 (the header), Part 1 and Part 2.
- How build 27's task treated the older file: it added ONE line at the very top of `test-build-26.md` (above its
  title, followed by one empty line) and nothing else: see line 1 of `R/docs/review/test-build-26.md`. You do the
  same to `test-build-27.md`.
- The rehearsal of build 28: `P/rehearsal-b28-brief.md`, `P/rehearsal-b28-A.md`, `P/rehearsal-b28-B.md`, their
  checks `P/rehearsal-b28-check-A*.md`, `P/rehearsal-b28-check-B*.md`, the critic `P/rehearsal-b28-critic.md`
  (its section 5 says which of the brief's ten hints were confirmed). Use these only for the fixed texts the
  rulings below name, and only what the critic does not list as NOT SETTLED or GAP.
- **The coordinator's rulings**: the section `## COORDINATOR'S RULINGS` at the end. They give the fixed texts.
  Where a ruling and anything else differ, the ruling wins. If a ruling line is still empty when you start, do NOT
  write words of your own for it: do the rest, leave a line `[OPEN: ruling D-n]` in its place, and report it.

## Piece 1: the one file for build 28

Make the folder `S/b28` if it is missing. Copy `S/b27/onefile27.py` to `S/b28/onefile28.py` and change ONLY its
fixed texts, the order of its parts as ruling D-7 says, and its output paths:
- output: `R/docs/review/test-build-28.md` (the script must not touch `test-build-27.md`); the two codes files
  become `R/docs/review/final-review/test-build-28-codes.json` and `S/b28/onefile28-codes.json`;
- title: `# Build 28: what to test, and everything I need from you, in one file`;
- right after the "Written …" line: the status paragraph of ruling D-1 (it takes the place that line 5 of
  `test-build-27.md` has);
- the paragraph that begins `**If you started with the file for build 26:**` is replaced by ruling D-2;
- `**The latest build you can test is build 27**` … is replaced by ruling D-3; in `**Where to get it:**` the run
  is named "Build request 28: …";
- `**How to answer:**`: the examples become those of ruling D-7 (no code of an answered item);
- `**The order that helps most:**`: as ruling D-7; its Part 1 line names build 28; its Part 2 line says
  `six tests` of what builds 24 to 28 changed and ends with
  `I did each of these six step by step in the running app of build 28 before writing it down, and the words in quotes are read from the screen.`;
- the box `**One thing to know before you add any file to a new project.**`: as ruling D-6 (the quoted step
  stays generated from the page, `by["b24-1"]["steps"][1]`);
- the paragraph that begins `**What build 27 changes that you can see:**` is replaced by ruling D-4, followed by
  the paragraph `**Known and open:**` of ruling D-5 (FR-868 is named there and nowhere else in the file);
- `## Part 1: get build 27` becomes `## Part 1: get build 28`; the Part 2 heading becomes
  `## Part 2: six tests of what builds 24 to 28 changed`; the line "You need: …" under it stays;
- the parts for answered items (Part 3 `main`, sentences and four decisions; Part 4 the other decisions and
  sentences) and Part 5 (older tests): as ruling D-7 and D-8;
- every other "build 27" / "Build request 27" in the fixed texts that names the build to get and test becomes
  build 28 / "Build request 28". Keep the script's own wording and markup otherwise; the cards themselves are
  copied from the JSON as the script already does.

Run it: `python3 -I S/b28/onefile28.py`. The time in "Written …" must come from the clock, as the script already
does.

Then add ONE line at the very top of `R/docs/review/test-build-27.md` (above its title, followed by one empty
line), and nothing else in that file (its ON HOLD paragraph stays):
`> **Replaced on <DAY> by [test-build-28.md](test-build-28.md).** Build 28 holds everything build 27 held; your answers so far stay valid.`
(`<DAY>` read from the clock, written like `8 December`.) The older file keeps its place; nothing is moved or
deleted.

### Checks of Piece 1
- The page's HTML is unchanged by you (`md5sum` before and after).
- `diff` Part 2 of `test-build-27.md` (from `## Part 2` to the next `## Part`) against the same part of
  `test-build-28.md`: every differing line must come from the cards task's changes (the page's six cards) or from
  the Part 2 heading. Give the number of differing lines and quote any line that differs for another reason.
- The first card G1 is the page's `start-1` for build 28: it names "Build request 28: …", "CI", "Desktop
  (macOS)", "Re-run jobs" and "Re-run failed jobs" (`grep -F -c` each).
- Every code of the open work is in the file and the codes file: G1 to G3, T1 to T6, O1 to O14 (and the further O
  codes if ruling D-7 keeps them); no code of an answered item remains unless ruling D-7 keeps it.
- `grep -c "FR-868"` on `test-build-28.md` is 1. Nothing in the file says that build 28's Mac app exists or works.
- List every line of `test-build-28.md` that still contains `27` or `26` (line number and the first 120
  characters), so the coordinator can judge each.
- `test-build-27.md`: `git -C R diff -- docs/review/test-build-27.md` shows exactly the one added line and the
  empty line after it (or, if it was already committed, compare with the commit ruling D-10 names).
- Every on-screen phrase in a fixed text you wrote from a ruling is in the evidence file the ruling names
  (`grep -F -c`).

## Piece 2 (only if ruling D-11 says so): the fault list, `R/docs/review/final-review/final-review-list.md`

Each entry is one long paragraph that begins with a bold title sentence `**FR-nnn — …**`. Add a dated sentence at
the END of each entry ruling D-11 names (do not rewrite history, do not touch any other entry): the words ruling
D-11 gives, or, where it gives only the facts, one or two plain sentences from them. Check: count the lines that
begin with `**FR-` before and after (equal); no entry number is used twice.

## Piece 3 (only if ruling D-11 says so): part 28 of the owner's document, `R/docs/review/final-review-for-the-owner.md`

Read its top note (line 3) and its part 27 (`## 27. Added on 8 December: …`, at the end) in full: part 28 has the
same layout, the same order of headings and the same plain voice, and goes directly after part 27. Its heading and
facts are those of ruling D-11 (sources: the ledger `R/docs/handoff/LEDGER.md`, rulings R928 to R938 and any later
ones, `grep -n "Ruling R9[2-9][0-9] —"`; the papers `R/docs/review/final-review/task-R28-*.md`; the rehearsal papers
named above). Replace the top note (line 3) with a new one in the same style, with the day and Central time read
from the clock, saying in three or four sentences: build 28 is requested and not yet confirmed (the owner looks
first, card G1); the six hands-on checks were walked again in the running app of build 28; the file to use is
`docs/review/test-build-28.md`. Check each fact against its source; where a source says otherwise, follow the
source and report it.

## Acceptance criteria

- `R/docs/review/test-build-28.md` exists, made by `S/b28/onefile28.py` from the page's JSON; its cards are the
  page's cards word for word; its fixed texts are those of the rulings; no `[OPEN: …]` line unless a ruling was
  empty (then reported).
- Its first card asks for the colour of the two runs "Build request 28: …" in the form of card G1, and nothing in
  the file calls build 28 testable before that.
- The 22 open hands-on cards and G1 are the work to do; answered items are not asked again.
- FR-868 is said once, plainly, in the "Known and open" paragraph.
- Every time told to the owner is US Central and read from the clock.
- `test-build-27.md` has exactly one new line at its top (and the empty line after it); `test-build-27.md`'s other
  lines, the page and `test-build-26.md` are unchanged by you.
- No model name, no person's name, no e-mail address; nothing committed or pushed.

## Report back (short, no file dumps)

The new file's length in lines and number of codes; the "Written" time; every ruling that was empty; the check
results (Part 2 diff count and any stray line, the FR-868 count, the lines with 27 or 26); what you did for Pieces 2
and 3, if anything; every fact of this brief that a source contradicts or that you could not find.

## Note for a checker (added by the coordinator while the work runs)

The writer's files in `R/docs` may be committed before you look (a rule of this repository). So `git diff` may show
nothing. The state BEFORE the writer's work is the commit ruling D-10 names: compare with
`git -C /home/user/AlexandrineOxiana diff <that commit> -- docs/review/test-build-27.md docs/review/test-build-28.md`.

---

## COORDINATOR'S RULINGS (filled in by the coordinator after the rehearsal)

All points are ruled. A ruling wins over anything else in this brief. Texts between backticks are written exactly
(without the backticks). One thing changed since this brief was drafted: on the page the first card's id is now
`start-1-b28` (not `start-1`), so that the owner's old answer for build 27 does not show on it; wherever this brief
says `start-1`, read `start-1-b28` (check what the page's JSON really holds and say so in your report).

**D-1. The status paragraph** (after "Written …"):
`**Build 28 was requested on 8 December at 5:35 pm US Central and is NOT YET CONFIRMED.** I cannot see GitHub's build pages from where I work. So G1 comes first: go on only when “Desktop (macOS)”, one of the two runs named "Build request 28: …", has a green tick. If it has a red cross after about 15 minutes, open it and press "Re-run jobs", then "Re-run failed jobs"; about 25 minutes later the app is under "Artifacts" on that page. Build 27's Mac app never came (GitHub gave its build no Mac machine), so build 28 takes its place for every test; it holds everything build 27 held.`

**D-2. The paragraph for a reader of the older file:**
`**If you started with the file for build 27:** nothing in it could be tested, because build 27 never got a Mac app. Everything you answered stays valid: every sentence and every decision is answered. The hands-on tests still to do are the same ones, now on build 28. Their words changed in T1 (step 2's bracket; step 4, where “Re-transcribe” is grey for a moment, and the note under it; step 5), T3 (the destroyed recording's line under “Files”), T5 (what the extension says without a legal basis) and T6 (steps 4 and 6). T2 and T4 are word for word as before.`

**D-3. The line on the build to test:**
`**The build to test is build 28** (the Mac app, Apple Silicon), once G1 shows “Desktop (macOS)” green. It holds everything from the builds before it, so use it for every test here.`
In `**Where to get it:**` the run is named "Build request 28: …"; its last sentence stays ("I cannot see GitHub's
build page from where I work, so the first step is to look whether that run has a green tick.").

**D-4. What build 28 changes** (the quoted line is in `S/rehearsal-b28/A-C1-14-files.txt`, which reads
"2026-12-08 Unknown - interview-kumasi.m4a.enc audio · destroyed on Dec 8, 2026"; check "audio · destroyed on
Dec 8, 2026" there with `grep -F -c`):
`**What build 28 changes that you can see:** under “Files” in a source's panel, the line of a destroyed file now ends with its kind, “destroyed on” and the date, for example “audio · destroyed on Dec 8, 2026”, and gives no size any more (tests T3 and T6; the first word is the file's kind as the list already wrote it, so a recording reads “audio”, not “Recording” as in the example I showed you with the question); on the Transcript screen “Re-transcribe” stays grey for a moment, until the app knows which speech models are installed (test T1); the line “Transcribing recordings” shows whenever the Library screen opens during a transcription and goes with the lock (tests T1 and T6); the Import's “Scan” says its refusal once (test T1, step 2); the browser extension names what is missing when the project's rules refuse a capture (test T5). **Under the hood:** in an encrypted project a transcript no longer passes through plain files on its way from the speech model to the app (rehearsed with a stand-in model, so your T1 is the first run with a real one); after a destruction that also removes the texts made from a recording, the search's own log is emptied; a failed overwrite of a leftover working folder is tried again; a Bulk import's scan folder goes when the project is locked. Build 27's change to how a destruction overwrites a file is in build 28 too and could only be tested on Linux: tests T3 and T6 are its first run on a Mac, so if a destruction fails or says something new, please tell me at once. **What I am doing meanwhile:** the next round of work (each transcription in its own helper process, and the right-click “Hide from this list” for a destroyed file's line), which needs no answer from you now. Nothing in this file waits for my work.`

**D-5. Known and open** (the proposal, plus three small faults; "1 raw original" is in
`S/rehearsal-b28/A-C1v-10b-dialog-dialog.txt`):
`**Known and open:** one gap is listed and not mended in build 28 (FR-868). If a project is locked at the very moment the app is removing a leftover working folder, on a disk that refuses to move that folder aside (mostly Windows or a network share), that folder's place can be left unguarded. A Mac's own disk does not do this, so none of the tests here can meet it. It will be mended before any Windows build. Three small faults met in the rehearsal are listed too, and none loses anything: on the Library and Transcript screens a tall empty band can stand above the list or under the player (you will meet it in T1, T2 and T6); when a video has a viewing copy, the box “Destroy raw data” says “1 raw original” although the viewing copy is destroyed too; and on a slow start “Re-transcribe” can stay grey for up to 20 seconds with nothing saying why.`

**D-6. The box "One thing to know before you add any file to a new project."** Its words
`(a fault I found; decision D41 in Part 3)` become
`(a fault I found; you decided how it is mended, decision 41: a field for a default legal basis; the mend is not in build 28 yet)`.
`Until that is mended` stays. The quoted step stays generated from the page.

**D-7. The parts and the order.** As proposed: Part 1 get build 28 (G1 to G3); Part 2 the six tests (T1 to T6);
Part 3 older tests (O1 to O14, then the "If you have more time" group as before, keeping their codes; its intro
stays as it is); Part 4 what you have already answered (D-8). The "How to answer" examples: `G1 both green`,
`T2 ok`, `T4 wrong: the box stayed open`, `O3 fine`. In `**The order that helps most:**` the list has these four
parts; Part 3's line keeps the words of the old Part 5 line ("older tests, if you have time. These were written
before I began rehearsing tests in the running app, so a step may not match what you see. If one does not, tell me
and move on."); Part 4's line: `**Part 4: what you have already answered** (nothing to do).`

**D-8. The answered items.** One short part instead of the old Parts 3 and 4; no sentence group and no decision is
printed again, and their codes are not in the file or the codes file. Text of the part:
`## Part 4: what you have already answered`
then one paragraph:
`Every group of sentences and every decision is answered. I have your answers in docs/review/owner-answers-2026-12-08.md and on the checks page, and nothing of it is asked again here. Three small points from your answers are still open; I ask them in the chat, not here: whether destroying a single source goes on the later list (decision 39), where the warning about a copy held in local memory shows (decision 38), and whether the comments tool stays off until you switch it on. The question about main is answered too: main moves once you say the six tests of Part 2 are fine. You said that for build 27; since the tests are now done on build 28, I will ask you once more before main moves.`
(In the file, write the path and the word main in backticks as the older file does.)

**D-9. The pointer line's day:** from the clock; no other wording.

**D-10. The commit before the writer's work:** `6d27db2b28e7d3894bb47fc4afe0cec41e6c8a85`.

**D-11. Pieces 2 and 3:** NO. Do neither; both are separate tasks later.
