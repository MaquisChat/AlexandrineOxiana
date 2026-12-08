# Build 27: rulings on the second looks (Ruling R920, 8 December 2026, 09:35 UTC)

These rulings answer the four second looks (`task-FR848-second-look.md`, `task-FR849-second-look.md`,
`task-FR851-second-look.md`, `task-SCREENS-second-look.md`, all in this folder). Each fixer does exactly what is ruled
for its branch here and nothing else. A point marked "not built" or "accepted" is not to be done.

Rules for every fixer (they repeat the standing rules):
- Work only in the named worktree, on its branch. Never push. Never `git stash`. Never change `docs/`.
- A product change is made TEST FIRST: the new test is written, run and seen to fail for the stated reason (keep the
  log), then the change is made and the test passes.
- Every new test is shown to fail under the mutation named for it (apply the mutation alone, run the one test file,
  keep the log, restore with `git checkout -- <file>`). A mutation counts as caught only when an assertion of the
  named test fails, never on a type error, a syntax error or a time-out.
- Tests run in the foreground only, one command at a time, single files at `nice -n 10`, each run under ten minutes
  (raise the tool call's own time-out), with the package's own test time-outs (never `--testTimeout`). Output goes to a
  log file in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/b27/`
  (name it `<KEY>-fix2-<what>.log`). Nothing is piped into `rev` or `head`.
- No fixed waits in a new test. A test's name says what it checks.
- In the shared scratch folder remove only files you created, by exact name, never with a wildcard. A refused command
  is not tried again in another spelling or with another tool.
- Commit on the branch with a message that says what changed, ending with the two trailer lines given in your brief.
  No model name anywhere else. At the end `git status --short` is empty.
- Report (short): what changed, test results with each file's slowest test, the mutation table, anything uncertain.

## FR-848 (`fr-848-capture-raw`, worktree `.claude/worktrees/fr-834`, head ceaebe1): tests only

1. **QA (a).** Add one test in `fr848-raw-output.test.ts` in the manner of the second look's probe PZ2: the store
   (`createSourcePreAuthorized`) is wrapped, and when the post's store is entered the test records whether the real
   removal of every raw file has ended (the info file, a raw comment list, and one unclassified download such as
   `live_chat.json`). It must pass at head, fail under M7b (call B not awaited) and fail under O1 (call B split, the
   unclassified downloads not awaited). It must not depend on how long the store takes. The 1 s pause in T1 and T3
   stays as it is.
2. **QB (b), bounded.** Add a variant of T12b during a held destruction of another source (the existing
   `holdOtherDestruction` and `shredSeams.failFor`): the overwrite of the first file fails and its plain removal fails
   too; the second file is still overwritten and gone. It must fail under O7 (the per-file catch kept only on the
   plain removal). If this needs more than the file's existing harness, stop, say so in the report, and it is listed
   instead; do not build a new harness for it.
3. **L-4.** Nothing to do (accepted as noted).
4. No product code changes. If a test seems to need one, stop and report.

## FR-849 (`fr-849-bulk-copies`, worktree `.claude/worktrees/fr-833`, head cce9ce5): one product mend, tests

1. **SL-1 (a): mended.** In `dropItemCopies` (`packages/library/src/import/bulk/run.ts`) the outstanding-read guard
   also asks of the file's REAL spelling, worked out lexically from the work folder's real path
   (`join(this.workReal ?? work, relative(work, p))`), with no system call on the path judged. A file is skipped when
   a given-up read is outstanding in its folder under either spelling. Test first: T16's case in a library reached
   through a symbolic link, with the read registered under the real path (the second look's probe
   `zz-probe2-FR849-linked`); red at cce9ce5 (`expected [] to deeply equal [ 'zotero-web/…' ]`), green after.
2. **A check, and a mend only if the check finds the case.** Find out whether any adapter of Bulk Import hands
   `item.files` paths inside the work folder in their REAL spelling (so that in a library reached through a symbolic
   link `within(work, p)` in `dropItemCopies` is false and the item's copy stays until the run's end). Read the
   adapters; then prove it either way with one test in a linked library in which a duplicate's (or a refused item's)
   own copy must be gone at the item's outcome.
   - If the test passes at head: keep the test, change no product code, say so.
   - If it fails at head: mend by using in `dropItemCopies` the same purely lexical predicate as `dropStored`
     (inside the work folder as spelled OR inside its real path; nothing asked of the path judged), and the outstanding
     guard of point 1 then asks of both spellings whichever one the path came in. OWN3 and OWN3's linked form must still
     pass (no system call on a person's own file).
3. **SL-2 (a).** A test in which the `realpath` of the work folder fails once, in `ensureWorkDir`, running OWN3's case:
   no call on the person's files, the batch finishes, the entries go. It must fail under L8 (the fallback
   `.catch(() => "/")`).
4. **SL-3 (a).** A variant of MF1 with the item's first file already removed before the item's outcome: the second
   file still goes at the outcome. It must fail under L7 (`continue` → `break`).
5. **SL-4, SL-5.** Accepted. Nothing to do.
6. After the changes run, each alone: `fr837-bulk-copies.test.ts`, `fr837-working-copies.test.ts`,
   `fr837-capture-copies.test.ts`, `bulk.test.ts`, `bulk-abandon.test.ts`, `fr825-bulk-lock.test.ts`,
   `zotero-web.test.ts`, and the library typecheck.

## FR-851 (`fr-851-overwrite-guard`, worktree `.claude/worktrees/fr-837`, head fdc2385): tests, one comment

1. **Q-1 (a).** Add the second look's probes as tests in `fs/fr851-overwrite-opens-what-was-checked.test.ts`:
   - PA: a system error other than "gone" at the walk's re-check (ENOTDIR: the walked folder's parent replaced by a
     plain file) is refused with that error. It must fail under L3 (the mend ends the walk on any error with a system
     code).
   - PB: a walk whose start folder is gone at the re-check does not run that folder's recursive removal; a person's
     folder renamed in at that name afterwards is left whole. It must fail under L1 (`return` → `break`) and under L2
     (`return` → `continue`).
2. **Q-2 (a): accepted, and named.** A folder renamed away and back around a walk's re-check ends that walk as if the
   folder were gone; a file left in it is then removed without an overwrite by the caller's removal. No product logic
   changes. Add one sentence naming this case to the module comment of `fs/shred.ts`, in the list of what is NOT
   closed, beside "a timed swap there and back". This comment is the only change allowed in a product file.
3. After the changes run `fs/fr851-overwrite-opens-what-was-checked.test.ts` and the library typecheck.

## Screens (`r27-screens`, worktree `.claude/worktrees/fr-832`, head fcddfd6): tests only

1. **QA (a).** Add to the FR-852 block of `TranscriptViewer.test.tsx` the second look's probes as tests (their code is
   in the appendix of `task-SCREENS-second-look.md`):
   - PA: a second run on another model after the first ended shows the second run's model, during it and after it;
     fails under O2 (order `chosenModel ?? endedModel ?? runModel`).
   - PB and PB2: a person's Stop and a failed run keep the run's model; each fails under O3 (the ended model kept only
     after "done").
   - PC: a pick made before a run that was started elsewhere stays during the run and after its end; fails under O5
     (the person's pick cleared at the run's end).
2. **QB (a) for G-2.** The test "a run that had already ended before the screen opened…" waits for something ON THE
   SCREEN that only a read, ended job shows, then asserts the starting model once. It must still fail under O7 (the
   ended model taken from a job already ended when nothing is followed).
3. **QB (a) for G-3.** One test: a pending run is replaced directly by another pending run with another job id and
   model, which then ends; the list stays on the second run's model. It must fail under O4 (`setFollowed` only when
   nothing is followed).
4. No product code changes. If a test seems to need one, stop and report.
5. After the changes run `TranscriptViewer.test.tsx` and `Library.titleClick.test.tsx` alone, the `@ao/ui` typecheck,
   and then the whole `@ao/ui` test folder once (alone, log kept).

## What follows (the coordinator's)

- FR-849's mend is a product change after a second look: a third, fresh look, limited to that mend and this round's
  new tests (Ruling R915 point 3 is not yet answered by the owner, so the third look stays).
- FR-848, FR-851 and the screens change tests only (FR-851: plus one comment): a closing check that every new test
  fails under its named mutation, that nothing else changed, and that the files pass at the final head; then the
  coordinator's own reading of each whole diff.
- Then the join `r27-join`, the full verification alone, and build request 27.
