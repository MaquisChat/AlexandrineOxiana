# Task P2S2-T2 — three test gaps from the second look (Ruling R859) — report

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/p2s2-t2`, branch `p2s2-t2-page-text`, base 8e3b694. **Head: 5a16a6c** `test(library): the text queue's limit, a capture after a disposal, and a stop before the worker starts (stage 2, T2 second look)`. It ends with the two trailers of this session. Not pushed.

Only test files changed: `packages/library/src/capture/browser-capture-text.test.ts` and `packages/library/src/capture/page-text.test.ts`. No product code, no change to `page-text-testing.ts`, no new dependency, nothing under `docs/`. `git status --short` is empty.

## Per ruling

### 1. (F2) The text queue's limit
- Test: `browser-capture-text.test.ts:303`, "twenty captures, ten at once (within the page cleaner's own 2 + 8, so every page keeps its HTML): every answer at once; the TEXT queue holds 2 workers at most and 8 waiting; …".
- The cleaner has no tuning seam for its limits (`htmlStripTuning` holds only `timeoutMs`; `HTML_STRIP_MAX_WORKERS`/`_WAITING` are constants), so I did not widen it. The test now sends two waves of ten captures at once instead. Ten fit in the cleaner (2 running + 8 waiting), so every page keeps its HTML. The first wave fills the text queue (2 held + 8 waiting). The second wave finds it full, so only the TEXT queue can drop a page.
- New assertions:
  - no `htmlNote`;
  - every source has `html-snapshot` and `screenshot`;
  - the counts are exactly `[1 ×10, 0 ×10]` (first wave gets text, second wave none).
- The old assertions stay: all 20 `created`; `[active, queued]` is `[2, 8]` while held; no text before the release; 10 started; 10 with text and 10 without; `[0, 0]` at the end; no main-thread `markupToText` (afterEach).
- **X4** (`if (waiting.length >= PAGE_TEXT_MAX_WAITING) return Promise.reject(new Busy());` removed): **killed, 1 test failed** in this file ("expected [ 2, 18 ] to deeply equal [ 2, 8 ]").

### 2. (F3) A capture after `disposePageText` gets its text
- Test: `browser-capture-text.test.ts:327`, "after disposePageText (a move's quiesce) a later capture into the same open library gets its text". The steps:
  1. A capture with the real worker; `pageTextIdle`; one page-text.
  2. `disposePageText(kit.repo)`.
  3. A second capture into the same open library (`created`); `pageTextIdle`; exactly one page-text, whose file holds the page's rare word.
- **X1** (`jobsOf.delete(lib)` removed in `disposePageText`): **killed, 1 test failed** ("expected [] to have a length of 1 but got +0").

### 3. (F4) A stop between the job's turn and its worker's start
- Test: `page-text.test.ts:436`, "a stop that lands after the job's turn is granted but before its worker starts: no worker starts, the job ends at once". It needed no new seam:
  - `pageTextOf(html, signal)` runs synchronously up to `await slot(signal)`. With a free slot and nobody waiting, `slot` grants the turn at once (active 1, started unchanged; the test asserts this). The worker's start waits for the microtask.
  - The test calls `stop.abort()` synchronously right after the call, which is exactly that gap.
  - It runs with the beating seam worker and the default 15 s budget (asserted).
- What it checks:
  - the job resolves `undefined` in under 5 s;
  - `started` is unchanged;
  - no beat at all in the quiet window, and none of `gapqg:article`;
  - `[active, queued]` is `[0, 0]`.
- **X3** (the guard `if (signal.aborted) return reject(new Stopped());` at the top of `inWorker` removed): **killed, 1 test failed** ("expected 15002 to be less than 5000": the worker started and ran to its 15 s budget).

### 4. The second look's other survivors
- X1: killed now (ruling 2's test).
- X3: killed now (ruling 3's test).
- X2 (`exit` handler removed): not killed. No difference in practice: the real worker fails only through `error` or a message, and a silent exit would hold its slot only until the budget.
- X5 (`""` in place of `null` for an empty whole page): not killed. The output is the same (no text); it costs only a needless second run.
- X9 (the merged path does not start the text): not killed. No difference: a merged source is the downloader's, so `pageTextApplies` is false and that call never makes text.
- X12 (no early `lockStop.aborted` return in `pageTextJob`): not killed. No difference: `slot` refuses an already-aborted signal, so no worker starts and nothing is stored.

### 5. Changed lines of existing tests
Only the "twenty captures at once" test (`browser-capture-text.test.ts:303-325`) changed. Nothing was removed from it.

| Was | Now |
|---|---|
| its name ("twenty captures at once: every answer at once; 2 workers at most, 8 waiting; the others get no text and no main-thread work") | the name above (two waves of ten; the TEXT queue's limit) |
| `const rs = await Promise.all(Array.from({ length: 20 }, …captureBrowserPage…))` | a `cap(i)` helper, and `rs` = two `Promise.all` waves of 10 (pages 0–9, then 10–19), with the same URLs and tags |
| comment "… 8 waiting, the 10 others dropped." | "… 8 waiting, the 10 others dropped by the text queue." |

- Added: no `htmlNote`; every source has html-snapshot and screenshot; `counts` equals `[1×10, 0×10]`; two comments.
- Every other assertion of the test is unchanged.
- The import line gained `disposePageText`.
- page-text.test.ts: one test added, nothing changed.

## Runs (foreground, `nice -n 10`, one at a time, `NODE_OPTIONS=--use-openssl-ca`, `--testTimeout 120000`)
- `src/capture/page-text.test.ts`: 40/40, three times (steady; 58 s).
- `src/capture/browser-capture-text.test.ts`: 16/16, three times (steady; about 30 s).
- With each mutation applied alone and then restored with `git checkout -- packages/library/src/capture/page-text.ts`:
  - X3: 1 failed, 39 passed;
  - X4: 1 failed, 15 passed;
  - X1: 1 failed, 15 passed.
- `nice -n 10 pnpm --filter @ao/library typecheck`: clean.
- `git status --short`: empty.

## NEEDS A RULING
None.
