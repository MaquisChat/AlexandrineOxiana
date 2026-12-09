# Build 28's rehearsal: checking the two group reports, then the critic's count (reading only)

You have none of the earlier context; this brief is complete. Your first message says which role is yours:
**CHECK A**, **CHECK B**, **SECOND CHECK A**, **SECOND CHECK B** or **CRITIC**. Do only that role.

You READ files and WRITE one file. You do NOT run the app, any test, any build, any install. You read no product
code (nothing under `apps/`, `packages/`, `services/`, `e2e/`, and nothing in the rehearsal checkout
`/home/user/AlexandrineOxiana/.claude/worktrees/rehearsal`). The only commands you run are `grep` (mostly
`grep -F -c -- '…' file`), `ls`, `wc`, and, if it helps, ONE small text-matching script of your own (Python, run
with `python3 -I`) kept in `S/check-b28/` with your role in its name (for example `S/check-b28/check-A.py`). Two
other agents are using this machine for tests: start nothing heavy.

## Names used below

- `R` = `/home/user/AlexandrineOxiana`
- `P` = `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN`
- `S` = `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad`
- `EVID` = `S/rehearsal-b28` (the evidence: for each step a screenshot `.png` and, under the same name, a `.txt`
  holding the page's text, written by the rehearsal's own spec; also run logs `A-run-<n>.log`, `B-run-<n>.log`
  and any `A-…-log.txt` / `B-…-log.txt` the groups wrote)
- `OWNER` = `R/docs/review/test-build-27.md`: the owner's six hands-on cards as the owner has them now, from the
  heading `## Part 2` to `## Part 3`, i.e. `### T1.` to `### T6.` (T1 is the first card, T6 the sixth).

## Background

The project is a desktop research app. Its owner is not a programmer and tests each build on a Mac by following
"check cards": numbered steps and a "You should see" text. By the owner's rule every card is written from a
REHEARSAL in the running app, never from reading code. Build 28 was rehearsed that way from the brief
`P/rehearsal-b28-brief.md` (its section "What build 28 changes" has ten hints; hints 1 to 5 change what a person
sees, hints 6 to 10 are under the hood). Its set-up report is `P/rehearsal-b28-setup.md`. Two groups walked the
cards in the running app with a scripted browser:

- **Group A** (scenarios C1, C2; cards T3, T4, T6): report `P/rehearsal-b28-A.md`, evidence files `EVID/A-…`.
- **Group B** (scenarios C3, C4, C5, C6; cards T1, T2, T5): report `P/rehearsal-b28-B.md`, evidence `EVID/B-…`.

Each report ends with a **CARDS** section (every step and "You should see" sentence of its cards: "still exactly
so" or new words, each with its evidence file) and **FAULTS MET**. Your work decides what may go into the owner's
cards for build 28: a sentence with no evidence behind it does not go in.

Build 27's papers show the form expected (read them for form only; their facts are build 27's):
`P/rehearsal-b27-check-A.md`, `P/rehearsal-b27-check-B.md`, the second checks `P/rehearsal-b27-check-A-2.md`,
`P/rehearsal-b27-check-B-2.md`, and the critic `P/rehearsal-b27-critic.md`.

## Rules (the owner's standing rules)

- Reading only, as above. Nothing is taken from reading code. A claim that rests on reading code, on build 27's
  reports or on an earlier rehearsal, and is not marked "(not rehearsed)", is a PROBLEM.
- Quotes are checked by EXACT match against the `.txt` evidence: copy the characters from the report, curly quotes
  (“ ” ‘ ’), the ellipsis "…", dashes and all. A sentence broken over lines or by a tab in the `.txt` may be checked
  in parts; say so on its line.
- Where text alone does not settle a claim (a button greyed out, a bar shown, a box closed, a missing line), look at
  the screenshot with the Read tool and say that you did.
- Do not correct the reports. Do not edit any file but your own output file and your own script. Do not edit
  anything under `R/docs/`. Never `git stash`, never commit, never push.
- A command that a permission check refuses is NOT tried again in another spelling or with another tool: say so
  and go on without it.
- Remove only files you created yourself, by exact name, never with a wildcard.
- No model name anywhere in what you write. No person's name, no e-mail address. Plain sentences.
- The group reports may still be growing when you start. If a report's status line says it is not finished, or a
  scenario it lists is not written yet, check what is there and say plainly at the top what was missing.

---

## ROLE: CHECK A / CHECK B (an independent checker; your job is to REFUTE)

Group `X` is A or B as your first message says. Read in full: the brief `P/rehearsal-b28-brief.md` (sections
"What build 28 changes", the scenarios of group X, "Report"); the report `P/rehearsal-b28-X.md`; the cards of
group X in `OWNER` (group A: T3, T4, T6; group B: T1, T2, T5). List the evidence folder (`ls EVID | grep '^X-'`).

Go through the WHOLE report and list every claim that the screen said or showed something:
1. every sentence in quotes presented as on-screen words;
2. every control label a step names ("Lock project", "Re-transcribe", "Destroy permanently", …);
3. every state or timing claim (a button off or on, a line shown or gone, "within n ms", a `.tmp` listing: what it
   held and when), checked against the `.txt` evidence or the run log the report names;
4. every line of its CARDS section: each numbered step and each "You should see" sentence, "still exactly so" or
   in new words.

For each claim:
- find the evidence `.txt` the report names beside it and check the words with `grep -F -c`; a count of 0 is a
  PROBLEM unless the words are in another evidence file of the same step (name it);
- check that every evidence file the report names exists.

A claim is a **PROBLEM** when: the words are not in the evidence file it names nor in any other evidence file of
that step; the evidence file does not exist; it rests on reading code or on an earlier rehearsal and is not marked
"(not rehearsed)"; a card sentence in CARDS differs from the evidence in any word, mark or punctuation; a "You
should see" sentence of group X's cards in `OWNER` is neither confirmed with evidence nor replaced in the report
("not covered"); the report says "still exactly so" or "unchanged" for a sentence but the evidence shows other
words than `OWNER`; a timing or `.tmp` claim is contradicted by a log or listing. **When you are not sure, it is a
PROBLEM.**

Look in particular (these are where build 28 changes the cards; the report should have evidence for each):
- group A: card T3 step 7 and T6 step 6, the destroyed recording's line under "Files" (hint 1): the exact words
  of that line in the `.txt` (the kind word, " · destroyed on ", the date as written, no size, no "encrypted"),
  the day and time zone the report says; the kept transcript's line; the `.tmp` listings before, right after and a
  minute after each destruction; the time from the click to the certificate; the certificate's every line (T4);
  the service-only destruction "with derived files" and the `library.sqlite-wal` claims (hint 7).
- group B: card T1 step 2's bracket (the drop's words and the Import's "Scan" words, hint 4); step 4 with the
  answer of `GET /tools` held 4 s and 25 s (hint 2: the list's model, the button off or on, the red line, when it
  goes); steps 5 and 7, "Transcribing recordings n/100" and how many ms until it is gone after "Lock project"
  (hint 3); step 6's 20 ms listings of `.tmp/worker-*/` (no `segments.json`, no `transcript.vtt`, hint 6); card T5
  "known small fault": the popup's words with the reason in brackets, and the words of "Capture from the web" for
  the same link (hint 5); C6's import report and `.tmp` listings (hints 9, 10).

Write `P/rehearsal-b28-check-X.md` in the form of build 27's check papers:
- a heading and one paragraph: what you read, that nothing was run but `grep` and your own script (name it), which
  screenshots you looked at; whether every named evidence file exists (list any that do not);
- **Part 1**: one line per claim, in report order: the report line (L<n>), the claim, `OK <file>` or
  `PROBLEM: <what is wrong; what the evidence really says, quoted>`;
- **Part 2: the CARDS section**, per card, one line per step and per "You should see" sentence: OK with the file,
  "OK as replaced", or PROBLEM;
- **Counts**: claims checked (split: quoted strings, states and timings, owner sentences); OK; PROBLEM lines and
  distinct problems, each distinct problem numbered in one sentence; **Verdict: clean** (no problem) or
  **Verdict: problems**.

## ROLE: SECOND CHECK A / SECOND CHECK B

As CHECK X, with these changes: a second pass has corrected `P/rehearsal-b28-X.md` after your predecessor's check
`P/rehearsal-b28-check-X.md`. Corrected lines are marked "(second pass)" and their evidence files are named
`X-r2-…`. Read the first check too. Check the corrected lines FIRST, then the whole report again (a corrected line
may contradict an old one that was left). Write `P/rehearsal-b28-check-X-2.md`; it starts with a section "Second
pass lines first".

---

## ROLE: CRITIC (after both checks; your job is to find what is MISSING)

Read in full: the brief `P/rehearsal-b28-brief.md`; both reports `P/rehearsal-b28-A.md` and
`P/rehearsal-b28-B.md`; the LATEST check of each (`P/rehearsal-b28-check-A-2.md` if it exists, else
`P/rehearsal-b28-check-A.md`; the same for B); and the six cards in `OWNER`, Part 2, T1 to T6. Look at build 27's
critic `P/rehearsal-b27-critic.md` for the form and the way items were counted.

**NOT SETTLED:** every claim that the latest check still marks PROBLEM is NOT SETTLED. It goes into section 3
below and is used nowhere else: not as proof that a sentence was walked, not in any text change.

1. **Count the items.** List EVERY item of T1 to T6 in `OWNER`: the card's "*Why:*" line (judged on what it says the
   app does) is one item; every numbered step is one item; every "You should see" sentence is one item (split
   where one sentence makes claims about two steps); every "Wrong would be" is one item; every known-fault note
   ("A small fault seen in the rehearsal …", "A known fault you will see …", "(a known small fault: …)",
   "Normal, not a fault: …") is one item; every bracket that says what the app shows or does is one item. Number
   them per card and give the totals.
2. **Mark each item**, with proof by file name (check each on-screen phrase with `grep -F -c` in the named file):
   - **WALKED AND STILL SO**: an evidence `.txt` of build 28 (a file in `EVID` named in a report) shows it as
     `OWNER` has it. Name the file and the count.
   - **CHANGED**: build 28's evidence shows other words or another behaviour. Give the new words (built only from
     what the evidence shows), the evidence file(s), and the number of the text change in section 4 that carries it.
   - **GAP**: neither (not walked on build 28; walked but its claim NOT SETTLED; the two reports disagree; or
     walked with other words and no text change can be built from the evidence). When unsure it is a GAP.
   Items the cards themselves mark "Not rehearsed" (Finder, a real speech model, your own browser, the name after
   "by") are WALKED only as far as the rehearsal did them; say what was done instead (for example "listed instead
   of Finder").
3. **NOT SETTLED**: the list of the latest checks' remaining PROBLEM lines, one each, with the check file and line.
4. **TEXT CHANGES FOR BUILD 28** (this replaces build 27's merged report: there is none for build 28). For every
   item marked CHANGED, and for every item whose words must change because a hint changed the app:
   - the card (T1 to T6 and its page id: T1 `b24-1`, T2 `b24-2`, T3 `b24-3`, T4 `b24-4`, T5 `b24-5`, T6 `b25-1`)
     and where (step n; "You should see", step n; "Wrong would be"; the fault note; the "Why");
   - **OLD**: copied exactly from `OWNER`, a stretch that occurs EXACTLY ONCE in `OWNER` (write the `grep -F -c`
     count). Take the stretch from inside the card's own sentences, WITHOUT the file's markup (no step number
     "4. ", no "**You should see:** "), because the same words are later found in the checks page's JSON, which has
     no such markup;
   - **NEW**: built only from words the evidence shows, in the cards' own plain style, the control's exact label in
     quotes, curly quotes as the app writes them; every on-screen phrase of NEW checked with `grep -F` in the
     evidence file named (write the counts);
   - **NEEDS A RULING**: mark a change so when it removes a fault note or a whole paragraph, when the two groups'
     evidence differ, when the evidence allows more than one wording, or when the change rests on one walk only.
     Give the choices in one line each; the coordinator decides.
   Rules for NEW, from the owner's standing rules: no milliseconds in a card (say "at once", "within a second",
   "a moment"); no code words, no file names of the program; a date is written as the app writes it; the
   destroyed file's line is quoted EXACTLY as the `.txt` evidence shows it, with its kind word as the list already
   writes it (for example "audio", not "Recording"), and the date shown as a placeholder only if the card must
   work on any day (say which you chose). Also any new step or note, with its exact place (after which OLD).
5. **THE TEN HINTS**: for each hint of the brief's "What build 28 changes": confirmed, refuted, or not tested, each
   with the evidence files (or the reason none could be made). Say separately for hints 6 to 10 whether "no screen
   should change" was seen to hold.
6. **FAULTS MET**: from both reports' FAULTS MET and anything else seen in the evidence: one line each with the
   screenshot, and whether a person following a card would meet it.
7. **Verdict**: "complete" only with no GAP and no change needing a ruling; otherwise "gaps", with the counts.

Write `P/rehearsal-b28-critic.md` with: a heading; a paragraph on how you worked and counted (and where your
script and its output are, if you used one); "Totals: N items. WALKED AND STILL SO a. CHANGED b. GAP c."; then
sections 1 (the full table per card: `| # | Item | Verdict | Proof |`), 2 (the gaps), 3 to 7 as above.

---

## Acceptance criteria

- Your one output file exists in `P` under the name your role gives, in the form above, with counts and a verdict.
- Every OK, WALKED or CHANGED line names an evidence file that exists; every quoted on-screen phrase you rely on
  was checked by exact match.
- Nothing in it rests on reading product code; no model name, no person's name.
- Your own script, if any, lies in `S/check-b28/` and nothing else was created.

## Report back (at most 150 words)

The file you wrote; claims checked and problems found (checkers), or items counted and the split WALKED AND STILL SO
/ CHANGED / GAP, the number of text changes and how many need a ruling (critic); the verdict; anything you could
not check and why.
