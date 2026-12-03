# Task P2S2-T2 — the page's text for new captures — report

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/p2s2-t2`, branch `p2s2-t2-page-text`, base `p2s2-join` 0c8d831. Not pushed.

Commits (each with the two trailers of this session):
- 5ce0228 feat(library): a saved page's text made in a worker that runs nothing of the page
- 23eb0a7 feat(library): addDerivedText … the index reads page-text
- 9941e0e feat(library): a saved page's text, searchable, made without running the page (stage 2, T2)
- 1b9b25f build(library-service): the built folder holds the saved page's text worker, jsdom and Readability, and runs it from there

**Head: 1b9b25f.** `git status --short` empty.

## Dependency check and the lockfile
- `pnpm view @mozilla/readability time`: … 0.5.0 (2023-12-15), **0.6.0 (2025-03-03)** — the newest release, older than two weeks. Kept 0.6.0 (Apache-2.0). jsdom 27.4.0 (MIT) as the plan says.
- Added with `pnpm --filter @ao/library add --save-exact` (not frozen), both pinned exactly in `packages/library/package.json`.
- **Lockfile diff in one sentence:** 12 lines added, none removed — the two importer entries under `packages/library` (`@mozilla/readability 0.6.0`, `jsdom 27.4.0(@noble/hashes@2.4.0)`, the same jsdom snapshot the UI's tests already use) and the new `@mozilla/readability@0.6.0` package and snapshot entries (it has no dependencies); no other package's version moved.

## What was built (file:line)
- `packages/library/src/capture/page-text.ts` — constants as the plan (`PAGE_TEXT_KIND`, `PAGE_TEXT_MIN_ARTICLE_CHARS` 500, `PAGE_TEXT_MAX_CHARS` 1,000,000, `PAGE_TEXT_TIMEOUT_MS` 15,000) plus `PAGE_TEXT_MAX_WORKERS` 2, `PAGE_TEXT_MAX_WAITING` 8 (:27), `PAGE_TEXT_HEAP_MB` 256 (:29), `pageTextTuning` (test seam); `pageTextApplies` (:43), `pageTextNeeded` (:48), the pool and `inWorker` (:80), `pageTextOf` (:117), `pageTextStats`.
- `packages/library/src/capture/page-text-dom.mjs` — `articleText` (:72): `new JSDOM(html, { url: "about:blank", virtualConsole: new VirtualConsole() })` (:73), no `runScripts`, no `resources`; `new Readability(doc, { charThreshold: 500, serializer: (el) => el })`; `blockText` (:24) a non-recursive block-aware walk (blocks and `br` give line breaks; script/style/noscript/template/head/svg/math/iframe/object/embed skipped); never an HTML string out; cut never inside a surrogate pair. `page-text-dom.d.mts` declares it.
- `packages/library/src/capture/page-text-worker.mjs` — gets `{html, minChars, maxChars}` by `postMessage`, answers `{ok, text}` by message; no file, no `workerData`; never the error itself.
- `packages/library/src/repo/assets.ts` — `DerivedTextInput`; `addDerivedText(core, projectId, sourceId, input)` (:89) goes through `deriveAssets` (same parent checks, name, mode, `asset.derive`, `tx.record`, `tx.index`); the text branch (:169) writes the UTF-8 bytes with `tx.writeFile(rel, bytes, { encrypt: tx.encrypted, mode })` (refusing an existing path, as `copyFile` does) and hashes the plain bytes. `repo/repo.ts:366` wrapper `Repo.addDerivedText`; type exported from `repo/index.ts`.
- `packages/library/src/index/load.ts:71` — kinds `["ocr-text", "transcript", "page-text"]`.
- `packages/library/src/capture/browser-capture.ts` — `addCaptureText` (:258) called after the created source's recheck (:243) and after the merge into a downloaded source (:195): reads the source, `pageTextNeeded`, `pageTextOf(stripped html)`, `repo.addDerivedText` with `derivation { parents: [htmlId], operation: "page-text", provider: "ao-library", ranAt: "local", params: { method }, at: repo clock, triggeredBy: "capture" }`, tool = method; every error swallowed, nothing logged.
- `packages/library/src/resources.ts` — `BUNDLE_LAYOUT.pageTextWorker: "workers/page-text-worker.mjs"`, `Resolver.pageTextWorkerUrl`, `pageTextWorkerUrl()`.
- `apps/library-service/scripts/build.mjs` — `LAYOUT.pageTextWorker`, an esbuild entry for the worker, `jsdom` and `@mozilla/readability` in `KEPT`/`KEPT_FROM`, see "Departures" for the three build fixes, and a probe that runs the worker from the built folder once (the build fails if it does not answer). `smoke.mjs` gains a step: the real built service, under its guard, captures an article page and a `readability…txt` text holding its word is stored.

**Where Open point A's predicate is:** `pageTextApplies` (`packages/library/src/capture/page-text.ts:43`), the only place that says which sources get a text (`type === "webpage"` and `captureMethod === "browser_capture"`); `pageTextNeeded` calls it. Answer (b) would be a change of that function and of its one test ("the one choice of which sources get a text is pageTextApplies").

**The worker's limits as built:** at most 2 workers at once; at most 8 waiting; 15,000 ms each (`pageTextTuning.timeoutMs`); heap `resourceLimits.maxOldGenerationSizeMb` 256 (as for the page cleaner, a process-wide `--max-old-space-size` overrides it: in the app each worker's cap is 512 MB, FR-740); the worker's stdout/stderr are not piped to the process (drained and dropped). A failed worker, a time-out, an out-of-memory end, a nonsense answer, a missing worker script, or a full queue all end in the whole page's text by `markupToText` on the main thread; an article shorter than 500 characters too; a page with no text at all gives none.

## Tests (each seen failing first unless said)
`packages/library/src/capture/page-text.test.ts` (21) — first run failed (module missing):
- the plan's: "an article page gives Readability's text…", "a page with no article (a list of links) gives the whole page's text", "no script of the page runs and nothing is fetched…" (two tests: through the real worker with a local server counting requests (0), and in the worker's own code with a spy on jsdom's `ResourceLoader.prototype.fetch` and on the console/stdout/stderr), "a page that takes longer than 15 s or exhausts the heap falls back to markupToText and the service keeps answering" (a never-answering seam worker with the event loop's ticks counted; a seam worker that grows without end; a broken worker, nonsense answers, a missing script), "text longer than 1,000,000 characters is cut there" (both paths; never inside a character);
- added: constants; an article under 500 characters; no text at all; the worker scripts' imports (only `node:worker_threads` + the dom module; the dom module only jsdom and Readability; one `new JSDOM` with exactly those options); a worker writing to its console reaches no output; each worker's heap capped (256 ≤ limit < 400 MB); 2 at once and 8 waiting, the rest whole-page without a worker; four hostile pages (1,999 deep, a 4 MB text node, 150,000 elements, 20,000 misnested tags) end in a text within budget + 10 s; four `pageTextNeeded`/`pageTextApplies` tests.
- **Mutations checked (each made a test fail, then reverted):** `runScripts: "dangerously"`; `resources: "usable"`; no `virtualConsole`; worker `stdout: false`; no `resourceLimits`; no waiting limit. My first version of the no-script tests did NOT catch the first three (scripts in `<head>` found no `<p>`; jsdom's fetches were cancelled by the window's close): rewritten so each mutation fails.

`packages/library/src/repo/derived-text.test.ts` (7) — first run failed (`addDerivedText is not a function`): plain project (file holds the text; hash/bytes of UTF-8; one `store` `asset.derive` about the asset; audit details keys exactly `changes, op, txn`, no text, file name or title — R177); encrypted (`.txt.enc`, decrypts, hash of plain bytes, the word in no file of the library); a parent not the source's → `MissingParentError`, nothing written; locked → `ProjectLockedError`, nothing written; a crash at before-changes / before-audit / before-marker-delete leaves the text or nothing after reopening, a rerun leaves exactly one, one allowed `asset.derive`, chain verifies. Mutation `encrypt: false` in the text branch → two tests fail.

`packages/library/src/capture/browser-capture-text.test.ts` (9) — first run: 6 failed, 3 passed (the three "gets none" tests pass on the old code by nature: social post, merged into a downloaded source, HTML refused):
- the plan's "a new extension capture of a web page adds a page-text asset whose parent is the html-snapshot, found by search", "a social post captured by the extension gets no page-text", "an encrypted project's page text: sealed on disk, no plain file under .tmp at any point, none in library.sqlite, -wal or -shm" (every write the code makes — `writeFileAtomic`, `writeSmallFileAtomic`, `writeFileAtomicSync`, `copyFileAtomic`, `fs/promises` `writeFile`/`appendFile` — recorded with its bytes; none under the library holds the word; the library walked at the text's change; raw index files; after lock search 0 and `temp.t_source_text` empty), "the page's HTML refused (only the screenshot kept): no text, the capture still succeeds";
- added: whole-page method marked; joined to a downloaded source gets none; a worker out of time stores the whole page's text made from the STRIPPED HTML (an `<object>`'s text absent — mutation: passing the unstripped HTML fails it); the answer never fails — a lock landing just before the text's change, and a throwing change: source created, no text, `pageTextNeeded` still names the HTML (mutation: no `catch` fails both).

`packages/library/src/index/index.test.ts` — added "stage 2: a saved page's text (kind page-text) is searchable as ocr-text is: live, after a rebuild; an encrypted project's in memory only, gone on lock" — failed first (`[]`), passes after `load.ts`.

`packages/library/src/resources.test.ts` — three lines added (source path, bundle path, missing → "saved page's text reader"). Written after `resources.ts` was changed (it passed at once); the driving failing test was page-text.test.ts.

## Where each of the six points is tested
1. No script, no fetch, nothing to console/log; text by message; hostile pages; service keeps answering — page-text.test.ts: the two "no script…" tests, "the worker's scripts import nothing…", "whatever a worker writes…", "a page that takes longer than 15 s…" (event-loop ticks), the hostile-page table, "each worker's heap…", "at most 2 workers…". `addCaptureText` logs nothing.
2. Derived asset of the html-snapshot, one `asset.derive`, three crash points, audit ids/kinds/counts — derived-text.test.ts (all), browser-capture-text "a new extension capture…" (derivation fields exact, last audit entry).
3. Encrypted: sealed, never plain under the library or `.tmp`, not in db/-wal/-shm, gone after lock — browser-capture-text "an encrypted project's page text…", derived-text "an encrypted project…", index.test "stage 2…".
4. The answer never fails — browser-capture-text "the capture's answer never fails…" (two), "the page's HTML refused…".
5. Plain project unchanged apart from the asset — browser-capture-sealed "FR-821: a plain project is as it was" (originals, names, hashes unchanged; one audit line added, see below); browser-capture-legal 6/6 and -fallback 1/1 unedited.
6. Built folder holds and runs the worker — build.mjs probe (fails the build otherwise; shown to fail with `node_modules/jsdom` moved away), the smoke run's new step, the Step 4 build check below.

## Existing tests changed
- `packages/library/src/capture/browser-capture-sealed.test.ts`: in "FR-821: what an encrypted project stores is as it was > a page of its own" and "FR-821: a plain project is as it was > a page of its own…", the pinned audit list gains ONE line at its end: `"store asset:page-text allow asset.derive changes=1 encrypted=undefined"` (with a comment). Nothing else in the file changed; 16 of 16 pass. See NEEDS A RULING 1.

## Departures from the plan, and why
- **Busy queue:** the plan names failure and time-out only; a full queue (more than 8 waiting) also ends in the whole page's text, made at once on the main thread (the cleaner refuses instead; here there is no screenshot to fall back on, and `markupToText` is linear). The alternative was "no text", which the press would later redo.
- **Build script, three fixes needed for jsdom's dependency tree** (`build.mjs`): (a) `packageDir` could not find `punycode` (tr46 loads the npm package as `"punycode/"`; Node gives no search paths for a builtin's bare name) — it now asks with the slash; (b) the flat `node_modules` cannot hold jsdom's `whatwg-mimetype` 4.0.0 beside data-urls' 5.0.0 — a second version is now copied into the node_modules of the package that needs it (`jsdom/node_modules/whatwg-mimetype@4.0.0`, listed in `build-info.json` `nestedPackages`); (c) three stubs with reasons (`canvas`; `bufferutil`/`utf-8-validate`; `@noble/hashes`, loaded only by `@exodus/bytes/base58check.js`, which jsdom never loads), and `KEEP_ONLY` for Readability (its `eslint.config.mjs` names packages never installed). Licence rows appear in THIRD-PARTY-NOTICES (`@mozilla/readability 0.6.0 Apache-2.0 LICENSE.md`, `jsdom 27.4.0 MIT LICENSE.txt`).
- The worker's console output is dropped by the pool as well as silenced by the virtual console (two layers, each with its own test).
- In `page-text.ts` the surrogate-safe `cut` is a 4-line copy of the dom module's, so that the main thread never loads jsdom.
- `pnpm fetch-csl` was run in the worktree (the build needs `styles.zip`); it writes only ignored files.

## NEEDS A RULING
1. **"browser-capture-sealed.test.ts (unchanged: 16 of 16)" and "existing capture tests pass unedited" cannot both hold with the plan's second change.** Two tests in that file pin the exact audit list of a page saved as a source of its own (`toEqual([...4 lines])`); the plan's own decision ("as a second change … `asset.derive`") adds a fifth entry. Options: (a) as built — add the one line to each pinned list (the file then passes 16/16, nothing else changed); (b) keep the file byte-for-byte and accept two failures; (c) make the text in the same change as the source (contradicts the plan and its crash semantics). Recommendation: (a).
2. **Time added to a capture's answer.** The text is made before the capture answers (the plan: "after createSource returns"). An ordinary page adds about 0.3–1 s (a worker starting jsdom); a page that makes Readability loop holds the answer up to the 15 s budget (two of my four hostile pages — 1,999 deep and 20,000 misnested tags — ran the full 15 s and ended in the whole page). If that is too long for the extension, the text could be made after the answer (it would then race tests and a lock); not done.

## New sentences a person can read
None on any screen. One new error text exists inside the code: the built folder's missing-file message names the worker as `the saved page's text reader` ("The library service cannot start part of its work: the saved page's text reader is missing from the installation. Reinstall the app."). `pageTextOf` catches it (falls back), so it never reaches a client. The build's own failure lines are for the developer ("the saved page's text worker does not run from the built folder: …").

## Runs (single files, foreground, `nice -n 10`, `NODE_OPTIONS="--use-openssl-ca"`, `--testTimeout 120000`)
- `src/capture/page-text.test.ts` — 21 passed (21)
- `src/repo/derived-text.test.ts` — 7 passed (7)
- `src/capture/browser-capture-text.test.ts` — 9 passed (9)
- `src/index/index.test.ts` — 61 passed (61)
- `src/capture/html-strip.test.ts` — 147 passed (147)
- `src/capture/browser-capture-legal.test.ts` — 6 passed (6)
- `src/capture/browser-capture-sealed.test.ts` — 16 passed (16) (two assertions extended, above)
- `src/resources.test.ts` — 9 passed (9)
- also: `browser-capture-fallback` 1/1, `service-support` 31/31, `review-later-conflict` 18/18, `transcript-store` 6/6; service `capture-queues` 33/33, `find-browser-routes` 44/44, `settings-files` 28 passed 1 skipped, `server` 169 passed 1 skipped (2 citation tests failed before `pnpm fetch-csl`, as expected without `styles.zip`); extension `real-service` 4/4; `node --test scripts/licence.test.mjs` 4/4, `scripts/notices/licence-texts.test.mjs` 21/21.
- Service build check (Step 4): `node apps/library-service/scripts/build.mjs --out <scratch>/svc-build` → "106.4 MB; 127 npm packages"; `workers/page-text-worker.mjs`, `node_modules/jsdom/package.json`, `node_modules/@mozilla/readability/package.json` present; the build's own probe ran the worker from the folder. `node apps/library-service/scripts/smoke.mjs` → "smoke: saved page's text made (Readability in its worker, from the folder)" … "smoke: passed".
- `nice -n 10 pnpm -r typecheck` — all 9 projects Done, no error.
- `git status --short` — empty.

minor (deferred): the probe and smoke check the Linux build only (the machine's); the Mac build runs the same script.
