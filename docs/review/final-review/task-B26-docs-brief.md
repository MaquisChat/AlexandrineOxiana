# Task: two pieces of documentation after build 26 (text only)

You have none of the earlier context; this brief is complete. You edit two documents in
`/home/user/AlexandrineOxiana` (call it `R`). You run no tests, start no app, commit nothing, push nothing.
The repository is PUBLIC: write no person's name and no e-mail address; the reader is "the owner", you write as
"I" (the coordinator). No model name anywhere. Plain, short sentences; no jargon where a plain word exists.
A command that a permission check refuses is NOT tried again in another spelling or with another tool: report it.
Times: files keep UTC; a time told to the owner is US Central and is READ FROM THE CLOCK when you write it
(`TZ=America/Chicago date +"%-I:%M %P"`), never from memory.

## Piece 1: the fault list — `R/docs/review/final-review/final-review-list.md`

Read the last entries of the list (FR-845 to FR-851, each one long paragraph that begins with a bold title
sentence) for the style. Read these sources:
- `R/docs/review/final-review/task-R27-rulings.md` (the coordinator's rulings; they decide what is listed);
- `R/docs/review/final-review/design-FR848.md`, `design-FR849.md`, `design-FR851.md` (final designs; their
  sections A, D and I hold the facts, files and line numbers for the new entries);
- `R/docs/review/final-review/rehearsal-b26.md` (sections 1 and 7: the screen faults, with screenshot names);
- in `R/docs/handoff/LEDGER.md`: `grep -n "Ruling R917"` and `"Ruling R918"` (what was ruled, in the ledger's words).

Do this:
1. **Append seven new entries at the end of the list**, in the list's style (bold title sentence that says what
   a person or the data meets; "Listed on 8 December 2026 (Ruling R917)" or "(Ruling R918)"; where it comes from;
   the files and lines as the source papers give them; what is ruled; the process; built or not):
   - **FR-852** — small screen points seen in the rehearsal of build 26 (Ruling R917): (1) on the Transcript
     screen the "Speech model" list jumps back to "medium" when a run it was following ends; (2) right after
     "Lock project" the Library screen's header goes on showing "Transcribing recordings 5/100" for up to
     3 seconds beside the locked box; (3) after "Save changes" a typed, unsaved time zone looks the same as a
     saved one (only the line "No time zone is set: …" tells them apart). Points 1 and 2 are BEING BUILT for
     build 27 (Ruling R918 point 4; point 2 only if simple); point 3 needs a new sentence and is not built.
     Lighter process.
   - **FR-853** — on the Library screen, when a source's panel is open, a click on that source's title shows
     nothing new (Ruling R917 point 3): 44 clicks over four minutes left "Text recognition of … has not run
     yet." standing after the reading had finished; "Close" and a new click showed the new "ocr-text" file. In
     every build. It made a published test step wrong. BEING BUILT for build 27 (a click on the title of the
     open source reads it again; no timer; an open "Edit details" form is left alone). Lighter process.
   - **FR-854** — from `design-FR849.md` question 3: a destroyed file still counts in a Bulk Import batch's own
     duplicate map while the index forgets it. Listed for a ruling; not built.
   - **FR-855** — from `design-FR849.md` question 4: Bulk Import copies that stay plain after FR-849 (an
     unreached archive entry whose stored twin is destroyed before its turn; the item in hand at a cancel; a
     stop's or a lost group's files), bounded by the archive's or the batch's end. Not built.
   - **FR-856** — from `design-FR849.md` question 6: a merge refused at the recheck ends the group's store and
     leaves the rest of the group without a line in the report. Not built.
   - **FR-857** — from `design-FR851.md` question Q3: `O_NOFOLLOW_ANY` (macOS) for the middle of the path of an
     overwrite's open; to be built when a unit-test run on a Mac exists. FULL process. Not built.
   - **FR-858** — from `design-FR851.md` question Q4: Node's recursive removals of work folders follow a folder
     in the middle of the path that another program swapped for a link (removal only, never zeroing); name
     every caller the design lists. Not built.
   Take every fact from the source papers; where a paper gives no line number, give none. Do not invent.
2. **Change four existing entries** (add to them; do not rewrite their history):
   - FR-848: per `design-FR848.md` question I.4 option (a), add a dated sentence that corrects the entry (in an
     encrypted project the files in the capture folder are sealed; comment lists come only from profile items;
     downloads the capture never classifies are removed too), and end with: "BEING BUILT for build 27 (Ruling
     R918; design `design-FR848.md`)." The words "Not built." at its end go.
   - FR-849: end with "BEING BUILT for build 27 (Ruling R918; design `design-FR849.md`)." in place of "Not built."
   - FR-851: the same with `design-FR851.md`, and add that the design also closes the destruction's stray
     trash copies (design question Q2).
   - FR-850: add a dated sentence per `design-FR849.md` question 2 option (a): after FR-849, an item skipped as
     a duplicate or failed also leads a later item that names its file to "attached file no longer present".
     It stays not built.
   - FR-826: add a dated sentence per `design-FR848.md` question I.3 option (a) (the plain raw output in an
     encrypted project's `worker-<id>/out/`), with what the design says about it.
   - `design-FR851.md` question Q6 says a trigger is added to "the gap listed by Ruling R896 point 5". Find
     where the list holds that gap (`grep -n "R896"`); add one dated sentence there. If you cannot find it
     with certainty, change nothing for this point and report it.
3. Check: the list still has every earlier entry (count the lines that begin with `**FR-` before and after:
   after = before + 7); no entry number is used twice.

## Piece 2: part 26 of the owner's document — `R/docs/review/final-review-for-the-owner.md`

Read that document's top note (line 3) and its part 25 in full: part 26 has the same layout, the same order of
headings and the same plain voice. Find where part 25 sits and put part 26 in the matching place (the
document's own order tells you whether newer parts go above or below; follow it). Replace the top note (line 3)
by a new one in the same style, with today's date and the Central time read from the clock, saying in two or
three sentences: build 26 is requested; the six hands-on checks were walked again in the running app of
build 26 and corrected; one step of the second check was wrong for build 25 too (say which, as below); the
file to use is `docs/review/test-build-26.md`.

The facts for part 26 (use them all; add nothing you cannot find in the sources named in Piece 1):
- **What build 26 is:** build 25 plus three changes. (1) A file the app has stored (by an import, a Bulk
  import, a link capture or a transcript edit) now leaves its working folder inside the library at once,
  instead of staying there until the app is next opened; a transcript edit now waits for or gives way to a
  destruction like any other work on the file; the tidy-up at opening overwrites what a destruction had set
  aside. (2) On the Governance screen the list under "Due for destruction" fills as soon as "Save changes" says
  "Saved."; a time zone typed but not yet saved stays in its field. (3) On the Transcript screen the "Speech
  model" list starts on "medium" if it is installed, otherwise on the most accurate installed model.
- **Tested:** on the joined tree, with nothing else running: of 13,925 unit tests 13,915 passed, 9 are skipped
  and ONE failed. That one was an out-of-date screen test that still expected the list to start on "medium";
  the app did what was ruled. The test was replaced by two, and the type check and the whole screen test folder
  (144 files, 3,336 tests) passed on the mended tree. Scripts 127 of 127; non-root tests 75 of 75; both lints;
  the UI build; 244 browser scenarios; the worker's 430 tests; the shell's 144; the Linux build; 10 desktop
  scenarios; the launch check: all passed.
- **Pushed:** "Build request 26" on the branch `claude/pdf-reader-highlights` (commit 57d2977), 8 December,
  12:15 am Central. `main` is untouched and still holds build 17. I cannot see GitHub's build from where I
  work: the green tick is the owner's to check.
- **Process:** change (1) went through the full process: built by one agent, attacked by a second who had not
  built it (1 important point, 7 small), mended by a third, looked at again (4 small), mended again (one line
  of the app), looked at a third time (2 small, tests only), guard tests added. No reviewer found a way to make
  it remove or overwrite a person's own file or a file still being read. Changes (2) and (3) went through the
  lighter process.
- **The rehearsal:** all six hands-on checks were walked in the running app of build 26 by two groups of
  agents with a scripted browser; at every step the screen's text was saved; a further agent who had not seen
  the app tried to refute every quoted sentence against that saved text (it sent 27 claims back to be done
  again); a last agent went through every step and sentence of the six cards: of 99, 75 were walked on
  build 26, 19 were changed and are covered by the new wording, and 5 cannot be shown with stand-ins.
- **What changes for you (the six checks):** T1: the "Speech model" sentence; for a moment after the lock the
  line "Transcribing recordings …" may still show at the top, gone within 3 seconds. T2: step 7 (press "Close"
  in the source's panel, then click the title). T3: at step 4 the list fills at once. T4: for a moment the
  line reads "Checking…". T6: at step 2 the list fills at once; "Transcribing recordings 5/100" shows at the
  top while it runs.
- **Where I was wrong:** (a) T2's step 7 told you to click the PDF's title again from time to time. That shows
  nothing new while the panel is open; in the first rehearsal the title had only been clicked once, with the
  panel closed, and the sentence was my inference, not a rehearsed step. It was wrong for build 25 too. It is
  corrected, and the screen itself is being mended (FR-853). (b) I joined a screen change after running only
  that screen's own tests; an out-of-date test elsewhere showed up only in the full run. The whole screen test
  folder is now run before a join.
- **Faults the rehearsal met (new):** FR-853 and FR-852 as in Piece 1. Still there from before: after a
  destruction the source's "Files" list still shows the destroyed file with its size (FR-846); a dropped file
  says "Stored; it needs review: …".
- **Things only you can check:** the Mac build's green tick; a real speech model and a recording of several
  minutes; Finder; a post with a real video saved with the extension in your own browser; a real quit of the
  Mac app.
- **Being built now, for build 27:** FR-848, FR-849 and FR-851 (three follow-ups of change (1); say each in one
  plain sentence from the list entries) and the two screen fixes. Listed, not built: FR-850, FR-854 to FR-858.
- **Waiting for you:** the codes in `docs/review/test-build-26.md` (the six tests T1 to T6; `M`; `R1` to `R3`
  or `S a`; `D41`, `D40`, `D39`, `D38`), and one question on speed: for work that can damage data, may a small
  change made after the second look be checked by me (reading it and breaking it on purpose to see the tests
  catch it) in place of a third fresh reviewer? A = keep the third reviewer; B = I check it (saves about an
  hour each time; my recommendation).

## Report (short, no file dumps)
Where part 26 was put and its length in lines; the new top note; the seven new entries' title sentences; the
changed entries; the R896 point (found or not); the count check; anything you could not find in the sources.
