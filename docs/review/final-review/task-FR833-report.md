# FR-833 report: a destruction clears the destroyed text from the search index

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-833`, branch `fr-833-index-destroyed-text`, base 56dbf89.
Commits (not pushed): 48900b5 (the fix and its tests), 800a2d5 (service test), then four test-only commits; head **364529c**.
Status: **DONE_WITH_CONCERNS**. Rulings 1–3 and 5–8 are built. Ruling 4 is built and measured, but one point is left open: the destruction makes no checkpoint (see NEEDS A RULING 1).

## What was built, per ruling

1. **A destroyed file is never text.** In `packages/library/src/index/load.ts:84`, the candidates now exclude `status === "destroyed"`. For each kind, the newest live candidate is still the one taken.
2. **Three answers, told apart.** `load.ts:72` adds `ExtractedText = {state:"read",text} | {state:"none"} | {state:"unreadable"}`. `readExtractedText` (load.ts:79–103) returns `read` if any kind was read, `unreadable` if a live text file exists but nothing was read (the file is missing or unreadable, or it is sealed and no key is at hand or decryption fails), and `none` if there is no live text file of any kind.
   How each answer reaches `putSource` (db.ts:314 is unchanged: `extractedText ?? old ?? ""`, so `undefined` still means "keep"):
   - `textToIndex` (load.ts:110) maps read → the text, none → `""` (cleared), unreadable → `undefined` (kept).
   - Callers:
     - `sink.ts:159`: the ordinary write path, `createIndexSink.indexSource`. An explicit `extractedText` still wins.
     - `sink.ts:52`: `indexUnlockedProject`, the protected TEMP path. The project's rows were purged first, so nothing is kept whatever the answer.
     - `rebuild.ts:313`: populate for plain projects. The file is new, so there is nothing to keep.
     - The other rebuild call, rebuild.ts:311 (protected, `withTemp:false`), passes no text and is unchanged.
3. **A destruction never keeps.** In `repo/destroy.ts:135`, the index hook (which runs after the commit and after the trash is shredded) passes an explicit text: `textAtDestruction(await readExtractedText(core.root, sf, keyOf(core, st)))`.
   - `textAtDestruction` (load.ts:116) gives read → the text, and otherwise `""`.
   - `keyOf` (destroy.ts:211) gives the project key, or null if the project was locked in the meantime. A sealed file is then unreadable, so the text becomes `""`.
4. **No destroyed text on disk.** New migration `packages/library/src/index/migrations/0004.sql` sets FTS5 `secure-delete` on `source_text` and `annotation_text`. The bundled SQLite is 3.53.2 (via better-sqlite3); it supports the option, and the dependency was not changed.
   - Measured: without `secure-delete`, the raw-bytes test fails even after `wal_checkpoint(TRUNCATE)` (mutation M8). FTS5 keeps the terms in its old segments.
   - With it, after a TRUNCATE checkpoint neither the Latin word nor the CJK word and its bigrams are in any byte of the db, -wal or -shm.
   - When this holds: **only after a `wal_checkpoint(TRUNCATE)`**, not when the destruction returns. Measured right after `destroyRaw` returns:
     - with a checkpoint before the destruction, the words are still in `library.sqlite` (old page images; the WAL holds the new pages);
     - without one, they are still in `-wal` (the earlier insert frames);
     - a PASSIVE checkpoint still leaves them in `-wal`.
   - The destruction makes no checkpoint, so this is NEEDS A RULING 1. The test makes the checkpoint itself, as R30's test does.
5. **Existing libraries are repaired once.** 0004.sql sets the mark with `INSERT OR IGNORE INTO meta … 'needsRebuild','destroyed-text' WHERE EXISTS (SELECT 1 FROM sources)`.
   - An existing mark (for example `annotations`) is kept.
   - An empty index is not marked; that covers a new library and a rebuild's temporary file.
   - The value is documented at rebuild.ts:55. It is not a "partial" mark.
   - The open (`openIndexChecked` reports `needsRebuild:"marked"`, then `rebuildIndexIfNeeded({force})`) does this in the service (state.ts:1028–1114) and in reconnect (reconnect.ts:908).
   - The rebuild writes a new file and renames it over the old one, removing the -wal and -shm. The old bytes are gone without needing ruling 4's remedy.
6. **Encrypted project.** The same sink path writes TEMP (`protected`) with the explicit text, and the TEMP row is replaced. R30's tests in index.test.ts pass unedited.
7. **Other holders of derived text:** see the table below.
8. **Nothing else changes.**
   - The keep case (c) at an ordinary edit: no existing test covered it, so I wrote a guard first; it passes on the base.
   - A destruction without "include derived files" still leaves the text found (guard).
   - No new sentence, no dependency, lockfile unchanged.

## Interface changes
- `readExtractedText` now returns `Promise<ExtractedText>` instead of `Promise<string|undefined>`. It is package-internal: no caller outside `index/` or `repo/destroy.ts`, and it is not exported from `index.ts`.
- New package-internal functions `textToIndex` and `textAtDestruction`.
- Semantics change: a re-index of a source with no live text file now clears its indexed text (ruling 2b).
- Index schema version 4.
- `repo/destroy.ts` now imports `../index/load.js` (repo.ts already imports index modules).

## Tests (all in `packages/library/src/index/destroyed-text.test.ts`, plus one in the service)
Every test was run against the base code: the four product files checked out at 56dbf89, 0004.sql removed, then restored. Result: **13 failed, 3 passed.** The 3 that passed are the guards.

| Test | On the base |
|---|---|
| OCR text: the rare word is gone, the title is still found | failed |
| Transcript (.vtt) | failed |
| Two originals; the newest text destroyed; the remaining text is indexed. Before, the index held only the newest OCR text ("skelvorn"); "brantlewick" was not findable | failed |
| (guard) A destruction without derived files | passed |
| (guard) Keep case (c): an ordinary edit while the live file is unreadable (a folder put in its place) | passed |
| Ruling 2b: an ordinary edit of a source whose text files are all destroyed (it was destroyed without an index) clears the stale words | failed |
| Ruling 3: at a destruction, another live text file is unreadable; the destroyed words are gone (and so are the unreadable one's words, until the next re-index) | failed |
| onlyDue with derived files | failed |
| Raw bytes, Latin and CJK (after a TRUNCATE checkpoint) | failed |
| secure-delete is set on both FTS tables | failed |
| Repair (ruling 5) | failed |
| 0004 marks a non-empty v3 index and leaves an empty one unmarked | failed |
| Encrypted: the words are gone | failed |
| Encrypted: two originals; the remaining sealed text is indexed | failed |
| Encrypted: ruling 3 with a sealed file that cannot be opened (its bytes overwritten) | failed |
| (guard) Crash, both ways (R26). It **passes on the base**: after a crash the change log is ahead of the index's stamps, so the next open rebuilds a fresh file, and the base's rebuild already drops a missing file's text. Marked guard | passed |
| Service (`apps/library-service/src/fieldwork-governance.test.ts`, "FR-833: …"): after `POST /retention/destroy` with `includeDerived`, `GET /projects/:id/sources?text=` returns total 0, and the title still finds the source | failed (with the base library code) |

How the repair test built the faulty state: by **writing the row the old code leaves**. It deletes the index, builds a new database from migrations 0001–0003 with schemaVersion 3, then calls `indexProject` and `indexSource(db, sfAfterDestruction, "<destroyed text>")` and `recordStamps`, so that the index is not stale. It then checks that the word is in the bytes and found by MATCH, opens the library as the service does, and checks that the word is not found and is in no byte of the three files. The next open then has nothing to rebuild.

## Existing tests changed (named)
- `index/index.test.ts`, "schema > uses WAL, records the latest schemaVersion…": "3" → "4" (two assertions).
- `index/index.test.ts`, "R161 (a): a migrated index stays marked…": schemaVersion "3" → "4".
- `index/index.test.ts`, "keeps extracted text across metadata re-indexing", renamed to "a metadata re-index clears extracted text that no live text file of the source holds (FR-833, R863 2 b)". It wrote text through the db API for a source with **no** text file and asserted that a metadata edit keeps it. Ruling 2b says that text is cleared, so the assertion is flipped and a title check was added. No production path indexes text without a file; I checked every `indexSource(` call. See NEEDS A RULING 2.

## Ruling 7: what else holds derived text

| What | file:line | Can it outlive a destruction? |
|---|---|---|
| `source_text.extracted_text` and `cjk_bigrams` (on disk, plain projects) | index/db.ts:311–319, migrations/0001.sql | Not after this fix (the live index is cleared). The bytes go only at a TRUNCATE checkpoint (NEEDS A RULING 1) |
| `temp.t_source_text` (memory, encrypted projects) | db.ts:165 | No (replaced by the same path) |
| `assets` / `t_assets` rows: path, sha256, bytes and mime of the destroyed assets | db.ts:415–420 | Yes, but this is not text: it is the same evidence source.json keeps (R92). Not changed |
| `source_hashes` | db.ts:372–379 | No: destroyed hashes are already excluded |
| `annotation_text` (the researcher's own words) | db.ts:327 | Not touched, as ruled. It does get secure-delete (an on-disk table holding library text) |
| `review_items.payload_json`, `jobs.payload_json` | db.ts:530; job-journal.ts:16 | Hold no OCR or transcript text (jobs: an error code at most) |
| `library.sqlite.corrupt-<time>` (an unreadable index kept aside) | index/rebuild.ts:417–420 | **Yes**: it can hold text from before a later destruction. NEEDS A RULING 3 |
| `library.sqlite.rebuild-*` leftovers | rebuild.ts:112–114 | Removed at the next rebuild. A crashed rebuild's leftover can hold the text until then |
| Old copies of the library left by a move (their library.sqlite) | move.ts:67 | Yes. They already hold the destroyed files themselves and are reported in the certificate (R379). Not changed |
| The service's memory: search results and snippets | routes/sources.ts:185 | None: search returns no snippets, nothing is cached, and each request reads the index |
| Serving an asset's content (one decrypted chunk per open handle) | asset-content.ts:162 | Lasts as long as the open stream; a playing stream ends at the destruction (governance.ts route, `media.endDestroyed`) |
| UI | packages/ui | No module-level text cache found (TranscriptViewer keeps only language names). Component state while a transcript is open was not examined further |

## Mutations (each applied alone, run against destroyed-text.test.ts, restored with `git checkout -- <file>`)

| # | Mutation | Caught by |
|---|---|---|
| M1 | load.ts: destroyed assets counted again | 2 tests (two originals, plain and encrypted) |
| M2 | load.ts: case (b) answers "unreadable" | ruling 2b test |
| M3 | textToIndex: none → undefined (keep) | ruling 2b test |
| M4 | destroy.ts: no explicit text (`indexSource(sf)`) | ruling 3 test |
| M5 | textAtDestruction behaves like textToIndex | ruling 3 test |
| M6 | explicit text read before the destroy, with destroyed status ignored (stale bytes) | 8 tests |
| M7 | 0004: rebuild mark removed | 2 repair tests |
| M8 | 0004: no secure-delete on source_text | raw-bytes test and config test |
| M9 | 0004: no secure-delete on annotation_text | config test |
| M10 | db.ts: CJK bigrams taken from the old text (not recomputed) | raw-bytes/CJK test |
| M11 | destroy.ts: encrypted projects get no explicit text | encrypted ruling 3 test |
| M12 | destroy.ts `keyOf` always null | encrypted two-originals test |
| M13 | load.ts: `live` not set (unreadable becomes none) | guard (c) |
| M14 | db.ts: keep removed (`extractedText ?? ""`) | guard (c) |
| M15 | 0004: mark without `WHERE EXISTS` | empty-index test |
| M16 | sink.ts: case (c) → undefined, but (b) also → undefined | ruling 2b test |
| M17 | sink.ts: the encrypted TEMP schema skipped (`withTemp:false`) | 3 encrypted tests |

## NEEDS A RULING
1. **Checkpoint (ruling 4).**
   - The ruling: nothing of the destroyed text in any byte "after the destruction's change has returned"; if a checkpoint is needed and the destruction makes none, stop and ask.
   - Found: nothing in the destruction or the index makes a checkpoint (`checkpointTruncate`, db.ts:91, is used only by rebuild and move). Measured right after `destroyRaw` returns, the words are still in `library.sqlite` or `-wal` (figures above). Only `wal_checkpoint(TRUNCATE)` removes them; PASSIVE does not.
   - Options:
     - (a) After a destruction's index hook, run `checkpointTruncate` on the index connection: a destruction-only hook in destroy.ts, or an IndexSink method such as `flush()`. A busy reader can make it fail, so decide whether that is an error or a retry.
     - (b) Accept "at the next checkpoint or close" (SQLite checkpoints and deletes the WAL when the last connection closes).
     - (c) `PRAGMA wal_checkpoint(TRUNCATE)` after every index write (costly).
   - Recommendation: (a), with the failure recorded in `indexErrors` and retried at close.
2. **Existing test "keeps extracted text across metadata re-indexing"** asserted the opposite of ruling 2b, for a source with no text file. I flipped it, renamed it and named it here. Please confirm that the flip is intended.
3. **`library.sqlite.corrupt-<time>` copies** (rebuild.ts:417) can keep destroyed text indefinitely, and so can a crashed rebuild's `library.sqlite.rebuild-*` file until the next rebuild. Not built. Options: shred the corrupt copies at a destruction; list them in the certificate; leave them as they are. Recommendation: list them in the certificate, as old copies are listed.
4. **Sentence shown during the one-time rebuild.** No new sentence was added, but the existing ones are about annotations: "The search index is being rebuilt: annotations become searchable when it finishes." (packages/ui/src/components/SourceTable.tsx:71–74), shown while the rebuild runs. If it does not complete: "Annotations are not searchable yet: this library's search index needs rebuilding…" (:75–79). Both are inaccurate for this rebuild, and changing them needs a ruling.

## Runs (each alone, in the foreground, `nice -n 10`)
- `src/index/destroyed-text.test.ts`: 16 passed, three times in a row (5.3 s, 5.0 s, 5.8 s): steady.
- `src/index/index.test.ts`: 60 passed. `src/index/annotations-cap.test.ts`: 6 passed. `src/index/rebuild-interrupted.test.ts`: 13 passed.
- `src/retention.test.ts`: 23 passed. `src/retention-closing.test.ts`: 10 passed.
- OCR text and transcript storage: `src/transcription-jobs.test.ts` 15 passed; `src/transcript-segments.test.ts` 20 passed; `src/transcript-segments-sealed.test.ts` 12 passed; `src/service-support.test.ts` 31 passed; `src/untranscribed.test.ts` 3 passed.
- Encrypted index: R30's tests are in index.test.ts (passed, unedited). `src/repo/lock-mid-read.test.ts` (44 rows) **did not finish in 560 s** on this loaded machine.
  - My first run of it went past the tool's 600 s limit and was moved to the background. I stopped it at once (TaskStop), and no process of mine is left.
  - Run alone: its `rebuildIndex` and `indexUnlockedProject` rows passed (2 of 2), and its first row passed.
  - The whole file was not completed.
- Service: `src/fieldwork-governance.test.ts` 31 passed; `src/server.test.ts` 167 passed, 2 failed (the known citation tests that need `pnpm fetch-csl`), 1 skipped.
- `pnpm --filter @ao/library typecheck`: clean. `pnpm --filter @ao/library-service typecheck`: clean.
- `git status --short`: empty. The scratch files I made (`dt.bak`, `mutate.py`) are in my own session scratchpad, not in a shared folder.

## Follow-up (Ruling R868)

Commits: 1c0c783 (the library), ea6c0b0 (the service), dd655a5 (a test only). Head **dd655a5**; not pushed; `git status --short` is empty.

### 1. The checkpoint

**a. After a destruction's re-index.** A new optional `IndexSink.checkpointLog()` (repo/state.ts:52) empties the index's log. Sinks without a database simply do not have it.
- `createIndexSink` implements it at sink.ts:187. It uses `checkpointTruncateRetrying` (db.ts:118): TRUNCATE, at most 3 tries 200 ms apart. It never throws; when it fails, the checkpoint is owed.
- The wait between tries can be injected through `createIndexSink(..., { sleep })` (sink.ts:132); by default it is a timer.
- destroy.ts:140–144 adds one last index hook after the per-source re-index. The hook runs the test seam `maybeCrash("before-index-checkpoint")` (a new CrashPoint, seams.ts:15; inert unless a test sets `seams.crashAt`, like its neighbours), then calls `sink.checkpointLog?.()`.

**b. At close and at open.**
- Close: `IndexHandle.close()` (db.ts:61) makes a TRUNCATE checkpoint before it closes the connection. The service's library close reaches it through `s.index?.close()` (state.ts:1753).
- Open: every writable open, `openIndexAt` (db.ts:97–103), makes one TRUNCATE checkpoint after the migrations and before the index is used. This also covers `IndexHandle` construction and reopen, `openIndexChecked`, and a rebuild's new file.
- If the checkpoint is busy or fails, at the open or at the close, the error is caught and nothing more happens: the open goes on, and the next close or open tries again.

**c. Tests** (in destroyed-text.test.ts). Each failed before the fix (run on 364529c):
- The raw-bytes test no longer makes a checkpoint itself (and makes none before the destruction either). Right after `destroyRaw` returns, the Latin word, the CJK word and its bigrams are in no byte of the three files. It failed on 364529c.
- "Busy once": a reader holds a read transaction and ends it during the first wait. The destruction succeeds, `indexErrors` is empty, there was one wait of 200 ms, and the bytes are gone at once.
- "Busy throughout": the destruction succeeds and is certified, `indexErrors` is empty, and there were waits of [200, 200] (three tries). The words are still in the bytes (the checkpoint is owed). After the reader ends its transaction (its connection stays open, so ours is not the last close), `handle.close()` removes them.
- A crash between the destruction and its checkpoint (the seam):
  - the db and -wal files are put back exactly as the "dead" process left them, and the words are in them;
  - after `openIndexChecked`, the words are in no byte.

### 2. The flipped test
Kept as renamed. The ruling confirms it.

### 3. The index's kept-aside copies

**Can a rebuild run during a destruction in the service? Yes.**
- The destroy route only calls `requireWritable()` (state.ts:988); `destroyRaw` holds only that project's maintenance hold.
- The rebuild runs in the background through `startIndexRebuild` (state.ts:1166), and nothing blocks the two from overlapping.

**How a running rebuild's file is told apart.** `rebuildOnce` registers its new file in a process-wide set, `RUNNING_REBUILDS` (rebuild.ts:55), at :150, and removes it in a `finally` at :217. `shredIndexCopies` (rebuild.ts:63) skips any `library.sqlite.rebuild-*` file whose base name (without -wal, -shm or -journal) is in the set.

**What shredIndexCopies does.** It overwrites and removes (`shredPath`) every `library.sqlite.corrupt-*` file and every unowned `library.sqlite.rebuild-*` file. destroy.ts:172 calls it after the change has committed, for every destruction. The certificate and the audit entry are unchanged.

**What the index holds when the running rebuild finishes.**
- The pass that was running read the sources before the destruction, so its new file holds the destroyed text.
- That file still becomes `library.sqlite` when the pass ends.
- `rebuildIndexIfNeeded` then finds the index stale (the destruction's change is newer than the stamps of that pass) and builds again. The second file replaces the first, so the words are neither found nor in the bytes.
- The test shows this with a destruction made inside `beforeComplete`.

**A removal that fails** is caught and **left unrecorded**. Nothing existing fits:
- `repo.indexErrors` would make Find and acquire report the index as "needs-rebuild" (state.ts:1997);
- `integrityWarnings` would need a new kind and a new sentence.

The file is tried again at the next destruction (and a rebuild leftover is also removed at the next rebuild).

**Tests**, each failed before the fix:
- With and without derived files:
  - the corrupt copy and the rebuild leftover (with its -wal) are gone, and none of the remaining `library.sqlite*` files holds the word;
  - a hard link to the corrupt copy, kept outside the library, now reads as zeros, which proves an overwrite rather than a plain removal;
  - the neighbours are untouched: `library.sqlite.backup`, `notes-library.sqlite.corrupt-x`, every other name in the library root, and the live `library.sqlite`, `-wal` and `-shm`.
- A rebuild running during the destruction keeps its own file, finishes, builds again, and the index holds no destroyed word.

### 4. The sentences during the one-time rebuild
Today's code showed a sentence for this mark.
- `search()` returned `incomplete: true` for any mark (search.ts:159 on the base). Together with the "rebuilding" state, the UI then showed "The search index is being rebuilt: annotations become searchable when it finishes." (SourceTable.tsx:71–74).
- A failed rebuild at open also showed the existing failure sentence (state.ts, the catch of `rebuildIndex`).

Fixed:
- search.ts:164: the `destroyed-text` mark is not "incomplete". Other marks (annotations, missing, unreadable, stale, forced) behave as before.
- `indexIsPartial` never counted this mark as partial.
- state.ts:1148–1156: the rebuild that an open starts (`atOpen`, passed only from state.ts:1096) fails silently when the mark is still `destroyed-text`. The status is cleared, no event is sent, the failure goes to the log through `errorLogFields` (log-fields.test.ts passes), and the mark stays. A rebuild the person asked for still reports its failure.
- No sentence was changed or added.

Tests:
- Engine (destroyed-text.test.ts): with the `destroyed-text` mark, search has no `incomplete`; with `annotations`, it has, as before. Neither is partial.
- Service (open-library.test.ts): during and after the rebuild, the open status is `{state:"rebuilding",done:0,total:0}` (no partial), search works and has no `incomplete`. It failed with search.ts at 364529c.
- Service: a failed rebuild at open leaves no status and no `ok:false` event; the mark stays, and the next open rebuilds and clears it. It failed before the state.ts change.
- The existing annotations-mark test (R161) still passes: incomplete while rebuilding.

### 5. lock-mid-read
Only its two index rows were run: `rebuildIndex — index/rebuild.ts:83` and `indexUnlockedProject — index/sink.ts:18`. Both passed.

### Mutations (each alone, restored with `git checkout -- <file>`)

| # | Mutation | Caught by |
|---|---|---|
| F1 | PASSIVE checkpoint instead of TRUNCATE | raw bytes; busy once; busy throughout |
| F2 | no retry (one try) | busy once; busy throughout |
| F3 | no checkpoint at open | crash test |
| F4 | no checkpoint at close | busy throughout |
| F5 | a busy checkpoint fails the destruction (throws) | busy throughout (`indexErrors` not empty) |
| F6 | plain removal instead of overwrite | both kept-aside tests (the hard link is not zeros) |
| F7 | kept-aside copies removed only with derived files | the "without" test |
| F8 | every `library.sqlite.*` removed (the `.backup` neighbour) | both kept-aside tests |
| F9 | the live `library.sqlite-wal` removed too | 4 tests |
| F10 | the running rebuild's own file not spared | the running-rebuild test |
| F11 | `destroyed-text` counted as incomplete again | engine mark test |
| F12 | failure at open not silent | service failure test |
| F13 | the destruction makes no checkpoint | 4 tests |

### Runs (each alone, in the foreground, `nice -n 10`, each under ten minutes)

| Run | Result |
|---|---|
| `src/index/destroyed-text.test.ts`, three times | 23/23 each time (9.5 s, 9.4 s, 9.4 s): steady |
| `src/index/index.test.ts` | 60 passed |
| `src/index/rebuild-interrupted.test.ts` | 13 passed |
| `src/retention.test.ts` | 23 passed |
| `src/retention-closing.test.ts` | 10 passed |
| lock-mid-read, index rows only | 2 passed |
| Service `src/fieldwork-governance.test.ts` | 31 passed |
| Service `src/open-library.test.ts` | 28 passed |
| Service `src/log-fields.test.ts` | 13 passed |
| `pnpm --filter @ao/library typecheck` | exit 0 |
| `pnpm --filter @ao/library-service typecheck` | exit 0 |

### For a further ruling
- A failed overwrite of a kept-aside copy is unrecorded (see 3).
- `RUNNING_REBUILDS` covers rebuilds in this process only. A rebuild in another process (for example, the CLI's rebuild-index on a library the app has open) is not protected, but the library lock should prevent that case.
- `IndexHandle.close()` now always makes a TRUNCATE checkpoint. If another connection is reading, this can wait up to the connection's 1 s busy timeout.
- While the index is rebuilt for this mark, the library state still says `{state:"rebuilding"}`. Any interface indicator other than the two sentences (for example, a status line) was not examined.

## Second follow-up (Ruling R871)

Commits: 580c4f7 (the fix and its tests) and d2ddc76 (a test seam plus a sharper other-order test). Head **d2ddc76**; not pushed; `git status --short` is empty.

### What was built
- **The registry.** It is now a map (rebuild.ts:64): each running pass's new file → `{ root, overtaken, swapping? }`.
- **The mark.** `markRebuildsOvertaken(root)` (rebuild.ts:77) marks every pass of that library that has not yet claimed its swap.
  - destroy.ts:115 calls it through `tx.onCommit`. Commit hooks run synchronously after the audit commit point and the anchor update, before any index hook (mutate.ts:608–611), so the mark is set before the destruction's own re-index.
  - destroy.ts:116 adds a first index hook, `rebuildSwapsSettled(root)` (rebuild.ts:87). It waits for any swap of this library that is under way.
- **The check at the end of a pass** (rebuild.ts:225–237), after `beforeRename`:
  - If the pass is overtaken, it shreds its new file with `shredPath` (and `-wal`, `-shm`, `-journal`) and returns `{ ...result, overtaken: true }`. This is a new optional field on `RebuildResult` (rebuild.ts:31).
  - The old index stays. `rebuildIndexIfNeeded` builds again because the live index still carries its mark, and `isIndexStale` is true while a mark is set. At the pass limit, the last result carries `overtaken` and the old index stays, still marked.
  - Otherwise, `running.swapping` is set in the same synchronous step as the check. It is resolved after the reopen (:237), or in the `finally` (:268) when a failed swap has reopened the old index.
- Two test seams, honoured only under NODE_ENV=test (R47): `rebuildSeams.onOvertaken` and `rebuildSeams.onSwapWait`.

### Why there is no gap
- The check of `overtaken` and the setting of `swapping` happen in one synchronous step (rebuild.ts:225–229).
- **A destruction whose commit hook ran before that step** has marked the pass. The pass destroys its file and never renames it, and the live index stays the old file, which that destruction's re-index (with its explicit text) and its checkpoint clear.
- **A destruction whose commit hook runs after that step** does not mark (the pass is swapping). Its first index hook waits for the swap to end, so its re-index and checkpoint write into the new file once it is in place, and the words go.
- In both orders the words are gone before `destroyRaw` returns, because the index hooks run inside the change, before it returns.
- There is no third case. A pass that started after the commit read the sources after the destruction.

### How long the overtaken file can hold the words
From the destruction's commit until the pass reaches its check: the rest of that pass's walk plus building its file (up to minutes in a large library). Then it is overwritten and removed. No rename ever gives it the index's name.

If the app quits in between, the file stays as a `library.sqlite.rebuild-*` leftover:
- it is shredded at the next destruction (R868 3);
- it is removed, by a plain `rm`, at the next rebuild's start (rebuild.ts, start of `rebuildOnce`; not changed).

### Tests (destroyed-text.test.ts)

**Existing running-rebuild test.** It gained checks right after the destruction: no word found and no byte. These **passed before the change**, because the live index at that moment is still the old file, which is already cleared. The fault shows only once the pass swaps its file in, so the new tests below cover it.

**New tests**, each failed on dd655a5 unless said otherwise:

| Test | Result on dd655a5 |
|---|---|
| A destruction inside pass 1's `beforeComplete`. The live index finds no word and holds no byte at every seam until the loop ends: complete-1, rename-1, complete-2, rename-2, closed-2 (bytes only, while closed). The seam order shows pass 1 never closed or renamed. The pass's file is gone and a hard link to it reads as zeros. A second pass ran, and the mark is cleared | failed: the word was found at pass 2's seams |
| The other order: the destruction commits during pass 1's swap, and the test holds `afterClose` until the destruction has committed and its re-index has asked about the swap. When `destroyRaw` returns (and after), no word is found, there is no byte, and `indexErrors` is empty | failed first on the missing seam (not the intended reason); mutations G6 and G7 show it catches the fault itself |
| Overtaken on every pass (3 sources, one destroyed per pass): 3 passes, `overtaken: true`, the old index in place with the mark `forced`, no rebuild file left, no destroyed word found or in the bytes, all titles still found | failed |
| A rebuild no destruction overtakes | `rebuild-interrupted.test.ts` (13) and `index.test.ts` (60) pass unedited |

### Mutations (each alone, restored with `git checkout -- <file>`)

| # | Mutation | Caught by |
|---|---|---|
| G1 | the mark is never set | 3 R871 tests |
| G2 | the mark is checked but the file is still put in place | inside-pass test; overtaken-every-pass test |
| G3 | the overtaken file is removed without being overwritten | inside-pass test (hard link) |
| G4 | the mark is set after the re-index | other-order test. It deadlocks to its time limit: the late mark never reaches the seam the test waits on. No test sets up a pass that checks between the re-index and a late mark |
| G5 | the mark is left set for the library, so every later pass is discarded | inside-pass test; repair test |
| G6 | the re-index does not wait for a swap under way | other-order test |
| G7 | the swap claimed after `afterClose` instead of with the check | other-order test (after the seam sharpening in d2ddc76) |

### Runs (each alone, in the foreground, `nice -n 10`)

| Run | Result |
|---|---|
| `src/index/destroyed-text.test.ts`, three times | 26/26 each time (11.3 s, 11.7 s, 16.8 s) |
| `src/index/index.test.ts` | 60 passed |
| `src/index/rebuild-interrupted.test.ts` | 13 passed |
| Service `src/open-library.test.ts` | 28 passed |
| `pnpm --filter @ao/library typecheck` | exit 0 |
| `pnpm --filter @ao/library-service typecheck` | exit 0 |

### Uncertain
- The overtaken file can hold the words until the pass's walk ends. It is never renamed into place.
- A leftover after a quit is removed without overwrite at the next rebuild (but is shredded at the next destruction).
