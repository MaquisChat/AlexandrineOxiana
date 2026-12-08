# FR-837 — second look at the fix round `3954f45..10d815f`

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-837`, branch `fr-837-working-copies`, head 10d815f.
- At the start `git status --short` was empty, and it is empty at the end.
- I changed no product code and committed nothing.
- Each probe file was copied into the worktree only while it ran, then removed by its exact name.
- Each mutation was applied alone and restored with `git -C <worktree> checkout -- <file>` before the next one.

**Verdict: READY WITH FIXES.**
- **Critical:** none. Through the real doors I found no path that removes or overwrites a person's file, or a file that something still reads.
- **Important:** none.
- **Minor:** four.
  - One of them, m-A, is a readable copy of a destroyed file. It needs a ruling.
  - The other three are a test gap in ruling 2, a race that only another program could use, and a test gap in the sweep.

Rulings 1, 2, 3, 5 and 7 are built as ruled. Ruling 4 is not built, and the fix round leaves `prepareFiles` untouched. Ruling 6 needed no change, and ruling 8's items are not built. Nothing else changed.

## Findings

### Critical
None.

### Important
None.

### Minor

**m-A. NEEDS A RULING: an update that finds nothing to change leaves its download.**
- **Where:** `import/bulk/run.ts:2552-2554`, the early `unchanged` return in `updateInner`. It comes before the change, so the new `dropStored(inputs)` at `:2660` is never reached.
- **How it happens:** a Zotero Web attachment whose metadata changed but whose file did not is downloaded again (Z4 skips a download only at the same attachment version). The update then finds:
  - no new file, because the hash is already held;
  - no field to fill.

  So it returns `unchanged` before any change.
- **What stays readable:** the download stays readable in `batch-<id>/zotero-web/<att>/` until the batch ends. It is a byte copy of the stored asset.
- **Probe SLB4:**
  - The setup: the first import is stored. In FakeZotero, `editItem` renames the attachment and re-saves the parent with the same title, and a later located photo holds the run at its single store.
  - At the hold, `inTmp(mark)` finds `batch-…/zotero-web/<att>/okafor.pdf`.
  - `destroyRaw` of the stored asset then returns successfully (it has a certificate). The same file is still there, with the destroyed bytes.
  - It goes only at the batch end. The run's counts are `unchanged: 1`.
- **Why it is not one of the listed cases:**
  - The same item handled INSIDE the change (`:2617`, `next: null`, outcome `unchanged`) does remove its files, because `changeSource` returns normally.
  - So the two `unchanged` paths differ.
  - The listed FR-849 covers "a Bulk item skipped as a duplicate". This is the same shape (not stored, because the file is already held), but it comes through another door.
- **Reach:** a Governance destruction while a Zotero sync or re-import runs, as for I1.
- **Options:**
  - (a) Add one line before the early return: `await this.dropStored(inputs)`. This uses the same helper and the same guards. The files are work-folder copies whose hash the source already holds, and nothing reads them afterwards: `queue(...)` uses `target.assets`, and the in-change `unchanged` path already removes them.
  - (b) Widen FR-849 to "an item not stored because its file is already held: a duplicate, or an update that finds nothing new". Do not build it.
- **Recommendation:** (b), to match the ruling on FR-849, unless the coordinator wants the two `unchanged` paths to agree. In that case (a), with SLB4 as its test.
- **Related survivor:** my mutation N3 (`dropStored(newInputs)` in `updateInner`, which removes only the newly stored files) survives every test. No test pins the removal of held-hash files in an update.

**m-B. Ruling 2's fallback "a failing overwrite falls back to a plain removal" has no test.**
- **Where:** `stored-copies.ts:39`, `shredPath(real).catch(() => fsp.rm(real, { force: true }))`.
- **The gap:** mutation N6 (the fallback dropped: `shredPath(real)` alone) survives all three fr837 files. F1 and F2 run in plain mode only.
- **The behaviour is right** (probes SLB3 and SLB3b):
  - While a destruction runs, with the overwrite failing (`shredSeams.failFor`), each archive entry is unlinked at once.
  - With the overwrite AND `rm` failing, the entries stay to the archive's end.
  - The counts are identical in the three runs, and nothing was left unhandled.
- **What a regression would leave:** under N6, a copy whose overwrite failed would stay readable until the work ended, while a destruction runs in the project.
- **Fix:** one test, SLB3b's first half.

**m-C. A race window that only another program could use.** This was asked in check 3, and I am stating it plainly.
- **Shown by probe P1:**
  - H-e: the working file is replaced by a symbolic link to a person's file between `shredPath`'s own `lstat` and its `open(path, "r+")`. Mode: a destruction running. Result: the person's file is **zeroed**.
  - H-f: the folder on the path (`zip-1`) is replaced by a link to a person's folder right after the helper's `lstat`. Result: the person's file of the same name is **removed**, in both modes.
  - The new sweep walk `overwriteEach` (`destroy-jobs.ts:320-337`) has the same `lstat` → `open(r+)` window as H-e.
  - H-d is safe: a swap right after the helper's own `lstat` is caught by `rm` (which does not follow a link) and by `shredPath`'s own `lstat`.
- **Why it does not matter in practice:**
  - The app never makes such a swap.
  - Only a program running as the same user, writing into a 0700 work folder inside a sub-millisecond window, could make one.
  - Such a program can already remove or overwrite the person's files directly, so the window gives it nothing new.
- **Optional hardening:** open with `O_RDWR | O_NOFOLLOW` in `openForOverwrite`, `overwriteFile` and `overwriteEach`. This closes H-e on POSIX. H-f (a folder in the middle of the path) cannot be closed without `openat`-style walking.
- **Recommendation:** accept as is. If a hardening is wanted, it belongs with `shredPath` (FR-834's code, ruled unchanged), not here.

**m-D. Two sweep mutations survive: the overwrite not awaited, and the file handle not closed.**
- **N8:** `void overwriteEach(path)`, so the overwrite races the `rm`.
  - It survived 7 of 7 runs of S1, S3 and S4: on small files the overwrite opens each file before `rm` unlinks it.
  - A regression would make the sweep's overwrite a race. The removal would still happen, so nothing is left readable by name. The bytes could stay in unlinked blocks.
- **N10:** `fh.close()` dropped in `overwriteEach`. It survives the working-copies and txn-temp-sweep files.
  - On Linux a file that is still open is removed anyway.
  - On Windows (argued, not run) an open handle stops the removal, so the zeroed folder would stay until the next sweep, and the handles leak.
- **Fix if wanted:** S3 with a large file, or an `rm` hook that checks that no overwrite is in flight, would pin N8. Pinning N10 needs a handle count or a Windows run.

### Probed and held (not findings)
- **Check 2, the merge and the update:**
  - SLB1: a person's own file outside the library, merged by DOI, copy and link in place, plain and with a destruction running. The file was byte-identical every time, and the linked asset still points at it.
  - A merge whose change is refused or fails removes nothing: `changeSource` throws before `:2456`/`:2660` (M2 pins it).
  - `v.inputs` and `inputs` are the revalidated subset.
  - A file the source already held is removed only when the change ran; this is harmless.
  - SLB2: an item whose second file the target already holds is treated as a same-file duplicate before any merge.
- **What runs after the removal in `mergeInner` and `updateInner`:** `dedupe.add` (in memory), `startProxies` (reads the stored asset), and `return out.entry`. The journal line, the counts and the notes are built inside the change. Neither function queues OCR.
- **The callers** (`item` :1237, `importItem` :1935, `recheck` :2138, `update` :1392) only record the entry. A merged item from `recheck` is not in `group`. None of them reads a work-folder path afterwards.
- **A resume, a lock and an abandon:**
  - A resume unpacks the archive again (`ensureWorkDir` :1008-1019).
  - At a lock the work folder is a placeholder file: `realpath` of each path fails, so the helper skips it.
- **The first review's B1, in my own words, both halves:**
  - The merge half: an archive entry merged by DOI is gone when the scan moves on, the next entry is still there, and the stored asset is byte-identical (M1 runs green; SLB5 shows it again inside a whole archive).
  - The update half: U1 shows the update's download gone at a later item's store.
- **Check 3, the helper called directly** (probe P1, both modes):
  - Untouched: `.tmp` itself, the library root, a sibling work folder, and a sibling's file reached through `..`.
  - A link to a person's file: the person's file is byte-identical.
  - A FIFO and a socket: skipped, with no hang.
  - Another letter case, and an NFD form of an NFC name: skipped on this disk.
  - The fixer's H1, H2 and H3 hold. Mutation c fails only H2's placeholder case, as the fixer said: under the `lstat` check, a folder handed in is skipped whatever `within` says.
  - Also seen: a link in the work folder to ANOTHER file in the same work folder makes the helper remove that other file. No caller passes a link (Bulk passes real paths, ZIP extraction refuses link entries, and the capture passes the worker's own files), so this is not reachable.
- **Hard links into a work folder:** none found.
  - The only `fsp.link` calls in `packages/library/src` are `export/backup.ts:1087` (backup naming) and `reconnect.ts:1364` (restoring a linked file beside its target). Neither writes under `.tmp/<work>`.
  - The media worker has none outside its packaging smoke test.
- **Check 4:** a removal that fails gives the same answer in both modes. Bulk: F1, plus SLB3 while a destruction runs. Capture: F2. The overwrite falls back to `rm` (SLB3b), and a failing `rm` leaves the file to the work's end (SLB3b). Nothing was unhandled.
- **Check 5:** `prepareFiles` is untouched by the range: the diff of `run.ts` is the two hunks at `:2455` and `:2659`. The fixer's reason holds: `fileOwners` is read and written by `real` (`:1806`, `:1817`), which is known only after the `stat` at `:1787` and the real-path step at `:1794`. So putting the owner check first is not a swap of two lines.
- **Check 6, the sweeps** (both sweeps):
  - One file's overwrite failing: the fixer's S3, green.
  - Every file's overwrite failing: the folder is removed, nothing thrown (SW1).
  - A 40-level tree with a FIFO, a link to a person's folder and a link to a person's file: all 40 files read zeros through hard links, the person's folder and file are intact, and `.tmp` is empty (SW2).
  - A set-aside folder in `activeTemp`: untouched (SW3).
  - Stale `batch-` and `capture-` folders: removed plainly; hard links still read their bytes (SW3). Mutation j (`|| true`) is still killed by S1.
  - A regular file with a set-aside name: zeroed, then removed. A FIFO with a set-aside name: removed with no hang (SW4).
  - A link with a set-aside name: only the link goes (S4, SW6).
  - **The open with a 200 MB set-aside folder:** 376 ms, against 2 ms for a plain open (the first review measured 298 ms against 10 ms). This is ruled behaviour.
- **Check 9, the whole picture:**
  - **Archive** (SLB5, plain and encrypted): a created entry, a merged entry, a duplicate of the created entry, and a last entry; the run is held at the last entry, and `destroyRaw` of the created asset and the merged-in asset returns successfully.
    - The created entry's bytes remain only in `c-dup.pdf`, the duplicate's unpacked copy, which FR-849 lists.
    - The merged entry's bytes are nowhere under `.tmp`.
    - The last entry's asset is byte-identical (plain).
    - `.tmp` is empty at the end.
  - **Update** (SLB4): m-A above.
  - **Link capture** (SLC1, plain and encrypted): captions and its own transcription; held in the transcription; `destroyRaw` of all three originals returns successfully.
    - No `.tmp` file has the sha256 of any stored asset, before or after.
    - The only file left is `capture-<uuid>/aoTest00001.info.json`, the raw tool output listed as FR-848.
    - `.tmp` is empty at the end.
  - **Cases (a) and (c):** a destruction before the import touches nothing of the import. After the import, `.tmp` is empty (SLB5, SLC1).
- **Check 1:** no `-` line in any test file of the range. The only test files changed since d7bc7aa are the three fr837 files, which are new in this branch, so no test that existed at d7bc7aa changed. The product diff adds comments only (no sentence a person reads). No change to the lockfile, any `package.json`, `services/` or `docs/`. No new dependency.
- **The fixer's own notes, checked:**
  - The E5 store fails with ENOTDIR: seen in mutation o's failure text.
  - Mutation c is caught only by H2's placeholder case: confirmed by running c.
  - M2, H2 and H3 cannot fail at 3954f45: by reading (nothing was removed there).

## Mutations

The first review's g and o were run ten times each. The rest are mine: fourteen, each alone. Tests ran with `--bail=1` except a first run without it for g and o, to count. Each was restored with `git checkout`.

| # | mutation | files run | result |
|---|---|---|---|
| g | the edit registered on `input.basedOn ?? parents[0]` | working-copies ×10 | **killed** 10/10: 1 failure (E4, assertion), no time-out |
| o | the edit's catch mapping removed | working-copies ×10 | **killed** 10/10: 1 failure (E5, assertion: ENOTDIR came out), no time-out |
| N1 | `updateInner`: the removal moved before `changeSource` | bulk-copies | **killed**: U1 (assertion: 1 asset, not 2; the update failed reading its removed file) |
| N2 | `mergeInner`: `dropStored(prep.inputs)` (before revalidate) | bulk-copies | survived. Harmless: a file revalidate dropped is still guarded by the helper's real-path and regular-file checks |
| N3 | `updateInner`: `dropStored(newInputs)` (held-hash files kept) | bulk-copies | survived. A held-hash download stays to the batch end (the same class as m-A) |
| N4 | helper: `isFile()` → "not a directory" | working-copies | survived. Harmless: a FIFO or socket in a work folder would be unlinked; none is ever handed in |
| N5 | helper: the `lstat` check in destroying mode only | working-copies, bulk-copies, capture-copies | survived. Harmless: in plain mode `rm` without `recursive` refuses a folder (EISDIR, caught) |
| N6 | helper: no fallback after a failed overwrite (`shredPath(real)` alone) | the three fr837 files | **survived (m-B)**: a copy whose overwrite failed stays readable to the work's end while a destruction runs |
| N7 | helper: `stat(p)` (follows links) instead of `lstat(real)` | working-copies | survived. Equivalent: `p` resolves to `real` |
| N8 | sweep: `void overwriteEach(path)` (not awaited) | working-copies ×7 | **survived (m-D)**: the overwrite wins the race on small files |
| N9 | sweep: the walk does not go into folders | working-copies | **killed**: S1 (assertion: `[false, false, false, false]`) |
| N10 | sweep: `fh.close()` dropped | working-copies, txn-temp-sweep | **survived (m-D)**: a leak; on Windows (argued) it would stop the removal |
| N11 | sweep: a set-aside entry not removed after its overwrite | working-copies | **killed**: S1 (assertion: `.tmp` not empty) |
| N12 | sweep: `fsp.open` instead of `openForOverwrite` (the seam bypassed) | working-copies | **killed**: S3 (assertion) |
| N13 | helper: any file under `.tmp`, not only this work's folder (`within(tmp, real)`) | the three fr837 files | **killed**: the 1d U1 test (assertion: a file elsewhere under `.tmp` was removed) |
| N14 | `mergeInner`: also removes `prep.inputs` when revalidate failed | bulk-copies | survived. Harmless for the same reason as N2: the helper's guards hold |

No mutation was caught only by a time-out.

## Runs (head 10d815f)

Each file ran alone in the foreground at `nice -n 10`, with the package's own time-outs and no `--testTimeout`. Every run was green, so nothing needed a rerun.

| file | result | slowest test |
|---|---|---|
| fr837-working-copies ×3 | 23/23 ×3 | E3 2076 / 2062 / 2122 ms |
| import/bulk/fr837-bulk-copies ×3 | 13/13 ×3 | Z1 665 / 676 / 649 ms |
| capture/fr837-capture-copies ×3 | 4/4 ×3 | F2 632 / 477 / 444 ms |
| fr834-destroy-ends-jobs | 27 | "13. a job held in its finish step…" 4115 ms |
| fr834-review-fix | 25 | P7 7077 ms |
| import/bulk/fr825-bulk-lock | 6 | "5. the batch's work folder…" 529 ms |
| import/bulk/bulk | 134 | "keeps a batch tag and a batch collection…" 2158 ms |
| import/bulk/bulk-abandon | 50 | "a 200-item run leaves no abort listener…" 4595 ms |
| import/bulk/disk-full | 21 | "under the files' size plus the margin…" 465 ms |
| import/zotero-web | 99 | "R196 (b): a FULL run back-fills…" 768 ms |
| capture/link-capture | 70, 1 skipped | "I7/M5: 'public' only…" 647 ms |
| capture/profile-capture | 69 (file 112 s) | "the 12 hours start again…" 3839 ms |
| transcript-segments | 20 | "fix 1 M6: 50,000 segments" 266 ms |
| transcript-segments-sealed | 12 | "text that is not ASCII…" 353 ms |
| repo/txn-temp-sweep | 11 | 134 ms |
| worker-client | 30, 2 skipped | "rejects and kills the worker…" 1231 ms |
| retention | 23 | "P5b…" 265 ms |
| `pnpm --filter @ao/library typecheck`, `--filter @ao/library-service typecheck` | clean | |

## What I could not check
- **macOS and Windows:**
  - letter case and Unicode form on APFS (this disk is case-sensitive Linux: both were skipped as ENOENT here);
  - an open handle stopping a removal (N10, m-D);
  - `O_NOFOLLOW` semantics (m-C).
- **A read-only file or folder making `rm` or `open(r+)` fail for real:** the tests run as root, so failures came from seams and mocks.
- **The overwrite's cost on a real SSD or spinning disk:** the 200 MB measure was on this machine's /tmp.
- **A real media worker, a real yt-dlp, and the real Zotero API:** the fakes were used.
- **The race at the store's commit (the ruled 1g window):** not probed.
- **The sha256 comparison in SLC1 for the encrypted project:** it assumes `asset.sha256` is the plain file's hash. SLB5 in an encrypted project found its stored asset by the plain bytes' sha256, which supports that.

## Housekeeping
- **Probe files**, each copied into the worktree only while it ran, then removed by exact name:
  - `packages/library/src/zz-fr837-sl-probe.test.ts`;
  - `packages/library/src/import/bulk/zz-fr837-sl-bulk-probe.test.ts`;
  - `packages/library/src/capture/zz-fr837-sl-capture-probe.test.ts`.
- **My scratch files** are in my own folder `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/sl/`: the runner, the mutation helper and the three probe copies.
- No permission check refused a command.
