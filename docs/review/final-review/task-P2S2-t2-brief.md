# Phase 2, stage 2, Task 2 — the page's text for new captures. FULL process.

You build Task 2 of the plan `/home/user/AlexandrineOxiana/docs/superpowers/plans/2026-12-03-saved-pages-searchable.md`. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/p2s2-t2`, branch `p2s2-t2-page-text`, cut from `p2s2-join` (0c8d831). Work only there.

This task adds a new kind of stored text to research projects, sealed in encrypted ones and kept out of the search index's file there, and it parses web pages that strangers wrote: nothing of a page may ever run, be fetched, or reach a log. A fresh reviewer will try to break what you build, with mutations. Every rule needs a test that fails without the line that keeps it.

## Read first, in this order
1. `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/p2s2-common.md` (it sends you to the working rules; all bind you).
2. The plan: its head (Goal, Architecture, Global Constraints IN FULL, Review Focus, What reuses what), **Task 2 in full**, the "Interfaces" of Tasks 3, 4 and 6 (they consume what you produce), and "Open points".
3. The code you build on, as it is now: `packages/library/src/capture/browser-capture.ts` (already seals its temporary files: FR-821) and its tests; `capture/html-strip.ts` with the page cleaner's worker and pool (the model for your worker: limits, timeout, fallback; R104, R107); `extract/names.ts` (`markupToText`); `repo/assets.ts` (`deriveAssets`, `addDerivedAsset`: the model for `addDerivedText`), `repo/mutate.ts` (`tx.writeFile`), `index/load.ts` and the index's TEMP schema for encrypted projects; `apps/library-service/scripts/build.mjs` (`KEPT`, `LAYOUT`) and `packages/library/src/resources.ts`.
4. In `/home/user/AlexandrineOxiana/docs/handoff/LEDGER.md`: grep `Ruling R26`, `Ruling R30`, `Ruling R50`, `Ruling R99`, `Ruling R104`, `Ruling R107`, `Ruling R177`, `Ruling R218`, `Ruling R833`.

## What has changed since the plan's Task 2 was written (these override it where they differ)
- **The sealing of the capture's temporary files is DONE** (FR-821, on your base). The plan's sentence "In an encrypted project the screenshot and HTML inputs are written to `.tmp/capture-*` sealed…" is built; your test "an encrypted project's page text: sealed on disk, no plain file under .tmp at any point…" still stands for the page TEXT and everything you add (a worker that is handed text by message writes no file; `addDerivedText` writes through `tx.writeFile` with `encrypt`).
- **Open point A is not answered yet by the owner.** Build the recommended, narrower answer (a): text is made only for sources of type `webpage` captured with `browser_capture`; a social post saved with the extension gets none. Put that choice in ONE exported predicate (the plan's `pageTextNeeded`, or one function it calls) so that answer (b) would be a change of that function and one test; say in your report where it is.
- **The dependencies:** `@mozilla/readability` `0.6.0` and `jsdom` `27.4.0`, pinned exactly, as the plan's Global Constraints say, with the check they ask for (`pnpm view @mozilla/readability time`: 0.6.0 must be the newest release at least two weeks old; if a newer one qualifies, STOP on that point, keep 0.6.0, and report it under NEEDS A RULING). `pnpm install` (not frozen) only for adding these two; commit the lockfile; no other package's version may move in the lockfile (check the lockfile's diff and say what it shows).
- **You do not push** (the plan's Step 5 says "push").

## What must hold (the reviewer's press points; say in your report where each is tested)
1. No script of a page runs, nothing is fetched (network, file, data), no page text or page error reaches the process's console or a log; the worker gets and gives text by message only; a hostile page (deep nesting, a huge text node, a parser bomb, a page that makes Readability loop) ends in the fallback or in "no text" within the limits, and the service keeps answering meanwhile.
2. The page text is a derived asset of the html-snapshot original (kind `page-text`, the derivation fields the Global Constraints give), written in ONE governed, audited change (`asset.derive`), crash-safe at each of the three crash points; the audit entry carries ids, kinds and counts only (R177).
3. Encrypted project: the text is sealed on disk, never plain in `.tmp` or anywhere under the library's folder, never in `library.sqlite`, `-wal` or `-shm`; after a lock the search finds nothing and nothing of it is in memory that the lock is meant to clear.
4. The capture's answer never fails because the text could not be made (lock, close, refusal, timeout): the source stays; the press of Task 4 will find it (`pageTextNeeded`).
5. A capture into a plain project is unchanged apart from the added asset; existing capture tests pass unedited.
6. The built service folder contains the worker and its dependencies and runs it from there (the plan's Step 4).

## Runs to report
The plan's Step 2 and Step 4 files, each as a single foreground run (`NODE_OPTIONS="--use-openssl-ca" nice -n 10 pnpm --filter @ao/library exec vitest run <one file> --testTimeout 120000`; the plan's command names several files: run them one at a time), `src/capture/browser-capture-sealed.test.ts` (unchanged: 16 of 16), the service build check of Step 4, then `nice -n 10 pnpm -r typecheck`. `git status --short` empty at the end.

## Commit
As the plan's Step 5 (without the push). Each message ends with exactly:

```
Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01JfZFTcXP1442Jh7BrkG3hS
```

No model name anywhere else.

## Report
`/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-P2S2-t2-report.md`, as `p2s2-common.md` says, plus: the lockfile's diff in one sentence; where the predicate of open point A is; the worker's limits as built. Final message: at most 150 words — the head commit, the counts, what is uncertain or needs a ruling.
