# Phase 2, stage 2, Task 3 — details from the page (a saved page's title, authors, date and site from what the page declares). Lighter process.

You build Task 3 of the plan `/home/user/AlexandrineOxiana/docs/superpowers/plans/2026-12-03-saved-pages-searchable.md`. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/p2s2-t3`, branch `p2s2-t3-page-details`, cut from the stage's join branch `p2s2-join` at 1471cf1. Work only there. Start with `pnpm install --frozen-lockfile` in the worktree.

## Read first
1. `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/p2s2-common.md` IN FULL and the working rules it sends you to: all bind you. ONE correction to it: your base is `p2s2-join` at **1471cf1** (not 0c8d831): it now holds Task 2 (a saved page's text: `packages/library/src/capture/page-text.ts`; `captureBrowserPage` starts a background text job after its answer through `startCaptureText`). Do not change any of that; build beside it.
2. The plan: its head, **Task 3 in full**, the Interfaces of Tasks 4, 7 and 8, and "Open points" (B: only new captures).
3. The code the task names. The plan's line numbers for `capture/browser-capture.ts` are from before Task 2: find the place by function (`captureBrowserPage`, where the draft's fields and their evidence are made for a created source).

## The coordinator's rulings on Task 3 (Ruling R862; they override the plan where they differ)
1. **Everything of Task 3 EXCEPT the new name N7.** The owner has not yet read the stage's new sentences. So `sourceName` in `packages/core/src/verify/checks.ts` is NOT changed, and `packages/core` is not touched at all: evidence with `provider: "page-declared"` is shown by today's name for `kind: "page-dom"` until the owner has answered (a later small task adds N7). Of the plan's five tests: the first three as written; the fourth becomes "the extension's caption and a different declared title: the declared one is the title, and the recheck shows a conflict" (assert the conflict and both values; do not assert a new name); the fifth is NOT written. Say in your report exactly what the later N7 task must change (file:line) and which test it adds.
2. **Only the created path.** A capture that MERGES into an existing source (the same address captured again) changes none of that source's fields and adds no page-declared evidence (the person may have edited them). Test it.
3. **A page's declared values are a stranger's text.** They go through the same cleaning and limits as an imported HTML file's values today (`extractHtml`'s own), never as markup; a declared value that is empty after cleaning is no value; the evidence's `quote` is the raw meta value cut at 500 characters (the plan), counted in UTF-16 units without cutting a surrogate pair in half; no declared value is logged. Tests: a title of 10,000 characters; a value with tags and entities; a value with control characters; forty `citation_author` tags (say what limit applies and where it comes from); a `citation_publication_date` that is not a date (no `issued`, no evidence for it).
4. **`extractHtmlString(html, fileName)` is the ONE implementation;** `extractHtml(path)` reads the file and calls it; every existing test of `extractHtml` and of the imports that use it passes unedited.
5. **In an encrypted project** the capture's change stays what it is (one governed create); the declared values are fields of the source like the others and are sealed with it. One test: after such a capture, no declared value (use a rare word in the title and the site) is in any file under the library in the clear, nor in `library.sqlite`, `-wal`, `-shm` (the neighbouring sealed tests show how).
6. The text job of Task 2 is untouched: after your change `browser-capture-text.test.ts` and `browser-capture-sealed.test.ts` pass unedited.
7. No new sentence a person reads; no new dependency; the lockfile unchanged.

## Runs to report
Each alone, in the foreground: `NODE_OPTIONS="--use-openssl-ca" nice -n 10 pnpm --filter @ao/library exec vitest run <file> --testTimeout 120000` for `src/extract/html.test.ts`, `src/capture/browser-capture-details.test.ts` (three times at the end: steady?), `src/capture/browser-capture-text.test.ts`, `src/capture/browser-capture-sealed.test.ts`, `src/capture/browser-capture-legal.test.ts` and `-fallback` if present, `src/extract/extract.test.ts`, the import test files that use `extractHtml` (find them), `src/index/index.test.ts`; `--filter @ao/library-service` for the capture route's test file; `nice -n 10 pnpm -r typecheck`. `git status --short` empty at the end.

## Commit
`feat(library): a saved page's title, author, date and site from what it declares (stage 2, T3)`, each message ending with exactly:

```
Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01JfZFTcXP1442Jh7BrkG3hS
```

No model name anywhere else. Do not push.

## Report
`/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-P2S2-t3-report.md`, as the common brief says, plus: what the later N7 task must change. Final message: at most 150 words — the head commit, the counts, what is uncertain or needs a ruling.
