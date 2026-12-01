# Round 20, batch B — report (worktree `.claude/worktrees/kg-2`, branch `r20-b-edges`)

Base ed9d4b6. Six commits, one per item; head **2febd76**. Not pushed. `git status --short` empty.
(The house-rules file `impl-common-reader.md` asks to merge `claude/pdf-reader-highlights` first; the dispatch and the common brief fix the base at ed9d4b6, so no merge was done.)

| Item | Result | Commit |
|---|---|---|
| FR-639 | no longer held (guard test kept) | 7c14c34 |
| FR-651 | mended | 3bc62bb |
| FR-652 | mended | 8f92330 |
| FR-623 | mended (the brief's part; two "added" parts left, see below) | d191590 |
| FR-691 | mended | 2a1db4b |
| FR-638 | mended where reachable (export folder); source folders already safe | 2febd76 |

## FR-639 — no longer held
- The rule already exists: `packages/core/src/capture/platforms.ts` `stripTracking` (≈l.111) builds `canonicalUrl` without userinfo, fragment, tracking parameters and any parameter `secretName` (`packages/core/src/capture/secret-names.ts`, R391) judges secret, in the query and as path parameters. This is the one list (FR-665's "secret parameters"). `token` is on it, in the ORDINARY class: dropped when its value looks like a key, kept for `?token=verb` (R391's settled rule — not changed).
- The address FETCHED and STORED are the same: link capture passes `c.canonicalUrl` to the worker (`link-capture.ts:365`) and stores it (`:570`). The command line prints `safeUrl` = `classifyUrl(url).canonicalUrl` (`apps/cli/src/output.ts`). Existing guards: `output.test.ts`, `service-support.test.ts:420`, `browser-capture-fallback.test.ts:27`.
- Test added (`packages/core/src/capture/platforms.test.ts`, last describe): userinfo with and without a password, token beside ordinary parameters, only a secret parameter, an internationalised host (punycode), `tokenizer=`/`tokens_per_line=` kept. Passed at once (guard). No product code changed.

## FR-651 — mended
- There was no function for this in `apps/cli`. Made ONE: `visible()` in `apps/cli/src/output.ts` (C0, DEL, C1, ESC, U+061C, U+200E/F, U+2028/9, U+202A–E, U+2066–9 → `\x1B`, `\n`, `\r`, `\t`, `‮`…). Plus `visibleLines()` (the same, keeping the tool's own line breaks) and `jsonVisible()` (writes DEL/C1/direction characters, left raw by JSON.stringify, as `\uXXXX`: the same JSON document).
- Applied: every sink — `Out.line`, `Out.progress`, `Out.data` (`output.ts`), and the error writer and top-level crash writer in `index.ts`; full `visible()` (newline included) on every outside string `ao import` prints (`commands/import.ts`: the refused file name, `--web`/choice values, unreadable paths and reasons, notes, outside files' item and folder, the `--approve-folder` hint, failures, file notes, the project name) and on `itemLines` (title, folder, address, reason of a captured item).
- Commands checked and what they print from outside: `import` (above); `capture`/`capture-profile` (item title/folder/address/reason via `itemLines`, report reason); `list` (folder names); `recheck` (folder names, field reasons); `transcribe` (folder, error message as hint); `project create` (name, folder, settings error message); `library create/info` (name, path); `export` (output file name, notes); `verify-audit`/`rebuild-index` (project name, problem detail); `zotero` (refs, messages, notes); `sources` refs; `tools` (tool versions); `secrets` (none — deliberately not echoed); session (project ref/name). All of these now pass through the sink filter (terminal-acting characters escaped); only `import` and `itemLines` also escape a newline from outside — elsewhere a newline in, say, a folder name can still start a new printed line (it cannot act on the terminal).
- Tests: `apps/cli/src/output.test.ts` (3 new: `visible`, the sinks, `itemLines`), `apps/cli/src/cli.test.ts` ("FR-651: …", spawned `ao import`: a `.xyz` file named `evil<ESC>[2J<newline><RLO>name` → `"evil\x1B[2J\n‮name.xyz" is not something ao can import.`; a `.bib` whose attached file lies in a folder of that name → dry run lists it escaped). Both failed first.
- Note: an `--approve-folder "<path>"` hint for such a folder is shown escaped and so cannot be pasted back as is.

## FR-652 — mended
| event | carried | carries now |
|---|---|---|
| `import.progress` (failed) `state.ts` followBatch | `"<Name>: <message>"` (paths scrubbed) | `{code, message[, reason]}` = `eventError(err)` (`errors.ts`: the route's `errorBody`; unknown → `INTERNAL`, "Something went wrong. Nothing was changed by this request unless it says otherwise.") — the import screen already reads this object |
| `job.progress` kind `backup` (failed) | `"<Name>: <message>"` | `eventError(err)` object (no interface reader of this field) |
| `capture.progress` queue end `state.ts` (links queue) and `downloads.ts` endQueue | `"<Name>: <message>"` | the kind of error only, `errorName(err)` — exactly what the queue's readable record (`GET …/captures`, `packages/library/src/capture/queues.ts`) already keeps; the interface keys its sentence on that kind (`ui/src/api/capture.ts queueErrorText`). `errorName` now exported from `@ao/library`. |
| `job.progress` kind `index` (failed) and `library.state` `index.message` | `The library's search index could not be rebuilt (<raw message>). …` | see sentence below (the interface does not show this message: StatusBanner says so) |
| `capture.progress` at lock/close (`endCaptures`) | fixed sentences `ProjectLockedError: the project was locked…` | unchanged (no raw text) |
| `job.progress` tool / transcription / recheck / proxy / ocr, `zotero.sync`, `find.progress`, `watch.status` | codes and sentences already | unchanged |

Changed sentence (service, not shown by the interface today), word for word:
- unknown error: `The library's search index could not be rebuilt. Your sources are safe in the library folder; try "Rebuild library from folder" again.`
- known error: `The library's search index could not be rebuilt. <the route's sentence, e.g. The disk is full. Free some space and try again.> Your sources are safe in the library folder; try "Rebuild library from folder" again.`
- Shared type comment `CaptureQueueProgressEvent` (`packages/shared/src/api/capture.ts`) updated: "the kind of error only, never its message".
- Logging untouched (no new raw text logged).
- Test: `apps/library-service/src/event-errors.test.ts` (new; a TypeError whose message holds a project title, a person's name and a path: in a download → no event carries any of it; ending an import batch → `{code:"INTERNAL", message: general}`; `eventError` unit cases). The import and `eventError` tests failed first; the download case passed at once (the item failure never carried it).
- Interface tests run: api/capture, api/import, CaptureQueue, Capture, Library, ImportWizard — all pass.
- A capture queue ended by a TypeError still says `"TypeError"` (the kind, as its record keeps it); never the message.

## FR-623 — mended
- `addCapturedOriginal` (`repo/repo.ts`) → `addOriginalAsset` (`repo/assets.ts`): `OriginalAssetInput.noFollow` added and passed to `tx.copyFile` (as `createSourceRefusing`'s inputs). `import/attach.ts` `ontoSource` sets it under the same condition as the new-source path (`!deps.readable`; a watched folder's file keeps its own path rule). Round 19's `stop` untouched.
- Test: `packages/library/src/import/attach-abandon.test.ts` last describe, through the `sourceTest.before` seam: after the hash, at the copy's first read, the dropped file becomes a link to another file. Onto an existing source: failed first (`attached`), now `failed` and nothing of the linked file stored; as a new source: already refused (guard).
- Ran: copy-abandon, attach, attach-asked-to-wait, attach-closing, in-library, review-held, look-again, runner.linked-missing, runner, watch, browser-capture-fallback.
- Left (the entry's two "added" parts, larger than this one): R375 a (a link DANGLING at the check and re-pointed later is followed; direction: resolve with `realpath`, failure = missing) and R419 (a worker job's input swapped after its real-path check). Not built.

## FR-691 — mended
- `export/bibliography.ts` `exportBibliography`: the folder written to (`dest ?? <root>/Exports`) is run through `exportDestinationInsideLibrary` before anything is evaluated, made, written or audited; refusal is the reference export's `InvalidInputError(IN_LIBRARY_TEXT.exportFile)` (no new sentence).
- Test: `export/bibliography.test.ts` "FR-691: …" (Exports replaced by a link to a project's folder; no folder named → refused, the project folder unchanged, nothing audited). Failed first (resolved). Ran: bibliography, refman-participants, lock-mid-read, fieldwork-governance, server.

## FR-638 — mended where reachable
Callers of `sanitizeSegment`:
- `core/naming.ts` `sourceFolderName` (source folder parts: date, creator, title, id); `originalFileName`, `derivedFileName` (files inside a source, named from the source's folder name); `datedFileName` (bibliography, backup ZIPs, profile snapshot, capture report — files); `sanitizeExt` (extensions).
- `repo/projects.ts:132` (project folder) and `repo/restore.ts:704` (restored project folder): already `replace(/^\./, "_.")`.
- `export/project-export.ts:441` (names of exported files, from stored file names) and `:509` (the export FOLDER's stem, from the project's name).
- `capture/profile-capture.ts:561` (`<platform>-<handle>`: never a leading dot).
- No caller keeps an original file's own name.

Finding: with the app's only template a source folder always begins with the date (`issued` must be `YYYY…`, else the capture date), so a source titled ".hidden" gets `2025 Smith - .hidden [id]` — visible; guarded by a test. The reachable hidden folder was the project export: project ".Hidden Study" → `.Hidden Study - export - modified …`.
- Mend: export folder stem gets the project folder's `_.` prefix (`project-export.ts:510`); `sourceFolderName` does the same to its whole result for any template (`naming.ts`). Only-dots → existing fallback `_`; collisions → existing `withCollisionSuffix`. Researcher-visible names: `_.Hidden Study - export - modified <date>`.
- Tests: `core/naming.test.ts` (4, failed first), `export/project-export.test.ts` "FR-638…" (failed first), `repo/repo.test.ts` (2 guards: the dated/undated source with title ".hidden"; an existing source folder renamed to begin with a dot opens, reads, updates in place, not renamed).
- Files (backups, bibliographies) named after a project beginning with a dot still begin with a dot: left on purpose — backup retention finds old backups by that stem (`retention.ts:1354`, `backup.ts:762`), so changing it would lose existing ones.

## NEEDS A RULING
1. **FR-638, files named after a project's name** (backup ZIPs, bibliography files, dated files) still begin with a dot when the project's does. Options: (a) leave (files, not folders; retention relies on the stem); (b) prefix and teach retention/backup listing both stems. Recommend (a).
2. **Index skips dotted source folders** (`index/rebuild.ts:298`, `index/sink.ts:44` skip `name.startsWith(".")` in `Sources/`), while the repo loads them (`repo/state.ts:497`). A source folder that already begins with a dot (from an earlier version or by hand) is readable but left out of the search index on rebuild. Pre-existing; not changed (index outside this item). Recommend a small item: skip only the app's own staging names there.
3. **FR-623's added parts** (R375 a, R419) — not built, larger than this entry.

## Found beyond the brief
- `WorkerUnavailableError` is built from the worker start's raw error message (`state.ts` ensureWorker), and `toApiError` puts that message in `reason`: `POST /projects/:id/capture` answered `503 {reason:"Cannot read properties of undefined (reading 'files') at <path>"}` in my probe (paths scrubbed, the rest raw). A route, not an event; not changed.
- `move-not-finished` opening notes carry `detail: state.describe(err)` (name + message) into `library.state`'s warnings; the watched-folders warning carries `err.message`. Not changed (watched folders not mine; the move note's display is a screen question).
- `state.describe()` still feeds log lines with library-relative paths (which can carry titles). Unchanged.

## Existing tests changed
None.

## Runs (last line of each)
- core: platforms.test 267 passed; naming.test 107 passed.
- cli: output.test 6 passed; cli.test 41 passed; errors 3, import-key 2, prompt 6, commands/import 3, commands/zotero 30 passed; typecheck clean.
- service: event-errors 5, capture-queues 31, downloads-routes 46, capture-routes 10, lock-clears-import-memory 15, import-setup 25, streams 3, fieldwork-governance 23, server 160 passed | 1 skipped; typecheck clean.
- library: queues 13, attach-abandon 22, copy-abandon 9, attach 69, attach-asked-to-wait 12, attach-closing 5, in-library 32, review-held 67, look-again 37, runner.linked-missing 62, runner 307, watch 144, browser-capture-fallback 1, bibliography 33, refman-participants 14, lock-mid-read 44, project-export 19, project-export-read-fails 4, project-export-anchors-locked 2, closed-reads 3, restore-governed 72, repo 63 passed; typecheck clean.
- ui: api/capture 42, api/import 7, CaptureQueue 24, Capture 114, Library 53, ImportWizard 57 passed.
