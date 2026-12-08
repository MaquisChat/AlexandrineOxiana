# Task: two pieces of documentation after build 27 (text only)

You have none of the earlier context; this brief is complete. You edit two documents in
`/home/user/AlexandrineOxiana` (call it `R`). You run no tests, start no app, commit nothing, push nothing.
The repository is PUBLIC: write no person's name and no e-mail address; the reader is "the owner", you write as
"I" (the coordinator). No model name anywhere. Plain, short sentences; no jargon where a plain word exists.
A command that a permission check refuses is NOT tried again in another spelling or with another tool: report it.
Times: files keep UTC; a time told to the owner is US Central and is READ FROM THE CLOCK when you write it
(`TZ=America/Chicago date +"%-I:%M %P"`), never from memory.

Sources (read what each piece names; take every fact from them or from this brief, invent nothing):
- `R/docs/handoff/LEDGER.md`: the entries `Ruling R918` to `Ruling R926` (`grep -n "Ruling R9[12][0-9] —"`;
  each entry is a block of a few long lines). They are the record of what was ruled, built, reviewed and verified.
- `R/docs/review/final-review/task-R27-fix-rulings.md`, `task-R27-fix2-rulings.md`, `task-R27-fix3-rulings.md`
  (my rulings on the reviews), and for each of `FR848`, `FR849`, `FR851`, `SCREENS` the papers
  `task-<name>-review.md` (if present), `-fix-report.md`, `-second-look.md`, `-fix2-report.md`,
  `-closing-check.md`; for FR849 also `-third-look.md`, `-fix3-report.md`.
- `R/docs/review/final-review/rehearsal-b27.md` (the rehearsal of build 27: sections 1, 2, 5, 6, 7) and
  `rehearsal-b27-critic.md`; `R/.superpowers/sdd/PLAN/rehearsal-b27-settle.md` and
  `R/.superpowers/sdd/PLAN/rehearsal-b27-settle-2.md` and `R/.superpowers/sdd/PLAN/task-B27-settle-rulings.md` (the second and third, short rehearsals and my rulings on them); `R/.superpowers/sdd/PLAN/task-R28-scope.md` (what is built next).

## Piece 1: the fault list — `R/docs/review/final-review/final-review-list.md`

Each entry is one long paragraph that begins with a bold title sentence `**FR-nnn — …**`. Change five entries by
ADDING a dated sentence at the end (do not rewrite their history, do not touch any other entry):
- **FR-848**, **FR-849**, **FR-851**, **FR-853**: each ends today with a sentence that begins `BEING BUILT for
  build 27`. Add after it: `**8 December 2026 (Ruling R923): BUILT, in build 27**` followed by one or two plain
  sentences: what the build now does (from the ledger's R923 entry and the closing check of that item), the
  process it went through (FR-848, FR-849 and FR-851: the full process; FR-853: the lighter process with a
  review), and for FR-851 also: the check that a file is still the one looked at ran only on Linux file systems;
  the owner's two destruction tests on build 27 are its first run on a Mac; a library in a cloud-synced folder is
  not covered.
- **FR-852**: it holds six points. Add: `**8 December 2026 (Ruling R923):** point 1 is BUILT, in build 27 (the
  list stays on the model of a run that has ended). Points 2 and 5 are being built in round 28 (Ruling R926); points 3, 4 and 6 are not built.`
Do not add or renumber entries. If the settle rulings (`task-B27-settle-rulings.md`) have a part
"LIST ENTRIES", do exactly what it says (it may ask for one new entry or one added sentence); if it has none,
do nothing more here.
Check: count the lines that begin with `**FR-` before and after (equal, or plus the number of new entries the
settle rulings ask for); no entry number is used twice.

## Piece 2: part 27 of the owner's document — `R/docs/review/final-review-for-the-owner.md`

Read that document's top note (line 3) and its part 26 (`## 26. Added on 8 December: …`, near the end) in full:
part 27 has the same layout, the same order of headings and the same plain voice, and goes directly after
part 26 (at the end of the document). Its heading:
`## 27. Added on 8 December: build 27 — three follow-ups under the hood, two screen mends, and the six hands-on checks walked again`

Replace the top note (line 3) by a new one in the same style, with today's date and the Central time read from
the clock, saying in three or four sentences: build 27 is requested; the six hands-on checks were walked again in
the running app of build 27 and their words corrected; the two destruction checks are the first run on a Mac of
a change that could only be tested on Linux; the file to use is `docs/review/test-build-27.md`.

The facts for part 27 (use them all; check each against the sources; where a source says otherwise, follow the
source and report it):
- **What build 27 is:** build 26 plus five changes.
  (1) FR-848: in a link capture, the downloader's raw output (its description files, comment lists, and any
  download the capture does not use) now leaves the capture's working folder before the item is stored, and is
  overwritten, not just removed.
  (2) FR-849: a Bulk import now drops an item's own unpacked files from the working folder as soon as that
  item's outcome is final (stored, skipped as a duplicate, or failed), also when the library is reached through
  a symbolic link.
  (3) FR-851: every overwrite a destruction does now goes through one guarded opening of the file: it refuses a
  link, cannot hang on a pipe, and compares the opened file with the one that was checked; a walk through a
  folder checks before each file that the folder is still the same.
  (4) FR-853: on the Library screen a click on the title of the source whose panel is open reads the source
  again and shows it as it is now; not while "Edit details" is open, so typed words are not lost.
  (5) FR-852 point 1: on the Transcript screen the "Speech model" list stays on the model of a run that has
  ended, instead of jumping back.
- **Tested:** the whole verification on the joined tree, with nothing else running, every step passed: unit
  tests 14,005 of 14,014 passed and 9 are skipped (491 test files passed, 1 skipped); scripts 127 of 127;
  non-root tests 75 of 75; both lints; the UI build; 244 browser scenarios; the worker's 430 tests (6 skipped);
  the shell's 144; the Linux build; 10 desktop scenarios; the launch check.
- **Pushed:** "Build request 27" on the branch `claude/pdf-reader-highlights` (commit a82d937), 8 December,
  5:41 am Central. `main` is untouched and still holds build 17. I cannot see GitHub's build from where I work:
  the green tick is the owner's to check.
- **Process:** changes (1) to (3) went through the full process, change (4) and (5) the lighter one with a
  review. Take the counts (how many points each reviewer found, what was mended, what became tests) from the
  ledger entries R919 to R922 and the papers named above; say for FR-849 that a second look found the new guard
  did not hold in a library reached through a symbolic link, that this was mended, and that a third reviewer
  then looked at the mend; say that at the end I removed each mend on purpose, one at a time, and saw a test
  fail each time. Say what no reviewer found (take the exact claim from the closing checks; do not make it
  stronger than they do).
- **Open risk, said plainly:** change (3)'s comparison of the file was run on Linux file systems only; for a
  Mac it is argued from how the Mac's file systems number their files, not run. The owner's two destruction
  tests (T3 and T6) on build 27 are the first run on a Mac. A library kept in a cloud-synced folder is not
  covered. One narrow case is accepted and written down (FR-858 and the code's own comment): if another program
  renames a folder away and puts it back at the very moment the app checks it, a file can be removed without
  being overwritten first.
- **The rehearsal:** all six hands-on checks were walked in the running app of build 27 by two groups of agents
  with a scripted browser (also a plain link capture, a profile capture with comments, a Bulk import with a
  duplicate, a second import, a dropped PDF and a restart); the screen's text was saved at every step; two
  further agents who had not seen the app tried to refute every quoted sentence against that saved text (369
  and 659 claims; 6 and 11 sent back), the steps were done again, and checked again; a last agent went through
  every step and sentence of the six cards: of 107, 94 were walked on build 27, 10 were changed and are covered
  by the new wording, and 3 (two points) were open. Those two points were then done again in a second, short
  rehearsal, and one follow-up question in a third; take their results from `rehearsal-b27-settle.md`,
  `rehearsal-b27-settle-2.md` and my rulings.
  What was seen: changes (4) and (5) work as described; five destructions (two of them while a transcription
  was held) went through with the same box, certificate and words as before, and the working folder was empty
  right after and a minute later; change (1) was seen in the folder's file listings; change (2) cannot be seen
  by hand (an import cannot be held half-way), so it rests on the unit tests.
- **What changes for you (the six checks):** list, per test, the changed sentences in plain words from section 6
  of `rehearsal-b27.md` and the "TEXT CHANGES" of the settle rulings: T1; T2 (a plain click on the title again;
  no "Close" first); T3 (step 8: after the refused save press "Discard edits", then "Back to library"); T4 (the
  line may be missing or read "Checking…" for a moment); T5 (the popup's words for a video post; the sentence
  about the video is now rehearsed with a stand-in); T6 (step 4).
- **Where I was wrong:** (a) T3's card did not say how to leave the Transcript screen after the refused save:
  "Back to library" does not leave it, only "Discard edits" does. The first rehearsals stopped at the refused
  save. (b) The decisions file (`docs/handoff/DECISIONS.md`) had not been kept up since round 24; I filled in
  rounds 25 to 27 on 8 December. Add anything else the settle rulings name under "WHERE I WAS WRONG".
- **Faults the rehearsal met (none in build 27's own changes):** FR-860 and FR-861 (new, from the list); FR-842's
  added note; FR-852 points 4 to 6; still there from before: after a destruction the source's "Files" list
  still shows the destroyed file (FR-846). Add what the settle rulings name under "FAULTS".
- **Things only you can check:** the Mac build's green tick; a destruction on a Mac (T3, T6); a real speech
  model and a recording of several minutes; Finder; a post with a real video saved with the extension in your
  own browser; a real quit of the Mac app.
- **Being built now (round 28):** say it in plain words from the last part of the settle rulings and from
  sections A and B of `task-R28-scope.md` (eight branches: four under the full process, four small). Say in
  one or two sentences what waits for the owner (its section D) and that one large item (each transcription in
  its own process, so that a lock ends it at once) is not started without the owner's word.
- **Listed, not built:** everything else the list holds (FR-850, FR-854, FR-855, FR-857 to FR-861 and older
  ones); the scope paper says for each what it waits for.
- **Waiting for you:** the codes in `docs/review/test-build-27.md` (the six tests T1 to T6; `M`; `R1` to `R3`
  or `S a`; `D41`, `D40`, `D39`, `D38`), and the question on speed from part 26 (A = keep a third fresh
  reviewer after a change that follows the second look; B = I check it; my recommendation is B). Until it is
  answered the third reviewer stays, as it did in this round for FR-849.

## Report (short, no file dumps)
Where part 27 was put and its length in lines; the new top note; the sentences added to the five list entries;
what you did for the settle rulings' parts; the count check; every fact of this brief that a source contradicts
or that you could not find in the sources.

## Note for a checker (added by the coordinator while the work ran)
The writer's changes in `R/docs` may be committed before you look (a rule of this repository). So `git diff`
may show nothing. The state BEFORE the writer's work is commit `9ea32b1`: compare with
`git -C /home/user/AlexandrineOxiana diff 9ea32b1 -- docs/review/final-review-for-the-owner.md docs/review/final-review/final-review-list.md`.
