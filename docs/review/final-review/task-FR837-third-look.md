# FR-837 — third look at the second fix round `10d815f..faaae66`

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-837`, branch `fr-837-working-copies`, head faaae66. No product code changed, nothing committed.

**Verdict: READY WITH FIXES.** Critical none, Important none, Minor two (both test gaps; the product line is right). No NEEDS A RULING.
- Through the real doors I found nothing that removes or overwrites a person's file or a file something still reads. A person's linked file goes through the new call and comes out byte-identical (same inode, mtime), plain and while a destruction runs (TL1).
- The round is what R910 says and nothing else; its four tests are steady (10/10 each) and each fails by assertion under its mutation.
- The fixer's hung run (check 4b) is explained: `rev` loops on the "✓" of the reporter under this machine's C locale. Not the sweep.

## Findings
### Critical
None.
### Important
None.
### Minor
**m-1. No test pins that the new early removal leaves a person's own file alone, although that call, unlike the others, routinely receives one.** `import/bulk/run.ts:2554`.
- On an update that finds nothing to change, `inputs` are the person's own files for every Zotero Local item (its storage folder) and for a Zotero Web linked attachment. Only the helper's real-path guard (`stored-copies.ts:35`) keeps them.
- My mutation O3 (that line replaced by an unguarded `fsp.rm` of each input) survives `fr837-bulk-copies`, `import/zotero-web` and `import/zotero-local`. It would remove the person's file on such a re-import. Only my probe TL1 caught it.
- The helper's guard itself is pinned (the second look's N13, the fixer's H tests), so a regression needs the call site to stop using the helper: unlikely, but this is the worst kind of fault.
- **Fix:** add TL1 as a test in `fr837-bulk-copies.test.ts` (a Zotero Web `linked_file` attachment in an approved folder, re-imported with only its metadata changed, plain and with a destruction held: `unchanged: 1`, the person's file byte-identical with the same inode and mtime). A Zotero Local twin would be better still.

**m-2. That the removal stays out of a mark-only change is not pinned.** `run.ts:2552-2554`.
- The removal sits inside `!marked`. My mutation O5 (removing before a mark-only change as well) survives `import/zotero-web`.
- If it came, a "back in Zotero" item with a download the source already holds would fail: `addFiles` (`:2752`) hashes every input inside the change. Its mark would stay. Nothing a person owns is touched (the helper's guard still holds).
- **Fix (optional):** a test of a Zotero Web item marked gone, seen again with an unchanged download: it answers `zotero-back` and its download is gone after the change.

## Check 1 (the round is what the rulings say)
- `git diff --stat 10d815f..faaae66`: three files. `import/bulk/run.ts` (+2: a comment and `await this.dropStored(inputs);` before the early `unchanged` return), `import/bulk/fr837-bulk-copies.test.ts` (+192), `fr837-working-copies.test.ts` (+17). Each is needed by R910 1, 2 or 3.
- No removed line anywhere in the range (no `-` line), so no test that existed at 10d815f changed.
- No diff under `docs/`, `services/`, the lockfile or any `package.json`. The only new sentence is a code comment; no new dependency.

## Check 4b (the run that did not end): explained, not the sweep
- I reproduced the hang without any test: `grep -m2 "✓" <a finished log> | rev` did not end within 120 s (stopped with TaskStop, nothing left running).
- Cause: on this machine the shell's locale is unset (C/POSIX), and `/usr/bin/rev` loops for ever on a non-ASCII byte. `printf '\xe2\x9c\x93 x\n' | timeout 5 rev` is killed by the time-out (exit 124); the same with `LC_ALL=C.UTF-8` prints at once; `printf 'ab\n' | rev` ends at once.
- The vitest reporter's lines start with "✓", so the fixer's `… | grep … | head -12 | rev` hung in `rev`, not in the test. A pipe closed early by `head` does not explain it; `rev` does.
- `src/repo/txn-temp-sweep.test.ts` ten times plainly, each to its own log: 11 passed every time, 3.1 to 3.8 s wall each, slowest test "FR-784: the temporary file of a copy killed in an existing folder…" 109 to 159 ms. No run was slow or hung.
- `removeStaleEntry` / `overwriteEach` (`destroy-jobs.ts:314-337`) read: nothing waits without a bound. The walk opens only what `lstat` says is a regular file (a FIFO, socket or device is skipped). Even if a FIFO were swapped in between `lstat` and `open` (the ruled m-C window), `open(r+)` of a FIFO does not block on Linux, its size reads 0 so nothing is written, and `fh.sync()` fails and is caught. A file another process holds open does not block on Linux (no mandatory locks); Windows not checked.

## Check 2 (the new removal before the early `unchanged` return, `run.ts:2553-2554`)
- **What `inputs` holds there:** the revalidated subset of `prepareFiles`' inputs (`:2512-2513`), each at its checked real path. Because `anything` is false, `newInputs` is empty, so every input is a file whose hash the source already holds. For Zotero Web these are downloads under `batch-<id>/zotero-web/<attachment key>/` and, for a linked attachment, the person's own file at its real path. For Zotero Local they are files in the person's Zotero storage. Folder imports and archives are not incremental (`incremental: true` only in `zotero-local.ts:650` and `zotero-web.ts:1417`), so they never reach `updateInner`.
- **Probe TL1 (a person's linked file on that path), plain and with a destruction of another source held in the project during the re-import:** a Zotero Web `linked_file` attachment to a file in an approved folder outside the library; the first import stores it (1 asset); the attachment and the parent are edited without touching the file; the re-import answers `unchanged: 1, updated: 0, failed: 0`. The person's file is byte-identical, with the same inode, size and mtime, in both modes.
  - To be sure the probe walks the new line: with line 2554 replaced by an UNGUARDED `fsp.rm` of each input, TL1 fails in both modes (the person's file is gone after the re-import, while it was still there after the first import). So the person's file IS handed to the new call, and it is the helper's real-path guard (`stored-copies.ts:35`, `within(work, real)`) that keeps it. That guard is pinned elsewhere (the second look's N13, the fixer's H tests); see the mutation table for whether the Bulk file pins it on this path.
- **Probe TL2 (SLB4 in my own words, with a destruction held during the run, so the new call overwrites):** a Zotero Web attachment whose title changed and whose file did not; at a later photo's single store nothing is under `zotero-web/<att>/` and no `.tmp` file holds the mark; the held destruction then returns a certificate; counts `unchanged: 1, updated: 0`; the source's asset hashes are unchanged.
- **Another item of the batch naming the same file:** each Zotero Web download is in its own `zotero-web/<attachment key>/` folder and an attachment has one parent, so no other item names it. A crafted linked path pointing into another item's download folder would be the listed FR-850 shape (an item naming a file another item handles), and the in-change path already behaves the same.
- **The same item read again later:** not in this run (the scan yields each top-level key once). The journal line built by `queue` keeps the part whose hash the source holds (`partsFor`, `:1640-1655`), so a resume or the next run does not download or read it again (Z4 `fileKnown`). A resume after a crash or lock passes the journaled item by; a resume before the line was saved downloads it again into a fresh folder.
- **What runs after the return** (`queue` → `withNotes` → `partsFor`, `update`, `item` `:1392`, the caller's loop, the adapter's next step): in-memory maps and hashes only; I agree with the fixer's table. An abandon or an undo of the batch never reads a work-folder file of an unchanged item (nothing was stored for it).
- **An item that fails before that point** (`prepareFiles`, `revalidate`, `getSource`, `projectCollectionsAndTags`, `structure` throwing): nothing is removed; the files wait for the batch end (the fixer's list).

## Check 3 (the other returns between `revalidate` and the change)
- The fixer's list is complete in substance. `mergeInner` has one early `return` (`:2431`, `v.fail`: the item is `failed`, its files are what revalidation rejected, not copies of anything stored here). `updateInner` has only the early `unchanged` return now handled. The throws before the change make the item `failed` and keep its files to the batch end; that is the R906 1 rule ("nothing is removed when the change was refused or failed"), so nothing new.
- One omission in the fixer's throw list, same class: `mergeInner`'s `getSource` at `:2432` can throw too (the target gone meanwhile). Nothing to build.
- Nothing new that leaves a byte copy of a stored file: no NEEDS A RULING.

## Check 4 (the new tests)
- Ten runs each, unmutated: UN1, UN2, FB1 (`-t "UN1|UN2|FB1"`) green 10/10 (UN1 1080–1297 ms, UN2 541–696 ms, FB1 433–557 ms); S5, both sweeps (`-t S5`), green 10/10 (78–137 ms). Steady.
- Mutations (whole file, no `--bail`, so that the count is complete):
  - the new removal dropped (`run.ts:2554`): 1 failure, UN1, by assertion (the download under `zotero-web/<att>/` still there). 15 pass.
  - N3 (`dropStored(newInputs)` at `:2662`): 1 failure, UN2, by assertion. 15 pass.
  - N6 (`shredPath(real)` alone): 1 failure, FB1, by assertion (`[true,true,true]` against `[false,false,true]`). 15 pass.
  - N8 (`void overwriteEach(path)`), three runs of the whole working-copies file: 2 failures each time (S5 for both sweeps), by assertion (`[true, false, false, …]`); 23 pass. No time-out.

## Check 5: my own mutations (each alone, restored with `git checkout`; `--bail=1` unless said)
| # | mutation | files run | result |
|---|---|---|---|
| O1 | `run.ts:2554` `dropStored(newInputs)` (always empty there) | bulk-copies | **killed**: UN1, assertion |
| O2 | `run.ts:2554` `void this.dropStored(inputs)` (not awaited) | bulk-copies | survived. Harmless: the helper never throws and still removes; the removal only finishes a moment later, outside the store queue. Nothing wrong is removed |
| O3 | `run.ts:2554` replaced by an UNGUARDED `fsp.rm` of each input (the helper bypassed) | bulk-copies, `import/zotero-web`, `import/zotero-local` | **survived all three** (16, 99, 85 passed). Would remove a person's own file on every re-import that finds nothing to change: a Zotero Local storage file, a Zotero Web linked file. Only my probe TL1 catches it (both modes). See m-1 |
| O4 | the removal moved before the `if` (so before every update's change) | bulk-copies | **killed**: U1, assertion (1 asset, not 2: the change could not hash its removed file) |
| O5 | the removal also before a mark-only change (`if (!anything && !preAnn.backfilled.length) await this.dropStored(inputs)` before the `if`, the original line removed) | `import/zotero-web` | survived (99 passed). Harmful if it came: `addFiles` (`:2752`) hashes every input inside the change, so a "back in Zotero" item with a held-hash download would fail and keep its mark. No test has such an item. See m-2 |
| O6 | helper: overwrite when NO destruction runs (`!destroyingIn`) | bulk-copies | **killed**: A1, assertion |
| O7 | `shred.ts` loop bound `size / 2` | working-copies `-t S5` | survived, **equivalent** for these sizes: one write already covers the whole 16 KB file |
| O7b | `shred.ts` `size` read as half the file's size | working-copies (no bail) | **killed**: 8 tests (T2, T3, S1 ×2, S3 ×2, S5 ×2), all by assertion |

No mutation was caught only by a time-out.

## Runs (head faaae66; each file alone in the foreground, `nice -n 10`, the package's own time-outs, no `--testTimeout`)
| file | result | slowest test |
|---|---|---|
| import/bulk/fr837-bulk-copies ×3 | 16/16 ×3 | "R896 1a… A1" 848 ms; UN1 720 ms; (first run's slowest 790 ms) |
| fr837-working-copies ×3 | 25/25 ×3 | E3 2089 / 2086 / 2125 ms |
| capture/fr837-capture-copies ×3 | 4/4 ×3 | "R906 2, 1f…" F2 443 / 543 / 404 ms |
| import/bulk/bulk | 134 passed | "keeps a batch tag and a batch collection…" 1977 ms |
| import/zotero-web | 99 passed | "no file downloaded twice (Z4)…" 774 ms |
| repo/txn-temp-sweep ×10 | 11 passed ×10 | "FR-784: the temporary file of a copy killed in an existing folder…" 109–159 ms |
| `pnpm --filter @ao/library typecheck` | exit 0 | |

The mutation runs of check 4 were whole files without `--bail` (to count); those of check 5 used `--bail=1` except O7 (`-t S5`) and O7b (whole file, to count).

## What I could not check
- macOS and Windows (a held handle, letter case): not on this machine.
- A real Zotero server and a real Zotero Local data folder: the fakes and the package's fixtures were used. The Zotero Local side of m-1 is argued from the code (`zotero-local.ts`: item files are in the person's storage folder; only the database copies are in the work folder), not probed.
- A resume after a crash in the middle of the early return (between the removal and the journal line): argued only (a fresh download into a fresh work folder).
- The other files the fixer ran (`bulk-abandon`, `worker-client`): not rerun; the brief did not ask.

## Housekeeping
- The probe `packages/library/src/import/bulk/zz-fr837-tl-probe.test.ts` was copied into the worktree only for each run and removed by its exact name each time. Its source, the runner and all logs are in my own folder `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/tl/`.
- One command of mine went to the background (the `rev` reproduction of check 4b, no test in it); I stopped it at once with TaskStop. No other process was left.
- No permission check refused a command. `git status --short` is empty at the end; nothing committed or pushed.
