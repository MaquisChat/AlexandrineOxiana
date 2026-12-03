# Task P2S2-T2 — fix round after the adversarial review (Ruling R847) — report

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/p2s2-t2`, branch `p2s2-t2-page-text`, base 1b9b25f. Not pushed.

Commits (each ends with the two trailers of this session):
- 6c07576 fix(library): addDerivedText refuses an empty text and one longer than the limit; the overwrite refusal names no path
- bbfa9b7 fix(library): a saved page's text is made after the capture answers, never on the main thread, and ends at a lock or a close (stage 2, T2 review)
- 8e3b694 test(library): no page-text job starts once the library is closed

**Head: 8e3b694.** `git status --short` is empty. The lockfile, every `package.json` and `docs/` are unchanged against 1b9b25f. No new dependency. No new sentence a person reads (see the end).

## Per ruling

### 1. The text is made AFTER the capture's answer (I2)
- `packages/library/src/capture/browser-capture.ts:243` (created) and `:195` (merged): `startCaptureText(...)` (`:263`) replaces the awaited `addCaptureText`. The answer and its type are unchanged (`{ sourceId, status, download?, htmlNote? }`).
- `startCaptureText` starts a background job. On the created path it is handed the `SourceFile` that `createSource` returned, so the job takes its place in the queue synchronously. The job does three things:
  - reads `pageTextNeeded`;
  - calls `pageTextOf(html, signal)`;
  - when the signal is not aborted, calls `repo.addDerivedText` as before (same derivation fields).
- `packages/library/src/capture/page-text.ts`:
  - `pageTextJob(repo, lockStop, run)` (`:255`): one job set per `Library` (a WeakMap, as `ocrQueueFor`). It starts nothing once `isClosed(lib)` is true, or when the lock stop is already aborted. It never rejects, and logs nothing.
  - `jobsFor` (`:231`) registers an `onClose` drain. The drain aborts the library's stop (`LibraryClosedError`) and returns at once, with `holdsTurn: () => false`. So at the close every waiting job leaves the queue and every running worker is terminated, and the close does not wait. A job already inside `addDerivedText` is the repository's own drain to finish.
  - `disposePageText(repo)` (`:282`): the same stop, and then it waits until no job runs. It is called in the service's `quiesce` before a move's copy (`apps/library-service/src/state.ts:1627`, beside `disposeOcrQueue`). A later job starts afresh.
- **The awaitable:** `pageTextIdle(repo: Repo): Promise<void>` in `packages/library/src/capture/page-text.ts:272`, exported from `@ao/library` (`index.ts:410`, with `disposePageText`). It resolves when no page-text job of that library waits or runs.
  - Every existing test that reads the page text after a capture now awaits it, including `browser-capture-sealed.test.ts` (see "Existing tests changed").
  - The smoke script cannot call it over HTTP. It looks for the file for up to 30 s instead (`smoke.mjs`), as its search step already does. See NEEDS A RULING 2.
- **A move, now:**
  - The capture POST answers at once, so it is no longer an in-flight change the move waits for. The reviewer's "refused after 60 s" cannot happen.
  - The move's `quiesce` ends every text job at once with `disposePageText` (a held worker is terminated; a waiting page is dropped). Nothing is written into the folder being copied.
  - Test (server.test.ts, "Ruling R847 (1): … holds neither the capture's answer, nor a move, nor the quit"):
    - a held worker; the capture answers 200 `created`;
    - the move finishes (`done: true`) in under 30 s;
    - at `beforeExecuteMove` (the copy's start) no text worker runs (`atCopy === 0`);
    - the worker's heartbeats stop.
  - Mutation S1 (the `disposePageText` call removed from quiesce): killed, `atCopy` is 1.
- **The quit, now:**
  - The quit waits only for requests in flight, and the capture's request has answered.
  - `state.shutdown()` then closes the library, and the close drain ends the workers at once.
  - Test (same test): with another held worker, `svc.close()` returns in under 10 s (measured about 2 s for the whole test). The heartbeats stop, and `active` is 0.
- A project locked, closed or deleted a moment later: the job's stop or `addDerivedText`'s refusal gives no text. The source stays, and `pageTextNeeded` still names it (tested for lock and close; "deleted" is not tested separately: it is the same caught refusal).

### 2. No text ever on the main thread (I1)
- **How `markupToText` reaches the worker:** it is moved, unchanged, with its tokenizer (`tokens`, `tagEnd`) and `decodeEntities` and `cleanText`, into `packages/library/src/extract/markup-text.mjs` (plain JavaScript), with `markup-text.d.mts` beside it.
  - `extract/names.ts` re-exports `cleanText, decodeEntities, markupToText`, and `extract/scan.ts` re-exports `tokens` (types stay in scan.ts). There is one implementation.
  - Why the move was needed: the worker in the source tree is a real Node thread. It cannot load `names.ts`, whose imports say `./scan.js`. esbuild bundles the `.mjs` into `workers/page-text-worker.mjs` in the built folder.
  - The existing tests pass unedited: extract 43 (+2 skipped, as at the base: missing downloaded fixtures), title-like 247, zip 11, sidecar 19.
- `page-text-worker.mjs`, mode `"article"`:
  - Readability's article;
  - else, when there is no article or a shorter one, `cut(markupToText(html, max), max)` in the same run, answered as `{ok, text|null, method}`.
- `page-text-worker.mjs`, mode `"whole"`: only the whole page's text.
- `page-text.ts` `pageTextOf(html, signal?)` (`:193`) makes at most two runs:
  - run (i) under `pageTextTuning.timeoutMs` (15 s);
  - run (ii) only after a time-out, failure, out-of-memory end or nonsense answer of run (i), under `PAGE_TEXT_WHOLE_TIMEOUT_MS = 10_000` (`:39`; `pageTextTuning.wholeTimeoutMs`).
  - When run (ii) also fails, or the queue is full (2 at once, 8 waiting), the result is `undefined`.
  - `page-text.ts` no longer imports `markupToText`.
- The main thread checks each answer:
  - `ok`;
  - the method (`readability` only from run (i));
  - the text: 1 to 1,000,000 units, or `null` with `whole-page`.
- The build probe (`apps/library-service/scripts/build.mjs`) runs the built worker twice: in article mode (Readability) and in whole mode (whole-page, with entity decoding).
- Measured (browser-capture-text "the service keeps answering…", a 5 MB page of U+00A0 through a real capture): the job took 6.7 s. **The longest event-loop block was 19 ms**: the most of a 5 ms interval timer's gaps and `monitorEventLoopDelay`'s max. The test asserts < 250 ms.

### 3. At a lock the project's text work ends at once (N1)
- For an encrypted project, `startCaptureText` takes `repo.lockStopOf(projectId)`. A project that is not encrypted gets none and is untouched.
- The job's signal is `AbortSignal.any([library stop, lockStop])`. At the abort, inside `lockProject`:
  - a waiting job leaves the queue (`slot`, `:114`);
  - a running worker is terminated (`inWorker`, `:148`);
  - the job's slot is freed at once (`pageTextOf`).
- Waiting jobs are served on a microtask (`releaser`/`serve`, `:89`/`:101`). So every job of the locked project has left the queue before a freed slot is handed on, and another project's job then takes it.
- Nothing is stored afterwards:
  - the first guard is `signal.aborted` before `addDerivedText`;
  - the second guard is `addDerivedText`'s own refusal.
- Test (browser-capture-text, "after lockProject has returned …"): project a (encrypted) has 2 running jobs and 1 waiting; project b (plain) has 1 waiting.
  - Right after `lockProject`: `active 0, queued 1` (only b's page).
  - Then b gets a worker: `active 1, queued 0`.
  - a's heartbeats stop, a's waiting page never reached a worker, and a's jobs got no second run. b's job goes on and its text is stored.
  - `addDerivedText` was called for b only. After unlock, a's three sources have no page-text and `pageTextNeeded` names each html-snapshot.
- Also tested: a plain project's job is untouched by another project's lock.

### 4. A time-out really ends the worker (I3)
- Seam workers beat every 10 ms on a `BroadcastChannel`, with the page's tag and the run's mode. Helpers: `page-text.test.ts` `heartbeats()`/`beatingWorker()`, and the new test-only module `capture/page-text-testing.ts` `holdPageTextWorkers()` (held until a flag file is written; not exported from the package).
- Tests:
  - "after the time-outs of both runs the worker's heartbeats stop";
  - "a running worker is ended at its job's stop …" (the stop = the lock and close shape);
  - the lock, close and move/quit tests above.
- Review mutation M4 (`worker.terminate()` removed): killed (B1, 2 tests fail).
- The heartbeat checks wait 200 ms of grace, then count beats over a 400 ms window, allowing at most 1 (a live worker gives about 40). That is a timed window, not a retry: absence cannot be shown otherwise.

### 5. `addDerivedText` refuses empty and too long (M1)
- `repo/assets.ts:40` `DERIVED_TEXT_MAX_CHARS = 1_000_000`. `PAGE_TEXT_MAX_CHARS` is defined from it (`page-text.ts`), and a test pins both at 1,000,000.
- `:94-95` raise `DerivedTextRefusedError` (`repo/errors.ts:193`, code `"EMPTY" | "TOO_LONG"`, exported from `repo/index.ts`) before the change begins: nothing is written and there is no audit entry. A long text is not cut.
- Tests (derived-text.test.ts): empty; 1,000,001 units; 999,999 + an emoji (1,000,001 units); exactly the limit stored whole. They failed first (`DERIVED_TEXT_MAX_CHARS` and the error did not exist).

### 6. Edges (M2, M3)
- page-text.test "the 500-character threshold at its edge": an article of exactly 500 → Readability, length 500; 499 → the whole page. Review mutation M11b: killed (B16).
- Review M11 (`>=` in `pageTextOf`): that line no longer exists. The threshold is decided only in the worker's dom module.
- "an article with an emoji across the 1,000,000 edge, through the real worker": Readability path, length 999,999, no lone surrogate, no U+FFFD. Review M12b: killed (B17).
- Review M12a (the main-thread `cut`): the main-thread `cut` is gone. An answer longer than the limit is refused as nonsense (B9 killed).

### 7. The overwrite refusal (M4)
- `repo/assets.ts:179`: `"refusing to overwrite an existing derived file"`, with no path.
- Test (derived-text): the change's `namesIn` is made blind (an `io.js` mock), so the same name is chosen again in the same minute. The refusal does not contain the path, the folder name, `derived/` or the file name. The first file is untouched, there is no second asset and no new allowed audit entry.
- Review M7 (the check removed): killed (A4). The path put back in the message: killed (A5).

### 8. Not built
M5 and M6 as they were. No catch-up for pages without text (open point B).

### 9.
- No new sentence a person reads, no new dependency, the lockfile unchanged.
- `browser-capture-sealed.test.ts` keeps its two extended audit lists. Each test now awaits `pageTextIdle` before it reads the audit.

## Tests written first, and seen failing
- derived-text.test.ts: the 6 new tests failed on 6c07576's parent (missing export, the path in the message).
- page-text.test.ts (rewritten parts and new tests): 38 of 39 failed on 1b9b25f's code. That includes the main-thread `markupToText` count on every test that reached the fallback, the missing `PAGE_TEXT_WHOLE_TIMEOUT_MS`, the heartbeats and the edge tests. The count was then made per test.
- browser-capture-text.test.ts: on the old capture flow the 5 new held/close/lock tests failed (time-outs: the answer was held).
  - The 5 MB test passed there at first, because the text was already made before the answer. An assertion that the job is still in work right after the answer was added; mutation B14 (the text made before the answer) kills the held-answer test.
- server.test.ts R847 test: it needs a held worker. On the old flow the answer was held for the budget. Mutation S1 kills it.

## Mutations of this round (each alone, restored with `git checkout -- <file>`)

| # | Mutation | Result |
|---|---|---|
| A1 | no EMPTY refusal | killed |
| A2 | TOO_LONG at `>=` the limit | killed |
| A3 | no TOO_LONG refusal | killed |
| A4 | (review M7) overwrite check removed | killed |
| A5 | the path back in the overwrite message | killed |
| B1 | (review M4) `worker.terminate()` removed from `finish` | killed (2 tests) |
| B2 | no second run | killed (10) |
| B3 | second run under the first budget | killed |
| B4 | a running worker ignores its job's stop | killed |
| B5 | a stopped waiting job stays in the queue | killed |
| B6 | slot not freed at the stop | killed (lock test) |
| B7 | waiting limit `>=` → `>` | killed |
| B8 | an article accepted from the second run | killed |
| B9 | an answer longer than the limit accepted | killed |
| B10 | main-thread `markupToText` after the second run fails | killed (count) |
| B11 | jobs start in a closed library | killed |
| B12 | the close does not stop the jobs | killed |
| B13 | the job does not carry the lock stop | killed |
| B14 | the text made before the answer (job awaited) | killed |
| B15 | no `signal.aborted` check before the store | **survived, equivalent** (see below) |
| B16 | (review M11b) dom threshold `>=` → `>` | killed |
| B17 | (review M12b) dom cut splits a pair | killed |
| B18 | worker makes the article in the second run too | killed |
| B19 | worker gives no whole page in the first run | killed |
| S1 | `disposePageText` removed from the move's quiesce | killed |

B15 is equivalent:
- `pageTextOf` never returns a text once its signal is aborted.
- A lock cannot land between its resolution and the check, because they are separated only by microtasks.
- `addDerivedText`'s refusal stays as the second guard.

## Interface changes
- New exports from `page-text.ts`:
  - `PAGE_TEXT_WHOLE_TIMEOUT_MS`;
  - `pageTextTuning.wholeTimeoutMs`;
  - `pageTextJob`;
  - `pageTextIdle`, `disposePageText` (both also from `@ao/library`).
- `pageTextOf(strippedHtml, signal?)` gains an optional stop. Its result is `undefined` (no longer the main-thread whole page) after two failed runs or with a full queue.
- The worker message gains `mode`, and its answer gains `method`.
- `repo/assets.ts`: `DERIVED_TEXT_MAX_CHARS`. `repo/errors.ts`: `DerivedTextRefusedError` (exported via `repo/index.ts`, so from `@ao/library`).
- `extract/markup-text.mjs` (+ `.d.mts`) holds `tokens`, `decodeEntities`, `markupToText`, `cleanText`. `names.ts` and `scan.ts` re-export them, so their exports are unchanged.
- The service: `state.quiesce` calls `disposePageText`.
- The capture route's answer and `captureBrowserPage`'s result type are unchanged.

## Existing tests changed (named)
- `page-text.test.ts`:
  - "a page with no article…" and "shorter than 500…" now expect the worker's whole page and one run;
  - "the worker's scripts import nothing…" now lists `../extract/markup-text.mjs` in the worker and asserts that markup-text.mjs imports nothing;
  - the old "a page that takes longer than 15 s or exhausts the heap falls back to markupToText…" is replaced by the "second run" describe (time-out, out of memory, failures and nonsense answers → the second run's whole page; both runs failing → none; a missing script → none);
  - "at most 2 workers … 8 waiting": the 2 beyond now get no text;
  - "text longer than 1,000,000…": the whole-page half uses the real worker's second run (`timeoutMs = 1`) in place of a never-answering seam;
  - the hostile-pages bound is now 15 s + 10 s + 10 s;
  - seam answers carry `method`.
- `browser-capture-text.test.ts`: each test awaits `pageTextIdle`. "a worker out of time" is renamed "(the second run's)".
- `browser-capture-sealed.test.ts`: 2 lines added (one import, two `await pageTextIdle(kit.repo)`), and nothing else.
- `server.test.ts`: one test added, nothing changed.

## Found outside the rulings (not built)
- The quiesce disposal (S1) is a service change that the rulings imply rather than name. Without it, a text job could write into the old library during a move's copy. I built it because it is the OCR queue's own model ("as the OCR queue does"). If that is too far, the alternative is to let the move's final close end the jobs, but then a job could store during the copy.

## NEEDS A RULING
1. **The heartbeat tests use a timed window** (a 200 ms grace, then 400 ms counted, at most 1 beat), against the house rule "no sleep, no retry". Absence of beats cannot be awaited as a state.
   - Options: (a) accept as built; (b) a package-internal count of threads that have emitted `exit`, awaited by the tests (a new seam).
   - Recommendation: (a). The mutation M4 gives about 40 beats in the window, so the margin is wide.
2. **The smoke script cannot call `pageTextIdle`.** It is a separate process over HTTP. It now looks for the text's file for at most 30 s (150 × 200 ms), as its search step already does.
   - Options: (a) as built; (b) a test-only route.
   - Recommendation: (a).

## Runs (foreground, `nice -n 10`, one at a time, `NODE_OPTIONS=--use-openssl-ca`, `--testTimeout 120000`)
- `src/capture/page-text.test.ts`: 39/39, three times (steady).
- `src/capture/browser-capture-text.test.ts`: 15/15, three times (steady).
- `src/repo/derived-text.test.ts`: 13/13, three times (steady).
- `src/capture/browser-capture-sealed.test.ts`: 16/16.
- `-legal`: 6/6.
- `-fallback`: 1/1.
- `src/index/index.test.ts`: 61/61.
- `src/capture/html-strip.test.ts`: 147/147.
- `src/resources.test.ts`: 9/9.
- The tests of `extract/names.ts`:
  - `src/extract/extract.test.ts` 43 passed, 2 skipped (fixtures, as at base);
  - `title-like` 247/247;
  - `zip` 11/11;
  - `src/import/sidecar.test.ts` 19/19.
- The close path:
  - `src/import/queues-closed.test.ts` 2/2;
  - `src/service-support.test.ts` 31/31.
  - There is no `src/import/ocr.test.ts` in the tree.
- `@ao/library-service`:
  - `capture-routes.test.ts` 11/11;
  - `capture-queues.test.ts` 33/33;
  - `find-browser-routes.test.ts` 44/44;
  - `server.test.ts` 170 passed, 1 skipped;
  - `log-fields.test.ts` 13/13.
- Service build: `node apps/library-service/scripts/build.mjs --out <scratch>/svc-fix` reported "106.4 MB; 127 npm packages". Both worker probes passed. The folder was removed by its exact name.
- `node apps/library-service/scripts/smoke.mjs`: "saved page's text made (Readability in its worker, from the folder)" … "smoke: passed".
- `nice -n 10 pnpm -r typecheck`: 9 of 9 Done, no error.
- `git status --short`: empty.

## New sentences a person can read
None. The new error messages are developer-only and never reach a client:
- `the derived text was not stored (EMPTY|TOO_LONG)`;
- `refusing to overwrite an existing derived file`;
- the build's `(article)` / `(whole)` failure suffixes.
