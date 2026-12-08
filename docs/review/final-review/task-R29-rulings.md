# Round 29: the coordinator's first rulings on the designs of 8 December 2026

Written by the coordinating agent after workflow `round-29-designs` (run `wf_4618a025-fcc`; read-only; 8 agents).
Papers, all in `docs/review/final-review/`: `design-FR828P4-map.md` (facts), `design-FR828P4-a.md` and `-b.md` (two
independent designs), `design-FR828P4.md` (the judge's, the one to build), `design-FR828R882.md` and `-judge.md`,
`design-FR846.md` and `-judge.md`.

These are the rulings that do not need the owner. The questions FOR THE OWNER were put to them on 8 December
(Ruling R934); the remaining questions for the coordinator are ruled when the owner has answered and the probes on
a Mac are in.

## Part 1 — FR-846: a destroyed file in the "Files" list

The owner's decision: "show as destroyed, but give an option to remove it by right clicking".

1. **Three parts.** A: the row's words (the size and "encrypted" go; the row says it was destroyed and when).
   B: "remove" in the library. C: the right-click menu and the same action by keyboard.
2. **Part A is the lighter process and ships first** (design and judge agree, questions c): one screen file
   (`SourceDetail.tsx`), about 15 lines and its tests; the status and the date already reach the screen. It is built
   as soon as the owner has read the row's words; into build 28 if that is before the join, otherwise build 29.
3. **"Remove" never deletes the file's record.** It hides the row by a governed, audited, crash-safe change to the
   record (Ruling R26); the service refuses it unless the file is destroyed, re-reading the record inside the
   change. Deleting the record would break the backup's discard of destroyed data, the re-import check, a
   transcript's parent, restore and the export's counts, and it would remove evidence (design B, judge).
4. **The removal travels with the library and is in the audit log.** This is not asked of the owner: every change
   to the library is governed and audited (the project's binding rule). A removal kept on one computer only would be
   a second, unrecorded kind of state. The owner is told.
5. **The field** is a single time on the file's record (the judge's `hiddenFromListAt`), not a field named
   "unlisted" (that word already means something else in the review code). No re-index.
6. **Keyboard.** A right click cannot be reached from the keyboard, and a Mac has no key for it. Subject to the
   owner's answer: a small visible button with the action's own words on each destroyed row, besides the right-click
   menu; no "More" menu, no focusable row (the judge's change to the design).
7. **The web view's own right-click menu** stays as it is app-wide; only a destroyed row prevents it (questions d).
   Press point before the build: in the packaged Mac app a right click on a destroyed row opens the app's menu and
   not the web view's.
8. **No plain sentence in the audit log** for the new change (the judge's g); it shows under its operation name, as
   most changes do. The names are chosen at the build and shown to the owner with the other words.
9. **Which governance request the hide asks** is ruled after a probe (the judge's f): can a project rule that has
   nothing to do with listing refuse it?
10. **Parts B and C are the FULL process** (they touch a destroyed file's record and the audit log): adversarial
    review with mutations, fresh fixer, second look. One task.
11. **Listed as FR-867** (the judge's e): the review queue's file list also shows a destroyed file with no mark.

## Part 2 — FR-828 point 4: each transcription in a process of its own

The owner said yes (Ruling R931). The judge chose design B (the engine starts and ends one process per
transcription) with six pieces of design A and three fixes of its own; about 700 product lines in 11 files, in
stages. Noted now, ruled later:

- The first safe stage sends the kill inside the lock, before the folder's name is removed, and leaves the lock's
  answer as it is today. Whether the lock WAITS for the process's end (at most the existing 2 seconds) is the
  owner's question 1; it changes Ruling R386 (b) for the HTTP answer only.
- Four press points come before any build: PP1 and PP3 need the packaged app on a Mac (the build runner, question h
  (a)); PP2 and PP4 run here.
- Questions a to h for the coordinator: after the owner's answers and the probes.

## Part 3 — FR-828, the rule of R928 Part 0 (the lock's overwrite of a job's working copy)

Design `design-FR828R882.md`, judge SOUND WITH CHANGES. Taken now from the judge, because they are faults in the
design and not choices: F1 (the lock listener at a destruction's set-aside needs its own in-flight field: the design
as written does not cover a lock during the first try) and F2 (under the cap on open files, the largest files are
held first, so that the decrypted input copy is never among the plain removals). The rest (questions a to f of the
judge, a to g of the design) after the owner's two answers and the probes. It is built on top of point 4's second
stage and of round 28's `fr-833-index-log` and `fr-837-overwrite-retry`.
