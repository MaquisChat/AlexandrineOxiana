# Round 20, batch B — review (worktree `kg-2`, branch `r20-b-edges`, `ed9d4b6..2febd76`)

**Verdict: READY WITH FIXES**

FR-623, FR-691 and FR-651 (sinks) hold up under probing. FR-639 is closed on the link, browser and command-line paths, but the profile run still stores the raw address. The FR-638 export stem change stops the sweep of crashed exports left by earlier versions. FR-652's tests cover only the import end.

## Important

**I1. FR-639 is still open on the profile run: the job journal on disk stores the address with its user name, password and secret parameter.**
- Where: `apps/library-service/src/routes/capture.ts:261-279` (POST `/projects/:id/capture-profile`) passes the raw `url` to `state.downloads.start`. That calls `packages/library/src/capture/download-run.ts:455` `createRun(repo, …, { url, … })`, which writes it to `Projects/<P>/jobs/journal.jsonl` (`lists/run-journal.ts:118-129`). The same raw address comes back as `run.url` (GET `/projects/:id/downloads`, `background.progress`), and the run passes it to the worker (`download-run.ts:389`).
- How I know: a probe test appended to `download-run.test.ts` ran `runs.start(p.id, id, "https://ana:hunter2@www.tiktok.com/@fake.dancer?access_token=aB3dE5fG7hJ9kL1mN3pQ5rS7tU9", …)`. Result: `run.url` = the address as given, and `hunter2` plus the key were found in `/Projects/<P>/jobs/journal.jsonl`. The probe has been removed.
- The same raw address (memory only) is also kept by `CaptureQueueRegistry`: `capture/queues.ts:68` keeps `url: o.url`, and `:117`/`:124` keep `urls`/`url`. These are served by GET `…/captures/:id` and shown on screen in `CaptureQueue.tsx:94,148`.
- The report's "no longer held" was checked on `classifyUrl` and the link capture's stored source only.
- Smallest fix: run the address through `classifyUrl(url).canonicalUrl` (or `cleanAddress`) before `createRun` and before `captureQueues.startProfile/startLinks`, and in `outcomeOf`. Then decide whether the address FETCHED for a profile run should stay raw (FR-665's side; NEEDS A RULING if so). Add a test that reads the journal file.

**I2. FR-638: crashed exports left by earlier versions of a project whose name begins with a dot are no longer swept (R94). They hold decrypted originals in a folder the Finder hides.**
- Where: `packages/library/src/export/project-export.ts:510`. The `stem` now begins `_.`. It is also the key the leftover sweep compares (`:511-515`, `n.startsWith(stem)`), so `.Hidden - export - modified … .partial` from an earlier version never matches again.
- How I know: a probe in `project-export.test.ts` used project `.Hidden` and a stale partial `.Hidden - export - modified 2026-11-01 0900.partial` (2 hours old, containing `Sources/secret.txt`). After the export, the partial was still there. The probe has been removed.
- This is the "derived name compared for existing libraries" case: at least Important.
- Smallest fix: sweep partials that start with either stem (old `sanitizeSegment(...)` and new `_.`-prefixed). Add the probe as a test.

**I3. FR-652's test does not prove the cases the brief names. Three of the four mended event paths can be reverted without a failure.**
- What I did: reverted `state.ts:776` (link queue end), `downloads.ts:361` (profile queue end) and `state.ts:2178` (backup) to `describe(err)`, and put the raw description back into the index message.
- Result: `event-errors.test.ts` (5/5), `downloads-routes.test.ts` (46/46) and `capture-queues.test.ts` (31/31) all still pass.
- Why: the capture test "a capture queue whose download throws a TypeError" never reaches the queue's end with an error. The per-item failure is caught, so it passed before the change too, as the report admits. Backup and index have no test at all.
- Only the import end is pinned: mutating it fails the test.
- Smallest fix: one test per path, each driving that end with the TypeError (queue end through a `workerClient` that throws a TypeError; backup through a `backupIfDue` failure; index through a rebuild that throws). Also: `until()` polls with a real `setTimeout` (house rule: no retry loops).

## Minor
1. **FR-639 (by ruling, reported for the record):** `?token=abc&id=5` and `?TOKEN=abc` are KEPT. `token` is on the one list as an ORDINARY word and is dropped only for a key-like value (R391 a). The guard test uses only a key-like value, so it does not show this. The original FR-639 wording names `token=` without qualification. If the coordinator reads FR-639 as overriding R391 for `token`, that needs a ruling. Everything else behaved as required:
   - `user:secret@`, `user@` and `#token=abc` are removed;
   - `access_token=abc` is removed (alone and beside `id=5`);
   - `tokenizer=bert` stays;
   - an internationalised host (punycode) with an upper-case key-like `TOKEN` loses both.
2. **FR-639:** an address that will not parse keeps its user information. `classify` returns `canonicalUrl: raw` (`platforms.ts:249-250`): `https://user:secret@ex ample.com/p` comes back unchanged, and `cleanAddress` would strip it. The CLI's `safeUrl`/`itemLines` print it, though `urlList` refuses it at the service. Fix: return `cleanAddress(raw)` there.
3. **FR-651:** sinks still unfiltered:
   - `session.ts:187`: `readPassphrase(\`Passphrase for project "${project.name}": \`)` sends the project name raw to the terminal, and the same name is escaped elsewhere;
   - `index.ts:158` (the stack under `AO_DEBUG`), `worker.ts:8` (the worker's log lines under `AO_DEBUG`) and `commands/zotero.ts:243` (debug notes) print raw text, in debug mode only.
4. **FR-651:** only `import` and `itemLines` escape a newline. In `list`, `recheck`, `export` and so on, a newline in a folder name still starts a new printed line (the report says so).
5. **FR-651:** `visible()` does not escape a backslash, so a name that literally contains `\x1B` prints the same as a name with ESC in it.
6. **FR-651:** the `--approve-folder "<escaped>"` hint can no longer be pasted back for such a folder (the report says so).
7. **FR-652:** the index sentence takes `known.message` without `scrubPaths` (`state.ts:1035-1036`). The old code scrubbed it. Some known errors put `err.message` in their message (`CorruptLibraryError`, `LibraryNotWritableError`, …). Use `eventError(err, this.roots).message`.
8. **FR-652:** the comment in `CaptureQueueProgressEvent` ("the kind of error only, never its message") does not match `endCaptures` (`state.ts:672`), which still sends `"ProjectLockedError: the project was locked, …"`. That text is fixed, not raw, and the interface keys on the prefix. The UI fixtures (`CaptureQueue.test.tsx:62`, `api/capture.test.ts:64,72,253`) still use the old `"Name: message"` form, and no fixture has the name-only form.
9. **FR-652:** the import batch's failure is now logged nowhere (before, its scrubbed description at least reached the event), so a diagnostic trail is lost.
10. **FR-638:** the `sourceFolderName` change cannot be reached in the product. `sources.ts:576` always uses the default template, which begins with the date. The "existing dotted folder" test renames the folder and rewrites `source.json` by hand. It does not check integrity warnings or the index, and the index skips dotted folders (NEEDS A RULING 2, already listed).

## Answers to the dispatch's points
1. **FR-639.** The rule was closed by `35a517a` (R379), refined by `ed5514e` (R391). It is in `packages/core/src/capture/platforms.ts:116` (`stripTracking`) and `secret-names.ts`.
   - The link capture's source record, the CLI (`safeUrl`, `output.ts:66`) and the browser capture (`browser-capture.ts:198,209`) store and print the cleaned address. Audit lines carry the platform only.
   - FETCHED equals STORED for a link capture (`canonicalUrl`). That is right per FR-665, which is a separate item.
   - NOT closed for the profile run: the journal, `run.url` and the fetch all use the raw address (I1). The capture queue's memory record and its screen also show the raw address.
2. **FR-651.** `visible()` behaves correctly:
   - escaped: C0, DEL, C1, ESC, U+061C, U+200E/F, U+2028/9, U+202A–E and U+2066–9;
   - unchanged: accents, CJK, Arabic, Hebrew, and emoji with U+200D (the joiner is kept, which is right; it does not act on a terminal).
   - `--json` stays valid and parses back to the same value, with no double escaping.
   - Missed sinks are in Minor 3.
3. **FR-652.** The report's table is complete for `publish(` calls. I checked tool, recheck, proxy, ocr, zotero, find, watch, background and browser: all carry codes or fixed sentences.
   - Readers: the shape changed only for `import.progress`, which `StepRun.tsx:115` already reads as an object, and the backup `job.progress`, which has no reader. The CLI and the extension read no events. An unknown error gets the general sentence.
   - The tests are weak (I3).
4. **FR-623.** The swap onto an existing source is refused with the same `"The file could not be attached."` as the new-source path (probe). A file dropped through a link onto an existing source still attaches (probe). Mutation: dropping `noFollow` fails the test. `copy-abandon` and `attach-abandon` pass.
5. **FR-691.** The export refuses with `IN_LIBRARY_TEXT.exportFile` and writes nothing. Mutation: restoring the `dest !== undefined` guard fails exactly the new test. The other 32 tests pass, none skipped.
6. **FR-638.** Callers, as the report says:
   - `sourceFolderName`, which only `sources.ts:576` calls, with the default template;
   - `projects.ts:132` and `restore.ts:704`, which already prefix;
   - `project-export.ts:441` (file names) and `:510` (the stem);
   - `profile-capture.ts:561`.
   Only the export folder was reachable. See I2 for the changed stem.
7. **Raw error text:**
   - `state.ts:1908`: `WorkerUnavailableError(err.message)`, which `errors.ts:214` puts into `reason`;
   - `state.ts:530` (the move note's `detail: describe(err)`) and `state.ts:1307` (`detail: err.message`).
   None reaches a person today:
   - the Capture screen's `plainError` (`Capture.tsx:117`) and `errorText`'s `reasonForPeople` leave out the worker's reason;
   - StatusBanner never shows `detail` (`StatusBanner.tsx:37,93`);
   - the extension's `refusalReason` uses `reason` only for POLICY_DENIED.

## Mutations
| mutation | result |
|---|---|
| `attach.ts`: drop `noFollow` | FR-623 "onto an existing source" FAILS (killed) |
| `bibliography.ts`: check only a named `dest` | FR-691 test FAILS (killed) |
| `state.ts`: import end back to `describe(err)` | event-errors import test FAILS (killed) |
| `state.ts:776` queue end, `downloads.ts:361`, backup, index back to raw | ALL PASS (survived: I3) |

## Mutation (FR-651)
| mutation | result |
|---|---|
| `visible()` returns its input unchanged | cli.test "FR-651" FAILS (killed) |

## Regression runs (HEAD, single files)
- **core:** `platforms` 267 passed; `naming` 107 passed.
- **cli:** `output` 6; `cli` 41; `commands/import` 3 passed.
- **library:** `copy-abandon` 9; `attach-abandon` 22; `attach` 69; `bibliography` 33; `project-export` 19; `repo` 63; `queues` 13 passed.
- **service:** `event-errors` 5; `capture-routes` 10; `import-setup` 25; `streams` 3; `downloads-routes` 46; `capture-queues` 31 passed.
- **ui:** `api/capture` 42; `api/import` 7; `CaptureQueue` 24 passed.
- **Typecheck:** core, cli, library, library-service and shared are clean.
- No existing test was changed. `git status --short` is empty at the end.

## Could not check
- No browser (e2e) run.
- Finder visibility on a real Mac.
- A real worker start failure (its text).
- The interface's own rendering of the capture-queue URL with userinfo (read from code only).

## Second look (after 6994c28)

**Verdict: READY WITH FIXES** (one Important, small; the rest holds).

### What holds (own probes)
- **FR-639 / I1 closed.** Profile run started with `https://ana:hunter2@www.tiktok.com/@fake.dancer?access_token=<key-like>` through the service (probe appended to `downloads-routes.test.ts`, removed): a walk of EVERY file under the test's temp folder (library, audit, jobs journal, device config) finds neither `hunter2` nor the key; no event (background.progress, capture.progress) and no log line carries either; GET `/projects/:id/downloads` serves `"url":"https://www.tiktok.com/@fake.dancer"`; the worker was handed only canonical addresses (`…/@fake.dancer`, `…/video/71…`). Queue of links (`capture-queues.test.ts` probe, removed; three links with `ana:hunter2@`, `access_token`, `token=<key>`, incl. a `youtu.be` form and TikTok): no file, event, log line or `GET …/captures/:id` answer holds either; worker inputs canonical. Address comparisons still find their run: `runningConflict` keys and `addressKey` (`downloads.ts:458,474,512`) both go through `classifyUrl`, so a typed address with credentials and an OLDER journal entry holding the raw form compare equal; resume passes the old `run.url`, whose listings are rebuilt from `classifyUrl(...).canonicalUrl` (`profile-capture.ts:299-301`); the old raw string stays in that old journal line and its `run.url` (ruled: not rewritten). Unparseable input: `classify` now uses `cleanAddress` (`platforms.ts:255`). Existing tests green (below).
- **FR-638 / I2 closed.** The sweep takes either stem (`project-export.ts:510-516`); the new test covers my `.Hidden` case; a fresh partial of another project is untouched (probe).
- **FR-652 / I3 closed.** The four mutations (links-queue end `state.ts:777`, profile end `downloads.ts:362`, backup `state.ts:2182`, index message with the raw description) applied together: 5 tests fail, one per path (plus Minor 7's). No real-timer polling left in `event-errors.test.ts`. The import-failure log line as printed: `{"level":40,…,"err":"TypeError: Cannot read properties of undefined (reading 'files') at <path>","msg":"import batch failed"}`.
- **FR-651 sinks.** Passphrase prompt and its refusal through `visible()` (`session.ts:188,190`); list/recheck/transcribe/export/verify-audit/project create/library/tools/zotero lines wrapped; `cli.test` FR-651 tests green.

### New
**Important**
- **N1. The new import-failure log line carries what the scrub cannot recognise: a library-relative path, a file name, a title quoted in a message, and a URL with its key** (`apps/library-service/src/state.ts:1361`, `scrubPaths` with no roots). Probe of `scrubPaths` (library, removed): `…open 'Projects/Interviews with Maria Okafor/original/consent.pdf'` kept whole; `could not parse Interviews with Maria Okafor.bib line 3` kept; `(… "title": "Maria Okafor diary")` kept; `fetch failed https://api.zotero.org/…?key=<key>` kept (URLs are explicitly protected by `scrubPaths`). R749 asked for "no file name or path of a project in the line", and R96 forbids a secret in a log line. An import batch fails as a whole precisely on errors that quote the file being read. Smallest fix: log the kind only (`errorName(err)`, plus `err.code` when it is an errno code), not the message.

**Minor**
1. `.Hidden` and `_.Hidden` now share the export stem, so an export of either sweeps the other's stale (>1 h) partials — probe: exporting `.Hidden` removed `_.Hidden - export - modified … .partial`. This contradicts R94's "never another project's" for this name pair (the report notes it). Fix if wanted: also require that the partial is not the stem of another project in the library.
2. Newline still splits a line in a few outside strings: `projectHint` (`session.ts:180`, project names joined in the hint), `ExitError` with `err.message` in `project.ts:72` and `err.reason` in `import.ts:215`. Terminal-acting characters are escaped there (sink filter); only the line split remains.
3. The interface now builds its own queue items from `classifyUrl` (`ui/src/api/capture.ts:413,417`): a second caller of the rule in the screen — consistent with the service today; noted only because a later change to one side must follow the other.

### Runs (HEAD 6994c28, single files)
- **core:** `platforms` 269; `naming` 107.
- **cli:** `output` 6; `cli` 42; `commands/import` 3; `commands/zotero` 30.
- **library:** `queues` 14; `download-run` 36; `link-capture` 66; `project-export` 20; `bibliography` 33; `attach-abandon` 22; `copy-abandon` 9.
- **service:** `downloads-routes` 47; `capture-queues` 33; `event-errors` 11; `capture-routes` 10; `import-setup` 25; `streams` 3.
- **ui:** `CaptureQueue` 26; `api/capture` 42; `Capture` 114.
- All the runs above passed.
- **Typecheck:** core, cli, library, library-service, shared and ui are clean.
- Every probe has been removed. `git status --short` is empty.
- I deleted only files I created, each by its exact name.
