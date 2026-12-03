# FR-833 adversarial review (range 56dbf89..d2ddc76, worktree `fr-833`)

**Verdict: READY WITH FIXES.** 0 Critical, 1 Important, 5 Minor, 1 point NEEDS A RULING.

No hole was found that lets search find a destroyed word after `destroyRaw` has returned, and no destroyed-only word stayed in any `library.sqlite*` file in any of my probes. The one Important finding is an overtaken rebuild file that is removed WITHOUT being overwritten, when the pass is aborted or fails.

The worktree was left as found. `git status --short` is empty. My probe file was removed by its exact name; a copy is kept in my session scratchpad. The kg-join worktree was not changed: a script there wrote only into my scratchpad.

## Findings

### Important

**I1. An overtaken pass that is aborted or fails is removed by a plain `rm`, not overwritten.**
- Where: `packages/library/src/index/rebuild.ts:251`. The catch of `rebuildOnce` calls `await rmIndexFiles(tmp)` (plain `fsp.rm`, :139–141), whether or not `running.overtaken` is set.
- R871 says an overtaken pass's file "is destroyed by overwrite-then-unlink". That holds only when the pass reaches its check (:225–227). Any throw before that point skips it:
  - the abort when the library closes (`opts.signal`, :211/:213/:220, and in `populate`);
  - a locked refusal that restarts the pass (:165);
  - any other error.
- Probe: a destruction inside `beforeComplete`, then `abort()` (the library closing). The rebuild rejects and no `library.sqlite.rebuild-*` file is left. But a hard link to the pass's file, taken before, still holds the destroyed word (253,952 bytes, word present). With the overwrite, the link would read as zeros (compare the builder's own hard-link test of the overtaken branch).
- Realistic case: the one-time repair rebuild runs at the first open of a large library. A researcher destroys a withdrawn participant's data while it runs, then quits. The rebuild file, holding the destroyed text, is unlinked without being overwritten.
- Fix: in the catch, `shredPath` the `tmp` files when `running.overtaken` is set (or always). This is the same remedy the brief already rules for the leftover removal at :179–181.
- Test: my abort probe with the hard-link check. It fails today and passes with the fix.

### Minor

**M1. Mutation G4 is caught only by a deadlock, not by the fault.**
- G4: the mark is set after the re-index. The builder's "other order" test catches it only by timing out. My `orders` probes also pass under G4, because the destruction finishes inside a seam before the pass checks.
- I wrote a probe that does catch the fault. It wraps the index sink: once the destruction's explicit-text re-index has written, the sink holds the destruction until the pass has reached its check; the pass's `beforeRename` waits for that write.
  - Under G4: pass 1 swaps in its stale file. After `destroyRaw` returns, search finds the word (seams `c1,idx,wrote,r1,…`). The probe fails.
  - On d2ddc76 the probe passes: pass 1 is overtaken (`c1,idx,wrote,c2,gate-open,after-return:0,r2`).
- Recommend adding it. The code needs no change.

**M2. Three of my mutations survive the builder's tests; my probes kill two of them.**
- R8 (the corrupt prefix without its `-`, so `library.sqlite.corrupt` and `library.sqlite.corruptx` are shredded too) and R13 (`markRebuildsOvertaken` ignores the library root, so another library's pass in the same process is discarded) survive `destroyed-text.test.ts`. My near-names probe and my other-library probe kill them. Recommend adding both probes.
- R15 (no `swapped?.()` in the `finally`) survives everything. Effect: a swap that fails (the rename) leaves a waiting destruction hanging forever. This costs availability, not data. A test with a failing rename during a destruction's wait would cover it.

**M3. R20 (the destruction's checkpoint not awaited) survives.**
- The first TRUNCATE try is synchronous, so the bytes are usually gone at return. The retries would then land after `destroyRaw` has returned.
- The "busy once" test's injected `sleep` resolves too soon to tell the two apart. A sleep that resolves on a later macrotask would.

**M4. A FOLDER named `library.sqlite.corrupt-<x>` is shredded with its contents** (`rebuild.ts:304–312`; `shredPath` walks folders).
- The app never makes such a folder, so this is outside "nothing else" only in a corner case.
- Symbolic links are removed and not followed, as asked (`shred.ts`, lstat). Probe: links to an outside file and to the live index; both targets are intact.
- A HARD link named `library.sqlite.corrupt-1` that shares its inode with the live index would zero the live index. Only a hand-made link could do this. Possible guard: skip a file whose `nlink > 1`. The builder's test relies on a hard link to prove the overwrite; there the link is outside and the shredded name is the original, so the guard would need care.

**M5. A checkpoint owed while another process keeps reading can stay owed while the app runs.**
- In the service there is ONE connection per process: `IndexHandle` (`db.ts:46–76`). It is opened in `state.ts:1029` (service), `cli/session.ts:104`, and `reconnect.ts:908`; the rebuild's new file is the only other connection.
- So a busy reader can only be another process. The CLI is not one: while the app holds the library lock, the CLI opens read-only and opens no index (`library.ts:309–334`, `cli/session.ts:94–104`). That leaves external tools (an sqlite shell, a backup program).
- If such a reader holds a read transaction through the three tries, the words stay in `-wal`. They go at the next destruction, close or open, not on any timer and not at ordinary edits: a later write may restart the log, but it does not truncate it.
- This is within R868 as ruled. A cheap mend would be to retry an owed checkpoint at the sink's next write.

### NEEDS A RULING

**N1. The one-time repair unlinks the OLD index without overwriting it.**
- At the repair (and at any rebuild), `renameWithRetry(tmp, dest)` (`rebuild.ts:235`) replaces the old `library.sqlite`. The old inode, which in a library written before this version holds destroyed words, is freed without an overwrite. Its `-wal` and `-shm` are removed by plain `rm` (:233–234), but they are empty after the TRUNCATE at :230.
- Ruling 5 asks only about the bytes of the three files, and that holds: measured on a REAL older library, below. But it is the same class of leftover that R868 3 and R871 overwrite.
- Options:
  - (a) Accept: the rename is atomic and keeps the old index usable until the swap.
  - (b) When the mark is `destroyed-text`, keep a hard link to the old file across the rename, then `shredPath` it after the reopen.
  - (c) Overwrite the old file's pages in place before the swap.
- Recommendation: (b). It changes nothing for other rebuilds and keeps the atomic rename.

## Already ruled: observations asked for

- **A failed overwrite of a kept-aside copy is unrecorded.**
  - To notice it, a researcher would have to list the library folder and see `library.sqlite.corrupt-*` or `library.sqlite.rebuild-*` still there after a destruction.
  - No existing warning can carry it without a new sentence. The open's "library.sqlite could not be opened; it was kept as…" goes only to the log (`state.ts:1034`). The certificate's `oldCopiesNotDestroyed` is about move copies, and reusing it would change the certificate (R868 4 says it does not change).
- **Another process rebuilding while the app has the library open:** it cannot happen.
  - The library lock makes a second process read-only: `library.ts:316–334` (peekLock and acquireLock give `locked-by-other-device`).
  - The CLI then refuses write commands (`cli/session.ts:95–99`) and opens no index (:104), so its `rebuild-index` (`cli/commands/maintenance.ts:16`) cannot run.
  - A same-process double open is read-only too (`library.ts:311–314`).
- **The close's checkpoint can wait up to the 1 s busy time-out** (`db.ts:61–70`, `timeout: 1000` at :85). Confirmed. Within the process there is no second reader, so in practice it does not wait.
- **The leftover removal at the start of a rebuild:**
  - The plain removal is confirmed at `rebuild.ts:179–181` (`rmIndexFiles`, :139–141, `fsp.rm`). Probe: a hard link to a leftover still holds its word after a rebuild.
  - Other code that removes or renames such files:
    - `rebuild.ts:251`, the catch: plain `rm` of the pass's own file (I1);
    - `rebuild.ts:226`, the overtaken branch: `shredPath` (good);
    - `rebuild.ts:235`, the rename of `tmp` to `library.sqlite`;
    - `rebuild.ts:304–312`, `shredIndexCopies` (good);
    - `rebuild.ts:503`, the rename of an unreadable index to `.corrupt-<time>`.
  - Nothing else in `packages/` or `apps/` touches these names.
- **The R871 tests:** I applied G1, G2, G4, G6 and G7 again. All are killed: G1 by 3 tests, G2 by 2, G6 by 1, G7 by 1, and G4 by 1, only by a time-out (see M1).
  - My own orders, all green on d2ddc76:
    - two destructions in one pass: killed by G1;
    - a destruction during the SECOND pass (seams `c1,r1,c2,c3,r3`: pass 2 overtaken, pass 3 swapped): killed by G1;
    - another library's pass in the same process is not marked: killed by R13;
    - the G4 window (M1).
  - Real timing: 12 rebuild and destruction races with no seam, started 0 to 33 ms apart. None overtook a pass (the pass always finished first). Clean every time, but this provoked nothing; the case was not reached without a seam.

## 1. Search after a destruction (what I tried)

- **Routes.** The only route that reads the index is `GET /projects/:id/sources?text=` (`routes/sources.ts:185`, `search()` plus `waitingForReview`). The CLI has no search.
- **Confirmed by the builder's tests plus mine:**
  - a close and re-open;
  - a lock and unlock (encrypted; my probe);
  - a second destruction;
  - a rebuild by hand, before, during and after;
  - two originals, by `derivation.at`, either way round (destroyed assets are excluded before the newest is chosen; `load.ts:84–87`);
  - an edit right after (the builder's 2b test);
  - 50 sources destroyed in one call.
- **By reading the code** (each re-indexes from the committed `source.json`, which lists the destroyed assets as destroyed): annotations, tags, a move between projects and a merge (`sources.ts:687/840/880/980`, `annotations.ts:146`, `assets.ts:170/392`, `import-ops.ts:100`). Through `readExtractedText`, which never reads a destroyed asset, a destroyed text cannot come back. I did not run a merge or a merging import.
- **Transcripts.** A `.vtt` destroyed while its segments file is live: segments (`application/json`) are never candidates, so the index takes "none" and the text is cleared. The reverse (the `.vtt` live, the segments destroyed): the `.vtt` is read.
- **Other paths that remove a text.** No other path sets `status: "destroyed"` (`core/model/asset.ts:59`). Deleting a source removes its index rows (`removeSource`).

## 2. Callers of `readExtractedText`

| Caller | file:line | read | none | unreadable |
|---|---|---|---|---|
| Ordinary write (`createIndexSink.indexSource`), explicit text absent | `index/sink.ts:161` (`textToIndex`) | text | `""` (cleared) | `undefined` (kept) |
| Unlock of an encrypted project (`indexUnlockedProject`) | `index/sink.ts:52` | text | `""` | `undefined`, but the rows were purged first, so nothing is kept |
| Rebuild populate, plain projects | `index/rebuild.ts:397` | text | `""` | `undefined`, but the file is new, so nothing is kept |
| Rebuild populate, protected projects | `index/rebuild.ts:396` | not called (no text, `withTemp:false`) | | |
| Destruction's re-index | `repo/destroy.ts:142` (`textAtDestruction`) | text | `""` | `""` |

- **Can "unreadable" come from destroyed files alone?** No. `live` is set only by a non-destroyed candidate (`load.ts:84–86`). R1 (only the newest checked for destroyed) and R27 (the filter on transcripts only) are killed.
- **Can the destruction's hook pass `undefined`?** No. `textAtDestruction` returns a string.
- **If the project was locked between the change and the hook**, `keyOf` gives null (`destroy.ts:227–234`), so the sealed text gives `""`; the TEMP rows are purged at the lock anyway.
- **When the library is closing,** the hook's reads may fail. That gives `""` or an index error (`mutate.ts:611–616` catches it into `indexErrors`), never "keep".
- **When the OCR queue is writing another text at that moment:** the hook reads whatever is at the path. A half-written file gives partial text of a LIVE file, never destroyed words.
- **The keep case at an ordinary edit** (a missing file, a folder in its place, sealed without a key, a damaged header): all go through `readMaybe`/`decryptBytes` failing, which gives `live` with nothing read, then "unreadable" and keep. This is the same as 56dbf89. R2 ("none" for a sealed file without a key) survives, but is equivalent in practice: no ordinary edit runs on a locked project.

## 3. Bytes (plain project)

- SQLite 3.53.2 (better-sqlite3), `PRAGMA secure_delete = ON` (`db.ts:89`), and FTS5 `secure-delete` from `0004.sql`. The FTS5 tables have no `prefix=` option, so no prefix forms are stored.
- The words: Latin; Cyrillic (and its diacritic-folded form); CJK and each of its bigrams; a combining-mark word and a precomposed accented word (both raw and folded); a 391-character token. Searched in UTF-8 and UTF-16LE across EVERY file of the root whose name starts with `library.sqlite`.
- Result: none remained right after `destroyRaw` returned, with no checkpoint of mine. A word shared with a live text of another source stays found and in the bytes.
- A 2 MB text (filler tokens plus rare words), 50 sources indexed before and after, an FTS5 `optimize` in the middle, then 51 sources destroyed in one call: no rare word and no filler token left. This run took 65 s.
- The option is set:
  - on a new library's index (migrations on an empty file);
  - on a rebuild's new file (`openIndexAt(tmp)` runs 0004);
  - on an index restarted because it was missing or unreadable (`new IndexHandle` runs the migrations).
- Mutation R7 (secure-delete only when sources exist, so new and rebuilt files lack it) is killed by 10 tests.

## 4. The checkpoint

- After the hook: `destroy.ts:146–149`. At open: `db.ts:97–103`. At close: `db.ts:61–70`.
- It never runs inside a transaction: index hooks run one after another after the commit (`mutate.ts:611`), and better-sqlite3 holds no transaction across them. An error is caught: `checkpointTruncateRetrying` never throws.
- **Crash.** The builder's crash test covers the crash before the checkpoint (the next writable open truncates). A crash after the change but before the hook is mended by the staleness rebuild at the next open.
- **Read-only open.** There is no index at all (`state.ts:1028`, `cli/session.ts:104`), so the bytes stay until the next writable open. The words are not searchable meanwhile, since nothing searches.
- **Open with a large log.** The checkpoint copies the frames; it waits on no lock within the process.
- **Missing or unreadable index:** a new file; the copy kept aside is shredded at the next destruction.
- See M5 for a reader in another process.

## 5. Kept-aside copies

- Exact prefixes `library.sqlite.corrupt-` and `library.sqlite.rebuild-`.
- Near names are kept: `library.sqlite.corrupt`, `library.sqlite.corruptx`, a different case.
- Symbolic links are removed, not followed. A folder is shredded (M4).
- A running rebuild in the service: yes, it can overlap. That is handled by R871: the pass is overtaken and shredded.

## 6. The one-time repair (a real older library, built by the kg-join worktree)

- I checked first that `git diff 56dbf89 HEAD -- packages/library/src/index` is empty in kg-join.
- There: one source's OCR text destroyed with derived files. The old fault was shown: still found, and the word in `library.sqlite`.
- Opened with this branch:
  - the mark is `destroyed-text`, `needsRebuild` is "marked" and `partial` is false;
  - search is not `incomplete`, but STILL FINDS the word until the rebuild ends (expected; there is no sentence, as R868 5 rules);
  - after `rebuildIndexIfNeeded({force})`: not found; the live word is found; the mark is cleared; no Latin word or CJK bigram in any `library.sqlite*` file;
  - the second open has no mark and the staleness check rebuilds nothing.
- An aborted first rebuild leaves the mark (the words are still findable); the next open repairs it.
- **CLI.** It runs 0004 (the mark is set) but never rebuilds on its own and has no search. The app's next open repairs.
- **A read-only first open:** no index is opened and no migration runs, so nothing changes until a writable open.
- **Locked encrypted projects:** their rows on disk are manifest-level only (R30). The rebuild indexes them from `manifest.json` without keys, so no text is lost: the text was never on disk.
- Status in the service: the builder's `open-library` tests (28 passed) show no partial flag for this mark, and the `annotations` mark still shows incomplete. Mutation R10 (`destroyed-text` counted as partial) is killed, and so is R16 (quiet failure for any mark at open; 3 service tests).

## 7. Encrypted projects

- R30's tests in `index.test.ts` pass unedited (60 passed).
- My probe, with the destruction in the middle: no text byte (Latin or CJK) in the on-disk files before or after. After a lock and unlock, the destroyed word is not found and the live word is.
- Locked between the change and the hook: `keyOf` gives null, so `""` goes into the TEMP row, and the lock purges TEMP. At unlock, `indexUnlockedProject` never reads a destroyed asset.

## 8. Nothing else changed

- `index.test.ts`: exactly the three named changes. The version goes "3"→"4" three times (what migration 0004 asks), and the flipped test is confirmed by R868 3.
- The lockfile and the `package.json` files are unchanged. The `--stat` names the files the report names (plus `repo/seams.ts`, `repo/state.ts` and `search.ts`, which the follow-ups name).
- No new sentence a person reads: the log line in `state.ts:1153` is a log only.
- The seams are inert outside tests: `rebuildSeams` only under `NODE_ENV === "test"`, and `maybeCrash` only when `seams.crashAt` is set.
- **Rows for a source with no text, or with a readable text:** the same as at 56dbf89 by the code path (for "none" on a new row, `"" ?? …` gives the same `""` the base gave through `undefined ?? undefined ?? ""`). I did not compare the rows byte for byte.
- **A downgrade** (a v4 index opened by the old code): `migrate` skips everything at or below version 4. The old code honours the mark (it rebuilds and shows "incomplete" meanwhile), and its rebuilt file is v3 without secure-delete. Reopening it with the new code runs 0004 again. This is what 0002 and 0003 already meant: there is no downgrade guard.

## 9. Mutation table

Each mutation was applied alone, run against `src/index/destroyed-text.test.ts` (26 tests) unless noted, and restored with `git checkout`.

| # | Mutation | Result |
|---|---|---|
| R1 | only the newest candidate checked for destroyed | killed (2) |
| R2 | "none" when the live file is sealed and there is no key | survived, equivalent in practice (no ordinary edit on a locked project) |
| R3 | the hook reads the pre-change `cur` | killed (2) |
| R4c | the checkpoint before the re-index (none after) | killed (7) |
| R5 | retries use a PASSIVE checkpoint | killed (2) |
| R6 | the open's checkpoint only when a mark is set | killed (1, crash test) |
| R7 | `secure-delete` only when sources exist (new and rebuilt files lack it) | killed (10) |
| R8 | corrupt prefix without the `-` | survived; killed by my near-names probe |
| R10 | `destroyed-text` counted as partial | killed (1) |
| R13 | the overtaken mark ignores the library root | survived; killed by my other-library probe |
| R15 | no `swapped?.()` in the `finally` | survived (a failed swap would hang a destruction) |
| R16 | quiet failure at open for any mark (`open-library.test.ts`) | killed (3) |
| R20 | the destruction's checkpoint not awaited | survived (M3) |
| R27 | destroyed filter on transcripts only | killed (3) |
| R29 | ownership check without stripping `-wal`/`-shm` (the running pass's `-wal` shredded) | killed (1) |
| R34 | the mark in the first index hook instead of `onCommit` | survived, equivalent (anything before the re-index is enough; `rebuildSwapsSettled` covers a pass that checks in between) |
| R35 | close's checkpoint PASSIVE | killed (1) |
| R36 | kept-aside copies shredded only for several assets | killed (1) |
| R37 | the overtaken file removed without overwrite | killed (1) |
| R38 | "unreadable" for every source with nothing read | killed (1) |
| G1, G2, G6, G7 (builder's) | applied again | killed (3, 2, 1, 1) |
| G4 (builder's) | the mark after the re-index | killed only by a time-out; my G4-window probe kills it by the fault (M1) |

## Runs (each alone, in the foreground, `nice -n 10`)

| Run | Result |
|---|---|
| `destroyed-text.test.ts`, three times | 26/26 each time (about 11 s): steady |
| `index.test.ts` | 60 passed |
| `rebuild-interrupted.test.ts` | 13 passed |
| `annotations-cap.test.ts` | 6 passed |
| `retention.test.ts` | 23 passed |
| `retention-closing.test.ts` | 10 passed |
| `lock-mid-read.test.ts`, rows `-t "index/"` | 3 passed (41 skipped) |
| Service `fieldwork-governance.test.ts` | 31 passed |
| Service `open-library.test.ts` | 28 passed |
| Service `server.test.ts` | 167 passed, 2 failed (the known citation tests), 1 skipped |
| Typecheck, library and service | exit 0 |

## What I could not check
- A real-timing race in which a destruction's commit lands between a pass's check and its rename: none of 12 attempts reached it.
- A merge of two sources and an import that merges into a source were checked by reading the code, not by a run.
- The index rows were not compared byte for byte across the two commits (reasoned instead).
- The whole of `lock-mid-read.test.ts` (as the brief says).
- The UI beyond the two sentences.
