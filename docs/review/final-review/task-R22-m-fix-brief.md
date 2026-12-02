# Round 22, batch M — fix round after the review (FR-799, FR-797; Ruling R799)

You are a FRESH implementer taking over a reviewed batch for its fix round. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-4`, branch `r22-m-move-export`, head 0204501 (three commits on base e793996).

## Read first, in this order
1. `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/r22-common.md` (it sends you to `r21-common.md`: both bind you).
2. The first brief `task-R22-m-brief.md`, the first implementer's report `task-R22-m-report.md`, and **the review `task-R22-m-review.md` in full** (its probes tell you how to stand each case up).
3. The diff `git diff e793996..0204501`.

## The coordinator's rulings — build each, one commit per point, tests first and each seen failing

1. **The review's I1: when the record cannot be written, the moved backups are DELETED all the same.** The first implementer chose to keep them at the old place (so that the disk and the list never disagree); the review showed that then nothing says so and nothing ever offers the deletion again, so a moved project's full backups stay behind in a library the project has left. The person asked for the old copy to be deleted, and a project's data must not stay behind without a word. Wanted: the record is still written FIRST; if that write fails, the deletion goes on exactly as it did before this batch (the base's behaviour: the remaining library's list keeps the stale names, which nothing shows and which a later backup of the same name replaces — the state FR-799's entry describes as harmless). No new sentence. "The old copy was deleted." is then true. Tests: the record cannot be written (the review's probe: its path made a folder; and a write that throws through the seam the move's tests use) → the moved backups are gone from the old place, `kept` does not name them, the deletion's result is as at the base; and the branch is held by a test (remove it, see the test fail).
2. **Minor 2: a moved project's notes are forgotten only when NONE of its recorded backups is still there.** Today the pass forgets all of a moved project's notes (failures, undestroyed, destruction problems, retries, old copies undestroyed) as soon as ANY one of its recorded backups is gone, which includes a kill between two deletions, with another backup of that project still present and listed. Test in the kill-after-one case: the notes stay while one backup is still there, and go when the last is gone.
3. **Minor 1 and Minor 4: a record that is not ours is put aside safely.** A name with a control character (a NUL included) is not a valid name: it is skipped, the valid names beside it are still acted on, and the record is removed as any other. A record larger than 1 MB is invalid: nothing is forgotten, and it is removed. A record that is not a file (a folder of that name) is ignored and LEFT (the app never removes a folder it did not make): the opening succeeds, nothing is written, and this is said in a comment at the read. Tests for each.
4. **Minor 3: FR-797's sentence loses its promise and takes the house's words.** Fixed, word for word — one file: "1 file whose details could not be read was left out: the app treats it as if it contained location data, and this project hides locations." — several: "{N} files whose details could not be read were left out: the app treats them as if they contained location data, and this project hides locations." (No "yet", no viewing copy: the app may never be able to read such a file. The sentence for files that DO have a location is unchanged.)

## Accepted, not to be built
Minor 5 (the record's temporary file after a kill is not swept, like the list's own temporary files: listed). The new opening hook `onLibraryOpened` as placed.

## Must not change
FR-804's two sentences and its decision; the files a project export leaves out and `omittedFiles`; every existing test of the move, the backups, the restore and the export (run them: `move.test.ts`, the `backup*.test.ts` files, `restore-governed`, `project-export*.test.ts`, `retention-old-copies`, `kept-warnings`, `library.test.ts`).

## Report and final message
Append a section "## Fix round" to `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R22-m-report.md`: per point what you built with file:line, each test and that it failed first, every sentence new or changed word for word, NEEDS A RULING, the runs. Final message at most 150 words.
