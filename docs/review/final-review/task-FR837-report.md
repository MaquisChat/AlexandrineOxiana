# FR-837 — builder's report

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-837`, branch `fr-837-working-copies`, base d7bc7aa.
**Head: 4d0e5ec.** Commits: 3c963c3 (ruling 1 a/b/d/e, Bulk Import, the helper), 7183657 (1c, link capture), cd83635 (rulings 2, 3), 71d440c and 4d0e5ec (tests only). Not pushed. `git status --short` empty. No test that exists at d7bc7aa was changed. No new sentence, no new dependency; lockfile and Python worker untouched.

## Per ruling: what was built (file:line, packages/library/src)

**1. A store removes its own working copy at once.**
- `stored-copies.ts:31` `dropStoredCopies({ root, projectId, work, paths, assets })` (the one shared helper, 1e): resolves `<root>/.tmp` and `work` by realpath; does nothing unless `work` lies inside `.tmp` (:35); for each path, its realpath must lie strictly inside `work` (:38, rule 1d), otherwise it is skipped (a folder batch's file, a linked file, a symbolic link in the folder that leads out, a neighbour folder under `.tmp`). Each file: `shredPath` when `destroyingIn(...)` holds at that moment (a failed overwrite falls back to `rm`), else `rm`. Never throws (1f); every failure is per file.
- `destroy-jobs.ts:103` `destroyingIn(root, projectId, assets?)` (1e): true when a destruction in progress in that project covers one of the named assets; with no assets named, when any destruction is in progress in the project. All three callers have the stored assets' ids at hand and pass them (the ruling's "for the asset when its ids are at hand").
- (a) `import/bulk/run.ts:2286` in `createOneInner`, right after `createSourceRefusing` returns, before anything else (before `this.ocr`).
- (b) `import/bulk/run.ts:2201` in `flushInner`, right after `createSourcesRefusing` returns, for each stored source of the group.
- Both go through `run.ts:2300` `dropStored(sf, inputs)` (no-op when the run has made no work folder).
- (c) `capture/link-capture.ts:627`, right after `createSourcePreAuthorized` returns: `inputs[].path` (media, thumbnail, stripped snapshot, comments). Captions and the transcription's output untouched (still stored as before; the folder's own end-of-capture removal still follows).
- Browser capture (ruling 4): left as is. It already removes its whole folder right after its store and one recheck (`capture/browser-capture.ts:243`); giving it the helper would need the root and the stored assets mapped in, not one line.

**2. The transcript edit registers itself** (`transcript-segments.ts`):
- :419 `enterJob({ root, projectId, inputAsset: { sourceId, assetId: parents[0] }, folder: work })` before the folder is made (no `inputAsset` when the version has no parent: then nothing can cover it); :420 refused → `DestructionInProgressError`.
- :435 `storeSeam("edit")` (the OCR item's seam; `destroy-jobs.ts:80` the kind "edit" added), :437 `if (held.signal.aborted) throw new DestructionInProgressError()` right before the store.
- :462 catch: a store that failed while the edit was cut answers `DestructionInProgressError` (as the OCR item maps it to PENDING).
- :468 finally: `if (!held.signal.aborted) rm(work)`, then `activeTemp.delete`, `held.leave()`.

**3. The sweeps overwrite what a destruction set aside** (`destroy-jobs.ts`):
- :300 `SET_ASIDE = ^worker-(?:(?:ocr|proxy|edit)-)?<uuid>-<uuid>$`, :306 `isSetAsideName(name)`, beside `setAsideAndHold` (unchanged).
- :315 `removeStaleEntry(path)`: a set-aside name → `shredPath`, and if that throws, plain `rm`; any other name → plain `rm` as before.
- Open sweep `repo/repo.ts:599` (the `.tmp` clear now removes through `removeStaleEntry`); `worker-client.ts:1222` `removeStaleTemp` likewise.

## Tests (new files; each seen failing first unless said)

`src/import/bulk/fr837-bulk-copies.test.ts` (7):
- A1 three entries, held at the third's store: the first two unpacked files gone, the third there; a hard link to the first still reads its bytes (no blanket overwrite). Failed first (assertion: `[true,true,true]`).
- A2 held at a later entry, `destroyRaw` of the first entry's asset: when it has returned no `.tmp` file holds the entry's mark. Failed first (assertion).
- E1 (1e) store of entry 1 done, a destruction of its asset planned and held before its change, then the removal: the hard link reads zeros over its full length. Failed first (assertion).
- E2 (1e) a destruction of ANOTHER source's file in progress: the copy is unlinked, its hard link still reads its bytes. Failed first (assertion: the file still existed).
- D1 copy / D1 link (1d) a folder batch (with a ZIP inside, so the work folder exists), copied and linked: the folder's own files exist with the same bytes after the import. These PASSED before the build (nothing was removed then); they guard the build and FAIL under the mutation "remove whatever was stored" (assertion, see table).
- Z1 (1b) a Zotero Web item stored in a group, then a located photo stored on its own and held at its store: the group's download is gone (no `.tmp` file holds its mark) while the batch runs. Failed first (assertion).

`src/capture/fr837-capture-copies.test.ts` (1):
- C1 a capture held in its own transcription (the client's `submit` for `audio.transcribe` never answers until released): no file in `capture-<uuid>/` equals a stored original's bytes; the captions file is still in the folder; afterwards the source has its platform captions, outcome `created`. Failed first (assertion: mp4, webp, snapshot listed).

`src/fr837-working-copies.test.ts` (10):
- T1 an edit asked for during a destruction (held before its change) is refused with `DestructionInProgressError`, nothing under `.tmp`. Failed first (assertion: resolved).
- T2 an edit held at its store seam, cut by `destroyRaw` of its recording: the store spy is never called, the edit answers `DestructionInProgressError`, the hard link reads zeros over its full length when `destroyRaw` has returned; the real `.tmp` names (held `worker-edit-<uuid>`, aside `…-<uuid>`) are checked with `isSetAsideName`. Failed first by TIME-OUT (the seam did not exist at the base); under every mutation below it fails by assertion.
- T3 the same with the move aside failing (EPERM): overwritten in place, hard link zeros. Failed first by time-out (same reason).
- T4 an edit with a destruction of another source in progress stores as before (guard; passed first).
- U1 (1d, helper) a neighbour folder's file under `.tmp`, a person's file outside the library and a symbolic link in the work folder that leads to it are untouched; the work folder's own file goes. Added after the build (guard for the mutation `within(tmp, …)` instead of `within(work, …)`, which no import test could reach); fails under both 1d mutations.
- N1 `setAsideAndHold` on a real `worker-`, `worker-ocr-`, `worker-proxy-`, `worker-edit-` folder: the aside names match, the plain names and `worker-export-`, `capture-`, `batch-`, `find-`, `trash-` names do not. Failed first (stub returning false: assertion).
- S1 ×2 (open sweep; `resumePending`) a set-aside folder of each kind: hard links read zeros over their full length; a plain stale `worker-<uuid>` is removed and its hard link still reads its bytes. Failed first (assertion).
- S2 ×2 `shredSeams.failFor` makes the overwrite fail: the folders are still removed. Passed first (the base removed plainly); fails under "fallback dropped".

## Mutations (each alone, restored with `git checkout -- <file>`)

| # | mutation | file(s) run | failing tests | how |
|---|---|---|---|---|
| 1 | (a) removal after `createOneInner`'s store dropped | bulk | A1, A2, E1, E2 (4) | assertion |
| 2 | (b) removal after the group store dropped | bulk | Z1 (1) | assertion |
| 3 | (c) removal after the capture's store dropped | capture | C1 (1) | assertion |
| 4 | removal not limited to the work folder (per-file check dropped) | bulk; working-copies | D1 copy, D1 link (2); U1 (1) | assertion |
| 4b | limited to `.tmp` instead of the work folder | working-copies; bulk | U1 (1); bulk 0 | assertion |
| 5 | overwrite under a running destruction → plain removal | bulk | E1 (1) | assertion |
| 6 | blanket overwrite (always `shredPath`) | bulk | A1, E2 (2) | assertion |
| 6b | `destroyingIn` asks for the project, not the assets | bulk | E2 (1) | assertion |
| 7 | edit's `enterJob` dropped (registered under another root, never covered) | working-copies | T1, T2, T3 (3) | assertion |
| 8 | edit's check before its store dropped | working-copies | T2 (spy called), T3 (stored) (2) | assertion |
| 9 | edit's `finally` removes plainly when cut | working-copies | T3 (1) | assertion |
| 10 | open sweep: `removeStaleEntry` → plain `rm` | working-copies | S1 open (1) | assertion |
| 11 | `removeStaleTemp`: `removeStaleEntry` → plain `rm` | working-copies | S1 resume (1) | assertion |
| 12 | name test always false | working-copies | T2, N1, S1 ×2 (4) | assertion |
| 13 | name test always true | working-copies | T2, N1, S1 ×2 (4) | assertion |
| 14 | fallback to plain removal after a failed overwrite dropped | working-copies | S2 ×2 (2) | assertion |

No mutation was caught by a time-out only.

## What a program talking to the service could still meet (ruling 1g)

The removal is not ordered before a destruction's return. A program that destroys a file in the moment between its store's commit and the removal (the store call's own steps after the commit; for a group, the removals of the group's earlier items) can have `destroyRaw` return while the copy is still under `.tmp`; the copy is then unlinked moments later, overwritten only if the destruction is still registered and its plan already covers the asset at that instant, otherwise plainly. A destruction that plans after the removal finds nothing. From the screen it cannot happen (the Governance screen lists files stored earlier).

## Found beside the brief (not built)

- A link capture's captions, once stored as derived files (`link-capture.ts:637`), and the capture's own transcript output once stored, stay in `capture-<uuid>/` until the end of `captureOne`, as before (ruling 1c keeps them). A destruction WITH `includeDerived` during the capture's transcription would destroy the stored captions while their copy stays readable under `.tmp` until the capture ends (then unlinked plainly). Probably for a ruling whether stored derived files of the capture should get the helper too (two lines: after each caption's store, and after `storeTranscript`).
- Ruling 4 items, not built: the export (FR-841); a folder that could not be moved aside and whose in-place overwrite then failed (not recognisable by name); `holdPlace` at a lock; the wrong words of a capture's transcription cut by a destruction (FR-838); browser capture (see above).

## NEEDS A RULING

None that blocked the build. One reading to confirm: ruling 1e is built per ASSET (the callers always have the ids), so a destruction of another file in the same project does not make the copy overwritten (test E2 pins this; mutation 6b fails it). If the coordinator meant "any destruction in the project", change the callers to pass no assets and invert E2.

## Runs (head 4d0e5ec, each file alone in the foreground, package time-outs, no `--testTimeout`)

| file | result | slowest test |
|---|---|---|
| import/bulk/fr837-bulk-copies.test.ts (×3) | 7/7, 7/7, 7/7 | Z1 624 / 957 ms; A1 762 ms |
| capture/fr837-capture-copies.test.ts (×3) | 1/1 ×3 | C1 271 / 381 / 325 ms |
| fr837-working-copies.test.ts (×3) | 10/10 ×3 | T1 122 / 138 / 137 ms |
| fr834-destroy-ends-jobs.test.ts | 27 passed | "13. a job held in its finish step…" 4113 ms |
| fr834-review-fix.test.ts | 25 passed | X1 7523 ms |
| fr825-worker-lock.test.ts | 42 passed | 25c 5152 ms |
| import/bulk/fr825-bulk-lock.test.ts | 6 passed | "5. the batch's work folder…" 588 ms |
| import/bulk/bulk.test.ts | 134 passed | "keeps a batch tag and a batch collection…" 2780 ms |
| import/bulk/bulk-abandon.test.ts | 50 passed | "a 200-item run leaves no abort listener…" 4343 ms |
| import/bulk/disk-full.test.ts | 21 passed | "under the files' size plus the margin…" 669 ms |
| import/zotero-web.test.ts | 99 passed | R196 (b) 987 ms |
| capture/link-capture.test.ts | 70 passed, 1 skipped | I7/M5 795 ms |
| capture/link-capture-locked.test.ts | 3 passed | 110 ms |
| capture/profile-capture.test.ts | 69 passed (file 115 s) | I1 4024 ms |
| transcript-segments.test.ts | 20 passed | 336 ms |
| transcript-segments-sealed.test.ts | 12 passed | 357 ms |
| repo/txn-temp-sweep.test.ts | 11 passed | 111 ms |
| repo/txn-temp-sweep-unit.test.ts | 2 passed | 9 ms |
| worker-client.test.ts | 30 passed, 2 skipped | 1236 ms |
| retention.test.ts | 23 passed | 323 ms |
| `pnpm --filter @ao/library typecheck` | exit 0 | |
| `pnpm --filter @ao/library-service typecheck` | exit 0 | |

No test of the suite took more than 10 s (a third of the 30 s time-out). One early run of the working-copies file, against a stub before the build, showed T1 at 14 s and T4 at 10 s (two earlier tests in the same run had hung on the not-yet-existing seam); alone, T4 took 181 ms, and every run at head took under 1 s.

Scratch files I made: `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/` (`mut.py`, `runt.sh`, `runf.sh`, `fr837-wc.bak`, `run-*.json`), in my own session scratchpad; nothing in a shared folder.

## Follow-up (rulings A and B)

**New head: 3954f45** (e5caa2d Ruling A, 3954f45 Ruling B). Not pushed; `git status --short` empty. No test that exists at d7bc7aa was changed. Where this section and the sections above disagree, this one holds (the `assets` field and E2's old expectation are gone).

### Ruling A: overwrite whenever any destruction is in progress in the project
- `destroy-jobs.ts:103` `destroyingIn(root, projectId)`: true if any registered destruction has this root and project. The `assets` parameter is gone; nothing else used it.
- `stored-copies.ts`: the `assets` field is gone from `StoredCopies`; the call is `destroyingIn(c.root, c.projectId)`.
- Callers: `import/bulk/run.ts` `dropStored(inputs)` (the `sf` parameter went with `assets`; the group store now iterates `group`, which matches `stored` item for item), `capture/link-capture.ts:627`, and the U1 test call. Nothing else needed `assets`.
- Tests in `fr837-bulk-copies.test.ts`:
  - E2 inverted: a destruction of another source's file in the same project means the hard link reads zeros over its full length. Seen failing before the build, by assertion.
  - E3 added: a destruction in another project of the same library means the copy is unlinked and its hard link still reads its bytes. It passed before the build; it guards against the project id not being compared.
  - A1 stays as the guard against blanket overwriting.

### Ruling B: a capture's stored captions and transcript leave `capture-<uuid>/` at once
Nothing in `captureOne` reads those files after their store:
- A caption path `f` is used only as `fromPath` of its own store (`capture/link-capture.ts:640`). After the loop, only the `captionsFailed` note is read (:662).
- The transcription's `r.files` are read only by `storeTranscript` (`transcript-store.ts:42-65`). Its result holds library paths, and `transcribe()` (:446) does not read it.
- There is no retry in `captureOne`. The capture's `transcribe` step reads the stored media in the library, not the folder.
- `profile-capture.ts` sees only the outcome of `captureItem`.

Built:
- `capture/link-capture.ts:658`: after each caption's successful store, `dropStoredCopies({ root, projectId, work, paths: [f] })`.
- `capture/link-capture.ts:437-440`: in `runTranscription`, after `storeTranscript`, `dropStoredCopies({ root, projectId, work, paths: r.files })`.
  - `runTranscription` is shared with `transcribeSource` (the CLI's transcription of a stored source). There the same removal now happens just before that work folder's own removal.

Tests in `fr837-capture-copies.test.ts`, all seen failing first by assertion:
- C1 (changed; it is my own test): held in its transcription. No file in the folder equals a stored original's or the stored captions' bytes. The source has one platform-captions asset during the hold and keeps it afterwards; the outcome is `created`.
- C2 (new): the transcription runs and is stored, and the capture is held at its folder's removal. The hold is a test-only wrapper of `fs/promises` `rm`; no product seam was needed. Both transcript files (vtt, json) are stored, and no file in the folder equals any stored asset's bytes.
- C3 (new): a destruction of another source in the project is planned and held before its change at the moment the captions are stored. A hard link to the captions file, taken before their store, reads zeros over its full length while the capture is held in its transcription.

### Mutation rows (each alone, restored with `git checkout`)
| mutation | file run | failing tests | how |
|---|---|---|---|
| A: `destroyingIn` always true | bulk | A1, E3 (2) | assertion |
| A: `destroyingIn` always false | bulk | E1, E2 (2) | assertion |
| A: project id not compared (root only) | bulk | E3 (1) | assertion |
| B: removal after a caption's store dropped | capture | C1, C2, C3 (3) | assertion |
| B: removal after the transcript's store dropped | capture | C2 (1) | assertion |

### Runs (head 3954f45, each file alone in the foreground, nice -n 10, no `--testTimeout`)
| file | result | slowest test |
|---|---|---|
| import/bulk/fr837-bulk-copies.test.ts ×3 | 8/8 ×3 | A1 656 / 699 / 784 ms |
| capture/fr837-capture-copies.test.ts ×3 | 3/3 ×3 | C1 323 / 323 / 402 ms |
| fr837-working-copies.test.ts ×3 | 10/10 ×3 | T1 243 ms; T4 170 / 129 ms |
| capture/link-capture.test.ts | 70 passed, 1 skipped | I7/M5 772 ms |
| capture/link-capture-locked.test.ts | 3 passed | 76 ms |
| capture/profile-capture.test.ts | 69 passed (file 105 s) | I1 3582 ms |
| import/bulk/bulk.test.ts | 134 passed | "keeps a batch tag and a batch collection…" 2711 ms |
| import/zotero-web.test.ts | 99 passed | "since is recorded only when nothing failed…" 712 ms |
| `pnpm --filter @ao/library typecheck` | exit 0 | |

No test took more than 10 s. **NEEDS A RULING:** none.
