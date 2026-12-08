# FR-837 — adversarial review

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-837`, branch `fr-837-working-copies`, range `d7bc7aa..3954f45` (7 commits). At the start, head was 3954f45 and `git status --short` was empty. I changed no product code and committed nothing. Every probe was removed by its exact name and every mutation was restored with `git checkout -- <file>`. `git status --short` is empty at the end.

**Verdict: READY WITH FIXES.** There is no Critical finding. I found no path, through the real doors or by calling the helper directly, that removes or overwrites a person's file or a file that something still reads. One Important gap needs a ruling: a merge or an update stores a work-folder file and does not remove it. There are seven Minor findings, mostly tests that are missing and latent edges of the helper.

## Answers to the coordinator's two points

1. **The group loop over `group` in `run.ts:2201`.** This is safe. `createSourcesRefusing` calls `createSources` (`repo/sources.ts:508-540`), which writes every item in ONE governed change and returns `out` item for item. When the call refuses or fails, it throws, so the loop never runs. Every item of `group` has therefore been stored when the loop runs, and `stored[i]` is `group[i]`.
   - Items that are not stored are never in `group`: a recheck duplicate or merge (:2148-2158) and a failed `revalidate` (:2163-2167). Their files stay exactly as at d7bc7aa, until the archive ends or the batch ends.
   - `q.inputs` is the revalidated subset (:2169), so a file that `revalidate` dropped is not removed.
   - After a refused group, `createOne` stores each item on its own, and each one removes only its own files (:2286).
   - Probe B1, run at head and with the Bulk removals taken out (the base's behaviour): a duplicate or a merged item keeps its file in both runs.
2. **`runTranscription` removes `r.files` (`link-capture.ts:437-439`).** `job.output` is `join(work, "transcript")`, and the worker client publishes into that folder (`worker-client.ts:728`, `publish` :1302). So `r.files` are `<lib>/.tmp/capture-<uuid>/transcript/{transcript.vtt,segments.json}` in both callers:
   - a link capture: `work` is that capture's own folder;
   - the command line's `transcribeSource` (`link-capture.ts:458-472`, used by `apps/cli/src/commands/transcribe.ts:27`): its own `makeWork()` folder.

   Mutation p (the removal moved before `storeTranscript`) shows the path the command-line test reads: `.tmp/capture-<uuid>/transcript/transcript.vtt`. Nothing reads these files after `storeTranscript`. It returns library paths, and `transcribeSource` returns `{ sourceId, folder, ...stored }`. The worker job has ended and published, and its own `worker-<id>` folder is already gone. The service's transcription path (`transcription-jobs.ts`) does not go through `runTranscription`. The worker writes only those two files (`services/media-worker/ao_worker/transcribe.py:254-255`), so `r.files` holds exactly what `storeTranscript` stores. In any case the helper's real-path check would skip any path outside `work`.

## Findings

### Critical
None.

### Important

**I1. NEEDS A RULING: a merge and an update store work-folder files and do not remove them.**
- **Where:** `import/bulk/run.ts:2425-2460` (`mergeInner`) and `:2505ff` (`updateInner`). Both store the item's files through `addFiles` inside `changeSource`, and neither calls `dropStored`.
- **What can stay readable:** after a destruction of the added asset has returned, the copy stays readable under `.tmp`:
  - an archive entry merged into an existing source by DOI or ISBN: until the scan leaves the archive;
  - a Zotero Web attachment that changed in Zotero (a re-import or automatic sync that updates the item): until the batch ends.
- **How I know:** probe B1. A synthetic folder-kind adapter writes into `ctx.workDir()`.
  - The merged item's file was still in `batch-<id>/…` when the scan moved on (`mergedFileStillThere: true`).
  - The created item's file was gone (`createdFileStillThere: false`).
- **Why a ruling:** ruling 1a/1b named the two `createSource*` places only.
- **Options:**
  - (a) Add `await this.dropStored(v.inputs)` after the change in `mergeInner`, and `await this.dropStored(inputs)` after it in `updateInner` (two lines and one test). It is the same rule and the same helper. Only `addFiles`'s newly stored files matter; files whose hash the source already held are not stored, but removing them is harmless because nothing reads them later.
  - (b) List the gap with the export, as not built.
- **Recommendation:** (a).
- **Also seen, and negligible:** the link capture's `refresh()` (`link-capture.ts:399-411`, "already in the library" with refresh asked) stores `refresh.platform-metadata.json` and does not use the helper, but `done()` runs right after it returns.

### Minor

**m1. Ruling 1f has no test.** Mutation f drops both catches in `stored-copies.ts` (:37/:39-41). It passes all three new files and `fr825-bulk-lock.test.ts`; only my probe kills it (a directory path makes `rm` throw).
- **Why it matters:** a removal that throws after the store has committed (EACCES, or a file another program holds open on Windows) would fail an item that is in fact stored. The capture would answer as failed after its source was saved.
- **Fix:** one test where the removal fails (for example a path that `rm` refuses, or a mocked `fsp.rm`): the import or capture answers as before, and nothing is unhandled.

**m2. The helper treats a directory differently in its two modes** (`stored-copies.ts:36-38`).
- Plain mode: `fsp.rm(real, { force: true })` on a directory fails, and nothing is removed.
- While a destruction runs in the project: `shredPath(real)` walks the directory and removes all of it, other items' files included. Probe H1: `subDirAfterDestroying: false, otherItem: false`.
- Mutation c (`within` inclusive, so the work folder itself counts as inside) also survives every test.
- **Not reachable through the doors:**
  - Bulk passes only paths that `prepareFiles` and `revalidate` saw as regular files (`run.ts:1788`, `:2088`).
  - The capture passes the worker's media and snapshot files and `r.files`.
- **Fix:** skip a real path whose `lstat` is not a regular file. One line; it kills mutation c too.

**m3. The note changes for a later item that names an already-stored work-folder file.**
- At d7bc7aa that item got "same file as another item in this batch" (`fileOwners`, `run.ts:1806-1810`).
- Now `stat` finds nothing first, and it gets "attached file no longer present" (reason `missing`, `run.ts:1788`).
- **How I know:** probe B1 at head, and with the two Bulk removals taken out.
- **Not reachable through today's adapters:**
  - Each archive entry is its own item (`scan.ts:380-385`).
  - Each Zotero Web attachment has one parent (`zotero-web.ts:1125`).
  - Zotero-local, Calibre and folder files lie outside the work folder.
- **Fix if wanted:** check `fileOwners` before the `stat`.

**m4. The edit's registration on the recording, for an edit OF an edit, is not pinned.**
- Mutation g registers on `input.basedOn ?? parents[0]`, the transcript asset. It passes `fr837-working-copies.test.ts`.
- Under it, my probe E4 shows an edit of an edit being STORED while its recording's destruction was held before its change.
- At head the code is right: E4 is refused, and the parents are inherited from the base version (`transcript-segments.ts:392`).
- **Fix:** add E4 as a test.

**m5. The edit's catch, which maps a store that failed because of the cut to `DestructionInProgressError`, is not tested** (`transcript-segments.ts:462-465`).
- Mutation o (the catch removed) survives.
- **Effect:** an edit whose folder is moved aside DURING its store, so the store reads ENOENT, would answer a generic 500 instead of the 409 words.

**m6. NEEDS A RULING (wording only): an edit cut by a destruction that then FAILS.**
- **What happens:** the edit answers `DestructionInProgressError`. The service turns that into "The file this would be made from is no longer there." But the recording IS still there, and the edit was not stored (probe E5: `destroyFailed: true`, the recording stored, `transcripts: 0`; the folders were cleaned up a moment after the edit ended).
- **Comparison:** the OCR item it is modelled on becomes PENDING and is offered again. The edit is the person's typed work and is not offered again.
- **Options:**
  - accept the ruled words (no new sentence);
  - or, after a destruction that failed, answer with an existing retry word.
- **Recommendation:** accept, provided the edit screen keeps the typed text after a 409. I did not check the screen.

**m7. `shredPath` stops at its first failure** (`fs/shred.ts:56-64`).
- **Effect:** in a set-aside folder that a sweep overwrites, the files after a failing one are unlinked by the fallback WITHOUT being overwritten. Probe S1: `partA` failed, and `partB` was unlinked with its bytes intact behind a hard link.
- Ruling 3 accepts a plain removal after a failed overwrite, so this is not a breach. It is cheap to improve: overwrite file by file, carry on past a failure, then remove.
- This is the behaviour FR-834's `destroyAside` already has.

### Not findings (probed, held)
- **Ruling 1d, the helper called directly** (probes H1, H2, U1). These were all left alone:
  - a `..` path into a neighbour capture;
  - the work folder given as a path, and `.tmp` given as a path;
  - a path in another letter case (on this Linux disk it does not resolve, so it is skipped);
  - a work folder that is a symbolic link out of `.tmp` (the person's file was untouched);
  - a work folder that is the lock's placeholder file (nothing recreated, the placeholder kept, nothing thrown).
- **Hard links:** a work-folder file that is a hard link to a person's file IS zeroed while a destruction runs (probe H2). Nothing in the app puts a hard link into a work folder:
  - no `link()` in import, capture or the worker client;
  - ZIP extraction refuses link entries (`scan.ts:13`);
  - the worker writes and publishes copies or renames.
- **"Link in place" asked for an archive** (probe B2): the entries are copied (`run.ts:1832`, `!fromArchive`), the copy is removed after the store, and nothing is linked. Linking from `.tmp` is refused by the store anyway (`sources.ts:620`).
- **The library root in another spelling** (H3): a trailing slash and `..` match; a symbolic link to the library does not (`resolve`, not realpath). Both sides use `repoLibrary(repo).root` from the same Repo, so this is not reachable. It is the same as FR-834's `covers`.
- **The sweeps** (S1, S4):
  - A symbolic link with a set-aside name that points to a person's folder: only the link is removed, and the folder and its file are intact.
  - A set-aside folder holding a link that leads out: only the link goes.
  - A regular file with a set-aside name: it is overwritten, then removed.
  - `resumePending`'s sweep DURING a destruction's wait does not touch the set-aside folder of an edit that is still held (it is in `activeTemp`). The folder's bytes were intact during the wait and zeroed after the destruction returned.
  - Names (S2): these do not match: one uuid, three uuids, upper-case hex, a suffix after the second uuid, `worker-ocr-<uuid>`, `worker-export-<uuid>-<uuid>`, `capture-`/`batch-<uuid>-<uuid>`, `worker-ocr-ocr-…`. Every job id is a `randomUUID()` (`worker-client.ts:407`, `apps/library-service/src/transcriptions.ts:155`).
- **A 200 MB set-aside folder at the open** (S3): the open took 298 ms against 10 ms for a plain one on this machine's /tmp, and the open waits for it. On a spinning disk or a slow SSD it would take longer; this is ruled behaviour.
- **The edit:**
  - E1: an edit in another project during a destruction is stored.
  - E2: a store that throws still calls `leave()`, and a later destruction of the recording took 21 ms. Mutation h showed that a registration left behind would cost every later destruction of that recording about 4 s.
  - E3: after a destruction that failed, an edit is allowed and stored.
  - Compared with the OCR item line by line (`ocr.ts:240-300`): the order is the same (register, then `activeTemp`, then the folder, then the seam, then the abort check, then the store, then the `finally`), apart from the ruled differences (throw instead of PENDING, and an optional `inputAsset` when the version has no parent).
- No unhandled rejection or uncaught exception in any probe: every probe listens for both and asserts the list is empty.

## Point 3: the steps that run after a removal

| place | step after the removal | reads the removed file? | how shown |
|---|---|---|---|
| Bulk | text recognition (`this.ocr`, then `queueOcr`) | no: the OCR item reads the stored asset (`ocr.ts:238`) | reading; bulk.test OCR cases pass |
| Bulk | viewing copy (`startProxies`) | no: `proxies.ts:316` reads the stored asset | reading; zotero-web R83 cases and bulk-copies Z1 (a located photo) pass |
| Bulk | location data | read BEFORE the store (`planProxies` :1886; `notePending` inside the change) | reading |
| Bulk | "Transcribe audio and video" | no such step in Bulk Import (grep `transcri` in run.ts) | grep |
| Bulk | recheck or hash after the store | none: `revalidate` and `sha256File` run before; dedupe uses the stored assets' hashes (`dedupe.add(sf)`) | reading |
| Bulk | report: counts, file counts, notes | computed inside the change, before the removal (`fileCounts`, `withNotes`) | reading; bulk.test passes |
| Bulk | undo of an import; review queue later choices (keep both / merge / replace) | library paths only (`review.ts:201`; undo.ts has no work-folder path) | reading; bulk.test "merge undo…" and the review cases pass |
| Bulk | resume after a crash, a lock and unlock, an abandon | the work folder is emptied and the archive unpacked again (`ensureWorkDir`); journaled items are skipped | bulk-abandon (50), fr825-bulk-lock (6), disk-full (21) pass |
| Bulk | one file used by two items | the second item already lost it at d7bc7aa (`fileOwners`); now the note differs (m3) | probe B1 at head and at base behaviour |
| Bulk | two archive entries with the same bytes | the second is a duplicate (not stored, not removed) | probe B2: created 2 (needs review), duplicates 1 |
| Bulk | an item not stored (duplicate, refused, failed) | not removed (see answer 1) | reading; probe B1 |
| Bulk | Zotero Web group: a shared child; the store retried; earlier items when a later one fails | a child has one parent; a refused group removes nothing and is retried item by item, each item removing its own; one change, so no partial group | reading `zotero-web.ts:1125`, `sources.ts:508`; zotero-web.test (99) passes |
| capture | thumbnail, stripped snapshot, comments | stored in the same `createSourcePreAuthorized`; nothing reads them after | reading; link-capture (70), C1 pass |
| capture | captions | each read only as its own store's `fromPath` (:641); removed after its own store | mutation q (removed before their store) is killed by C1, C3 and link-capture "captures a YouTube video" |
| capture | the capture's own transcription | reads the STORED media (`link-capture.ts:428`), not the folder | reading; C1/C2 |
| capture | notes reported | built from errors, not files | reading |
| capture | profile capture's loop | one `capture-<uuid>` per item; the listing, snapshot and edit each have their own folder | reading; profile-capture (69) passes |
| capture | lock, then a run again after the unlock | link-capture-locked (3) passes; the helper on a placeholder does nothing (H2) | run; probe |
| capture | "already in the library" or a refresh | duplicate: nothing stored, nothing removed; refresh: the helper is not used, and `done()` follows at once (I1, last part) | reading |
| capture | command line `transcribeSource` | its own folder; returns library paths | mutation p shows the path |
| edit | nothing after the store reads the file; the `finally` removes the folder | — | T4, transcript-segments (20), sealed (12) pass |

## Mutations (each alone, restored with `git checkout -- <file>`; mine, beyond the builder's)

| # | mutation | files run | result |
|---|---|---|---|
| a | `stored-copies.ts`: the file's realpath not taken (`real = p`) | working-copies, bulk-copies, capture-copies | **survived**. Could lose data only through a path that runs THROUGH a symbolic link to a folder inside `work` (`work/link/file`): the person's file behind it would be removed, or zeroed while a destruction runs. No caller passes such a path (Bulk passes real paths; the capture passes the worker's). A guard test with a directory link would kill it. |
| b | the work folder's realpath not taken | same | **survived**. Fails safe: a library reached through a symbolic link would remove nothing (copies stay, as at d7bc7aa). |
| c | `within` made inclusive (the work folder itself counts as inside) | same, plus my probe | **survived**. With m2: while a destruction runs, a caller passing the work folder would shred all of it. No caller does. |
| d | Bulk single store: the removal moved BEFORE the store | bulk-copies | **killed**: 8 failures (A1 by time-out at 30 s, the others by assertion or error) |
| e | the removal done before knowing the item is stored (before `revalidate`, so a failed item too) | bulk-copies | **killed**: 8 failures (A1 by time-out, the others by assertion) |
| f | the helper's catches dropped (outer `try/catch`, and `.catch` on the removal) | working-copies, bulk-copies, capture-copies, fr825-bulk-lock, my probe | **survived the builder's tests**; killed only by my probe H1/H4 (EISDIR thrown). A failed removal would fail an item that was stored (m1). |
| g | the edit registered on `input.basedOn ?? parents[0]` (the transcript asset) | working-copies, my probe | **survived the builder's tests**; killed by my E4 (assertion: an edit of an edit was STORED during the recording's destruction) (m4) |
| h | the edit's `leave()` dropped | working-copies, my probe | **killed**: T2 by time-out (its own wait helper, 15 s); my E2 by assertion (a later destruction waited 4039 ms) |
| j | the sweep overwrites EVERY stale entry (`isSetAsideName(...) \|\| true` in `removeStaleEntry`) | working-copies, txn-temp-sweep | **killed**: S1 ×2 (assertion) |
| k | the name test's `^`/`$` anchors dropped | working-copies, my probe | **survived**. Harmless: only stale names would be overwritten as well as removed; no name the app makes contains such a run. |
| l | the sweep's fallback `rm` made non-recursive | working-copies, txn-temp-sweep, worker-client | **killed**: S1 ×2, S2 ×2 (assertion) |
| m | `destroyingIn` compares the project but not the library | bulk-copies, capture-copies | **survived**. Harmless: project ids are uuids and one process holds one library. |
| o | the edit's catch mapping (cut during the store) removed | working-copies, my probe | **survived** (m5): a 500 instead of the 409 words in a narrow case |
| p | the capture's transcript removal moved before `storeTranscript` | capture-copies, link-capture | **killed**: C2 plus 2 link-capture tests (assertion, and ENOENT in the command line's `transcribeSource`) |
| q | the captions removed with the first store (before their own) | capture-copies, link-capture | **killed**: C1, C3, plus 1 link-capture test (assertion) |

## Point 8: what can still hold a readable copy under `.tmp` after a destruction has returned successfully

| place | what | how long | can a screen reach it? |
|---|---|---|---|
| Bulk merge or update (`run.ts` `mergeInner`/`updateInner`) | the stored work-folder file (an archive entry, a Zotero Web download) | to the archive's end, or to the batch's end | yes: Governance can destroy the added file while a batch or a Zotero sync runs (I1) |
| Link capture's raw tool output (`capture-<uuid>/`: the info JSON, the worker's raw comment lists) | not a byte copy of a stored file, but everything the stored stripped snapshot and comments hold, and more | to the end of `captureOne` (minutes with transcription) | yes, during a capture's transcription |
| Link capture `refresh()` | `refresh.platform-metadata.json` | milliseconds (`done()` follows) | practically no |
| The 1g window (ruled) | a stored copy between the commit and the removal | milliseconds | no (from a program, yes) |
| Export check copy `worker-export-<uuid>/check-…` (FR-841, ruled) | one decrypted located original | one metadata read | no (no door) |
| Browser capture `capture-<uuid>` (ruled) | screenshot, page HTML | seconds until its store | practically no |
| A set-aside folder whose overwrite failed after the change (R892, ruled), or one in place whose overwrite failed (ruled) | the job's folder | until the next sweep, which now overwrites the set-aside name (falling back to a plain removal, m7) | no |
| `holdPlace` at a lock (FR-825, ruled) | unlinked, not overwritten | — (gone, not readable by name) | no |
| A Bulk item NOT stored (a duplicate, a failure) | its unpacked or downloaded file | to the archive's or the batch's end | not a copy of a destroyed file (it was not stored) |
| `find-<id>` downloads, `batch-dry-<id>`, Zotero/Calibre database copies, `txn-*.orig`, `trash-*` | a held file, a dry run, metadata, JSON records, the change's own trash | short, or overwritten by the destruction | not raw originals of a destruction |

The system temporary folder: nothing in `packages/library/src` or `apps/library-service/src` writes there (`tmpdir()` appears only as a prefix list in `capture/snapshot.ts:80`).

## Runs (head 3954f45, each file alone in the foreground, `nice -n 10`, the package's own time-outs)

| file | result | slowest test |
|---|---|---|
| import/bulk/fr837-bulk-copies ×3 | 8/8 ×3 | Z1 630 / 560 ms; A1 624 ms |
| capture/fr837-capture-copies ×3 | 3/3 ×3 | C1 275 / 265 / 297 ms |
| fr837-working-copies ×3 | 10/10 ×3 | T1 137 ms; T2 122 ms; T1 93 ms |
| fr834-destroy-ends-jobs | 27 passed | "13. a job held in its finish step…" 4117 ms |
| fr834-review-fix | 25 passed | P7 7052 ms |
| fr825-worker-lock | 42 passed | 25c 5163 ms |
| import/bulk/fr825-bulk-lock | 6 passed | "5. the batch's work folder…" 501 ms |
| import/bulk/bulk | 134 passed | "keeps a batch tag and a batch collection…" 1938 ms |
| import/bulk/bulk-abandon | 50 passed | "a 200-item run leaves no abort listener…" 4755 ms |
| import/zotero-web | 99 passed | R83/R85 M5 635 ms |
| capture/link-capture | 70 passed, 1 skipped | I7/M5 495 ms |
| capture/profile-capture | 69 passed (file 97 s) | I1 3323 ms |
| transcript-segments | 20 passed | "fix 1 M6: 50,000 segments" 287 ms |
| transcript-segments-sealed | 12 passed | "text that is not ASCII…" 247 ms |
| repo/txn-temp-sweep | 11 passed | 116 ms |
| worker-client | 30 passed, 2 skipped | 1239 ms |
| retention | 23 passed | 212 ms |
| also: capture/link-capture-locked, import/bulk/disk-full, repo/txn-temp-sweep-unit | 3, 21, 2 passed | 79 ms, 555 ms, 11 ms |
| `pnpm --filter @ao/library typecheck`, `--filter @ao/library-service typecheck` | no errors | |

No test failed in any run at head, so nothing needed a rerun. The three new files were steady over three runs each.

**Point 1, "nothing else changed":**
- The diff touches 7 product files and adds 3 test files. Each product file is needed by a ruling.
- No test that existed at d7bc7aa changed.
- No new sentence a person reads; no new dependency.
- The lockfile, every `package.json` and `services/` are unchanged (`git diff --stat`).
- The removal writes no audit entry.
- Slowest times are in line with the builder's runs. I did not measure an import against d7bc7aa side by side.

## What I could not check
- **macOS and Windows:** letter case and Unicode form on APFS, `/private/var` realpaths, and a file held open on Windows when the removal runs (m1). The disk here is case-sensitive Linux, and the tests run as root, so a read-only folder or file cannot make `rm` or `open(r+)` fail.
- **A real media worker or a real yt-dlp:** the captures used the test fakes.
- **Whether the edit screen keeps the person's typed text** after the 409 of m6.
- **The overwrite's cost on a real SSD or spinning disk** (S3 measured /tmp here).
- **A destruction racing a store at the exact commit** (the 1g window, ruled): not probed.
- **The `updateInner` half of I1:** I showed the merge half by probe; the update half by reading only.

## Housekeeping
- Probes `packages/library/src/zz-fr837-rv-probe.test.ts` and `packages/library/src/import/bulk/zz-fr837-rv-bulk-probe.test.ts` were run, then removed by name.
- My scratch files are in my own folder `…/scratchpad/rv/` (the runner, the mutation helper, the JSON and log files of each run). Each was removed by name.
