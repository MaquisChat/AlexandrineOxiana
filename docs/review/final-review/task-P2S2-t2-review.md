# Task P2S2-T2 — adversarial review (a saved web page's text, made searchable)

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/p2s2-t2`, branch `p2s2-t2-page-text`, range `0c8d831..1b9b25f` (4 commits, 20 files). The reviewer changed no product code and committed nothing. Three probe files were run and then removed by name. Each mutation was applied alone and restored with `git checkout -- <file>`. The scratch build was removed by name. `git status --short` is empty.

## Verdict: READY WITH FIXES

0 Critical, 3 Important, 6 Minor. Two points need a ruling (I2, and the lock point N1).

What holds: nothing of a page runs, is fetched or reaches a log in any probe. The derived asset is crash-safe and sealed. The built folder's worker gives the same text as the source tree's.

What is wrong is how long the work takes, and where it runs: on the main thread, and before the capture's answer.

## Findings

### Important

**I1. The fallback blocks the service's event loop for up to about 4 s per capture, and it runs on an ordinary path, not only after a time-out.**

`packages/library/src/capture/page-text.ts:133` runs `markupToText(strippedHtml, …)` synchronously on the main thread.

The page cleaner makes the HTML much longer:
- `&` becomes `&amp;`, 5 times as long.
- U+00A0 becomes `&nbsp;`, 6 times as long.

So a page within the 5 MB limit becomes 26 to 31 million characters of stripped HTML. `markupToText` then decodes every entity in one string before it cuts.

Probe A, measured with the real cleaner (5 MB input each):

| Page | Stripped length | Main-thread time |
|---|---|---|
| ordinary paragraphs | 5.2 M | 0.22 s |
| `" \n"` in a `<pre>` | 5.2 M | 1.2 s |
| `"< "` repeated | 13.1 M | 1.85 s |
| `&` repeated | 26.2 M | 3.9 s |
| U+00A0 repeated | 31.5 M | 4.0 s |

- **An ordinary path reaches it.** The U+00A0 page has no article, so Readability answers null and the page goes to the main thread. No time-out and no full queue is needed.
- **The worst single capture (probe B):** a div nested 1,990 deep, plus 5.2 MB of `& `. `pageTextOf` took 18.7 s. The worker ran out of time, then the fallback blocked the event loop for 3.7 s in one piece.
- **A full queue makes it worse.** When more than 8 captures wait (the builder's departure), every capture beyond the tenth runs the fallback at once, one after another.
- **What a researcher meets:** while it runs, the app stops answering for seconds at a time. That includes search, the reader, other captures and the extension's ping.

Fix:
- Make the whole-page text inside the worker too, under its budget.
- When the worker times out or the queue is full, store no text. `pageTextNeeded` already leaves the page for the press.
- Or run the fallback in a second short-lived worker.
- A cap on the input before `markupToText` is not enough on its own, because decoding is the cost.

**I2. The time added to a capture's answer is not bounded by 15 s, and nothing on the request bounds it (NEEDS A RULING; the builder's point 2).**

Every wait on the request:
- **The extension:** `api.captureBrowser` (`apps/browser-extension/src/api.ts:230`, called at `background.ts:151`) has no time-out and no abort signal. The person sees the badge "…" on the tab until the answer comes.
- **The service:** no request time-out is set (Fastify defaults).
- **The cleaner comes first:** 10 s budget, 2 workers, 8 waiting.
- **The page text adds its own:** 15 s budget, 2 workers, 8 waiting.

How long that makes it:
- **Measured (probe B, budget scaled to 500 ms, 14 captures at once):** answers came at 3, 3, 3 and 3 ms (the queue was full, so the main thread took them), then 504, 506, … 2,518 ms. The tenth capture waits 4 rounds plus its own.
- **At the real 15 s budget:** that is 75 s for the text alone.
- **Under load, one capture's answer:** up to 50 s in the cleaner's queue, plus 75 s of text, plus up to about 4 s of fallback (I1). About 2 minutes.
- **One hostile page alone:** about 15 s of text after up to 10 s of cleaning. Probe B measured 19 s for the text.

What else the wait holds up:
- **A library move** waits up to 60 s for changes in progress, and this POST counts as one (`apps/library-service/src/routes/libraries.ts:337`). After that it refuses with "Some changes are still being made. Try the move again in a moment."
- **The app's quit** waits up to `IN_FLIGHT_WAIT_MS` (60 s) for requests in progress (`server.ts:457`). A capture's text holds the quit by up to its budget, and up to the 60 s cap when captures queue.
- **A lock and a library close are not held up.** Probe C: the close took 1 ms and the lock was immediate.
- **A worker does not keep the process alive** past `process.exit`.

Likely, but not proved: the extension's background is a Manifest V3 service worker. Chrome's documentation lists a fetch whose response takes more than 30 s as a reason to end the service worker. If so, a capture that waits that long shows the person no answer, or an error, although the source is saved.

Options:
- **(a)** Make the text after the answer. The route answers once the source exists, and the text follows in the background. Under a lock or a close it simply fails, and the press repairs it.
- **(b)** Keep it before the answer, with a total cap (for example 5 s from the start of the text, queue wait included) and no main-thread fallback.
- **(c)** Accept as built.

Recommendation: (a), with I1's fix. The tests that wait for the text can wait on a returned promise or the event.

**I3. No test checks that a time-out ends the worker: mutation M4 survives.**

Removing `void worker.terminate()` from `finish` (`page-text.ts:99`) leaves all 21 tests green.

The code is right today: probe B shows a seam worker's own timer stops after the time-out. Without that line:
- a page that makes Readability loop leaves a thread spinning at full CPU for as long as the service runs;
- each further such capture adds two more threads;
- each thread keeps its 256 MB heap.

Fix: a test with a seam worker that writes a tick to a file (or posts a heartbeat over a `MessageChannel`), checking that the ticks stop after the budget. Probe B's test is a ready model.

### Minor

- **M1. `addDerivedText` accepts an empty text and any length** (`repo/assets.ts:89`).
  - Probe C stored a 0-byte `page-text` asset and a 1,000,001-character one.
  - The capture never passes either, because the limits are in `pageTextOf`.
  - The press (Task 4) will call `addDerivedText` too. Refuse `""` there, and cut or refuse anything longer than `PAGE_TEXT_MAX_CHARS`.
- **M2. The 500-character threshold is not tested at its edge.**
  - Mutations M11 (`>=` to `>` in `page-text.ts:131`) and M11b (the same in `page-text-dom.mjs:79`) both survive.
  - The test uses a 420-character article. Add one at exactly 500 and one at 499.
- **M3. Nothing tests that the Readability path's cut keeps surrogate pairs whole.**
  - Mutation M12b (the `cut` in `page-text-dom.mjs` without the pair check) survives.
  - The `cut` in `page-text.ts` does not repair it, because the text is already within the limit.
  - The result would be a stored U+FFFD at the end of an article of exactly 1,000,000 characters.
  - Add an article with an emoji at the edge, through the real worker.
- **M4. The "refusing to overwrite" check in the text branch is untested** (mutation M7 survives).
  - It is a defence only. `namesIn` plus `withCollisionSuffix` already avoid every existing name: in probe C a second text in the same minute got " (2)", and the first was untouched. Without the check, `tx.writeFile` would record a replace.
  - Its message carries the derived path, which includes the pseudonymized folder name. The message is swallowed today. If the press logs it, it should not carry the path.
- **M5. `url: "about:blank"` and the absence of `pretendToBeVisual` are held only by a test that pins the source line.**
  - M1 and M2 are killed by "one `new JSDOM` with exactly those options".
  - That is acceptable, but it is a text pin, not a test of behaviour.
- **M6. The source's file list shows the kind as written: "page-text · 12 KB · encrypted"** (`packages/ui/src/screens/SourceDetail.tsx:726`).
  - This is exactly how `ocr-text` and `transcript` show today, so it is not a new sentence.
  - The owner should still know that a person will see the word.

### Needs a ruling

**N1. At a lock (R50), the page stays in work longer than in the page cleaner.**

Probe C, with a 4 s budget, a lock landing 1.5 s into the text:
- The capture answered "created" 2.8 s after the lock. The worker ran on to its budget, and the fallback ran after it.
- No page-text was stored and nothing was written.
- `pageTextNeeded` still names the page.
- No plain file appeared.

Compared with the cleaner:
- **The cleaner** holds the page for up to 10 s, plus its queue (4 × 10 s), and it checks for a lock before writing.
- **The page text** holds the stripped page, and then its text, for up to 15 s, plus 4 × 15 s of queue, plus the main-thread fallback. This happens after the source exists, so it also happens after a lock.

Options:
- **(a)** Check `isUnlocked` before taking a worker slot, after taking it, and before the fallback; and end the worker when the project locks (an abort the pool listens to).
- **(b)** Accept as built.

Recommendation: (a). It is small, and the result is thrown away anyway.

## Measured numbers (points 2 and 3)

- **Main-thread fallback** (`markupToText` on the stripped HTML), 5 MB input: 0.22 s for ordinary text; 1.2, 1.85, 3.9 and 4.0 s for the hostile shapes in I1.
- **Worst single capture:** 18.7 s for `pageTextOf`, with the event loop blocked 3.7 s in one piece.
- **Through the real worker:** 1.1 to 8.8 s for 5 MB pages. The full 15 s budget for a page nested 1,999 deep and for 20,000 misnested tags (the builder's tests, repeated 3 times).
- **Pool timing:** 2 at once, 8 waiting. The k-th capture of a burst answers after ceil(k/2) budgets. From the 11th on, captures go to the main thread at once.
- **For 20 captures at 15 s each:**
  - the first ten answer at 15, 15, 30, 30, 45, 45, 60, 60, 75 and 75 s;
  - the other ten each block the event loop with a fallback, one after another, for 0.2 to 4 s each.
  - This was measured with a scaled budget (500 ms), not with 20 real 15 s captures, because the machine is shared.
- **Pool counters:**
  - After 40 failures (no worker script), active is 0 and queued is 0, and the next page uses a worker.
  - After time-outs with a full queue, active is 0.
  - After a time-out, the worker's own timer stops.

## Mutation table (each alone, beyond the builder's)

| # | Mutation | Result |
|---|---|---|
| M1 | JSDOM `url` set to a page address | killed (source-line pin only) |
| M2 | `pretendToBeVisual: true` | killed (source-line pin only) |
| M3 | capture passes the UNSTRIPPED HTML | killed |
| M4 | a time-out does not terminate the worker | **survived** (I3) |
| M5 | worker slot not released when the worker fails | killed |
| M6 | hash of the text as latin1 instead of UTF-8 | killed |
| M7 | existing-path refusal removed | **survived** (Minor M4) |
| M8 | `page-text` dropped from `index/load.ts` | killed |
| M9 | the capture's `catch` narrowed to ProjectLockedError | killed |
| M10 | `pageTextApplies` widened to every `browser_capture` | killed |
| M11 | `>=` 500 changed to `>` in `pageTextOf` | **survived** (Minor M2) |
| M11b | `>=` minChars changed to `>` in the dom module | **survived** (Minor M2) |
| M12a | the cut in `page-text.ts` splits a pair | killed |
| M12b | the cut in the dom module splits a pair | **survived** (Minor M3) |
| M13 | derivation parent set to the screenshot | killed |
| M14 | `triggeredBy` changed to "press" | killed |
| M15 | queue limit `>=` changed to `>` | killed |
| M16 | `pageTextNeeded` bypassed (first html-snapshot taken) | killed |
| M17 | the worker's failure reply carries the error | survived, equivalent (the pool reads only `ok`; with `catch {}` it also throws and ends in the fallback) |
| M18 | `NOSCRIPT` dropped from `blockText`'s skip list | survived, equivalent in practice (Readability removes noscript) |
| M19 | `encrypt: false` in the text branch | killed |
| M20 | `markupToText` without its `maxChars` | survived, equivalent in output (performance only) |

21 mutations: 14 killed, 4 survived that matter (M4, M7, M11 and M11b, M12b), 3 survived as equivalent.

## What was proved, per press point

1. **Nothing runs, nothing is fetched, nothing reaches a log.**
   - Probe B's hostile page held: `<script>` in head and body; onload, onerror, onfocus, ontoggle and onstart handlers; iframe `src` and `srcdoc`; link stylesheet, preload, icon and import; `@import`; `url()` in a `<style>` and in a `style=` attribute; `background=`; meta refresh; `<object>`; `<embed>`; svg script, image and use; `javascript:` and `file:` links; `<base href>`; a form and `formaction`; `<frameset>`; an XML prolog with entities; a dynamic `import()`; img `srcset`, picture, video, track and audio.
   - Each ran raw and stripped, through the real worker and in the main-thread `articleText`, with jsdom's `ResourceLoader.fetch` spied.
   - Results: 0 requests to the local server, 0 loader calls, empty process output, the marker file not written, the entities not expanded.
   - A worker that throws an error quoting the page: nothing printed.
2. **The main thread and the pool:** see I1 and I2. The counters are right after every way of ending that was tried.
3. **Waits on the request:** see I2. A lock and a close are not held up; a move and the quit are.
4. **At a lock:** see N1. Nothing is stored or written, the answer is unchanged, and `pageTextNeeded` still names the page.
5. **The derived asset:**
   - It is made in one `asset.derive` change.
   - Own crash injections at all three points, in a plain and an encrypted project: after reopening and rerunning there is exactly one asset and one file, and the audit verifies.
   - The hash is of `Buffer.from(text, "utf8")`.
   - A byte-order mark, NUL and lone surrogates (stored as U+FFFD bytes) are all stored, found by search, and the audit verifies.
   - The name does not collide with an existing asset's file.
   - The whole audit entry is ids, kinds and counts only (R177).
   - `encrypted=undefined` in the pinned line is the same for `ocr-text` and `transcript`. They go through the same `deriveAssets`, whose details are `op`, `txn` and `changes`. Not a gap.
   - Empty texts: see M1.
6. **Encrypted project:**
   - At the moment of each crash, no file under the library holds the text in the clear (checked in UTF-8 and UTF-16).
   - After the capture, nothing new in `os.tmpdir()` holds the word.
   - `library.sqlite`, `-wal` and `-shm` hold it neither in UTF-8 nor in UTF-16.
   - After a lock, search finds 0 and `temp.t_source_text` is empty. After an unlock it is found again.
   - jsdom writes nothing to disk: no file in tmpdir, and the worker gets the page by message only.
7. **Other places that know asset kinds:**
   - `Asset.kind` is `z.string().min(1)` both at 0c8d831 and now. So the previous build opens, lists and verifies a library with a `page-text` asset. It does not search it (its index reads only `ocr-text` and `transcript`), which is harmless.
   - Verify, destroy, export, bulk-merge and backup handle assets without regard to kind. Only proxies, transcripts and OCR are treated specially.
   - Destroying a page's HTML (`retention.ts:362`) takes its page-text only with `includeDerived`, exactly as for `ocr-text`.
   - Checked by reading only, not by probe: export and import, backup and restore, and a participant's withdrawal.
   - The UI shows the raw kind (M6).
8. **The built folder:**
   - The worker's answers are identical to the source tree's on a rich page, an image-only page and a link list.
   - The placeholders throw MODULE_NOT_FOUND, which jsdom takes as "no canvas". So a page with a canvas or an image does not fall back in the built app only.
   - The nested `whatwg-mimetype` is 4.0.0, as jsdom's `^4.0.0` asks.
   - All 127 packages, plus the nested one, are in THIRD-PARTY-NOTICES. Their licences are MIT, MIT-0, ISC, BSD-2/3, Apache-2.0, CC0-1.0 and BlueOak-1.0.0, plus the existing CPAL/AGPL for citeproc. All are compatible with AGPL-3.0-or-later.
   - Growth: the jsdom and Readability packages with their dependencies are 45 packages and at most 12.1 MB, in a folder of 106.4 MB.
   - `licence.test` 4/4, `licence-texts` 21/21.
9. **The capture is otherwise unchanged:**
   - The answer never failed in the probes. The builder's tests cover a throwing worker, a refusal and a lock; probe C covers a close. A full disk was not simulated.
   - The only existing test edited is `browser-capture-sealed.test.ts`: 4 lines added (two comments and two audit lines), as R845 (2) accepted.
10. **The predicate:**
    - `pageTextApplies` is the only place that decides. `addCaptureText` calls it through `pageTextNeeded` on both the created and the merged path. The index and the test helpers do not decide it.
    - A page joined to a downloaded post gets none, and nothing half-made is left (the builder's test).
11. **The lockfile:** 12 lines added, 0 removed, no version moved. `pnpm install --frozen-lockfile` passes.
12. **The tests themselves:** see the mutation table.

## Runs (foreground, `nice -n 10`, one at a time)

- `page-text.test.ts`: 21/21, three times, steady (about 48 s each, with two 15 s waits).
- `derived-text.test.ts`: 7/7.
- `browser-capture-text.test.ts`: 9/9, three times.
- `index.test.ts`: 61/61.
- `browser-capture-sealed.test.ts`: 16/16.
- `browser-capture-legal.test.ts`: 6/6.
- `browser-capture-fallback.test.ts`: 1/1.
- `html-strip.test.ts`: 147/147.
- `resources.test.ts`: 9/9.
- The service's `capture-routes.test.ts`: 11/11.
- `pnpm -r typecheck`: clean.

## Not checked

- The 30 s Chrome service-worker rule, against a real browser.
- Twenty real captures of 15 s each at once (measured with a scaled budget instead).
- A full disk.
- The Mac build.
- By probe: export and import, backup and restore, and a withdrawal with a `page-text` asset (checked by reading only).
- The service's `server.test.ts` and `capture-queues.test.ts`.
- The folder's size at 0c8d831 (the new packages' weight was measured instead).
