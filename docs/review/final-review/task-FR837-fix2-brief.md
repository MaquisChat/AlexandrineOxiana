# FR-837 — second fix round, after the second look (working copies that a destruction does not reach). FULL process. Small.

You are a FRESH fixer: you built none of this. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-837`, branch `fr-837-working-copies`, head 10d815f. Work only there. A short third look will check your round with mutations: every rule needs a test that fails, by an ASSERTION and not by a time-out, without the line that keeps it.

What the code is: a local-first research app for social scientists (TypeScript monorepo: pnpm 10, Node 22, strict ESM, Vitest; the engine is `packages/library`). A researcher can DESTROY the raw data of a source (`destroyRaw`, `packages/library/src/retention.ts`); a certificate then says the files are overwritten and gone. Work on files happens on COPIES in folders under `<library>/.tmp/`. This branch makes each piece of work remove its own working copy as soon as the file is stored (`packages/library/src/stored-copies.ts`, `dropStoredCopies`; in Bulk Import through `Run.dropStored`, `packages/library/src/import/bulk/run.ts`), overwriting it when a destruction is in progress in the project, and makes the sweeps of `.tmp` overwrite a folder a destruction had set aside (`removeStaleEntry`, `overwriteEach`, `packages/library/src/destroy-jobs.ts`). The worst fault would be a removal that touches a person's own file or a file something still reads.

## Read first, in this order
1. `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/r21-common.md` IN FULL, then `r22-common.md` and `r23-common.md` in the same folder: every working rule in them binds you (tests first and seen failing; single test files in the FOREGROUND at `nice -n 10`, one command at a time, each run under ten minutes, the tool call's own time-out raised so that nothing goes to the background; no background processes; never pass `--testTimeout`; never `git stash`; never push; do not edit anything under `docs/`; in a shared scratch folder remove only files you created, by exact name, never a wildcard; a command a permission check refuses is NOT tried again in another spelling or with another tool; if a removal is refused, leave the files and say so; no model name anywhere but the two commit trailers).
2. In `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/`: the second look `task-FR837-second-look.md` IN FULL (m-A to m-D, its probes SLB3, SLB3b, SLB4, its mutations N3, N6, N8, N10), then `task-FR837-fix-brief.md` (the rulings of the first fix round, R906) and `task-FR837-fix-report.md`.
3. The code: `stored-copies.ts` whole; `destroy-jobs.ts` (`removeStaleEntry`, `overwriteEach`); `import/bulk/run.ts` `updateInner` whole (about :2505–:2665) and `mergeInner`; the test files `src/import/bulk/fr837-bulk-copies.test.ts` and `src/fr837-working-copies.test.ts`.

## The coordinator's rulings (Ruling R910): build these, and nothing else

**1. (m-A) An update that finds nothing to change removes its downloads too.** In `updateInner`, the early `unchanged` return that comes BEFORE the change (about :2552–:2554) is preceded by `await this.dropStored(inputs)`, so that the two `unchanged` paths agree (the one inside the change already removes them). Before you build, show in your report with file:line what runs after that early return, in `updateInner` and in its callers, and that none of it reads the item's work-folder files.
   Tests in `fr837-bulk-copies.test.ts` (each seen FAILING on 10d815f unless said otherwise):
   - the second look's probe SLB4: a Zotero Web attachment whose metadata changed and whose file did not, imported again (`unchanged: 1`): its download is gone from `batch-<id>/zotero-web/…` while the run is held at a later item, and no file under `.tmp` holds its bytes after a `destroyRaw` of the stored asset has returned;
   - the second look's N3: an update that stores one NEW file while the item also carries a file the source already holds: BOTH downloads are gone right after the change (this may already pass on 10d815f; it must fail under the mutation `dropStored(newInputs)`).
   Also report, WITHOUT building anything for them: every other return in `mergeInner` and `updateInner` between `revalidate` and the change that leaves work-folder files of the item in place (file:line, what the item's outcome is, whether the files are byte copies of stored files).

**2. (m-B) A test for the fallback: a failing overwrite falls back to a plain removal.** No product change expected. The second look's SLB3b, first half: while a destruction is in progress in the project and the overwrite fails (the existing seam `shredSeams.failFor`), each stored archive entry is still unlinked at once, and the import's counts are the same as without the failure. The mutation N6 (`shredPath(real)` alone, no fallback) must fail it by assertion.

**3. (m-D) The sweep's overwrite is finished before the entry is removed: pin it if it can be pinned without a product change.** The mutation N8 (`void overwriteEach(path)`, not awaited) survives today because small files are opened before the removal unlinks them. Try a test in `fr837-working-copies.test.ts` that fails under N8 by assertion and is steady (run it ten times, with and without the mutation): for example a set-aside folder with enough or large enough files, hard links taken beforehand, all reading zeros over their full length after the sweep. If no steady test can be written without adding a seam to the product, do NOT add a seam: say so in your report, with what you tried. The mutation N10 (the file handle not closed) is not pinned: do nothing for it.

**4. Not built (say nothing more about them):** m-C (a link swapped in by another program between the check and the open: accepted; a hardening is listed as FR-851); the second look's surviving mutations N2, N4, N5, N7, N14 (harmless); FR-848, FR-849, FR-850 as listed.

**5. Nothing else changes.** No test that existed at 10d815f is changed (if one must, list every changed line and what replaced it; an assertion weakened is a fault). No new sentence a person reads; no new dependency; the lockfile, every `package.json` and `services/` unchanged.

## If a ruling cannot be built as written
Do not work around it: write NEEDS A RULING in your report (what the ruling says, what you found with file:line, the options, your recommendation) and build the rest.

## Mutations (each alone, restored with `git -C <worktree> checkout -- <file>`; table in your report)
Each failing at least one test by an assertion: the new removal before the early return dropped; N3; N6; N8 (if ruling 3 could be built).

## Runs to report (the package's OWN test time-outs; name each file's slowest test)
Each alone, in the foreground: `NODE_OPTIONS="--use-openssl-ca" nice -n 10 pnpm --filter @ao/library exec vitest run <file>` for the three `fr837-*` files (three times each at the end), `src/import/bulk/bulk.test.ts`, `src/import/bulk/bulk-abandon.test.ts`, `src/import/zotero-web.test.ts`, `src/repo/txn-temp-sweep.test.ts`, `src/worker-client.test.ts`; then `nice -n 10 pnpm --filter @ao/library typecheck`. The machine is shared (4 cores, little disk) and may restart: commit as soon as a part is green, and write your report early. `git status --short` empty at the end.

## Commit
`fix(library): an update that finds nothing to change drops its downloads; tests for the overwrite's fallback and the sweep (FR-837 second look)` (several commits are fine). Each message ends with exactly:

```
Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01JfZFTcXP1442Jh7BrkG3hS
```

No model name anywhere else. Do not push.

## Report
`/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-FR837-fix2-report.md`: per ruling what you built with file:line; each test and that it failed first; what runs after the early return; the other returns you found; the mutation table; NEEDS A RULING items; the runs with counts and each file's slowest test. Final message: at most 120 words — the head commit, the counts, what is uncertain or needs a ruling.
