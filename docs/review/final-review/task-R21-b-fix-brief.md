# Round 21, batch B — fix round (Ruling R772)

You are a FRESH implementer taking over batch B after its review. The branch `r21-b-move-restore` (worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-2`, head ccb8329) already holds the batch as built: FR-682 (in a split move the moved projects' backups go with them and "Delete the old copy" removes them), FR-729's remainder (only the moved projects' kept warnings go with them), FR-743 (a restore names what it left out on a verified record; the export's notes use it). You mend what the review found; you rebuild nothing. **This code moves and DELETES backups: a backup is never deleted unless its copy at the new place was verified, and never one of a project that stayed.**

## Read first, in this order
1. The common brief: `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/r21-common.md` (it binds you: tests first and seen failing, single test files at `nice -n 10`, the trailers, nothing under `docs/`, the rule on refused commands).
2. The batch's brief: `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R21-b-brief.md`.
3. The first implementer's report: `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R21-b-report.md`.
4. **The review, in full:** `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R21-b-review.md` (I1, M1–M4, and its probes).
5. The diff so far: `git diff 7a7125e..ccb8329` in your worktree.

## The coordinator's rulings on the review
**I1 — mend as the reviewer says.** `packages/library/src/move.ts` about :552: a damaged `Backups/backups-manifest.json` or `backups-state.json` at the old place must not make a split move fail (today the parse error escapes as a raw JSON error). A file that cannot be read or parsed is treated as absent, as the code's own comment promises. Tests, seen failing first: a split move with a torn manifest, and one with a torn state file — the move succeeds; the moved project's backups that can still be told (through the other file) go with it; no manifest is written at the new place where the old one could not be read, and the new library lists the moved backups after its own rebuild; "Delete the old copy" removes the moved project's backups and keeps the staying project's.

**M1 — mend, in the smallest safe form.** After "Delete the old copy" the remaining library's manifest and state still name the moved backups, whose files are now gone. `deleteOldCopy` (`move.ts` about :1694) collects the `Backups/<name>` files it actually removed; then:
- (a) if the remaining library is OPEN in this process, the existing `forgetMissingBackups(remainingRepo, names)` (`export/backup.ts` about :1590) is called through that library's own writer (find how the service holds the repo and pass it in; never write those files from the move directly);
- (b) if the remaining library is NOT open in this process (find out which is the usual case after a split move and say so in your report): do it at that library's next writable opening ONLY IF an at-open pass over the backups' bookkeeping already exists to which this is one call; if there is none, build nothing for (b) and say so — the stale entries are then left (nothing lists them, and a later backup of the same name replaces them), and the coordinator lists it.
The moved projects' other keys in the old state file (`failures`, `undestroyed`, `destructionProblems`, `retries`, `oldCopiesUndestroyed`) are dropped in the same pass where (a) or (b) runs. Tests for whichever of (a) and (b) you build; in every case a test that the staying project's entries are untouched.

**M2 — make P5 exact** (`retention-old-copies.test.ts` about :416–421): exactly one amendment, with `backups.removed` naming the moved backup at the new place. Correct the report's sentence about it.

**M3 — add the test** the reviewer proved by probe (P5b): a split move; a destruction at the new place; "Delete the old copy" removes the verified old backup; the certificate's `oldCopies.status` is "deleted"; the two amendments; the old-copies warning ends.

**M4 — say it.** A backup in the old place's `Backups` that cannot be matched to a project (no manifest entry and no owner on record) stays behind: "Delete the old copy" now counts such files and says so through the warnings its result already carries (find their form and where the screen shows them). The sentence, word for word: "1 backup in the old library's Backups folder could not be matched to a project and was left where it is." / "N backups in the old library's Backups folder could not be matched to a project and were left where they are." (N in digits.) It appears only when the count is above zero. Test both forms, and that such a file is never deleted.

## Not yours
The engine's roll-back and relink (batch A), the bulk import, the interface beyond showing the new warning where warnings of the delete are already shown, the sentences of the export's notes (the review's table of them is accepted as it is).

## Runs and report
Run alone: `move.test.ts`, `restore-governed.test.ts`, `retention-old-copies.test.ts`, the backup's test files, the service's move routes' test files, the Move screens' test files if you touched them; `pnpm --filter @ao/library typecheck` and the typecheck of any other package touched. One commit per finding mended. Append a section "Fix round (R772)" to `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R21-b-report.md`: per finding what changed with file:line, each test and that it failed first, every sentence a researcher sees that is new (word for word), existing tests changed and why, what was NOT built of M1 (b) and why, the runs.
Final message to the coordinator, at most 150 words, exactly one: status, head commit, tests added, what was left of M1, anything refused, the runs in one line.
