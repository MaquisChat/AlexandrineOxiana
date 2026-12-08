# FR-837 — second fix round (Ruling R910): fixer's report

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-837`, branch `fr-837-working-copies`, base 10d815f.

**Head: faaae66.** Not pushed. `git status --short` is empty.

| commit | what |
|---|---|
| f994f8a | R910 1: the product line, with tests UN1 and UN2. R910 2: test FB1 only. |
| faaae66 | R910 3: test S5 only (no product change) |

What changed in `10d815f..faaae66`:
- **Product:** `import/bulk/run.ts`, 2 lines added (the call and a one-line comment).
- **Tests:** insertions only, 192 lines in `fr837-bulk-copies.test.ts` and 17 lines in `fr837-working-copies.test.ts`.
- **Nothing else:**
  - No test that existed at 10d815f changed; `git diff 10d815f -- '*.test.ts'` has no `-` line.
  - No new sentence a person reads and no new dependency.
  - The lockfile, every `package.json`, `services/` and `docs/` are unchanged.
  - No model name appears outside the commit trailers.

Paths below are under `packages/library/src/`.

## Ruling 1 (m-A): an update that finds nothing to change removes its downloads
**Built:** `import/bulk/run.ts:2553-2554`. It is a comment plus `await this.dropStored(inputs);`, placed right before the early `unchanged` return of `updateInner` (`:2555`).
- `inputs` is the revalidated set (`:2512-2513`), the same one the in-change path removes at `:2662`.
- The removal goes through the same helper with the same guards: real path inside the work folder, regular file only, and an overwrite while a destruction runs.

### What runs after the early return, and why none of it reads the item's work-folder files
| place | step | reads a work-folder file? |
|---|---|---|
| `run.ts:2555` → `queue` `:1613` → `withNotes` `:1622` | Builds the journal line in memory from `fileNotes`, `versions`, `cols` and `colKeys`. `partsFor(v, sourceId, target.assets)` (`:1644`) compares hashes against the `target.assets` already read at `:2514`. `known.set(...)` is in memory. | No. These are in-memory maps and hashes only. |
| `update` `:2469-2470` | `serialStore` returns the entry. | No. |
| `item` `:1392` | `return await this.update(...)`. | No. |
| the caller's loop, `:1237-1238` | `this.latest.set(entry.key, entry)`, `done++`, progress, and a checkpoint at 200 pending lines (journal lines only). | No. |
| the scan | The Zotero Web adapter's next step after its `yield` (`import/zotero-web.ts:1264-1278`) goes on to the next item and does nothing with this item's files. | No. |
| the batch end | The work folder is removed. | It removes them; it does not read them. |

Neither function queues OCR or viewing copies on this path: `startProxies` is reached only after a change. The early return stores nothing.

### Tests (`import/bulk/fr837-bulk-copies.test.ts`, describe "R910 1")
**UN1 (SLB4):**
- **Setup:** a Zotero Web attachment whose title changed and whose file did not is imported again. The run is held at a later located photo's single store.
- **Checked at the hold:**
  - The source still has 1 asset.
  - The photo's own download is there.
  - Nothing is under `zotero-web/<att>/`, and no `.tmp` file holds the mark.
- **Checked after that:**
  - `destroyRaw` of the stored asset returns a certificate, and still no `.tmp` file holds the mark.
  - At the end the counts are `unchanged: 1, updated: 0`.
- **Failed on 10d815f** by assertion: `batch-…/zotero-web/<att>/okafor.pdf` was still there at the hold. That assertion comes before the `destroyRaw` part, so that part was not reached there.

**UN2 (N3):**
- **Setup:** the item already holds `okafor.pdf`. A new attachment `appendix.pdf` is added, and the held attachment's title is edited so that it is downloaded again with the same file. The update stores 1 new file (2 assets at the hold).
- **Checked at the hold:** nothing is under either attachment's `zotero-web/<key>/`, and neither mark is in `.tmp`. At the end, `updated: 1`.
- **Passed on 10d815f**, as the brief expected. **It fails under N3** (`dropStored(newInputs)` at `:2662`) by assertion: the held file's download is still there.

### The other returns between `revalidate` and the change that leave the item's work-folder files (listed, nothing built)
**`mergeInner`:**
- **`:2431`, `if (v.fail) return this.queue({ outcome: "failed", reason: REASONS.changed })`.**
  - When it happens: only with no reference metadata AND every file failing revalidation (the file is gone, or no longer a regular file at its real path).
  - The outcome is `failed`. Nothing was stored.
  - What is left behind are the files as revalidation found them, if any still exist. They are not copies of anything this item stored. A file could match a hash the target already holds only by chance.
- **No other `return` before the change** (`:2432-2444`).
  - `namedTags` (`:2434`) and `planProxies` (`:2438`) can throw. The item is then `failed` through `itemError`, and its files stay to the batch end. Nothing was stored, but a file whose hash the target already holds would be a byte copy of a stored file.
  - The same holds when `changeSource` (`:2445`) throws, because the change was refused or failed. This is pinned as intended by M2.

**`updateInner`:**
- **`:2555`, the early `unchanged` return:** fixed by this round.
- **No other `return` before the change** (`:2512-2570`). Note that `updateInner` does not check `v.fail` (`:2512-2513`); it goes on with `v.inputs`.
- **Throws:** `getSource` `:2514`, `projectCollectionsAndTags` `:2527`, `structure` `:2540`, `namedTags` `:2557`, `planProxies` `:2559`, and `changeSource` `:2571` (a refused or failed change).
  - Each makes the item `failed` through `itemError` and leaves `inputs` to the batch end.
  - Some of those files may be byte copies of stored files: a download whose hash the source already holds, as in m-A. A refused update of an item like UN2's leaves the held file's download this way.

## Ruling 2 (m-B): a failing overwrite falls back to a plain removal
**No product change.** Test **FB1 (SLB3b, first half)** is in `fr837-bulk-copies.test.ts`, describe "R910 2". The helper `holdDestruction` is a new function at the end of the same file.
- **Setup:**
  - Two runs, each in its own project, each with a destruction of another source of the project held before its change.
  - Run one: the overwrite works. Run two: `shredSeams.failFor` fails the overwrite of every `batch-*/zip-*/*.pdf`.
  - Each run is held at its third store.
- **Checked:**
  - At the hold, both runs read `[gone, gone, there]`.
  - At least 2 overwrites failed.
  - `{state, counts}` are equal across the two runs, with 3 items created or needing review.
  - Each held destruction then returns a certificate.
- **Passed on 10d815f**, as ruled (no product change). **It fails under N6** (`shredPath(real)` alone) by assertion: `[true, true, true]` against `[false, false, true]`.

## Ruling 3 (m-D): the sweep's overwrite is finished before the entry is removed
**Built as a test only; no seam and no product change.** Test **S5** is in `fr837-working-copies.test.ts`, describe "R910 3", and runs for both sweeps (the writable open, and `WorkerClient.resumePending`).
- **Setup:** a `worker-proxy-<uuid>-<uuid>` folder holding 48 files of about 16 KB each, 24 in `in/` and 24 in `in/parts/`. A hard link to each file is taken beforehand.
- **Checked:** when the sweep has returned, all 48 links read zeros over their full length, and `.tmp` is empty.
- **Why it is steady under N8:**
  - `rm` (recursive) unlinks the files in parallel.
  - The un-awaited walk overwrites them one at a time, with an `fsync` each.
  - So most files are unlinked before the walk's `lstat` reaches them, and those are never overwritten. That is a final state, not a timing window.
- **Runs:**
  - **With N8**, 10 runs (`-t S5`): both cases failed every time, by assertion (`[true, false, false, false, …]`).
  - **Without N8**, 10 runs: green every time, at 63–167 ms per case.
- S5 passes on 10d815f, as ruled (no product change). N10 is not pinned, as ruled.

## Mutations (each alone, restored with `git -C <worktree> checkout -- <file>`, run on `fr837-bulk-copies` or `fr837-working-copies`)
| mutation | failing tests | how |
|---|---|---|
| the new removal before the early return dropped (`run.ts:2554` deleted) | UN1 | assertion (the download still under `zotero-web/<att>/`) |
| N3: `dropStored(newInputs)` at `run.ts:2662` | UN2 | assertion (the held file's download still there) |
| N6: `shredPath(real)` alone in `stored-copies.ts` | FB1 | assertion (`[true,true,true]`) |
| N8: `void overwriteEach(path)` in `destroy-jobs.ts` `removeStaleEntry` | S5 ×2 (both sweeps), 10 of 10 runs | assertion |

No mutation was caught only by a time-out.

## NEEDS A RULING
None.

## Runs (head faaae66; each file alone in the foreground, `nice -n 10`, the package's own time-outs, no `--testTimeout`)
| file | result | slowest test |
|---|---|---|
| fr837-working-copies ×3 | 25/25 ×3 | E3 2074 / 2074 / 2068 ms |
| import/bulk/fr837-bulk-copies ×3 | 16/16 ×3 | U1 946 ms; UN2 775 ms; A1 789 ms |
| capture/fr837-capture-copies ×3 | 4/4 ×3 | F2 412 / 420 / 367 ms |
| import/bulk/bulk | 134 passed | "keeps a batch tag and a batch collection that the user put to use…" 2132 ms |
| import/bulk/bulk-abandon | 50 passed | "a 200-item run leaves no abort listener…" 4670 ms |
| import/zotero-web | 99 passed | "R83/R85 M5: a located photo goes through the shared location flow…" 702 ms |
| repo/txn-temp-sweep | 11 passed | "a second original copied into the source's existing original/ folder…" 126 ms |
| worker-client | 30 passed, 2 skipped | "rejects and kills the worker when it is not ready in time" 1227 ms |
| `pnpm --filter @ao/library typecheck` | exit 0 | |

No test failed in any of these runs.

## Incident: one command went to the background
- **The command:** an ad-hoc run of `src/repo/txn-temp-sweep.test.ts`, piped into `grep | head -12 | rev`, used only to see the reporter's line format.
- **What happened:** it did not finish within the tool's 600 s time-out, and the tool moved it to the background. I stopped it at once with TaskStop.
- **Afterwards:** `ps` showed no vitest or pnpm process left. The task's output file held only `[killed]`.
- **The cause is unknown.** The same file ran in 2.7 s right before and right after, through a runner that writes to a log file with `timeout 540`.
- Every later run used that runner, so nothing else went to the background.

## Housekeeping
- **My scratch files** are in my own folder, `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/fix2/`: `run.sh` and the run logs. Nothing was removed from a shared folder.
- **The second look's probe files** in `scratchpad/sl/` were only read, not copied or changed.
- **No permission check refused a command.**
