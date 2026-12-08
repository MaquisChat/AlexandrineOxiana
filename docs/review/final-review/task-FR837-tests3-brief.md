# FR-837 — two guard tests asked for by the third look. Tests only; no product change.

You are a FRESH engineer on this branch: you built none of it. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-837`, branch `fr-837-working-copies`, head faaae66. Work only there. You add TESTS to one file, `packages/library/src/import/bulk/fr837-bulk-copies.test.ts`, and change NO product code. If a test you write shows a fault in the product, do NOT mend it: stop, write NEEDS A RULING in your report with what you saw, and commit only the tests that pass.

What the code is: a local-first research app for social scientists (TypeScript monorepo: pnpm 10, Node 22, strict ESM, Vitest; the engine is `packages/library`). Bulk Import (`packages/library/src/import/bulk/run.ts`) now removes an item's own working copies from the batch's work folder under `<library>/.tmp/` once the item is dealt with (`Run.dropStored` → `dropStoredCopies` in `packages/library/src/stored-copies.ts`). The helper removes only regular files whose real path lies inside the work folder; a person's own file (a linked file, a file in a folder they imported, a file in their Zotero storage) is handed to it too and must never be touched. The worst fault this code could have is removing or overwriting a person's own file.

## Read first
1. `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/r21-common.md` IN FULL, then `r22-common.md` and `r23-common.md` in the same folder: every working rule in them binds you (single test files in the FOREGROUND at `nice -n 10`, one command at a time, each run under ten minutes, the tool call's own time-out raised so that nothing goes to the background; send test output to a log file and read the log, and never pipe anything into `rev` or `head` (on this machine `rev` loops for ever on the reporter's "✓"); no background processes; never pass `--testTimeout`; never `git stash`; never push; do not edit anything under `docs/`; in a shared scratch folder remove only files you created, by exact name, never a wildcard; a command a permission check refuses is NOT tried again in another spelling or with another tool; no model name anywhere but the two commit trailers).
2. `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-FR837-third-look.md` IN FULL (findings m-1 and m-2, its probes TL1 and TL2, its mutations O3 and O5).
3. The third look's probe file, to take from (read only; do not change or remove it): `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/tl/` (the file named like `zz-fr837-tl-probe.test.ts`). Check everything you take.
4. `packages/library/src/import/bulk/run.ts` `updateInner` whole (about :2505–:2665), and the existing tests UN1, UN2, U1 in `fr837-bulk-copies.test.ts` with their helpers (FakeZotero).

## The coordinator's rulings (Ruling R912)

**1. (m-1) A person's own file that takes the early `unchanged` path is left alone.** The probe TL1 as a test: a Zotero Web `linked_file` attachment to a file in an approved folder OUTSIDE the library; the first import stores it; the attachment and its parent are then edited without touching the file; the re-import answers `unchanged: 1, updated: 0, failed: 0`; the person's file is byte-identical and has the same inode, size and mtime as before. Twice: plainly, and with a destruction of another source held in the project during the re-import. It passes today (the product is right); it MUST fail, by assertion, under the mutation O3 (in `run.ts`, the line `await this.dropStored(inputs);` before the early `unchanged` return replaced by an unguarded removal of each input, for example `for (const f of inputs) await fsp.rm(f.path, { force: true });`). Apply O3, see it fail, restore with `git -C <worktree> checkout -- packages/library/src/import/bulk/run.ts`.
   If the package's fixtures make it cheap, add the Zotero Local twin (an item whose file lies in the person's Zotero storage folder, imported again with nothing changed: the storage file is byte-identical with the same inode); look at `src/import/zotero-local.test.ts` for how such a library is faked. If it is not cheap (more than about forty lines of new set-up), leave it and say so.

**2. (m-2) The removal stays out of a mark-only change.** A test of a Zotero Web item that was marked as gone from Zotero and is seen again with an unchanged download: the item answers as it does today (the third look names the outcome `zotero-back`; read the code and the existing zotero-web tests for the exact counts), its mark is taken back, and its download is gone from `batch-<id>/zotero-web/…` after the change. It passes today; it MUST fail, by assertion, under the mutation O5 (the removal done before a mark-only change as well: the original line removed and `if (!anything && !preAnn.backfilled.length) await this.dropStored(inputs);` put before the `if`). Apply O5, see it fail, restore.

**3. Nothing else changes.** No product file, no other test file, no existing test line. No new dependency.

## Runs to report (the package's OWN time-outs; name the file's slowest test)
`NODE_OPTIONS="--use-openssl-ca" nice -n 10 pnpm --filter @ao/library exec vitest run src/import/bulk/fr837-bulk-copies.test.ts` three times at the end (steady?), each new test alone five times, `src/import/zotero-web.test.ts` once, then `nice -n 10 pnpm --filter @ao/library typecheck`. `git status --short` empty at the end.

## Commit
`test(library): a person's own file on the unchanged path, and the mark-only change (FR-837 third look)`. The message ends with exactly:

```
Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01JfZFTcXP1442Jh7BrkG3hS
```

No model name anywhere else. Do not push.

## Report
`/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-FR837-tests3-report.md`: each test, what it asserts, and the mutation run that failed it (the assertion's text); whether the Zotero Local twin was added; the runs. Final message: at most 100 words — the head commit, the counts, anything uncertain or NEEDS A RULING.
