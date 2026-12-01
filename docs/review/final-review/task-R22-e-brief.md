# Round 22, batch E — the engine: a damaged project record, and a backup check that re-creates a folder that is gone (FR-803; FR-795's ruling 22; Ruling R796)

You are the implementer. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-3b`, branch `r22-e-engine`, base build request 21 (e793996). Read `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/r22-common.md` first (it sends you to `r21-common.md`).

## Item 1 — FR-803: a project whose `project.json` is damaged stops the whole library from opening
Entry: `grep -n "FR-803" /home/user/AlexandrineOxiana/docs/review/final-review/final-review-list.md`. History: round 21 (Ruling R778, `grep -n "Ruling R778" /home/user/AlexandrineOxiana/docs/handoff/LEDGER.md | cut -c1-3000`) gave the loader, the index rebuild and "Check library" ONE shared rule for what in `Projects/` is a project and what in `Sources/` is a source; find that rule and build on it.

Wanted:
- A library in which one project's `project.json` is torn (cut short), is not valid JSON, is valid JSON of the wrong shape, is empty, or is missing while the folder has the other marks of a project, OPENS. The other projects load, list, take changes, are indexed, backed up and checked exactly as if that folder were not there.
- That project is not in the project list. It is SAID, through the mechanism the engine already has for things found wrong at an opening (`integrityWarnings`: find how a warning's kind becomes a sentence on the Library screen and in "Check library", and use that; add one kind). The sentence, fixed: "A project's folder in this library could not be read, because its record file (project.json) is damaged: {the folder's name}. The other projects are not affected. Nothing in that folder has been changed. Restore the project from a backup, or put back a good copy of the file."
  The folder's name is outside text: it is shown through `UserText` and never logged.
- NOTHING is ever written into, moved out of, or deleted from that folder by the app: not by the opening (no roll-back of an "unfinished change" there, no sweep of leftover files), not by the index rebuild, not by "Check library", not by a backup (find out what a backup of the library does with it and report it), not by creating a new project (a new project must not take the same folder), not by "Move library" (the folder travels with the library as it is: find out what the move's copy and its verification do with it, and make it travel or say in your report exactly what happens).
- An encrypted project whose `project.json` is damaged: same.
- The opening still refuses, as today, when `library.json` itself is damaged: do not change that.
- Whether "Restore" can in fact bring back ONE project while the library is open with that folder in place: find out by reading and by a test. If it cannot, do not change the restore: say so under NEEDS A RULING, with what the sentence should then say.

Tests, each seen failing first, beside the tests of the loader, the index rebuild and "Check library": the five shapes of damage; a change in another project while the damaged one is there; the folder's bytes identical before and after an open, a rebuild, a check, a backup and a new project (hash every file); the service's answer for the Library screen carries the warning with the sentence.

## Item 2 — the backup check must never re-create a library's folder that is gone
Found by a reviewer (`/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R21-T6-review.md`, "Notes on T5", first point): after a library is opened and its folder is then renamed or its disk removed, a background backup check re-creates `<old place>/Backups` with `fsp.mkdir(dir, { recursive: true })` (`packages/library/src/export/backup.ts`, about lines 350, 588 and 1258: find every such call there and in what the check calls). On a Mac this re-creates a renamed library folder under its old name, empty but for `Backups`, and renaming the folder back then fails.

Wanted: no code path that only CHECKS or LISTS backups creates anything. A path that must create `Backups` (making a backup) creates `Backups` itself and never its parents: when the library's root is not there, it fails with the error it would have got without the `mkdir`, and nothing is created at the old place. Tests: the root renamed away, then each of the paths (the check, the list, a backup, a prune, whatever else calls them): nothing exists at the old place afterwards (assert the old root path does not exist); with the root in place and no `Backups` yet, making a backup still creates it.

## Not yours
Anything in `apps/library-service/src/state.ts` about the folder watch (another agent has it). The interface, beyond what item 1's sentence needs to be shown (if the existing warnings list shows a new kind without a change, change nothing there).

## Report: `task-R22-e-report.md`. Final message at most 150 words.
