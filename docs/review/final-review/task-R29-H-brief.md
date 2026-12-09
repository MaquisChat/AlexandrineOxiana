# Brief: FR-846 parts B and C — "Hide from this list" for a destroyed file's line (FULL process: you are the builder)

You build one change in a desktop research app ("amanuensis": a local-first research workbench for social scientists;
pnpm monorepo, TypeScript strict, ESM, React, Vitest). You have no earlier context; this brief and the papers it
names are your whole task. A fresh adversarial reviewer will attack your work afterwards with planted faults, so
every guard you write needs a test that fails without it.

## Why
After "Destroy raw data" a file's record stays in its source on purpose (the backup's discard of destroyed data, the
re-import check, a transcript's parent and the export's counts all read it). In the source panel's "Files" list the
file's line now reads, for example, `audio · destroyed on Dec 8, 2026` (part A, built: `destroyedWords` in
`packages/ui/src/screens/SourceDetail.tsx`). The owner decided: a person can hide such a line with a right click,
and can list it again. The record is NEVER deleted.

## Where
- Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-837`, branch `fr-846-hide`, head 183c299. Check first:
  `git -C <worktree> rev-parse --abbrev-ref HEAD` gives `fr-846-hide`, `rev-parse --short HEAD` gives 183c299,
  `status --short` is empty. If not, STOP and report.

## What to read (in `/home/user/AlexandrineOxiana/docs/review/final-review/`)
- `design-FR846.md`: section 0 (the facts, with the model to copy: `relinkLinkedAsset`,
  `packages/library/src/repo/sources.ts` about line 942), B option (a), C, D, G (parts B and C).
- `design-FR846-judge.md`: ALL findings F1 to F14 and its press points. Where the judge changes the design, the
  judge holds, EXCEPT where the rulings below say otherwise (the owner decided after the judge wrote).
Trust the code over the papers' line numbers.

## The owner's words (decided on 8 December; change none, add none)
- The menu item on a destroyed file's line: `Hide from this list`
- The line under the list when lines are hidden: `1 destroyed file is not listed.` and, for several,
  `{n} destroyed files are not listed.` with a button `List again`
- Nothing is asked when a line is hidden (no confirmation).
- There is NO visible button on the destroyed line itself, no "More", no three dots: right click only.
If you find you need any other word that a person sees or a screen reader speaks, STOP and report.

## Rulings of the coordinator
1. **Hide = one governed, audited, crash-safe change to ONE file's record** (the project's rule R26: `assertWritable`,
   `assertUnlocked`, `runMutation` with its marker, the record re-read INSIDE the change, `writeSourceFile`,
   `tx.entity`, `tx.record("asset", id, before, after)`), modelled on `relinkLinkedAsset` but WITHOUT its re-index
   (the judge's F4: no `tx.index`).
2. **The field** is one optional time on the asset in the core model (`packages/core/src/model/asset.ts`):
   `hiddenFromListAt` (the model's `Timestamp`). Not `unlisted`. Absent means listed.
3. **The service refuses a hide, writing nothing,** unless the asset exists in that source AND has
   `status === "destroyed"`; also when the project is locked or the library is read-only (as relink refuses). A hide
   of a line that is already hidden changes nothing and answers as a success with the record (no second audit
   entry). The refusals are audited as the model's refusals are.
4. **"List again" = one governed change that clears the field on EVERY hidden destroyed file of that source** (one
   audit entry, each changed asset recorded with `tx.record`). With nothing hidden it changes nothing and answers
   with the record.
5. **Operation names** (they show as they are in the audit log screen; no plain sentence is added to `PLAIN_OPS`):
   `asset.hide-row` and `asset.show-row`.
6. **The governance request:** the change asks the SAME request that every other change to a source's record asks
   (`storeRequest(current.source.provenance)`, as relink does). No new kind of request is added to the policy
   engine. FIRST, before building, make the probe the judge asks for (its press point 3): by reading
   `packages/library/src/governance` (or wherever `storeRequest` is decided) and by one small test, find which
   project rules can refuse that request for a source that is already stored, and what a person then reads. Write
   it into your report under "Probe: what can refuse a hide". If a rule that a project commonly has (a default of a
   new project, or a rule a researcher sets on the Governance screen in the ordinary course) would refuse the hide
   of a line in an ordinary project, STOP after the probe and report before building anything.
7. **The screen** (`SourceDetail.tsx`; a small component of its own is fine):
   - Only a line with `status === "destroyed"` gets `onContextMenu`; it calls `preventDefault()` and opens a small
     `role="menu"` at the line, built like the existing annotation menu (`packages/ui/src/reader/AnnotationList.tsx`
     about lines 555-605 and its CSS: theme tokens only, no new colour). Its accessible name comes from the file's
     name on the line (`aria-labelledby`), so no new word is spoken.
   - One item, `Hide from this list`. The menu takes the focus when it opens; Enter or Space chooses; Escape or a
     click outside closes it and gives the focus back to where it was. In a read-only library the item is disabled
     the way the panel's other buttons are (the judge's F10).
   - A right click on any other line, and anywhere else, does nothing new.
   - A line whose record holds `hiddenFromListAt` is not drawn. Under the list, when at least one line is hidden,
     one muted line with the count words above and the button `List again` (disabled in a read-only library).
   - After a hide the line leaves and the focus goes to the "Files" heading or the next line (pick one, test it).
     A refusal from the service makes the panel read the record again and shows the service's own sentence, as the
     panel's other actions do; no new sentence.
   - The row is NOT made focusable and no key opens the menu on the row (the owner chose right click only). Write
     in your report, under "Known limit", that a person who uses only the keyboard cannot hide a line.
8. **Everything else that reads the record keeps working and is pinned by a test:** the backup's discard of a
   destroyed file, the restore's count and the export's "omitted" count still see a hidden destroyed file; a hide
   during a backup neither lets destroyed data into the backup nor discards a good backup (the judge's F6); hiding
   a destroyed original leaves its transcript's line and link as they were (F11); a restored or exported project
   keeps the field (press point 5). A crash between the marker and the commit rolls the hide back (the R26 harness
   the model's tests use).
9. If the change needs a schema migration of the library's index, STOP and report (none is expected: the field
   lives in the source's own file and nothing is re-indexed).

## Tests first
The design's section G lists the tests of parts B and C; the judge adds F6, F11 and its press points 2, 4, 5. Write
each, run it, and SEE IT FAIL for the right reason before the code that makes it pass (keep the failing logs). Screen
tests assert the exact words above, character for character, including the plural and the count.

## Run (FOREGROUND only, one command at a time, each under ten minutes; raise the tool call's own time-out)
Logs go to `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/H-<n>.log`.
- One file at a time: `cd <worktree>/packages/<pkg> && nice -n 10 pnpm exec vitest run <file> > <log> 2>&1; echo "exit $?"; cd /home/user/AlexandrineOxiana`
  (the same in `apps/library-service`). Never pass `--testTimeout`.
- At the end: the typecheck and the lint of each package you touched (look at each `package.json`), and the whole
  test folders of `packages/core` and `packages/ui`; for `packages/library` and `apps/library-service` the test
  files of the areas you touched (sources, backup, restore, export, routes), each as one command under ten minutes.
- If the worktree's `node_modules` are missing, run `pnpm install --frozen-lockfile --offline` once at its root; if
  that fails, STOP and report (no download).
- Read logs with the Read tool, grep or tail. Never pipe into `rev` or `head`. Other agents run tests on this
  machine: a test that fails only by a time-out is run once more before you call it a failure, and you say so.

## Rules that bind you
- Work only in that worktree; `git -C` and absolute paths; if you `cd`, `cd` back to `/home/user/AlexandrineOxiana`
  in the same command. Never `git stash`. Never push. Never touch another worktree or branch or anything under
  `/home/user/AlexandrineOxiana/docs/`.
- A command that a permission check refuses is not tried again in another spelling or with another tool: report it.
- The scratch folder is shared: remove only files you created, by exact name, never a wildcard; if a removal is
  refused, leave the files and say so.
- UI rules of the project: colours only from theme tokens; user and source text only through `UserText`; never
  `innerHTML`.
- No model name of an AI assistant in any file or commit message apart from the commit trailers below.
- Commits on `fr-846-hide`: (1) the core field and the library's two changes with their tests; (2) the service's
  routes and the screen's API client with their tests; (3) the screen with its tests. Each message says in plain
  words what changed and ends with exactly these two lines:
  (the co-author trailer line is in the working copy of this brief)
  Claude-Session: https://claude.ai/code/session_01JfZFTcXP1442Jh7BrkG3hS

## Report
Write `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R29-H-report.md`: the probe of ruling 6 first; what
you built file by file with line counts; each test with what it asserts and the message it failed with first; the
results (counts, durations) of every run; every word a person can now see or hear that was not there before, with
the file and line; the known limit; every place where the code differed from the papers and what you did;
everything you are unsure of; `git status --short` (must be empty) and `git log --oneline -4`.
Your final message is short: done yes/no, the new head, the report's path, the test results in one line, what is
uncertain. No file dumps.

The project's owner chose these words on 8 December in the coordinator's question dialog. The coordinator sends you.
