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
