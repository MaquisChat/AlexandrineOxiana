# FR-837 — fix round after the adversarial review (Ruling R906): fixer's report

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-837`, branch `fr-837-working-copies`, base 3954f45.

**Head: 10d815f.** Not pushed. `git status --short` is empty.

| commit | what |
|---|---|
| 68108be | R906 1 (merge and update), R906 2 (Bulk door) |
| 7b09a79 | R906 2 (capture door), test only |
| 00122b7 | R906 3 (the helper: regular files only) |
| d455d16 | R906 5 (the edit), tests only |
| 10d815f | R906 7 (the sweep carries on past a failure) |

What changed in `3954f45..10d815f`:
- 3 product files: `import/bulk/run.ts` +4, `stored-copies.ts` +3/-1, `destroy-jobs.ts` +36/-11.
- 3 test files, insertions only.
- No other file. The lockfile, every `package.json` and `services/` are unchanged. There is no new dependency and no new sentence a person reads. The removal writes no audit entry.
- No model name appears outside the commit trailers.

Paths below are under `packages/library/src/`.

## Per ruling

### 1. (I1) A merge and an update remove their stored work-folder files once their change has gone through
- `import/bulk/run.ts:2456`: `await this.dropStored(v.inputs)` in `mergeInner`, right after `changeSource` returns.
- `import/bulk/run.ts:2660`: `await this.dropStored(inputs)` in `updateInner`, right after `changeSource` returns.
- When the change is refused or fails, `changeSource` throws and the removal is never reached.
- The early "unchanged" return of `updateInner` (:2552) comes before any change, so it removes nothing.

**What runs after the change, and why none of it reads the removed files:**

| place | step after the removal | reads the removed file? |
|---|---|---|
| `mergeInner` :2457 | `dedupe.add(out.sf)` (`dedupe.ts:159`) | No. It reads the in-memory SourceFile only (hashes, DOI, ISBN, title). |
| `mergeInner` :2458, `updateInner` :2661 | `startProxies(out.sf)` (:2319) | No. It enqueues the source id. The viewing copy reads the STORED asset (`proxies.ts:316`, as the review showed for a create). |
| both | `return out.entry` | No. The journal line, counts and notes are built inside the change (`changeSource` :2718-2733: `fileCounts`, `withNotes`), before the removal. |
| both | text recognition | Neither function queues OCR (only the create paths do, :2213/:2291). |
| both | location data | Read before the change (`planProxies` :2438/:2557; `pendingForAdded` inside the change). |
| callers | `item()` :1237-1238, the merge in `importItem` :1935, `recheck` :2138 then `createOneInner` :2252 or `flushInner` :2152-2153, `update` :1392 | No. Each only records the returned entry (`this.latest.set`). A merged item from `recheck` is not put in `group` (:2152-2158), so the group store never sees its `inputs`. |
| the scan | the next `yield` | No. The zip adapter's next entries are other files. The Zotero Web adapter does nothing with an item's files after its `yield` (`import/zotero-web.ts:1264-1278`, the loop goes on to the next item). |
| later | undo of the merge or update; review choices; resume | They use library paths only (the review's Point 3 rows; `review.ts:201`, `undo.ts`). A resume unpacks the archive again (`ensureWorkDir`) and skips journaled items. |

Files whose hash the source already had are not stored by `addFiles` (:2751), but they are removed too. This is harmless: nothing reads them later (review, option a).

**Tests** (`import/bulk/fr837-bulk-copies.test.ts`). The synthetic adapter `archiveOf` is kind `zip` with keys `<archive>!/<entry>`. It unpacks every entry into `batch-<id>/zip-1/`, as the zip adapter does, then notes which files exist each time the engine asks for the next item.
- **M1** (probe B1, merge half): an entry merged into an existing source by DOI. Its file is gone when the scan moves to the next entry; the next entry's file is still there; the stored asset is byte-identical to the entry. **Failed on 3954f45** by assertion (`merged.pdf: true`).
- **U1** (the update half): a Zotero Web attachment replaced in Zotero (FakeZotero `replaceFile`) and imported again, so the item is UPDATED.
  - The run is held at a later item's single store (a located photo, as in Z1). The FakeZotero stand-in lists the newest first, so the article is edited last to come first.
  - At the hold: the update's change has gone through (2 assets); the photo's own download is in `batch-<id>/zotero-web/`; nothing is under `zotero-web/<att>/`; no `.tmp` file holds the new file's mark.
  - At the end: `updated: 1`, and a stored asset is byte-identical to the new file.
  - **Failed on 3954f45** by assertion (`okafor.pdf` with the new mark still there).
  - The photo itself is then refused by the project's location rule ("This project hides locations…"). That is not part of what this test checks.
- **M2**: a merge whose change is refused. `governance.yaml` drops `manual_upload` after the unpack, before the item. The result is `merged: 0, failed: 1`, and the file still exists when the engine asks for the next item. It passes on 3954f45, where nothing removed it. **It fails under the mutation "removal moved before the change"** by assertion.
- **M3**: a merge while a destruction of another source of the project is held before its change. The entry's file is gone, and a hard link taken after the unpack reads zeros over its full length. **Failed on 3954f45** by assertion.

### 2. (m1) A removal that fails fails nothing (no product change)
- **F1** (Bulk, `fr837-bulk-copies.test.ts`): a test-only wrapper of `fs/promises` `rm` throws EACCES for every `batch-*/zip-*/*.pdf`.
  - Two batches of the same three-entry archive run in two projects, one with working removals and one with failing removals.
  - The results are equal: `{ state, counts, sha256 of all stored assets }`.
  - 3 removals failed, and nothing was left unhandled. The test listens for `unhandledRejection` and `uncaughtException` until it ends (`onTestFinished`).
- **F2** (capture, `capture/fr837-capture-copies.test.ts`, through the existing `fsHooks.beforeRm`): every `rm` of a file inside `capture-<uuid>/` rejects with EACCES. The folder's own end-of-capture removal is not affected.
  - Two captures run with transcription, in two projects.
  - The answers are equal: status, the same source, the same role/kind/sha256 of every stored asset, both transcripts. A capture that throws is caught and compared, so a throw fails by assertion.
  - Nothing was left unhandled.
- Both pass on 3954f45, as expected: no product change. **Mutation f** (both catches dropped) fails F1 and F2 by assertion.

### 3. (m2) The helper removes regular files only
- `stored-copies.ts:37-38`: after the real-path check, `if (!(await fsp.lstat(real).catch(() => null))?.isFile()) continue;`. This holds in both modes. The module comment now says "a regular file".
- Tests (`fr837-working-copies.test.ts`, describe "R906 3"). Each runs in plain mode and while a destruction of another source of the project is held before its change:
  - **H1**: a folder inside the work folder handed in. The other items' files in it are byte-identical. **The destroying case failed on 3954f45** (`[false, false]`). The plain case passed.
  - **H2**: the work folder itself handed in, both as a folder and as the empty file that holds its place at a lock. Both are untouched. It passed on 3954f45.
    - Mutation c (`within` inclusive) is caught by the placeholder half. Once the lstat check is in, a folder handed in is skipped whatever `within` says, so only a work folder that is a regular file reaches the removal under c.
    - The ruling asked for "the work folder itself"; the placeholder is the work folder's place held by a file (FR-825's `holdPlace`).
  - **H3**: `<work>/link/interview.mp3`, where `link` leads to a person's folder outside the library. The person's file is still there and byte-identical. It passed on 3954f45.
- No guard was built for H2 hard links, as ruled.

### 4. (m3) NOT BUILT: NEEDS A RULING (below)

### 5. (m4, m5, E3) The transcript edit: three tests, no product change needed
In `fr837-working-copies.test.ts`, describe "R906 5":
- **E4**: an edit OF an edit (`basedOn` the first version, whose parents are `[recording]`), while a destruction of the recording is held before its change.
  - It is refused with `DestructionInProgressError`; only the first version is stored; there is no `worker-edit-` folder.
  - It passed on 3954f45. **Mutation g fails it** by assertion: the edit was stored.
- **E5**: during the store (a spy on `addDerivedAsset`), a destruction of the recording is started. The spy waits until the edit's folder name is held, then calls the real store, which fails.
  - The store fails with **ENOTDIR**, not ENOENT: the held name is an empty file, so `<folder>/transcript.vtt` is "not a directory".
  - The edit answers `DestructionInProgressError`, and the store's own error is not one.
  - It passed on 3954f45. **Mutation o fails it** by assertion (the ENOTDIR error came out).
- **E3**: an edit held at its store seam is cut by a destruction whose change then fails (the seam waits for the cut, then throws).
  - The edit answers `DestructionInProgressError` and nothing is stored.
  - Saved again, the same edit is stored, and the recording is not destroyed.
  - No existing test pinned this (`addTranscriptVersion` is used only in `transcript-segments*.test.ts`, `service-support.test.ts` and this file). It passed on 3954f45.

### 6. (m6) Wording: no change made
E3 pins the second save.

### 7. (m7) The sweep's overwrite carries on past a failure
- `destroy-jobs.ts:314` `removeStaleEntry`: for a set-aside name, `overwriteEach(path)` (:320), then `rm(recursive, force)` as before. It never throws.
- `overwriteEach` walks by `lstat`. A folder is read and walked; a regular file is opened with `openForOverwrite` (`fs/shred.ts`, which honours `shredSeams.failFor`) and overwritten with `overwriteThrough`. A failure on one file is caught for that file only. Anything else, such as a symbolic link, is not touched, and it is removed as a link by the final `rm`.
- `shredPath` and `destroyAside` are unchanged.
- Tests (`fr837-working-copies.test.ts`, describe "R906 7", each for both sweeps):
  - **S3**: a stale set-aside folder holding `partA` and `partB`.
    - `shredSeams.failFor` fails the first file the walk tries, whichever it is, so the test does not depend on the disk's `readdir` order.
    - The other file's hard link reads zeros over its full length, and `.tmp` is empty.
    - **Failed on 3954f45** by assertion (`[false]`), in both sweeps.
  - **S4**: a set-aside folder holding a symbolic link to a person's file, and a symbolic link WITH a set-aside name to a person's folder. `.tmp` ends empty; the person's folder still holds only their file, byte-identical. It passed on 3954f45, where `shredPath` uses `lstat` too.

## Mutation table (each alone, restored with `git checkout -- <file>`)

| mutation | file run | failing tests | how |
|---|---|---|---|
| removal dropped from `mergeInner` | bulk-copies | M1, M3 | assertion |
| removal dropped from `updateInner` | bulk-copies | U1 | assertion |
| removal moved before the change in `mergeInner` | bulk-copies | M1, M2, M3 | assertion (M1/M3: `merged` 0, the merge's change failed reading the removed file) |
| f: both catches in `stored-copies.ts` dropped | capture-copies; bulk-copies | F2; F1 | assertion |
| the `lstat` check removed | working-copies | H1 (destroying) | assertion |
| c: `within` inclusive (`real === work \|\| within(...)`) | working-copies | H2 (plain), H2 (destroying) | assertion |
| a: the file's real path not taken (`real = p`) | working-copies | H3 (plain), H3 (destroying) | assertion |
| order of `fileOwners` and `stat` put back | — | not built (ruling 4) | — |
| g: the edit registered on `input.basedOn ?? parents[0]` | working-copies | E4 | assertion |
| o: the edit's catch mapping removed | working-copies | E5 | assertion |
| the sweep stops at its first failure (per-file catch removed, the walk's error swallowed once) | working-copies | S3 ×2 | assertion |
| the sweep's walk follows links (`stat` for `lstat`) | working-copies | S4 ×2 (the person's file read zeros) | assertion |

No mutation was caught only by a time-out.

## Lines changed in tests added in `d7bc7aa..3954f45`
None changed or removed. `git diff 3954f45 -- '*.test.ts'` has no `-` line. Insertions only:
- `import/bulk/fr837-bulk-copies.test.ts`:
  - after the `../../repo/repo.js` mock, a new hoisted `fsHooks` and a `vi.mock("node:fs/promises")` wrapper of `rm`. It passes through unless `fsHooks.rmFails` is set, which only F1 does.
  - new import lines (`beforeAll`, `onTestFinished`; the `ImportSourceAdapter`/`ScanItem` types; `referenceMetadata`; `FakeZotero`, `guardNetwork`);
  - the new describes at the end.
- `capture/fr837-capture-copies.test.ts`: one import line (`onTestFinished`) and the F2 describe at the end.
- `fr837-working-copies.test.ts`: new describes "R906 5" (before the 1d block), "R906 3" (before the sweeps block) and "R906 7" (at the end).

No test that existed at d7bc7aa was changed. No assertion was weakened.

## NEEDS A RULING

**Ruling 4 (m3): not built.** The ruling allows it only as a change of the order of the two checks and nothing else, and it is not that.
- In `prepareFiles` (`import/bulk/run.ts:1786-1810`), the steps run in this order:
  1. `stat` (:1787);
  2. the real path is worked out (`outside.check(f.path)` or `realpath`, :1794);
  3. the library check (:1798);
  4. the approval check (:1802);
  5. `fileOwners.get(real)` (:1806).
- `fileOwners` is keyed by that real path (:1817). Before the `stat` there is no real path to look it up by.
- Options:
  - (a) Also look up `fileOwners` by `resolve(f.path)` before the `stat`. That is a second key, and it misses when the library is reached through a symbolic link.
  - (b) Move the real-path step and the owner check above the `stat`. That changes the order of four steps and calls `outside.check` on a file that may be missing.
  - (c) Leave it and list it. Today no adapter names one work-folder file in two items (the review's m3: `scan.ts:380-385`, `zotero-web.ts:1125`).
- **Recommendation: (c).** If the old note matters, (b) is the faithful one, but it needs its own review.

## Runs (head 10d815f, each file alone in the foreground, `nice -n 10`, the package's own time-outs, no `--testTimeout`)

| file | result | slowest test |
|---|---|---|
| import/bulk/fr837-bulk-copies ×3 | 13/13 ×3 | A1 691 / 863 / 708 ms |
| capture/fr837-capture-copies ×3 | 4/4 ×3 | F2 408 / 473 / 426 ms |
| fr837-working-copies ×3 | 23/23 ×3 | E3 2095 / 2088 / 2084 ms |
| fr834-destroy-ends-jobs | 27 passed | "13. a job held in its finish step…" 4137 ms |
| fr834-review-fix | 25 passed | P7 7077 ms |
| fr825-worker-lock | 42 passed | 25c 5169 ms |
| import/bulk/fr825-bulk-lock | 6 passed | "5. the batch's work folder…" 559 ms |
| import/bulk/bulk | 134 passed | "keeps a batch tag and a batch collection…" 2040 ms |
| import/bulk/bulk-abandon | 50 passed | "a 200-item run leaves no abort listener…" 5046 ms |
| import/bulk/disk-full | 21 passed | "under the files' size plus the margin…" 709 ms |
| import/zotero-web | 99 passed | R83/R85 M5 681 ms |
| capture/link-capture | 70 passed, 1 skipped | C1 (fix round 1) 712 ms |
| capture/link-capture-locked | 3 passed | 113 ms |
| capture/profile-capture | 69 passed (file 106 s) | I1 3833 ms |
| transcript-segments | 20 passed | "the size cap holds…" 257 ms |
| transcript-segments-sealed | 12 passed | "text that is not ASCII…" 330 ms |
| repo/txn-temp-sweep | 11 passed | 137 ms |
| repo/txn-temp-sweep-unit | 2 passed | 13 ms |
| worker-client | 30 passed, 2 skipped | "rejects and kills the worker…" 1241 ms |
| retention | 23 passed | 342 ms |
| `pnpm --filter @ao/library typecheck` | exit 0 | |
| `pnpm --filter @ao/library-service typecheck` | exit 0 | |

- No test failed in any run, so nothing needed a rerun. The three fr837 files were steady over three runs each.
- No test took more than 10 s, a third of the 30 s time-out. The slowest new test is E3 at about 2.1 s: the failed destruction waits for the edit it cut.

## Housekeeping
- My scratch files are in my own folder: `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/fix/`. They are the mutation helper, the runners and the run logs. Nothing was written to a shared folder.
- No permission check refused a command.
