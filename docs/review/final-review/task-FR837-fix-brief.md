# FR-837 — fix round after the adversarial review (working copies that a destruction does not reach). FULL process.

You are a FRESH fixer: you built none of this. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-837`, branch `fr-837-working-copies`, head 3954f45 (the build is `d7bc7aa..3954f45`, 7 commits). Work only there. A fresh second look will check your round with mutations: every rule needs a test that fails, by an ASSERTION and not by a time-out, without the line that keeps it.

What the code is: a local-first research app for social scientists (TypeScript monorepo: pnpm 10, Node 22, strict ESM, Vitest; the engine is `packages/library`, the service `apps/library-service`). A researcher can DESTROY the raw data of a source (a participant withdrew; a retention date passed): `destroyRaw` (`packages/library/src/retention.ts`) overwrites and removes the files, and a certificate then says they are gone. Work on files happens on COPIES in folders under `<library>/.tmp/`. This branch makes each piece of work remove its own working copy as soon as the file is stored (`packages/library/src/stored-copies.ts`, `dropStoredCopies`), overwriting it when a destruction is in progress in the project; makes the transcript edit register with the destruction registry (`destroy-jobs.ts`); and makes the sweeps of `.tmp` overwrite a folder a destruction had set aside. Two kinds of hole matter: a readable copy of a destroyed file left under `.tmp` after the destruction has returned; and, far worse, the removal touching a file that is a person's own or that something still reads.

## Read first, in this order
1. `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/r21-common.md` IN FULL, then `r22-common.md` and `r23-common.md` in the same folder: every working rule in them binds you (tests first and seen failing; single test files in the FOREGROUND at `nice -n 10`, one command at a time, each run under ten minutes, the tool call's own time-out raised so that nothing goes to the background; no background processes; never `git stash`; never push; do not edit anything under `docs/`; in a shared scratch folder remove only files you created, by exact name, never a wildcard; a command a permission check refuses is NOT tried again in another spelling or with another tool; if a removal is refused, leave the files and say so; no model name anywhere but the two commit trailers).
2. In `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/`: the review `task-FR837-review.md` IN FULL (I1, m1 to m7, its mutation table, its probes B1, H1, H2, E4, E5, S1, S4), then `task-FR837-report.md` (what was built, with its follow-up) and `task-FR837-brief.md` (the first rulings, R896, with rulings A and B in the report's follow-up).
3. The code: `packages/library/src/stored-copies.ts` whole; `packages/library/src/destroy-jobs.ts` (`destroyingIn`, `isSetAsideName`, `removeStaleEntry`, `destroyAside`); `packages/library/src/fs/shred.ts`; `packages/library/src/import/bulk/run.ts` (`prepareFiles` about :1780–:1815, `flushInner`, `createOneInner`, `mergeInner` about :2425–:2460, `updateInner` about :2505ff, `dropStored`); `packages/library/src/transcript-segments.ts` (`addTranscriptVersion`, about :380–:475); the three test files `src/import/bulk/fr837-bulk-copies.test.ts`, `src/capture/fr837-capture-copies.test.ts`, `src/fr837-working-copies.test.ts`.

## The coordinator's rulings (Ruling R906): build these, and nothing else

**1. (I1) A merge and an update that have stored work-folder files remove them at once, as a create does.** In `mergeInner`, after its change has gone through: `await this.dropStored(v.inputs)`. In `updateInner`, after its change has gone through: `await this.dropStored(inputs)`. Nothing is removed when the change was refused or failed. Before you build, read what runs AFTER the change in each of the two (text recognition, viewing copies, the report's counts and notes, anything else) and show in your report, with file:line, that none of it reads the removed files (the review's "Point 3" table did this for a create).
   Tests (each seen FAILING on 3954f45), in `fr837-bulk-copies.test.ts`:
   - the review's probe B1, merge half: an archive entry merged into an existing source (by DOI or ISBN): its file is gone from `batch-<id>/…` when the scan has moved to the next item (not only at the archive's end), and the asset the merge stored is byte-identical to the entry;
   - the update half (the review showed it by reading only): a Zotero Web attachment that changed, imported again so that the item is UPDATED: the download is gone from `batch-<id>/zotero-web/…` right after the update's change, before the batch ends, and the stored asset is byte-identical;
   - a merge whose change is refused or fails keeps its file (mutation: the removal moved before the change);
   - one of the two while a destruction is in progress in the project: the file is overwritten (observe it the way the existing tests for ruling A do).

**2. (m1) Ruling 1f gets its test: a removal that fails does not fail the import or the capture.** No product change expected. A test through the Bulk door and one through the capture door (or the helper called directly, if a door cannot be made to fail): the removal throws (a mocked `rm`, or a path that `rm` refuses), the import or capture answers exactly as when the removal works (same counts, same source stored), and no rejection is left unhandled (listen for `unhandledRejection` and `uncaughtException`, as the review's probes did). The review's mutation f (both catches in `stored-copies.ts` dropped) must fail it by assertion.

**3. (m2, and the review's mutations a and c) The helper removes regular files only.** In `dropStoredCopies`, a real path whose `lstat` is not a regular file is skipped, in both modes. Tests in `fr837-working-copies.test.ts` (or beside the existing helper tests), each in plain mode AND while a destruction is in progress in the project:
   - a directory inside the work folder handed in: nothing is removed, the other items' files in it are byte-identical (the review's probe H1; fails on 3954f45 in the destruction mode);
   - the work folder itself handed in: untouched (mutation c, `within` made inclusive, must fail);
   - a path that runs THROUGH a symbolic link inside the work folder to a folder outside it (`<work>/link/file`, the link leading to a person's folder): the person's file is byte-identical and still there (mutation a, the file's real path not taken, must fail).
   A work-folder file that is a HARD link to a person's file stays as it is (the review's H2): nothing in the app puts one there; do not build a guard.

**4. (m3) A later item that names a work-folder file another item of the batch already owns gets the note it got before this branch.** In `prepareFiles` the `fileOwners` check comes before the `stat`, so that item reads "same file as another item in this batch" as at d7bc7aa, and not "attached file no longer present". Build this ONLY if it is a change of the order of those two checks and nothing else; if it needs more, do not build it: write it under NEEDS A RULING with what you found. Test: the review's probe B1, second half (fails on 3954f45).

**5. (m4, m5, and the review's E3) Three tests for the transcript edit, no product change expected** (if one shows a fault, mend it and say so), in `fr837-working-copies.test.ts`:
   - the review's E4: an edit OF an edit, while the destruction of its RECORDING is held before its change, is refused with `DestructionInProgressError` and nothing is stored (mutation g, the edit registered on `input.basedOn ?? parents[0]`, must fail it);
   - an edit whose folder is set aside DURING its store, so that the store fails with ENOENT, answers `DestructionInProgressError` and not the store's own error (mutation o, the catch's mapping removed, must fail it);
   - after a destruction that FAILED, the same edit saved again is stored (if a test already pins this, name it and add none).

**6. (m6) The words stay as ruled.** An edit cut by a destruction that then fails answers the same sentence as one cut by a destruction that succeeds. No change: the edit screen keeps the typed text and says so (read in the running app on 7 December), and a second save goes through (test 5, third point).

**7. (m7) A sweep's overwrite of a stale set-aside entry carries on past a failure.** `removeStaleEntry`, for a set-aside name: every regular file in the entry is overwritten where that is possible, a failure on one file does not stop the others, and the entry is then removed; it still never throws. `shredPath` itself and `destroyAside` do NOT change (a destruction's own steps keep their order and their failure). The walk never follows a symbolic link (`lstat`): a link is removed as a link.
   Tests (in `fr837-working-copies.test.ts`, beside S1 and S2):
   - the review's probe S1: a stale set-aside folder with `partA` and `partB`, the overwrite of `partA` made to fail through the existing seam (`shredSeams.failFor`): a hard link taken to `partB` before reads zeros over its full length afterwards, and the folder is gone (fails on 3954f45);
   - if no test pins them yet, the review's S4 guards: a stale set-aside folder holding a symbolic link that leads out to a person's file, and a symbolic link WITH a set-aside name that points to a person's folder: only the link is removed, the person's file is byte-identical.

**8. Listed, not built (say nothing more about them):** the link capture's `refresh()` (its stored `refresh.platform-metadata.json` is removed by `done()` a moment later); the review's surviving mutations b, k and m (harmless); the hard-link case H2; a link capture's raw tool output in its folder until the capture ends (new list entry FR-848); the unpacked copy of a Bulk item that was skipped as a duplicate (new list entry FR-849).

**9. Nothing else changes.** No test that existed at d7bc7aa is changed. Of the tests added in `d7bc7aa..3954f45`, list every changed line and what replaced it; an assertion weakened is a fault. No new sentence a person reads; no new dependency; the lockfile, every `package.json` and `services/` unchanged; the removal writes no audit entry.

## If a ruling cannot be built as written
Do not work around it: write NEEDS A RULING in your report (what the ruling says, what you found with file:line, the options, your recommendation) and build the rest.

## Mutations (each alone, restored with `git -C <worktree> checkout -- <file>`; table in your report)
At least these, each failing at least one test by an assertion: the removal dropped from `mergeInner`; dropped from `updateInner`; moved before the change in `mergeInner`; the review's f (both catches dropped); the `lstat` check removed; the review's c (`within` inclusive); the review's a (the file's real path not taken); the order of `fileOwners` and `stat` put back (if ruling 4 was built); the review's g; the review's o; the sweep stops at its first failure again; the sweep's walk follows links (`stat` for `lstat`).

## Runs to report (the package's OWN test time-outs: never pass `--testTimeout`; name each file's slowest test)
Each alone, in the foreground: `NODE_OPTIONS="--use-openssl-ca" nice -n 10 pnpm --filter @ao/library exec vitest run <file>` for the three `fr837-*` files (three times each at the end: steady?), `src/fr834-destroy-ends-jobs.test.ts`, `src/fr834-review-fix.test.ts`, `src/fr825-worker-lock.test.ts`, `src/import/bulk/fr825-bulk-lock.test.ts`, `src/import/bulk/bulk.test.ts`, `src/import/bulk/bulk-abandon.test.ts`, `src/import/bulk/disk-full.test.ts`, `src/import/zotero-web.test.ts`, `src/capture/link-capture.test.ts`, `src/capture/link-capture-locked.test.ts`, `src/capture/profile-capture.test.ts` (about 100 s), `src/transcript-segments.test.ts`, `src/transcript-segments-sealed.test.ts`, `src/repo/txn-temp-sweep.test.ts`, `src/repo/txn-temp-sweep-unit.test.ts`, `src/worker-client.test.ts`, `src/retention.test.ts` (find each by name if a path differs); then `nice -n 10 pnpm --filter @ao/library typecheck` and `--filter @ao/library-service typecheck`. If your change makes a test run longer than a third of the package's time-out (30 s), say so. The machine is shared (4 cores, little disk) and may restart: commit as soon as a part is green, and write your report early. `git status --short` empty at the end.

## Commit
`fix(library): a merge and an update drop their stored copies; the helper removes regular files only; a sweep's overwrite carries on (FR-837 review)` (several commits are fine). Each message ends with exactly:

```
Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01JfZFTcXP1442Jh7BrkG3hS
```

No model name anywhere else. Do not push.

## Report
`/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-FR837-fix-report.md`: per ruling what you built with file:line; each test and that it failed first; what runs after a merge's and an update's change and why it does not read the removed files; the mutation table; every changed line of a test from `d7bc7aa..3954f45`; NEEDS A RULING items; the runs with counts and each file's slowest test. Final message: at most 150 words — the head commit, the counts, what is uncertain or needs a ruling.
